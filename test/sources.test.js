import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMis, normalizeSymbol, parseDaily, twMarketState } from '../lib/sources.js';

// 2026-10-08 (四) 台北時間
const at = (hhmm) => new Date(`2026-10-08T${hhmm}:00+08:00`);

test('normalizeMis 解析成交價、五檔與漲跌', () => {
  const q = normalizeMis({
    c: '2330', n: '台積電', ex: 'tse', z: '2550.0000', y: '2585.0000', o: '2550.0000', h: '2575.0000', l: '2550.0000',
    v: '20154', u: '2840.0000', w: '2330.0000', d: '20261008', t: '13:30:00',
    a: '2555.0000_2560.0000_', f: '140_235_', b: '2550.0000_2545.0000_', g: '69_1314_',
  }, at('10:00'));
  assert.equal(q.price, 2550);
  assert.equal(q.change, -35);
  assert.equal(q.date, '2026-10-08');
  assert.equal(q.yahooSymbol, '2330.TW');
  assert.deepEqual(q.bids[1], { price: 2545, volume: 1314 });
  assert.equal(q.asks.length, 2);
  assert.equal(q.marketState, 'open');
});

test('normalizeMis 在該快照沒有成交時退回其他價格欄位', () => {
  const q = normalizeMis({ c: '6488', ex: 'otc', z: '-', pz: '1130.0000', y: '1215.0000', d: '20261008' });
  assert.equal(q.price, 1130);
  assert.equal(q.exchange, '上櫃');
  assert.equal(q.yahooSymbol, '6488.TWO');
});

test('normalizeSymbol', () => {
  assert.equal(normalizeSymbol(' 2330 '), '2330');
  assert.equal(normalizeSymbol('6488.two'), '6488');
  assert.equal(normalizeSymbol('00878'), '00878');
  assert.equal(normalizeSymbol('aapl'), 'AAPL');
  assert.equal(normalizeSymbol('台積電'), null);
});

test('twMarketState 依台北時間與資料日期判斷', () => {
  assert.equal(twMarketState('2026-10-08', at('08:45')), 'pre');
  assert.equal(twMarketState('2026-10-08', at('09:00')), 'open');
  assert.equal(twMarketState('2026-10-08', at('13:30')), 'closed');
  assert.equal(twMarketState('2026-10-07', at('10:00')), 'closed'); // 資料不是今天：休市
  assert.equal(twMarketState('2026-10-10', new Date('2026-10-10T10:00:00+08:00')), 'closed'); // 週六
});

test('parseDaily 以交易所時區換算日期、略過缺值、成交量換算成張', () => {
  const ts = Date.UTC(2026, 9, 7, 1, 0) / 1000; // 台北 09:00
  const bars = parseDaily({
    meta: { gmtoffset: 28800 },
    timestamp: [ts, ts + 86400, ts + 86400 * 2],
    indicators: { quote: [{ open: [10, null, 12], high: [11, 1, 13], low: [9, 1, 11], close: [10.5, 1, 12.5], volume: [5000, 1, 7000] }] },
  }, { lotSize: 1000 });
  assert.equal(bars.length, 2);
  assert.equal(bars[0].time, '2026-10-07');
  assert.equal(bars[1].time, '2026-10-09');
  assert.equal(bars[1].volume, 7);
});

test('fetchIndices 第一次失敗時重試，仍失敗則回傳上次成功的資料', async () => {
  const { fetchIndices } = await import('../lib/sources.js');
  const realFetch = globalThis.fetch;
  const ok = JSON.stringify({ msgArray: [{ c: 't00', it: 't', ex: 'tse', z: '100', y: '99', d: '20261008' }] });
  let calls = 0;
  try {
    // 第一次逾時、第二次成功
    // 期交所（台指期）一律失敗，確認不會影響指數
    globalThis.fetch = async (url) => { if (String(url).includes('taifex')) throw new Error('down'); calls++; if (calls === 1) throw new Error('timeout'); return new Response(ok); };
    const a = await fetchIndices();
    assert.equal(calls, 2);
    assert.equal(a[0].price, 100);
    assert.equal(a[0].stale, undefined);
    // 等快取過期後兩次都失敗 → 回傳上次的資料並標記 stale
    await new Promise((r) => setTimeout(r, 4100));
    globalThis.fetch = async () => { throw new Error('timeout'); };
    const b = await fetchIndices();
    assert.equal(b[0].price, 100);
    assert.equal(b[0].stale, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('searchTwList 依代號、名稱排序，一般股票排在 ETF 前', async () => {
  const { searchTwList } = await import('../lib/sources.js');
  const list = [
    { symbol: '2301', name: '光寶科', exchange: '上市', isEtf: false },
    { symbol: '2449', name: '京元電子', exchange: '上市', isEtf: false },
    { symbol: '1459', name: '聯發', exchange: '上市', isEtf: false },
    { symbol: '2454', name: '聯發科', exchange: '上市', isEtf: false },
    { symbol: '2756', name: '聯發國際', exchange: '上櫃', isEtf: false },
    { symbol: '00878', name: '國泰永續高股息', exchange: '上市', isEtf: true },
    { symbol: '0050', name: '元大台灣50', exchange: '上市', isEtf: true },
    { symbol: '2330', name: '台積電', exchange: '上市', isEtf: false },
  ];
  assert.deepEqual(searchTwList(list, '光寶').map((x) => x.symbol), ['2301']);
  assert.deepEqual(searchTwList(list, '聯發').map((x) => x.symbol), ['1459', '2454', '2756']); // 名稱完全相同的排第一
  assert.deepEqual(searchTwList(list, '00').map((x) => x.symbol), ['0050', '00878']);
  assert.equal(searchTwList(list, '0050')[0].exchange, '上市・ETF');
  assert.deepEqual(searchTwList(list, '233').map((x) => x.symbol), ['2330']);
  assert.deepEqual(searchTwList(list, '2').map((x) => x.symbol).slice(0, 3), ['2301', '2330', '2449']); // 代號查詢照代號順序
  assert.deepEqual(searchTwList(list, 'ㄊㄞˊ'), []);
});

test('parseTaifex 取台指期近月，夜盤未開時回傳 null', async () => {
  const { parseTaifex } = await import('../lib/sources.js');
  const list = [
    { SymbolID: 'TXF-S', CLastPrice: '49301.96', CRefPrice: '49313.44' },
    { SymbolID: 'TXFJ6-F', DispCName: '臺指期106', CLastPrice: '49309.00', CRefPrice: '49357.00', CDate: '20261012', CTime: '134459' },
    { SymbolID: 'TXFK6-F', CLastPrice: '49400.00', CRefPrice: '49450.00' },
  ];
  const q = parseTaifex(list, false);
  assert.equal(q.name, '台指期');
  assert.equal(q.price, 49309);
  assert.equal(q.change, -48);
  assert.equal(q.time, '13:44:59');
  assert.equal(parseTaifex([{ SymbolID: 'TXFJ6-M', CLastPrice: '', CRefPrice: '49345.00' }], true), null);
  assert.equal(parseTaifex([{ SymbolID: 'TXFJ6-M', CLastPrice: '49400', CRefPrice: '49345' }], true).name, '台指期夜盤');
});

test('parseMisOhlc / parseTaifexTicks 轉成時:分，夜盤跨午夜加一天', async () => {
  const { parseMisOhlc, parseTaifexTicks } = await import('../lib/sources.js');
  const idx = parseMisOhlc({ staticObj: { key: 'tse_20261012' }, ohlcArray: [{ c: '48814.52', s: '51611', ts: '090100' }, { c: 'x', ts: '090200' }] });
  assert.deepEqual(idx, [{ time: Date.UTC(2026, 9, 12, 9, 1) / 1000, price: 48814.52, vol: 516.11 }]); // 成交金額 百萬元 → 億元
  const night = parseTaifexTicks({ Quote: { CDate: '20261012' }, Field: ['T', 'O', 'H', 'L', 'C', 'V'], Ticks: [['235900', '1', '1', '1', '100', '1'], ['000000', '1', '1', '1', '101', '1']] });
  assert.equal(night[1].time - night[0].time, 60);
  assert.equal(night[1].price, 101);
  assert.equal(night[1].vol, 1);
  assert.deepEqual(parseTaifexTicks({}), []);
});

test('parseDaily 最新一天缺收盤時，用同一天 meta 的最後成交補上', () => {
  const day = (d) => Date.parse(`${d}T01:00:00Z`) / 1000;
  const r = {
    meta: { gmtoffset: 28800, regularMarketPrice: 2540, regularMarketTime: day('2026-10-12') + 16200 },
    timestamp: [day('2026-10-08'), day('2026-10-12')],
    indicators: { quote: [{ open: [2550, 2510], high: [2575, 2550], low: [2550, 2510], close: [2550, null], volume: [20325120, 22485758] }] },
  };
  const bars = parseDaily(r, { lotSize: 1000 });
  assert.equal(bars.length, 2);
  assert.deepEqual(bars[1], { time: '2026-10-12', open: 2510, high: 2550, low: 2510, close: 2540, volume: 22486 });
  // meta 是別天的就不補
  r.meta.regularMarketTime = day('2026-10-08');
  assert.equal(parseDaily(r, { lotSize: 1000 }).length, 1);
});

test('mergeLastPeriod 把同一週／同一個月的最後一列併回去', async () => {
  const { mergeLastPeriod } = await import('../lib/sources.js');
  const mo = [
    { time: '2026-09-01', open: 1, high: 2, low: 1, close: 2, volume: 10 },
    { time: '2026-10-01', open: 2490, high: 2590, low: 2485, close: 2550, volume: 109886 },
    { time: '2026-10-12', open: 2510, high: 2550, low: 2510, close: 2540, volume: 22486 },
  ];
  assert.deepEqual(mergeLastPeriod(mo, '1mo').at(-1), { time: '2026-10-01', open: 2490, high: 2590, low: 2485, close: 2540, volume: 132372 });
  // 10/12 是週一，自己就是新的一週，不合併
  const wk = [{ time: '2026-10-05', open: 1, high: 1, low: 1, close: 1, volume: 1 }, { time: '2026-10-12', open: 2, high: 2, low: 2, close: 2, volume: 2 }];
  assert.equal(mergeLastPeriod(wk, '1wk').length, 2);
  wk[1].time = '2026-10-08';
  assert.equal(mergeLastPeriod(wk, '1wk').length, 1);
});

test('parseTwMinutes 時間改成分鐘開始、略過空值；aggregateMinutes 依開盤起算分組', async () => {
  const { parseTwMinutes, aggregateMinutes } = await import('../lib/sources.js');
  const open = Date.UTC(2026, 9, 13, 1, 0) / 1000; // 台北 09:00
  const r = parseTwMinutes({
    meta: { gmtoffset: 28800, chartPreviousClose: 2540, currentTradingPeriod: { regular: { start: open, end: open + 16200 } } },
    timestamp: [open, open + 60, open + 120, open + 360],
    indicators: { quote: [{ open: [null, 2500, 2505, 2510], high: [null, 2510, 2510, 2515], low: [null, 2500, 2505, 2505], close: [null, 2510, 2505, 2515], volume: [null, 3774, 146, 10] }] },
  });
  assert.equal(r.prevClose, 2540);
  assert.equal(r.minutes.length, 3);
  assert.equal(r.minutes[0].time, open + 28800); // 09:01 那筆是 09:00 開始的一分鐘
  assert.equal(r.minutes[0].day, '2026-10-13');
  const k5 = aggregateMinutes(r.minutes, 5, r.session.start);
  assert.equal(k5.length, 2);
  assert.deepEqual(k5[0], { time: open + 28800, day: '2026-10-13', open: 2500, high: 2510, low: 2500, close: 2505, volume: 3920 });
  assert.equal(k5[1].time, open + 28800 + 300);
});

test('parseDaily 用 fill 補收盤是空值的日子', () => {
  const day = (d) => Date.parse(`${d}T01:00:00Z`) / 1000;
  const r = {
    meta: { gmtoffset: 28800 },
    timestamp: [day('2026-10-08'), day('2026-10-12'), day('2026-10-13')],
    indicators: { quote: [{ open: [2550, 2510, 2500], high: [2575, 2550, 2510], low: [2550, 2510, 2495], close: [2550, null, null], volume: [1, 2, 3] }] },
  };
  const bars = parseDaily(r, { fill: new Map([['2026-10-12', 2540]]) });
  assert.deepEqual(bars.map((b) => `${b.time} ${b.close}`), ['2026-10-08 2550', '2026-10-12 2540']);
});

test('parseDaily 整列空值時用 fill 的整根 K 棒補上', () => {
  const day = (d) => Date.parse(`${d}T01:00:00Z`) / 1000;
  const r = {
    meta: { gmtoffset: 28800 },
    timestamp: [day('2026-10-08'), day('2026-10-12')],
    indicators: { quote: [{ open: [2550, null], high: [2575, null], low: [2550, null], close: [2550, null], volume: [1000, null] }] },
  };
  const bars = parseDaily(r, { lotSize: 1000, fill: new Map([['2026-10-12', { open: 2510, high: 2550, low: 2510, close: 2540, volume: 23556 }]]) });
  assert.deepEqual(bars.at(-1), { time: '2026-10-12', open: 2510, high: 2550, low: 2510, close: 2540, volume: 23556 });
});

test('quoteFromMinutes 用當天 1 分 K 組出備援報價', async () => {
  const { quoteFromMinutes } = await import('../lib/sources.js');
  const t0 = Date.UTC(2026, 9, 14, 9, 0) / 1000; // 已加時區位移的 09:00
  const live = { prevClose: 100, minutes: [
    { time: t0, day: '2026-10-14', open: 101, high: 103, low: 100, close: 102, volume: 500 },
    { time: t0 + 60, day: '2026-10-14', open: 102, high: 104, low: 101, close: 103, volume: 200 },
  ] };
  const q = quoteFromMinutes('2330', live, { name: '台積電', exchange: '上市' }, new Date(Date.UTC(2026, 9, 14, 2, 0)));
  assert.equal(q.name, '台積電');
  assert.deepEqual([q.price, q.open, q.high, q.low, q.volume, q.change], [103, 101, 104, 100, 700, 3]);
  assert.equal(q.time, '09:02:00');
  assert.equal(q.source, 'Yahoo台股');
  assert.equal(quoteFromMinutes('2330', { minutes: [] }), null);
});

test('dedupePoints 同一時間只留最後一筆並排序；parseTwDaily 取日期與收盤', async () => {
  const { dedupePoints, parseTwDaily } = await import('../lib/sources.js');
  assert.deepEqual(dedupePoints([{ time: 3, price: 1 }, { time: 1, price: 2 }, { time: 3, price: 5 }]), [{ time: 1, price: 2 }, { time: 3, price: 5 }]);
  const day = (d) => Date.parse(`${d}T00:00:00Z`) / 1000 - 28800;
  const chart = { meta: { gmtoffset: 28800 }, timestamp: [day('2026-10-14'), day('2026-10-15'), day('2026-10-16')], indicators: { quote: [{ close: [100, null, 102], high: [101, 1, 103], low: [99, 1, 100] }] } };
  assert.deepEqual(parseTwDaily(chart, 5).map((p) => `${p.time} ${p.price}`), ['2026-10-14 100', '2026-10-16 102']);
});

test('parseYahooFut 那斯達克期貨', async () => {
  const { parseYahooFut } = await import('../lib/sources.js');
  const q = parseYahooFut({ symbol: 'NQ=F', shortName: 'Nasdaq 100 Dec 26', regularMarketPrice: 29657.5, chartPreviousClose: 30007, regularMarketTime: 1792639882 }, '小那斯達克期');
  assert.equal(q.name, '小那斯達克期');
  assert.equal(q.change, -349.5);
  assert.equal(q.changePct.toFixed(4), '-0.0116');
  assert.equal(q.date, '2026-10-22');
  assert.equal(q.time, '11:31:22');
  assert.equal(parseYahooFut({ regularMarketPrice: null }, 'x'), null);
});

test('parseYahooMinutes 那斯達克期當日走勢（台北時間當 UTC 的秒數）', async () => {
  const { parseYahooMinutes } = await import('../lib/sources.js');
  const pts = parseYahooMinutes({ timestamp: [1792639800, 1792640100], indicators: { quote: [{ close: [29650.25, null], volume: [268, 0] }] } });
  assert.deepEqual(pts, [{ time: 1792639800 + 28800, price: 29650.25, vol: 268 }]);
  assert.equal(new Date(pts[0].time * 1000).toISOString().slice(11, 16), '11:30');
});

test('currentSession 只留結算休市（台北 06:00～07:59 重新開盤）之後的點', async () => {
  const { currentSession } = await import('../lib/sources.js');
  const at = (d, h, m) => Date.UTC(2026, 10, d, h, m) / 1000; // 台北時間當 UTC
  const pts = [at(9, 23, 0), at(10, 5, 55), at(10, 7, 0), at(10, 8, 35), at(10, 13, 5), at(10, 13, 10)].map((time, i) => ({ time, price: i }));
  // 08:35→13:05 的缺資料不是休市，要保留；06:00 前→07:00 的空檔才是新的交易時段
  assert.deepEqual(currentSession(pts).map((p) => p.price), [2, 3, 4, 5]);
  assert.equal(currentSession(pts.slice(3)).length, 3); // 找不到休市空檔就全部保留
});

test('lastNightSession：從台指期近一分 K 取出最後一場夜盤（15:00～05:00）', async () => {
  const { lastNightSession } = await import('../lib/sources.js');
  const at = (d, h, m) => Date.UTC(2026, 10, d, h, m) / 1000 - 60; // minutes 的 time 是每分鐘開始
  const mins = [
    [11, 4, 59], [12, 13, 44], // 前一場夜盤的尾巴、前一天日盤
    [12, 15, 1], [12, 23, 59], [13, 0, 0], [13, 5, 0], // 上一場夜盤（每分鐘結束的時間）
    [13, 8, 45], [13, 13, 44], // 今天日盤
  ].map(([d, h, m], i) => ({ time: at(d, h, m), close: 100 + i, volume: 1 }));
  const n = lastNightSession(mins);
  assert.deepEqual(n.map((p) => p.price), [102, 103, 104, 105]);
  assert.equal(new Date(n.at(-1).time * 1000).toISOString().slice(11, 16), '05:00');
});

test('parseTaifexBars：期交所 1 分線轉成每分鐘開始的 K 棒', async () => {
  const { parseTaifexBars } = await import('../lib/sources.js');
  const b = parseTaifexBars({ Quote: { CDate: '20261112' }, Field: ['T', 'O', 'H', 'L', 'C', 'V'], Ticks: [['150100', '10', '12', '9', '11', '5'], ['000100', '11', '11', '10', '10', '2']] });
  assert.equal(new Date(b[0].time * 1000).toISOString().slice(11, 16), '15:00');
  assert.deepEqual([b[0].open, b[0].high, b[0].low, b[0].close, b[0].volume], [10, 12, 9, 11, 5]);
  assert.equal(new Date(b[1].time * 1000).toISOString().slice(0, 16), '2026-11-13T00:00'); // 跨午夜加一天
});

test('parseIntraday30：只留最後 N 個交易日，前面多留一點當起點；台股量換成億元', async () => {
  const { parseIntraday30 } = await import('../lib/sources.js');
  const ts = (d, h) => Date.UTC(2026, 10, d, h) / 1000 - 28800;
  const r = { meta: { gmtoffset: 28800 }, timestamp: [ts(9, 13), ts(10, 9), ts(10, 13), ts(11, 9)], indicators: { quote: [{ close: [1, 2, 3, 4], open: [1, 2, 3, 4], high: [1, 2, 3, 4], low: [1, 2, 3, 4], volume: [100, 200, 300, 400] }] } };
  const p = parseIntraday30(r, 2, 100);
  assert.deepEqual(p.map((x) => x.price), [1, 2, 3, 4].slice(0)); // 11/9 最後一點當起點，再加 11/10、11/11
  assert.equal(p[1].vol, 2);
  assert.deepEqual(parseIntraday30(r, 1, 100).map((x) => x.price), [3, 4]);
});

test('parseOfficialList 用證交所／櫃買公開資料組出上市櫃清單', async () => {
  const { parseOfficialList, searchTwList } = await import('../lib/sources.js');
  const list = parseOfficialList({
    twseCo: [{ 公司代號: '2330', 公司簡稱: '台積電 ', 產業別: '24' }, { 公司代號: '9999', 公司簡稱: '怪產業', 產業別: '99' }],
    tpexCo: [{ SecuritiesCompanyCode: '6488', CompanyAbbreviation: '環球晶', SecuritiesIndustryCode: '24' }],
    twseDay: [{ Code: '2330', Name: 'TSMC 重複' }, { Code: '0050', Name: '元大台灣50' }, { Code: '030001', Name: '權證' }],
    tpexDay: [{ SecuritiesCompanyCode: '00679B', CompanyName: '元大美債20年' }, { SecuritiesCompanyCode: '6488', CompanyName: '重複' }],
  });
  const by = Object.fromEntries(list.map((x) => [x.symbol, x]));
  assert.deepEqual(Object.keys(by).sort(), ['0050', '00679B', '2330', '6488', '9999']); // 權證排除
  assert.deepEqual(by['2330'], { symbol: '2330', name: '台積電', exchange: '上市', isEtf: false, industries: ['半導體業'] });
  assert.equal(by['6488'].exchange, '上櫃');
  assert.equal(by['6488'].name, '環球晶'); // 公司基本資料優先
  assert.deepEqual(by['9999'].industries, []); // 不認得的產業代碼不亂填
  assert.equal(by['0050'].isEtf, true);
  assert.equal(by['00679B'].exchange, '上櫃');
  assert.equal(searchTwList(list, '台積')[0].symbol, '2330');
  assert.deepEqual(parseOfficialList({ twseCo: null, tpexCo: { error: 1 } }), []); // 來源失敗時不丟錯
});

test('stockListTtl：不完整的股票清單只短暫快取', async () => {
  const { stockListTtl } = await import('../lib/sources.js');
  assert.equal(stockListTtl(Object.assign([], { partial: true })), 10 * 60 * 1000);
  assert.equal(stockListTtl(Object.assign([], { partial: false })), 24 * 3600 * 1000);
  assert.equal(stockListTtl([]), 24 * 3600 * 1000); // FinMind 備援的清單沒有標記，視為完整
});
