// 基本面：月營收、季度損益、法說會。
// 台股：FinMind（月營收、季報）＋公開資訊觀測站（法說會）；其他市場：Yahoo Finance 季報。

import { cached, getJSON, getText, HttpError, isTwCode, twExchangeOf, fetchHistory } from './sources.js';
import { loadStockInstitutional } from './instdaily.js';
import { loadStockMargin } from './margindaily.js';

const FINMIND = 'https://api.finmindtrade.com/api/v4/data';
const MOPS = 'https://mopsov.twse.com.tw';
const YAHOO = 'https://query1.finance.yahoo.com';
const HOUR = 3600 * 1000;

const isoDaysAgo = (days) => new Date(Date.now() - days * 86400 * 1000).toISOString().slice(0, 10);

// FinMind 額度用完會回 402：之後 10 分鐘內不再打過去（一直重打只會讓額度更難恢復）
const FM_COOLDOWN = 10 * 60 * 1000;
let fmBlockedUntil = 0;
async function finmind(dataset, id, start) {
  if (Date.now() < fmBlockedUntil) throw new HttpError(503, `FinMind 每小時免費額度已用完，約 ${Math.ceil((fmBlockedUntil - Date.now()) / 60000)} 分鐘後自動重試`);
  const headers = process.env.FINMIND_TOKEN ? { Authorization: `Bearer ${process.env.FINMIND_TOKEN}` } : {};
  let j;
  try {
    j = await getJSON(`${FINMIND}?dataset=${dataset}&data_id=${encodeURIComponent(id)}&start_date=${start}`, { headers, timeout: 15000 });
  } catch (e) {
    if (e.upstream === 402) {
      fmBlockedUntil = Date.now() + FM_COOLDOWN;
      throw new HttpError(503, 'FinMind 每小時免費額度已用完，約 10 分鐘後自動重試');
    }
    throw e;
  }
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

// ---------- 外資持股比例、借券賣出餘額 ----------
export function buildHolding(rows) {
  return rows
    .filter((r) => Number.isFinite(r.ForeignInvestmentSharesRatio))
    .map((r) => ({ date: r.date, ratio: r.ForeignInvestmentSharesRatio }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

// 原始資料單位是股，換成張；借券賣出餘額是「借股票來賣、還沒買回」的部位
export function buildSbl(rows) {
  return rows
    .filter((r) => Number.isFinite(r.SBLShortSalesCurrentDayBalance))
    .map((r) => ({
      date: r.date,
      balance: r.SBLShortSalesCurrentDayBalance / 1000,
      change: Number.isFinite(r.SBLShortSalesPreviousDayBalance) ? (r.SBLShortSalesCurrentDayBalance - r.SBLShortSalesPreviousDayBalance) / 1000 : null,
    }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

// 當沖成交量（張）。當天還沒公布時 FinMind 會先給一筆 0，去掉
export function buildDayTrade(rows) {
  const out = rows
    .filter((r) => Number.isFinite(r.Volume))
    .map((r) => ({ date: r.date, volume: r.Volume / 1000 }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  while (out.length && out.at(-1).volume === 0) out.pop();
  return out;
}

// ---------- 股利與填息 ----------
// events：除權息結果（每次的除息日、除息前收盤）；policies：股利政策（所屬年度、現金／股票股利）
// bars：日 K，用來算填息天數（收盤價回到除息前收盤價所需的交易日數）
export function buildDividends(events, policies, bars) {
  const byExDate = new Map();
  for (const p of policies) {
    const cash = (p.CashEarningsDistribution ?? 0) + (p.CashStatutorySurplus ?? 0);
    const stock = (p.StockEarningsDistribution ?? 0) + (p.StockStatutorySurplus ?? 0);
    for (const d of [p.CashExDividendTradingDate, p.StockExDividendTradingDate]) {
      if (d && !byExDate.has(d)) byExDate.set(d, { period: p.year, cash, stock });
    }
  }
  const idx = new Map(bars.map((b, i) => [b.time, i]));
  return events
    .filter((e) => e.before_price > 0)
    .map((e) => {
      const p = byExDate.get(e.date);
      const cash = p ? p.cash : /息/.test(e.stock_or_cache_dividend) && !/權/.test(e.stock_or_cache_dividend) ? e.stock_and_cache_dividend : 0;
      const stock = p ? p.stock : 0;
      let fillDays = null, daysSince = null;
      // 除權息日可能不是交易日，找當天或之後的第一根 K 棒
      let start = idx.get(e.date);
      if (start == null) start = bars.findIndex((b) => b.time >= e.date);
      if (start != null && start >= 0) {
        daysSince = bars.length - start;
        for (let i = start; i < bars.length; i++) {
          if (bars[i].close >= e.before_price) { fillDays = i - start + 1; break; }
        }
      }
      return {
        exDate: e.date,
        period: p?.period ?? null,
        type: e.stock_or_cache_dividend,
        cash: +cash.toFixed(4),
        stock: +stock.toFixed(4),
        beforePrice: e.before_price,
        referencePrice: e.reference_price,
        yield: cash ? cash / e.before_price : null,
        fillDays,
        daysSince,
      };
    })
    // 沒有配發任何股利、參考價也沒變的紀錄（例如純減資）不列入
    .filter((d) => d.cash > 0 || d.stock > 0 || d.referencePrice < d.beforePrice)
    .sort((a, b) => (a.exDate < b.exDate ? 1 : -1));
}

// ---------- 現金流量（財報為年初累計數，換算成單季） ----------
export function buildCashflow(rows, quarterly = []) {
  const cum = new Map(); // date -> {ocf, capex}
  for (const r of rows) {
    const k = r.type === 'CashFlowsFromOperatingActivities' ? 'ocf' : r.type === 'PropertyAndPlantAndEquipment' ? 'capex' : null;
    if (!k) continue;
    if (!cum.has(r.date)) cum.set(r.date, {});
    cum.get(r.date)[k] = r.value;
  }
  const dates = [...cum.keys()].sort();
  const ni = new Map(quarterly.map((q) => [q.endDate, q.netIncome]));
  return dates.map((date) => {
    const { year, quarter } = quarterOf(date);
    const cur = cum.get(date);
    // 前一季（同年度）的累計數；Q1 不用減
    const prevDate = quarter > 1 ? dates.find((d) => quarterOf(d).year === year && quarterOf(d).quarter === quarter - 1) : null;
    if (quarter > 1 && !prevDate) return null; // 缺前一季就無法換算
    const prev = prevDate ? cum.get(prevDate) : {};
    const single = (k) => (cur[k] != null ? cur[k] - (prev[k] ?? 0) : null);
    const ocf = single('ocf'), capex = single('capex');
    const netIncome = ni.get(date) ?? null;
    return {
      label: `${year} Q${quarter}`, endDate: date, ocf, capex,
      fcf: ocf != null ? ocf + (capex ?? 0) : null,
      netIncome,
      // 淨利接近 0 時比值會爆量，沒有參考價值
      ocfToNi: ocf != null && netIncome > 0 && Math.abs(ocf / netIncome) <= 10 ? ocf / netIncome : null,
    };
  }).filter(Boolean);
}

// ---------- 財務體質 ----------
export function buildBalance(rows, quarterly = []) {
  const want = ['TotalAssets', 'Liabilities', 'CurrentAssets', 'CurrentLiabilities', 'EquityAttributableToOwnersOfParent', 'CashAndCashEquivalents', 'Inventories'];
  const byDate = new Map();
  for (const r of rows) {
    if (!want.includes(r.type)) continue;
    if (!byDate.has(r.date)) byDate.set(r.date, {});
    byDate.get(r.date)[r.type] = r.value;
  }
  const dates = [...byDate.keys()].sort();
  const niByDate = new Map(quarterly.map((q) => [q.endDate, q.netIncome]));
  return dates.map((date, i) => {
    const v = byDate.get(date), { year, quarter } = quarterOf(date);
    // ROE（近四季）：近四季歸屬母公司淨利 ÷ 期初期末平均權益
    const last4 = dates.slice(Math.max(0, i - 3), i + 1).map((d) => niByDate.get(d));
    const yearAgo = dates[i - 4] ? byDate.get(dates[i - 4]).EquityAttributableToOwnersOfParent : null;
    const eq = v.EquityAttributableToOwnersOfParent;
    const roe = last4.length === 4 && last4.every((x) => x != null) && eq && yearAgo
      ? last4.reduce((a, x) => a + x, 0) / ((eq + yearAgo) / 2) : null;
    return {
      label: `${year} Q${quarter}`, endDate: date,
      debtRatio: v.Liabilities != null && v.TotalAssets ? v.Liabilities / v.TotalAssets : null,
      currentRatio: v.CurrentAssets != null && v.CurrentLiabilities ? v.CurrentAssets / v.CurrentLiabilities : null,
      roe,
      cash: v.CashAndCashEquivalents ?? null,
      inventories: v.Inventories ?? null,
      equity: eq ?? null,
    };
  });
}

// ---------- 對外 ----------
// 每份資料附上抓取時間，前端用來標示「資料更新於」
// 更新失敗時沿用上一次成功的資料（標記 stale），前端仍會顯示「資料更新於」的時間
const lastGood = new Map();
function load(key, ttl, fn) {
  return cached(key, ttl, async () => ({ items: await fn(), fetchedAt: Date.now() }))
    .then(({ items, fetchedAt }) => {
      lastGood.set(key, { data: items, fetchedAt });
      if (lastGood.size > 3000) lastGood.delete(lastGood.keys().next().value);
      return { data: items, fetchedAt };
    })
    .catch((e) => {
      const prev = lastGood.get(key);
      return prev ? { ...prev, stale: true } : { error: e.message };
    });
}

export async function fetchFundamentals(symbol) {
  if (isTwCode(symbol)) {
    const [monthly, quarterly, conferences] = await Promise.all([
      loadTwRevenue(symbol),
      loadTwQuarterly(symbol),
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

// 季度損益：基本面與長期體質（現金流／淨利、ROE）共用同一份快取
function loadTwQuarterly(symbol) {
  return load(`fm:fs:${symbol}`, 12 * HOUR, async () => buildQuarterlyFinmind(await finmind('TaiwanStockFinancialStatements', symbol, isoDaysAgo(365 * 3 + 100))));
}

export async function fetchLongTerm(symbol) {
  if (!isTwCode(symbol)) {
    const error = '股利、現金流量與財務體質目前只支援台股';
    return { symbol, dividends: { error }, cashflow: { error }, balance: { error }, sources: [] };
  }
  const quarterly = await loadTwQuarterly(symbol);
  const q = quarterly.data ?? [];
  const [dividends, cashflow, balance] = await Promise.all([
    load(`fm:div:${symbol}`, 12 * HOUR, async () => {
      const start = isoDaysAgo(365 * 8);
      const [events, policies, hist] = await Promise.all([
        finmind('TaiwanStockDividendResult', symbol, start),
        finmind('TaiwanStockDividend', symbol, start),
        fetchHistory(symbol, '10y'),
      ]);
      return buildDividends(events, policies, hist.bars);
    }),
    load(`fm:cf:${symbol}`, 12 * HOUR, async () => buildCashflow(await finmind('TaiwanStockCashFlowsStatement', symbol, isoDaysAgo(365 * 3 + 100)), q)),
    load(`fm:bs:${symbol}`, 12 * HOUR, async () => buildBalance(await finmind('TaiwanStockBalanceSheet', symbol, isoDaysAgo(365 * 3 + 100)), q)),
  ]);
  return { symbol, dividends, cashflow, balance, sources: ['FinMind（股利、現金流量表、資產負債表）', 'Yahoo Finance（填息天數所用股價）'] };
}

// 個別資料的載入函式：單一股票頁與自選股總覽共用同一份快取
export const loadTwRevenue = (symbol) => load(`fm:rev:${symbol}`, 6 * HOUR, async () => buildMonthly(await finmind('TaiwanStockMonthRevenue', symbol, isoDaysAgo(365 * 3 + 40))));
export const loadTwValuation = (symbol) => load(`fm:per:${symbol}`, 6 * HOUR, async () => buildValuation(await finmind('TaiwanStockPER', symbol, isoDaysAgo(365 * 5))));
// 個股三大法人改用證交所／櫃買中心的每日全市場資料（lib/instdaily.js），不再依賴 FinMind
export const loadTwInstitutional = async (symbol) => {
  try {
    const r = await loadStockInstitutional(symbol);
    return { data: r.data, fetchedAt: Date.now(), partial: !r.complete };
  } catch (e) {
    return { error: e.message };
  }
};
// 個股融資融券同樣改用證交所／櫃買中心的每日全市場資料（lib/margindaily.js）
export const loadTwMargin = async (symbol) => {
  try {
    const r = await loadStockMargin(symbol);
    return { data: r.data, fetchedAt: Date.now(), partial: !r.complete };
  } catch (e) {
    return { error: e.message };
  }
};

// ---------- 本益比河流圖 ----------
// 每天的近四季 EPS ＝ 收盤價 ÷ 證交所公布的本益比；河道倍數取近 5 年本益比的 10／30／50／70／90 百分位
export function buildRiver(valRows, bars) {
  const perByDate = new Map(valRows.filter((r) => r.per > 0 && r.per <= 100).map((r) => [r.date, r.per]));
  const points = [];
  for (const b of bars) {
    const per = perByDate.get(b.time);
    if (per) points.push({ date: b.time, close: b.close, eps: +(b.close / per).toFixed(4) });
  }
  if (points.length < 60) return null;
  const pers = [...perByDate.values()].sort((a, b) => a - b);
  const q = (p) => pers[Math.min(pers.length - 1, Math.floor((pers.length - 1) * p))];
  // 取整到好讀的數字：10 倍以下取 0.5，以上取整數；去重後由小到大
  const nice = (v) => (v < 10 ? Math.round(v * 2) / 2 : Math.round(v));
  const multiples = [...new Set([0.1, 0.3, 0.5, 0.7, 0.9].map((p) => nice(q(p))))].sort((a, b) => a - b);
  return { multiples, points };
}

export async function fetchChips(symbol) {
  if (!isTwCode(symbol)) {
    const error = '評價區間與籌碼資料目前只支援台股';
    return { symbol, valuation: { error }, institutional: { error }, margin: { error }, river: { error }, holding: { error }, sbl: { error }, daytrade: { error }, sources: [] };
  }
  const [valuation, institutional, margin, holding, sbl, daytrade] = await Promise.all([
    loadTwValuation(symbol),
    loadTwInstitutional(symbol),
    loadTwMargin(symbol),
    load(`fm:hold:${symbol}`, 6 * HOUR, async () => buildHolding(await finmind('TaiwanStockShareholding', symbol, isoDaysAgo(200)))),
    load(`fm:sbl:${symbol}`, 6 * HOUR, async () => buildSbl(await finmind('TaiwanDailyShortSaleBalances', symbol, isoDaysAgo(200)))),
    load(`fm:dt:${symbol}`, 6 * HOUR, async () => buildDayTrade(await finmind('TaiwanStockDayTrading', symbol, isoDaysAgo(60)))),
  ]);
  let river;
  try {
    if (valuation.error) throw new Error(valuation.error);
    const hist = await fetchHistory(symbol, '5y');
    const r = buildRiver(valuation.data, hist.bars);
    river = r ? { data: r, fetchedAt: valuation.fetchedAt } : { error: '本益比資料不足，或近年多為虧損，無法畫河流圖' };
  } catch (e) {
    river = { error: e.message };
  }
  return { symbol, valuation, institutional, margin, river, holding, sbl, daytrade, sources: ['FinMind（證交所／櫃買中心盤後資料）', '證交所／櫃買中心（三大法人買賣超日報、融資融券餘額）'] };
}
