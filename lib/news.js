// 近期新聞：Google 新聞 RSS 取得標題，再判斷每則標題對公司是利多、利空或中性。
// 有設定 ANTHROPIC_API_KEY 時由 Claude 判讀，否則用關鍵字規則。

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { cached, getText, HttpError, isTwCode, fetchQuotes } from './sources.js';

const MODEL = 'claude-opus-5-5';
const MAX_ITEMS = 20;

// ---------- RSS ----------
const decode = (s) => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .trim();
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
    return { title, link: decode(tag(it, 'link')), source, date: Number.isFinite(pub) ? new Date(pub).toISOString() : null };
  }).filter((n) => {
    if (!n.title || !n.date || NOISE.test(n.title)) return false;
    if (mustMatch.length && !mustMatch.some((k) => n.title.toLowerCase().includes(k.toLowerCase()))) return false;
    // 同一則新聞常被多個網站轉載，用標題前 24 個字去重
    const key = n.title.replace(/[\s「」『』（）()【】：:，,。!！?？]/g, '').slice(0, 24);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, MAX_ITEMS);
}

async function fetchHeadlines(symbol) {
  const [q] = await fetchQuotes([symbol]);
  if (!q || q.error) throw new HttpError(404, q?.error || `查無代號 ${symbol}`);
  const tw = isTwCode(symbol);
  // 台股名稱如「台積電」夠明確；美股用代號加公司名第一個字，避免混入同名公司
  const name = tw ? q.name : (q.name || symbol).split(/[\s,]/)[0];
  const query = tw ? `${name} ${symbol}` : `${symbol} ${name} stock`;
  const locale = tw ? 'hl=zh-TW&gl=TW&ceid=TW:zh-Hant' : 'hl=en-US&gl=US&ceid=US:en';
  const xml = await getText(`https://news.google.com/rss/search?q=${encodeURIComponent(`${query} when:14d`)}&${locale}`, { timeout: 10000 });
  return { name, items: parseRss(xml, { mustMatch: tw ? [name, symbol] : [symbol, name] }) };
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
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: zodOutputFormat(NewsAssessment) },
    system: SYSTEM,
    messages: [{ role: 'user', content: `公司：${company}\n\n新聞標題（編號. [日期｜來源] 標題）：\n${list}` }],
  });
  if (response.stop_reason === 'refusal' || !response.parsed_output) {
    throw new Error(`Claude 未回傳結果（${response.stop_reason}）`);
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
export async function fetchNews(symbol) {
  return cached(`news:${symbol}`, 30 * 60 * 1000, async () => {
    const { name, items } = await fetchHeadlines(symbol);
    let result = { method: 'keywords', model: null, summary: null, items: items.map((n) => ({ ...n, ...classifyByKeywords(n.title) })) };
    let note = process.env.ANTHROPIC_API_KEY ? null : '未設定 ANTHROPIC_API_KEY，改用關鍵字判斷';
    if (items.length && process.env.ANTHROPIC_API_KEY) {
      try {
        result = { method: 'claude', ...(await classifyWithClaude(`${name}（${symbol}）`, items)) };
      } catch (e) {
        console.error('news classify failed:', e.message);
        note = 'Claude 判讀暫時失敗，改用關鍵字判斷';
      }
    }
    const counts = { bullish: 0, bearish: 0, neutral: 0 };
    result.items.forEach((n) => { counts[n.sentiment]++; });
    return { symbol, name, ...result, note, counts, fetchedAt: Date.now(), source: 'Google 新聞' };
  });
}
