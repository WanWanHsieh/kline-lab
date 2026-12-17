import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankPicks, hitStats, sessionOf, traded, listFresh } from '../public/aipick.js';
import { dropUnfinished } from '../kronos/bars.mjs';

const item = (asOf, last, up, mid0) => ({ name: 'x', asOf, last, upShare1: up, mid: [mid0] });

test('rankPicks 依隔日看漲比例排序、同分比預估漲幅，排除指數與沒有隔日預測的', () => {
  const r = rankPicks({
    '^TWII': item('2026-12-16', 20000, 1, 21000),
    A: item('2026-12-16', 100, 0.8, 101),
    B: item('2026-12-16', 100, 0.8, 103),
    C: item('2026-12-16', 100, 0.9, 99),
    D: { name: '舊資料', asOf: '2026-12-16', last: 100, mid: [110] },
  }, 3);
  assert.deepEqual(r.map((p) => p.symbol), ['C', 'B', 'A']);
  assert.equal(r[1].up, 0.8);
  assert.ok(Math.abs(r[1].exp - 0.03) < 1e-9);
});

test('hitStats 每天取前 n 名對答案，並算同期全部股票上漲比例', () => {
  const h = (symbol, asOf, upShare1, last, close1) => ({ symbol, asOf, last, upShare1, mid1: last, close1, date1: '2026-12-1' + asOf.slice(-1) });
  const hist = [
    h('A', '2026-12-14', 0.9, 100, 101), h('B', '2026-12-14', 0.8, 100, 99), h('C', '2026-12-14', 0.1, 100, 102),
    h('A', '2026-12-15', 0.7, 100, 100), h('B', '2026-12-15', 0.6, 100, 105), h('C', '2026-12-15', 0.2, 100, 90),
    h('^TWII', '2026-12-15', 1, 100, 200),
    { symbol: 'A', asOf: '2026-12-16', last: 100, upShare1: 0.9 }, // 還沒有隔日收盤，不算
    { symbol: 'A', asOf: '2026-12-01', last: 100, upShare5: 0.9, close1: 120 }, // 舊格式沒有隔日預測，不算
  ];
  const s = hitStats(hist, { n: 2 });
  assert.equal(s.days, 2);
  assert.equal(s.picks, 4);
  assert.equal(s.hits, 2); // 12/14：A 命中、B 沒有；12/15：A 平盤算未命中、B 命中
  assert.equal(s.rate, 0.5);
  assert.equal(s.baseRate, 3 / 6);
  assert.deepEqual(s.last, { asOf: '2026-12-15', date1: '2026-12-15', n: 2, hits: 1 });
  assert.equal(hitStats(hist, { n: 2, days: 1 }).days, 1);
  assert.deepEqual(hitStats([]), { days: 0, picks: 0, hits: 0, rate: null, baseRate: null, last: null });
});

test('sessionOf 依報價日期與台北時間判斷尚未開盤、盤中、已收盤', () => {
  const at = (hhmm) => Date.parse(`2026-12-17T${hhmm}:00+08:00`);
  assert.equal(sessionOf('2026-12-16', '2026-12-16', at('08:30')), 'wait');
  assert.equal(sessionOf('2026-12-16', undefined, at('10:00')), 'wait');
  assert.equal(sessionOf('2026-12-16', '2026-12-17', at('10:00')), 'live');
  assert.equal(sessionOf('2026-12-16', '2026-12-17', at('13:31')), 'closed');
  assert.equal(sessionOf('2026-12-16', '2026-12-17', at('15:00')), 'closed');
});

test('dropUnfinished 台北 14:30 前去掉今天還沒收完的日 K', () => {
  const bars = [{ time: '2026-12-16' }, { time: '2026-12-17' }];
  const at = (hhmm) => Date.parse(`2026-12-17T${hhmm}:00+08:00`);
  assert.deepEqual(dropUnfinished(bars, at('12:53')).map((b) => b.time), ['2026-12-16']);
  assert.equal(dropUnfinished(bars, at('14:30')).length, 2);
  assert.equal(dropUnfinished(bars, Date.parse('2026-12-18T10:00:00+08:00')).length, 2); // 最後一根不是今天
  assert.deepEqual(dropUnfinished([], at('10:00')), []);
});

test('traded 開盤前報價日期已換成今天但沒有成交時，不拿來對答案', () => {
  assert.equal(traded({ date: '2026-12-17', price: 2020, open: null, volume: null }, '2026-12-16'), false);
  assert.equal(traded({ date: '2026-12-17', price: 2030, open: 2025, volume: 1000 }, '2026-12-16'), true);
  assert.equal(traded({ date: '2026-12-17', price: 2030, open: null, volume: 5 }, '2026-12-16'), true);
  assert.equal(traded({ date: '2026-12-16', price: 2030, open: 2025, volume: 5 }, '2026-12-16'), false);
  assert.equal(traded(undefined, '2026-12-16'), false);
});

test('rankPicks 只取最新起點日的股票，並優先用沿用的隔日中間值', () => {
  const r = rankPicks({
    OLD: item('2026-12-15', 100, 1, 110), // 資料落後一天，不可混進來
    A: item('2026-12-16', 100, 0.5, 101),
    B: { ...item('2026-12-16', 100, 0.5, 101), mid1: 104 },
  });
  assert.deepEqual(r.map((p) => p.symbol), ['B', 'A']);
  assert.ok(Math.abs(r[0].exp - 0.04) < 1e-9);
});

test('listFresh 名單過期（起點是前天）時不拿今天的價格對答案', () => {
  const picks = [
    { symbol: 'A', asOf: '2026-12-10', next: '2026-12-11', last: 100 },
    { symbol: 'B', asOf: '2026-12-10', next: '2026-12-11', last: 50 },
  ];
  const q = (date, prevClose) => ({ date, price: 1, open: 1, volume: 10, prevClose });
  // 正常：報價日就是下一個平日
  assert.equal(listFresh(picks, { A: q('2026-12-11', 999), B: q('2026-12-11', 999) }), true);
  // 排程延遲：12/12 還掛著 12/10 起點的名單，昨收（12/11 收盤）和起點價不同 → 過期
  assert.equal(listFresh(picks, { A: q('2026-12-12', 101), B: q('2026-12-12', 49) }), false);
  // 中間遇到休市：昨收仍是起點價 → 有效（其中一檔除息參考價不同，看多數）
  const three = [...picks, { symbol: 'C', asOf: '2026-12-10', next: '2026-12-11', last: 20 }];
  assert.equal(listFresh(three, { A: q('2026-12-14', 100), B: q('2026-12-14', 50), C: q('2026-12-14', 19.5) }), true);
  // 還沒開盤：無從判斷，不算過期
  assert.equal(listFresh(picks, { A: { date: '2026-12-12', price: 100, open: null, volume: null } }), true);
});
