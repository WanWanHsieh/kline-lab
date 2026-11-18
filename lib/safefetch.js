// SSRF 防護的抓取：用在「網址由第三方決定」的地方（例如新聞原文頁，網址來自新聞發布者）。
// 固定打官方資料來源的地方不需要，直接用 sources.js 的 getText。
// 防護重點：
//  1. 只允許 http/https、預設埠（80/443）。
//  2. 在實際連線時用自訂 lookup 檢查 DNS 解析結果（任一個是私有／保留位址就拒絕），防 DNS rebinding。
//  3. 不自動跟隨轉址；最多 3 次，每一跳都重新完整檢查。
//  4. 回應大小上限。
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';
import { HttpError } from './sources.js';

export const DEFAULT_MAX_BYTES = 512 * 1024;
export const DEFAULT_MAX_REDIRECTS = 3;

// ---------- 位址判斷 ----------
function v4ToInt(s) {
  const p = s.split('.').map(Number);
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

const V4_BLOCKS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['192.88.99.0', 24], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([a, bits]) => [v4ToInt(a), bits]);

function isPrivateV4Int(n) {
  return V4_BLOCKS.some(([base, bits]) => (n >>> (32 - bits)) === (base >>> (32 - bits)));
}

// 把 IPv6 字串展開成 8 個 16-bit 數字；格式不合回傳 null
function parseV6(str) {
  let s = str.split('%')[0].toLowerCase();
  const dotted = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    if (!net.isIPv4(dotted[1])) return null;
    const n = v4ToInt(dotted[1]);
    s = s.slice(0, -dotted[1].length) + (n >>> 16).toString(16) + ':' + (n & 0xffff).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups;
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    groups = [...head, ...Array(fill).fill('0'), ...tail];
  } else groups = head;
  if (groups.length !== 8) return null;
  const out = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN));
  return out.some(Number.isNaN) ? null : out;
}

// 私有／保留／無法判斷 → true（寧可擋錯，不可放過）
export function isPrivateAddress(addr) {
  let ip = String(addr || '').trim();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  if (net.isIPv4(ip)) return isPrivateV4Int(v4ToInt(ip));
  if (!net.isIPv6(ip)) return true;
  const g = parseV6(ip);
  if (!g) return true;
  const embedded = (a, b) => ((a << 16) | b) >>> 0;
  if (g.every((x) => x === 0)) return true;                                   // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true;        // ::1
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isPrivateV4Int(embedded(g[6], g[7])); // ::ffff:x.x.x.x
  if (g.slice(0, 6).every((x) => x === 0)) return true;                       // ::x.x.x.x（相容格式，已廢棄）
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPrivateV4Int(embedded(g[6], g[7])); // NAT64
  if (g[0] === 0x2002) return isPrivateV4Int(embedded(g[1], g[2]));           // 6to4
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true;            // 64:ff9b:1::/48（NAT64 區域前綴）
  if (g[0] === 0x2001 && g[1] === 0) return true;                            // 2001::/32（Teredo）
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return isPrivateV4Int(embedded(g[6], g[7])); // ::ffff:0:x.x.x.x（IPv4-translated）
  if ((g[0] & 0xfe00) === 0xfc00) return true;                                // fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true;                                // fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return true;                                // fec0::/10（site-local，已廢棄）
  if ((g[0] & 0xff00) === 0xff00) return true;                                // 多播
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;                        // 文件用
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64
  return false;
}

// ---------- 抓取 ----------
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function checkUrl(u, { isBlocked, anyPort }) {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, `不允許的協定 ${u.protocol}`);
  if (u.username || u.password) throw new HttpError(400, '網址不可含帳號密碼');
  if (u.port && !anyPort) {
    const def = u.protocol === 'http:' ? '80' : '443';
    if (u.port !== def) throw new HttpError(400, `不允許的連接埠 ${u.port}`);
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new HttpError(400, '網址缺少主機');
  if (net.isIP(host) && isBlocked(host)) throw new HttpError(400, '不允許連到內網或保留位址');
}

function makeLookup(isBlocked) {
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
      if (err) return cb(err);
      if (!addrs.length || addrs.some((a) => isBlocked(a.address))) {
        return cb(Object.assign(new Error('解析到內網或保留位址，已拒絕'), { code: 'EBLOCKED' }));
      }
      if (options.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    });
  };
}

// 讀到 maxBytes 就停止並 destroy，回傳「已讀到的部分」而不是丟錯：
// 這個函式只用來找文章發布日期（通常在 <head> 內），截斷後仍可用；丟錯反而會讓超大頁面完全查不到。
// maxBytes 算的是解壓後大小，所以也能擋壓縮炸彈。
function readBody(res, { maxBytes, onDone, onError }) {
  const enc = String(res.headers['content-encoding'] || '').toLowerCase().trim();
  const chunks = [];
  let size = 0, finished = false, stream = res;
  const finish = () => {
    if (finished) return;
    finished = true;
    onDone(Buffer.concat(chunks));
  };
  const cleanup = () => { res.destroy(); if (stream !== res) stream.destroy(); };
  const fail = (e) => { if (!finished) { finished = true; onError(e); } cleanup(); };
  const attach = (s) => {
    stream = s;
    s.on('data', (c) => {
      if (finished) return;
      const room = maxBytes - size;
      if (c.length >= room) {
        chunks.push(c.subarray(0, room));
        size = maxBytes;
        finish();
        cleanup();
        return;
      }
      chunks.push(c);
      size += c.length;
    });
    s.on('end', finish);
    s.on('error', fail);
  };
  res.on('error', fail);
  res.on('close', () => { if (!res.complete && !finished) fail(new Error('連線中斷')); });

  if (enc === 'gzip' || enc === 'x-gzip') attach(res.pipe(zlib.createGunzip()));
  else if (enc === 'br') attach(res.pipe(zlib.createBrotliDecompress()));
  else if (enc === 'deflate') {
    // HTTP 的 deflate 理論上是 zlib 格式，但有些伺服器送 raw deflate：看前 2 byte 的 zlib 標頭決定
    res.once('data', (first) => {
      const zlibHeader = first.length < 2 || ((first[0] & 0x0f) === 8 && ((first[0] << 8) | first[1]) % 31 === 0);
      const z = zlibHeader ? zlib.createInflate() : zlib.createInflateRaw();
      attach(z);
      z.write(first);
      res.pipe(z);
    });
    res.once('end', () => { if (stream === res) finish(); }); // 空 body
  } else if (!enc || enc === 'identity') attach(res);
  else { cleanup(); onError(new HttpError(502, `不支援的內容編碼 ${enc}`)); }
}

// 以 _ 開頭的選項僅供測試；articleDate 等正式呼叫端不可傳。
export async function safeGetText(url, {
  headers = {}, timeout = 8000, maxBytes = DEFAULT_MAX_BYTES, maxRedirects = DEFAULT_MAX_REDIRECTS,
  _isBlocked = isPrivateAddress, _allowAnyPort = false,
} = {}) {
  const deadline = Date.now() + timeout;
  const opts = { isBlocked: _isBlocked, anyPort: _allowAnyPort };
  const lookup = makeLookup(_isBlocked);
  let current;
  try { current = new URL(url); } catch { throw new HttpError(400, '網址格式錯誤'); }

  for (let hop = 0; ; hop++) {
    checkUrl(current, opts);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new HttpError(504, `無法連線到 ${current.host}（逾時）`);
    const mod = current.protocol === 'https:' ? https : http;
    const host = current.host;
    const result = await new Promise((resolve, reject) => {
      const req = mod.request(current, {
        method: 'GET', lookup, agent: false,
        headers: { Accept: 'text/html,*/*', 'Accept-Encoding': 'gzip, deflate, br', ...headers },
      }, (res) => {
        const status = res.statusCode;
        if (REDIRECTS.has(status)) {
          res.resume(); res.destroy();
          return resolve({ redirect: res.headers.location || null });
        }
        if (status < 200 || status >= 300) {
          res.resume(); res.destroy();
          return reject(Object.assign(new HttpError(502, `資料來源（${host}）回應 ${status}`), { upstream: status }));
        }
        readBody(res, { maxBytes, onDone: (buf) => resolve({ body: buf }), onError: reject });
      });
      const timer = setTimeout(() => req.destroy(new Error('timeout')), remaining);
      req.on('close', () => clearTimeout(timer));
      req.on('error', reject);
      req.end();
    }).catch((e) => {
      if (e instanceof HttpError) throw e;
      if (e.code === 'EBLOCKED') throw new HttpError(400, '不允許連到內網或保留位址');
      throw new HttpError(504, `無法連線到 ${host}`);
    });
    // 與 sources.js getText 一致：UTF-8 解碼（fetch 的 res.text() 也固定 UTF-8）
    if ('body' in result) return new TextDecoder('utf-8').decode(result.body);
    if (!result.redirect) throw new HttpError(502, `${host} 轉址缺少 Location`);
    if (hop >= maxRedirects) throw new HttpError(502, '轉址次數過多');
    try { current = new URL(result.redirect, current); } catch { throw new HttpError(502, '轉址網址格式錯誤'); }
  }
}
