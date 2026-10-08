import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMis, normalizeSymbol, parseDaily, twMarketState } from '../lib/sources.js';

// 2026-10-08 (四) 台北時間
const at = (hhmm) => new Date(`2026-10-08T${hhmm}:00+08:00`);

test('normalizeMis 解析成交價、五檔與漲跌', () => {
  const q = normalizeMis({
    c: '2330', n: '台積電', ex: 'tse', z: '2550.0000', y: '2585.0000', o: '2550.0000', h: '2575.0000', l: '2550.0000',
    v: '20154', u: '2840.0000', w: '2330.0000', d: '20261008', t: '13:30:00',
    a: '2555.0000_2560.0000_', f: '140_235_', b: '2550.0000_2545.0000_', g: '69_1314_',
  }, at('10:00'));
  assert.equal(q.price, 2550);
  assert.equal(q.change, -35);
  assert.equal(q.date, '2026-10-08');
  assert.equal(q.yahooSymbol, '2330.TW');
  assert.deepEqual(q.bids[1], { price: 2545, volume: 1314 });
  assert.equal(q.asks.length, 2);
  assert.equal(q.marketState, 'open');
});

test('normalizeMis 在該快照沒有成交時退回其他價格欄位', () => {
  const q = normalizeMis({ c: '6488', ex: 'otc', z: '-', pz: '1130.0000', y: '1215.0000', d: '20261008' });
  assert.equal(q.price, 1130);
  assert.equal(q.exchange, '上櫃');
  assert.equal(q.yahooSymbol, '6488.TWO');
});

test('normalizeSymbol', () => {
  assert.equal(normalizeSymbol(' 2330 '), '2330');
  assert.equal(normalizeSymbol('6488.two'), '6488');
  assert.equal(normalizeSymbol('00878'), '00878');
  assert.equal(normalizeSymbol('aapl'), 'AAPL');
  assert.equal(normalizeSymbol('台積電'), null);
});

test('twMarketState 依台北時間與資料日期判斷', () => {
  assert.equal(twMarketState('2026-10-08', at('08:45')), 'pre');
  assert.equal(twMarketState('2026-10-08', at('09:00')), 'open');
  assert.equal(twMarketState('2026-10-08', at('13:30')), 'closed');
  assert.equal(twMarketState('2026-10-07', at('10:00')), 'closed'); // 資料不是今天：休市
  assert.equal(twMarketState('2026-10-10', new Date('2026-10-10T10:00:00+08:00')), 'closed'); // 週六
});

test('parseDaily 以交易所時區換算日期、略過缺值、成交量換算成張', () => {
  const ts = Date.UTC(2026, 9, 7, 1, 0) / 1000; // 台北 09:00
  const bars = parseDaily({
    meta: { gmtoffset: 28800 },
    timestamp: [ts, ts + 86400, ts + 86400 * 2],
    indicators: { quote: [{ open: [10, null, 12], high: [11, 1, 13], low: [9, 1, 11], close: [10.5, 1, 12.5], volume: [5000, 1, 7000] }] },
  }, { lotSize: 1000 });
  assert.equal(bars.length, 2);
  assert.equal(bars[0].time, '2026-10-07');
  assert.equal(bars[1].time, '2026-10-09');
  assert.equal(bars[1].volume, 7);
});
