// 基本面：月營收、季度損益、法說會。
// 台股：FinMind（月營收、季報）＋公開資訊觀測站（法說會）；其他市場：Yahoo Finance 季報。

import { cached, getJSON, getText, HttpError, isTwCode, twExchangeOf } from './sources.js';

const FINMIND = 'https://api.finmindtrade.com/api/v4/data';
const MOPS = 'https://mopsov.twse.com.tw';
const YAHOO = 'https://query1.finance.yahoo.com';
const HOUR = 3600 * 1000;

const isoDaysAgo = (days) => new Date(Date.now() - days * 86400 * 1000).toISOString().slice(0, 10);

async function finmind(dataset, id, start) {
  const headers = process.env.FINMIND_TOKEN ? { Authorization: `Bearer ${process.env.FINMIND_TOKEN}` } : {};
  const j = await getJSON(`${FINMIND}?dataset=${dataset}&data_id=${encodeURIComponent(id)}&start_date=${start}`, { headers, timeout: 15000 });
  if (j.status !== 200) throw new HttpError(502, `FinMind：${j.msg || '查詢失敗'}`);
  return j.data || [];
}

// ---------- 月營收 ----------
export function buildMonthly(rows) {
  const byKey = new Map();
  for (const r of rows) {
    if (r.revenue_year && r.revenue_month && r.revenue != null) byKey.set(r.revenue_year * 12 + r.revenue_month - 1, r.revenue);
  }
  const keys = [...byKey.keys()].sort((a, b) => a - b);
  const growth = (cur, prev) => (prev ? cur / prev - 1 : null);
  return keys.map((k) => {
    const year = Math.floor(k / 12), month = (k % 12) + 1, revenue = byKey.get(k);
    let ytd = 0, ytdPrev = 0, complete = true;
    for (let m = 0; m < month; m++) {
      const cur = byKey.get(year * 12 + m), prev = byKey.get((year - 1) * 12 + m);
      if (cur == null || prev == null) complete = false;
      ytd += cur ?? 0;
      ytdPrev += prev ?? 0;
    }
    return {
      period: `${year}-${String(month).padStart(2, '0')}`,
      year, month, revenue,
      mom: growth(revenue, byKey.get(k - 1)),
      yoy: growth(revenue, byKey.get(k - 12)),
      ytd: complete ? ytd : null,
      ytdYoy: complete ? growth(ytd, ytdPrev) : null,
    };
  });
}

// ---------- 季度損益 ----------
function withRatios(list) {
  const pct = (a, b) => (a != null && b ? a / b : null);
  const growth = (cur, prev) => (cur != null && prev ? (cur - prev) / Math.abs(prev) : null);
  return list.map((q, i) => {
    const prevQ = list[i - 1], prevY = list.find((x) => x.year === q.year - 1 && x.quarter === q.quarter);
    return {
      ...q,
      grossMargin: pct(q.grossProfit, q.revenue),
      operatingMargin: pct(q.operatingIncome, q.revenue),
      netMargin: pct(q.netIncome, q.revenue),
      revenueQoq: growth(q.revenue, prevQ?.revenue),
      revenueYoy: growth(q.revenue, prevY?.revenue),
      epsYoy: growth(q.eps, prevY?.eps),
      grossMarginPrevQ: pct(prevQ?.grossProfit, prevQ?.revenue),
    };
  });
}

const quarterOf = (iso) => ({ year: +iso.slice(0, 4), quarter: Math.ceil(+iso.slice(5, 7) / 3) });

export function buildQuarterlyFinmind(rows) {
  const byDate = new Map();
  for (const r of rows) {
    if (!byDate.has(r.date)) byDate.set(r.date, {});
    byDate.get(r.date)[r.type] = r.value;
  }
  const list = [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, v]) => ({
      ...quarterOf(date),
      label: `${date.slice(0, 4)} Q${quarterOf(date).quarter}`,
      endDate: date,
      revenue: v.Revenue ?? null,
      grossProfit: v.GrossProfit ?? null,
      operatingIncome: v.OperatingIncome ?? null,
      netIncome: v.EquityAttributableToOwnersOfParent ?? v.IncomeAfterTaxes ?? null,
      eps: v.EPS ?? null,
    }))
    .filter((q) => q.revenue != null);
  return withRatios(list);
}

export function buildQuarterlyYahoo(j) {
  const field = {
    quarterlyTotalRevenue: 'revenue', quarterlyGrossProfit: 'grossProfit',
    quarterlyOperatingIncome: 'operatingIncome', quarterlyNetIncome: 'netIncome', quarterlyDilutedEPS: 'eps',
  };
  const byDate = new Map();
  for (const r of j?.timeseries?.result || []) {
    const type = r.meta?.type?.[0];
    for (const x of r[type] || []) {
      if (!x?.asOfDate || x.periodType !== '3M') continue;
      if (!byDate.has(x.asOfDate)) byDate.set(x.asOfDate, {});
      byDate.get(x.asOfDate)[field[type]] = x.reportedValue?.raw ?? null;
    }
  }
  const list = [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, v]) => ({
      ...quarterOf(date),
      label: `${date.slice(0, 4)} Q${quarterOf(date).quarter}`,
      endDate: date,
      revenue: v.revenue ?? null, grossProfit: v.grossProfit ?? null,
      operatingIncome: v.operatingIncome ?? null, netIncome: v.netIncome ?? null, eps: v.eps ?? null,
    }))
    .filter((q) => q.revenue != null);
  return withRatios(list);
}

// ---------- 法說會（公開資訊觀測站 t100sb02_1） ----------
const decode = (s) => s
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

const rocDate = (s) => {
  const m = s?.match(/(\d{2,3})\/(\d{1,2})\/(\d{1,2})/);
  return m ? `${+m[1] + 1911}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
};

export function parseConferences(html) {
  const rows = html.split(/<tr class='(?:even|odd)' data-type='body'\s*>/).slice(1);
  return rows.map((row) => {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
    if (cells.length < 9) return null;
    const [startRaw, endRaw] = decode(cells[2]).split('至');
    const file = (c) => c?.match(/fileName\.value="([^"]+)"/)?.[1] ?? null;
    const zh = file(cells[6]), en = file(cells[7]);
    const summary = decode(cells[5]);
    const date = rocDate(startRaw);
    if (!date) return null;
    return {
      date,
      endDate: rocDate(endRaw) || null,
      time: decode(cells[3]) || null,
      place: decode(cells[4]),
      summary,
      // 公布財報或業績展望的才是公司自己的財報法說；其餘多半是受邀參加券商論壇
      earnings: /財務報告|財報|營運成果|營運績效|業績|營運概況|\d{4}\s*Q[1-4]|第[一二三四1-4]季/i.test(summary) && !/受邀|邀請|應邀/.test(summary),
      slidesZh: zh ? `${MOPS}/nas/STR/${zh}` : null,
      slidesEn: en ? `${MOPS}/nas/STR/${en}` : null,
      website: cells[8]?.match(/href='([^']+)'/)?.[1] ?? null,
    };
  }).filter(Boolean);
}

async function fetchConferences(code) {
  const ex = await twExchangeOf(code);
  const rocYear = new Date().getFullYear() - 1911;
  const years = [rocYear, rocYear - 1];
  const lists = await Promise.all(years.map(async (y) => {
    const html = await getText(`${MOPS}/mops/web/ajax_t100sb02_1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ encodeURIComponent: '1', step: '1', firstin: '1', off: '1', TYPEK: ex === 'otc' ? 'otc' : 'sii', year: String(y), month: 'all', co_id: code }).toString(),
      timeout: 15000,
    });
    if (/查詢過於頻繁|頁面無法執行/.test(html)) throw new HttpError(503, '公開資訊觀測站暫時限制查詢，請稍後再試');
    return parseConferences(html);
  }));
  const seen = new Set();
  return lists.flat()
    .filter((c) => { const k = `${c.date}|${c.place}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}

// ---------- 評價（本益比、股價淨值比、殖利率） ----------
export function buildValuation(rows) {
  return rows
    .map((r) => ({ date: r.date, per: r.PER > 0 ? r.PER : null, pbr: r.PBR > 0 ? r.PBR : null, dy: r.dividend_yield >= 0 ? r.dividend_yield : null }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

// ---------- 籌碼（三大法人、融資融券） ----------
const INST_GROUP = {
  Foreign_Investor: 'foreign', Foreign_Dealer_Self: 'foreign',
  Investment_Trust: 'trust',
  Dealer_self: 'dealer', Dealer_Hedging: 'dealer',
};

// 每日買賣超，單位：張
export function buildInstitutional(rows) {
  const byDate = new Map();
  for (const r of rows) {
    const g = INST_GROUP[r.name];
    if (!g) continue;
    if (!byDate.has(r.date)) byDate.set(r.date, { date: r.date, foreign: 0, trust: 0, dealer: 0 });
    byDate.get(r.date)[g] += ((r.buy ?? 0) - (r.sell ?? 0)) / 1000;
  }
  return [...byDate.values()]
    .map((d) => ({ ...d, foreign: Math.round(d.foreign), trust: Math.round(d.trust), dealer: Math.round(d.dealer), total: Math.round(d.foreign + d.trust + d.dealer) }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function buildMargin(rows) {
  return rows
    .map((r) => ({
      date: r.date,
      margin: r.MarginPurchaseTodayBalance ?? null,
      marginChange: r.MarginPurchaseTodayBalance != null && r.MarginPurchaseYesterdayBalance != null ? r.MarginPurchaseTodayBalance - r.MarginPurchaseYesterdayBalance : null,
      short: r.ShortSaleTodayBalance ?? null,
      shortChange: r.ShortSaleTodayBalance != null && r.ShortSaleYesterdayBalance != null ? r.ShortSaleTodayBalance - r.ShortSaleYesterdayBalance : null,
    }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

// ---------- 對外 ----------
// 每份資料附上抓取時間，前端用來標示「資料更新於」
function load(key, ttl, fn) {
  return cached(key, ttl, async () => ({ items: await fn(), fetchedAt: Date.now() }))
    .then(({ items, fetchedAt }) => ({ data: items, fetchedAt }))
    .catch((e) => ({ error: e.message }));
}

export async function fetchFundamentals(symbol) {
  if (isTwCode(symbol)) {
    const [monthly, quarterly, conferences] = await Promise.all([
      load(`fm:rev:${symbol}`, 6 * HOUR, async () => buildMonthly(await finmind('TaiwanStockMonthRevenue', symbol, isoDaysAgo(365 * 3 + 40)))),
      load(`fm:fs:${symbol}`, 12 * HOUR, async () => buildQuarterlyFinmind(await finmind('TaiwanStockFinancialStatements', symbol, isoDaysAgo(365 * 3 + 100)))),
      load(`mops:conf:${symbol}`, 12 * HOUR, () => fetchConferences(symbol)),
    ]);
    return {
      symbol, market: 'TW', currency: 'TWD', monthly, quarterly, conferences,
      sources: ['FinMind（月營收、季報）', '公開資訊觀測站（法說會）'],
    };
  }
  const quarterly = await load(`yf:fund:${symbol}`, 12 * HOUR, async () => {
    const now = Math.floor(Date.now() / 1000);
    const types = 'quarterlyTotalRevenue,quarterlyGrossProfit,quarterlyOperatingIncome,quarterlyNetIncome,quarterlyDilutedEPS';
    const j = await getJSON(`${YAHOO}/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(symbol)}?type=${types}&period1=${now - 3 * 365 * 86400}&period2=${now}`);
    return buildQuarterlyYahoo(j);
  });
  return {
    symbol, market: 'INTL', currency: null,
    monthly: { error: '月營收為台股特有的公告資料' },
    quarterly,
    conferences: { error: '法說會資料目前只支援台股' },
    sources: ['Yahoo Finance（季報）'],
  };
}

export async function fetchChips(symbol) {
  if (!isTwCode(symbol)) {
    const error = '評價區間與籌碼資料目前只支援台股';
    return { symbol, valuation: { error }, institutional: { error }, margin: { error }, sources: [] };
  }
  const [valuation, institutional, margin] = await Promise.all([
    load(`fm:per:${symbol}`, 6 * HOUR, async () => buildValuation(await finmind('TaiwanStockPER', symbol, isoDaysAgo(365 * 5)))),
    load(`fm:inst:${symbol}`, 2 * HOUR, async () => buildInstitutional(await finmind('TaiwanStockInstitutionalInvestorsBuySell', symbol, isoDaysAgo(200)))),
    load(`fm:margin:${symbol}`, 2 * HOUR, async () => buildMargin(await finmind('TaiwanStockMarginPurchaseShortSale', symbol, isoDaysAgo(200)))),
  ]);
  return { symbol, valuation, institutional, margin, sources: ['FinMind（證交所／櫃買中心盤後資料）'] };
}
