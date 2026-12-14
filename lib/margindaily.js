// 個股融資融券餘額（每日，單位：張）：證交所 MI_MARGN（上市）＋櫃買中心 margin/balance（上櫃），近 MARGIN_DAYS 個交易日。
// 畫面只用最新一天與「近 20 個交易日」的變化，保留 25 天就夠。補資料的機制見 lib/dailywindow.js。

import { HttpError } from './sources.js';
import { KEEP_CODE, num, slashed, twseNoData, createDailyWindow, seriesOf } from './dailywindow.js';

export const MARGIN_DAYS = 25;

// ix：[融資前日餘額, 融資買進, 融資賣出, 現金償還, 融資今日餘額, 融券前日餘額, 融券賣出, 融券買進, 現券償還, 融券今日餘額]
// 回傳 Map(代號 → [融資餘額, 融資單日增減, 融券餘額, 融券單日增減])。
// 用前幾列驗算「前日餘額＋買進－賣出－償還＝今日餘額」（融券：前日＋賣出－買進－償還），欄位跑掉就丟錯
function toMap(rows, ix, label) {
  const m = new Map();
  let checked = 0;
  for (const r of rows) {
    const code = String(r?.[0] ?? '').trim();
    if (!KEEP_CODE.test(code)) continue;
    const [mPrev, mBuy, mSell, mRepay, mBal, sPrev, sSell, sBuy, sRepay, sBal] = ix.map((i) => num(r[i]));
    if ([mPrev, mBal, sPrev, sBal].some((x) => x == null)) continue;
    if (checked < 5 && [mBuy, mSell, mRepay, sSell, sBuy, sRepay].every((x) => x != null)) {
      if (mPrev + mBuy - mSell - mRepay !== mBal || sPrev + sSell - sBuy - sRepay !== sBal) throw new HttpError(502, `${label}融資融券欄位驗算不符`);
      checked++;
    }
    m.set(code, [mBal, mBal - mPrev, sBal, sBal - sPrev]);
  }
  if (!m.size) throw new HttpError(502, `${label}融資融券資料格式不符`);
  return m;
}

// 證交所 MI_MARGN：第二個表「融資融券彙總」。欄位名稱融資、融券兩段重複，依位置取（2026-12 實測），並驗算
// 0 代號、2 融資買進、3 融資賣出、4 現金償還、5 融資前日餘額、6 融資今日餘額、8 融券買進、9 融券賣出、10 現券償還、11 融券前日餘額、12 融券今日餘額
const TWSE_FIELDS = { 0: '代號', 5: '前日餘額', 6: '今日餘額', 11: '前日餘額', 12: '今日餘額' };
export function parseMiMargn(j, ymd) {
  if (twseNoData(j, '融資融券')) return null;
  if (ymd && j.date !== ymd) throw new HttpError(502, '證交所融資融券資料格式不符');
  const t = Array.isArray(j.tables) ? j.tables.find((x) => String(x?.title ?? '').includes('融資融券彙總')) : null;
  if (!Array.isArray(t?.data) || !Array.isArray(t.fields)) throw new HttpError(502, '證交所融資融券資料格式不符');
  if (Object.entries(TWSE_FIELDS).some(([i, name]) => String(t.fields[i]).trim() !== name)) throw new HttpError(502, '證交所融資融券欄位不符');
  return toMap(t.data, [5, 2, 3, 4, 6, 11, 9, 8, 10, 12], '證交所');
}

// 櫃買中心 margin/balance（2026-12 實測欄位）：
// 0 代號、2 前資餘額、3 資買、4 資賣、5 現償、6 資餘額、10 前券餘額、11 券賣、12 券買、13 券償、14 券餘額
const TPEX_FIELDS = { 0: '代號', 2: '前資餘額(張)', 6: '資餘額', 10: '前券餘額(張)', 14: '券餘額' };
export function parseTpexMargin(j, ymd) {
  if (String(j?.stat ?? '').toLowerCase() !== 'ok') throw new HttpError(502, `櫃買中心融資融券回應異常：${String(j?.stat ?? '').slice(0, 50) || '無 stat'}`);
  if (ymd && j.date !== ymd) throw new HttpError(502, '櫃買中心融資融券資料格式不符');
  const t = j.tables?.[0];
  if (!Array.isArray(t?.data)) throw new HttpError(502, '櫃買中心融資融券資料格式不符');
  if (!t.data.length) return null; // 非交易日（或今天還沒公布）回 ok 但沒有資料
  if (!Array.isArray(t.fields) || Object.entries(TPEX_FIELDS).some(([i, name]) => String(t.fields[i]).trim() !== name)) throw new HttpError(502, '櫃買中心融資融券欄位不符');
  return toMap(t.data, [2, 3, 4, 5, 6, 10, 11, 12, 13, 14], '櫃買中心');
}

const marginWindow = createDailyWindow({
  key: 'margin', label: '融資融券', want: MARGIN_DAYS,
  sources: {
    twse: { url: (ymd) => `https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date=${ymd}&selectType=ALL&response=json`, parse: parseMiMargn },
    tpex: { url: (ymd) => `https://www.tpex.org.tw/www/zh-tw/margin/balance?date=${slashed(ymd)}&response=json`, parse: parseTpexMargin },
  },
});

// 單一股票的清單（舊到新），格式同舊版：{ date, margin, marginChange, short, shortChange }（張）
export const marginSeries = (days, symbol) => seriesOf(days, symbol, (date, v) => ({ date, margin: v[0], marginChange: v[1], short: v[2], shortChange: v[3] }));

export async function loadStockMargin(symbol) {
  const { days, complete } = await marginWindow.getWindow();
  const data = marginSeries(days, symbol);
  if (!data.length) throw new HttpError(404, '近期沒有這檔股票的融資融券資料（部分股票不能信用交易）');
  return { data, complete };
}
