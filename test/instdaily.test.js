import test from 'node:test';
import assert from 'node:assert/strict';
import { parseT86, parseTpexInst, collectStockInstDays, stockSeries, reusableDays, nextWindow } from '../lib/instdaily.js';

// 證交所 T86（2026-12-11 實際格式，節錄）
const T86_FIELDS = ['證券代號', '證券名稱', '外陸資買進股數(不含外資自營商)', '外陸資賣出股數(不含外資自營商)', '外陸資買賣超股數(不含外資自營商)', '外資自營商買進股數', '外資自營商賣出股數', '外資自營商買賣超股數', '投信買進股數', '投信賣出股數', '投信買賣超股數', '自營商買賣超股數', '自營商買進股數(自行買賣)', '自營商賣出股數(自行買賣)', '自營商買賣超股數(自行買賣)', '自營商買進股數(避險)', '自營商賣出股數(避險)', '自營商買賣超股數(避險)', '三大法人買賣超股數'];
const t86 = (date = '20261211') => ({
  stat: 'OK', date, fields: T86_FIELDS,
  data: [
    ['2330', '台積電', '16,138,764', '23,249,917', '-7,111,153', '0', '0', '0', '580,979', '511,001', '69,978', '-250,455', '267,140', '800,900', '-533,760', '1,190,844', '907,539', '283,305', '-7,291,630'],
    ['00878', '國泰永續高股息', '1', '1', '2,500', '0', '0', '0', '0', '0', '0', '-1,000', '0', '0', '0', '0', '0', '0', '1,500'],
    ['030123', '某權證', '1', '1', '1', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '1'],
  ],
});
// 櫃買中心 dailyTrade（2026-12-11 實際格式，節錄）
const tpex = (date = '20261211', rows = [['6488', '環球晶', '2,035,057', '1,769,150', '265,907', '0', '0', '0', '2,035,057', '1,769,150', '265,907', '0', '0', '0', '8,000', '12,400', '-4,400', '87,954', '205,651', '-117,697', '95,954', '218,051', '-122,097', '143,810']]) => ({
  stat: 'ok', date,
  tables: [{ title: '三大法人買賣明細資訊', fields: ['代號', '名稱', ...Array(21).fill('買賣超股數'), '三大法人買賣超股數合計'], data: rows }],
});

test('parseT86：依證交所定義換算成張，只保留股票與 ETF', () => {
  const m = parseT86(t86(), '20261211');
  assert.deepEqual(m.get('2330'), [-7111, 70, -250, -7292]);
  assert.deepEqual(m.get('00878'), [3, 0, -1, 2]);
  assert.equal(m.has('030123'), false, '權證不保留');
  assert.equal(parseT86({ stat: '很抱歉，沒有符合條件的資料!' }), null);
  assert.throws(() => parseT86({ stat: '查詢過於頻繁' }), /回應異常/);
  assert.throws(() => parseT86(t86('20261210'), '20261211'), /格式不符/);
  assert.throws(() => parseT86({ ...t86(), fields: T86_FIELDS.slice(0, 5) }, '20261211'), /欄位不符/);
  // 欄位位置跑掉（外資＋投信＋自營商≠合計）：丟錯
  const bad = t86();
  bad.data[0] = [...bad.data[0]];
  bad.data[0][10] = '1';
  assert.throws(() => parseT86(bad, '20261211'), /驗算不符/);
});

test('parseTpexInst：依位置取欄位，沒有資料回 null', () => {
  const m = parseTpexInst(tpex(), '20261211');
  assert.deepEqual(m.get('6488'), [266, 0, -122, 144]);
  assert.equal(parseTpexInst(tpex('20261213', []), '20261213'), null);
  assert.throws(() => parseTpexInst({ stat: 'error' }), /回應異常/);
  assert.throws(() => parseTpexInst(tpex('20261210'), '20261211'), /格式不符/);
  assert.throws(() => parseTpexInst({ stat: 'ok', date: '20261211', tables: [{ fields: ['a'], data: [['6488']] }] }, '20261211'), /欄位不符/);
  // 依位置取欄，位置跑掉時靠合計驗算擋下
  const shifted = tpex('20261211', [['6488', '環球晶', ...Array(21).fill('1'), '143,810']]);
  assert.throws(() => parseTpexInst(shifted, '20261211'), /驗算不符/);
});

test('collectStockInstDays：跳過週末、湊滿就停、中途失敗只保留連續的日子並回傳錯誤', async () => {
  const asked = [];
  const day = (ymd) => ({ date: ymd, twse: new Map(), tpex: new Map() });
  const got = await collectStockInstDays(async (ymd) => { asked.push(ymd); return day(ymd); }, { want: 7 });
  assert.equal(got.days.length, 7);
  assert.equal(got.err, null);
  assert.ok(asked.every((y) => ![0, 6].includes(new Date(`${y.slice(0, 4)}-${y.slice(4, 6)}-${y.slice(6)}T00:00:00Z`).getUTCDay())), '不查週末');
  // 第 3 個「非今天」的查詢失敗 → 只保留前面連續的日子，並帶回錯誤
  let n = 0;
  const boom = new Error('x');
  const partial = await collectStockInstDays(async (ymd, isToday) => { if (!isToday && ++n === 3) throw boom; return day(ymd); }, { want: 10 });
  assert.ok(partial.days.length >= 2 && partial.days.length <= 3);
  assert.equal(partial.err, boom);
  // 全部失敗 → 沒有天數，帶回錯誤
  const none = await collectStockInstDays(async () => { throw boom; }, { lookback: 10 });
  assert.equal(none.days.length, 0);
  assert.equal(none.err, boom);
  const progress = [];
  await collectStockInstDays(async (ymd) => day(ymd), { want: 3, onProgress: (d) => progress.push(d.length) });
  assert.deepEqual(progress, [1, 2, 3]);
});

test('collectStockInstDays：今天查詢失敗視為還沒公布，繼續往前查', async () => {
  const day = (ymd) => ({ date: ymd, twse: new Map(), tpex: new Map() });
  const r = await collectStockInstDays(async (ymd, isToday) => { if (isToday) throw new Error('今天還沒公布'); return day(ymd); }, { want: 3 });
  assert.equal(r.days.length, 3);
  assert.equal(r.err, null);
});

test('reusableDays／nextWindow：重新整理只沿用兩市場齊全的日子，出錯時不縮短已有的視窗', () => {
  const full = (date) => ({ date, twse: new Map(), tpex: new Map() });
  const known = reusableDays([full('2026-12-11'), { date: '2026-12-12', twse: new Map(), tpex: null }]);
  assert.deepEqual([...known.keys()], ['2026-12-11']);
  const old = Array.from({ length: 60 }, (_, i) => full(`d${i}`));
  const short = [full('a'), full('b')];
  assert.equal(nextWindow(old, { days: short, err: new Error('x') }), old, '出錯且比較短：保留舊視窗');
  assert.equal(nextWindow(old, { days: short, err: null }), short, '沒出錯：採用新結果');
  const longer = Array.from({ length: 61 }, (_, i) => full(`n${i}`));
  assert.equal(nextWindow(old, { days: longer, err: new Error('x') }), longer, '出錯但不比較短：採用新結果');
});

test('stockSeries：轉成單一股票舊到新清單，上市上櫃都找得到，沒交易的日子略過', () => {
  const days = [
    { date: '2026-12-11', twse: new Map([['2330', [1, 2, 3, 6]]]), tpex: new Map([['6488', [4, 5, 6, 15]]]) },
    { date: '2026-12-10', twse: new Map([['2330', [7, 8, 9, 24]]]), tpex: null },
    { date: '2026-12-09', twse: new Map(), tpex: new Map([['6488', [1, 1, 1, 3]]]) },
  ];
  assert.deepEqual(stockSeries(days, '2330').map((d) => d.date), ['2026-12-10', '2026-12-11']);
  assert.deepEqual(stockSeries(days, '2330').at(-1), { date: '2026-12-11', foreign: 1, trust: 2, dealer: 3, total: 6 });
  assert.deepEqual(stockSeries(days, '6488').map((d) => d.total), [3, 15]);
  assert.deepEqual(stockSeries(days, '9999'), []);
});
