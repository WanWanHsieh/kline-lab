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
    cdp: pb.length ? cdpLevels(prevHigh, prevLow, prevClose) : null,
    volToday, volRatio, volDays: past.length,
    ma5, ma20, maTrend: fin(ma5) && fin(ma20) ? (ma5 > ma20 ? 'up' : ma5 < ma20 ? 'down' : 'flat') : null,
    maCross: crossed(ind.ma5, ind.ma20, 3),
    K: ind.kd.K[k], D: ind.kd.D[k], kdCross: crossed(ind.kd.K, ind.kd.D, 3),
    rsi: ind.rsi[k],
    ind,
  };
}

// ---------- 當沖條件檢查 ----------
// 一趟當沖（一買一賣）的成本：手續費 0.1425% × 2（未打折）＋現股當沖證交稅 0.15%
export const DT_COST = 0.001425 * 2 + 0.0015;

// 依一般當沖者常看的門檻逐項標示：ok = true 符合、null 留意、false 不符合。只描述條件，不是建議
export function dayTradeChecks({ daily = [], price = null, tick = null, book = null, eligibility = null, events = [], dtRatio = null } = {}) {
  const out = [];
  const add = (key, label, ok, text) => out.push({ key, label, ok, text });
  const pc = (x, d = 1) => `${(x * 100).toFixed(d)}%`;

  if (eligibility) {
    add('elig', '當沖資格', !eligibility.ok ? false : eligibility.sellFirst ? true : null,
      !eligibility.ok ? '不在證交所／櫃買中心的現股當沖名單上，不能當沖'
        : eligibility.sellFirst ? '在現股當沖名單上，先買後賣、先賣後買都可以' : '可以先買後賣，但暫停先賣後買');
  }
  const risky = (events || []).filter((e) => e.kind === 'disposal' || e.kind === 'notice');
  add('risk', '處置／注意', risky.length ? false : true,
    risky.length ? `目前是${[...new Set(risky.map((e) => e.label + '股'))].join('、')}，撮合變慢或交易異常，風險較高` : '沒有被列為處置股或注意股');

  const last = daily.slice(-21);
  if (last.length >= 6) {
    const vols = last.slice(1).map((b) => b.volume).filter(fin);
    const avgVol = vols.reduce((a, v) => a + v, 0) / vols.length;
    add('liq', '流動性', avgVol >= 3000 ? true : avgVol >= 1000 ? null : false,
      `近 ${vols.length} 日平均成交 ${Math.round(avgVol).toLocaleString('zh-TW')} 張` + (avgVol < 1000 ? '，量小，進出容易買不到或賣不掉' : avgVol < 3000 ? '，量普通，大單可能會影響價格' : '，量充足'));
    const amps = last.slice(1).map((b, i) => (b.high - b.low) / last[i].close).filter(fin);
    const amp = amps.reduce((a, v) => a + v, 0) / amps.length;
    add('vol', '波動', amp >= 0.02 ? true : amp >= 0.01 ? null : false,
      `近 ${amps.length} 日平均振幅 ${pc(amp, 2)}，約是一趟當沖成本（${pc(DT_COST, 3)}）的 ${(amp / DT_COST).toFixed(1)} 倍` + (amp < 0.01 ? '，波動小，扣掉成本後空間有限' : ''));
  }
  if (fin(price) && fin(tick) && price > 0) {
    const tp = tick / price;
    add('tick', '跳動成本', tp <= 0.001 ? true : tp <= 0.003 ? null : false,
      `一檔 ${tick} 元，約佔股價 ${pc(tp, 2)}` + (tp > 0.003 ? '，低價股跳一檔的比例大，買賣價差成本高' : ''));
  }
  if (book && (book.bid || book.ask)) {
    const thin = Math.min(book.bid, book.ask);
    add('depth', '掛單厚度', thin >= 100 ? true : thin >= 20 ? null : false,
      `五檔委買 ${Math.round(book.bid).toLocaleString('zh-TW')} 張、委賣 ${Math.round(book.ask).toLocaleString('zh-TW')} 張` + (thin < 20 ? '，掛單很薄，容易滑價' : ''));
  }
  if (fin(dtRatio)) {
    add('crowd', '當沖擁擠度', dtRatio < 0.4 ? true : dtRatio < 0.6 ? null : false,
      `前一日當沖比率 ${pc(dtRatio)}` + (dtRatio >= 0.6 ? '，當沖的人很多，多空互殺、波動可能很劇烈' : dtRatio >= 0.4 ? '，當沖的人偏多' : ''));
  }
  return out;
}

// ---------- CDP（逆勢操作系統） ----------
// 用前一天的高、低、收算出五個價位。書上常見的印法「高＋低－收×2」是錯的，正確是「高＋低＋收×2」
export function cdpLevels(h, l, c) {
  if (![h, l, c].every(fin)) return null;
  const cdp = (h + l + 2 * c) / 4, r = h - l;
  return { ah: cdp + r, nh: 2 * cdp - l, cdp, nl: 2 * cdp - h, al: cdp - r };
}
// 價格落在五區的哪一區（由高到低：AH 以上、NH～AH、NL～NH、AL～NL、AL 以下）
export function cdpZone(p, z) {
  if (!z || !fin(p)) return null;
  if (p >= z.ah) return 'aboveAH';
  if (p >= z.nh) return 'nhAh';
  if (p > z.nl) return 'mid';
  if (p > z.al) return 'alNl';
  return 'belowAL';
}
