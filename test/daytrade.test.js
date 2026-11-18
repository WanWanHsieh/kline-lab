import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vwapSeries, floorPivots, dayTradeStats } from '../public/daytrade.js';
import { dayTradeEligibility } from '../lib/daytrade.js';

const bar = (day, i, o, h, l, c, v) => ({ time: Date.parse(`${day}T09:00:00Z`) / 1000 + i * 300, day, open: o, high: h, low: l, close: c, volume: v });

test('vwapSeries 依成交量加權', () => {
  const v = vwapSeries([{ high: 11, low: 9, close: 10, volume: 100 }, { high: 21, low: 19, close: 20, volume: 300 }]);
  assert.equal(v[0], 10);
  assert.equal(v[1], 17.5);
});

test('floorPivots 傳統樞紐點', () => {
  const p = floorPivots(110, 90, 100);
  assert.equal(p.p, 100);
  assert.equal(p.r1, 110);
  assert.equal(p.s1, 90);
  assert.equal(p.r2, 120);
});

test('dayTradeStats 計算跳空、開盤區間、量比與昨日高低', () => {
  const bars = [];
  // 前兩天：每天 4 根，每根 100 張
  for (const d of ['2026-10-07', '2026-10-08']) for (let i = 0; i < 4; i++) bars.push(bar(d, i, 100, 101, 99, 100, 100));
  // 今天：開高 102，前三根區間 101～103，第四根突破到 105，量放大
  bars.push(bar('2026-10-12', 0, 102, 103, 101, 102, 200), bar('2026-10-12', 1, 102, 103, 101, 102, 200), bar('2026-10-12', 2, 102, 103, 101, 103, 200), bar('2026-10-12', 3, 103, 105, 103, 105, 200));
  const s = dayTradeStats(bars);
  assert.equal(s.day, '2026-10-12');
  assert.equal(s.prevClose, 100);
  assert.ok(Math.abs(s.gap - 0.02) < 1e-12);
  assert.equal(s.gapFilled, false);
  assert.deepEqual([s.orb.high, s.orb.low, s.orbPos], [103, 101, 'above']);
  assert.equal(s.volRatio, 2);
  assert.equal(s.prevHigh, 101);
  assert.ok(s.vwapDiff > 0);
});

test('dayTradeEligibility 依證交所／櫃買清單判斷能否當沖', () => {
  const twse = [{ Code: '2330', Suspension: '' }, { Code: '00401A', Suspension: 'Y' }];
  const tpex = [{ 證券代號: '8069', 暫停現股賣出後現款買進當沖註記: '' }];
  assert.deepEqual(dayTradeEligibility('2330', twse, tpex), { ok: true, sellFirst: true });
  assert.deepEqual(dayTradeEligibility('00401A', twse, tpex), { ok: true, sellFirst: false });
  assert.deepEqual(dayTradeEligibility('8069', twse, tpex), { ok: true, sellFirst: true });
  assert.deepEqual(dayTradeEligibility('5475', twse, tpex), { ok: false, sellFirst: false });
  assert.equal(dayTradeEligibility('5475', twse, null), null); // 清單沒抓齊時不下判斷
});

test('dayTradeChecks 依門檻標示符合、留意、不符合', async () => {
  const { dayTradeChecks, DT_COST } = await import('../public/daytrade.js');
  assert.ok(Math.abs(DT_COST - 0.00435) < 1e-12);
  const daily = Array.from({ length: 21 }, (_, i) => ({ close: 100, high: 102, low: 99, volume: 5000 + i }));
  const c = dayTradeChecks({ daily, price: 63.7, tick: 0.1, book: { bid: 36, ask: 40 }, eligibility: { ok: true, sellFirst: true }, events: [], dtRatio: 0.65 });
  const by = Object.fromEntries(c.map((x) => [x.key, x.ok]));
  assert.deepEqual(by, { elig: true, risk: true, liq: true, vol: true, tick: null, depth: null, crowd: false });
  const r = dayTradeChecks({ eligibility: { ok: false, sellFirst: false }, events: [{ kind: 'disposal', label: '處置' }] });
  assert.deepEqual(r.map((x) => x.ok), [false, false]);
  assert.match(r[1].text, /處置股/);
});

test('cdpLevels 用書上雲豹能源的例子驗算（前一天高 206.5、低 201.5、收 206）', async () => {
  const { cdpLevels, cdpZone } = await import('../public/daytrade.js');
  const z = cdpLevels(206.5, 201.5, 206);
  assert.deepEqual(z, { ah: 210, nh: 208.5, cdp: 205, nl: 203.5, al: 200 });
  assert.deepEqual([211, 209, 205, 201, 199].map((p) => cdpZone(p, z)), ['aboveAH', 'nhAh', 'mid', 'alNl', 'belowAL']);
  assert.equal(cdpLevels(null, 1, 1), null);
});

test('dayTradeEligibility 兩份清單都是空陣列時回 null（資料不明）', () => {
  assert.equal(dayTradeEligibility('2330', [], []), null);
  assert.equal(dayTradeEligibility('2330', [], null), null);
  assert.equal(dayTradeEligibility('2330', [{ Code: '2317' }], []), null);
});

test('dayTradeEligibility 兩份清單都有資料卻沒這檔才判定不能當沖', () => {
  assert.deepEqual(dayTradeEligibility('9999', [{ Code: '2317' }], [{ 證券代號: '6488' }]), { ok: false, sellFirst: false });
  assert.deepEqual(dayTradeEligibility('2317', [{ Code: '2317' }], []), { ok: true, sellFirst: true });
});

test('list 收到空陣列時丟錯且不快取，上游恢復後重新抓；呼叫端 eligibility 仍為 null', async () => {
  const { list } = await import('../lib/daytrade.js');
  const realFetch = globalThis.fetch;
  let calls = 0, body = '[]';
  const url = 'https://example.test/oa-empty-case';
  try {
    globalThis.fetch = async () => { calls++; return new Response(body); };
    const a = await Promise.allSettled([list(url)]); // fetchDayTrade 就是這樣呼叫，失敗時 value 為 undefined
    assert.equal(a[0].status, 'rejected');
    assert.equal(dayTradeEligibility('2330', a[0].value ?? null, a[0].value ?? null), null);
    body = '[{"Code":"2330","Suspension":""}]';
    const b = await list(url);
    assert.equal(calls, 2, '空結果不應被快取');
    assert.deepEqual(dayTradeEligibility('2330', b, null), { ok: true, sellFirst: true });
  } finally { globalThis.fetch = realFetch; }
});
