import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRss, classifyByKeywords, classifyWithClaude } from '../lib/news.js';

const item = (title, source, date) => `<item><title>${title} - ${source}</title><link>https://news.example/${encodeURIComponent(title)}</link><pubDate>${date}</pubDate><source url="https://x">${source}</source></item>`;

test('parseRss 去掉來源後綴、過濾雜訊與重複、依時間排序', () => {
  const xml = `<rss><channel>${[
    item('盟立在手訂單衝破150億元', '鉅亨網', 'Fri, 02 Oct 2026 02:00:45 GMT'),
    item('盟立在手訂單衝破150億元', 'Yahoo股市', 'Fri, 02 Oct 2026 03:00:00 GMT'),
    item('2464 盟立 - 主力外資大戶全烙跑中 - 股市爆料同學會', 'CMoney', 'Mon, 05 Oct 2026 23:40:55 GMT'),
    item('陳贊仁出任盟立技術長', '經濟日報', 'Tue, 06 Oct 2026 01:00:00 GMT'),
    item('陳贊仁出任盟立技術長- 新聞', 'MoneyDJ理財網', 'Tue, 06 Oct 2026 00:30:00 GMT'),
    item('討論牆 | 陳贊仁出任盟立技術長', 'LINE TODAY', 'Tue, 06 Oct 2026 00:20:00 GMT'),
    item('台股收盤下跌', 'UDN', 'Tue, 06 Oct 2026 02:00:00 GMT'),
    item('27,284 Shares of Apple Inc. Acquired by Rose', 'MarketBeat', 'Tue, 06 Oct 2026 02:00:00 GMT'),
    item('Apple Inc. $AAPL Shares Newly Purchased by MW Advisory LLC', 'MarketBeat', 'Tue, 06 Oct 2026 02:00:00 GMT'),
  ].join('')}</channel></rss>`;
  const out = parseRss(xml, { mustMatch: ['盟立', '2464'] });
  assert.deepEqual(out.map((n) => n.title), ['陳贊仁出任盟立技術長', '盟立在手訂單衝破150億元']);
  assert.equal(out[0].source, '經濟日報');
  assert.equal(out[0].date, '2026-10-06T01:00:00.000Z');
});

test('classifyByKeywords', () => {
  assert.equal(classifyByKeywords('盟立諧波減速器接單增溫').sentiment, 'bullish');
  assert.equal(classifyByKeywords('某公司9月營收年減3成 轉虧').sentiment, 'bearish');
  assert.equal(classifyByKeywords('陳贊仁出任盟立技術長').sentiment, 'neutral');
  assert.equal(classifyByKeywords('Apple beats estimates').sentiment, 'bullish');
  assert.equal(classifyByKeywords('Applebeats').sentiment, 'neutral'); // 英文要整字比對
});

test('classifyWithClaude 送出 fallbacks 與結構化輸出，並依編號對回結果', async () => {
  let sent;
  const fake = {
    beta: {
      messages: {
        parse: async (params) => {
          sent = params;
          return {
            stop_reason: 'end_turn',
            model: 'claude-opus-5-5',
            parsed_output: { items: [{ id: 1, sentiment: 'bearish', reason: '營收衰退' }], summary: '摘要' },
          };
        },
      },
    },
  };
  const items = [
    { title: 'A 接單增溫', source: 's', date: '2026-10-07T00:00:00.000Z' },
    { title: 'A 營收衰退', source: 's', date: '2026-10-06T00:00:00.000Z' },
  ];
  const r = await classifyWithClaude('A（1234）', items, fake);
  assert.equal(sent.model, 'claude-opus-5-5');
  assert.equal(sent.fallbacks, 'default');
  assert.deepEqual(sent.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(sent.output_config.format.type, 'json_schema');
  assert.match(sent.messages[0].content, /1\. \[2026-10-06｜s\] A 營收衰退/);
  assert.equal(r.items[1].sentiment, 'bearish');
  // Claude 漏掉的編號退回關鍵字判斷
  assert.equal(r.items[0].sentiment, 'bullish');
  assert.equal(r.summary, '摘要');
});

test('classifyWithClaude 遇到拒答時丟出錯誤，讓呼叫端改用關鍵字', async () => {
  const fake = { beta: { messages: { parse: async () => ({ stop_reason: 'refusal', parsed_output: null }) } } };
  await assert.rejects(classifyWithClaude('A', [{ title: 'x', source: 's', date: '2026-10-07T00:00:00.000Z' }], fake));
});
