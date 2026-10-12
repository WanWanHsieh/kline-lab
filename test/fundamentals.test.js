import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMonthly, buildQuarterlyFinmind, parseConferences, buildInstitutional, buildMargin, buildDividends, buildCashflow, buildBalance } from '../lib/fundamentals.js';
import { confReaction } from '../public/fundamentals.js';

test('buildMonthly 計算月增、年增與今年累計年增', () => {
  const rows = [];
  for (let m = 1; m <= 12; m++) rows.push({ revenue_year: 2025, revenue_month: m, revenue: 100 });
  rows.push({ revenue_year: 2026, revenue_month: 1, revenue: 120 }, { revenue_year: 2026, revenue_month: 2, revenue: 90 });
  const L = buildMonthly(rows).at(-1);
  assert.equal(L.period, '2026-02');
  assert.equal(L.mom, 90 / 120 - 1);
  assert.ok(Math.abs(L.yoy - -0.1) < 1e-12);
  assert.equal(L.ytd, 210);
  assert.ok(Math.abs(L.ytdYoy - 0.05) < 1e-12);
});

test('buildQuarterlyFinmind 算出毛利率與 EPS 年增', () => {
  const q = (date, rev, gp, eps) => [
    { date, type: 'Revenue', value: rev }, { date, type: 'GrossProfit', value: gp }, { date, type: 'EPS', value: eps },
  ];
  const list = buildQuarterlyFinmind([...q('2025-06-30', 100, 50, 2), ...q('2025-09-30', 110, 60, 2.5), ...q('2026-06-30', 150, 90, 3)]);
  const L = list.at(-1);
  assert.equal(L.label, '2026 Q2');
  assert.equal(L.grossMargin, 0.6);
  assert.equal(L.epsYoy, 0.5);
});

test('parseConferences 解析觀測站表格、民國日期與簡報連結', () => {
  const html = `<table><tr class='even' data-type='body' >
<td>2330</td><td>台積電</td>
<td align='center'>115/03/03 至 115/03/06</td>
<td align='center'>00:30</td>
<td>Palace Hotel, San Francisco</td>
<td>本公司受邀參加摩根士丹利證券所舉辦之論壇 &amp; 會議</td>
<td><a href='#' onclick='document.fm_fileDownload.fileName.value="233020260115M001.pdf";'>x</a></td>
<td>&nbsp;</td>
<td><a href='https://investor.tsmc.com/' target='_blink'>x</a></td>
<td>&nbsp;</td><td>無。</td><td></td></tr>
<tr class='odd' data-type='body' >
<td>6488</td><td>環球晶</td><td>115/08/04</td><td>16:00</td><td>線上</td><td>本公司召開2026Q2英文線上法說會</td><td></td><td></td><td></td><td></td><td></td><td></td></tr></table>`;
  const [a, b] = parseConferences(html);
  assert.equal(a.date, '2026-03-03');
  assert.equal(a.endDate, '2026-03-06');
  assert.equal(a.summary, '本公司受邀參加摩根士丹利證券所舉辦之論壇 & 會議');
  assert.equal(a.slidesZh, 'https://mopsov.twse.com.tw/nas/STR/233020260115M001.pdf');
  assert.equal(a.slidesEn, null);
  assert.equal(a.website, 'https://investor.tsmc.com/');
  assert.equal(a.earnings, false);
  assert.equal(b.earnings, true);
});

test('confReaction 依召開時間決定基準日並計算相對大盤', () => {
  const days = ['2026-07-14', '2026-07-15', '2026-07-16', '2026-07-17', '2026-07-20'];
  const bars = days.map((time, i) => ({ time, close: 100 + i * 10 }));
  const idx = days.map((time, i) => ({ time, close: 1000 + i * 10 }));
  // 盤後 14:00 召開 → 以當天 7/16 收盤 (120) 為基準，隔日 7/17 收 130
  const after = confReaction({ date: '2026-07-16', time: '14:00' }, bars, idx);
  assert.equal(after.base, '2026-07-16');
  assert.equal(after.t1.r, 130 / 120 - 1);
  assert.ok(Math.abs(after.t1.ex - ((130 / 120 - 1) - (1030 / 1020 - 1))) < 1e-12);
  assert.equal(after.t5, null);
  // 盤前 08:00 召開 → 以前一交易日 7/15 為基準
  assert.equal(confReaction({ date: '2026-07-16', time: '08:00' }, bars, idx).base, '2026-07-15');
  // 還沒有會後資料
  assert.equal(confReaction({ date: '2026-07-20', time: '14:00' }, bars, idx), null);
});

test('buildInstitutional 合併外資／自營商子項目並換算成張', () => {
  const rows = [
    { date: '2026-10-08', name: 'Foreign_Investor', buy: 5000000, sell: 17000000 },
    { date: '2026-10-08', name: 'Foreign_Dealer_Self', buy: 0, sell: 300000 },
    { date: '2026-10-08', name: 'Investment_Trust', buy: 900000, sell: 182000 },
    { date: '2026-10-08', name: 'Dealer_self', buy: 400000, sell: 100000 },
    { date: '2026-10-08', name: 'Dealer_Hedging', buy: 300000, sell: 90000 },
    { date: '2026-10-07', name: 'Foreign_Investor', buy: 1000, sell: 0 },
  ];
  const [a, b] = buildInstitutional(rows);
  assert.equal(a.date, '2026-10-07');
  assert.deepEqual(b, { date: '2026-10-08', foreign: -12300, trust: 718, dealer: 510, total: -11072 });
});

test('buildMargin 計算單日增減', () => {
  const [m] = buildMargin([{ date: '2026-10-07', MarginPurchaseTodayBalance: 30278, MarginPurchaseYesterdayBalance: 30500, ShortSaleTodayBalance: 50, ShortSaleYesterdayBalance: 49 }]);
  assert.equal(m.marginChange, -222);
  assert.equal(m.shortChange, 1);
});

test('buildDividends 對應股利政策、計算殖利率與填息天數，排除無股利紀錄', () => {
  const bars = ['2026-07-01', '2026-07-02', '2026-07-03', '2026-07-06', '2026-07-07'].map((time, i) => ({ time, close: [100, 97, 98, 101, 99][i] }));
  const events = [
    { date: '2026-07-02', before_price: 100, reference_price: 97, stock_and_cache_dividend: 3, stock_or_cache_dividend: '息' },
    { date: '2026-07-06', before_price: 105, reference_price: 104, stock_and_cache_dividend: 1, stock_or_cache_dividend: '息' },
    { date: '2026-07-03', before_price: 98, reference_price: 98, stock_and_cache_dividend: 0.7, stock_or_cache_dividend: '權' },
  ];
  const policies = [{ year: '114年', CashEarningsDistribution: 3, CashStatutorySurplus: 0, StockEarningsDistribution: 0, StockStatutorySurplus: 0, CashExDividendTradingDate: '2026-07-02', StockExDividendTradingDate: '' }];
  const [late, early] = buildDividends(events, policies, bars);
  assert.equal(early.exDate, '2026-07-02');
  assert.equal(early.period, '114年');
  assert.equal(early.yield, 0.03);
  assert.equal(early.fillDays, 3); // 07-02 起第 3 根（07-06 收 101）回到 100
  assert.equal(late.fillDays, null); // 一直沒回到 105
  assert.equal(late.daysSince, 2);
  assert.equal(late.cash, 1); // 沒有對應政策時用除權息結果的金額
});

test('buildCashflow 把年初累計數換算成單季', () => {
  const rows = [
    ['2026-03-31', 100, -40], ['2026-06-30', 250, -100], ['2025-12-31', 400, -150], ['2025-09-30', 280, -110],
  ].flatMap(([date, ocf, capex]) => [
    { date, type: 'CashFlowsFromOperatingActivities', value: ocf },
    { date, type: 'PropertyAndPlantAndEquipment', value: capex },
  ]);
  const list = buildCashflow(rows, [{ endDate: '2026-06-30', netIncome: 120 }]);
  // 2025 Q3 缺 Q2 的累計數，無法換算而排除；2025 Q4 有 Q3 可減，照常計算
  assert.deepEqual(list.map((c) => c.label), ['2025 Q4', '2026 Q1', '2026 Q2']);
  const q2 = list.at(-1);
  assert.equal(q2.ocf, 150);
  assert.equal(q2.capex, -60);
  assert.equal(q2.fcf, 90);
  assert.equal(q2.ocfToNi, 1.25);
  assert.equal(list[0].ocf, 120); // 400 - 280
});

test('buildBalance 計算負債比、流動比率與近四季 ROE', () => {
  const dates = ['2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31'];
  const rows = dates.flatMap((date, i) => [
    { date, type: 'TotalAssets', value: 1000 }, { date, type: 'Liabilities', value: 400 },
    { date, type: 'CurrentAssets', value: 300 }, { date, type: 'CurrentLiabilities', value: 150 },
    { date, type: 'EquityAttributableToOwnersOfParent', value: 500 + i * 25 },
  ]);
  const q = dates.map((endDate) => ({ endDate, netIncome: 30 }));
  const list = buildBalance(rows, q);
  assert.equal(list[0].roe, null); // 不滿四季
  const L = list.at(-1);
  assert.equal(L.debtRatio, 0.4);
  assert.equal(L.currentRatio, 2);
  assert.equal(L.roe, 120 / ((600 + 500) / 2));
});

test('FinMind 回 402 後暫停呼叫，並沿用上次成功的資料', async () => {
  const { loadTwInstitutional } = await import('../lib/fundamentals.js');
  const realFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; return new Response('{"msg":"limit"}', { status: 402 }); };
    const a = await loadTwInstitutional('9999');
    assert.match(a.error, /額度已用完/);
    const b = await loadTwInstitutional('9998');
    assert.match(b.error, /額度已用完/);
    assert.equal(calls, 1); // 第二次沒有再打 FinMind
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('buildHolding / buildSbl 依日期排序，借券餘額換算成張', async () => {
  const { buildHolding, buildSbl } = await import('../lib/fundamentals.js');
  assert.deepEqual(buildHolding([{ date: '2026-10-08', ForeignInvestmentSharesRatio: 69.14 }, { date: '2026-10-07', ForeignInvestmentSharesRatio: 69.19 }, { date: '2026-10-06' }]),
    [{ date: '2026-10-07', ratio: 69.19 }, { date: '2026-10-08', ratio: 69.14 }]);
  assert.deepEqual(buildSbl([{ date: '2026-10-08', SBLShortSalesCurrentDayBalance: 11985514, SBLShortSalesPreviousDayBalance: 12232514 }]),
    [{ date: '2026-10-08', balance: 11985.514, change: -247 }]);
});
