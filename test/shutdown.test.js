import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { startServer } from '../testutil/server.js';

// Windows 上 child.kill('SIGTERM') 會直接終止程序、無法觸發 handler，所以只在 Linux/macOS（含 CI）跑。
const skip = process.platform === 'win32';

function waitExit(child, ms) {
  return new Promise((ok, fail) => {
    if (child.exitCode !== null) return ok(child.exitCode);
    const t = setTimeout(() => fail(new Error('程序未在時限內結束')), ms);
    child.once('exit', (code, sig) => { clearTimeout(t); ok(code ?? sig); });
  });
}

test('SIGTERM：閒置 keep-alive 連線不會卡住關閉，程序 exit 0、有關閉訊息、新連線被拒', { skip }, async () => {
  const srv = await startServer();
  try {
    let out = '';
    srv.child.stdout.on('data', (d) => { out += d; });
    // 建一條 keep-alive 連線並閒置
    const agent = new http.Agent({ keepAlive: true });
    try {
      await new Promise((ok, fail) => {
        http.get({ host: '127.0.0.1', port: srv.port, path: '/healthz', agent }, (res) => { res.resume(); res.on('end', ok); }).on('error', fail);
      });
      srv.child.kill('SIGTERM');
      const code = await waitExit(srv.child, 5000);
      assert.equal(code, 0);
    } finally { agent.destroy(); }
    assert.match(out, /SIGTERM/);
    await assert.rejects(new Promise((ok, fail) => {
      const s = net.connect(srv.port, '127.0.0.1', () => { s.destroy(); ok(); });
      s.on('error', fail);
    }));
  } finally { await srv.stop(); }
});

test('重複送 SIGINT 只處理一次，仍 exit 0', { skip }, async () => {
  const srv = await startServer();
  try {
    let out = '';
    srv.child.stdout.on('data', (d) => { out += d; });
    srv.child.kill('SIGINT');
    srv.child.kill('SIGINT');
    assert.equal(await waitExit(srv.child, 5000), 0);
    assert.equal((out.match(/開始優雅關閉/g) || []).length, 1);
  } finally { await srv.stop(); }
});
