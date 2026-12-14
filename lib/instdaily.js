// 個股三大法人買賣超（每日，單位：張）：證交所 T86（上市）＋櫃買中心 dailyTrade（上櫃）。
// 這兩個來源都是「一天一份、含全部股票」，抓過的日子所有股票共用；保留近 INST_STOCK_DAYS 個交易日。
// 欄位依證交所定義：外資＝外資及陸資（不含外資自營商）；自營商＝自行買賣＋避險（外資自營商已含在自營商內）；
// 合計用來源的「三大法人買賣超」。

import { cached, getJSON, HttpError } from './sources.js';

export const INST_STOCK_DAYS = 60;
const DAY_MS = 86400000;
const GAP_MS = 250; // 實際連線前的間隔，避免短時間連發被證交所／櫃買中心限制
const REBUILD_MS = 10 * 60 * 1000; // 每 10 分鐘最多重新整理一次（今天盤後的新資料）
const FIRST_WAIT_MS = 15000; // 冷啟動時，第一個請求最多等到第一天資料到手，或這麼久

// 只保留股票與 ETF：4 碼（可帶英文字母），或 00 開頭的 5～6 碼 ETF；排除權證等，控制記憶體用量
const KEEP = /^(?:\d{4}|00\d{3,4})[A-Z]?$/;
const shares = (s) => {
  const v = parseFloat(String(s ?? '').replace(/,/g, ''));
  return Number.isFinite(v) ? v : null;
};

// rows 的 ix 欄位依序是 [外資, 投信, 自營商, 合計]（股數）。回傳 Map(代號 → 同順序的張數)。
// 用前幾列驗算「外資＋投信＋自營商＝合計」，欄位位置跑掉就丟錯，避免把錯欄當成資料
function toMap(rows, ix, label) {
  const m = new Map();
  let checked = 0;
  for (const r of rows) {
    const code = String(r?.[0] ?? '').trim();
    if (!KEEP.test(code)) continue;
    const v = ix.map((i) => shares(r[i]));
    if (v.some((x) => x == null)) continue;
    if (checked < 5) {
      if (v[0] + v[1] + v[2] !== v[3]) throw new HttpError(502, `${label}三大法人欄位驗算不符`);
      checked++;
    }
    m.set(code, v.map((x) => Math.round(x / 1000)));
  }
  if (!m.size) throw new HttpError(502, `${label}三大法人資料格式不符`);
  return m;
}

// 證交所 T86：非交易日（或今天還沒公布）回 null；其他異常丟錯
export function parseT86(j, ymd) {
  const stat = String(j?.stat ?? '');
  if (stat.includes('沒有符合條件的資料')) return null;
  if (stat !== 'OK') throw new HttpError(502, `證交所回應異常：${stat.slice(0, 50) || '無 stat'}`);
  if ((ymd && j.date !== ymd) || !Array.isArray(j.fields) || !Array.isArray(j.data)) throw new HttpError(502, '證交所個股三大法人資料格式不符');
  const col = (name) => j.fields.indexOf(name);
  const ix = [col('外陸資買賣超股數(不含外資自營商)'), col('投信買賣超股數'), col('自營商買賣超股數'), col('三大法人買賣超股數')];
  if (ix.some((i) => i < 0)) throw new HttpError(502, '證交所個股三大法人欄位不符');
  return toMap(j.data, ix, '證交所');
}

// 櫃買中心 dailyTrade：欄位名稱重複，依位置取（2026-12 實測格式，並用合計驗算）：
// 0 代號、4 外資及陸資(不含外資自營商)買賣超、13 投信買賣超、22 自營商合計買賣超、23 三大法人合計
const TPEX_IX = [4, 13, 22, 23];
export function parseTpexInst(j, ymd) {
  if (String(j?.stat ?? '').toLowerCase() !== 'ok') throw new HttpError(502, `櫃買中心回應異常：${String(j?.stat ?? '').slice(0, 50) || '無 stat'}`);
  if (ymd && j.date !== ymd) throw new HttpError(502, '櫃買中心個股三大法人資料格式不符');
  const t = j.tables?.[0];
  if (!Array.isArray(t?.data)) throw new HttpError(502, '櫃買中心個股三大法人資料格式不符');
  if (!t.data.length) return null; // 非交易日（或今天還沒公布）回 ok 但沒有資料
  if (!Array.isArray(t.fields) || t.fields.length < 24 || !String(t.fields[23]).includes('三大法人')) throw new HttpError(502, '櫃買中心個股三大法人欄位不符');
  return toMap(t.data, TPEX_IX, '櫃買中心');
}

const ymdOf = (offsetDays) => new Date(Date.now() + 8 * 3600 * 1000 - offsetDays * DAY_MS).toISOString().slice(0, 10).replace(/-/g, '');
const dashed = (ymd) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}`;
const isWeekend = (ymd) => [0, 6].includes(new Date(`${dashed(ymd)}T00:00:00Z`).getUTCDay());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 只用在「最多等多久」的逾時：unref 讓它不會拖住程序結束
const timeout = (ms) => new Promise((r) => setTimeout(r, ms).unref());

// 單日單一市場：過去的日期快取 24 小時（含沒資料的 null），今天 10 分鐘
function marketDay(market, ymd, isToday) {
  return cached(`inst:${market}:${ymd}`, isToday ? 10 * 60 * 1000 : 24 * 3600 * 1000, async () => {
    await wait(GAP_MS);
    if (market === 'twse') {
      return parseT86(await getJSON(`https://www.twse.com.tw/rwd/zh/fund/T86?date=${ymd}&selectType=ALLBUT0999&response=json`, { timeout: 15000 }), ymd);
    }
    const d = `${ymd.slice(0, 4)}%2F${ymd.slice(4, 6)}%2F${ymd.slice(6)}`;
    return parseTpexInst(await getJSON(`https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${d}&response=json`, { timeout: 15000 }), ymd);
  });
}

// 一天的兩個市場：都沒資料＝非交易日（回 null）。過去的日子只有一邊有資料視為異常（避免某市場中間漏一天）；
// 今天允許只有一邊（兩邊公布時間不同），沒公布的那邊股票的最新一天就是前一個交易日
async function tradingDay(ymd, isToday) {
  const twse = await marketDay('twse', ymd, isToday);
  const tpex = await marketDay('tpex', ymd, isToday);
  if (!twse && !tpex) return null;
  if ((!twse || !tpex) && !isToday) throw new HttpError(502, `${ymd} 只有${twse ? '上市' : '上櫃'}有三大法人資料`);
  return { date: dashed(ymd), twse, tpex };
}

// 從今天往回依序查平日（跳過週末，不同時連發），湊滿 want 個交易日。
// 今天查失敗視為「還沒公布」略過；其他日子失敗就停，只保留已連續拿到的日子。回傳 { days（新的在前）, err }。
export async function collectStockInstDays(getDay, { want = INST_STOCK_DAYS, lookback = 130, onProgress } = {}) {
  const days = [];
  let err = null;
  for (let i = 0; i < lookback && days.length < want; i++) {
    const ymd = ymdOf(i);
    if (isWeekend(ymd)) continue;
    try {
      const d = await getDay(ymd, i === 0);
      if (d) { days.push(d); onProgress?.(days); }
    } catch (e) {
      if (i === 0) { console.warn('今天的個股三大法人查詢失敗，先略過：', e.message); continue; }
      err = e;
      break;
    }
  }
  if (!days.length && !err) err = new HttpError(502, '個股三大法人資料暫時抓不到');
  return { days, err };
}

// 全站共用的近 60 日視窗：背景補齊，同時只跑一次；重新整理時舊資料先繼續服務。
// 重新整理時，兩個市場都齊全的舊日子直接沿用（資料不會再變），只重抓今天和還沒拿到的日子。
// 重新整理時可直接沿用的舊日子：兩個市場都齊全（只有一邊的通常是當天還沒公布完，要重抓）
export function reusableDays(days) {
  return new Map(days.filter((d) => d.twse && d.tpex).map((d) => [d.date, d]));
}
// 補完後要採用哪個視窗：出錯時不用比較短的結果蓋掉已有的視窗（避免重新整理失敗把 60 天縮回幾天）
export function nextWindow(current, { days, err }) {
  return !err || days.length >= current.length ? days : current;
}

const win = { days: [], builtAt: 0, building: null, firstDay: null, error: null };
function startBuild() {
  const known = reusableDays(win.days);
  let gotFirst;
  win.firstDay = new Promise((r) => { gotFirst = r; });
  win.building = collectStockInstDays((ymd, isToday) => (!isToday && known.has(dashed(ymd)) ? known.get(dashed(ymd)) : tradingDay(ymd, isToday)), {
    onProgress: (days) => { gotFirst(); if (days.length > win.days.length) win.days = days.slice(); },
  })
    .then(({ days, err }) => {
      if (err) console.error('個股三大法人資料補齊中斷：', err.message);
      win.days = nextWindow(win.days, { days, err });
      win.error = win.days.length ? null : err;
    })
    .catch((e) => { win.error = e; console.error('個股三大法人資料補齊失敗：', e.message); })
    .finally(() => { win.builtAt = Date.now(); gotFirst(); win.building = null; });
  return win.building;
}
export async function getStockInstWindow() {
  if (!win.building && Date.now() - win.builtAt > REBUILD_MS) startBuild();
  if (win.building && !win.days.length) await Promise.race([win.firstDay, win.building, timeout(FIRST_WAIT_MS)]);
  if (!win.days.length) throw win.error ?? new HttpError(503, '三大法人資料準備中，請稍後再試');
  return { days: win.days, complete: win.days.length >= INST_STOCK_DAYS };
}

// 把共用視窗轉成單一股票的清單（舊到新），格式同舊版：{ date, foreign, trust, dealer, total }（張）
export function stockSeries(days, symbol) {
  const out = [];
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i];
    const v = d.twse?.get(symbol) ?? d.tpex?.get(symbol);
    if (v) out.push({ date: d.date, foreign: v[0], trust: v[1], dealer: v[2], total: v[3] });
  }
  return out;
}

export async function loadStockInstitutional(symbol) {
  const { days, complete } = await getStockInstWindow();
  const data = stockSeries(days, symbol);
  if (!data.length) throw new HttpError(404, '近期沒有這檔股票的法人買賣資料');
  return { data, complete };
}
