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

test('filterRevenue 篩選最新公布（依第一次出現的日期）', () => {
  const rows = [
    { code: 'A', name: '甲', ind: 'x', rev: 10, yoy: 1, flags: [], seen: '2026-10-16' },
    { code: 'B', name: '乙', ind: 'x', rev: 10, yoy: 2, flags: [], seen: '2026-10-14' },
    { code: 'C', name: '丙', ind: 'x', rev: 10, yoy: 3, flags: [], seen: null },
  ];
  const f = (fresh) => filterRevenue(rows, { sort: 'yoy', size: 0, clean: false, fresh }, '2026-10-16').map((r) => r.code);
  assert.deepEqual(f(0), ['C', 'B', 'A']);
  assert.deepEqual(f(1), ['A']);
  assert.deepEqual(f(3), ['B', 'A']);
});

test('parseIncome 讀出 EPS 與稅前淨利（各業別欄位名稱不同）', async () => {
  const { parseIncome } = await import('../lib/revrank.js');
  const r = parseIncome([
    { 公司代號: '2330', 年度: '115', 季別: '2', '稅前淨利（淨損）': '1550229773.00', '基本每股盈餘（元）': '49.33' },
    { 公司代號: '2881', 年度: '115', 季別: '2', 繼續營業單位稅前損益: '16468262.00', '基本每股盈餘（元）': '6.67' },
    { SecuritiesCompanyCode: '3324', Year: '115', Season: '2', '稅前淨利（淨損）': '2890000', '基本每股盈餘（元）': '23.01' },
  ]);
  assert.deepEqual(r.map((x) => [x.code, x.eps, x.pretax, x.season]), [['2330', 49.33, 1550229773, 2], ['2881', 6.67, 16468262, 2], ['3324', 23.01, 2890000, 2]]);
});

test('parseMopsRevenue 解析公開資訊觀測站的當月營收彙總頁', async () => {
  const { parseMopsRevenue } = await import('../lib/revrank.js');
  const td = (v) => `<td align=right>${v}</td>`;
  const html = '<table><tr><th>產業別：半導體業</th></tr><tr><th>公司代號</th></tr>'
    + `<tr><td>2330</td><td>台積電</td>${td('586,890,319')}${td('511,857,399')}${td('367,473,051')}${td('14.65')}<TD align=right>59.71</TD>${td('4,485,617,293')}${td('3,130,436,902')}${td('43.29')}<td>因先進製程產品需求增加所致。</td></tr>`
    + '<tr><td>合計</td></tr></table><table><tr><th>產業別：水泥工業</th></tr>'
    + `<tr><td>1101</td><td>台泥</td>${td('16,357,176')}${td('14,321,556')}${td('13,882,248')}${td('14.21')}${td('17.83')}${td('129,405,701')}${td('123,320,545')}${td('4.93')}<td>-</td></tr></table>`;
  const r = parseMopsRevenue(html, '上市', '11510');
  assert.deepEqual(r.map((x) => [x.code, x.ind]), [['2330', '半導體業'], ['1101', '水泥工業']]);
  assert.equal(r[0].rev.toFixed(1), '5868.9');
  assert.equal(r[0].yoy, 59.71);
  assert.equal(r[0].mom, 14.65);
  assert.equal(r[0].cum, 43.29);
  assert.equal(r[1].note, '');
});
