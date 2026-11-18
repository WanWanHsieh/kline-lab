import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTaifexRows, parseFuturesOI } from '../lib/market.js';

test('parseTaifexRows CSV 引號欄位含千分位逗號不錯位', () => {
  const csv = '日期,商品名稱,身份別,多空交易口數淨額,多空未平倉口數淨額\n20260101,臺股期貨,外資及陸資,"-2,500","-1,234"\n';
  const rows = parseTaifexRows(csv);
  assert.equal(rows[0]['OpenInterest(Net)'], '-1,234');
  assert.equal(parseFuturesOI(rows).foreign.oiNet, -1234);
  assert.equal(parseFuturesOI(rows).foreign.tradeNet, -2500);
});

test('parseTaifexRows CSV 支援 "" 跳脫引號', () => {
  const rows = parseTaifexRows('a,b\n"x ""y"", z",2\n');
  assert.equal(rows[0].a, 'x "y", z');
  assert.equal(rows[0].b, '2');
});

test('parseFuturesOI 多日資料只彙整最新日期', () => {
  const r = (Date, Item, oi) => ({ Date, ContractCode: '臺股期貨', Item, 'OpenInterest(Net)': oi, 'TradingVolume(Net)': '1' });
  const out = parseFuturesOI([
    r('20260102', '外資及陸資', '100'), r('20260101', '外資及陸資', '999'),
    r('20260101', '投信', '50'), r('20260102', '自營商', '7'),
  ]);
  assert.equal(out.date, '2026-01-02');
  assert.equal(out.foreign.oiNet, 100);
  assert.equal(out.dealer.oiNet, 7);
  assert.equal(out.trust, undefined);
});
