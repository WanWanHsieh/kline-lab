import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';

// 格式錯誤的網址不能讓伺服器當掉：要回 400，之後其他請求照常
test('伺服器遇到格式錯誤的網址回 400 且不會當掉', async () => {
  const port = 5600 + Math.floor(Math.random() * 300);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], { env: { ...process.env, PORT: String(port) }, stdio: 'pipe' });
  try {
    await new Promise((ok, fail) => {
      child.stdout.on('data', (d) => { if (String(d).includes('running')) ok(); });
      child.on('exit', (c) => fail(new Error(`server exited ${c}`)));
    });
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
    assert.equal((await fetch(`${base}/%`)).status, 400);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    // 大的文字檔會壓縮；瀏覽器不支援時照原樣送
    const gz = await fetch(`${base}/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(gz.headers.get('content-encoding'), 'gzip');
    assert.ok((await gz.text()).includes('import'));
    const plain = await fetch(`${base}/app.js`, { headers: { 'Accept-Encoding': 'identity' } });
    assert.equal(plain.headers.get('content-encoding'), null);
    assert.equal(child.exitCode, null);
  } finally {
    child.kill();
  }
});

// 非文字檔與大檔走串流：標頭、bytes、304、HEAD、路徑穿越、文字檔仍 gzip
test('靜態大檔／二進位檔以串流送出，行為與標頭正確', async () => {
  const port = 5900 + Math.floor(Math.random() * 300);
  const root = fileURLToPath(new URL('..', import.meta.url));
  // 直接用版控內的大模型檔（23MB，>1MB 走串流），不在 public/ 建暫存檔
  const tmpName = 'models/kronos/dec_s1.onnx';
  const data = readFileSync(join(root, 'public', tmpName));
  const child = spawn(process.execPath, [join(root, 'server.js')], { env: { ...process.env, PORT: String(port) }, stdio: 'pipe' });
  try {
    await new Promise((ok, fail) => {
      const onExit = (c) => fail(new Error(`server exited ${c}`));
      child.once('exit', onExit);
      child.stdout.on('data', (d) => { if (String(d).includes('running')) { child.removeListener('exit', onExit); ok(); } });
    });
    const base = `http://127.0.0.1:${port}`;
    const r = await fetch(`${base}/${tmpName}`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-length'), String(data.length));
    assert.equal(r.headers.get('content-encoding'), null);
    assert.equal(r.headers.get('content-type'), 'application/octet-stream');
    assert.equal(r.headers.get('cache-control'), 'no-cache');
    assert.ok(r.headers.get('content-security-policy'));
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    const etag = r.headers.get('etag');
    assert.ok(etag);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(data));

    const n = await fetch(`${base}/${tmpName}`, { headers: { 'If-None-Match': etag } });
    assert.equal(n.status, 304);
    assert.equal((await n.arrayBuffer()).byteLength, 0);

    const h = await fetch(`${base}/${tmpName}`, { method: 'HEAD' });
    assert.equal(h.status, 200);
    assert.equal(h.headers.get('content-length'), String(data.length));
    assert.equal((await h.arrayBuffer()).byteLength, 0);

    // 真正的模型檔
    const model = join(root, 'public', 'models', 'kronos', 'tok_enc.onnx');
    const m = await fetch(`${base}/models/kronos/tok_enc.onnx`);
    assert.equal(m.status, 200);
    assert.ok(Buffer.from(await m.arrayBuffer()).equals(readFileSync(model)));

    // 路徑穿越仍被擋；目錄與不存在的檔案回 404
    assert.equal((await fetch(`${base}/..%2fserver.js`)).status, 403);
    // fetch 會先正規化 /../，改用原始請求送 /../server.js
    const raw = await new Promise((ok, fail) => {
      http.get({ host: '127.0.0.1', port, path: '/../server.js' }, (resp) => { resp.resume(); ok(resp.statusCode); }).on('error', fail);
    });
    assert.ok(raw === 403 || raw === 404);
    assert.notEqual(raw, 200);
    assert.equal((await fetch(`${base}/models/`)).status, 404);
    assert.equal((await fetch(`${base}/nope.onnx`)).status, 404);

    // 文字檔仍 gzip
    const gz = await fetch(`${base}/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(gz.headers.get('content-encoding'), 'gzip');

    // client 中途斷線不會讓伺服器當掉
    const ac = new AbortController();
    const part = await fetch(`${base}/${tmpName}`, { signal: ac.signal });
    await part.body.getReader().read();
    ac.abort();
    await new Promise((r2) => setTimeout(r2, 100));
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    assert.equal(child.exitCode, null);
  } finally {
    child.kill();
  }
});
