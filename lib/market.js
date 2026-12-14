// 大盤籌碼：三大法人在台指期（臺股期貨）的未平倉淨口數，資料取自期交所 OpenAPI（每個交易日盤後更新）。

import { cached, getJSON, getText, HttpError } from './sources.js';

const URL = 'https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate';
const num = (x) => { const v = parseFloat(String(x ?? '').replace(/,/g, '')); return Number.isFinite(v) ? v : null; };
const NAME = { 外資及陸資: 'foreign', 外資: 'foreign', 投信: 'trust', 自營商: 'dealer' };

// 期交所 OpenAPI 有時回 JSON、有時回 CSV（中文欄名），都轉成 JSON 版的欄位名稱
const CSV_KEYS = { 日期: 'Date', 商品名稱: 'ContractCode', 身份別: 'Item', 多空交易口數淨額: 'TradingVolume(Net)', 多空未平倉口數淨額: 'OpenInterest(Net)' };
// 解析單行 CSV：支援雙引號欄位（引號內可含逗號，"" 代表一個引號）
export function splitCsvLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}
export function parseTaifexRows(text) {
  const t = String(text || '').replace(/^﻿/, '').trim();
  if (t.startsWith('[')) return JSON.parse(t);
  const [head, ...lines] = t.split(/\r?\n/);
  const cols = splitCsvLine(head).map((h) => CSV_KEYS[h.trim()] ?? h.trim());
  return lines.filter(Boolean).map((l) => Object.fromEntries(splitCsvLine(l).map((v, i) => [cols[i], v.trim()])));
}

export function parseFuturesOI(rows) {
  const tx = (rows || []).filter((r) => r.ContractCode === '臺股期貨');
  if (!tx.length) return null;
  // API 若回多日資料，只彙整最新日期的列
  const latest = tx.reduce((m, r) => (String(r.Date || '') > m ? String(r.Date || '') : m), '');
  const d = latest;
  const out = { date: d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : null };
  for (const r of tx.filter((r) => String(r.Date || '') === latest)) {
    const k = NAME[String(r.Item).trim()];
    if (k) out[k] = { oiNet: num(r['OpenInterest(Net)']), tradeNet: num(r['TradingVolume(Net)']) };
  }
  return out.foreign ? out : null;
}

export function fetchMarket() {
  return cached('taifex:inst', 30 * 60 * 1000, async () => {
    let rows;
    try { rows = parseTaifexRows(await getText(URL, { timeout: 15000 })); } catch { throw new HttpError(502, '期交所三大法人資料格式不符'); }
    const r = parseFuturesOI(rows);
    if (!r) throw new HttpError(502, '期交所三大法人資料格式不符');
    return { futures: r, source: '期交所' };
  });
}

// ---------- 大盤三大法人買賣超（上市，每日金額）：證交所「三大法人買賣金額統計表」（BFI82U）----------
// 依證交所定義：外資＝外資及陸資（不含外資自營商）；自營商＝自行買賣＋避險（外資自營商已含在自營商內）；
// 合計用證交所的合計列。單位轉成億元。證交所一次只能查一天，非交易日回 stat 不是 OK。
export const INST_DAYS = 10;
const TWSE_INST_ROW = { '外資及陸資(不含外資自營商)': 'foreign', 投信: 'trust', '自營商(自行買賣)': 'dealer', '自營商(避險)': 'dealer', 合計: 'total' };
// 回傳 null＝確定沒資料（非交易日，或今天還沒公布）；其他異常一律丟錯，不當成假日快取，避免表格漏一天
export function parseTwseInstDay(j, ymd) {
  const stat = String(j?.stat ?? '');
  if (stat.includes('沒有符合條件的資料')) return null; // 證交所非交易日的固定訊息（2026-12-13 實測）
  if (stat !== 'OK') throw new HttpError(502, `證交所回應異常：${stat.slice(0, 50) || '無 stat'}`);
  if (!/^\d{8}$/.test(String(j.date ?? '')) || (ymd && j.date !== ymd) || !Array.isArray(j.data)) throw new HttpError(502, '證交所三大法人資料格式不符');
  const d = { date: `${j.date.slice(0, 4)}-${j.date.slice(4, 6)}-${j.date.slice(6)}`, foreign: 0, trust: 0, dealer: 0, total: 0 };
  let seen = 0;
  for (const r of j.data) {
    const k = Object.hasOwn(TWSE_INST_ROW, String(r?.[0]).trim()) ? TWSE_INST_ROW[String(r[0]).trim()] : null;
    const v = num(r?.[3]);
    if (!k || v == null) continue;
    d[k] += v / 1e8;
    seen++;
  }
  if (!seen) throw new HttpError(502, '證交所三大法人資料格式不符');
  return d;
}
const twDay = (offsetDays) => new Date(Date.now() + 8 * 3600 * 1000 - offsetDays * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
// 實際連到證交所前先等一下，冷啟動逐日查時不會短時間連發（證交所太頻繁會轉址封鎖，連帶影響其他證交所功能）
export const TWSE_GAP_MS = 250;
// 單日查詢：過去的日期資料不會變，快取 24 小時（確定沒資料的假日也一起快取）；今天盤後才公布，只快取 10 分鐘
function twseInstDay(ymd, isToday) {
  return cached(`twse:inst:${ymd}`, isToday ? 10 * 60 * 1000 : 24 * 3600 * 1000, async () => {
    await new Promise((r) => setTimeout(r, TWSE_GAP_MS));
    return parseTwseInstDay(await getJSON(`https://www.twse.com.tw/rwd/zh/fund/BFI82U?type=day&dayDate=${ymd}&response=json`, { timeout: 10000 }), ymd);
  });
}
// 從今天往回依序逐日查（不同時連發），湊滿 want 個交易日；最多回看 lookback 天（涵蓋春節長假）。
// 任何一天查失敗就停，只回傳已連續拿到的最近幾天，避免表格中間漏一天；一天都沒拿到才丟出那個錯誤。
export async function collectInstDays(getDay, want = INST_DAYS, lookback = 25) {
  const days = [];
  for (let i = 0; i < lookback && days.length < want; i++) {
    try {
      const d = await getDay(i);
      if (d) days.push(d);
    } catch (e) {
      if (!days.length) throw e;
      break;
    }
  }
  if (!days.length) throw new HttpError(502, '大盤三大法人資料暫時抓不到');
  return days;
}
export function fetchInstTotals() {
  return cached('twse:inst-total', 10 * 60 * 1000, async () => ({
    days: await collectInstDays((i) => twseInstDay(twDay(i), i === 0)),
    source: '證交所（三大法人買賣金額統計表）',
  }));
}

// ---------- 大盤（上市）每日成交金額：證交所「每日市場成交資訊」（當月 OpenAPI＋上個月網站資料），盤中用即時累計金額 ----------
// 單位億元；附加權指數收盤與漲跌，方便對照「量」和「價」
const rocDate = (s) => {
  const m = String(s ?? '').trim().match(/^(\d{2,3})\/?(\d{2})\/?(\d{2})$/);
  return m ? `${+m[1] + 1911}-${m[2]}-${m[3]}` : null;
};
export function parseTurnover(openapiRows = [], monthJson = null) {
  const days = new Map();
  for (const r of monthJson?.data ?? []) {
    const date = rocDate(r[0]), v = num(r[2]);
    if (date && v != null) days.set(date, { date, value: v / 1e8, index: num(r[4]), change: num(r[5]) });
  }
  for (const r of openapiRows) {
    const date = rocDate(r.Date), v = num(r.TradeValue);
    if (date && v != null) days.set(date, { date, value: v / 1e8, index: num(r.TAIEX), change: num(r.Change) });
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? 1 : -1)); // 新的在前
}
// 證交所即時資料（加權指數）的 v 是當天累計成交金額，單位百萬元
export function parseLiveTurnover(info) {
  const d = String(info?.d ?? ''), v = num(info?.v);
  if (d.length !== 8 || v == null) return null;
  return { date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, value: v / 100, index: num(info.z), change: num(info.z) != null && num(info.y) != null ? num(info.z) - num(info.y) : null, time: info.t ?? null, live: true };
}
export function fetchTurnover() {
  return cached('turnover', 15 * 1000, async () => {
    const hist = await cached('turnover:hist', 30 * 60 * 1000, async () => {
      const prev = new Date(Date.now() + 8 * 3600 * 1000); prev.setUTCDate(1); prev.setUTCMonth(prev.getUTCMonth() - 1);
      const ym = prev.toISOString().slice(0, 7).replace('-', '');
      const [cur, last] = await Promise.allSettled([
        getJSON('https://openapi.twse.com.tw/v1/exchangeReport/FMTQIK', { timeout: 15000 }),
        getJSON(`https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?date=${ym}01&response=json`, { timeout: 15000 }),
      ]);
      const days = parseTurnover(cur.value || [], last.value || null);
      if (!days.length) throw new HttpError(502, '大盤成交金額暫時抓不到');
      return days;
    });
    let live = null;
    try { live = parseLiveTurnover((await getJSON('https://mis.twse.com.tw/stock/data/mis_ohlc_TSE.txt', { timeout: 8000 }))?.infoArray?.[0]); } catch { /* 盤後資料仍可用 */ }
    const days = live && live.date > hist[0].date ? [live, ...hist] : hist; // 盤後資料出來前，今天用即時累計
    return { days: days.slice(0, 25), source: '證交所' };
  });
}

// ---------- 大盤（上市）累計委買／委賣：證交所「每 5 秒委託成交統計」，取每天最後一筆（收盤時的累計） ----------
// 委託包含之後撤掉的掛單，只能看出「想買的多還是想賣的多」；委買張數平常就比委賣多，要跟前幾天的比值比較
export function parseOrderStats(j, date) {
  const last = j?.data?.at(-1);
  if (!last) return null;
  const [time, bidOrders, bidVol, askOrders, askVol] = last.map((x, i) => (i ? num(x) : String(x)));
  if (bidVol == null || askVol == null || !askVol) return null;
  return { date, time, bidOrders, bidVol, askOrders, askVol, ratio: bidVol / askVol };
}
export function fetchOrderStats() {
  return cached('orderstats', 60 * 1000, async () => {
    const { days } = await fetchTurnover();
    const dates = days.slice(0, 6).map((d) => d.date);
    const res = await Promise.allSettled(dates.map((date, i) => cached(`orderstats:${date}`, i === 0 ? 2 * 60 * 1000 : 12 * 3600 * 1000, async () => {
      const r = parseOrderStats(await getJSON(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_5MINS?date=${date.replace(/-/g, '')}&response=json`, { timeout: 15000 }), date);
      if (!r) throw new HttpError(502, '沒有委託統計');
      return r;
    })));
    const out = res.map((r, i) => (r.status === 'fulfilled' ? { ...r.value, live: !!days[i].live } : null)).filter(Boolean);
    if (!out.length) throw new HttpError(502, '大盤委託統計暫時抓不到');
    return { days: out, source: '證交所' };
  });
}
