// 個股三大法人買賣超（每日，單位：張）：證交所 T86（上市）＋櫃買中心 dailyTrade（上櫃），近 INST_STOCK_DAYS 個交易日。
// 欄位依證交所定義：外資＝外資及陸資（不含外資自營商）；自營商＝自行買賣＋避險（外資自營商已含在自營商內）；
// 合計用來源的「三大法人買賣超」。補資料的機制見 lib/dailywindow.js。

import { HttpError } from './sources.js';
import { KEEP_CODE, num, slashed, twseNoData, createDailyWindow, seriesOf, collectDays, reusableDays, nextWindow } from './dailywindow.js';

export const INST_STOCK_DAYS = 60;

// rows 的 ix 欄位依序是 [外資, 投信, 自營商, 合計]（股數）。回傳 Map(代號 → 同順序的張數)。
// 用前幾列驗算「外資＋投信＋自營商＝合計」，欄位位置跑掉就丟錯，避免把錯欄當成資料
function toMap(rows, ix, label) {
  const m = new Map();
  let checked = 0;
  for (const r of rows) {
    const code = String(r?.[0] ?? '').trim();
    if (!KEEP_CODE.test(code)) continue;
    const v = ix.map((i) => num(r[i]));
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
  if (twseNoData(j, '三大法人')) return null;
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

const instWindow = createDailyWindow({
  key: 'inst', label: '個股三大法人', want: INST_STOCK_DAYS,
  sources: {
    twse: { url: (ymd) => `https://www.twse.com.tw/rwd/zh/fund/T86?date=${ymd}&selectType=ALLBUT0999&response=json`, parse: parseT86 },
    tpex: { url: (ymd) => `https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${slashed(ymd)}&response=json`, parse: parseTpexInst },
  },
});

// 單一股票的清單（舊到新），格式同舊版：{ date, foreign, trust, dealer, total }（張）
export const stockSeries = (days, symbol) => seriesOf(days, symbol, (date, v) => ({ date, foreign: v[0], trust: v[1], dealer: v[2], total: v[3] }));

export async function loadStockInstitutional(symbol) {
  const { days, complete } = await instWindow.getWindow();
  const data = stockSeries(days, symbol);
  if (!data.length) throw new HttpError(404, '近期沒有這檔股票的法人買賣資料');
  return { data, complete };
}

// 沿用舊名稱匯出共用函式（測試使用）
export { collectDays as collectStockInstDays, reusableDays, nextWindow };
