import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sma, ema, macd, relativeSeries, relativeReturn, rsi, kd, crossed, mergeLive, twTick, limitState, percentileRank, quantile } from '../public/indicators.js';

test('sma', () => {
  const o = sma([1, 2, 3, 4, 5], 3);
  assert.ok(Number.isNaN(o[1]));
  assert.deepEqual(o.slice(2), [2, 3, 4]);
});

test('rsi 一路上漲為 100、數值落在 0–100', () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  assert.equal(rsi(up).at(-1), 100);
  const zig = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i) * 5);
  rsi(zig).filter(Number.isFinite).forEach((v) => assert.ok(v >= 0 && v <= 100));
});

test('kd 在區間頂部收盤時趨近 100', () => {
  const bars = Array.from({ length: 30 }, (_, i) => ({ high: 10 + i, low: 9 + i, close: 10 + i }));
  assert.ok(kd(bars).K.at(-1) > 90);
});

test('crossed 偵測黃金交叉與距今天數', () => {
  assert.deepEqual(crossed([1, 1, 3, 4], [2, 2, 2, 2]), { dir: 'golden', ago: 1 });
  assert.equal(crossed([3, 3, 3], [2, 2, 2]), null);
});

test('mergeLive 更新當日 K 棒或新增一根', () => {
  const bars = [{ time: '2026-10-07', open: 10, high: 11, low: 9, close: 10, volume: 100 }];
  mergeLive(bars, { date: '2026-10-08', price: 10.5, open: 10.2, high: 10.6, low: 10.1, volume: 50 });
  assert.equal(bars.length, 2);
  mergeLive(bars, { date: '2026-10-08', price: 10.8, open: 10.2, high: 10.6, low: 10.1, volume: 80 });
  assert.equal(bars.length, 2);
  assert.equal(bars[1].close, 10.8);
  assert.equal(bars[1].high, 10.8); // 即時價高於報價的最高價時以即時價為準
  assert.equal(mergeLive(bars, { date: '2026-10-01', price: 1 }), false);
});

test('twTick 台股升降單位', () => {
  assert.equal(twTick(9.5), 0.01);
  assert.equal(twTick(45), 0.05);
  assert.equal(twTick(580), 1);
  assert.equal(twTick(2550), 5);
});

test('crossed 可指定截止的 K 棒', () => {
  // 第 2 根黃金交叉；截至第 3 根時是 1 根前，截至第 1 根時還沒發生
  assert.deepEqual(crossed([1, 1, 3, 4], [2, 2, 2, 2], 5, 3), { dir: 'golden', ago: 1 });
  assert.equal(crossed([1, 1, 3, 4], [2, 2, 2, 2], 5, 1), null);
});

test('percentileRank 與 quantile', () => {
  const v = [10, 20, 30, 40, 50];
  assert.equal(percentileRank(v, 35), 0.6);
  assert.equal(percentileRank(v, 30), 0.5);
  assert.equal(percentileRank([], 1), null);
  assert.equal(quantile(v, 0.5), 30);
  assert.equal(quantile(v, 0.25), 20);
  assert.equal(quantile([NaN, 4, null, 2], 1), 4);
});

test('relativeSeries 與 relativeReturn', async () => {
  const { relativeSeries, relativeReturn } = await import('../public/indicators.js');
  const bars = ['d1', 'd2', 'd3', 'd4'].map((time, i) => ({ time, close: [100, 110, 120, 132][i] }));
  const idx = [{ time: 'd1', close: 1000 }, { time: 'd2', close: 1100 }, { time: 'd4', close: 1100 }]; // d3 缺資料
  const rs = relativeSeries(bars, idx);
  assert.equal(rs[0], 100);
  assert.equal(rs[1], 100); // 同步上漲 10%
  assert.ok(Math.abs(rs[2] - 120 / 1.1) < 1e-9); // d3 沿用 d2 的指數
  assert.ok(Math.abs(rs[3] - 120) < 1e-9);
  const r = relativeReturn(bars, idx, 2);
  assert.ok(Math.abs(r.stock - 0.2) < 1e-12);
  assert.equal(r.index, 0);
  assert.ok(Math.abs(r.rel - 0.2) < 1e-12);
  assert.equal(relativeReturn(bars, [], 2), null);
});

test('bookPressure 計算委買委賣合計與比例', async () => {
  const { bookPressure } = await import('../public/indicators.js');
  const r = bookPressure([{ volume: 300 }, { volume: 100 }], [{ volume: 100 }, { volume: null }]);
  assert.equal(r.bid, 400);
  assert.equal(r.ask, 100);
  assert.equal(r.buyShare, 0.8);
  assert.equal(r.ratio, 4);
  assert.equal(bookPressure([], []), null);
  assert.equal(bookPressure([{ volume: 5 }], []).ratio, null); // 沒有委賣時不算比值
});

test('applyQuoteToPeriod 更新本週最後一根，新的一週補一根', async () => {
  const { applyQuoteToPeriod } = await import('../public/indicators.js');
  const wk = [{ time: '2026-10-05', open: 2550, high: 2590, low: 2545, close: 2550, volume: 77344 }, { time: '2026-10-12', open: 2510, high: 2550, low: 2510, close: 2540, volume: 22486 }];
  const q = { date: '2026-10-13', price: 2505, open: 2500, high: 2510, low: 2495, volume: 6000 };
  const a = applyQuoteToPeriod(wk, q, 'wk');
  assert.deepEqual(a.at(-1), { time: '2026-10-12', open: 2510, high: 2550, low: 2495, close: 2505, volume: 22486 });
  const b = applyQuoteToPeriod(wk, { ...q, date: '2026-10-19' }, 'wk');
  assert.equal(b.length, 3);
  assert.equal(b.at(-1).time, '2026-10-19');
  const mo = [{ time: '2026-10-01', open: 2490, high: 2590, low: 2485, close: 2540, volume: 1 }];
  assert.equal(applyQuoteToPeriod(mo, q, 'mo').at(-1).close, 2505);
  assert.equal(applyQuoteToPeriod(mo, null, 'mo'), mo);
});

test('limitState 漲停／跌停判斷', () => {
  assert.equal(limitState({ price: 294.5, limitUp: 294.5, limitDown: 241.5 }), 'up');
  assert.equal(limitState({ price: 241.5, limitUp: 294.5, limitDown: 241.5 }), 'down');
  assert.equal(limitState({ price: 280, limitUp: 294.5, limitDown: 241.5 }), null);
  // 沒有交易所漲跌停價：昨收 268 → 漲停 294.5、跌停 241.5
  assert.equal(limitState({ price: 294.5, prevClose: 268 }), 'up');
  assert.equal(limitState({ price: 241.5, prevClose: 268 }), 'down');
  assert.equal(limitState({ price: 294, prevClose: 268 }), null);
  // 跨升降單位：昨收 47 → 漲停 51.7、跌停 42.3
  assert.equal(limitState({ price: 51.7, prevClose: 47 }), 'up');
  assert.equal(limitState({ price: 42.3, prevClose: 47 }), 'down');
  assert.equal(limitState({ price: null, prevClose: 47 }), null);
});

test('rsi 價格完全持平時為 50（中性），不是 100', () => {
  const o = rsi(Array(20).fill(10));
  assert.equal(o.at(-1), 50);
  assert.equal(o[14], 50);
});

test('mergeLive 同日報價缺欄位時保留既有 K 棒的 open/high/low/volume', () => {
  const bars = [{ time: '2026-10-08', open: 1, high: 2, low: 1, close: 1.5, volume: 500 }];
  assert.equal(mergeLive(bars, { date: '2026-10-08', price: 3 }), true);
  assert.deepEqual(bars[0], { time: '2026-10-08', open: 1, high: 3, low: 1, close: 3, volume: 500 });
  mergeLive(bars, { date: '2026-10-08', price: 2, volume: 800 });
  assert.equal(bars[0].volume, 800);
  assert.equal(bars[0].high, 3);
});

test('sma 遇 NaN 只影響含 NaN 的窗口，之後恢復', () => {
  assert.deepEqual(sma([1, 2, NaN, 4, 5, 6, 7], 2), [NaN, 1.5, NaN, NaN, 4.5, 5.5, 6.5]);
});

test('ema 遇 NaN 該點為 NaN，之後從前一個有效值接續', () => {
  const o = ema([1, 2, NaN, 4], 3);
  const clean = ema([1, 2, 4], 3);
  assert.ok(Number.isNaN(o[2]));
  assert.equal(o[3], clean[2]);
  assert.ok(Number.isNaN(ema([NaN, 5, 6], 3)[0]));
  assert.equal(ema([NaN, 5, 6], 3)[1], 5);
  const m = macd([...Array(40).fill(10), NaN, ...Array(10).fill(11)]);
  assert.ok(Number.isFinite(m.dif.at(-1)));
});

test('relativeSeries / relativeReturn 基準收盤為 0 時不回 Infinity', () => {
  const bars = [{ time: 'a', close: 10 }, { time: 'b', close: 11 }];
  const rs = relativeSeries(bars, [{ time: 'a', close: 0 }, { time: 'b', close: 0 }]);
  rs.forEach((v) => assert.ok(Number.isNaN(v)));
  assert.equal(relativeReturn(bars, [{ time: 'a', close: 0 }, { time: 'b', close: 5 }], 1), null);
  assert.equal(relativeReturn([{ time: 'a', close: 0 }, { time: 'b', close: 1 }], [{ time: 'a', close: 1 }, { time: 'b', close: 2 }], 1), null);
  // 正常資料
  const ok = relativeReturn(bars, [{ time: 'a', close: 100 }, { time: 'b', close: 110 }], 1);
  assert.ok(Math.abs(ok.rel) < 1e-9);
});

test('mergeLive 防護：price 為 NaN/0 不合併', () => {
  const bars = [{ time: '2026-10-08', open: 1, high: 2, low: 1, close: 1.5, volume: 500 }];
  const snap = JSON.stringify(bars);
  assert.equal(mergeLive(bars, { date: '2026-10-08', price: NaN }), false);
  assert.equal(mergeLive(bars, { date: '2026-10-08', price: 0 }), false);
  assert.equal(mergeLive(bars, { date: '2026-10-09', price: NaN }), false);
  assert.equal(JSON.stringify(bars), snap);
});

test('mergeLive 防護：last.high/low 為 null 或 q.high/low 為 NaN 時不把極值壓成 0', () => {
  const bars = [{ time: '2026-10-08', open: 1, high: null, low: null, close: 1.5, volume: 500 }];
  mergeLive(bars, { date: '2026-10-08', price: 3, high: NaN, low: NaN });
  assert.equal(bars[0].high, 3);
  assert.equal(bars[0].low, 3);
});

test('mergeLive 防護：報價 volume 為 0 不覆蓋當日量，>0 才覆蓋', () => {
  const bars = [{ time: '2026-10-08', open: 1, high: 2, low: 1, close: 1.5, volume: 500 }];
  mergeLive(bars, { date: '2026-10-08', price: 2, volume: 0 });
  assert.equal(bars[0].volume, 500);
  mergeLive(bars, { date: '2026-10-08', price: 2, volume: 900 });
  assert.equal(bars[0].volume, 900);
});
