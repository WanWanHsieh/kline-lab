import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRss, classifyByKeywords, classifyWithClaude } from '../lib/news.js';

const item = (title, source, date) => `<item><title>${title} - ${source}</title><link>https://news.example/${encodeURIComponent(title)}</link><pubDate>${date}</pubDate><source url="https://x">${source}</source></item>`;

test('parseRss 去掉來源後綴、過濾雜訊與重複、依時間排序', () => {
  const xml = `<rss><channel>${[
    item('盟立在手訂單衝破150億元', '鉅亨網', 'Fri, 02 Oct 2026 02:00:45 GMT'),
    item('盟立在手訂單衝破150億元', 'Yahoo股市', 'Fri, 02 Oct 2026 03:00:00 GMT'),
    item('2464 盟立 - 主力外資大戶全烙跑中 - 股市爆料同學會', 'CMoney', 'Mon, 05 Oct 2026 23:40:55 GMT'),
    item('陳贊仁出任盟立技術長', '經濟日報', 'Tue, 06 Oct 2026 01:00:00 GMT'),
    item('陳贊仁出任盟立技術長- 新聞', 'MoneyDJ理財網', 'Tue, 06 Oct 2026 00:30:00 GMT'),
    item('討論牆 | 陳贊仁出任盟立技術長', 'LINE TODAY', 'Tue, 06 Oct 2026 00:20:00 GMT'),
    item('台股收盤下跌', 'UDN', 'Tue, 06 Oct 2026 02:00:00 GMT'),
    item('27,284 Shares of Apple Inc. Acquired by Rose', 'MarketBeat', 'Tue, 06 Oct 2026 02:00:00 GMT'),
    item('Apple Inc. $AAPL Shares Newly Purchased by MW Advisory LLC', 'MarketBeat', 'Tue, 06 Oct 2026 02:00:00 GMT'),
  ].join('')}</channel></rss>`;
  const out = parseRss(xml, { mustMatch: ['盟立', '2464'] });
  assert.deepEqual(out.map((n) => n.title), ['陳贊仁出任盟立技術長', '盟立在手訂單衝破150億元']);
  assert.equal(out[0].source, '經濟日報');
  assert.equal(out[0].date, '2026-10-06T01:00:00.000Z');
});

test('classifyByKeywords', () => {
  assert.equal(classifyByKeywords('盟立諧波減速器接單增溫').sentiment, 'bullish');
  assert.equal(classifyByKeywords('某公司9月營收年減3成 轉虧').sentiment, 'bearish');
  assert.equal(classifyByKeywords('陳贊仁出任盟立技術長').sentiment, 'neutral');
  assert.equal(classifyByKeywords('Apple beats estimates').sentiment, 'bullish');
  assert.equal(classifyByKeywords('Applebeats').sentiment, 'neutral'); // 英文要整字比對
});

test('classifyWithClaude 送出 fallbacks 與結構化輸出，並依編號對回結果', async () => {
  let sent;
  const fake = {
    beta: {
      messages: {
        parse: async (params) => {
          sent = params;
          return {
            stop_reason: 'end_turn',
            model: 'claude-sonnet-5-5',
            parsed_output: { items: [{ id: 1, sentiment: 'bearish', reason: '營收衰退' }], summary: '摘要' },
          };
        },
      },
    },
  };
  const items = [
    { title: 'A 接單增溫', source: 's', date: '2026-10-07T00:00:00.000Z' },
    { title: 'A 營收衰退', source: 's', date: '2026-10-06T00:00:00.000Z' },
  ];
  const r = await classifyWithClaude('A（1234）', items, fake);
  assert.equal(sent.model, 'claude-sonnet-5-5');
  assert.equal(sent.fallbacks, 'default');
  assert.deepEqual(sent.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(sent.output_config.format.type, 'json_schema');
  assert.match(sent.messages[0].content, /1\. \[2026-10-06｜s\] A 營收衰退/);
  assert.equal(r.items[1].sentiment, 'bearish');
  // Claude 漏掉的編號退回關鍵字判斷
  assert.equal(r.items[0].sentiment, 'bullish');
  assert.equal(r.summary, '摘要');
});

test('classifyWithClaude 遇到拒答時丟出錯誤，讓呼叫端改用關鍵字', async () => {
  const fake = { beta: { messages: { parse: async () => ({ stop_reason: 'refusal', parsed_output: null }) } } };
  await assert.rejects(classifyWithClaude('A', [{ title: 'x', source: 's', date: '2026-10-07T00:00:00.000Z' }], fake));
});

test('extractPublished 從原文頁面找出發布時間', async () => {
  const { extractPublished } = await import('../lib/news.js');
  assert.equal(extractPublished('<meta property="article:published_time" content="2026-08-17T03:00:00+08:00">'), '2026-08-16T19:00:00.000Z');
  assert.equal(extractPublished('<script>{"datePublished":"2026-10-08T10:20:00Z"}</script>'), '2026-10-08T10:20:00.000Z');
  assert.equal(extractPublished('<span>2026/08/17 03:00</span>'), '2026-08-16T19:00:00.000Z'); // 沒有時區視為台灣時間
  assert.equal(extractPublished('<p>沒有日期</p>'), null);
});

test('parseCnyes 只留 14 天內、標題提到公司的新聞；mergeNews 以鉅亨網為準去重', async () => {
  const { parseCnyes, mergeNews } = await import('../lib/news.js');
  const now = Date.UTC(2026, 9, 14) / 1000;
  const j = { items: { data: [
    { newsId: 1, title: '合晶9月營收10.11億元年增13.52%', publishAt: now - 86400 },
    { newsId: 2, title: '盤中速報 - 櫃買市場加權指數下跌', publishAt: now - 3600 },
    { newsId: 3, title: '合晶舊聞', publishAt: now - 30 * 86400 },
  ] } };
  const c = parseCnyes(j, { mustMatch: ['合晶', '6182'], since: (now - 14 * 86400) * 1000 });
  assert.deepEqual(c.map((x) => x.link), ['https://news.cnyes.com/news/id/1']);
  assert.equal(c[0].dated, 'published');
  const g = [
    { title: '合晶9月營收10.11億元年增13.52%', source: 'Yahoo', date: '2026-10-13T00:00:00.000Z', dated: 'indexed' },
    { title: '合晶砸178億 中科擴廠', source: 'UDN', date: '2026-10-08T10:20:00.000Z', dated: 'published' },
    { title: '別家轉載', source: '鉅亨網', date: '2026-10-12T00:00:00.000Z', dated: 'indexed' },
  ];
  const m = mergeNews(c, g);
  assert.deepEqual(m.map((x) => x.source), ['鉅亨網', 'UDN']);
});

test('parseYahooRss 讀出 Yahoo 個股新聞並過濾 14 天前的', async () => {
  const { parseYahooRss } = await import('../lib/news.js');
  const xml = '<rss><channel><item><title><![CDATA[合晶擴大投資台灣178.8億]]></title><link>https://tw.stock.yahoo.com/news/a.html</link><pubDate>Thu, 08 Oct 2026 11:24:06 GMT</pubDate></item>'
    + '<item><title><![CDATA[舊聞]]></title><link>https://tw.stock.yahoo.com/news/b.html</link><pubDate>Mon, 17 Aug 2026 03:00:00 GMT</pubDate></item></channel></rss>';
  const r = parseYahooRss(xml, { since: Date.UTC(2026, 8, 30) });
  assert.equal(r.length, 1);
  assert.deepEqual([r[0].source, r[0].dated, r[0].date], ['Yahoo股市', 'published', '2026-10-08T11:24:06.000Z']);
});

test('newsReaction：盤中新聞算當天、收盤後與休市日算下一個交易日', async () => {
  const { newsReaction, reactionStats } = await import('../public/news.js');
  const bars = [
    { time: '2026-11-05', close: 100 }, { time: '2026-11-06', close: 102 },
    { time: '2026-11-09', close: 99.96 }, { time: '2026-11-10', close: 101.96 },
  ];
  // 11/06 10:00 台北（盤中）→ 11/06：+2%，隔天 −2%
  const a = newsReaction('2026-11-06T02:00:00Z', bars, true);
  assert.equal(a.day, '2026-11-06');
  assert.ok(Math.abs(a.d0 - 2) < 1e-9 && Math.abs(a.d1 + 2) < 1e-9);
  // 11/06 14:00 台北（收盤後）、11/07 週六 → 都算 11/09
  assert.equal(newsReaction('2026-11-06T06:00:00Z', bars, true).day, '2026-11-09');
  assert.equal(newsReaction('2026-11-07T03:00:00Z', bars, true).day, '2026-11-09');
  // 最後一天：沒有隔天
  assert.equal(newsReaction('2026-11-10T01:00:00Z', bars, true).d1, null);
  // 還沒有交易日
  assert.equal(newsReaction('2026-11-10T07:00:00Z', bars, true).day, null);
  // 美股：紐約 11/05 17:00 收盤後 → 11/06
  assert.equal(newsReaction('2026-11-05T22:00:00Z', bars, false).day, '2026-11-06');
  const s = reactionStats([{ sentiment: 'bullish' }, { sentiment: 'bearish' }, { sentiment: 'neutral' }], [a, { d0: -1 }, { d0: 3 }]);
  assert.deepEqual(s, { bullish: { up: 1, n: 1 }, bearish: { up: 0, n: 1 } });
});

test('newsPayload 回應不含內部偵錯欄位 verifyErrors，且統計正確', async () => {
  const { newsPayload } = await import('../lib/news.js');
  const result = { items: [{ sentiment: 'bullish' }, { sentiment: 'bearish' }, { sentiment: 'bullish' }], summary: '摘要', method: 'keywords' };
  const r = newsPayload({ symbol: '2330', name: '台積電', result, note: '', now: 1 });
  assert.equal(Object.hasOwn(r, 'verifyErrors'), false);
  assert.deepEqual(r.counts, { bullish: 2, bearish: 1, neutral: 0 });
  assert.deepEqual([r.symbol, r.name, r.fetchedAt, r.summary], ['2330', '台積電', 1, '摘要']);
});
