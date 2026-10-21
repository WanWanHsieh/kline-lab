import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HttpError, normalizeSymbol, fetchQuotes, fetchHistory, fetchIntraday, fetchBars, fetchIndices, fetchIndexCharts, fetchIndexRange, search,
} from './lib/sources.js';
import { fetchFundamentals, fetchChips, fetchLongTerm } from './lib/fundamentals.js';
import { fetchNews } from './lib/news.js';
import { fetchProfile } from './lib/profile.js';
import { fetchOverview } from './lib/overview.js';
import { fetchSector } from './lib/sector.js';
import { fetchEvents } from './lib/events.js';
import { fetchEtf } from './lib/etf.js';
import { fetchMarket, fetchInstTotals } from './lib/market.js';
import { fetchDayTrade } from './lib/daytrade.js';
import { fetchHot, fetchHotToday } from './lib/hot.js';
import { fetchRevenueRank } from './lib/revrank.js';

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
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function sendJSON(res, status, body) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function requireSymbol(params) {
  const s = normalizeSymbol(params.get('symbol'));
  if (!s) throw new HttpError(400, '請提供有效的股票代號，例如 2330 或 AAPL');
  return s;
}

const routes = {
  '/healthz': async () => ({ ok: true }),
  // 前端登入用的 Supabase 設定。anon key 本來就是公開給瀏覽器用的，資料安全靠資料表的 RLS 權限
  '/api/config': async () => ({
    supabaseUrl: process.env.SUPABASE_URL || null,
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || null,
  }),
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
  '/api/hot': async () => fetchHot(),
  '/api/hot-today': async () => fetchHotToday(),
  '/api/revenue-rank': async () => fetchRevenueRank(),
  '/api/k5': async (p) => fetchDayTrade(requireSymbol(p)),
  '/api/bars': async (p) => fetchBars(requireSymbol(p), p.get('interval')),
  '/api/overview': async (p) => {
    const symbols = [...new Set((p.get('symbols') || '').split(',').map(normalizeSymbol).filter(Boolean))].slice(0, 50);
    if (!symbols.length) throw new HttpError(400, '請提供 symbols 參數');
    return fetchOverview(symbols);
  },
  '/api/indices': async () => ({ indices: await fetchIndices() }),
  '/api/index-charts': async (p) => ({ series: p.get('range') && p.get('range') !== '1d' ? await fetchIndexRange(p.get('range')) : await fetchIndexCharts() }),
  '/api/search': async (p) => ({ results: await search(p.get('q')) }),
};

// 靜態檔：每次都要求瀏覽器先問伺服器有沒有新版（no-cache + ETag）。
// 沒改的檔案回 304，不必重新下載；部署新版後手機也不會沿用舊的 CSS／JS。
async function serveStatic(pathname, req, res) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const info = await stat(file);
    const etag = `"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
    const headers = { 'Cache-Control': 'no-cache', ETag: etag };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers).end();
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, { ...headers, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const route = routes[url.pathname];
  if (!route) {
    if (url.pathname.startsWith('/api/')) return sendJSON(res, 404, { error: '沒有這個 API' });
    return serveStatic(url.pathname, req, res);
  }
  try {
    sendJSON(res, 200, await route(url.searchParams));
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    sendJSON(res, status, { error: e instanceof HttpError ? e.message : '伺服器錯誤' });
  }
});

server.listen(PORT, () => {
  console.log(`K線研究室 running at http://localhost:${PORT}`);
});
