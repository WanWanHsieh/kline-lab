import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rocDate, matchMinutes, buildEvents } from '../lib/events.js';

test('rocDate / matchMinutes 解析民國日期與撮合頻率', () => {
  assert.equal(rocDate('1151007'), '2026-10-07');
  assert.equal(rocDate('115/10/08'), '2026-10-08');
  assert.equal(matchMinutes('約每二分鐘撮合一次'), 2);
  assert.equal(matchMinutes('(約每2分鐘撮合一次)'), 2);
  assert.equal(matchMinutes('約每二十分鐘撮合一次'), 20);
  assert.equal(matchMinutes('約每十分鐘撮合一次'), 10);
  assert.equal(matchMinutes('人工管制'), null);
});

test('buildEvents 只留進行中或之後的事件，注意股只看近幾天', () => {
  const src = {
    twsePunish: [
      { Code: '1709', DispositionPeriod: '115/10/08～115/10/15', DispositionMeasures: '第一次處置', ReasonsOfDisposition: '連續三次', Detail: '約每五分鐘撮合一次' },
      { Code: '1709', DispositionPeriod: '115/09/01～115/09/05', DispositionMeasures: '第一次處置', Detail: '' },
    ],
    twseNotice: [{ Code: '1709', Date: '1150901', TradingInfoForAttention: '舊的' }],
    tpexWarning: [{ SecuritiesCompanyCode: '1709', Date: '1151008', TradingInformation: '漲幅過大' }],
    twseExdiv: [{ Code: '1709', Date: '1151020', Exdividend: '息', CashDividend: '1.500000', StockDividendRatio: '' }],
    twseSuspend: [{ Code: '1709', StartDate: '1151001', EndDate: '1151005', Reason: '股東會' }],
  };
  const ev = buildEvents('1709', src, '2026-10-12');
  assert.deepEqual(ev.map((e) => e.kind), ['disposal', 'notice', 'exdiv']);
  assert.match(ev[0].text, /約每 5 分鐘撮合一次/);
  assert.match(ev[2].text, /現金股利 1\.5 元/);
  assert.deepEqual(buildEvents('2330', src, '2026-10-12'), []);
});

test('同一檔多次被列注意股時合併成一筆', () => {
  const src = { tpexWarning: [
    { SecuritiesCompanyCode: '3624', Date: '1151012', TradingInformation: '當沖比率過高' },
    { SecuritiesCompanyCode: '3624', Date: '1151013', TradingInformation: '週轉率過高' },
  ] };
  const ev = buildEvents('3624', src, '2026-10-14');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].count, 2);
  assert.equal(ev[0].date, '2026-10-13');
  assert.equal(ev[0].title, '注意股（近 5 天 2 次）');
  assert.match(ev[0].text, /10\/13.*週轉率過高；10\/12.*當沖比率過高/);
});
