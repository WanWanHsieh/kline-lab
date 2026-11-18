// 技術指標：輸入為收盤價陣列或 K 棒陣列，輸出與輸入等長，資料不足處為 NaN

// 規則：只有「窗口內含非有限值（NaN 等）」的點是 NaN，窗口移開後自動恢復。
// 非有限值不進累加值，只用計數追蹤，避免 NaN 汙染之後所有點
export function sma(a, n) {
  const o = new Array(a.length).fill(NaN);
  let s = 0, bad = 0;
  for (let i = 0; i < a.length; i++) {
    if (Number.isFinite(a[i])) s += a[i]; else bad++;
    if (i >= n) { if (Number.isFinite(a[i - n])) s -= a[i - n]; else bad--; }
    if (i >= n - 1 && !bad) o[i] = s / n;
  }
  return o;
}

// 規則：輸入為非有限值（NaN 等）的點輸出 NaN，但不更新內部狀態；
// 下一個有效值沿用「前一個有效 ema」接續。第一個有效值之前輸出 NaN，第一個有效值本身即為 ema 起點
export function ema(a, n) {
  const o = [];
  const k = 2 / (n + 1);
  let p;
  for (let i = 0; i < a.length; i++) {
    if (!Number.isFinite(a[i])) { o.push(NaN); continue; }
    p = p === undefined ? a[i] : a[i] * k + p * (1 - k);
    o.push(p);
  }
  return o;
}

export function boll(c, n = 20, m = 2) {
  const mid = sma(c, n);
  const up = [], dn = [];
  for (let i = 0; i < c.length; i++) {
    if (i < n - 1) { up.push(NaN); dn.push(NaN); continue; }
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += (c[j] - mid[i]) ** 2;
    const sd = Math.sqrt(s / n);
    up.push(mid[i] + m * sd);
    dn.push(mid[i] - m * sd);
  }
  return { mid, up, dn };
}

// 平均漲跌皆為 0（價格完全持平）時回 50（中性），只有跌幅為 0 才是 100
const rsiVal = (g, l) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));

// Wilder RSI
export function rsi(c, n = 14) {
  const o = new Array(c.length).fill(NaN);
  let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const ch = c[i] - c[i - 1];
    const G = Math.max(ch, 0), L = Math.max(-ch, 0);
    if (i <= n) {
      g += G; l += L;
      if (i === n) { g /= n; l /= n; o[i] = rsiVal(g, l); }
    } else {
      g = (g * (n - 1) + G) / n;
      l = (l * (n - 1) + L) / n;
      o[i] = rsiVal(g, l);
    }
  }
  return o;
}

export function macd(c) {
  const a = ema(c, 12), b = ema(c, 26);
  const dif = c.map((_, i) => a[i] - b[i]);
  const dea = ema(dif, 9);
  const hist = dif.map((v, i) => v - dea[i]);
  for (let i = 0; i < Math.min(33, c.length); i++) dif[i] = dea[i] = hist[i] = NaN;
  return { dif, dea, hist };
}

// 台灣常用 KD(9,3,3)
export function kd(bars, n = 9) {
  const K = [], D = [];
  let k = 50, d = 50;
  for (let i = 0; i < bars.length; i++) {
    if (i < n - 1) { K.push(NaN); D.push(NaN); continue; }
    let hh = -Infinity, ll = Infinity;
    for (let j = i - n + 1; j <= i; j++) { hh = Math.max(hh, bars[j].high); ll = Math.min(ll, bars[j].low); }
    const rsv = hh === ll ? 50 : (bars[i].close - ll) / (hh - ll) * 100;
    k = k * 2 / 3 + rsv / 3;
    d = d * 2 / 3 + k / 3;
    K.push(k); D.push(d);
  }
  return { K, D };
}

export function compute(bars) {
  const c = bars.map((b) => b.close);
  const v = bars.map((b) => b.volume);
  return {
    c, v,
    ma5: sma(c, 5), ma20: sma(c, 20), ma60: sma(c, 60),
    bb: boll(c), rsi: rsi(c), macd: macd(c), kd: kd(bars), vma20: sma(v, 20),
  };
}

// 截至第 end 根為止，最近 look 根內 a 是否穿越 b
export function crossed(a, b, look = 5, end = a.length - 1) {
  for (let i = end; i >= Math.max(1, end - look + 1); i--) {
    if (!Number.isFinite(a[i - 1]) || !Number.isFinite(b[i - 1])) break;
    if (a[i - 1] <= b[i - 1] && a[i] > b[i]) return { dir: 'golden', ago: end - i };
    if (a[i - 1] >= b[i - 1] && a[i] < b[i]) return { dir: 'death', ago: end - i };
  }
  return null;
}

// 百分位：current 高於 values 中多少比例（相同值算一半）
export function percentileRank(values, current) {
  const v = values.filter(Number.isFinite);
  if (!v.length || !Number.isFinite(current)) return null;
  let below = 0, equal = 0;
  for (const x of v) { if (x < current) below++; else if (x === current) equal++; }
  return (below + equal / 2) / v.length;
}

export function quantile(values, q) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const pos = (v.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

// 台股升降單位
export function twTick(p) {
  return p < 10 ? 0.01 : p < 50 ? 0.05 : p < 100 ? 0.1 : p < 500 ? 0.5 : p < 1000 ? 1 : 5;
}

// 台股是否漲停／跌停：優先用交易所給的漲跌停價，沒有時用昨收 ±10% 依升降單位推算
export function limitState(q) {
  if (!q || !Number.isFinite(q.price)) return null;
  let up = q.limitUp, down = q.limitDown;
  if (!Number.isFinite(up) || !Number.isFinite(down)) {
    if (!Number.isFinite(q.prevClose) || q.prevClose <= 0) return null;
    const hi = q.prevClose * 1.1, lo = q.prevClose * 0.9;
    up = Math.floor(hi / twTick(hi) + 1e-9) * twTick(hi);
    down = Math.ceil(lo / twTick(lo) - 1e-9) * twTick(lo);
  }
  if (q.price >= up - 1e-6) return 'up';
  if (q.price <= down + 1e-6) return 'down';
  return null;
}

// 把即時報價併入日 K：同一天就更新最後一根，新的一天就加一根
export function mergeLive(bars, q) {
  // price 必須是大於 0 的有限數（0 視為無成交）；NaN 不可寫進 K 棒
  if (!q || !q.date || !(Number.isFinite(q.price) && q.price > 0) || !bars.length) return false;
  const last = bars[bars.length - 1];
  if (q.date < last.time) return false;
  const fin = (x) => Number.isFinite(x);
  // 只把有限值納入極值，避免 null/NaN 把高低點拉到 0 或 NaN
  const hi = (...v) => Math.max(...v.filter(fin));
  const lo = (...v) => Math.min(...v.filter(fin));
  if (q.date === last.time) {
    // 同一天：以既有 K 棒為基礎，報價沒給的欄位保留原值；
    // volume 是當日累計量，只有報價量 > 0 才覆蓋（開盤試撮為 0 不蓋掉）
    bars[bars.length - 1] = {
      ...last,
      high: hi(last.high, q.high, q.price),
      low: lo(last.low, q.low, q.price),
      close: q.price,
      volume: fin(q.volume) && q.volume > 0 ? q.volume : last.volume,
    };
  } else {
    bars.push({
      time: q.date,
      open: q.open ?? last.close,
      high: hi(q.high, q.price),
      low: lo(q.low, q.price),
      close: q.price,
      volume: q.volume ?? 0,
    });
  }
  return true;
}

// 相對大盤強弱：股價與指數都從第一個共同交易日起算為 100，取兩者的比值（>100 代表強於大盤）。
// 指數缺當天資料時沿用前一個交易日的收盤
export function relativeSeries(bars, idxBars) {
  const idx = new Map((idxBars || []).map((b) => [b.time, b.close]));
  const out = new Array(bars.length).fill(NaN);
  let base = null, lastIdx = null;
  for (let i = 0; i < bars.length; i++) {
    lastIdx = idx.get(bars[i].time) ?? lastIdx;
    if (lastIdx == null) continue;
    // 基準或收盤為 0／無效時不計算（回 NaN，圖表跳過該點），避免 Infinity
    if (!base && bars[i].close > 0 && lastIdx > 0) base = { c: bars[i].close, x: lastIdx };
    if (!base || !(lastIdx > 0)) continue;
    out[i] = (bars[i].close / base.c) / (lastIdx / base.x) * 100;
  }
  return out;
}

// 近 k 根 K 棒：股票、指數的漲跌幅與差距
export function relativeReturn(bars, idxBars, k) {
  const n = bars.length - 1;
  if (n - k < 0 || !idxBars?.length) return null;
  const idx = new Map(idxBars.map((b) => [b.time, b.close]));
  const at = (i) => { for (let j = i; j >= 0; j--) { const v = idx.get(bars[j].time); if (v != null) return v; } return null; };
  const x0 = at(n - k), x1 = at(n);
  if (!(x0 > 0) || !(x1 > 0) || !(bars[n - k].close > 0)) return null;
  const stock = bars[n].close / bars[n - k].close - 1, index = x1 / x0 - 1;
  return { stock, index, rel: stock - index };
}

// 五檔委買委賣力道：合計掛單量、買方占比、買賣比
export function bookPressure(bids = [], asks = []) {
  const sum = (l) => l.reduce((a, x) => a + (Number.isFinite(x.volume) ? x.volume : 0), 0);
  const bid = sum(bids), ask = sum(asks);
  if (!bid && !ask) return null;
  return { bid, ask, buyShare: bid / (bid + ask), ratio: ask ? bid / ask : null };
}

// 週／月 K 的最後一根用即時報價更新收盤與高低（Yahoo 的週、月 K 會落後）；新的一週／月就補一根。
// 量不動：不知道最後一根已經含了哪幾天，避免重複計算
const periodStart = (d, v) => {
  if (v === 'mo') return d.slice(0, 8) + '01';
  const t = new Date(`${d}T00:00:00Z`);
  return new Date(t - ((t.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10);
};
export function applyQuoteToPeriod(bars, q, v) {
  if (!q?.date || !Number.isFinite(q.price) || !bars.length) return bars;
  const last = bars.at(-1), out = bars.slice();
  const cur = periodStart(q.date, v);
  if (periodStart(last.time, v) === cur) {
    if (q.date < last.time) return bars;
    out[out.length - 1] = { ...last, close: q.price, high: Math.max(last.high, q.high ?? q.price, q.price), low: Math.min(last.low, q.low ?? q.price, q.price) };
  } else if (cur > last.time) {
    out.push({ time: cur, open: q.open ?? q.price, high: Math.max(q.high ?? q.price, q.price), low: Math.min(q.low ?? q.price, q.price), close: q.price, volume: q.volume ?? 0 });
  }
  return out;
}
