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

// 證交所 BFI82U 單日回應（2026-12-11 實際格式）
const twseInstSample = (date = '20261211', foreignDealer = '0') => ({
  stat: 'OK', date,
  fields: ['單位名稱', '買進金額', '賣出金額', '買賣差額'],
  data: [
    ['自營商(自行買賣)', '4,003,674,885', '11,581,330,022', '-7,577,655,137'],
    ['自營商(避險)', '1,394,046,688', '4,666,245,617', '-3,272,198,929'],
    ['投信', '15,697,272,568', '25,413,149,634', '-9,715,877,066'],
    ['外資及陸資(不含外資自營商)', '190,653,700,081', '240,841,619,285', '-50,187,919,204'],
    ['外資自營商', '0', '0', foreignDealer],
    ['合計', '211,748,694,222', '282,502,344,558', '-70,753,650,336'],
  ],
});

test('parseTwseInstDay 大盤三大法人（證交所定義，億元）', async () => {
  const { parseTwseInstDay } = await import('../lib/market.js');
  const d = parseTwseInstDay(twseInstSample());
  assert.equal(d.date, '2026-12-11');
  assert.equal(d.foreign.toFixed(1), '-501.9');
  assert.equal(d.trust.toFixed(1), '-97.2');
  assert.equal(d.dealer.toFixed(1), '-108.5'); // 自行買賣 + 避險
  assert.equal(d.total.toFixed(1), '-707.5'); // 用證交所合計列
  // 外資自營商已計入自營商：不加進外資，也不重複計算
  assert.equal(parseTwseInstDay(twseInstSample('20261211', '1,000,000,000')).foreign.toFixed(1), '-501.9');
  // 非交易日（證交所固定訊息）：回 null，可以當假日快取
  assert.equal(parseTwseInstDay({ stat: '很抱歉，沒有符合條件的資料!', date: '', data: [[]] }), null);
  // 其他異常一律丟錯，不可當成假日（否則會被快取 24 小時、表格漏一天）
  assert.throws(() => parseTwseInstDay({ stat: '查詢過於頻繁，請稍後再試' }), /證交所回應異常/);
  assert.throws(() => parseTwseInstDay(null), /證交所回應異常/);
  assert.throws(() => parseTwseInstDay({ stat: 'OK', date: '20261211', data: [] }), /格式不符/);
  // 回應日期跟查詢的日期不同：丟錯，避免日期錯位或重複
  assert.throws(() => parseTwseInstDay(twseInstSample('20261210'), '20261211'), /格式不符/);
  assert.equal(parseTwseInstDay(twseInstSample('20261211'), '20261211').date, '2026-12-11');
});

test('collectInstDays 中途失敗只回傳已連續拿到的天數；第一天就失敗丟出原本的錯誤', async () => {
  const { collectInstDays } = await import('../lib/market.js');
  const day = (n) => ({ date: `2026-12-${String(20 - n).padStart(2, '0')}`, foreign: 0, trust: 0, dealer: 0, total: n });
  const boom = Object.assign(new Error('證交所暫時限制'), { status: 503 });
  // 第 0、1 天有資料、第 2 天是假日、第 3 天失敗 → 只回前兩天，不跳過失敗那天繼續往前
  const asked = [];
  const got = await collectInstDays(async (i) => { asked.push(i); if (i === 2) return null; if (i === 3) throw boom; return day(i); }, 10, 25);
  assert.deepEqual(got.map((d) => d.total), [0, 1]);
  assert.deepEqual(asked, [0, 1, 2, 3]);
  // 第一天就失敗 → 丟出原本的錯誤（保留 503 等狀態碼）
  await assert.rejects(collectInstDays(async () => { throw boom; }), (e) => e === boom);
  // 回看範圍內全是假日 → 丟 502
  await assert.rejects(collectInstDays(async () => null, 10, 5), /暫時抓不到/);
  // 湊滿就停
  const many = [];
  await collectInstDays(async (i) => { many.push(i); return day(i); }, 3, 25);
  assert.equal(many.length, 3);
});

test('fetchInstTotals 從今天往回逐日查證交所，湊滿 10 個交易日、略過假日、依序查詢', async () => {
  const { fetchInstTotals, INST_DAYS } = await import('../lib/market.js');
  const realFetch = globalThis.fetch;
  const asked = [];
  let inFlight = 0, maxInFlight = 0;
  globalThis.fetch = async (url) => {
    const ymd = new URL(url).searchParams.get('dayDate');
    asked.push(ymd);
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 1));
    inFlight--;
    const dow = new Date(`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6)}T00:00:00Z`).getUTCDay();
    const body = dow === 0 || dow === 6 ? { stat: "很抱歉，沒有符合條件的資料!", date: "", data: [[]] } : twseInstSample(ymd);
    return new Response(JSON.stringify(body), { status: 200 });
  };
  try {
    const r = await fetchInstTotals();
    assert.equal(r.days.length, INST_DAYS);
    assert.ok(r.days.every((d, i) => i === 0 || d.date < r.days[i - 1].date), '新的在前');
    assert.ok(r.days.every((d) => { const w = new Date(`${d.date}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6; }), '不含週末');
    assert.ok(asked.every((u) => /^\d{8}$/.test(u)));
    assert.equal(maxInFlight, 1, '依序查，不同時連發');
    assert.ok(asked.length <= 16, `10 個交易日不該查超過兩週多（實際 ${asked.length}）`);
    assert.match(r.source, /證交所/);
  } finally {
    globalThis.fetch = realFetch;
  }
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
