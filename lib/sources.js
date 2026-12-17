// 上游資料來源：證交所基本市況報導 (MIS) 與 Yahoo Finance。
// 所有輸出都正規化成同一種格式，數值缺漏一律為 null（JSON 無法表示 NaN）。

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
const MIS = 'https://mis.twse.com.tw/stock/api';
const YAHOO = 'https://query1.finance.yahoo.com';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- 快取：同一 key 在 TTL 內共用同一個 Promise，也順便合併同時發出的請求 ----------
const cache = new Map();
export const CACHE_MAX = 2000;
export const cacheSize = () => cache.size;
// ttlOf（選用）：fn 成功後依結果決定實際 TTL（例如降級結果只快取較短時間）；不傳則行為與原本相同
export function cached(key, ttlMs, fn, { ttlOf } = {}) {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.exp > now) return hit.promise;
  const promise = fn();
  cache.delete(key); // 先刪再放：讓這個 key 排到 Map 最後面（插入順序＝新舊順序）
  cache.set(key, { exp: now + ttlMs, promise });
  promise.catch(() => cache.delete(key));
  if (ttlOf) {
    promise.then((v) => {
      const e = cache.get(key);
      if (e && e.promise === promise) e.exp = Date.now() + ttlOf(v);
    }, () => {});
  }
  if (cache.size > CACHE_MAX) {
    for (const [k, v] of cache) if (v.exp <= now) cache.delete(k);
    // 清完過期的還是超過上限（大量不同代號）：依插入順序刪最舊的，Map 大小有硬上限
    for (const k of cache.keys()) {
      if (cache.size <= CACHE_MAX) break;
      cache.delete(k);
    }
  }
  return promise;
}

// 證交所網站（www.twse.com.tw）查詢太頻繁時會把請求導走；被導走後 10 分鐘內不再查，避免越查封越久
let twseBlockedUntil = 0;
export async function getText(url, { method = 'GET', body, headers = {}, timeout = 8000 } = {}) {
  const host = new URL(url).host;
  if (host === 'www.twse.com.tw' && Date.now() < twseBlockedUntil) {
    throw new HttpError(503, `證交所網站暫時限制查詢，約 ${Math.ceil((twseBlockedUntil - Date.now()) / 60000)} 分鐘後自動重試`);
  }
  let res;
  try {
    res = await fetch(url, {
      method,
      body,
      headers: { 'User-Agent': UA, Accept: 'application/json,text/html,text/plain,*/*', ...headers },
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    throw new HttpError(504, `無法連線到資料來源（${new URL(url).host}）`);
  }
  if (res.status === 404) throw new HttpError(404, '查無此代號');
  if (res.status >= 300 && res.status < 400 && host === 'www.twse.com.tw') {
    twseBlockedUntil = Date.now() + 10 * 60 * 1000;
    throw Object.assign(new HttpError(503, `證交所網站暫時限制查詢（${res.status} → ${res.headers.get('location') || '未提供轉址'}），10 分鐘後自動重試`), { upstream: res.status });
  }
  if (!res.ok) {
    // FinMind 失敗時把它回的訊息（例如額度用完、token 無效）記到伺服器 log，方便排查；只記回應內容前 200 字，不含我們送出的 token
    if (host === 'api.finmindtrade.com') {
      const snippet = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      console.error(`FinMind 回應 ${res.status}：${snippet || '（無內容）'}`);
    }
    throw Object.assign(new HttpError(502, `資料來源（${host}）回應 ${res.status}`), { upstream: res.status });
  }
  return res.text();
}

export async function getJSON(url, opts) {
  const text = await getText(url, opts);
  try {
    return JSON.parse(text.trim());
  } catch {
    throw new HttpError(502, '資料來源格式錯誤');
  }
}

// ---------- 小工具 ----------
export const isTwCode = (s) => /^\d{4,6}[A-Z]?$/.test(s);

const num = (s) => {
  if (s == null || s === '' || s === '-') return null;
  const n = parseFloat(String(s).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

const ymd = (s) => (s && /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null);

// 把使用者輸入轉成內部代號：台股用純代號（2330），其他用 Yahoo 代號（AAPL、7203.T）
export function normalizeSymbol(raw) {
  const s = String(raw || '').trim().toUpperCase();
  const tw = s.match(/^(\d{4,6}[A-Z]?)(?:\.TWO?)?$/);
  if (tw) return tw[1];
  if (/^[A-Z0-9^.\-=]{1,15}$/.test(s)) return s;
  return null;
}

function taipeiParts(date = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
    }).formatToParts(date).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: +p.hour * 60 + +p.minute, weekday: p.weekday };
}

// 台股一般交易時段 09:00–13:30；資料日期不是今天就視為休市（國定假日）
export function twMarketState(dataDate, now = new Date()) {
  const t = taipeiParts(now);
  if (t.weekday === 'Sat' || t.weekday === 'Sun') return 'closed';
  if (t.minutes >= 8 * 60 + 30 && t.minutes < 9 * 60) return 'pre';
  if (t.minutes >= 9 * 60 && t.minutes < 13 * 60 + 30) return dataDate === t.date ? 'open' : 'closed';
  return 'closed';
}

// ---------- 證交所 MIS ----------
const twExchange = new Map(); // 代號 -> 'tse' | 'otc'，用來組 Yahoo 代號

function levels(prices, vols) {
  if (!prices) return [];
  const ps = prices.split('_').filter(Boolean);
  const vs = (vols || '').split('_');
  return ps
    .map((p, i) => ({ price: num(p), volume: num(vs[i]) }))
    .filter((l) => l.price != null && l.price > 0);
}

export function normalizeMis(m, now = new Date()) {
  const isIndex = m.it === 't';
  const bids = levels(m.b, m.g);
  const asks = levels(m.a, m.f);
  const prevClose = num(m.y);
  // z 是「這一筆」成交價，該快照沒有成交時會是 "-"，依序退回其他欄位
  const price = num(m.z) ?? num(m.trade?.z) ?? num(m.pz) ?? bids[0]?.price ?? asks[0]?.price ?? prevClose;
  const change = price != null && prevClose != null ? price - prevClose : null;
  const date = ymd(m.d);
  return {
    symbol: m.c,
    code: m.c,
    name: m.n,
    fullName: m.nf || m.n,
    market: 'TW',
    exchange: isIndex ? '指數' : m.ex === 'otc' ? '上櫃' : '上市',
    yahooSymbol: `${m.c}.${m.ex === 'otc' ? 'TWO' : 'TW'}`,
    currency: 'TWD',
    price,
    prevClose,
    open: num(m.o),
    high: num(m.h),
    low: num(m.l),
    volume: isIndex ? null : num(m.v),
    volumeUnit: isIndex ? null : '張',
    change,
    changePct: change != null && prevClose ? change / prevClose : null,
    limitUp: num(m.u),
    limitDown: num(m.w),
    bids,
    asks,
    date,
    time: m.t || null,
    ts: num(m.tlong),
    marketState: twMarketState(date, now),
    source: 'TWSE',
  };
}

export async function misQuotes(exCh) {
  const url = `${MIS}/getStockInfo.jsp?ex_ch=${exCh.join('|')}&json=1&delay=0&_=${Date.now()}`;
  const j = await getJSON(url);
  return (j.msgArray || []).filter((m) => m.c);
}

export async function fetchTwQuotes(codes) {
  const out = new Map();
  for (let i = 0; i < codes.length; i += 20) {
    const chunk = codes.slice(i, i + 20);
    // 不確定上市或上櫃時兩邊都問，MIS 只會回傳存在的那一邊
    const exCh = chunk.flatMap((c) => {
      const ex = twExchange.get(c);
      return ex ? [`${ex}_${c}.tw`] : [`tse_${c}.tw`, `otc_${c}.tw`];
    });
    const rows = await cached(`mis:${exCh.join('|')}`, 4000, () => misQuotes(exCh));
    for (const m of rows) {
      twExchange.set(m.c, m.ex);
      out.set(m.c, normalizeMis(m));
    }
  }
  return out;
}

// 證交所的指數查詢偶爾逾時：重試一次，仍失敗就回傳上一次成功的資料（標記 stale），沒有才報錯
let lastIndices = null;
export async function fetchIndices() {
  const load = async () => {
    try {
      return await misQuotes(['tse_t00.tw', 'otc_o00.tw']);
    } catch {
      return misQuotes(['tse_t00.tw', 'otc_o00.tw']);
    }
  };
  // 台指期（日盤／夜盤）、小那斯達克期貨抓不到時不影響指數
  const fut = fetchFutures().catch(() => []);
  const nq = fetchNasdaqFut().then((q) => [q]).catch(() => []);
  let idx;
  try {
    const rows = await cached('mis:indices', 4000, load);
    lastIndices = rows.map((m) => {
      const q = normalizeMis(m);
      q.name = m.c === 't00' ? '加權指數' : '櫃買指數';
      return q;
    });
    idx = lastIndices;
  } catch (e) {
    // 證交所連不上：改用 Yahoo 台股網站的即時分鐘資料；也失敗才回傳上一次的資料（標記 stale）
    try {
      idx = await cached('yh:indices', 15 * 1000, () => Promise.all(TW_INDEX.map(indexFromYahoo)));
    } catch {
      if (!lastIndices) throw e;
      idx = lastIndices.map((q) => ({ ...q, stale: true }));
    }
  }
  return [...idx, ...await fut, ...await nq];
}

// 小那斯達克期貨（E-mini 那斯達克 100，CME 近月連續，Yahoo NQ=F），幾乎 24 小時交易，漲跌以前一日結算價為基準
export function parseYahooFut(meta, name) {
  const price = meta?.regularMarketPrice, prev = meta?.chartPreviousClose ?? meta?.previousClose;
  if (!Number.isFinite(price)) return null;
  const t = meta.regularMarketTime ? new Date((meta.regularMarketTime + 8 * 3600) * 1000).toISOString() : '';
  const change = Number.isFinite(prev) ? price - prev : null;
  return {
    code: meta.symbol, name, exchange: '海外期貨', contract: meta.shortName || meta.symbol, price, prevClose: prev ?? null,
    high: meta.regularMarketDayHigh ?? null, low: meta.regularMarketDayLow ?? null,
    change, changePct: change != null && prev ? change / prev : null, date: t.slice(0, 10), time: t.slice(11, 19),
  };
}
function fetchNasdaqFut() {
  return cached('yh:nq', 15 * 1000, async () => {
    const q = parseYahooFut((await yahooChart('NQ=F', '1d', '5m')).meta, '小那斯達克期');
    if (!q) throw new HttpError(502, '小那斯達克期貨暫時抓不到');
    return q;
  });
}

const TW_INDEX = [{ ysym: '^TWII', code: 't00', name: '加權指數' }, { ysym: '^TWOII', code: 'o00', name: '櫃買指數' }];
async function indexFromYahoo({ ysym, code, name }) {
  const q = quoteFromMinutes(code, await twMinutes(ysym), { name, exchange: '指數' });
  if (!q) throw new HttpError(502, '沒有指數分鐘資料');
  return { ...q, yahooSymbol: ysym, volume: null, volumeUnit: null };
}
// 指數走勢圖的備援：Yahoo 台股的 1 分 K 收盤
// 證交所連不上時的備援（Yahoo）：volume 和證交所一樣是每分鐘成交金額（百萬元）→ 換成億元
const indexMinutes = (ysym) => twMinutes(ysym).then((l) => l.minutes.map((m) => ({ time: m.time, price: m.close, vol: Number.isFinite(m.volume) ? m.volume / 100 : null })));

// 期交所報價：取台指期近月合約。夜盤還沒開（或剛重置）時沒有成交價，就不顯示
export function parseTaifex(list, night) {
  const r = (list || []).find((x) => /^TXF[A-Z]\d-[FM]$/.test(x.SymbolID));
  const price = parseFloat(r?.CLastPrice), ref = parseFloat(r?.CRefPrice);
  if (!Number.isFinite(price)) return null;
  const change = Number.isFinite(ref) ? price - ref : null;
  const d = r.CDate || '', t = r.CTime || '';
  return {
    symbol: night ? 'TXF-N' : 'TXF', name: night ? '台指期夜盤' : '台指期', market: 'TW', exchange: '期貨',
    price, prevClose: Number.isFinite(ref) ? ref : null, change, high: parseFloat(r.CHighPrice) || null, low: parseFloat(r.CLowPrice) || null, changePct: change != null && ref ? change / ref : null,
    id: r.SymbolID, contract: r.DispCName, date: d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : null,
    time: t.length === 6 ? `${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4)}` : null, source: 'TAIFEX',
  };
}

// ---------- 大盤與台指期當日走勢（1 分鐘） ----------
// 時間用「把台北時間當成 UTC」的秒數，前端以 UTC 顯示時:分；夜盤跨過午夜時加一天
const twClock = (date8, hhmmss, addDay = 0) => Date.UTC(+date8.slice(0, 4), +date8.slice(4, 6) - 1, +date8.slice(6, 8) + addDay, +hhmmss.slice(0, 2), +hhmmss.slice(2, 4)) / 1000;

export function parseMisOhlc(j) {
  const date = String(j?.staticObj?.key || '').split('_')[1] || '';
  if (date.length !== 8) return [];
  // s：這一分鐘的成交金額（百萬元）→ 換成億元
  return (j.ohlcArray || []).map((x) => ({ time: twClock(date, String(x.ts)), price: parseFloat(x.c), vol: Number.isFinite(+x.s) ? +x.s / 100 : null }))
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.price));
}

export function parseTaifexTicks(d) {
  const date = String(d?.Quote?.CDate || '');
  const ci = (d?.Field || []).indexOf('C'), vi = (d?.Field || []).indexOf('V');
  if (date.length !== 8 || ci < 0) return [];
  let add = 0, prev = -1;
  return (d.Ticks || []).map((t) => {
    const hm = +String(t[0]).slice(0, 4);
    if (prev >= 0 && hm < prev) add = 1;
    prev = hm;
    return { time: twClock(date, String(t[0]), add), price: parseFloat(t[ci]), vol: vi >= 0 && Number.isFinite(+t[vi]) ? +t[vi] : null }; // 成交口數
  }).filter((p) => Number.isFinite(p.price));
}

const TAIFEX_HEADERS = { 'Content-Type': 'application/json', Referer: 'https://mis.taifex.com.tw/futures/' };
export function dedupePoints(points) {
  const m = new Map();
  for (const p of points || []) m.set(p.time, p);
  return [...m.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
}

// 近 1／3／6 個月用日線、1／2／3 年用週線（Yahoo 台股網站）：加權、櫃買、台指期近月（連續月）
// 台指期日線只有約半年，一年以上改用週線才有完整資料
const RANGE_DAYS = { '5d': ['30m', 5], '1mo': ['d', 22], '3mo': ['d', 66], '6mo': ['d', 130], '1y': ['w', 52], '2y': ['w', 104], '3y': ['w', 156] };
export function parseTwDaily(chart, n) {
  const off = chart?.meta?.gmtoffset ?? 28800, q = chart?.indicators?.quote?.[0] ?? {};
  const pts = (chart?.timestamp || []).map((ts, i) => ({ time: new Date((ts + off) * 1000).toISOString().slice(0, 10), price: q.close?.[i], open: q.open?.[i], high: q.high?.[i], low: q.low?.[i] }))
    .filter((p) => Number.isFinite(p.price));
  return dedupePoints(pts).slice(-(n + 1)); // 多留一天當起點
}
// 小那斯達克期貨的日線／週線（Yahoo），格式同 parseTwDaily：多留一根當起點
const NQ_RANGE = { '1mo': ['3mo', '1d'], '3mo': ['6mo', '1d'], '6mo': ['1y', '1d'], '1y': ['2y', '1wk'], '2y': ['5y', '1wk'], '3y': ['5y', '1wk'] };
async function nasdaqDaily(range, n) {
  const [yr, iv] = NQ_RANGE[range];
  const r = await yahooChart('NQ=F', yr, iv);
  const off = r.meta?.gmtoffset ?? 0, q = r.indicators?.quote?.[0] ?? {};
  const pts = (r.timestamp || []).map((ts, i) => ({ time: isoDateAt(ts, off), price: q.close?.[i], open: q.open?.[i], high: q.high?.[i], low: q.low?.[i] }))
    .filter((p) => Number.isFinite(p.price));
  return dedupePoints(pts).slice(-(n + 1));
}

// 小那斯達克期貨當日走勢（Yahoo 2 分線；時間換成台北時間當 UTC 的秒數，和其他走勢圖一致）
export function parseYahooMinutes(r) {
  const q = r?.indicators?.quote?.[0] ?? {};
  return (r?.timestamp || []).map((ts, i) => ({ time: ts + 8 * 3600, price: q.close?.[i], vol: Number.isFinite(q.volume?.[i]) ? q.volume[i] : null })).filter((p) => Number.isFinite(p.price));
}

// 只留目前這個交易時段：CME 每天結算後休市 1 小時，台北時間 06:00 或 07:00（看美國是否夏令時間）重新開盤。
// 取最後一次「40 分鐘以上空檔、而且在台北 06:00～07:59 恢復」之後的點，走勢圖才會和「比前一時段結算價」的漲跌一致。
// Yahoo 的「一天」是從台北 13:00 起算，而且盤中偶爾整段缺資料，所以不能只看空檔長短
export function currentSession(points, gapSec = 40 * 60) {
  for (let i = points.length - 1; i > 0; i--) {
    const h = new Date(points[i].time * 1000).getUTCHours(); // time 是台北時間當 UTC
    if (points[i].time - points[i - 1].time >= gapSec && (h === 6 || h === 7)) return points.slice(i);
  }
  return points;
}

// 近 1 週：30 分線（time 是台北時間當 UTC 的秒數，和當日走勢一樣），只留最後 days 個交易日，前面多留一點當起點。
// 台股指數的 volume 是成交金額（百萬元）→ 換成億元；期貨是口數
export function parseIntraday30(r, days, volScale = 1, tz = null) {
  const off = tz ?? r?.meta?.gmtoffset ?? 28800, q = r?.indicators?.quote?.[0] ?? {};
  const pts = dedupePoints((r?.timestamp || []).map((ts, i) => ({
    time: ts + off, price: q.close?.[i], open: q.open?.[i], high: q.high?.[i], low: q.low?.[i],
    vol: Number.isFinite(q.volume?.[i]) ? q.volume[i] / volScale : null,
  })).filter((p) => Number.isFinite(p.price)));
  const day = (p) => new Date(p.time * 1000).toISOString().slice(0, 10);
  const keep = [...new Set(pts.map(day))].slice(-days);
  const i = pts.findIndex((p) => keep.includes(day(p)));
  return i < 0 ? [] : pts.slice(Math.max(0, i - 1));
}

export function fetchIndexRange(range) {
  if (!Object.hasOwn(RANGE_DAYS, range)) throw new HttpError(400, '不支援的期間'); // 避免 constructor、__proto__ 等原型鏈屬性通過
  const [period, n] = RANGE_DAYS[range];
  return cached(`charts:index:${range}`, 10 * 60 * 1000, async () => {
    const jobs = [{ key: 't00', name: '加權指數', ysym: '^TWII' }, { key: 'o00', name: '櫃買指數', ysym: '^TWOII' }, { key: 'NQ', name: '小那斯達克期（近月連續）', ysym: 'NQ=F', us: true }];
    const res = await Promise.allSettled(jobs.map(async (j) => {
      if (range === '5d') {
        if (j.us) return parseIntraday30(await yahooChart('NQ=F', '5d', '30m'), n, 1, 8 * 3600) // 美國期貨也換成台北時間;
        const arr = await getJSON(`https://tw.stock.yahoo.com/_td-stock/api/resource/FinanceChartService.ApacLibraCharts;autoRefresh=1;symbols=%5B%22${encodeURIComponent(j.ysym)}%22%5D;period=30m`, { timeout: 10000 });
        return parseIntraday30(Array.isArray(arr) ? arr[0]?.chart : null, n, 100);
      }
      if (j.us) return nasdaqDaily(range, n);
      const url = `https://tw.stock.yahoo.com/_td-stock/api/resource/FinanceChartService.ApacLibraCharts;autoRefresh=1;symbols=%5B%22${encodeURIComponent(j.ysym)}%22%5D;period=${period};type=${period}`;
      const arr = await getJSON(url, { timeout: 10000 });
      return parseTwDaily(Array.isArray(arr) ? arr[0]?.chart : null, n);
    }));
    return jobs.map((j, i) => {
      const pts = res[i].value || [];
      const first = pts[0], last = pts.at(-1), body = pts.slice(1);
      return {
        key: j.key, name: j.name, range, volUnit: j.us ? '口' : '億', prevClose: first?.price ?? null, price: last?.price ?? null,
        change: first && last ? last.price - first.price : null, changePct: first && last && first.price ? last.price / first.price - 1 : null,
        high: body.length ? Math.max(...body.map((p) => p.high ?? p.price)) : null, low: body.length ? Math.min(...body.map((p) => p.low ?? p.price)) : null,
        from: first?.time ?? null, points: body.map(({ time, price, open, high, low, vol }) => ({ time, price, open: open ?? null, high: high ?? null, low: low ?? null, ...(vol != null ? { vol } : {}) })),
        error: res[i].status === 'rejected' ? res[i].reason.message : undefined,
      };
    }).filter((x) => x.points.length);
  });
}

// 夜盤還沒開（下午 3 點前）時，期交所已清空上一場夜盤的資料；改從 Yahoo「台指期近一」的分 K 取出上一場夜盤
// （15:00～隔天 05:00）。minutes 的 time 是每分鐘開始，這裡加 60 秒，和期交所一樣標在每分鐘結束
export function lastNightSession(minutes) {
  const night = (minutes || []).map((m) => ({ time: m.time + 60, price: m.close, op: m.open, hi: m.high, lo: m.low, vol: Number.isFinite(m.volume) ? m.volume : null }))
    .filter((p) => { const d = new Date(p.time * 1000), h = d.getUTCHours(); return h >= 15 || h < 5 || (h === 5 && d.getUTCMinutes() === 0); });
  // 從清晨（05:00 以前）跳到下午 3 點以後，就是新的一場；只留最後一場
  const hour = (p) => new Date(p.time * 1000).getUTCHours();
  let start = 0;
  for (let i = 1; i < night.length; i++) if (hour(night[i]) >= 15 && hour(night[i - 1]) < 15) start = i;
  return night.slice(start);
}
async function closedNight() {
  const l = await twMinutes('WTX&');
  const points = lastNightSession(l.minutes);
  if (!points.length) throw new Error('沒有上一場夜盤資料');
  const last = points.at(-1).price, ref = l.prevClose;
  const end = new Date(points.at(-1).time * 1000);
  return {
    points: points.map(({ op: _o, hi: _h, lo: _l, ...p }) => p),
    q: {
      price: last, prevClose: ref, change: ref ? last - ref : null, changePct: ref ? last / ref - 1 : null,
      high: Math.max(...points.map((p) => p.hi ?? p.price)), low: Math.min(...points.map((p) => p.lo ?? p.price)),
      closedAt: `${end.getUTCMonth() + 1}/${end.getUTCDate()} ${String(end.getUTCHours()).padStart(2, '0')}:${String(end.getUTCMinutes()).padStart(2, '0')}`,
    },
  };
}

// 期交所 1 分線的完整 K 棒（期交所標的是每分鐘結束的時間，這裡換成每分鐘開始，和 Yahoo 分 K 一致）
export function parseTaifexBars(d) {
  const f = d?.Field || [], date = String(d?.Quote?.CDate || '');
  const at = (k) => f.indexOf(k);
  if (date.length !== 8 || at('C') < 0) return [];
  let add = 0, prev = -1;
  return (d.Ticks || []).map((t) => {
    const hm = +String(t[0]).slice(0, 4);
    if (prev >= 0 && hm < prev) add = 1;
    prev = hm;
    return { time: twClock(date, String(t[0]), add) - 60, open: +t[at('O')], high: +t[at('H')], low: +t[at('L')], close: +t[at('C')], volume: +t[at('V')] || 0 };
  }).filter((b) => [b.open, b.high, b.low, b.close].every(Number.isFinite));
}

// 大盤 K 線（放大圖用）：當日的 5 分 K。加權、櫃買的量是成交金額（億元），期貨是口數
const CANDLE_KEYS = ['t00', 'o00', 'NQ', 'TXF-N'];
export function fetchIndexCandles(key) {
  if (!CANDLE_KEYS.includes(key)) throw new HttpError(400, '不支援的指數');
  return cached(`candles:${key}`, 30000, async () => {
    let mins;
    if (key === 't00' || key === 'o00') {
      mins = (await twMinutes(key === 't00' ? '^TWII' : '^TWOII')).minutes.map((m) => ({ ...m, volume: (m.volume || 0) / 100 }));
    } else if (key === 'NQ') {
      const r = await yahooChart('NQ=F', '2d', '2m'), q = r.indicators?.quote?.[0] ?? {};
      const all = (r.timestamp || []).map((ts, i) => ({ time: ts + 8 * 3600, price: q.close?.[i], open: q.open?.[i], high: q.high?.[i], low: q.low?.[i], close: q.close?.[i], volume: q.volume?.[i] || 0 }))
        .filter((b) => [b.open, b.high, b.low, b.close].every(Number.isFinite));
      mins = currentSession(all);
    } else {
      const night = (await fetchFutures().catch(() => [])).find((q) => q.symbol === 'TXF-N');
      if (night) {
        const j = await getJSON('https://mis.taifex.com.tw/futures/api/getChartData1M', { method: 'POST', headers: TAIFEX_HEADERS, body: JSON.stringify({ SymbolID: night.id }) });
        mins = parseTaifexBars(j.RtData);
      } else {
        // 夜盤還沒開：上一場夜盤（Yahoo 台指期近一）
        mins = lastNightSession((await twMinutes('WTX&')).minutes).map((p) => ({ time: p.time - 60, open: p.op, high: p.hi, low: p.lo, close: p.price, volume: p.vol || 0 }));
      }
    }
    // 依「整 5 分鐘」分組（台北時間當 UTC 的秒數，開盤 09:00、15:00 都對得齊）
    return { key, candles: aggregateMinutes(mins, 5, 0).map(({ time, open, high, low, close, volume }) => ({ time, open, high, low, close, vol: volume })) };
  });
}

export function fetchIndexCharts() {
  return cached('charts:index', 30000, async () => {
    const [idx, fut, nq] = await Promise.all([fetchIndices().catch(() => []), fetchFutures().catch(() => []), fetchNasdaqFut().catch(() => null)]);
    const quote = (sym) => [...idx, ...fut].find((q) => q.symbol === sym);
    const jobs = [
      { key: 't00', name: '加權指數', q: quote('t00'), load: () => getJSON('https://mis.twse.com.tw/stock/data/mis_ohlc_TSE.txt').then(parseMisOhlc).catch(() => indexMinutes('^TWII')) },
      { key: 'o00', name: '櫃買指數', q: quote('o00'), load: () => getJSON('https://mis.twse.com.tw/stock/data/mis_ohlc_OTC.txt').then(parseMisOhlc).catch(() => indexMinutes('^TWOII')) },
      // 高低點用走勢圖本身（目前交易時段）算，Yahoo 給的日高低是從台北 13:00 起算；2 分線比 5 分線完整（5 分線常整段缺資料）
      { key: 'NQ', name: '小那斯達克期', q: nq && { ...nq, high: null, low: null }, load: () => yahooChart('NQ=F', '2d', '2m').then((r) => currentSession(parseYahooMinutes(r))) },
      ...fut.filter((q) => q.symbol !== 'TXF').map((q) => ({
        key: q.symbol, name: q.name, q,
        load: () => getJSON('https://mis.taifex.com.tw/futures/api/getChartData1M', { method: 'POST', headers: TAIFEX_HEADERS, body: JSON.stringify({ SymbolID: q.id }) }).then((j) => parseTaifexTicks(j.RtData)),
      })),
    ];
    // 夜盤還沒開：顯示上一場夜盤，標「已收盤」
    if (!fut.some((q) => q.symbol === 'TXF-N')) {
      const c = await closedNight().catch(() => null);
      if (c) jobs.push({ key: 'TXF-N', name: `台指期夜盤（已收盤 ${c.q.closedAt}）`, q: c.q, load: async () => c.points });
    }
    const res = await Promise.allSettled(jobs.map((j) => j.load()));
    return jobs.map((j, i) => ({
      key: j.key, name: j.name, volUnit: j.key === 't00' || j.key === 'o00' ? '億' : '口', prevClose: j.q?.prevClose ?? null, price: j.q?.price ?? null, change: j.q?.change ?? null, changePct: j.q?.changePct ?? null, high: j.q?.high ?? null, low: j.q?.low ?? null,
      points: dedupePoints(res[i].value || []), error: res[i].status === 'rejected' ? res[i].reason.message : undefined,
    }));
  });
}

function fetchFutures() {
  const one = (m) => getJSON('https://mis.taifex.com.tw/futures/api/getQuoteList', {
    method: 'POST',
    headers: TAIFEX_HEADERS,
    body: JSON.stringify({ MarketType: m, SymbolType: 'F', KindID: '1', CID: 'TXF', ExpireMonth: '', RowSize: '全部', PageNo: '', SortColumn: '', AscDesc: 'A' }),
  }).then((j) => parseTaifex(j.RtData?.QuoteList, m === '1'));
  return cached('taifex:txf', 5000, async () => {
    const [day, night] = await Promise.allSettled([one('0'), one('1')]);
    return [day, night].map((x) => x.value).filter(Boolean);
  });
}

// 台股代號屬於上市 (tse) 還是上櫃 (otc)
export async function twExchangeOf(code) {
  if (!twExchange.has(code)) {
    try { await fetchTwQuotes([code]); } catch { /* 證交所連不上時改查股票清單 */ }
    if (!twExchange.has(code)) {
      const info = (await twStockList().catch(() => [])).find((x) => x.symbol === code);
      if (info) twExchange.set(code, info.exchange === '上櫃' ? 'otc' : 'tse');
    }
    if (!twExchange.has(code)) throw new HttpError(404, `查無代號 ${code}`);
  }
  return twExchange.get(code);
}

async function yahooSymbolFor(symbol) {
  if (!isTwCode(symbol)) return symbol;
  return `${symbol}.${(await twExchangeOf(symbol)) === 'otc' ? 'TWO' : 'TW'}`;
}

// ---------- Yahoo Finance ----------
async function yahooChart(ysym, range, interval) {
  const url = `${YAHOO}/v8/finance/chart/${encodeURIComponent(ysym)}?range=${range}&interval=${interval}&includePrePost=false`;
  const j = await getJSON(url);
  const r = j?.chart?.result?.[0];
  if (!r) throw new HttpError(404, j?.chart?.error?.description || `查無代號 ${ysym}`);
  return r;
}

const isoDateAt = (tsSec, offsetSec) => new Date((tsSec + offsetSec) * 1000).toISOString().slice(0, 10);

// period：週 K、月 K 的最後一根是「這週／這個月」，meta 的最後成交在這根開始之後就算同一根
// fill：日期 → 收盤（數字）或整根 K 棒 {open, high, low, close, volume(已換算單位)}，用來補 Yahoo 空值的日子
export function parseDaily(r, { lotSize = 1, period = false, fill = null } = {}) {
  const off = r.meta?.gmtoffset ?? 0;
  const q = r.indicators?.quote?.[0] ?? {};
  const byDate = new Map();
  const ts0 = r.timestamp || [];
  ts0.forEach((ts, i) => {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i];
    let c = q.close?.[i];
    // Yahoo 偶爾最新一天只有開高低與量、收盤是空的；若 meta 的最後成交也是同一天，就用它當收盤
    if (c == null && i === ts0.length - 1 && r.meta?.regularMarketPrice != null && r.meta.regularMarketTime
      && (period ? r.meta.regularMarketTime >= ts : isoDateAt(r.meta.regularMarketTime, off) === isoDateAt(ts, off))) c = r.meta.regularMarketPrice;
    const f = c == null ? fill?.get(isoDateAt(ts, off)) : null;
    if (f != null && typeof f === 'object') {
      if (o == null || h == null || l == null) { byDate.set(isoDateAt(ts, off), { time: isoDateAt(ts, off), ...f }); return; }
      c = f.close;
    } else if (f != null) c = f;
    if ([o, h, l, c].some((v) => v == null)) return;
    const v = q.volume?.[i] ?? 0;
    byDate.set(isoDateAt(ts, off), {
      time: isoDateAt(ts, off),
      open: +o.toFixed(4), high: +h.toFixed(4), low: +l.toFixed(4), close: +c.toFixed(4),
      volume: Math.round(v / lotSize),
    });
  });
  return [...byDate.values()].sort((a, b) => (a.time < b.time ? -1 : 1));
}

// FinMind 官方日成交（近 15 天），只用來補 Yahoo 缺的日子；成交量換算成張
function recentTwDaily(symbol) {
  return cached(`fm:px:${symbol}`, 60 * 60 * 1000, async () => {
    const start = new Date(Date.now() - 15 * 86400000).toISOString().slice(0, 10);
    const headers = process.env.FINMIND_TOKEN ? { Authorization: `Bearer ${process.env.FINMIND_TOKEN}` } : {};
    const j = await getJSON(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPrice&data_id=${encodeURIComponent(symbol)}&start_date=${start}`, { headers, timeout: 10000 });
    if (j.status !== 200) throw new HttpError(502, 'FinMind 日成交查詢失敗');
    return (j.data || []).filter((r) => r.close > 0).map((r) => ({ time: r.date, open: r.open, high: r.max, low: r.min, close: r.close, volume: Math.round(r.Trading_Volume / 1000) }));
  });
}

export async function fetchHistory(symbol, range = '2y') {
  const ysym = await yahooSymbolFor(symbol);
  const tw = isTwCode(symbol);
  return cached(`hist:${ysym}:${range}`, 10 * 60 * 1000, async () => {
    const r = await yahooChart(ysym, range, '1d');
    // Yahoo 的台股日 K 最近幾天常是空值（只有開高低、或整列都空）：台股用 FinMind 的官方日成交補，
    // 抓不到再用 5 分 K 彙整（5 分 K 的量不含集合競價，會略少）
    const off = r.meta?.gmtoffset ?? 0, q = r.indicators?.quote?.[0] ?? {}, ts = r.timestamp || [];
    const recent = Date.now() / 1000 - 10 * 86400, today = isoDateAt(Date.now() / 1000, off);
    const gaps = ts.filter((t, i) => t >= recent && q.close?.[i] == null && isoDateAt(t, off) !== today).map((t) => isoDateAt(t, off));
    let fill = null;
    if (gaps.length) {
      fill = new Map();
      if (tw) {
        try {
          for (const b of await recentTwDaily(symbol)) if (gaps.includes(b.time)) fill.set(b.time, b);
        } catch { /* 改用 5 分 K */ }
      }
      const left = gaps.filter((d) => !fill.has(d));
      if (left.length) {
        try {
          const k5 = await fetchK5(symbol);
          for (const d of left) {
            const day = k5.bars.filter((b) => b.day === d);
            if (day.length) fill.set(d, { open: day[0].open, high: Math.max(...day.map((b) => b.high)), low: Math.min(...day.map((b) => b.low)), close: day.at(-1).close, volume: day.reduce((a, b) => a + b.volume, 0) });
          }
        } catch { /* 補不到就照舊略過那幾天 */ }
      }
    }
    return {
      symbol,
      yahooSymbol: ysym,
      name: r.meta.longName || r.meta.shortName || symbol,
      currency: r.meta.currency,
      volumeUnit: tw ? '張' : '股',
      bars: parseDaily(r, { lotSize: tw ? 1000 : 1, fill }),
    };
  });
}

export async function fetchIntraday(symbol) {
  const ysym = await yahooSymbolFor(symbol);
  const tw = isTwCode(symbol);
  if (tw) {
    try {
      const live = await twMinutes(symbol);
      if (live.minutes.length) {
        return {
          symbol, prevClose: live.prevClose, session: live.session, volumeUnit: '張',
          points: live.minutes.map((m) => ({ time: m.time, price: m.close, volume: m.volume })),
        };
      }
    } catch { /* 即時來源失敗就用下面的 query1 */ }
  }
  return cached(`intra:${ysym}`, 20 * 1000, async () => {
    const r = await yahooChart(ysym, '1d', '1m');
    const off = r.meta.gmtoffset ?? 0;
    const q = r.indicators?.quote?.[0] ?? {};
    const points = [];
    (r.timestamp || []).forEach((ts, i) => {
      const c = q.close?.[i];
      if (c == null) return;
      // 加上時區位移，讓圖表（以 UTC 顯示）直接呈現交易所當地時間
      points.push({ time: ts + off, price: +c.toFixed(4), volume: Math.round((q.volume?.[i] ?? 0) / (tw ? 1000 : 1)) });
    });
    const reg = r.meta.currentTradingPeriod?.regular;
    return {
      symbol,
      prevClose: r.meta.chartPreviousClose ?? r.meta.previousClose ?? null,
      session: reg ? { start: reg.start + off, end: reg.end + off } : null,
      volumeUnit: tw ? '張' : '股',
      points,
    };
  });
}

// ---------- 台股當日即時分 K ----------
// query1 的台股盤中資料會延遲十幾分鐘以上；Yahoo 台股網站的 API 是即時的，但只有當天。
// 它的每一筆時間是「該分鐘的結束」（09:01 那筆含 09:00 的開盤成交），量的單位已是張。
// 回傳的時間一律改成「該分鐘的開始」，並加上時區位移（與其他盤中資料一致）
export function parseTwMinutes(chart) {
  const off = chart?.meta?.gmtoffset ?? 28800;
  const q = chart?.indicators?.quote?.[0] ?? {};
  const out = [];
  (chart?.timestamp || []).forEach((ts, i) => {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if ([o, h, l, c].some((v) => v == null)) return;
    const t = ts - 60 + off;
    out.push({ time: t, day: new Date(t * 1000).toISOString().slice(0, 10), open: o, high: h, low: l, close: c, volume: q.volume?.[i] ?? 0 });
  });
  const reg = chart?.meta?.currentTradingPeriod?.regular;
  return {
    prevClose: chart?.meta?.chartPreviousClose ?? chart?.meta?.previousClose ?? null,
    session: reg ? { start: reg.start + off, end: reg.end + off } : null,
    minutes: out,
  };
}

// 把 1 分 K 依「開盤起算每 n 分鐘」分組；session.start 是當天開盤（已加時區位移）
export function aggregateMinutes(minutes, n, sessionStart) {
  const out = [];
  for (const m of minutes) {
    const start = sessionStart ?? m.time - (m.time % 86400) + 9 * 3600;
    const t = start + Math.floor((m.time - start) / (n * 60)) * n * 60;
    const last = out.at(-1);
    if (last && last.time === t) {
      last.high = Math.max(last.high, m.high); last.low = Math.min(last.low, m.low);
      last.close = m.close; last.volume += m.volume;
    } else out.push({ time: t, day: m.day, open: m.open, high: m.high, low: m.low, close: m.close, volume: m.volume });
  }
  return out;
}

function twMinutes(symbol) {
  return cached(`twmin:${symbol}`, 15 * 1000, async () => {
    const ysym = await yahooSymbolFor(symbol);
    const url = `https://tw.stock.yahoo.com/_td-stock/api/resource/FinanceChartService.ApacLibraCharts;autoRefresh=1;symbols=%5B%22${encodeURIComponent(ysym)}%22%5D;type=tick`;
    const j = await getJSON(url, { timeout: 8000 });
    const chart = Array.isArray(j) ? j[0]?.chart : null;
    if (!chart) throw new HttpError(502, 'Yahoo 台股即時分 K 格式不符');
    return parseTwMinutes(chart);
  });
}

// 歷史分 K（query1）的「今天」換成即時資料彙整的版本；即時資料抓不到就照舊
async function withLiveToday(symbol, bars, n) {
  if (!isTwCode(symbol)) return bars;
  let live;
  try { live = await twMinutes(symbol); } catch { return bars; }
  if (!live.minutes.length) return bars;
  const day = live.minutes[0].day;
  return [...bars.filter((b) => b.day !== day), ...aggregateMinutes(live.minutes, n, live.session?.start)];
}

// 5 分 K：近 5 個交易日。時間同樣加上時區位移（圖表以 UTC 顯示即為當地時間）；
// 收盤前集合競價時段 Yahoo 會給空值，略過
export function parseK5(r, { lotSize = 1 } = {}) {
  const off = r.meta.gmtoffset ?? 0;
  const q = r.indicators?.quote?.[0] ?? {};
  const bars = [];
  (r.timestamp || []).forEach((ts, i) => {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if ([o, h, l, c].some((v) => v == null)) return;
    const t = ts + off;
    bars.push({ time: t, day: new Date(t * 1000).toISOString().slice(0, 10), open: +o.toFixed(4), high: +h.toFixed(4), low: +l.toFixed(4), close: +c.toFixed(4), volume: Math.round((q.volume?.[i] ?? 0) / lotSize) });
  });
  return bars;
}

export async function fetchK5(symbol) {
  const ysym = await yahooSymbolFor(symbol);
  const tw = isTwCode(symbol);
  return cached(`k5:${ysym}`, 15 * 1000, async () => {
    const r = await yahooChart(ysym, '5d', '5m');
    const reg = r.meta.currentTradingPeriod?.regular, off = r.meta.gmtoffset ?? 0;
    return {
      symbol, volumeUnit: tw ? '張' : '股',
      session: reg ? { start: reg.start + off, end: reg.end + off } : null,
      bars: await withLiveToday(symbol, parseK5(r, { lotSize: tw ? 1000 : 1 }), 5),
    };
  });
}

// 其他週期的 K 線：15 分、60 分（盤中，時間為秒）與週 K、月 K（時間為日期字串）
const BAR_RANGES = { '15m': '1mo', '60m': '6mo', '1wk': '10y', '1mo': 'max' };

// Yahoo 的週 K／月 K 常在最後多一列「最新一天」，跟同一週、同一個月的那列分開；把它併回去
const periodKey = (d, interval) => {
  if (interval === '1mo') return d.slice(0, 7);
  const t = new Date(`${d}T00:00:00Z`), dow = (t.getUTCDay() + 6) % 7; // 週一為一週的開始
  return new Date(t - dow * 86400000).toISOString().slice(0, 10);
};
export function mergeLastPeriod(bars, interval) {
  if (bars.length < 2) return bars;
  const a = bars.at(-2), b = bars.at(-1);
  if (periodKey(a.time, interval) !== periodKey(b.time, interval)) return bars;
  return [...bars.slice(0, -2), { time: a.time, open: a.open, high: Math.max(a.high, b.high), low: Math.min(a.low, b.low), close: b.close, volume: a.volume + b.volume }];
}
export async function fetchBars(symbol, interval) {
  if (!Object.hasOwn(BAR_RANGES, interval)) throw new HttpError(400, '不支援的 K 線週期'); // 避免原型鏈屬性通過
  const range = BAR_RANGES[interval];
  const ysym = await yahooSymbolFor(symbol);
  const lotSize = isTwCode(symbol) ? 1000 : 1;
  const intraday = interval.endsWith('m') && interval !== '1mo';
  return cached(`bars:${ysym}:${interval}`, intraday ? 30 * 1000 : 10 * 60 * 1000, async () => {
    const r = await yahooChart(ysym, range, interval);
    return {
      symbol, interval, volumeUnit: lotSize > 1 ? '張' : '股',
      bars: intraday ? await withLiveToday(symbol, parseK5(r, { lotSize }), parseInt(interval, 10)) : mergeLastPeriod(parseDaily(r, { lotSize, period: true }), interval),
    };
  });
}

function yahooMarketState(meta, now = Date.now() / 1000) {
  const reg = meta.currentTradingPeriod?.regular;
  if (!reg) return 'closed';
  const pre = meta.currentTradingPeriod?.pre;
  if (now >= reg.start && now < reg.end) return 'open';
  if (pre && now >= pre.start && now < pre.end) return 'pre';
  return 'closed';
}

export async function fetchYahooQuote(symbol) {
  return cached(`yq:${symbol}`, 5000, async () => {
    const r = await yahooChart(symbol, '1d', '1d');
    const m = r.meta;
    const q = r.indicators?.quote?.[0] ?? {};
    const price = m.regularMarketPrice ?? null;
    const prevClose = m.previousClose ?? m.chartPreviousClose ?? null;
    const change = price != null && prevClose != null ? price - prevClose : null;
    const off = m.gmtoffset ?? 0;
    const tw = /\.TWO?$/.test(symbol);
    return {
      symbol: tw ? symbol.replace(/\.TWO?$/, '') : symbol,
      code: m.symbol,
      name: m.shortName || m.longName || symbol,
      fullName: m.longName || m.shortName || symbol,
      market: tw ? 'TW' : 'INTL',
      exchange: m.fullExchangeName || m.exchangeName,
      yahooSymbol: m.symbol,
      currency: m.currency,
      price,
      prevClose,
      open: q.open?.[0] ?? null,
      high: m.regularMarketDayHigh ?? q.high?.[0] ?? null,
      low: m.regularMarketDayLow ?? q.low?.[0] ?? null,
      volume: m.regularMarketVolume != null ? Math.round(m.regularMarketVolume / (tw ? 1000 : 1)) : null,
      volumeUnit: tw ? '張' : '股',
      change,
      changePct: change != null && prevClose ? change / prevClose : null,
      limitUp: null,
      limitDown: null,
      bids: [],
      asks: [],
      date: m.regularMarketTime ? isoDateAt(m.regularMarketTime, off) : null,
      time: m.regularMarketTime ? new Date((m.regularMarketTime + off) * 1000).toISOString().slice(11, 19) : null,
      ts: m.regularMarketTime ? m.regularMarketTime * 1000 : null,
      marketState: yahooMarketState(m),
      source: 'Yahoo',
    };
  });
}

// 一次查多檔：台股走 MIS（有五檔），其他走 Yahoo；個別失敗不影響整批
export async function fetchQuotes(symbols) {
  const tw = symbols.filter(isTwCode);
  const other = symbols.filter((s) => !isTwCode(s));
  const results = new Map();

  if (tw.length) {
    try {
      const got = await fetchTwQuotes(tw);
      for (const c of tw) {
        if (got.has(c)) results.set(c, got.get(c));
      }
    } catch {
      // MIS 失敗時改用 Yahoo 補位（沒有五檔）
    }
    const missing = tw.filter((c) => !results.has(c));
    await Promise.all(missing.map(async (c) => {
      try {
        results.set(c, await twLiveQuote(c));
        return;
      } catch { /* 再退回 Yahoo 國際版（會延遲） */ }
      for (const suffix of ['TW', 'TWO']) {
        try {
          results.set(c, await fetchYahooQuote(`${c}.${suffix}`));
          return;
        } catch { /* 換下一個交易所 */ }
      }
      results.set(c, { symbol: c, error: `查無代號 ${c}` });
    }));
  }

  await Promise.all(other.map(async (s) => {
    try {
      results.set(s, await fetchYahooQuote(s));
    } catch (e) {
      results.set(s, { symbol: s, error: e.message });
    }
  }));

  // 證交所以外的來源是英文名稱：台股一律換成中文股票清單裡的名稱
  if (tw.some((c) => results.get(c) && results.get(c).source !== 'TWSE' && !results.get(c).error)) {
    const names = new Map((await twStockList().catch(() => [])).map((x) => [x.symbol, x.name]));
    for (const c of tw) {
      const q = results.get(c);
      if (q && !q.error && q.source !== 'TWSE' && names.has(c)) results.set(c, { ...q, name: names.get(c), fullName: names.get(c) });
    }
  }
  return symbols.map((s) => results.get(s));
}

// 證交所 MIS 連不上時的台股即時報價：用當天的 1 分 K 組出現價、開高低與成交量
export function quoteFromMinutes(code, live, info = null, now = new Date()) {
  const m = live?.minutes ?? [];
  if (!m.length) return null;
  const last = m.at(-1), prevClose = live.prevClose ?? null, price = last.close;
  const change = prevClose != null ? price - prevClose : null;
  const end = new Date((last.time + 60) * 1000).toISOString();
  return {
    symbol: code, code, name: info?.name ?? code, fullName: info?.name ?? code,
    market: 'TW', exchange: info?.exchange ?? '', yahooSymbol: null, currency: 'TWD',
    price, prevClose,
    open: m[0].open, high: Math.max(...m.map((x) => x.high)), low: Math.min(...m.map((x) => x.low)),
    volume: m.reduce((a, x) => a + x.volume, 0), volumeUnit: '張',
    change, changePct: change != null && prevClose ? change / prevClose : null,
    limitUp: null, limitDown: null, bids: [], asks: [],
    date: last.day, time: end.slice(11, 19), ts: (last.time + 60 - 28800) * 1000,
    marketState: twMarketState(last.day, now), source: 'Yahoo台股',
  };
}
async function twLiveQuote(code) {
  const [live, list] = await Promise.all([twMinutes(code), twStockList().catch(() => [])]);
  const q = quoteFromMinutes(code, live, list.find((x) => x.symbol === code));
  if (!q) throw new HttpError(502, '沒有即時分鐘資料');
  return q;
}

// ---------- 搜尋 ----------
export async function search(q) {
  q = String(q || '').trim();
  if (!q) return [];
  if (/^[A-Za-z][A-Za-z.\- ]*$/.test(q)) {
    return cached(`ysearch:${q.toLowerCase()}`, 3600 * 1000, async () => {
      const j = await getJSON(`${YAHOO}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0`);
      return (j.quotes || [])
        .filter((x) => ['EQUITY', 'ETF', 'INDEX'].includes(x.quoteType))
        .map((x) => {
          const tw = /\.TWO?$/.test(x.symbol);
          return {
            symbol: tw ? x.symbol.replace(/\.TWO?$/, '') : x.symbol,
            name: x.shortname || x.longname || x.symbol,
            exchange: x.exchDisp || x.exchange,
          };
        });
    });
  }
  // 台股：先在本機的上市櫃清單裡比對（快又穩定）；清單抓不到時才問證交所
  try {
    const list = await twStockList();
    if (list.length) return searchTwList(list, q);
  } catch { /* 改用證交所 */ }
  return misNameSearch(q);
}

// 只留一般股票（4 碼）與 ETF（00 開頭），排除權證等衍生商品
const isListedCode = (c) => /^\d{4}$/.test(c) || /^00\d{2,4}[A-Z]?$/.test(c);

// 證交所／櫃買公司基本資料的產業別代碼（已對照證交所 ISIN 清單的產業別名稱）
const INDUSTRY = {
  '01': '水泥工業', '02': '食品工業', '03': '塑膠工業', '04': '紡織纖維', '05': '電機機械', '06': '電器電纜',
  '08': '玻璃陶瓷', '09': '造紙工業', '10': '鋼鐵工業', '11': '橡膠工業', '12': '汽車工業', '14': '建材營造業',
  '15': '航運業', '16': '觀光餐旅', '17': '金融保險業', '18': '貿易百貨業', '20': '其他業', '21': '化學工業',
  '22': '生技醫療業', '23': '油電燃氣業', '24': '半導體業', '25': '電腦及週邊設備業', '26': '光電業', '27': '通信網路業',
  '28': '電子零組件業', '29': '電子通路業', '30': '資訊服務業', '31': '其他電子業', '32': '文化創意業', '33': '農業科技業',
  '35': '綠能環保', '36': '數位雲端', '37': '運動休閒', '38': '居家生活',
};

// 證交所／櫃買公開資料組成的上市櫃清單：公司基本資料給名稱與產業，每日收盤行情補上 ETF 等其他代號
export function parseOfficialList({ twseCo, tpexCo, twseDay, tpexDay }) {
  const seen = new Map();
  const add = (code, name, exchange, ind) => {
    code = String(code ?? '').trim(); name = String(name ?? '').trim();
    if (!isListedCode(code) || !name || seen.has(code)) return;
    const industry = Object.hasOwn(INDUSTRY, String(ind ?? '').trim()) ? INDUSTRY[String(ind).trim()] : null;
    seen.set(code, { symbol: code, name, exchange, isEtf: code.startsWith('00'), industries: industry ? [industry] : [] });
  };
  const rows = (x) => (Array.isArray(x) ? x : []);
  for (const r of rows(twseCo)) add(r['公司代號'], r['公司簡稱'], '上市', r['產業別']);
  for (const r of rows(tpexCo)) add(r.SecuritiesCompanyCode, r.CompanyAbbreviation, '上櫃', r.SecuritiesIndustryCode);
  for (const r of rows(twseDay)) add(r.Code, r.Name, '上市');
  for (const r of rows(tpexDay)) add(r.SecuritiesCompanyCode, r.CompanyName, '上櫃');
  return [...seen.values()];
}

async function officialStockList() {
  const urls = {
    twseCo: 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L',
    tpexCo: 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O',
    twseDay: 'https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL',
    tpexDay: 'https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes',
  };
  const keys = Object.keys(urls);
  const res = await Promise.allSettled(keys.map((k) => getJSON(urls[k], { timeout: 12000 })));
  const list = parseOfficialList(Object.fromEntries(keys.map((k, i) => [k, res[i].value])));
  // 上市公司基本資料一定要有、上櫃至少一份要有；只抓到一部分時不要拿來用（會讓搜尋漏股票）
  const ok = (k) => res[keys.indexOf(k)].status === 'fulfilled';
  const failed = keys.filter((k) => !ok(k));
  // 記下哪一份抓失敗（只記來源名稱與錯誤訊息），方便從 Render Logs 排查
  if (failed.length) console.error(`股票清單來源失敗：${failed.map((k) => `${k}（${res[keys.indexOf(k)].reason?.message ?? '未知錯誤'}）`).join('、')}`);
  if (!ok('twseCo') || !(ok('tpexCo') || ok('tpexDay')) || list.length < 1000) throw new HttpError(502, '股票清單載入失敗');
  // 有來源失敗時清單不完整（例如缺上櫃 ETF）：標記起來只短暫快取，很快會重抓補齊
  return Object.assign(list, { partial: failed.length > 0 });
}

// 完整的清單快取 24 小時；不完整的只快取 10 分鐘
export const stockListTtl = (list) => (list?.partial ? 10 * 60 * 1000 : 24 * 3600 * 1000);

// 全部上市櫃股票與 ETF 的代號、名稱、產業（一天更新一次）：先用證交所／櫃買公開資料，抓不到才用 FinMind
export function twStockList() {
  return cached('tw:stocklist', 24 * 3600 * 1000, () => officialStockList().catch(() => finmindStockList()), { ttlOf: stockListTtl });
}

async function finmindStockList() {
  const headers = process.env.FINMIND_TOKEN ? { Authorization: `Bearer ${process.env.FINMIND_TOKEN}` } : {};
  const j = await getJSON('https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockInfo', { headers, timeout: 15000 });
  if (j.status !== 200 || !j.data?.length) throw new HttpError(502, '股票清單載入失敗');
  // 同一檔可能列在好幾個產業（例如半導體業＋電子工業），全部留下來給產業比較用
  const seen = new Map();
  for (const r of j.data) {
    if (r.type === 'emerging' || !isListedCode(r.stock_id)) continue;
    const hit = seen.get(r.stock_id);
    if (hit) { if (r.industry_category && !hit.industries.includes(r.industry_category)) hit.industries.push(r.industry_category); continue; }
    seen.set(r.stock_id, {
      symbol: r.stock_id, name: r.stock_name, exchange: r.type === 'tpex' ? '上櫃' : '上市',
      isEtf: r.industry_category === 'ETF', industries: r.industry_category ? [r.industry_category] : [],
    });
  }
  return [...seen.values()];
}

// 排序：代號完全相同 > 代號開頭相同 > 名稱完全相同 > 名稱開頭相同 > 名稱包含
export function searchTwList(list, q) {
  const rank = (s) => {
    if (s.symbol === q) return 0;
    if (s.symbol.startsWith(q)) return 1;
    if (s.name === q) return 2;
    if (s.name.startsWith(q)) return 3;
    if (s.name.includes(q)) return 4;
    return null;
  };
  return list
    .map((s) => ({ s, r: rank(s) }))
    .filter((x) => x.r != null)
    // 用代號查時照代號順序；用名稱查時一般股票優先、名稱短的優先
    .sort((a, b) => a.r - b.r
      || (a.r <= 1 ? (a.s.symbol < b.s.symbol ? -1 : 1) : 0)
      || a.s.isEtf - b.s.isEtf || a.s.name.length - b.s.name.length || (a.s.symbol < b.s.symbol ? -1 : 1))
    .slice(0, 12)
    .map(({ s }) => ({ symbol: s.symbol, name: s.name, exchange: s.isEtf ? `${s.exchange}・ETF` : s.exchange }));
}

// 備援：證交所名稱查詢。常逾時或回錯誤代碼，只有成功時才快取，失敗不要把「找不到」存起來
function misNameSearch(q) {
  return cached(`mnames:${q}`, 3600 * 1000, async () => {
    const j = await getJSON(`${MIS}/getStockNames.jsp?n=${encodeURIComponent(q)}`);
    if (j.rtcode !== '0000') throw new HttpError(502, '證交所查詢暫時失敗，請稍後再試');
    return (j.datas || [])
      .filter((x) => isListedCode(x.c))
      .slice(0, 12)
      .map((x) => ({ symbol: x.c, name: x.n, exchange: x.key?.startsWith('otc') ? '上櫃' : '上市' }));
  });
}
