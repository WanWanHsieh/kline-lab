import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMonthly, buildQuarterlyFinmind, parseConferences, buildInstitutional, buildMargin } from '../lib/fundamentals.js';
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
