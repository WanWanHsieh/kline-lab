// 產業比較：個股、所屬類股指數、加權指數在近 5／20／60 個交易日的漲跌幅。
// 類股指數取自證交所每日收盤（MI_INDEX），同一天的資料所有股票共用一份快取。

import { cached, getJSON, HttpError, isTwCode, fetchHistory, twStockList } from './sources.js';

const HOUR = 3600 * 1000;
const MARKET = '發行量加權股價指數';
// 範圍太廣的分類放到最後才用（例如台積電同時屬於半導體業與電子工業，取半導體）
const BROAD = new Set(['電子工業', '化學生技醫療', '其他']);
// FinMind 產業名稱與證交所類股指數名稱不一致的部分
const ALIAS = { 電子工業: '電子工業', 化學生技醫療: '化學生技醫療', 觀光事業: '觀光餐旅', 金融業: '金融保險', 其他電子類: '其他電子' };

export function sectorIndexName(industries, available) {
  const ordered = [...industries.filter((c) => !BROAD.has(c)), ...industries.filter((c) => BROAD.has(c))];
  for (const c of ordered) {
    const name = `${ALIAS[c] ?? c.replace(/(工業|業|類)$/, '')}類指數`;
    if (available.has(name)) return { industry: c, index: name };
  }
  return null;
}

// 某一天所有價格指數的收盤：Map(指數名稱 → 收盤)。休市或還沒公布時丟錯（不快取）
export function parseIndexDay(j) {
  if (j?.stat && j.stat !== 'OK') throw new HttpError(404, '當日無指數資料');
  const t = (j?.tables || []).find((x) => /價格指數\(臺灣證券交易所\)/.test(x.title || ''));
  if (!t?.data?.length) throw new HttpError(404, '當日無指數資料');
  const m = new Map();
  for (const r of t.data) {
    const v = parseFloat(String(r[1]).replace(/,/g, ''));
    if (Number.isFinite(v)) m.set(r[0], v);
  }
  return m;
}

export function indexDay(date) {
  const d8 = date.replace(/-/g, '');
  const today = new Date(Date.now() + 8 * HOUR).toISOString().slice(0, 10) === date;
  return cached(`twse:ind:${d8}`, today ? 10 * 60 * 1000 : 24 * HOUR, async () =>
    parseIndexDay(await getJSON(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${d8}&type=IND&response=json`, { timeout: 12000 })));
}

export function sectorReturns(bars, end, days, idx) {
  return days.map((k) => {
    const s = end - k;
    if (s < 0 || !idx[k]) return { days: k, stock: null, sector: null, market: null };
    const [a, b] = [idx[k], idx[0]];
    const r = (x, y) => (Number.isFinite(x) && Number.isFinite(y) && x ? y / x - 1 : null);
    return {
      days: k,
      stock: r(bars[s].close, bars[end].close),
      sector: r(a.sector, b.sector),
      market: r(a.market, b.market),
    };
  });
}

export async function fetchSector(symbol) {
  if (!isTwCode(symbol)) throw new HttpError(400, '產業比較目前只支援台股');
  const info = (await twStockList()).find((s) => s.symbol === symbol);
  if (!info?.industries?.length || info.isEtf) throw new HttpError(404, 'ETF 或查無產業分類，無法做產業比較');
  return cached(`sector:${symbol}`, 30 * 60 * 1000, async () => {
    const { bars } = await fetchHistory(symbol, '1y');
    if (bars.length < 6) throw new HttpError(404, '交易日數不足');
    // 盤中或剛收盤時證交所還沒公布當天的類股指數，就以前一個交易日為基準
    let end = bars.length - 1, last;
    try { last = await indexDay(bars[end].time); } catch { end -= 1; last = await indexDay(bars[end].time); }
    const pick = sectorIndexName(info.industries, last);
    if (!pick) throw new HttpError(404, `「${info.industries.join('、')}」沒有對應的類股指數`);
    const days = [5, 20, 60];
    const val = (m) => ({ sector: m.get(pick.index), market: m.get(MARKET) });
    const idx = { 0: val(last) };
    await Promise.all(days.map(async (k) => {
      if (end - k < 0) return;
      try { idx[k] = val(await indexDay(bars[end - k].time)); } catch { /* 該日缺資料就略過這個區間 */ }
    }));
    return {
      symbol, name: info.name, exchange: info.exchange, industry: pick.industry, index: pick.index,
      asOf: bars[end].time, rows: sectorReturns(bars, end, days, idx),
      note: info.exchange === '上櫃' ? '上櫃股票以證交所（上市）同類股指數比較' : null,
    };
  });
}
