import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pivots, clusterLevels, keyLevels, divergence, analyze } from '../public/ta.js';
import { compute } from '../public/indicators.js';

const day = (i) => new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
const bar = (i, close, spread = 1) => ({ time: day(i), open: close, high: close + spread, low: close - spread, close, volume: 1000 + (i % 7) * 100 });

test('pivots 找出左右各 w 根內的波段高低點', () => {
  const closes = [10, 11, 12, 13, 14, 20, 14, 13, 12, 11, 10, 5, 10, 11, 12, 13, 14];
  const { highs, lows } = pivots(closes.map((c, i) => bar(i, c)), 5, 100);
  assert.deepEqual(highs.map((h) => h.i), [5]);
  assert.deepEqual(lows.map((l) => l.i), [11]);
});

test('clusterLevels 把 1.5% 內的價位合併並計算觸及次數', () => {
  const out = clusterLevels([{ i: 1, price: 100 }, { i: 9, price: 101 }, { i: 5, price: 120 }]);
  assert.equal(out.length, 2);
  assert.equal(out[0].touches, 2);
  assert.equal(out[0].price, 100.5);
  assert.equal(out[0].lastIndex, 9);
});

test('keyLevels 區分現價上方的壓力與下方的支撐', () => {
  // 在 100～120 之間來回震盪，最後停在 110
  const closes = Array.from({ length: 160 }, (_, i) => 110 + 10 * Math.sin(i / 8));
  closes.push(110);
  const bars = closes.map((c, i) => bar(i, c, 0.5));
  const lv = keyLevels(bars, compute(bars));
  const r = lv.resistances.find((l) => l.kind === 'pivot');
  assert.ok(r.price > 118 && r.price < 121.5, `壓力 ${r.price}`);
  assert.ok(r.touches >= 2);
  // 震盪區間底部約 100 的支撐要在清單裡；全部支撐都在現價之下、壓力都在之上
  assert.ok(lv.supports.some((l) => l.kind === 'pivot' && l.price > 98.5 && l.price < 102), JSON.stringify(lv.supports));
  assert.ok(lv.supports.every((l) => l.price < 110) && lv.resistances.every((l) => l.price > 110));
});

test('divergence 偵測價格創高但 RSI 走低的頂背離', () => {
  const bars = Array.from({ length: 30 }, (_, i) => bar(i, 100));
  bars[10] = { ...bar(10, 110), high: 111 };
  bars[22] = { ...bar(22, 112), high: 113 };
  const rsi = bars.map((_, i) => (i === 10 ? 75 : i === 22 ? 65 : 50));
  const d = divergence(bars, rsi, 60);
  assert.equal(d.type, 'bearish');
  assert.equal(d.a.i, 10);
  assert.equal(d.b.i, 22);
  // 價格只墊高 0.2%：太小，不算背離
  bars[22] = { ...bar(22, 110.2), high: 111.2 };
  assert.equal(divergence(bars, rsi, 60), null);
});

test('keyLevels 把最近幾天剛創的高點算成壓力', () => {
  const closes = Array.from({ length: 120 }, (_, i) => 100 + i * 0.2); // 一路走高
  closes.push(130, 127, 126); // 兩天前創高 130 後拉回
  const bars = closes.map((c, i) => bar(i, c, 0.5));
  const lv = keyLevels(bars, compute(bars));
  const r = lv.resistances.find((l) => l.kind === 'pivot');
  assert.ok(r && Math.abs(r.price - 130.5) < 0.01, `壓力 ${r?.price}`);
});

test('analyze 產生各段文章，資料不足時回傳 null', () => {
  const up = Array.from({ length: 200 }, (_, i) => bar(i, 100 + i * 0.5 + Math.sin(i / 3) * 2));
  const r = analyze(up, compute(up), (v) => v.toFixed(1));
  assert.deepEqual(r.sections.map((s) => s.key), ['trend', 'momentum', 'volume', 'volatility', 'levels', 'watch']);
  assert.match(r.sections[0].text, /多頭排列/);
  assert.ok(!r.sections.some((s) => /建議|買進|賣出/.test(s.text)), '文章不應出現買賣建議');
  // 一路上漲：趨勢段標成偏多，並在 html 中把「多頭排列」標成紅色；text 不含標籤
  assert.equal(r.sections[0].tone, 'bull');
  assert.match(r.sections[0].html, /<em class="t-up">多頭排列<\/em>/);
  assert.ok(!/<[^>]+>/.test(r.sections[0].text));
  assert.equal(analyze(up.slice(0, 50), compute(up.slice(0, 50))), null);
});

test('趨勢段落直接列出站上與位於其下的均線', async () => {
  const { analyze } = await import('../public/ta.js');
  // 先漲後小跌：收盤站上 20、60 日均線，但在 5 日均線之下
  const bars = [];
  for (let i = 0; i < 120; i++) {
    const c = i < 118 ? 100 + i : 217 - (i - 117) * 2;
    bars.push({ time: `2026-01-${String(i).padStart(3, '0')}`, open: c, high: c + 1, low: c - 1, close: c, volume: 1000 });
  }
  const { compute } = await import('../public/indicators.js');
  const r = analyze(bars, compute(bars));
  const trend = r.sections.find((s) => s.key === 'trend').text;
  assert.match(trend, /站上 20、60 日均線，在 5 日均線之下/);
});
