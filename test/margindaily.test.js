import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMiMargn, parseTpexMargin, marginSeries } from '../lib/margindaily.js';

// 證交所 MI_MARGN（2026-12-11 實際格式，節錄）
const MI_FIELDS = ['代號', '名稱', '買進', '賣出', '現金償還', '前日餘額', '今日餘額', '次一營業日限額', '買進', '賣出', '現券償還', '前日餘額', '今日餘額', '次一營業日限額', '資券互抵', '註記'];
const mi = (date = '20261211', rows = [
  ['2330', '台積電', '891', '1,249', '13', '27,669', '27,298', '6,483,091', '1', '0', '0', '3', '2', '6,483,091', '0', ''],
  ['030123', '某權證', '1', '0', '0', '1', '2', '0', '0', '0', '0', '0', '0', '0', '0', ''],
]) => ({
  stat: 'OK', date,
  tables: [
    { title: '115年12月11日 信用交易統計', fields: ['項目', '買進', '賣出', '現金(券)償還', '前日餘額', '今日餘額'], data: [] },
    { title: '115年12月11日 融資融券彙總 (全部)', fields: MI_FIELDS, data: rows },
  ],
});
// 櫃買中心 margin/balance（2026-12-11 實際格式，節錄）
const TP_FIELDS = ['代號', '名稱', '前資餘額(張)', '資買', '資賣', '現償', '資餘額', '資屬證金', '資使用率(%)', '資限額', '前券餘額(張)', '券賣', '券買', '券償', '券餘額', '券屬證金', '券使用率(%)', '券限額', '資券相抵(張)', '備註'];
const tp = (date = '20261211', rows = [['6488', '環球晶', '8,190', '159', '309', '4', '8,036', '192', '6.08', '132,028', '50', '0', '9', '0', '41', '0', '0.03', '132,028', '0', '']]) => ({
  stat: 'ok', date, tables: [{ fields: TP_FIELDS, data: rows }],
});

test('parseMiMargn：取融資融券彙總表，回傳餘額與單日增減（張），只保留股票與 ETF', () => {
  const m = parseMiMargn(mi(), '20261211');
  assert.deepEqual(m.get('2330'), [27298, -371, 2, -1]);
  assert.equal(m.has('030123'), false);
  assert.equal(parseMiMargn({ stat: '很抱歉，沒有符合條件的資料' }), null);
  assert.throws(() => parseMiMargn({ stat: '查詢過於頻繁' }), /回應異常/);
  assert.throws(() => parseMiMargn(mi('20261210'), '20261211'), /格式不符/);
  // 欄位名稱不對（例如位置改了）
  const moved = mi();
  moved.tables[1].fields = [...MI_FIELDS];
  moved.tables[1].fields[6] = '限額';
  assert.throws(() => parseMiMargn(moved, '20261211'), /欄位不符/);
  // 數字對不起來（餘額＋買進－賣出－償還≠今日餘額）
  const bad = mi('20261211', [['2330', '台積電', '891', '1,249', '13', '27,669', '99,999', '0', '1', '0', '0', '3', '2', '0', '0', '']]);
  assert.throws(() => parseMiMargn(bad, '20261211'), /驗算不符/);
});

test('parseTpexMargin：依欄位名稱確認位置，回傳餘額與單日增減（張）', () => {
  const m = parseTpexMargin(tp(), '20261211');
  assert.deepEqual(m.get('6488'), [8036, -154, 41, -9]);
  assert.equal(parseTpexMargin(tp('20261213', []), '20261213'), null);
  assert.throws(() => parseTpexMargin({ stat: 'error' }), /回應異常/);
  assert.throws(() => parseTpexMargin(tp('20261210'), '20261211'), /格式不符/);
  const moved = tp();
  moved.tables[0].fields = TP_FIELDS.slice(1);
  assert.throws(() => parseTpexMargin(moved, '20261211'), /欄位不符/);
  const bad = tp('20261211', [['6488', '環球晶', '8,190', '159', '309', '4', '1', '192', '6.08', '132,028', '50', '0', '9', '0', '41', '0', '0.03', '132,028', '0', '']]);
  assert.throws(() => parseTpexMargin(bad, '20261211'), /驗算不符/);
});

test('marginSeries：轉成單一股票舊到新清單，格式同舊版', () => {
  const days = [
    { date: '2026-12-11', twse: new Map([['2330', [27298, -371, 2, -1]]]), tpex: new Map() },
    { date: '2026-12-10', twse: new Map([['2330', [27669, 10, 3, 0]]]), tpex: new Map() },
  ];
  assert.deepEqual(marginSeries(days, '2330'), [
    { date: '2026-12-10', margin: 27669, marginChange: 10, short: 3, shortChange: 0 },
    { date: '2026-12-11', margin: 27298, marginChange: -371, short: 2, shortChange: -1 },
  ]);
  assert.deepEqual(marginSeries(days, '9999'), []);
});
