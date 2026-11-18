import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import http from 'node:http';

const SERVER = fileURLToPath(new URL('../server.js', import.meta.url));

// 向作業系統要一個空的埠（避開 5190）
function freePort() {
  return new Promise((ok, fail) => {
    const s = net.createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => (port === 5190 ? freePort().then(ok, fail) : ok(port)));
    });
  });
}

// 啟動真實 server（子程序）。env 內值為 null 代表從環境移除該變數。
// 回傳 { base, child, stderr(), get(path, opts), raw(method, path), stop() }
export async function startServer(extraEnv = {}) {
  const port = await freePort();
  const env = { ...process.env, PORT: String(port) };
  for (const k of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) delete env[k];
  for (const [k, v] of Object.entries(extraEnv)) { if (v === null) delete env[k]; else env[k] = v; }
  const child = spawn(process.execPath, [SERVER], { env, stdio: 'pipe' });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => {
      child.removeListener('exit', onExit);
      child.kill();
      fail(new Error(`server 啟動逾時（10 秒）: ${err.slice(0, 500)}`));
    }, 10000);
    const onExit = (c) => { clearTimeout(timer); fail(new Error(`server exited ${c}: ${err}`)); };
    child.once('exit', onExit);
    child.stdout.on('data', (d) => {
      if (String(d).includes('running')) { clearTimeout(timer); child.removeListener('exit', onExit); ok(); }
    });
  });
  const base = `http://127.0.0.1:${port}`;
  let n = 0;
  // 每個請求用不同的 CF-Connecting-IP，避免測試之間互相吃掉限流額度
  const ipFor = () => `198.51.100.${(n++ % 250) + 1}`;
  return {
    base, child, port,
    stderr: () => err,
    get: (p, opts = {}) => fetch(base + p, { ...opts, headers: { 'CF-Connecting-IP': ipFor(), ...opts.headers } }),
    // 原始請求：不讓 fetch 正規化路徑
    raw: (method, p, headers = {}) => new Promise((ok, fail) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { 'CF-Connecting-IP': ipFor(), ...headers } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', fail);
      req.end();
    }),
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise((ok) => { child.once('exit', ok); child.kill(); });
    },
  };
}
