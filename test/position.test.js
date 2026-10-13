import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tradePnl, taxRate, positionPlan } from '../public/position.js';

test('tradePnl 扣買賣手續費（最低 20 元）與證交稅', () => {
  // 100 元買 1 張、110 元賣：買 100,000＋手續費 143；賣 110,000－手續費 157－證交稅 330
  const r = tradePnl(100, 110, 1, 0.003);
  assert.equal(r.amount, 110000 - 157 - 330 - 100143);
  assert.ok(Math.abs(r.rate - 9370 / 100143) < 1e-9);
  // 低價零股：手續費以 20 元計
  assert.equal(tradePnl(10, 10, 0.1, 0.003).amount, 1000 - 20 - 3 - 1020);
  assert.equal(taxRate('0050'), 0.001);
  assert.equal(taxRate('2330'), 0.003);
});

test('positionPlan 壓力在上、支撐在下，沒有壓力時用一年高點', () => {
  const levels = {
    resistances: [{ price: 2590, kind: 'pivot', touches: 1 }],
    supports: [{ price: 2480, kind: 'ma', name: '月線' }, { price: 2415, kind: 'pivot', touches: 3 }],
    yearHigh: 2600,
  };
  const p = positionPlan({ symbol: '2330', price: 2510, cost: 2400, lots: 2, levels });
  assert.deepEqual(p.rows.map((r) => `${r.side} ${r.label} ${r.price}`), ['profit 前波高低點 2590', 'stop 月線 2480', 'stop 前波高低點（觸及 3 次） 2415']);
  assert.ok(p.now.amount > 0);
  assert.ok(p.rows[2].amount > 0 && p.rows[2].amount < p.rows[1].amount);
  const noRes = positionPlan({ symbol: '2330', price: 2510, levels: { ...levels, resistances: [] } });
  assert.equal(noRes.rows[0].label, '一年高點');
  assert.equal(noRes.has, false);
  assert.equal(noRes.rows[0].amount, undefined);
});
