import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRevenue, revenueFlags } from '../lib/revrank.js';
import { filterRevenue } from '../public/revenue.js';

test('parseRevenue 換算成億元並標出一次性因素', () => {
  const rows = parseRevenue([
    { 公司代號: '2408', 公司名稱: '南亞科', 產業別: '半導體業', 資料年月: '11509', '營業收入-當月營收': '45090000', '營業收入-去年當月營收': '6660000', '營業收入-去年同月增減(%)': '576.6', '營業收入-上月比較增減(%)': '0.9', '累計營業收入-前期比較增減(%)': '626.9', 備註: '受市場需求成長影響。' },
    { 公司代號: '8926', 公司名稱: '台汽電', 產業別: '油電燃氣業', 資料年月: '11509', '營業收入-當月營收': '5940000', '營業收入-去年當月營收': '490000', '營業收入-去年同月增減(%)': '1114.1', 備註: '自115年起因將子公司納入合併' },
  ], '上市');
  assert.equal(rows[0].rev, 450.9);
  assert.deepEqual(rows[0].flags, []);
  assert.deepEqual(rows[1].flags, ['併購／子公司']);
  assert.deepEqual(revenueFlags({ ind: '建材營造', note: '', name: '遠雄' }), ['建案認列']);
  assert.deepEqual(revenueFlags({ ind: '其他', note: '', name: 'X', yoy: 500, last: 0.5 }), ['低基期']);
});

test('filterRevenue 依規模、產業、一次性因素篩選並排序', () => {
  const rows = [
    { code: 'A', name: '甲', ind: '半導體業', rev: 100, yoy: 50, cum: 10, mom: 1, flags: [] },
    { code: 'B', name: '乙', ind: '半導體業', rev: 2, yoy: 900, cum: 10, mom: 1, flags: [] },
    { code: 'C', name: '丙', ind: '建材營造', rev: 50, yoy: 300, cum: 10, mom: 1, flags: ['建案認列'] },
  ];
  assert.deepEqual(filterRevenue(rows, { sort: 'yoy', size: 3, ind: '', clean: true }).map((r) => r.code), ['A']);
  assert.deepEqual(filterRevenue(rows, { sort: 'yoy', size: 0, ind: '', clean: false }).map((r) => r.code), ['B', 'C', 'A']);
  assert.deepEqual(filterRevenue(rows, { sort: 'yoy', size: 0, ind: '', clean: false, q: '丙' }).map((r) => r.code), ['C']);
});
