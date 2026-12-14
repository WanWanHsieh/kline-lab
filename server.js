import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';
import { gzipSync } from 'node:zlib';
import {
  HttpError, normalizeSymbol, fetchQuotes, fetchHistory, fetchIntraday, fetchBars, fetchIndices, fetchIndexCharts, fetchIndexRange, fetchIndexCandles, search,
} from './lib/sources.js';
import { fetchFundamentals, fetchChips, fetchLongTerm } from './lib/fundamentals.js';
import { fetchNews } from './lib/news.js';
import { fetchProfile } from './lib/profile.js';
import { fetchOverview } from './lib/overview.js';
import { fetchSector } from './lib/sector.js';
import { fetchEvents } from './lib/events.js';
import { fetchEtf } from './lib/etf.js';
import { fetchMarket, fetchInstTotals, fetchTurnover, fetchOrderStats } from './lib/market.js';
import { fetchDayTrade } from './lib/daytrade.js';
import { fetchHot, fetchHotToday } from './lib/hot.js';
import { fetchMarketNews } from './lib/marketnews.js';
import { fetchRevenueRank } from './lib/revrank.js';
import { recordVisit, isUuid } from './lib/visit.js';
import { createLimiter, clientIp, apiCost, IP_LIMIT, GLOBAL_LIMIT } from './lib/ratelimit.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 5190;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

// 壓縮：瀏覽器支援 gzip、內容是文字而且超過 1 KB 才壓（小檔案壓了反而沒省多少）
const COMPRESSIBLE = /^(text\/|application\/(json|manifest\+json)|image\/svg)/;
const wantsGzip = (req) => /\bgzip\b/.test(req.headers['accept-encoding'] || '');
function send(req, res, status, headers, body, gzCache = null) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const h = { ...headers, Vary: 'Accept-Encoding' };
  if (buf.length > 1024 && COMPRESSIBLE.test(h['Content-Type'] || '') && wantsGzip(req)) {
    const gz = gzCache ? gzCache() : gzipSync(buf, { level: 6 });
    res.writeHead(status, { ...h, 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
    res.end(gz);
    return;
  }
  res.writeHead(status, { ...h, 'Content-Length': buf.length });
  res.end(buf);
}
// 靜態檔壓縮後的結果依 ETag 快取，同一個版本只壓一次
const gzStatic = new Map();

function sendJSON(req, res, status, body) {
  send(req, res, status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' }, JSON.stringify(body));
}

function requireSymbol(params) {
  const s = normalizeSymbol(params.get('symbol'));
  if (!s) throw new HttpError(400, '請提供有效的股票代號，例如 2330 或 AAPL');
  return s;
}

// ---------- 安全標頭 ----------
// CSP 依 public/ 實際用到的來源：lightweight-charts（unpkg）、supabase-js 與 onnxruntime-web（jsDelivr，Kronos 在 Web Worker 載入 wasm）、Google Fonts。
// index.html 沒有 inline script，但有 style="..." 屬性所以 style-src 要 'unsafe-inline'。
const SUPABASE_ORIGIN = (() => { try { return process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL).origin : ''; } catch { return ''; } })();
export const CSP = [
  "default-src 'self'",
  "script-src 'self' https://unpkg.com https://cdn.jsdelivr.net 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  `connect-src ${["'self'", 'https://*.supabase.co', 'wss://*.supabase.co', SUPABASE_ORIGIN, 'https://cdn.jsdelivr.net'].filter(Boolean).join(' ')}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', CSP);
  // HSTS：瀏覽器對 HTTP 回應會忽略此標頭，所以本機開發不受影響；不加 preload
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

// ---------- 速率限制（只套在 /api/*） ----------
// 每 IP 一個 token bucket（參數與各 API 成本見 lib/ratelimit.js）。多檔 API 會放大成很多上游呼叫，所以成本依檔數計。
// IP 來源：cf-connecting-ip -> true-client-ip -> 連線位址（見 lib/ratelimit.js clientIp）。實測 Render 前面是 Cloudflare，
// 這兩個標頭無法被用戶端偽造；x-forwarded-for 是附加式、第一個值可偽造，所以完全不讀。本機開發沒有這些標頭，退回連線位址。
// 另有全站總桶子當後盾（應付大量真實 IP 的分散式流量）；它刻意設得很大，只在真正異常時才觸發，避免被拿來擋掉所有人。
const ipLimiter = createLimiter(IP_LIMIT);
const globalLimiter = createLimiter(GLOBAL_LIMIT);
setInterval(() => ipLimiter.sweep(), 60 * 1000).unref();

function rateLimited(req, res, url) {
  if (!url.pathname.startsWith('/api/')) return false;
  const cost = apiCost(url.pathname, url.searchParams);
  const r = ipLimiter.take(clientIp(req), cost.ip);
  const g = r.ok ? globalLimiter.take('*', cost.global) : r;
  if (r.ok && g.ok) return false;
  res.setHeader('Retry-After', String(g.retryAfter));
  sendJSON(req, res, 429, { error: '請求太頻繁，請稍後再試' });
  return true;
}

const routes = {
  '/healthz': async () => ({ ok: true }),
  // 前端登入用的 Supabase 設定。anon key 本來就是公開給瀏覽器用的，資料安全靠資料表的 RLS 權限
  '/api/config': async () => ({
    supabaseUrl: process.env.SUPABASE_URL || null,
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || null,
  }),
  // 訪客回報：由伺服器用 service key 代為記錄；統計失敗不影響頁面，所以只要 v 合法就回 ok
  '/api/visit': async (p, req) => {
    const v = p.get('v');
    if (!isUuid(v)) throw new HttpError(400, '參數 v 必須是 UUID');
    void recordVisit(clientIp(req), v).catch(() => {}); // 不等 Supabase，變慢時不佔住連線
    return { ok: true };
  },
  '/api/quote': async (p) => {
    const symbols = [...new Set((p.get('symbols') || '').split(',').map(normalizeSymbol).filter(Boolean))].slice(0, 40);
    if (!symbols.length) throw new HttpError(400, '請提供 symbols 參數，例如 ?symbols=2330,AAPL');
    return { quotes: await fetchQuotes(symbols), serverTime: Date.now() };
  },
  '/api/history': async (p) => {
    const range = ['6mo', '1y', '2y', '5y'].includes(p.get('range')) ? p.get('range') : '2y';
    return fetchHistory(requireSymbol(p), range);
  },
  '/api/intraday': async (p) => fetchIntraday(requireSymbol(p)),
  '/api/fundamentals': async (p) => fetchFundamentals(requireSymbol(p)),
  '/api/chips': async (p) => fetchChips(requireSymbol(p)),
  '/api/news': async (p) => fetchNews(requireSymbol(p)),
  '/api/longterm': async (p) => fetchLongTerm(requireSymbol(p)),
  '/api/profile': async (p) => fetchProfile(requireSymbol(p)),
  '/api/sector': async (p) => fetchSector(requireSymbol(p)),
  '/api/events': async (p) => fetchEvents(requireSymbol(p)),
  '/api/etf': async (p) => fetchEtf(requireSymbol(p)),
  '/api/market': async () => fetchMarket(),
  '/api/inst-total': async () => fetchInstTotals(),
  '/api/turnover': async () => fetchTurnover(),
  '/api/order-stats': async () => fetchOrderStats(),
  '/api/market-news': async () => fetchMarketNews(),
  '/api/hot': async () => fetchHot(),
  '/api/hot-today': async () => fetchHotToday(),
  '/api/revenue-rank': async () => fetchRevenueRank(),
  '/api/k5': async (p) => fetchDayTrade(requireSymbol(p)),
  '/api/bars': async (p) => fetchBars(requireSymbol(p), p.get('interval')),
  '/api/overview': async (p) => {
    const symbols = [...new Set((p.get('symbols') || '').split(',').map(normalizeSymbol).filter(Boolean))].slice(0, 100);
    if (!symbols.length) throw new HttpError(400, '請提供 symbols 參數');
    return fetchOverview(symbols);
  },
  '/api/indices': async () => ({ indices: await fetchIndices() }),
  '/api/index-charts': async (p) => ({ series: p.get('range') && p.get('range') !== '1d' ? await fetchIndexRange(p.get('range')) : await fetchIndexCharts() }),
  '/api/index-candles': async (p) => fetchIndexCandles(p.get('key')),
  '/api/search': async (p) => ({ results: await search(p.get('q')) }),
};

// 串流送檔門檻：超過 1 MB 的檔案一律串流（文字小檔仍走 readFile + gzip 快取）
const STREAM_THRESHOLD = 1024 * 1024;

// 先等檔案成功開啟才送標頭，開檔失敗（被刪、權限）還能回 404；
// pipeline 會在 client 斷線或讀檔中途出錯時銷毀兩端，fd 一定關閉，錯誤不會變成未處理例外。
function streamFile(req, res, file, size, headers) {
  return new Promise((resolve, reject) => {
    const rs = createReadStream(file);
    rs.once('error', reject); // 開檔階段的錯誤交給 serveStatic 回 404
    rs.once('open', () => {
      rs.removeListener('error', reject);
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        rs.destroy();
        res.end();
        return resolve();
      }
      pipeline(rs, res, (err) => {
        if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('static stream error', file, err.message);
        resolve();
      });
    });
  });
}

// 靜態檔：每次都要求瀏覽器先問伺服器有沒有新版（no-cache + ETag）。
// 沒改的檔案回 304，不必重新下載；部署新版後手機也不會沿用舊的 CSS／JS。
async function serveStatic(pathname, req, res) {
  // 網址編碼格式錯誤（例如 /%E0%A4%A）會讓 decodeURIComponent 丟錯，回 400 而不是讓伺服器當掉
  let rel;
  try {
    rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Bad request');
    return;
  }
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file'); // 目錄一律 404（含 304 判斷之前）
    const etag = `"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
    const headers = { 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding' };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers).end();
      return;
    }
    const type = MIME[path.extname(file)] || 'application/octet-stream';
    // 非文字檔（.onnx、圖片、字型…）或超過門檻的檔案：串流送出，不整檔讀進記憶體、不 gzip
    if (!COMPRESSIBLE.test(type) || info.size > STREAM_THRESHOLD) {
      await streamFile(req, res, file, info.size, { ...headers, 'Content-Type': type, 'Content-Length': info.size });
      return;
    }
    const body = await readFile(file);
    const key = `${file}|${etag}`;
    send(req, res, 200, { ...headers, 'Content-Type': type }, body, () => {
      if (!gzStatic.has(key)) {
        if (gzStatic.size > 200) gzStatic.clear();
        gzStatic.set(key, gzipSync(body, { level: 9 }));
      }
      return gzStatic.get(key);
    });
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
}

async function handle(req, res) {
  let url;
  try {
    url = new URL(req.url, 'http://localhost'); // 不用請求帶來的 Host，格式怪的 Host 也不會出錯
  } catch {
    // 網址無法解析（例如 //）：回 400，不帶任何內部訊息
    if (req.url.startsWith('/api/')) return sendJSON(req, res, 400, { error: '網址格式錯誤' });
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Bad request');
    return;
  }
  if (rateLimited(req, res, url)) return;
  const route = routes[url.pathname];
  if (!route) {
    if (url.pathname.startsWith('/api/')) return sendJSON(req, res, 404, { error: '沒有這個 API' });
    return serveStatic(url.pathname, req, res);
  }
  try {
    sendJSON(req, res, 200, await route(url.searchParams, req));
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    sendJSON(req, res, status, { error: e instanceof HttpError ? e.message : '伺服器錯誤' });
  }
}

// 任何沒預期到的錯誤只影響這一個請求：記錄下來、回 500，伺服器繼續服務其他人
const server = http.createServer((req, res) => {
  setSecurityHeaders(res);
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end();
  });
});
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));

// ---------- 優雅關閉 ----------
// Render 部署時送 SIGTERM（寬限 30 秒）：停止接受新連線、關掉閒置 keep-alive，讓進行中的請求處理完再結束。
// 超過 SHUTDOWN_TIMEOUT_MS 仍未結束就強制斷線並以 exit(1) 結束。重複訊號只處理一次。
const SHUTDOWN_TIMEOUT_MS = 10 * 1000;
let shuttingDown = false;
function shutdown(reason, code) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`收到 ${reason}，開始優雅關閉`);
  setTimeout(() => {
    console.error(`關閉逾時（${SHUTDOWN_TIMEOUT_MS / 1000} 秒），強制結束`);
    server.closeAllConnections();
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
  server.close(() => process.exit(code));
  server.closeIdleConnections();
}
process.on('SIGTERM', () => shutdown('SIGTERM', 0));
process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('uncaughtException', (e) => {
  console.error('uncaughtException', e);
  if (shuttingDown) process.exit(1); // 關閉途中又出錯：不再等待
  shutdown('uncaughtException', 1);
});

// 啟動時記錄 FinMind token 是否讀得到（只記有無、長度與名稱相近的變數名，絕不印出值），方便在 Render Logs 排查
function logFinmindTokenStatus() {
  const raw = process.env.FINMIND_TOKEN;
  const trimmed = (raw ?? '').trim();
  const similar = Object.keys(process.env).filter((k) => /fin[\s_-]*mind/i.test(k) && k !== 'FINMIND_TOKEN');
  const status = trimmed
    ? `已設定（長度 ${trimmed.length}${raw.length !== trimmed.length ? `，前後有 ${raw.length - trimmed.length} 個空白字元` : ''}）`
    : raw === undefined ? '未設定' : raw.length ? `有變數但只有 ${raw.length} 個空白字元` : '有變數但值是空的';
  console.log(`FinMind token：${status}${similar.length ? `；名稱相近的變數：${similar.join(', ')}` : ''}`);
}

server.listen(PORT, () => {
  console.log(`K線研究室 running at http://localhost:${PORT}`);
  logFinmindTokenStatus();
});
