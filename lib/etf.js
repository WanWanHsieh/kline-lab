// ETF 專屬資訊：折溢價與受益權單位數（證交所 ETF 預估淨值）、前幾大成分股（Yahoo）。

import { cached, getJSON, getText, HttpError, isTwCode, twStockList } from './sources.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const num = (x) => { const v = typeof x === 'number' ? x : parseFloat(x); return Number.isFinite(v) ? v : null; };

// 證交所 all_etf.txt：a 代號、c 已發行單位數、d 單位數增減、e 市價、f 預估淨值、g 折溢價 %、h 前日淨值、i 日期、j 時間
export function parseEtfNav(j, code) {
  for (const g of j?.a1 ?? []) {
    for (const r of g?.msgArray ?? []) {
      if (r.a !== code) continue;
      const d = String(r.i || '');
      return {
        price: num(r.e), nav: num(r.f), premium: num(r.g) == null ? null : num(r.g) / 100, prevNav: num(r.h),
        // 單位數偶爾是 1 之類的錯誤值，太小就當作沒有
        units: num(r.c) > 1e5 ? num(r.c) : null, unitsChange: num(r.c) > 1e5 ? num(r.d) : null,
        date: d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : null, time: r.j || null,
      };
    }
  }
  return null;
}

const navAll = () => cached('twse:etfnav', 60 * 1000, () => getJSON('https://mis.twse.com.tw/stock/data/all_etf.txt', { timeout: 10000 }));

// Yahoo 的 quoteSummary 要先拿 cookie 與 crumb（6 小時內共用）
function yahooAuth() {
  return cached('yahoo:crumb', 6 * 3600 * 1000, async () => {
    const r = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(8000) }).catch(() => null);
    const cookie = (r?.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    if (!cookie) throw new HttpError(502, 'Yahoo 連線失敗');
    const crumb = await getText('https://query2.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, Cookie: cookie } });
    if (!crumb || crumb.length > 40 || /</.test(crumb)) throw new HttpError(502, 'Yahoo 驗證失敗');
    return { cookie, crumb };
  });
}

export function parseHoldings(j, names) {
  const t = j?.quoteSummary?.result?.[0]?.topHoldings;
  if (!t?.holdings?.length) return null;
  return {
    stock: t.stockPosition?.raw ?? null, bond: t.bondPosition?.raw ?? null, cash: t.cashPosition?.raw ?? null,
    holdings: t.holdings.map((h) => {
      const code = String(h.symbol || '').replace(/\.TWO?$/, '');
      return { symbol: code, name: names.get(code) ?? h.holdingName, weight: h.holdingPercent?.raw ?? null };
    }),
  };
}

function holdings(code, exchange) {
  return cached(`yahoo:holdings:${code}`, 12 * 3600 * 1000, async () => {
    const { cookie, crumb } = await yahooAuth();
    const ysym = `${code}.${exchange === '上櫃' ? 'TWO' : 'TW'}`;
    const j = await getJSON(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${ysym}?modules=topHoldings&crumb=${encodeURIComponent(crumb)}`, { headers: { 'User-Agent': UA, Cookie: cookie } });
    const names = new Map((await twStockList().catch(() => [])).map((s) => [s.symbol, s.name]));
    return parseHoldings(j, names);
  });
}

export async function fetchEtf(symbol) {
  if (!isTwCode(symbol)) throw new HttpError(400, 'ETF 資訊目前只支援台股');
  const info = (await twStockList().catch(() => [])).find((s) => s.symbol === symbol);
  if (info && !info.isEtf) throw new HttpError(404, '不是 ETF');
  const [nav, hold] = await Promise.allSettled([navAll().then((j) => parseEtfNav(j, symbol)), holdings(symbol, info?.exchange)]);
  const out = { symbol, name: info?.name ?? symbol, nav: nav.value ?? null, holdings: hold.value ?? null, sources: ['證交所（預估淨值）', 'Yahoo Finance（成分股）'] };
  if (!out.nav && !out.holdings) throw new HttpError(404, '查無 ETF 淨值與成分股資料');
  return out;
}
