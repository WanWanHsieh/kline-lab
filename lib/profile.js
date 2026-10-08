// 公司簡介：基本資料、主要業務、維基百科摘要、重大訊息，以及從標題篩出的合作／併購／訂單消息。

import { cached, getJSON, getText, HttpError, isTwCode, fetchQuotes } from './sources.js';
import { parseRss } from './news.js';

const DAY = 86400 * 1000;
const MOPS_API = 'https://mops.twse.com.tw/mops/api';
const MOPS_OLD = 'https://mopsov.twse.com.tw/mops/web';

const decode = (s) => String(s ?? '')
  .replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();
// 觀測站的營業項目常混用半形標點、中文字之間夾空白
const tidyZh = (s) => (s == null ? null : s
  .replace(/([一-鿿])\s+(?=[一-鿿])/g, '$1')
  .replace(/\s*[,，]\s*、|、\s*[,，]\s*/g, '、')
  .replace(/([一-鿿])\s*[.,]\s*(?=[一-鿿])/g, '$1、')
  .replace(/\s*:\s*/g, '：')
  .replace(/\s+/g, ' ')
  .trim());
const rocToIso = (s) => {
  const m = String(s).match(/(\d{2,3})\/(\d{1,2})\/(\d{1,2})/);
  return m ? `${+m[1] + 1911}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
};

// ---------- 合作訊息判斷與合作對象擷取 ----------
const PARTNER_ZH = /合作|攜手|結盟|聯盟|簽署|簽訂|簽約|合約|契約|MOU|備忘錄|合資|入股|參與.{0,10}增資|併購|收購|策略夥伴|授權|共同開發|得標|訂單|供應鏈|聯手/;
const PARTNER_EN = /\b(partner(s|ship|ing)?|collaborat\w*|teams? up|joins? forces|alliance|agreement|deal|contract|acquir\w*|acquisition|merger|invest(s|ment)? in|supply)\b/i;

export const isPartnership = (title) => PARTNER_ZH.test(title) || PARTNER_EN.test(title);

const STOP = /^(本公司|子公司|公司|客戶|國際|大廠|美國|日本|台灣|國內|國外|全球|多家|各大|雙方|旗下|代子公司|國際大廠|國際客戶|一線|大客戶|新客戶)$/;
// 中文標題裡常見、但不是公司名的英文縮寫
const LATIN_STOP = /^(AI|ETF|ADR|CEO|CFO|IPO|EPS|MOU|IC|PCB|GPU|CPU|HBM|EV|ESG|Q[1-4]|H[12]|YoY|QoQ|TSMC|TSM|NT|US|USA|App|The|And|For|With|New|To)$/i;
const clean = (s) => s
  .replace(/(股份有限公司|有限公司|公司|集團)$/, '')
  .replace(/^(與|和|跟|攜手|獲|取得|打入|切入|代子公司)/, '')
  .trim();

// 英文公司名：最多 4 個大寫開頭的字，遇到 To／For／On 等介系詞就停
const EN_NAME = String.raw`[A-Z][\w&.'’-]*(?:\s+(?!(?:To|For|On|In|Over|And|With|As|After|Amid|At|By|Of|Into|Deal|Agreement|Partnership)\b)[A-Z][\w&.'’-]*){0,3}`;
const T = '[^，,、。；;：:\\s「」『』（）()【】《》|｜]';
const PATTERNS = [
  new RegExp(`與(${T}{2,24}?)(?:股份有限公司|有限公司|公司)?(?:簽署|簽訂|簽約|合作|合資|結盟|共同|策略|洽談|攜手)`, 'g'),
  new RegExp(`攜手(${T}{2,14}?)(?=打造|開發|搶|布局|推出|推動|發展|合作|進軍|共|攻|拓|[，,、。\\s]|$)`, 'g'),
  new RegExp(`(?:打入|切入|進入)(${T}{2,12}?)供應鏈`, 'g'),
  new RegExp(`(?:取得|獲得?)(${T}{2,12}?)(?:訂單|大單|認證)`, 'g'),
  new RegExp(`(?:收購|併購|入股)(${T}{2,16}?)(?=股權|股份|[，,、。\\s]|$)`, 'g'),
  // 中文合作標題裡的英文名稱（例如「參與馬斯克Terafab」「Terafab合作」），通常就是合作對象
  new RegExp(`(?:參與|加入|合作|攜手|聯手|結盟|入股|收購|併購)${T}{0,6}?([A-Z][A-Za-z0-9&.-]{1,19})`, 'g'),
  /([A-Z][A-Za-z0-9&.-]{1,19})(?=合作|結盟|入股|訂單|供應鏈)/g,
  // 英文：partners with X、deal with X、acquires X
  new RegExp(String.raw`(?:[Pp]artners? [Ww]ith|[Pp]artnership [Ww]ith|[Tt]eams? [Uu]p [Ww]ith|[Dd]eal [Ww]ith|[Aa]greement [Ww]ith|[Cc]ontract (?:[Ff]rom|[Ww]ith)|[Aa]cquires?|[Tt]o [Aa]cquire)\s+(${EN_NAME})`, 'g'),
  // 英文：Apple and Qualcomm renew ...
  new RegExp(String.raw`^[A-Z][\w.]*(?:\s[A-Z][\w.]*)?\s(?:and|&)\s(${EN_NAME})\s(?:[Rr]enew|[Ss]ign|[Ee]xtend|[Ee]xpand|[Aa]nnounce|[Ff]orm|[Ii]nk|[Pp]artner|[Tt]eam)`, 'g'),
];

// 從標題猜合作對象（規則式，只抓常見句型，可能不完整）
export function extractPartners(titles, selfNames = []) {
  const found = new Map();
  const add = (raw) => {
    const name = clean(raw);
    if (name.length < 2 || name.length > 30 || STOP.test(name) || LATIN_STOP.test(name)) return;
    // 「某某談」「某某表示」這類是人名加動詞，不是合作對象
    if (/(談|說|稱|指|表示|強調|回應|透露|預告|宣布)$/.test(name)) return;
    if (selfNames.some((s) => s && (name.includes(s) || s.includes(name)))) return;
    if (/\d{2,}|億|萬|元|%|年|月|季/.test(name)) return;
    found.set(name, (found.get(name) ?? 0) + 1);
  };
  const patterns = PATTERNS;
  for (const t of titles) for (const re of patterns) for (const m of t.matchAll(re)) add(m[1]);
  return [...found.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
}

// ---------- 公開資訊觀測站 ----------
async function mopsBasic(code) {
  const j = await getJSON(`${MOPS_API}/t05st03`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ companyId: code }), timeout: 12000,
  });
  const r = j?.result;
  if (!r) throw new HttpError(404, '公開資訊觀測站查無公司基本資料');
  const v = (k) => {
    const x = r[k];
    const val = x && typeof x === 'object' ? (x.isHidden ? '' : x.value) : x;
    return val == null || val === '' || val === '-' ? null : String(val).trim();
  };
  return {
    name: v('companyName'), shortName: v('companyAbbreviation'), englishName: v('companyEnglishName')?.replace(/\s+/g, ' ') ?? null,
    market: v('marketName'), industry: v('industryCategory'),
    chairman: v('chairman'), president: v('president'),
    established: rocToIso(v('establishDate')), listed: rocToIso(v('listingDate')),
    capital: v('capitalAmount'), website: v('internetAddress'), address: v('address'),
    mainBusiness: tidyZh(v('mainBusiness')),
  };
}

// 重大訊息（今年與去年）
export function parseMaterialNews(html) {
  return html.split(/<tr[^>]*>/i).slice(1).map((row) => {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => decode(m[1]));
    if (cells.length < 5 || !/^\d+$/.test(cells[0])) return null;
    const date = rocToIso(cells[2]);
    return date ? { date, time: cells[3] || null, subject: cells[4] } : null;
  }).filter(Boolean);
}

async function materialNews(code) {
  const roc = new Date().getFullYear() - 1911;
  const lists = await Promise.all([roc, roc - 1].map(async (year) => {
    const html = await getText(`${MOPS_OLD}/ajax_t05st01`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ encodeURIComponent: '1', step: '1', firstin: '1', off: '1', queryName: 'co_id', inpuType: 'co_id', TYPEK: 'all', co_id: code, year: String(year) }).toString(),
      timeout: 15000,
    });
    if (/查詢過於頻繁/.test(html)) throw new HttpError(503, '公開資訊觀測站暫時限制查詢');
    return parseMaterialNews(html);
  }));
  return lists.flat().sort((a, b) => (`${a.date} ${a.time}` < `${b.date} ${b.time}` ? 1 : -1));
}

// ---------- 維基百科摘要 ----------
async function wikiSummary(titles, lang, mustInclude) {
  for (const t of titles.filter(Boolean)) {
    try {
      const j = await getJSON(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(t)}`, { timeout: 8000 });
      if (j?.type !== 'standard' || !j.extract) continue;
      // 避免抓到同名但不相干的條目
      if (mustInclude.length && !mustInclude.some((k) => k && j.extract.includes(k))) continue;
      return { text: j.extract, title: j.title, url: j.content_urls?.desktop?.page ?? null, source: '維基百科' };
    } catch { /* 換下一個標題 */ }
  }
  return null;
}

// ---------- 合作相關新聞（近 90 天） ----------
async function partnershipNews(name, symbol, tw) {
  const query = tw
    ? `${name} (合作 OR 攜手 OR 簽約 OR 結盟 OR 合資 OR 併購 OR 訂單 OR 供應鏈) when:90d`
    : `${symbol} ${name} (partnership OR partners OR deal OR agreement OR acquisition OR collaboration) when:90d`;
  const locale = tw ? 'hl=zh-TW&gl=TW&ceid=TW:zh-Hant' : 'hl=en-US&gl=US&ceid=US:en';
  const xml = await getText(`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&${locale}`, { timeout: 10000 });
  return parseRss(xml, { mustMatch: tw ? [name, symbol] : [symbol, name] }).filter((n) => isPartnership(n.title));
}

async function settle(p) { try { return await p; } catch (e) { return { error: e.message }; } }

export async function fetchProfile(symbol) {
  return cached(`profile:${symbol}`, 6 * 3600 * 1000, async () => {
    const [q] = await fetchQuotes([symbol]);
    if (!q || q.error) throw new HttpError(404, q?.error || `查無代號 ${symbol}`);
    const tw = isTwCode(symbol);

    if (tw) {
      const basic = await settle(cached(`mops:basic:${symbol}`, 7 * DAY, () => mopsBasic(symbol)));
      const shortName = basic.shortName || q.name;
      const fullName = basic.name?.replace(/股份有限公司$/, '');
      const [about, material, news] = await Promise.all([
        settle(cached(`wiki:zh:${symbol}`, 7 * DAY, () => wikiSummary([shortName, fullName, basic.name], 'zh', [shortName, fullName]))),
        settle(cached(`mops:material:${symbol}`, 6 * 3600 * 1000, () => materialNews(symbol))),
        settle(partnershipNews(shortName, symbol, true)),
      ]);
      const deals = [
        ...(Array.isArray(material) ? material.filter((m) => isPartnership(m.subject)).map((m) => ({ date: m.date, title: m.subject, kind: '重大訊息', source: '公開資訊觀測站', link: null })) : []),
        ...(Array.isArray(news) ? news.map((n) => ({ date: n.date.slice(0, 10), title: n.title, kind: '新聞', source: n.source, link: n.link })) : []),
      ].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 15);
      return {
        symbol, market: 'TW', name: shortName,
        basic: basic.error ? { error: basic.error } : basic,
        about: about?.error ? null : about,
        material: Array.isArray(material) ? material.slice(0, 10) : { error: material.error },
        deals,
        dealsError: news?.error && material?.error ? '合作消息暫時無法取得' : null,
        partners: extractPartners(deals.map((d) => d.title), [shortName, fullName, basic.englishName?.split(' ')[0]]),
        mopsLink: `${MOPS_OLD}/t05st01`,
        fetchedAt: Date.now(),
      };
    }

    const name = (q.fullName || q.name || symbol).replace(/,? (Inc|Corp|Corporation|Ltd|Co|Company|Holdings)\.?$/i, '');
    const [about, news] = await Promise.all([
      settle(cached(`wiki:en:${symbol}`, 7 * DAY, () => wikiSummary([q.fullName, name, `${name} Inc.`], 'en', [name.split(' ')[0]]))),
      settle(partnershipNews(name.split(' ')[0], symbol, false)),
    ]);
    const deals = Array.isArray(news) ? news.map((n) => ({ date: n.date.slice(0, 10), title: n.title, kind: '新聞', source: n.source, link: n.link })).slice(0, 15) : [];
    return {
      symbol, market: 'INTL', name: q.name,
      basic: { name: q.fullName, industry: null, website: null, exchange: q.exchange },
      about: about?.error ? null : about,
      material: { error: '重大訊息為台股公開資訊觀測站資料' },
      deals,
      dealsError: news?.error ?? null,
      partners: extractPartners(deals.map((d) => d.title), [name.split(' ')[0], symbol]),
      mopsLink: null,
      fetchedAt: Date.now(),
    };
  });
}
