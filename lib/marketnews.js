// 市場要聞（公告欄）：從鉅亨網的頭條、台股、國際股、美股、台灣與國際總經新聞裡，
// 用關鍵字挑出可能影響整個大盤的消息（利率、通膨數據、關稅、美國政治、AI 科技股、大盤急漲急跌、
// 匯率債市、地緣政治、外資動向），標上主題。只整理標題，不判斷利多利空。快取 15 分鐘。

import { cached, getJSON } from './sources.js';

const CATEGORIES = ['headline', 'tw_stock', 'wd_stock', 'us_stock', 'tw_macro', 'wd_macro'];
const HOURS = 48, MAX = 10;

// 主題：標題命中才算數；同一則可以有多個主題
export const TOPICS = [
  ['利率／央行', /聯準會|Fed\b|FOMC|鮑爾|降息|升息|利率決[策議]|央行|點陣圖|縮表/i],
  ['經濟數據', /CPI|PCE|通膨|非農|就業數據|失業率|GDP|PMI|零售銷售|景氣/i],
  ['關稅／貿易', /關稅|貿易戰|出口管制|制裁|232條款|貿易協議/],
  ['美國政治', /川普|白宮|國會|期中選舉|政府關門|財政部長/],
  ['AI／科技股', /輝達|NVIDIA|AI(股|泡沫|資本支出|伺服器)|費半|半導體|台積電|記憶體|科技股/i],
  ['大盤急漲急跌', /(台股|美股|大盤|指數|加權|道瓊|那斯達克|標普|日經|股市|亞股).{0,12}(重挫|暴跌|崩|大跌|急跌|跌逾|跌破|大漲|暴漲|飆|漲逾|創.{0,4}(新高|新低)|賣壓|拋售|恐慌|反彈|熔斷)|賣壓席捲|拋售潮|恐慌指數|VIX/],
  ['匯率／債市', /新台幣|台幣|匯率|美元指數|殖利率|公債|日圓|人民幣/],
  ['地緣政治', /戰爭|衝突|飛彈|台海|中東|俄烏|烏克蘭|以色列|伊朗|地緣|軍演/],
  ['外資／資金', /外資.{0,6}(賣超|買超|提款|匯出|匯入|撤|狂賣|大買)|三大法人|資金(流出|撤離|湧入)|避險基金/],
];
// 只跟單一公司日常營運有關、通常不會影響大盤的標題
const MINOR = /營收.{0,6}(月|年)增|股東會|法說會|新品|門市|展店|餐飲|鍋物|旅遊|徵才|獲獎|ESG|永續|公益/;
// 只講其他國家內部的消息（例如泰國通膨），除非同時牽涉三個以上主題，否則對台股影響通常不大
const OTHER_MARKET = /泰國|越南|印尼|馬來西亞|菲律賓|印度|巴西|土耳其|阿根廷|墨西哥|澳洲|紐西蘭|南非/;

const decode = (s) => String(s ?? '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d));

export function pickMarketNews(lists, now = Date.now()) {
  const since = now - HOURS * 3600 * 1000;
  const seen = new Map();
  for (const list of lists) for (const x of list?.items?.data ?? []) {
    if (!x?.newsId || seen.has(x.newsId) || x.publishAt * 1000 < since) continue;
    const title = decode(x.title).trim();
    const topics = TOPICS.filter(([, re]) => re.test(title)).map(([t]) => t);
    if (!topics.length) continue;
    if (MINOR.test(title) && topics.length < 2) continue;
    if (OTHER_MARKET.test(title) && topics.length < 3) continue;
    // 分數：命中的主題數為主，鉅亨網的分類頭條加一點，越新越前面
    const score = topics.length * 2 + (x.isCategoryHeadline ? 1 : 0);
    seen.set(x.newsId, { title, link: `https://news.cnyes.com/news/id/${x.newsId}`, date: new Date(x.publishAt * 1000).toISOString(), topics, score });
  }
  return [...seen.values()].sort((a, b) => b.score - a.score || (a.date < b.date ? 1 : -1)).slice(0, MAX)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .map(({ score: _, ...n }) => n);
}

export function fetchMarketNews() {
  return cached('marketnews', 15 * 60 * 1000, async () => {
    const res = await Promise.allSettled(CATEGORIES.map((c) => getJSON(`https://api.cnyes.com/media/api/v1/newslist/category/${c}?limit=30`, { timeout: 10000 })));
    const lists = res.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    return { items: pickMarketNews(lists), source: '鉅亨網', fetchedAt: new Date().toISOString(), partial: lists.length < CATEGORIES.length };
  });
}
