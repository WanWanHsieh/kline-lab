import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickMarketNews as pick, fromCnyes } from '../lib/marketnews.js';

const pickMarketNews = (lists, now) => pick(fromCnyes(lists), now);

const now = Date.parse('2026-11-06T08:00:00Z');
const item = (id, title, hoursAgo, extra = {}) => ({ newsId: id, title, publishAt: (now - hoursAgo * 3600e3) / 1000, ...extra });

test('pickMarketNews 挑出可能影響大盤的標題並標主題', () => {
  const lists = [
    { items: { data: [
      item(1, '〈台股盤後〉AI股驚魂洗盤！重挫1873點創史上第4大', 2),
      item(2, '聯發國際旗下UG全球將達百店 續推鍋物新品牌', 1),
      item(3, '智邦10月營收446.6億元月年雙增 再創歷史新高', 1),
      item(4, '敗選兩日後喊300%關稅！川普堅逼外商赴美設廠', 5),
      item(5, '聯準會官員暗示12月降息', 60), // 超過 48 小時
    ] } },
    { items: { data: [item(1, '〈台股盤後〉AI股驚魂洗盤！重挫1873點創史上第4大', 2)] } }, // 不同分類重複出現
  ];
  const r = pickMarketNews(lists, now);
  assert.deepEqual(r.map((n) => n.title.slice(0, 6)), ['〈台股盤後〉', '敗選兩日後喊']);
  assert.ok(r[0].topics.includes('AI／科技股') && r[0].topics.includes('大盤急漲急跌'));
  assert.deepEqual(r[1].topics, ['關稅／貿易', '美國政治']);
  assert.equal(r[0].link, 'https://news.cnyes.com/news/id/1');
});

test('pickMarketNews 其他國家內部消息要命中三個主題以上才收錄', () => {
  const r = pickMarketNews([{ items: { data: [
    item(1, '泰國10月通膨率破3.9% 3年多來首度衝破央行目標上限', 1),
    item(2, 'AI股賣壓席捲亞洲印度股市逆勢吸金，外資買超創近六年新高', 1),
  ] } }], now);
  assert.deepEqual(r.map((n) => n.title.slice(0, 4)), ['AI股賣']);
});

test('pickMarketNews 合併鉅亨網與 Yahoo，同一則只留一筆', () => {
  const items = [
    ...fromCnyes([{ items: { data: [item(1, '〈台股盤後〉AI股驚魂洗盤！重挫1873點創史上第4大', 2)] } }]),
    { title: '台股盤後－AI股驚魂洗盤 重挫1873點創史上第4大', link: 'https://tw.stock.yahoo.com/x', date: new Date(now - 3600e3).toISOString(), source: 'Yahoo股市' },
    { title: '新台幣重貶 失守33元', link: 'https://tw.stock.yahoo.com/y', date: new Date(now - 3600e3).toISOString(), source: 'Yahoo股市' },
  ];
  const r = pick(items, now);
  assert.equal(r.length, 2);
  assert.deepEqual(r.map((n) => n.source).sort(), ['Yahoo股市', '鉅亨網']);
});

test('classifyMarket：個股關鍵字加上總經用字', async () => {
  const { classifyMarket } = await import('../lib/marketnews.js');
  assert.equal(classifyMarket('Fed理事放鷹「12月不排除升息」').sentiment, 'bearish');
  assert.equal(classifyMarket('台股強彈 外資回補千億').sentiment, 'bullish');
  assert.equal(classifyMarket('美國公布CPI數據').sentiment, 'neutral');
});

test('classifyMarket：戰事落幕、停戰不算負面', async () => {
  const { classifyMarket } = await import('../lib/marketnews.js');
  assert.equal(classifyMarket('川普稱伊朗戰爭可能「很快落幕」').sentiment, 'bullish');
  assert.equal(classifyMarket('川普釋停戰信號：美伊戰爭現收尾曙光').sentiment, 'bullish');
});
