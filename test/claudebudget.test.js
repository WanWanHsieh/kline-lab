import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBudget, taipeiDay } from '../lib/claudebudget.js';
import { assessNews, BUDGET_NOTE, DISABLED_NOTE, FAIL_NOTE, newsTtl } from '../lib/news.js';
import { cached } from '../lib/sources.js';

const HOUR = 3600 * 1000;
const clock = (t0 = Date.parse('2026-11-18T02:00:00Z')) => { const c = { t: t0, now: () => c.t }; return c; };
const items = [{ title: 'A 接單增溫', source: 's', date: '2026-11-17T00:00:00.000Z' }];
const input = { symbol: '1234', name: 'A', items };

// mock Claude：記錄呼叫次數，不會真的打 API
const mockClient = (fail = false) => {
  const c = { calls: 0 };
  c.beta = { messages: { parse: async () => {
    c.calls++;
    if (fail) throw new Error('boom');
    return { stop_reason: 'end_turn', model: 'm', parsed_output: { items: [{ id: 0, sentiment: 'bearish', reason: 'r' }], summary: 's' } };
  } } };
  return c;
};
const run = (budget, client) => assessNews(input, { budget, client, apiKey: 'test-key' });

test('未達上限會呼叫 Claude', async () => {
  const c = clock(), client = mockClient();
  const { result, note } = await run(createBudget({ perHour: 2, perDay: 10, now: c.now }), client);
  assert.equal(client.calls, 1);
  assert.equal(result.method, 'claude');
  assert.equal(result.items[0].sentiment, 'bearish');
  assert.equal(note, null);
});

test('超過每小時上限改用關鍵字並帶 note，不呼叫 Claude', async () => {
  const c = clock(), client = mockClient(), b = createBudget({ perHour: 2, perDay: 10, now: c.now });
  await run(b, client); await run(b, client);
  const { result, note } = await run(b, client);
  assert.equal(client.calls, 2);
  assert.equal(result.method, 'keywords');
  assert.equal(result.items[0].sentiment, 'bullish'); // 關鍵字規則的結果
  assert.equal(note, BUDGET_NOTE);
  assert.equal(note, '已達 AI 判讀用量上限，暫用關鍵字判斷');
});

test('滾動視窗過後恢復', async () => {
  const c = clock(), client = mockClient(), b = createBudget({ perHour: 1, perDay: 10, now: c.now });
  await run(b, client);
  c.t += 30 * 60 * 1000;
  assert.equal((await run(b, client)).result.method, 'keywords');
  c.t += 30 * 60 * 1000 + 1; // 第一次呼叫已滿 1 小時
  assert.equal((await run(b, client)).result.method, 'claude');
  assert.equal(client.calls, 2);
});

test('每日上限（台北時間換日重置）', async () => {
  // 台北 2026-11-18 23:00 = UTC 15:00
  const c = clock(Date.parse('2026-11-18T15:00:00Z')), client = mockClient();
  const b = createBudget({ perHour: 100, perDay: 2, now: c.now });
  await run(b, client);
  c.t += 2 * HOUR; // 台北 11-19 01:00 → 新的一天
  await run(b, client); await run(b, client);
  assert.equal((await run(b, client)).note, BUDGET_NOTE); // 11-19 已用 2 次
  assert.equal(client.calls, 3);
  c.t += HOUR; // 仍是同一天（台北 02:00），每小時視窗也沒空出來前仍被擋
  assert.equal((await run(b, client)).result.method, 'keywords');
  c.t += 22 * HOUR + 1; // 台北 11-20 00:00 之後
  assert.equal((await run(b, client)).result.method, 'claude');
  assert.equal(taipeiDay(Date.parse('2026-11-18T16:00:00Z')), '2026-11-19');
});

test('呼叫失敗也算一次，且 note 為失敗訊息', async () => {
  const c = clock(), client = mockClient(true), b = createBudget({ perHour: 1, perDay: 10, now: c.now });
  const r1 = await run(b, client);
  assert.equal(r1.result.method, 'keywords');
  assert.match(r1.note, /暫時失敗/);
  assert.equal((await run(b, client)).note, BUDGET_NOTE);
  assert.equal(client.calls, 1);
});

test('沒有 API key 不計數', async () => {
  const c = clock(), b = createBudget({ perHour: 1, perDay: 1, now: c.now });
  await assessNews(input, { budget: b, apiKey: '' });
  assert.deepEqual(b.usage(), { lastHour: 0, today: 0 });
});

test('同代號同時多個請求由 cached() 合併，只計一次', async () => {
  const c = clock(), client = mockClient(), b = createBudget({ perHour: 10, perDay: 10, now: c.now });
  const key = `news:budget-test-${Math.random()}`;
  await Promise.all([1, 2, 3, 4, 5].map(() => cached(key, 60000, () => run(b, client))));
  assert.equal(client.calls, 1);
  assert.equal(b.usage().lastHour, 1);
});

test('環境變數覆寫預設上限', () => {
  const old = process.env.CLAUDE_MAX_PER_HOUR;
  process.env.CLAUDE_MAX_PER_HOUR = '1';
  try {
    const b = createBudget({ now: clock().now });
    assert.equal(b.tryConsume(), true);
    assert.equal(b.tryConsume(), false);
  } finally {
    if (old === undefined) delete process.env.CLAUDE_MAX_PER_HOUR; else process.env.CLAUDE_MAX_PER_HOUR = old;
  }
});

test('上限為 0 代表關閉，note 不同；負數與非數字視為沒設用預設值', () => {
  const b0 = createBudget({ perHour: 0, perDay: 10, now: clock().now });
  assert.equal(b0.tryConsume(), false);
  assert.equal(b0.isDisabled(), true);
  const save = process.env.CLAUDE_MAX_PER_HOUR;
  try {
    for (const v of ['-5', 'abc', '']) {
      process.env.CLAUDE_MAX_PER_HOUR = v;
      const b = createBudget({ now: clock().now });
      assert.equal(b.isDisabled(), false, v);
      for (let i = 0; i < 60; i++) assert.equal(b.tryConsume(), true);
      assert.equal(b.tryConsume(), false); // 預設 60
    }
    process.env.CLAUDE_MAX_PER_HOUR = '0';
    assert.equal(createBudget({ now: clock().now }).isDisabled(), true);
  } finally {
    if (save === undefined) delete process.env.CLAUDE_MAX_PER_HOUR; else process.env.CLAUDE_MAX_PER_HOUR = save;
  }
});

test('上限為 0 時 note 為「已關閉」而非「已達上限」', async () => {
  const client = mockClient();
  const { result, note } = await run(createBudget({ perHour: 0, now: clock().now }), client);
  assert.equal(note, DISABLED_NOTE);
  assert.equal(result.method, 'keywords');
  assert.equal(client.calls, 0);
});

test('輸出被截斷（max_tokens）退回關鍵字，錯誤 log 帶 stop_reason', async (t) => {
  const logs = [];
  t.mock.method(console, 'error', (...a) => logs.push(a.join(' ')));
  const client = { beta: { messages: { parse: async () => ({ stop_reason: 'max_tokens', parsed_output: null }) } } };
  const { result, note } = await run(createBudget({ perHour: 5, perDay: 5, now: clock().now }), client);
  assert.equal(result.method, 'keywords');
  assert.equal(note, FAIL_NOTE);
  assert.match(logs[0], /stop_reason=max_tokens/);
});

test('newsTtl：降級與失敗 5 分鐘，正常與沒設 key 30 分鐘', () => {
  for (const n of [BUDGET_NOTE, DISABLED_NOTE, FAIL_NOTE]) assert.equal(newsTtl(n), 5 * 60 * 1000, n);
  assert.equal(newsTtl(null), 30 * 60 * 1000);
  assert.equal(newsTtl('未設定 ANTHROPIC_API_KEY，改用關鍵字判斷'), 30 * 60 * 1000);
});

test('cached ttlOf：降級結果短 TTL 後重判，正常結果仍 30 分鐘；不傳 ttlOf 行為不變', async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const MIN = 60 * 1000;
  let n = 0;
  const load = (note) => () => Promise.resolve({ note, n: ++n });
  const opt = { ttlOf: (v) => newsTtl(v.note) };
  const k = `ttl-${Math.random()}`;
  const a = await cached(k + 'd', 30 * MIN, load(BUDGET_NOTE), opt);
  const b = await cached(k + 'o', 30 * MIN, load(null), opt);
  const c = await cached(k + 'p', 30 * MIN, load(BUDGET_NOTE)); // 無 ttlOf：照舊 30 分鐘
  now += 4 * MIN;
  assert.equal((await cached(k + 'd', 30 * MIN, load(null), opt)).n, a.n); // 5 分鐘內仍用快取
  now += 2 * MIN; // 共 6 分鐘
  assert.notEqual((await cached(k + 'd', 30 * MIN, load(null), opt)).n, a.n); // 降級已過期，重判
  assert.equal((await cached(k + 'o', 30 * MIN, load(null), opt)).n, b.n);
  assert.equal((await cached(k + 'p', 30 * MIN, load(null))).n, c.n);
  now += 25 * MIN; // 共 31 分鐘
  assert.notEqual((await cached(k + 'o', 30 * MIN, load(null), opt)).n, b.n);
});
