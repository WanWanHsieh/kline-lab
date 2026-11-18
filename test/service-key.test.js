import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { markSeen } from '../lib/revrank.js';
import { createDedupe, isUuid } from '../lib/visit.js';
import { startServer } from '../testutil/server.js';

const SERVICE = 'test-service-key-SECRET-123';
const ANON = 'test-anon-key-456';
const UUID = '123e4567-e89b-42d3-a456-426614174000';

// ---------- markSeen ----------
test('markSeen：用 SUPABASE_SERVICE_KEY（不是 anon key）呼叫 rpc', async () => {
  const saved = { fetch: globalThis.fetch, ...Object.fromEntries(['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY'].map((k) => [k, process.env[k]])) };
  Object.assign(process.env, { SUPABASE_URL: 'http://fake.invalid', SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_KEY: SERVICE });
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify([{ code: '2330', first_seen: '2026-11-01' }]), { status: 200 }); };
  try {
    const m = await markSeen('2026-11', ['2330']);
    assert.equal(seen.url, 'http://fake.invalid/rest/v1/rpc/mark_revenue_seen');
    assert.equal(seen.init.headers.apikey, SERVICE);
    assert.equal(seen.init.headers.Authorization, `Bearer ${SERVICE}`);
    assert.ok(!JSON.stringify(seen.init.headers).includes(ANON));
    assert.equal(m.get('2330'), '2026-11-01');

    // 沒設 service key（只有 anon key）：不呼叫、回 null
    delete process.env.SUPABASE_SERVICE_KEY;
    seen = null;
    assert.equal(await markSeen('2026-11', ['2330']), null);
    assert.equal(seen, null);
  } finally {
    globalThis.fetch = saved.fetch;
    for (const k of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

// ---------- 去重工具 ----------
test('isUuid 與 createDedupe：格式、60 秒去重、過期、上限', () => {
  assert.ok(isUuid(UUID));
  for (const bad of [null, '', 'abc', UUID + 'x', ' ' + UUID, '123e4567e89b42d3a456426614174000']) assert.ok(!isUuid(bad), String(bad));
  let t = 0;
  const first = createDedupe({ ttlMs: 60000, maxKeys: 3, now: () => t });
  assert.ok(first('a')); assert.ok(!first('a'));
  t = 59999; assert.ok(!first('a'));
  t = 60001; assert.ok(first('a'));
  first('b'); first('c'); first('d'); // 超過上限 3，淘汰最舊的
  assert.ok(first('a'), 'a 已被淘汰所以又算第一次');
});

// ---------- /api/visit（假 Supabase）----------
let fake, fakeUrl, received = [], fakeStatus = 200, srv;
before(async () => {
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { received.push({ url: req.url, headers: req.headers, body }); res.writeHead(fakeStatus).end(); });
  });
  await new Promise((ok) => fake.listen(0, '127.0.0.1', ok));
  fakeUrl = `http://127.0.0.1:${fake.address().port}`;
  srv = await startServer({ SUPABASE_URL: fakeUrl, SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_KEY: SERVICE });
});
after(async () => { await srv?.stop(); await new Promise((ok) => fake.close(ok)); });

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function waitFor(cond, ms = 3000) { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error('waitFor 逾時'); await sleep(20); } }
const uuid = (n) => `123e4567-e89b-42d3-a456-${String(n).padStart(12, '0')}`;
const visit = (s, v, ip) => s.get(`/api/visit?v=${v}`, ip ? { headers: { 'CF-Connecting-IP': ip } } : {});

test('/api/visit：合法 uuid 轉送 rpc/record_visit，帶 service key，no-store', async () => {
  received = [];
  const r = await visit(srv, uuid(1));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  await waitFor(() => received.length >= 1);
  assert.equal(received.length, 1);
  assert.equal(received[0].url, '/rest/v1/rpc/record_visit');
  assert.equal(received[0].headers.apikey, SERVICE);
  assert.equal(received[0].headers.authorization, `Bearer ${SERVICE}`);
  assert.deepEqual(JSON.parse(received[0].body), { p_visitor: uuid(1) });
});

test('/api/visit：不合法或缺少 v 回 400', async () => {
  received = [];
  for (const v of ['', 'abc', 'not-a-uuid', UUID + '0', '%3Cscript%3E']) {
    const r = await visit(srv, v);
    assert.equal(r.status, 400, v);
    assert.equal(typeof (await r.json()).error, 'string');
  }
  assert.equal((await srv.get('/api/visit')).status, 400);
  await sleep(150);
  assert.equal(received.length, 0);
});

test('/api/visit：同 IP 同 v 60 秒內只轉送一次；不同 IP 或不同 v 各自轉送', async () => {
  received = [];
  const ip = '203.0.113.9';
  for (let i = 0; i < 3; i++) assert.deepEqual(await (await visit(srv, uuid(2), ip)).json(), { ok: true });
  await waitFor(() => received.length >= 1);
  await sleep(150);
  assert.equal(received.length, 1);
  await visit(srv, uuid(3), ip);
  await visit(srv, uuid(2), '203.0.113.10');
  await waitFor(() => received.length >= 3);
  await sleep(150);
  assert.equal(received.length, 3);
});

test('/api/visit：假 Supabase 回 500 時仍回 ok，並記錄錯誤', async () => {
  received = []; fakeStatus = 500;
  try {
    const r = await visit(srv, uuid(4));
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true });
    await waitFor(() => /record_visit 失敗/.test(srv.stderr()));
    assert.equal(received.length, 1);
  } finally { fakeStatus = 200; }
});

test('/api/config 與所有回應標頭都不含 service key', async () => {
  const cfg = await srv.get('/api/config');
  const text = await cfg.text();
  assert.ok(!text.includes(SERVICE));
  assert.equal(JSON.parse(text).supabaseAnonKey, ANON);
  for (const p of ['/api/config', `/api/visit?v=${uuid(5)}`, '/api/visit?v=bad', '/healthz', '/', '/api/nope']) {
    const r = await srv.get(p);
    const body = await r.text();
    assert.ok(!JSON.stringify([...r.headers]).includes(SERVICE), `${p} 標頭`);
    assert.ok(!body.includes(SERVICE), `${p} 內容`);
  }
  assert.ok(!srv.stderr().includes(SERVICE), 'stderr 不含 key');
});

test('/api/visit：沒設 service key 回 ok 且不轉送，並只警告一次', async () => {
  received = [];
  const s = await startServer({ SUPABASE_URL: fakeUrl, SUPABASE_ANON_KEY: ANON });
  try {
    for (const n of [6, 7]) {
      const r = await visit(s, uuid(n));
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true });
    }
    await sleep(150);
    assert.equal(received.length, 0);
    assert.equal((s.stderr().match(/SUPABASE_SERVICE_KEY 未設定/g) || []).length, 1);
    assert.equal((await visit(s, 'bad')).status, 400);
  } finally { await s.stop(); }
});

test('serviceCreds：key 與 URL 會 trim，trim 後為空視同未設', async () => {
  const { serviceCreds } = await import('../lib/supakey.js');
  const saved = { u: process.env.SUPABASE_URL, k: process.env.SUPABASE_SERVICE_KEY };
  try {
    process.env.SUPABASE_URL = ' http://x.invalid\n'; process.env.SUPABASE_SERVICE_KEY = '  abc\r\n';
    assert.deepEqual(serviceCreds(), { url: 'http://x.invalid', key: 'abc' });
    process.env.SUPABASE_SERVICE_KEY = ' \n ';
    assert.equal(serviceCreds(), null);
  } finally {
    for (const [k, v] of [['SUPABASE_URL', saved.u], ['SUPABASE_SERVICE_KEY', saved.k]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('markSeen 失敗（HTTP 非 2xx、例外）會記 log，且不含 key 與網址', async () => {
  const saved = { fetch: globalThis.fetch, error: console.error, u: process.env.SUPABASE_URL, k: process.env.SUPABASE_SERVICE_KEY };
  Object.assign(process.env, { SUPABASE_URL: 'http://secret-host.invalid', SUPABASE_SERVICE_KEY: SERVICE });
  const logs = [];
  console.error = (...a) => logs.push(a.join(' '));
  try {
    globalThis.fetch = async () => new Response('x', { status: 503 });
    assert.equal(await markSeen('2026-11', ['2330']), null);
    globalThis.fetch = async () => { const e = new Error(`boom ${SERVICE} http://secret-host.invalid`); e.name = 'TimeoutError'; throw e; };
    assert.equal(await markSeen('2026-11', ['2330']), null);
  } finally {
    globalThis.fetch = saved.fetch; console.error = saved.error;
    for (const [k, v] of [['SUPABASE_URL', saved.u], ['SUPABASE_SERVICE_KEY', saved.k]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.equal(logs.length, 2);
  assert.match(logs[0], /HTTP 503/);
  assert.match(logs[1], /TimeoutError/);
  const all = logs.join('\n');
  assert.ok(!all.includes(SERVICE) && !all.includes('secret-host'));
});

// ---------- supabaseAuthHeaders：新版 sb_ key 與舊版 JWT key ----------
const SB_SECRET = 'sb_secret_TEST-key-789';
const JWT_KEY = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.test-signature';

test('supabaseAuthHeaders：sb_ 開頭（新版 secret／publishable）只回 apikey，沒有 Authorization', async () => {
  const { supabaseAuthHeaders } = await import('../lib/supakey.js');
  assert.deepEqual(supabaseAuthHeaders(SB_SECRET), { apikey: SB_SECRET });
  assert.deepEqual(supabaseAuthHeaders('sb_publishable_TEST-abc'), { apikey: 'sb_publishable_TEST-abc' });
  assert.ok(!('Authorization' in supabaseAuthHeaders(SB_SECRET)));
});

test('supabaseAuthHeaders：JWT 形式（舊版 legacy key）同時回 apikey 與 Bearer', async () => {
  const { supabaseAuthHeaders } = await import('../lib/supakey.js');
  assert.deepEqual(supabaseAuthHeaders(JWT_KEY), { apikey: JWT_KEY, Authorization: `Bearer ${JWT_KEY}` });
});

// ---------- 轉送標頭：依 key 形式決定是否帶 Authorization ----------
test('markSeen：sb_ 形式的 key 只送 apikey，不送 Authorization', async () => {
  const saved = { fetch: globalThis.fetch, u: process.env.SUPABASE_URL, k: process.env.SUPABASE_SERVICE_KEY };
  Object.assign(process.env, { SUPABASE_URL: 'http://fake.invalid', SUPABASE_SERVICE_KEY: SB_SECRET });
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, init }; return new Response('[]', { status: 200 }); };
  try {
    await markSeen('2026-11', ['2330']);
    assert.equal(seen.init.headers.apikey, SB_SECRET);
    assert.ok(!('Authorization' in seen.init.headers), '不應有 Authorization');
    assert.equal(seen.init.headers['Content-Type'], 'application/json');
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [k, v] of [['SUPABASE_URL', saved.u], ['SUPABASE_SERVICE_KEY', saved.k]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

// 假 Supabase 收集請求，給 /api/visit 測試用
async function withFakeSupabase(key, fn) {
  const got = [];
  const fk = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { got.push({ url: req.url, headers: req.headers, body }); res.writeHead(200).end(); });
  });
  await new Promise((ok) => fk.listen(0, '127.0.0.1', ok));
  try {
    const s = await startServer({ SUPABASE_URL: `http://127.0.0.1:${fk.address().port}`, SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_KEY: key });
    try { await fn(s, got); } finally { await s.stop(); }
  } finally { await new Promise((ok) => fk.close(ok)); }
}

test('/api/visit：sb_ 形式的 key 轉送時只有 apikey，沒有 Authorization', async () => {
  await withFakeSupabase(SB_SECRET, async (s, got) => {
    assert.equal((await visit(s, uuid(8))).status, 200);
    await waitFor(() => got.length >= 1);
    assert.equal(got[0].url, '/rest/v1/rpc/record_visit');
    assert.equal(got[0].headers.apikey, SB_SECRET);
    assert.equal(got[0].headers.authorization, undefined);
    assert.ok(!s.stderr().includes(SB_SECRET));
  });
});

test('/api/visit：JWT 形式的 key 轉送時 apikey 與 Authorization 都有', async () => {
  await withFakeSupabase(JWT_KEY, async (s, got) => {
    assert.equal((await visit(s, uuid(9))).status, 200);
    await waitFor(() => got.length >= 1);
    assert.equal(got[0].headers.apikey, JWT_KEY);
    assert.equal(got[0].headers.authorization, `Bearer ${JWT_KEY}`);
  });
});
