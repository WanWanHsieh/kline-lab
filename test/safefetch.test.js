import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { isPrivateAddress, safeGetText } from '../lib/safefetch.js';

test('isPrivateAddress 擋掉內網與保留位址', () => {
  for (const ip of [
    '127.0.0.1', '127.255.255.254', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '169.254.169.254', '169.254.0.1', '100.64.0.1', '100.127.255.255', '0.0.0.0', '0.1.2.3',
    '224.0.0.1', '255.255.255.255', '198.18.0.1',
    '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1', '::ffff:a9fe:a9fe',
    '64:ff9b::7f00:1', '2002:7f00:1::1', '0:0:0:0:0:0:0:1', '[::1]',
  ]) assert.equal(isPrivateAddress(ip), true, ip);
  for (const bad of ['', 'abc', '999.1.1.1', '1.2.3', null, undefined]) assert.equal(isPrivateAddress(bad), true, String(bad));
});

test('isPrivateAddress 放行公網位址', () => {
  for (const ip of [
    '8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '169.253.1.1', '192.167.1.1',
    '2001:4860::8888', '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:808:808',
  ]) assert.equal(isPrivateAddress(ip), false, ip);
});

// ---- 本地測試伺服器（127.0.0.1 隨機埠）----
const routes = {
  '/ok': (req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<html>發布 2026-10-01</html>'); },
  '/gzip': (req, res) => { res.setHeader('Content-Encoding', 'gzip'); res.end(zlib.gzipSync('壓縮內容 hello')); },
'/deflate': (req, res) => { res.setHeader('Content-Encoding', 'deflate'); res.end(zlib.deflateSync('zlib 格式 hello')); },  '/rawdeflate': (req, res) => { res.setHeader('Content-Encoding', 'deflate'); res.end(zlib.deflateRawSync('raw 格式 hello')); },  '/badgzip': (req, res) => { res.setHeader('Content-Encoding', 'gzip'); res.write(zlib.gzipSync('x'.repeat(100)).subarray(0, 20)); setTimeout(() => res.destroy(), 20); },
  '/big': (req, res) => { res.end('a'.repeat(5000)); },
  '/bomb': (req, res) => { res.setHeader('Content-Encoding', 'gzip'); res.end(zlib.gzipSync(Buffer.alloc(5 * 1024 * 1024, 97))); },
  '/404': (req, res) => { res.statusCode = 404; res.end('no'); },
  '/slow': () => { /* 不回應 */ },
  '/loop': (req, res) => { res.statusCode = 302; res.setHeader('Location', '/loop'); res.end(); },
  '/r1': (req, res) => { res.statusCode = 301; res.setHeader('Location', '/r2'); res.end(); },
  '/r2': (req, res) => { res.statusCode = 302; res.setHeader('Location', '/ok'); res.end(); },
  '/meta': (req, res) => { res.statusCode = 302; res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/'); res.end(); },
  '/file': (req, res) => { res.statusCode = 302; res.setHeader('Location', 'file:///etc/passwd'); res.end(); },
  '/v6': (req, res) => { res.statusCode = 302; res.setHeader('Location', 'http://[::ffff:10.0.0.1]/'); res.end(); },
  '/noloc': (req, res) => { res.statusCode = 302; res.end(); },
};
const hits = [];
const server = http.createServer((req, res) => { hits.push(req.url); (routes[req.url] || routes['/404'])(req, res); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections(); server.close(); });

// 測試用：只放行 127.0.0.1，其他私有位址照擋
const test127 = { _isBlocked: (ip) => ip !== '127.0.0.1' && isPrivateAddress(ip), _allowAnyPort: true };

test('預設嚴格模式：直接打 127.0.0.1 / localhost / 內網 / metadata / IPv6 一律拒絕且不連線', async () => {
  const before = hits.length;
  for (const u of [
    'http://127.0.0.1/', 'http://localhost/', 'http://localhost:80/', 'http://10.0.0.5/', 'http://192.168.1.1/',
    'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://0.0.0.0/',
    'http://2130706433/', 'http://0x7f.1/', 'http://[fe80::1]/', 'https://[fd00::1]/',
  ]) await assert.rejects(() => safeGetText(u, { timeout: 2000 }), /不允許|解析到內網/, u);
  assert.equal(hits.length, before);
});

test('預設嚴格模式：本地伺服器（含非預設埠）被拒絕', async () => {
  await assert.rejects(() => safeGetText(`${base}/ok`, { timeout: 2000 }), /連接埠/);
  // 即使放行埠，127.0.0.1 仍被位址檢查擋下
  await assert.rejects(() => safeGetText(`${base}/ok`, { timeout: 2000, _allowAnyPort: true }), /內網/);
});

test('DNS 解析到私有位址被拒絕（localhost 走自訂 lookup）', async () => {
  await assert.rejects(() => safeGetText(`http://localhost:${server.address().port}/ok`, { timeout: 2000, _allowAnyPort: true }), /內網|無法連線/);
});

test('非 http(s) 協定、帳密、非預設埠被拒絕', async () => {
  for (const u of ['file:///etc/passwd', 'ftp://example.com/', 'gopher://example.com/', 'javascript:alert(1)', 'data:text/html,hi']) {
    await assert.rejects(() => safeGetText(u), /協定|格式/, u);
  }
  await assert.rejects(() => safeGetText('http://user:pw@example.com/'), /帳號密碼/);
  await assert.rejects(() => safeGetText('http://example.com:8080/'), /連接埠/);
  await assert.rejects(() => safeGetText('https://example.com:8443/'), /連接埠/);
  await assert.rejects(() => safeGetText('not a url'), /格式/);
});

test('正常抓取、相對轉址、gzip 解壓', async () => {
  assert.match(await safeGetText(`${base}/ok`, test127), /2026-10-01/);
  assert.match(await safeGetText(`${base}/r1`, test127), /2026-10-01/); // 兩次相對轉址
  assert.equal(await safeGetText(`${base}/gzip`, test127), '壓縮內容 hello');
});

test('非 2xx 丟錯', async () => {
  await assert.rejects(() => safeGetText(`${base}/404`, test127), (e) => e.upstream === 404);
});

test('轉址超過 3 次丟錯', async () => {
  await assert.rejects(() => safeGetText(`${base}/loop`, test127), /轉址次數過多/);
  await assert.rejects(() => safeGetText(`${base}/r1`, { ...test127, maxRedirects: 1 }), /轉址次數過多/);
});

test('轉址到私有位址 / 非 http 協定 / 缺 Location 被拒絕', async () => {
  await assert.rejects(() => safeGetText(`${base}/meta`, test127), /內網/);
  await assert.rejects(() => safeGetText(`${base}/v6`, test127), /內網/);
  await assert.rejects(() => safeGetText(`${base}/file`, test127), /協定/);
  await assert.rejects(() => safeGetText(`${base}/noloc`, test127), /Location/);
});

test('回應超過 maxBytes 只回傳前面的部分（含壓縮炸彈）', async () => {
  const t = await safeGetText(`${base}/big`, { ...test127, maxBytes: 1000 });
  assert.equal(t.length, 1000);
  const b = await safeGetText(`${base}/bomb`, { ...test127, maxBytes: 2048 });
  assert.equal(b.length, 2048);
  assert.equal((await safeGetText(`${base}/big`, test127)).length, 5000); // 預設 512KB 內完整
});

test('逾時丟錯', async () => {
  const t0 = Date.now();
  await assert.rejects(() => safeGetText(`${base}/slow`, { ...test127, timeout: 300 }), /無法連線/);
  assert.ok(Date.now() - t0 < 2000);
});

test('isPrivateAddress 補強範圍：NAT64 區域前綴、Teredo、IPv4-translated、192.88.99/24', () => {
  for (const ip of [
    '64:ff9b:1::a00:1', '64:ff9b:1:ffff::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001::1',
    '::ffff:0:7f00:1', '::ffff:0:a00:1', '::ffff:0:a9fe:a9fe', '192.88.99.1', '192.88.99.255',
  ]) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['::ffff:0:808:808', '2001:4860::1', '2001:1::1', '192.88.98.1', '192.88.100.1']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('deflate 回應：zlib 格式與 raw deflate 都能解開', async () => {
  assert.equal(await safeGetText(`${base}/deflate`, test127), 'zlib 格式 hello');
  assert.equal(await safeGetText(`${base}/rawdeflate`, test127), 'raw 格式 hello');
});

test('壓縮串流中途斷線：丟錯而不是卡住', async () => {
  await assert.rejects(() => safeGetText(`${base}/badgzip`, { ...test127, timeout: 2000 }));
});
