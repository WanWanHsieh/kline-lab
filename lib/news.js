// 近期新聞：Google 新聞 RSS 取得標題，再判斷每則標題對公司是利多、利空或中性。
// 有設定 ANTHROPIC_API_KEY 時由 Claude 判讀，否則用關鍵字規則。

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { claudeBudget } from './claudebudget.js';
import { cached, getText, getJSON, HttpError, isTwCode, fetchQuotes } from './sources.js';
import { safeGetText } from './safefetch.js';

const MODEL = 'claude-sonnet-5-5';
const MAX_ITEMS = 20;

// ---------- RSS ----------
const decode = (s) => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .trim();
// 新聞連結只接受 http(s)；javascript:、data: 等一律不要（RSS 內容不可信）
export const safeLink = (s) => (/^https?:\/\//i.test(String(s ?? '').trim()) ? String(s).trim() : '');
const tag = (xml, name) => xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1];

// 討論區、股價查詢頁、美國基金持股申報（13F）等不是新聞的內容
const NOISE = new RegExp([
  '股市爆料同學會', '今日股價與討論', '本益比查詢', '股價查詢', '股價走勢圖', '股價即時', '走勢分析 \\(\\d{8}\\)',
  'Shares ((of|in) .+ )?(Newly )?(Acquired|Purchased|Sold|Bought) by', '(Buys|Sells|Acquires|Trims|Raises|Lowers) .*(Shares|Position|Stake|Holdings) (of|in)',
  'Position in .+ Inc', 'Stake in .+ Inc', 'Holdings in .+ Inc',
].join('|'), 'i');

export function parseRss(xml, { mustMatch = [] } = {}) {
  const seen = new Set();
  return xml.split('<item>').slice(1).map((it) => {
    const source = decode(tag(it, 'source'));
    // 去掉轉載平台加的前綴，避免同一則新聞重複出現
    let title = decode(tag(it, 'title')).replace(/^(討論牆|即時新聞|盤中速報)\s*[|｜]\s*/, '');
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    title = title.replace(/\s*[-－]\s*(新聞|news)$/i, '');
    const pub = Date.parse(decode(tag(it, 'pubDate')));
    // Google 給的是收錄時間，不一定是原文發布時間
    return { title, link: safeLink(decode(tag(it, 'link'))), source, date: Number.isFinite(pub) ? new Date(pub).toISOString() : null, dated: 'indexed' };
  }).filter((n) => {
    if (!n.title || !n.date || !n.link || NOISE.test(n.title)) return false; // 沒有安全連結的整則略過
    if (mustMatch.length && !mustMatch.some((k) => n.title.toLowerCase().includes(k.toLowerCase()))) return false;
    // 同一則新聞常被多個網站轉載，用標題前 24 個字去重
    const key = n.title.replace(/[\s「」『』（）()【】：:，,。!！?？]/g, '').slice(0, 24);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, MAX_ITEMS);
}

// 鉅亨網的個股新聞：publishAt 是鉅亨網自己的發布時間（Google News 的時間有時是重新收錄的時間，會把舊文章標成新的）
const titleKey = (t) => t.replace(/[\s「」『』（）()【】：:，,。!！?？]/g, '').slice(0, 24);
export function parseCnyes(j, { mustMatch = [], since = 0 } = {}) {
  const list = j?.items?.data ?? [];
  return list
    .filter((x) => x.title && Number.isFinite(x.publishAt) && x.publishAt * 1000 >= since)
    .map((x) => ({
      title: decode(x.title).replace(/^(盤中速報|台股盤前|台股盤後)\s*[-－|｜]\s*/, ''),
      link: `https://news.cnyes.com/news/id/${x.newsId}`,
      source: '鉅亨網', date: new Date(x.publishAt * 1000).toISOString(), dated: 'published',
    }))
    .filter((n) => !NOISE.test(n.title) && (!mustMatch.length || mustMatch.some((k) => n.title.toLowerCase().includes(k.toLowerCase()))));
}
export async function cnyesNews(symbol, mustMatch) {
  const since = Date.now() - 14 * 86400 * 1000;
  const j = await getJSON(`https://api.cnyes.com/media/api/v1/newslist/TWS:${encodeURIComponent(symbol)}:STOCK/symbolNews?limit=30`, { timeout: 10000 });
  return parseCnyes(j, { mustMatch, since });
}

// Yahoo 股市的個股新聞 RSS：pubDate 是 Yahoo 的發布時間。Yahoo 會把很多大盤新聞也標到權值股，所以一樣要求標題提到公司
export function parseYahooRss(xml, { since = 0, mustMatch = [] } = {}) {
  return xml.split('<item>').slice(1).map((it) => {
    const pub = Date.parse(decode(tag(it, 'pubDate')));
    return { title: decode(tag(it, 'title')), link: safeLink(decode(tag(it, 'link'))), source: 'Yahoo股市', date: Number.isFinite(pub) ? new Date(pub).toISOString() : null, dated: 'published' };
  }).filter((n) => n.title && n.link && n.date && Date.parse(n.date) >= since && !NOISE.test(n.title)
    && (!mustMatch.length || mustMatch.some((k) => n.title.toLowerCase().includes(k.toLowerCase()))));
}
async function yahooNews(symbol, since, mustMatch) {
  return parseYahooRss(await getText(`https://tw.stock.yahoo.com/rss?s=${encodeURIComponent(symbol)}`, { timeout: 10000 }), { since, mustMatch });
}

// 合併：鉅亨網優先（日期可靠），Google News 補其他媒體；同一則標題只留一筆
export function mergeNews(primary, extra, max = MAX_ITEMS) {
  const seen = new Set(primary.map((n) => titleKey(n.title)));
  const rest = extra.filter((n) => n.source !== '鉅亨網' && !seen.has(titleKey(n.title)));
  return [...primary, ...rest].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, max);
}

// ---------- 核對 Google News 的日期 ----------
// Google 的 pubDate 是收錄時間，舊文章被重新收錄時會被標成新的。
// 把 Google 的轉址還原成原文網址，再從原文頁面讀出發布時間；每則只查一次（結果快取 7 天）
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const WEEK = 7 * 86400 * 1000;

// 依序找：meta 的發布時間 → JSON-LD 的 datePublished → <time datetime> → 頁面上第一個「日期＋時間」
export function extractPublished(html) {
  const pats = [
    /<meta[^>]+(?:property|name|itemprop)=["'](?:article:published_time|og:published_time|pubdate|publishdate|datePublished|date)["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["'](?:article:published_time|og:published_time|pubdate|publishdate|datePublished)["']/i,
    /"datePublished"\s*:\s*"([^"]+)"/i,
    /<time[^>]+datetime=["']([^"']+)["']/i,
    /(\d{4}[-/]\d{2}[-/]\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)/,
  ];
  for (const re of pats) {
    const m = String(html || '').match(re);
    if (!m) continue;
    let v = m[1].trim().replace(/\//g, '-');
    // 沒有時區的「日期 時間」視為台灣時間
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(v)) v = v.replace(' ', 'T') + '+08:00';
    const t = Date.parse(v);
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  return null;
}

function resolveGoogle(link) {
  const id = link.match(/articles\/([^?]+)/)?.[1];
  if (!id) return Promise.resolve(null);
  return cached(`gnurl:${id}`, WEEK, async () => {
    const page = await getText(`https://news.google.com/rss/articles/${id}`, { headers: { 'User-Agent': UA }, timeout: 6000 });
    const sg = page.match(/data-n-a-sg="([^"]+)"/)?.[1], ts = page.match(/data-n-a-ts="([^"]+)"/)?.[1];
    if (!sg || !ts) throw new Error('no signature');
    const req = [['Fbv4je', JSON.stringify(['garturlreq', [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, Number(ts), sg]), null, 'generic']];
    const t = await getText('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
      method: 'POST', timeout: 6000,
      headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: 'f.req=' + encodeURIComponent(JSON.stringify([req])),
    });
    const raw = t.match(/https?:\/\/[^"]+/)?.[0];
    if (!raw) throw new Error('no url');
    return raw.split('\\')[0];
  });
}

function articleDate(url) {
  return cached(`artdate:${url}`, WEEK, async () => extractPublished(await safeGetText(url, { headers: { 'User-Agent': UA }, timeout: 6000 })));
}

// 只核對 Google 來的新聞，一次最多 5 則同時查；查不到的維持「收錄時間」
// 失敗原因寫進伺服器 log（console.error），不回傳給訪客
async function verifyDates(items) {
  const todo = items.filter((n) => n.dated === 'indexed' && /news\.google\.com/.test(n.link));
  for (let i = 0; i < todo.length; i += 5) {
    await Promise.all(todo.slice(i, i + 5).map(async (n) => {
      try {
        const url = await resolveGoogle(n.link).catch((e) => { throw new Error(`resolve: ${e.message}`); });
        if (!url) return;
        n.link = url;
        const d = await articleDate(url).catch((e) => { throw new Error(`article ${new URL(url).host}: ${e.message}`); });
        if (!d) throw new Error(`no date ${new URL(url).host}`);
        // 原文時間不可能晚於收錄時間太多；不合理就不採用
        if (d && Date.parse(d) <= Date.parse(n.date) + 86400 * 1000) { n.date = d; n.dated = 'published'; }
      } catch (e) {
        console.error('news verify date failed:', String(e.message).slice(0, 80));
      }
    }));
  }
  return items;
}

async function fetchHeadlines(symbol) {
  const [q] = await fetchQuotes([symbol]);
  if (!q || q.error) throw new HttpError(404, q?.error || `查無代號 ${symbol}`);
  const tw = isTwCode(symbol);
  // 台股名稱如「台積電」夠明確；美股用代號加公司名第一個字，避免混入同名公司
  const name = tw ? q.name : (q.name || symbol).split(/[\s,]/)[0];
  const query = tw ? `${name} ${symbol}` : `${symbol} ${name} stock`;
  const locale = tw ? 'hl=zh-TW&gl=TW&ceid=TW:zh-Hant' : 'hl=en-US&gl=US&ceid=US:en';
  const mustMatch = tw ? [name, symbol] : [symbol, name];
  const since = Date.now() - 14 * 86400 * 1000;
  const [g, c, y] = await Promise.allSettled([
    getText(`https://news.google.com/rss/search?q=${encodeURIComponent(`${query} when:14d`)}&${locale}`, { timeout: 10000 }).then((xml) => parseRss(xml, { mustMatch })),
    tw ? cnyesNews(symbol, mustMatch) : Promise.resolve([]),
    tw ? yahooNews(symbol, since, mustMatch) : Promise.resolve([]),
  ]);
  if ([g, c, y].every((x) => x.status === 'rejected')) throw g.reason;
  // 核對 Google 新聞的原文日期，超過 14 天的舊聞移除。
  // 台股已有鉅亨網與 Yahoo 兩個日期可靠的來源，Google 只收核對得到原文日期的；美股沒有其他來源，未核對的標示「收錄」
  const google = (await verifyDates(g.value ?? [])).filter((n) => Date.parse(n.date) >= since && (!tw || n.dated === 'published'));
  return { name, items: mergeNews(mergeNews(c.value ?? [], y.value ?? [], 100), google) };
}

// ---------- 關鍵字判斷 ----------
const POSITIVE = [
  '漲停', '創新高', '新高', '天價', '大漲', '勁揚', '飆', '上修', '調升', '調高', '看好', '買超', '訂單', '接單', '滿載',
  '獲利成長', '營收成長', '年增', '月增', '雙增', '轉盈', '擴產', '擴廠', '利多', '旺', '強勢', '突破', '優於預期', '超預期',
  '配息', '加碼', '回購', '庫藏股', '得標', '打入', '報喜', '亮眼', '受惠', '點火', '衝',
  '次高', '同期高', '高標', '新猷', '走強', '增溫', '急拉', '旺季', '供不應求', '漲價', '調漲',
  'beat', 'beats', 'surge', 'soar', 'record', 'upgrade', 'raises', 'rally', 'jumps', 'gains', 'outperform', 'strong',
];
const NEGATIVE = [
  '跌停', '重挫', '大跌', '崩', '下修', '調降', '看壞', '賣超', '衰退', '年減', '月減', '虧損', '轉虧', '砍單', '利空',
  '減產', '裁員', '違約', '訴訟', '罰款', '下滑', '疲弱', '不如預期', '低於預期', '烙跑', '出脫', '減碼', '賣壓', '跌破',
  '降評', '示警', '制裁', '停工', '延後', '失守', '探底',
  'miss', 'misses', 'plunge', 'falls', 'drop', 'downgrade', 'cut', 'lawsuit', 'probe', 'weak', 'slump', 'tumbles', 'recall',
];

export function classifyByKeywords(title) {
  const t = title.toLowerCase();
  const hit = (list) => list.filter((k) => (/^[a-z]+$/.test(k) ? new RegExp(`\\b${k}\\b`).test(t) : t.includes(k)));
  const pos = hit(POSITIVE), neg = hit(NEGATIVE);
  const sentiment = pos.length > neg.length ? 'bullish' : neg.length > pos.length ? 'bearish' : 'neutral';
  const words = [...pos.map((w) => `+${w}`), ...neg.map((w) => `−${w}`)];
  return { sentiment, reason: words.length ? `關鍵字：${words.join('、')}` : '沒有明確的正負面關鍵字' };
}

// ---------- Claude 判斷 ----------
const NewsAssessment = z.object({
  items: z.array(z.object({
    id: z.number().int(),
    sentiment: z.enum(['bullish', 'bearish', 'neutral']),
    reason: z.string(),
  })),
  summary: z.string(),
});

const SYSTEM = `你是台灣與美國股市的新聞編輯，負責判讀新聞標題對「特定公司」的影響。

對每一則標題判斷：
- bullish（利多）：對這家公司的營運、獲利、訂單、競爭地位或股價有正面影響的消息。
- bearish（利空）：有負面影響的消息，例如營收衰退、虧損、砍單、訴訟、法人大幅賣超、降評。
- neutral（中性）：只是描述股價漲跌或盤勢、與這家公司關係不大、理財教學或觀點文章、正負面並存難以判斷。

只根據標題文字判斷，不要推測標題沒寫的內容。標題主角若是別家公司，這家公司只是被順帶提到，判為 neutral。
reason 用繁體中文寫一句話（30 字以內）說明判斷依據。
summary 用繁體中文寫 2 到 3 句，整理這批新聞的主要議題，只描述事實與市場關注的焦點，不要給買進、賣出或任何投資建議，也不要預測股價。`;

let defaultClient = null;
// client 可替換，方便測試
export async function classifyWithClaude(company, items, client = (defaultClient ??= new Anthropic())) {
  const list = items.map((n, i) => `${i}. [${n.date.slice(0, 10)}｜${n.source}] ${n.title}`).join('\n');
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 4000, // 輸出最多 20 則 × 約 60 token ＋摘要，約 1500 token，留 2 倍以上餘裕
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: zodOutputFormat(NewsAssessment) },
    system: SYSTEM,
    messages: [{ role: 'user', content: `公司：${company}\n\n新聞標題（編號. [日期｜來源] 標題）：\n${list}` }],
  });
  if (response.stop_reason === 'refusal' || !response.parsed_output) {
    throw Object.assign(new Error(`Claude 未回傳結果（${response.stop_reason}）`), { stopReason: response.stop_reason });
  }
  const byId = new Map(response.parsed_output.items.map((x) => [x.id, x]));
  return {
    model: response.model,
    summary: response.parsed_output.summary,
    items: items.map((n, i) => {
      const r = byId.get(i);
      return r ? { ...n, sentiment: r.sentiment, reason: r.reason } : { ...n, ...classifyByKeywords(n.title) };
    }),
  };
}

// ---------- 對外 ----------
export const BUDGET_NOTE = '已達 AI 判讀用量上限，暫用關鍵字判斷';
export const DISABLED_NOTE = 'AI 判讀已關閉，使用關鍵字判斷';
export const FAIL_NOTE = 'Claude 判讀暫時失敗，改用關鍵字判斷';
const NEWS_TTL = 30 * 60 * 1000, DEGRADED_TTL = 5 * 60 * 1000;
// 降級（超過上限、已關閉、呼叫失敗）的結果只快取 5 分鐘，額度恢復或 Claude 恢復後很快重判；正常與「沒設 key」維持 30 分鐘
export const newsTtl = (note) => (note === BUDGET_NOTE || note === DISABLED_NOTE || note === FAIL_NOTE ? DEGRADED_TTL : NEWS_TTL);

// 判讀一批新聞：有 key 且未超過全站用量上限才呼叫 Claude，其餘用關鍵字規則
export async function assessNews({ symbol, name, items }, { budget = claudeBudget, client, apiKey = process.env.ANTHROPIC_API_KEY } = {}) {
  let result = { method: 'keywords', model: null, summary: null, items: items.map((n) => ({ ...n, ...classifyByKeywords(n.title) })) };
  let note = apiKey ? null : '未設定 ANTHROPIC_API_KEY，改用關鍵字判斷';
  if (items.length && apiKey) {
    if (!budget.tryConsume()) {
      note = budget.isDisabled() ? DISABLED_NOTE : BUDGET_NOTE;
    } else {
      try {
        result = { method: 'claude', ...(await classifyWithClaude(`${name}（${symbol}）`, items, client)) };
      } catch (e) {
        console.error(`news classify failed (stop_reason=${e.stopReason ?? 'n/a'}):`, e.message);
        note = FAIL_NOTE;
      }
    }
  }
  return { result, note };
}

// 組出 /api/news 的回應；只含給訪客看的欄位
export function newsPayload({ symbol, name, result, note, now = Date.now() }) {
  const counts = { bullish: 0, bearish: 0, neutral: 0 };
  result.items.forEach((n) => { counts[n.sentiment]++; });
  return { symbol, name, ...result, note, counts, fetchedAt: now, source: '鉅亨網、Yahoo股市、Google 新聞' };
}

export async function fetchNews(symbol) {
  return cached(`news:${symbol}`, NEWS_TTL, async () => {
    const { name, items } = await fetchHeadlines(symbol);
    const { result, note } = await assessNews({ symbol, name, items });
    return newsPayload({ symbol, name, result, note });
  }, { ttlOf: (v) => newsTtl(v.note) });
}
