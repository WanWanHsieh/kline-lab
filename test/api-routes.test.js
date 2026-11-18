import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../testutil/server.js';

// 本檔所有請求都不會打外部網路：只送會在驗證階段就被擋下（400/404）或本來就不需上游的請求。
let srv;
before(async () => { srv = await startServer(); });
after(async () => { await srv?.stop(); });

const assertJsonHeaders = (r) => {
  assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.ok(r.headers.get('content-security-policy'));
  assert.equal(r.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
  assert.equal(r.headers.get('vary'), 'Accept-Encoding');
};

const SYMBOL_ROUTES = ['history', 'intraday', 'fundamentals', 'chips', 'news', 'longterm', 'profile', 'sector', 'events', 'etf', 'k5', 'bars'];
const BAD_SYMBOLS = ['', '%20', 'bad%20symbol', '%3Cscript%3E', 'A'.repeat(16), '%00', '12%2C34', '%E5%8F%B0%E7%A9%8D%E9%9B%BB'];
const SYMBOL_MSG = '請提供有效的股票代號，例如 2330 或 AAPL';

test('需要 symbol 的路由：缺少或格式不合法一律 400 + JSON 錯誤格式', async () => {
  for (const name of SYMBOL_ROUTES) {
    const missing = await srv.get(`/api/${name}`);
    assert.equal(missing.status, 400, `/api/${name} 缺 symbol`);
    assertJsonHeaders(missing);
    assert.deepEqual(await missing.json(), { error: SYMBOL_MSG });
    for (const bad of BAD_SYMBOLS) {
      const r = await srv.get(`/api/${name}?symbol=${bad}`);
      assert.equal(r.status, 400, `/api/${name}?symbol=${bad}`);
      assert.deepEqual(await r.json(), { error: SYMBOL_MSG });
    }
  }
});

test('/api/quote 與 /api/overview：symbols 缺少、空白、全部不合法時回 400', async () => {
  const cases = [
    ['/api/quote', '請提供 symbols 參數，例如 ?symbols=2330,AAPL'],
    ['/api/overview', '請提供 symbols 參數'],
  ];
  for (const [p, msg] of cases) {
    for (const q of ['', '?symbols=', '?symbols=,,,', '?symbols=%20,%20', '?symbols=!!,<x>,AAAAAAAAAAAAAAAA', '?symbol=2330']) {
      const r = await srv.get(p + q);
      assert.equal(r.status, 400, p + q);
      assertJsonHeaders(r);
      assert.deepEqual(await r.json(), { error: msg });
    }
  }
});

test('/api/bars：symbol 合法但 interval 缺少或不在白名單時回 400（不打上游）', async () => {
  for (const q of ['', '&interval=', '&interval=5m', '&interval=1d', '&interval=%27%3B--']) {
    const r = await srv.get(`/api/bars?symbol=2330${q}`);
    assert.equal(r.status, 400, q);
    assert.deepEqual(await r.json(), { error: '不支援的 K 線週期' });
  }
});

test('/api/index-candles 與 /api/index-charts：key／range 不在白名單時回 400', async () => {
  for (const q of ['', '?key=', '?key=x', '?key=T00', '?key=t00%20']) {
    const r = await srv.get(`/api/index-candles${q}`);
    assert.equal(r.status, 400, q);
    assert.deepEqual(await r.json(), { error: '不支援的指數' });
  }
  for (const q of ['zz', '10y', '5D', '%20']) {
    const r = await srv.get(`/api/index-charts?range=${q}`);
    assert.equal(r.status, 400, q);
    assert.deepEqual(await r.json(), { error: '不支援的期間' });
  }
});

test('/api/search：空查詢直接回空陣列（不打上游）', async () => {
  for (const q of ['', '?q=', '?q=%20%20']) {
    const r = await srv.get(`/api/search${q}`);
    assert.equal(r.status, 200, q);
    assertJsonHeaders(r);
    assert.deepEqual(await r.json(), { results: [] });
  }
});

test('不存在的 /api 路由回 404 + JSON；路由名稱區分大小寫、不吃尾端斜線', async () => {
  for (const p of ['/api/nope', '/api/', '/api/quote/', '/api/QUOTE', '/api/quote/x', '/api/healthz', '/api/nope?symbol=2330']) {
    const r = await srv.get(p);
    assert.equal(r.status, 404, p);
    assertJsonHeaders(r);
    assert.deepEqual(await r.json(), { error: '沒有這個 API' });
  }
  // 沒有 /api/ 前綴的未知路徑走靜態檔：404 純文字（含尾端斜線的 /healthz/）
  const s = await srv.get('/healthz/');
  assert.equal(s.status, 404);
  assert.match(s.headers.get('content-type'), /^text\/plain/);
});

test('/healthz：200 {ok:true}，標頭正確', async () => {
  const r = await srv.get('/healthz');
  assert.equal(r.status, 200);
  assertJsonHeaders(r);
  assert.deepEqual(await r.json(), { ok: true });
});

test('/api/config：未設環境變數時兩個欄位都是 null', async () => {
  const r = await srv.get('/api/config');
  assert.equal(r.status, 200);
  assertJsonHeaders(r);
  assert.deepEqual(await r.json(), { supabaseUrl: null, supabaseAnonKey: null });
});

test('/api/config：設了環境變數回對應值，只有兩個公開欄位，絕不出現 service key', async () => {
  const SECRET = 'super-secret-service-key-xyz';
  const s2 = await startServer({
    SUPABASE_URL: 'https://example-proj.supabase.co/some/path',
    SUPABASE_ANON_KEY: 'anon-key-123',
    SUPABASE_SERVICE_KEY: SECRET,
    SUPABASE_SERVICE_ROLE_KEY: SECRET,
  });
  try {
    const r = await s2.get('/api/config');
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.deepEqual(JSON.parse(text), { supabaseUrl: 'https://example-proj.supabase.co/some/path', supabaseAnonKey: 'anon-key-123' });
    assert.ok(!text.includes(SECRET));
    assert.ok(!/service/i.test(text));
    // CSP 的 connect-src 會加入 SUPABASE_URL 的 origin（不含路徑）
    const csp = r.headers.get('content-security-policy');
    assert.ok(csp.includes('https://example-proj.supabase.co'));
    assert.ok(!csp.includes('/some/path'));
    for (const [, v] of r.headers) assert.ok(!v.includes(SECRET));
  } finally {
    await s2.stop();
  }
});

test('/api/config：SUPABASE_URL 不是合法網址時 server 仍可啟動，CSP 不含它', async () => {
  const s2 = await startServer({ SUPABASE_URL: 'not a url' });
  try {
    const r = await s2.get('/api/config');
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { supabaseUrl: 'not a url', supabaseAnonKey: null });
    assert.ok(!r.headers.get('content-security-policy').includes('not a url'));
  } finally {
    await s2.stop();
  }
});

test('非 GET 方法：不會讓 server 當掉（有回應、server 仍活著、/healthz 仍 200）', async () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    for (const p of ['/healthz', '/api/config', '/api/history', '/api/nope']) {
      const r = await srv.get(p, { method });
      assert.ok(r.status >= 200 && r.status < 600, `${method} ${p} -> ${r.status}`);
      await r.arrayBuffer();
    }
  }
  // 帶 body 的 POST 也有回應
  const withBody = await srv.get('/api/overview', { method: 'POST', body: JSON.stringify({ symbols: '2330' }), headers: { 'Content-Type': 'application/json' } });
  assert.ok(withBody.status >= 200 && withBody.status < 600);
  await withBody.arrayBuffer();
  assert.equal(srv.child.exitCode, null);
  assert.equal((await srv.get('/healthz')).status, 200);
  // HEAD 到 JSON 路由：狀態碼與標頭相同，沒有 body
  const head = await srv.get('/healthz', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('cache-control'), 'no-store');
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal(srv.child.exitCode, null);
});

test('JSON 小回應（<1KB）即使 Accept-Encoding: gzip 也不壓縮', async () => {
  const small = await srv.get('/healthz', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(small.headers.get('content-encoding'), null);
  assert.equal(small.headers.get('content-length'), String(Buffer.byteLength('{"ok":true}')));
});

test('query string 特殊字元（壞編碼、超長、重複參數）不會讓 /api 路由出錯', async () => {
  for (const q of ['symbols=%E0%A4%A', 'symbols=%', 'symbol=%ZZ', `symbols=${'9'.repeat(5000)}x!`, 'symbols=!!&symbols=bad&x[]=1']) {
    const r = await srv.get(`/api/quote?${q}`);
    assert.equal(r.status, 400, `${q.slice(0, 30)} -> ${r.status}`);
    assertJsonHeaders(r);
    assert.equal(typeof (await r.json()).error, 'string');
  }
});

test('未處理錯誤只回通用訊息：不洩漏堆疊、檔案路徑或錯誤類型，server 繼續服務', async () => {
  // 原型鏈屬性名稱不能通過白名單：一律 400 '不支援的期間'（不打網路、不洩漏內部資訊）
  for (const range of ['constructor', '__proto__', 'hasOwnProperty', 'toString']) {
    const r = await srv.get(`/api/index-charts?range=${range}`);
    assert.equal(r.status, 400, `${range} -> ${r.status}`);
    assertJsonHeaders(r);
    const text = await r.text();
    assert.equal(text, '{"error":"不支援的期間"}');
    assert.ok(!/TypeError|iterable|\bat \w+|\.js|node:|stack|C:\\|\/home\//i.test(text), text);
  }
  assert.equal((await srv.get('/healthz')).status, 200);
  assert.equal(srv.child.exitCode, null);
});

test('/api/bars：interval 為原型鏈屬性名稱時回 400（驗證階段就擋下，不打上游）', async () => {
  for (const iv of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    const r = await srv.get(`/api/bars?symbol=2330&interval=${iv}`);
    assert.equal(r.status, 400, iv);
    assert.deepEqual(await r.json(), { error: '不支援的 K 線週期' });
  }
});

test('網址無法解析（//）時回 400 純文字，不洩漏堆疊，server 不會當掉', async () => {
  const r = await srv.raw('GET', '//');
  assert.equal(r.status, 400);
  assert.equal(r.body, 'Bad request');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.ok(r.headers['content-security-policy']);
  assert.equal((await srv.get('/healthz')).status, 200);
  assert.equal(srv.child.exitCode, null);
});
