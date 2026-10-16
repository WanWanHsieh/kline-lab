import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTwseAll, parseTpexAll, memberRows, THEMES } from '../lib/hot.js';

test('parseTwseAll / parseTpexAll 讀出代號、收盤與成交張數', () => {
  const twse = { tables: [{ fields: ['證券代號', '證券名稱', '成交股數', '收盤價'], data: [['2330', '台積電', '58,486,711', '2,440.00']] }] };
  assert.deepEqual(parseTwseAll(twse), [{ code: '2330', name: '台積電', close: 2440, vol: 58486.711 }]);
  const tpex = { tables: [{ fields: ['代號', '名稱', '收盤 ', '漲跌', '成交股數  '], data: [['3324', '雙鴻', '1,410.00', '-80.00', '2,068,000']] }] };
  assert.deepEqual(parseTpexAll(tpex), [{ code: '3324', name: '雙鴻', close: 1410, vol: 2068 }]);
});

test('memberRows 算出 5／20 日漲跌並排除成交量太小的', () => {
  const day = (rows) => new Map(rows.map(([code, close, vol]) => [code, { code, name: code, close, vol }]));
  const d0 = day([['A', 120, 5000], ['B', 50, 100]]), d5 = day([['A', 100, 1], ['B', 40, 1]]), d20 = day([['A', 80, 1], ['B', 25, 1]]);
  const r = memberRows(['A', 'B', 'C'], d0, d5, d20);
  assert.equal(r.length, 1);
  assert.ok(Math.abs(r[0].r5 - 0.2) < 1e-12 && Math.abs(r[0].r20 - 0.5) < 1e-12);
  assert.equal(memberRows(['B'], d0, d5, d20, 0).length, 1);
  assert.ok(THEMES.every((t) => t.codes.length >= 4));
});
