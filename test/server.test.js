import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
