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

test('newsTone 與 pending：新聞快照判斷與只拍還沒拍過的', async () => {
  const { newsTone, pending } = await import('../kronos/news.mjs');
  assert.deepEqual(newsTone({ method: 'claude', counts: { bullish: 3, bearish: 1, neutral: 2 } }), { tone: 'up', b: 3, s: 1, n: 2, by: 'claude' });
  assert.equal(newsTone({ method: 'keywords', counts: { bullish: 0, bearish: 2, neutral: 0 } }).tone, 'down');
  assert.equal(newsTone({ counts: { bullish: 1, bearish: 1, neutral: 0 } }).tone, 'flat');
  assert.equal(newsTone({ counts: { bullish: 0, bearish: 0, neutral: 0 } }), null); // 沒新聞不拍，下次再補
  assert.equal(newsTone({ error: 'x' }), null);
  const latest = { items: { '^TWII': { asOf: '2026-12-17' }, 2330: { asOf: '2026-12-17' }, 2317: { asOf: '2026-12-17' }, 1101: { asOf: '2026-12-16' } } };
  const hist = [{ symbol: '2330', asOf: '2026-12-17', news: { tone: 'up' } }, { symbol: '2317', asOf: '2026-12-16', news: { tone: 'up' } }];
  assert.deepEqual(pending(latest, hist), { asOf: '2026-12-17', symbols: ['2317'] });
});

test('newsStats 與 newsCell', async () => {
  const { newsStats, newsCell } = await import('../public/aipick.js');
  const h = (symbol, up, last, close1, tone) => ({ symbol, asOf: '2026-12-17', upShare1: up, mid1: last, last, close1, ...(tone ? { news: { tone } } : {}) });
  const hist = [h('A', 0.9, 10, 11, 'up'), h('B', 0.8, 10, 9, 'up'), h('C', 0.7, 10, 9, 'down'), h('D', 0.6, 10, 11, 'flat'), h('E', 0.5, 10, 11), h('^TWII', 1, 10, 11, 'up')];
  const s = newsStats(hist, { n: 2 });
  assert.deepEqual(s, { days: 1, bull: { n: 2, up: 1 }, bear: { n: 1, up: 0 }, both: { n: 2, up: 1 }, top: { n: 2, up: 1 } });
  // 前 n 名用全部股票排：沒有快照的股票也佔名次
  const s2 = newsStats([h('X', 0.95, 10, 11), ...hist], { n: 2 });
  assert.deepEqual([s2.both, s2.top], [{ n: 1, up: 1 }, { n: 2, up: 2 }]);
  assert.equal(newsStats(hist.map(({ news: _, ...r }) => r)).days, 0); // 沒有任何快照的日子不算
  assert.equal(newsStats([]).days, 0);
  assert.match(newsCell({ tone: 'up', b: 3, s: 1, n: 0, by: 'claude' }), /class="up".*偏多 <small>3:1/);
  assert.match(newsCell({ tone: 'none', b: 0, s: 0, n: 0 }), /無新聞<\/td>/);
  assert.equal(newsCell(null), '<td class="flat">—</td>');
  assert.equal(newsCell({ tone: '__proto__' }), '<td class="flat">—</td>');
});

test('modelOf 與 chipModel：自選股的模型資料', async () => {
  const { modelOf, chipModel } = await import('../public/aipick.js');
  const items = {
    2330: { asOf: '2026-12-18', last: 100, upShare1: 0.85, mid1: 101.6, news: { tone: 'up', b: 2, s: 0, n: 1 } },
    2317: { asOf: '2026-12-17', last: 100, upShare1: 0.9, mid1: 102 }, // 資料落後
    '^TWII': { asOf: '2026-12-18', last: 100, upShare1: 0.5, mid1: 100 },
  };
  const m = modelOf(items, '2330');
  assert.equal(m.up, 0.85); assert.ok(Math.abs(m.exp - 0.016) < 1e-9);
  assert.equal(modelOf(items, '2317'), null);
  assert.equal(modelOf(items, '^TWII'), null);
  assert.equal(modelOf(items, 'AAPL'), null);
  assert.equal(modelOf(items, '__proto__'), null);
  assert.match(chipModel(m, true), /模擬上漲 85%・新聞偏多/);
  assert.match(chipModel(null, false), /不在模擬清單/);
  assert.equal(chipModel(null, true), '');
});

test('watchSplit：自選股依門檻分成偏漲／偏跌／不在清單', async () => {
  const { watchSplit } = await import('../public/aipick.js');
  const d = '2026-12-18';
  const items = {
    A: { asOf: d, name: 'a', last: 100, upShare1: 0.7, mid1: 100.5 },  // 比例剛好 70% → 偏漲
    B: { asOf: d, name: 'b', last: 100, upShare1: 0.5, mid1: 102 },    // 預估 +2% → 偏漲
    C: { asOf: d, name: 'c', last: 100, upShare1: 0.3, mid1: 100 },    // 比例 30% → 偏跌
    D: { asOf: d, name: 'd', last: 100, upShare1: 0.55, mid1: 97.5 },  // 預估 −2.5% → 偏跌
    E: { asOf: d, name: 'e', last: 100, upShare1: 0.5, mid1: 101 },    // 都沒到 → 不列
    F: { asOf: d, name: 'f', last: 100, upShare1: 0.8, mid1: 97 },     // 兩邊都碰到 → 依比例算偏漲
    G: { asOf: '2026-12-17', name: 'g', last: 100, upShare1: 0.9, mid1: 105 }, // 資料落後 → 不列
    '^TWII': { asOf: d, last: 100, upShare1: 0.9, mid1: 105 },
  };
  const r = watchSplit(items, ['E', 'C', 'B', 'A', 'D', 'F', 'G', '^TWII', 'AAPL', 'A', '__proto__']);
  assert.deepEqual(r.up.map((x) => x.symbol), ['F', 'A', 'B']);
  assert.deepEqual(r.down.map((x) => x.symbol), ['C', 'D']);
  assert.deepEqual(r.out, ['AAPL', '__proto__']);
  assert.equal(r.up[1].name, 'a');
  assert.deepEqual(watchSplit(null, ['2330']), { up: [], down: [], out: ['2330'] });
  assert.deepEqual(watchSplit(items, []), { up: [], down: [], out: [] });
});
