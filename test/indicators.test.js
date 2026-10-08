import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sma, rsi, kd, crossed, mergeLive, twTick, percentileRank, quantile } from '../public/indicators.js';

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
