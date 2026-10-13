// 當沖指標：用 5 分 K（近 5 個交易日）計算當天的成交均價、開盤區間、昨日高低與樞紐點、量比、5 分 K 指標。
// 全部是描述性的數字與條件式觀察，不是買賣建議。

import { compute, crossed } from './indicators.js';

const fin = Number.isFinite;

// 成交均價（VWAP）：典型價 (高+低+收)/3 依成交量加權，從當天第一根累計
export function vwapSeries(bars) {
  let pv = 0, v = 0;
  return bars.map((b) => {
    const tp = (b.high + b.low + b.close) / 3;
    pv += tp * b.volume; v += b.volume;
    return v ? pv / v : null;
  });
}

// 傳統樞紐點：用前一個交易日的高、低、收
export function floorPivots(h, l, c) {
  const p = (h + l + c) / 3;
  return { p, r1: 2 * p - l, s1: 2 * p - h, r2: p + (h - l), s2: p - (h - l) };
}

export function groupDays(bars) {
  const days = [];
  for (const b of bars) {
    if (!days.length || days.at(-1).day !== b.day) days.push({ day: b.day, bars: [] });
    days.at(-1).bars.push(b);
  }
  return days;
}

// quote：即時報價（同一天時用它的現價、高低補上 5 分 K 還沒反映的部分）
export function dayTradeStats(bars, { quote = null, orbBars = 3 } = {}) {
  const days = groupDays(bars || []);
  if (!days.length) return null;
  const today = days.at(-1), prev = days.at(-2) ?? null, tb = today.bars;
  const live = quote && quote.date === today.day && fin(quote.price);
  const price = live ? quote.price : tb.at(-1).close;
  const hi = Math.max(...tb.map((b) => b.high), live && fin(quote.high) ? quote.high : -Infinity, price);
  const lo = Math.min(...tb.map((b) => b.low), live && fin(quote.low) ? quote.low : Infinity, price);
  const open = live && fin(quote.open) ? quote.open : tb[0].open;

  const pb = prev?.bars ?? [];
  const prevClose = live && fin(quote.prevClose) ? quote.prevClose : pb.at(-1)?.close ?? null;
  const prevHigh = pb.length ? Math.max(...pb.map((b) => b.high)) : null;
  const prevLow = pb.length ? Math.min(...pb.map((b) => b.low)) : null;

  const gap = fin(prevClose) && prevClose ? open / prevClose - 1 : null;
  const gapFilled = gap > 0 ? lo <= prevClose : gap < 0 ? hi >= prevClose : null;

  const vw = vwapSeries(tb).at(-1);
  const orb = tb.length >= orbBars
    ? { high: Math.max(...tb.slice(0, orbBars).map((b) => b.high)), low: Math.min(...tb.slice(0, orbBars).map((b) => b.low)), minutes: orbBars * 5 }
    : null;
  const orbPos = orb ? (price > orb.high ? 'above' : price < orb.low ? 'below' : 'inside') : null;
  const piv = pb.length ? floorPivots(prevHigh, prevLow, pb.at(-1).close) : null;

  // 量比：到目前為止的成交量，對比前幾天「同一時段」（開盤後同樣根數）的平均。
  // 歷史 5 分 K 的第一根沒有開盤集合競價的量、今天的即時資料有，兩邊都不算第一根才公平
  const n = tb.length, sum = (list) => list.reduce((a, b) => a + b.volume, 0);
  const past = days.slice(0, -1).filter((d) => d.bars.length >= n).map((d) => sum(d.bars.slice(1, n)));
  const avgPast = past.length ? past.reduce((a, v) => a + v, 0) / past.length : null;
  const volToday = sum(tb);
  const volRatio = n >= 2 && avgPast ? sum(tb.slice(1)) / avgPast : null;

  // 5 分 K 指標：用 5 天連續的 K 棒計算，取最後一根
  const ind = compute(bars);
  const k = bars.length - 1;
  const ma5 = ind.ma5[k], ma20 = ind.ma20[k];
  return {
    day: today.day, live, price, open, high: hi, low: lo, prevClose, prevHigh, prevLow,
    change: fin(prevClose) && prevClose ? price / prevClose - 1 : null,
    amplitude: fin(prevClose) && prevClose ? (hi - lo) / prevClose : null,
    rangePos: hi > lo ? (price - lo) / (hi - lo) : null,
    gap, gapFilled, vwap: vw, vwapDiff: fin(vw) && vw ? price / vw - 1 : null,
    orb, orbPos, pivots: piv,
    volToday, volRatio, volDays: past.length,
    ma5, ma20, maTrend: fin(ma5) && fin(ma20) ? (ma5 > ma20 ? 'up' : ma5 < ma20 ? 'down' : 'flat') : null,
    maCross: crossed(ind.ma5, ind.ma20, 3),
    K: ind.kd.K[k], D: ind.kd.D[k], kdCross: crossed(ind.kd.K, ind.kd.D, 3),
    rsi: ind.rsi[k],
    ind,
  };
}
