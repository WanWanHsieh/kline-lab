import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLimiter, clientIp, apiCost, IP_LIMIT, GLOBAL_LIMIT } from '../lib/ratelimit.js';
import { cached, cacheSize, CACHE_MAX } from '../lib/sources.js';
import { parseRss, parseYahooRss, safeLink } from '../lib/news.js';

test('limiter：用完 token 後拒絕並給 retryAfter，隨時間補回', () => {
  let t = 0;
  const l = createLimiter({ capacity: 10, refillPerSec: 2, now: () => t });
  assert.equal(l.take('a', 6).ok, true);
  assert.equal(l.take('a', 4).ok, true);
  const r = l.take('a', 4);
  assert.equal(r.ok, false);
  assert.equal(r.retryAfter, 2);
  assert.equal(l.take('b', 10).ok, true); // 不同 key 互不影響
  t = 2000;
  assert.equal(l.take('a', 4).ok, true);
});

test('limiter：Map 有上限，sweep 清掉已補滿的桶子', () => {
  let t = 0;
  const l = createLimiter({ capacity: 5, refillPerSec: 1, maxKeys: 100, now: () => t });
  for (let i = 0; i < 1000; i++) l.take(`ip${i}`, 1);
  assert.ok(l.size() <= 100);
  t = 60000;
  l.sweep();
  assert.equal(l.size(), 0);
});

test('clientIp：cf-connecting-ip -> true-client-ip -> 連線位址，且完全不信 x-forwarded-for', () => {
  const mk = (headers = {}) => ({ headers, socket: { remoteAddress: '9.9.9.9' } });
  assert.equal(clientIp(mk({ 'cf-connecting-ip': '1.2.3.4', 'true-client-ip': '5.6.7.8' })), '1.2.3.4');
  assert.equal(clientIp(mk({ 'true-client-ip': '5.6.7.8' })), '5.6.7.8');
  assert.equal(clientIp(mk()), '9.9.9.9');
  assert.equal(clientIp(mk({ 'x-forwarded-for': '1.2.3.4' })), '9.9.9.9');
  assert.equal(clientIp(mk({ 'x-forwarded-for': '1.2.3.4', 'cf-connecting-ip': '2001:db8::1' })), '2001:db8::1');
  // 格式不合法：跳到下一個來源
  for (const bad of ['abc', '1.2.3.4, 5.6.7.8', '1'.repeat(100), '<script>', '']) {
    assert.equal(clientIp(mk({ 'cf-connecting-ip': bad, 'true-client-ip': '5.6.7.8' })), '5.6.7.8', bad);
    assert.equal(clientIp(mk({ 'cf-connecting-ip': bad })), '9.9.9.9', bad);
  }
  assert.equal(clientIp({ headers: {}, socket: {} }), 'unknown');
});

test('cached 有硬上限：大量不同 key 不會讓 Map 無限成長，且保留最新的', async () => {
  for (let i = 0; i < CACHE_MAX + 500; i++) cached(`cap-test:${i}`, 3600 * 1000, async () => i);
  assert.ok(cacheSize() <= CACHE_MAX);
  let called = 0;
  const last = `cap-test:${CACHE_MAX + 499}`;
  await cached(last, 1000, async () => { called++; return 0; });
  assert.equal(called, 0); // 最新的還在快取裡
});

test('news：非 http(s) 的連結一律丟棄', () => {
  assert.equal(safeLink('https://a.example/x'), 'https://a.example/x');
  assert.equal(safeLink('http://a.example/x'), 'http://a.example/x');
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', ' JaVaScRiPt:alert(1)', '//evil.example', '', undefined]) assert.equal(safeLink(bad), '');
  const rss = (link) => `<rss><item><title>盟立接單</title><link>${link}</link><pubDate>Tue, 06 Oct 2026 01:00:00 GMT</pubDate></item></rss>`;
  assert.equal(parseRss(rss('javascript:alert(1)')).length, 0);
  assert.equal(parseRss(rss('https://news.example/1')).length, 1);
  assert.equal(parseYahooRss(rss('data:text/html,x')).length, 0);
  assert.equal(parseYahooRss(rss('https://tw.stock.yahoo.com/n')).length, 1);
});

test('伺服器：安全標頭、/api 超過額度回 429 + Retry-After，非 /api 不限流', async () => {
  const port = 5900 + Math.floor(Math.random() * 90);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], { env: { ...process.env, PORT: String(port) }, stdio: 'pipe' });
  try {
    await new Promise((ok, fail) => {
      child.stdout.on('data', (d) => { if (String(d).includes('running')) ok(); });
      child.on('exit', (c) => fail(new Error(`server exited ${c}`)));
    });
    const base = `http://127.0.0.1:${port}`;
    const h = await fetch(`${base}/healthz`);
    assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(h.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    const csp = h.headers.get('content-security-policy');
    assert.ok(csp.includes("frame-ancestors 'none'") && csp.includes('https://unpkg.com') && csp.includes('https://cdn.jsdelivr.net'));
    assert.ok((await fetch(`${base}/app.js`)).headers.get('content-security-policy'));
    // 沒帶 symbols 的 /api/overview 會立刻回 400（不打上游），成本 2，容量 240：約 120 次後被擋
    const codes = [];
    let retry;
    for (let i = 0; i < 400; i++) {
      const r = await fetch(`${base}/api/overview`, { headers: { 'CF-Connecting-IP': '203.0.113.7' } });
      codes.push(r.status);
      if (r.status === 429) { retry = r.headers.get('retry-after'); assert.ok(r.headers.get('content-security-policy')); break; }
    }
    assert.equal(codes[0], 400);
    assert.equal(codes.at(-1), 429, `statuses: ${codes}`);
    assert.ok(Number(retry) >= 1);
    // 別的 IP 不受影響；靜態檔與 /healthz 不限流
    assert.notEqual((await fetch(`${base}/api/overview`, { headers: { 'CF-Connecting-IP': '203.0.113.8' } })).status, 429);
    assert.equal((await fetch(`${base}/healthz`, { headers: { 'CF-Connecting-IP': '203.0.113.7' } })).status, 200);
  } finally {
    child.kill();
  }
});

test('限流成本：100 檔自選股盤中每 5 秒 poll 不會被擋；全站桶子夠大', () => {
  const q = (n) => new URLSearchParams({ symbols: Array.from({ length: n }, (_, i) => 1000 + i).join(',') });
  assert.deepEqual(apiCost('/api/quote', q(40)), { ip: 3, global: 1 });
  assert.deepEqual(apiCost('/api/quote', q(1)), { ip: 2, global: 1 });
  assert.equal(apiCost('/api/overview', q(100)).ip, 22);
  assert.equal(apiCost('/api/news', new URLSearchParams()).ip, 1);
  let t = 0;
  const ip = createLimiter({ ...IP_LIMIT, now: () => t });
  const gl = createLimiter({ ...GLOBAL_LIMIT, now: () => t });
  // 一個 IP 連續 30 分鐘：每 5 秒 3 批 quote（40/40/20）加 indices
  for (t = 0; t < 30 * 60 * 1000; t += 5000) {
    for (const n of [40, 40, 20]) {
      const c = apiCost('/api/quote', q(n));
      assert.ok(ip.take('1.1.1.1', c.ip).ok && gl.take('*', c.global).ok, `blocked at ${t}`);
    }
    assert.ok(ip.take('1.1.1.1', 1).ok);
  }
  // 100 個人同時盤中 poll 也不會觸發全站桶子
  const g2 = createLimiter({ ...GLOBAL_LIMIT, now: () => t });
  for (t = 0; t < 10 * 60 * 1000; t += 5000) {
    for (let u = 0; u < 100; u++) for (let k = 0; k < 4; k++) assert.ok(g2.take('*', 1).ok, `global blocked at ${t}`);
  }
});
