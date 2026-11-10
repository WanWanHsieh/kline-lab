// 市場要聞（公告欄）：從鉅亨網的頭條、台股、國際股、美股、台灣與國際總經新聞裡，
// 用關鍵字挑出可能影響整個大盤的消息（利率、通膨數據、關稅、美國政治、AI 科技股、大盤急漲急跌、
// 匯率債市、地緣政治、外資動向），標上主題，並用標題關鍵字標「偏正面／偏負面」（不是利多利空的判斷）。快取 15 分鐘。
// 鉅亨網連不上時（曾發生 Render 主機連線卡住），改用 Yahoo 股市的台股盤勢、國際財經 RSS；
// 每個來源最多等 12 秒，不會讓整個請求卡住。

import { cached, getJSON, getText, HttpError } from './sources.js';
import { parseYahooRss, classifyByKeywords } from './news.js';

const YAHOO = ['tw-market', 'intl-markets'];
const LIMIT_MS = 12000;
const withLimit = (p) => Promise.race([p, new Promise((_, fail) => setTimeout(() => fail(new Error('timeout')), LIMIT_MS))]);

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

// 各來源先轉成同樣格式：{ title, link, date(ISO), source, headline }
export const fromCnyes = (lists) => lists.flatMap((l) => (l?.items?.data ?? []).filter((x) => x?.newsId && x.publishAt).map((x) => ({
  title: decode(x.title).trim(), link: `https://news.cnyes.com/news/id/${x.newsId}`, date: new Date(x.publishAt * 1000).toISOString(), source: '鉅亨網', headline: !!x.isCategoryHeadline,
})));

// 同一則新聞（標題去掉空白與標點後相同）只留第一個來源
const titleKey = (t) => t.replace(/[\s〈〉「」『』《》（）()【】！!？?，,。.、：:；;…—－｜|\-]/g, '').slice(0, 24);

// 對大盤偏正面／偏負面：個股用的關鍵字，再加上總經、資金面的用字（只看標題，誤判難免）
const MKT_POS = ['降息', '寬鬆', '鴿派', '反彈', '回升', '止跌', '休兵', '停火', '達成協議', '暫緩', '豁免', '降溫', '回補', '匯入'];
const MKT_NEG = ['升息', '放鷹', '鷹派', '緊縮', '拋售', '恐慌', '戰爭', '開戰', '空襲', '攻擊', '加徵', '提款', '匯出', '暴跌', '殺盤', '熔斷', '黑天鵝'];
export function classifyMarket(title) {
  const base = classifyByKeywords(title);
  // 「戰爭落幕」「停戰」這類是戰事降溫，不算負面
  const peace = /停戰|落幕|收尾|結束|和談|和平/.test(title);
  const pos = [...MKT_POS, ...(peace ? ['停戰', '落幕', '收尾', '和談'] : [])].filter((k) => title.includes(k));
  const neg = MKT_NEG.filter((k) => title.includes(k) && !(peace && ['戰爭', '開戰', '空襲', '攻擊'].includes(k)));
  const words = [...(base.reason.startsWith('關鍵字：') ? base.reason.slice(4).split('、') : []), ...pos.map((w) => `+${w}`), ...neg.map((w) => `−${w}`)];
  const p = words.filter((w) => w.startsWith('+')).length, n = words.length - p;
  return { sentiment: p > n ? 'bullish' : n > p ? 'bearish' : 'neutral', reason: words.length ? `關鍵字：${words.join('、')}` : '沒有明確的正負面關鍵字' };
}

export function pickMarketNews(items, now = Date.now()) {
  const since = now - HOURS * 3600 * 1000;
  const seen = new Map();
  for (const x of items) {
    const key = titleKey(x.title);
    if (!x.title || seen.has(key) || Date.parse(x.date) < since) continue;
    const title = x.title;
    const topics = TOPICS.filter(([, re]) => re.test(title)).map(([t]) => t);
    if (!topics.length) continue;
    if (MINOR.test(title) && topics.length < 2) continue;
    if (OTHER_MARKET.test(title) && topics.length < 3) continue;
    // 分數：命中的主題數為主，來源標為頭條的加一點，越新越前面
    const score = topics.length * 2 + (x.headline ? 1 : 0);
    seen.set(key, { title, link: x.link, date: x.date, source: x.source, topics, ...classifyMarket(title), score });
  }
  return [...seen.values()].sort((a, b) => b.score - a.score || (a.date < b.date ? 1 : -1)).slice(0, MAX)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .map(({ score: _, ...n }) => n);
}

export function fetchMarketNews() {
  return cached('marketnews', 15 * 60 * 1000, async () => {
    const since = Date.now() - HOURS * 3600 * 1000;
    const [cn, yh] = await Promise.all([
      Promise.allSettled(CATEGORIES.map((c) => withLimit(getJSON(`https://api.cnyes.com/media/api/v1/newslist/category/${c}?limit=30`, { timeout: 10000 })))),
      Promise.allSettled(YAHOO.map((c) => withLimit(getText(`https://tw.stock.yahoo.com/rss?category=${c}`, { timeout: 10000 })))),
    ]);
    const cnOk = cn.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    const yhItems = yh.filter((r) => r.status === 'fulfilled').flatMap((r) => parseYahooRss(r.value, { since }).map((n) => ({ ...n, headline: false })));
    const items = pickMarketNews([...fromCnyes(cnOk), ...yhItems]); // 鉅亨網排前面，同一則以鉅亨網為準
    // 兩邊都抓不到就回錯誤（不快取），前端顯示「暫時抓不到」
    if (!cnOk.length && !yhItems.length) throw new HttpError(502, '新聞來源暫時連不上');
    const sources = [cnOk.length && '鉅亨網', yhItems.length && 'Yahoo股市'].filter(Boolean);
    return { items, sources, fetchedAt: new Date().toISOString(), partial: cnOk.length < CATEGORIES.length };
  });
}
