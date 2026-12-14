// 「每天一份、含全部股票」的證交所／櫃買中心資料（三大法人、融資融券…）共用的近 N 個交易日視窗。
// 每種資料一個視窗：第一次有請求時才在背景補（同時只跑一次），從今天往回逐日查平日、跳過週末；
// 補到第一天就先回應（標 partial），每 10 分鐘最多重新整理一次，舊日子沿用、失敗不縮短視窗。
// 所有視窗共用同一個連線節奏（每次實際連線間隔 GAP_MS），避免同時對證交所／櫃買中心連發。

import { cached, getJSON, HttpError } from './sources.js';

const DAY_MS = 86400000;
const GAP_MS = 250;
const REBUILD_MS = 10 * 60 * 1000;
const FIRST_WAIT_MS = 15000;

// 只保留股票與 ETF：4 碼（可帶英文字母），或 00 開頭的 5～6 碼 ETF；排除權證等，控制記憶體用量
export const KEEP_CODE = /^(?:\d{4}|00\d{3,4})[A-Z]?$/;
export const num = (s) => {
  const v = parseFloat(String(s ?? '').replace(/,/g, ''));
  return Number.isFinite(v) ? v : null;
};

export const ymdOf = (offsetDays) => new Date(Date.now() + 8 * 3600 * 1000 - offsetDays * DAY_MS).toISOString().slice(0, 10).replace(/-/g, '');
export const dashed = (ymd) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}`;
export const slashed = (ymd) => `${ymd.slice(0, 4)}%2F${ymd.slice(4, 6)}%2F${ymd.slice(6)}`;
const isWeekend = (ymd) => [0, 6].includes(new Date(`${dashed(ymd)}T00:00:00Z`).getUTCDay());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 只用在「最多等多久」的逾時：unref 讓它不會拖住程序結束
const timeout = (ms) => new Promise((r) => setTimeout(r, ms).unref());

// 全站共用的連線節奏：每次實際連線的開始時間至少間隔 GAP_MS
let nextSlotAt = 0;
async function slot() {
  const now = Date.now(), at = Math.max(now, nextSlotAt);
  nextSlotAt = at + GAP_MS;
  if (at > now) await wait(at - now);
}

// 證交所：非交易日（或今天還沒公布）回固定訊息「…沒有符合條件的資料」→ 回 true；stat 不是 OK 丟錯
export function twseNoData(j, label) {
  const stat = String(j?.stat ?? '');
  if (stat.includes('沒有符合條件的資料')) return true;
  if (stat !== 'OK') throw new HttpError(502, `證交所${label}回應異常：${stat.slice(0, 50) || '無 stat'}`);
  return false;
}

// 從今天往回依序查平日，湊滿 want 個交易日。今天查失敗視為「還沒公布」略過；
// 其他日子失敗就停，只保留已連續拿到的日子。回傳 { days（新的在前）, err }。
export async function collectDays(getDay, { want = 60, lookback = 130, onProgress, label = '' } = {}) {
  const days = [];
  let err = null;
  for (let i = 0; i < lookback && days.length < want; i++) {
    const ymd = ymdOf(i);
    if (isWeekend(ymd)) continue;
    try {
      const d = await getDay(ymd, i === 0);
      if (d) { days.push(d); onProgress?.(days); }
    } catch (e) {
      if (i === 0) { console.warn(`今天的${label}查詢失敗，先略過：`, e.message); continue; }
      err = e;
      break;
    }
  }
  if (!days.length && !err) err = new HttpError(502, `${label}資料暫時抓不到`);
  return { days, err };
}

// 重新整理時可直接沿用的舊日子：兩個市場都齊全（只有一邊的通常是當天還沒公布完，要重抓）
export function reusableDays(days) {
  return new Map(days.filter((d) => d.twse && d.tpex).map((d) => [d.date, d]));
}
// 補完後要採用哪個視窗：出錯時不用比較短的結果蓋掉已有的視窗（避免重新整理失敗把天數縮短）
export function nextWindow(current, { days, err }) {
  return !err || days.length >= current.length ? days : current;
}

// 建立一種資料的視窗。sources.twse／sources.tpex：{ url(ymd), parse(json, ymd) → Map(代號 → 資料) 或 null（沒資料） }
export function createDailyWindow({ key, label, want, sources }) {
  // 單日單一市場：過去的日期快取 24 小時（含沒資料的 null），今天 10 分鐘
  const marketDay = (market, ymd, isToday) =>
    cached(`${key}:${market}:${ymd}`, isToday ? 10 * 60 * 1000 : 24 * 3600 * 1000, async () => {
      await slot();
      return sources[market].parse(await getJSON(sources[market].url(ymd), { timeout: 15000 }), ymd);
    });
  // 一天的兩個市場：都沒資料＝非交易日。過去的日子只有一邊有資料視為異常（避免某市場中間漏一天）；
  // 今天允許只有一邊（兩邊公布時間不同），沒公布的那邊股票的最新一天就是前一個交易日
  const tradingDay = async (ymd, isToday) => {
    const twse = await marketDay('twse', ymd, isToday);
    const tpex = await marketDay('tpex', ymd, isToday);
    if (!twse && !tpex) return null;
    if ((!twse || !tpex) && !isToday) throw new HttpError(502, `${ymd} 只有${twse ? '上市' : '上櫃'}有${label}資料`);
    return { date: dashed(ymd), twse, tpex };
  };

  const win = { days: [], builtAt: 0, building: null, firstDay: null, error: null };
  const startBuild = () => {
    const known = reusableDays(win.days);
    let gotFirst;
    win.firstDay = new Promise((r) => { gotFirst = r; });
    win.building = collectDays((ymd, isToday) => (!isToday && known.has(dashed(ymd)) ? known.get(dashed(ymd)) : tradingDay(ymd, isToday)), {
      want, label,
      onProgress: (days) => { gotFirst(); if (days.length > win.days.length) win.days = days.slice(); },
    })
      .then(({ days, err }) => {
        if (err) console.error(`${label}資料補齊中斷：`, err.message);
        win.days = nextWindow(win.days, { days, err });
        win.error = win.days.length ? null : err;
      })
      .catch((e) => { win.error = e; console.error(`${label}資料補齊失敗：`, e.message); })
      .finally(() => { win.builtAt = Date.now(); gotFirst(); win.building = null; });
  };
  const getWindow = async () => {
    if (!win.building && Date.now() - win.builtAt > REBUILD_MS) startBuild();
    if (win.building && !win.days.length) await Promise.race([win.firstDay, win.building, timeout(FIRST_WAIT_MS)]);
    if (!win.days.length) throw win.error ?? new HttpError(503, `${label}資料準備中，請稍後再試`);
    return { days: win.days, complete: win.days.length >= want };
  };
  return { getWindow };
}

// 把視窗轉成單一股票的清單（舊到新）：toRow(date, 該股票的資料) → 一筆
export function seriesOf(days, symbol, toRow) {
  const out = [];
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i];
    const v = d.twse?.get(symbol) ?? d.tpex?.get(symbol);
    if (v) out.push(toRow(d.date, v));
  }
  return out;
}
