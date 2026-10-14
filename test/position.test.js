import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tradePnl, taxRate, positionPlan } from '../public/position.js';

test('tradePnl 扣買賣手續費（最低 20 元）與證交稅', () => {
  // 100 元買 1 張、110 元賣：買 100,000＋手續費 142；賣 110,000－手續費 156－證交稅 330（手續費無條件捨去）
  const r = tradePnl(100, 110, 1, 0.003);
  assert.equal(r.amount, 110000 - 156 - 330 - 100142);
  assert.ok(Math.abs(r.rate - (110000 - 156 - 330 - 100142) / 100142) < 1e-9);
  // 零股（不到 1 張）手續費最低 1 元：136 元買 300 股、117 元賣，2.8 折
  const odd = tradePnl(136, 117, 0.3, 0.003, 0.28);
  // 買 40,800＋手續費 floor(40800×0.001425×0.28)=16；賣 35,100－手續費 14－證交稅 105
  assert.equal(odd.amount, 35100 - 14 - 105 - (40800 + 16));
  assert.equal(tradePnl(10, 10, 0.01, 0.003).amount, 100 - 1 - 0 - 101); // 10 股：手續費以 1 元計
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
