// 持股的停損／停利參考價位（取技術面的支撐與壓力）與在各價位賣出的損益金額試算。
// 只是價位與金額的試算，不是買賣建議。

const fin = Number.isFinite;
export const FEE_RATE = 0.001425; // 手續費（未打折），買賣各收一次
export const MIN_FEE = 20;        // 整股每筆手續費最低 20 元
export const MIN_FEE_ODD = 1;     // 零股（不到 1 張）多數券商最低 1 元
export const taxRate = (symbol) => (/^00/.test(symbol) ? 0.001 : 0.003); // 證交稅：ETF 0.1%、股票 0.3%

// 用 cost 買進 lots 張（可為小數，0.3 張＝300 股）、用 sell 賣出的淨損益（扣買賣手續費與證交稅）。
// discount：手續費折扣（0.28＝2.8 折，1＝不打折）
export function tradePnl(cost, sell, lots, tax, discount = 1) {
  const shares = Math.round(lots * 1000);
  const buy = cost * shares, sale = sell * shares;
  const min = shares < 1000 ? MIN_FEE_ODD : MIN_FEE;
  const fee = (x) => Math.max(min, Math.floor(x * FEE_RATE * discount));
  const paid = buy + fee(buy);
  const amount = sale - fee(sale) - Math.floor(sale * tax) - paid; // 手續費、證交稅都是無條件捨去
  return { amount: Math.round(amount), rate: paid ? amount / paid : null };
}

const levelName = (l) => (l.kind === 'ma' ? l.name : l.kind === 'year' ? '一年高點' : l.touches > 1 ? `前波高低點（觸及 ${l.touches} 次）` : '前波高低點');

// levels：ta.js keyLevels 的結果；cost、lots 沒填時只列價位與距離
export function positionPlan({ symbol, price, cost = null, lots = null, discount = 1, levels }) {
  if (!levels || !fin(price) || price <= 0) return null;
  const tax = taxRate(symbol);
  const has = fin(cost) && cost > 0 && fin(lots) && lots > 0;
  const row = (side, l) => ({
    side, label: levelName(l), price: l.price, dist: l.price / price - 1,
    ...(has ? tradePnl(cost, l.price, lots, tax, discount) : {}),
  });
  const res = levels.resistances.map((l) => row('profit', l));
  // 現價在一年高點附近、上方沒有前波壓力時，用一年高點當參考
  if (!res.length && fin(levels.yearHigh) && levels.yearHigh > price * 1.005) res.push(row('profit', { price: levels.yearHigh, kind: 'year' }));
  const sup = levels.supports.map((l) => row('stop', l));
  return {
    has, tax,
    now: has ? { price, ...tradePnl(cost, price, lots, tax, discount) } : null,
    rows: [...res.reverse(), ...sup], // 由高到低：壓力在上、支撐在下
  };
}
