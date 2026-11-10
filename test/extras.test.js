import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEtfNav, parseHoldings } from '../lib/etf.js';
import { parseFuturesOI } from '../lib/market.js';
import { buildDayTrade } from '../lib/fundamentals.js';
import { buildEvents } from '../lib/events.js';
import { barHighlights } from '../lib/overview.js';

test('parseEtfNav 取折溢價與單位數，單位數異常時當作沒有', () => {
  const j = { a1: [{ msgArray: [{ a: '0050', c: 22307000000, d: 56000000, e: 114.8, f: 114.47, g: 0.29, h: 114.67, i: '20261012', j: '13:31:00' }, { a: '006208', c: 1, d: 0, e: 263.15, f: 262.25, g: 0.34, i: '20261012' }] }] };
  const r = parseEtfNav(j, '0050');
  assert.equal(r.nav, 114.47);
  assert.ok(Math.abs(r.premium - 0.0029) < 1e-12);
  assert.equal(r.date, '2026-10-12');
  assert.equal(parseEtfNav(j, '006208').units, null);
  assert.equal(parseEtfNav(j, '9999'), null);
});

test('parseHoldings 代號換成中文名稱', () => {
  const j = { quoteSummary: { result: [{ topHoldings: { stockPosition: { raw: 0.99 }, holdings: [{ symbol: '2330.TW', holdingName: 'TSMC', holdingPercent: { raw: 0.57 } }, { symbol: 'AAPL', holdingName: 'Apple', holdingPercent: { raw: 0.01 } }] } }] } };
  const r = parseHoldings(j, new Map([['2330', '台積電']]));
  assert.deepEqual(r.holdings.map((h) => h.name), ['台積電', 'Apple']);
  assert.equal(parseHoldings({}, new Map()), null);
});

test('parseFuturesOI 只取臺股期貨的三大法人未平倉', () => {
  const rows = [
    { Date: '20261008', ContractCode: '臺股期貨', Item: '外資及陸資', 'OpenInterest(Net)': '-83194', 'TradingVolume(Net)': '-4048' },
    { Date: '20261008', ContractCode: '臺股期貨', Item: '投信', 'OpenInterest(Net)': '76339', 'TradingVolume(Net)': '71' },
    { Date: '20261008', ContractCode: '電子期貨', Item: '外資及陸資', 'OpenInterest(Net)': '5', 'TradingVolume(Net)': '1' },
  ];
  const r = parseFuturesOI(rows);
  assert.equal(r.date, '2026-10-08');
  assert.equal(r.foreign.oiNet, -83194);
  assert.equal(r.trust.oiNet, 76339);
  assert.equal(parseFuturesOI([]), null);
});

test('buildDayTrade 換算成張並去掉尚未公布的 0', () => {
  assert.deepEqual(buildDayTrade([{ date: '2026-10-12', Volume: 0 }, { date: '2026-10-08', Volume: 2670000 }]), [{ date: '2026-10-08', volume: 2670 }]);
});

test('buildEvents 列出 60 天內的股東會', () => {
  const row = (d) => ({ 公司代號: '1101', '股東常(臨時)會日期-日期': d, '股東常(臨時)會日期-常或臨時': '臨時', '停止過戶起訖日期-起': '1150914', '停止過戶起訖日期-訖': '1151013' });
  const ev = buildEvents('1101', { twseAgm: [row('1151013'), row('1160301'), row('1150101')] }, '2026-10-12');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].title, '股東臨時會');
  assert.match(ev[0].text, /09\/14～10\/13 停止過戶/);
});

test('barHighlights 找出當天的均線交叉、爆量與 60 日新高', () => {
  const bars = [];
  for (let i = 0; i < 80; i++) bars.push({ close: 100 - i * 0.1, volume: 1000 });
  bars.push({ close: 120, volume: 5000 }); // 最後一天大漲爆量
  const t = barHighlights(bars).map((h) => h.text);
  assert.ok(t.includes('5 日線向上穿過 20 日線'));
  assert.ok(t.some((x) => x.startsWith('成交量是 20 日均量的 5.0 倍')));
  assert.ok(t.includes('收盤創 60 日新高'));
});

test('parseTaifexRows 也能讀期交所的 CSV 格式', async () => {
  const { parseTaifexRows } = await import('../lib/market.js');
  const csv = '\uFEFF日期,商品名稱,身份別,多空交易口數淨額,多方未平倉口數,多空未平倉口數淨額\n20261012,臺股期貨,外資及陸資,-1200,5000,-80000\n20261012,臺股期貨,投信,509,79560,76848\n';
  const r = parseFuturesOI(parseTaifexRows(csv));
  assert.equal(r.date, '2026-10-12');
  assert.equal(r.foreign.oiNet, -80000);
  assert.equal(r.foreign.tradeNet, -1200);
  assert.equal(r.trust.oiNet, 76848);
  assert.equal(parseTaifexRows('[{"a":1}]')[0].a, 1);
});

test('parseInstTotals 大盤三大法人買賣超（億元，新的在前）', async () => {
  const { parseInstTotals } = await import('../lib/market.js');
  const rows = [
    { date: '2026-10-20', name: 'Foreign_Investor', buy: 248675549542, sell: 328215241938 },
    { date: '2026-10-20', name: 'Foreign_Dealer_Self', buy: 0, sell: 0 },
    { date: '2026-10-20', name: 'Investment_Trust', buy: 34044387977, sell: 15285879547 },
    { date: '2026-10-20', name: 'Dealer_self', buy: 6542914327, sell: 13397949503 },
    { date: '2026-10-20', name: 'Dealer_Hedging', buy: 27529320011, sell: 56253589067 },
    { date: '2026-10-20', name: 'total', buy: 316792171857, sell: 413152660055 },
    { date: '2026-10-21', name: 'total', buy: 405547246210, sell: 404978896273 },
  ];
  const d = parseInstTotals(rows);
  assert.equal(d.length, 2);
  assert.equal(d[0].date, '2026-10-21');
  assert.equal(d[1].foreign.toFixed(1), '-795.4');
  assert.equal(d[1].trust.toFixed(1), '187.6');
  assert.equal(d[1].dealer.toFixed(1), '-355.8');
  assert.equal(d[1].total.toFixed(1), '-963.6');
});

test('parseTurnover／parseLiveTurnover 大盤成交金額（億元，新的在前）', async () => {
  const { parseTurnover, parseLiveTurnover } = await import('../lib/market.js');
  const d = parseTurnover(
    [{ Date: '1151106', TradeValue: '1321071858650', TAIEX: '39701.64', Change: '-1873.08' }, { Date: '1151109', TradeValue: '877025617232', TAIEX: '41661.70', Change: '1960.06' }],
    { data: [['115/10/30', '13,112,939,113', '939,605,267,660', '6,365,634', '45,211.83', '-1,156.50']] },
  );
  assert.deepEqual(d.map((x) => x.date), ['2026-11-09', '2026-11-06', '2026-10-30']);
  assert.equal(d[1].value.toFixed(0), '13211');
  assert.equal(d[2].change, -1156.5);
  const live = parseLiveTurnover({ d: '20261110', v: '1003339', z: '42711.92', y: '41661.70', t: '13:33:00' });
  assert.equal(live.date, '2026-11-10');
  assert.equal(live.value.toFixed(2), '10033.39');
  assert.equal(live.change.toFixed(2), '1050.22');
});

test('parseOrderStats 取收盤時的累計委買／委賣', async () => {
  const { parseOrderStats } = await import('../lib/market.js');
  const r = parseOrderStats({ data: [['09:00:00', '489,617', '7,383,201', '374,565', '1,572,063', '0', '0', '0'], ['13:30:00', '32,378,416', '28,211,914', '31,969,638', '16,084,101', '3,037,259', '12,712,266', '1,003,339']] }, '2026-11-10');
  assert.equal(r.time, '13:30:00');
  assert.equal(r.bidVol, 28211914);
  assert.equal(r.askVol, 16084101);
  assert.equal(r.ratio.toFixed(2), '1.75');
  assert.equal(parseOrderStats({ data: [] }, 'x'), null);
});
