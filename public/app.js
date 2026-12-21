import { compute, crossed, mergeLive, relativeSeries, relativeReturn, bookPressure, applyQuoteToPeriod, twTick, limitState } from './indicators.js';
import { renderFundamentals, resetFundamentals } from './fundamentals.js';
import { renderChips, resetChips } from './chips.js';
import { renderNews, resetNews, sentimentReliable } from './news.js';
import { renderLongTerm } from './longterm.js';
import { renderSummary } from './summary.js';
import { renderProfile } from './profile.js';
import { analyze } from './ta.js';
import { renderOverview } from './overview.js';
import { initAccount, saveWatch, mergeWatch, MAX_WATCH, loadPrefs, savePrefs, onAuth, loadVisitStats } from './account.js';
import { initHot } from './hot.js';
import { initRevenue } from './revenue.js';
import { initAiPick, loadKronos, modelOf, chipModel, aiWatchChanged } from './aipick.js';
let kronosItems = null; // 自選股卡片用的 AI 模擬資料（載入後才顯示）
let aiWatchKey = null; // 上次通知 AI 面板時的自選股清單
import { initMarketNews } from './marketnews.js';
import { dayTradeStats, vwapSeries, dayTradeChecks, cdpZone } from './daytrade.js';

// 綜合評語用到所有區塊的資料，任何一塊更新（含即時報價）都重算
function refreshSummary() {
  renderSummary({
    symbol: state.symbol, quote: state.quotes.get(state.symbol), bars: state.bars, ind: state.ind,
    chips: state.chips, fund: state.fund, news: state.news, longterm: state.longterm,
    benchBars: state.bench.bars, benchName: state.bench.sym ? benchName() : null, sector: state.sector, events: state.events?.events, etf: state.etf,
  });
}

const $ = (s) => document.querySelector(s);
const LC = window.LightweightCharts;

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 無痕模式等情況 */ } },
};

const state = {
  alerts: store.get('kl-alerts', {}), // 到價提醒 {代號: {above, below, name}}，只存在這台裝置
  symbol: null,
  hist: null,        // /api/history 回應
  bars: [],          // 日 K（含盤中即時併入的今日 K 棒）
  ind: null,         // 技術指標
  idx: new Map(),    // 日期 -> bars 索引
  intra: null,       // /api/intraday 回應
  fund: null,        // /api/fundamentals 回應
  fundErr: null,
  chips: null,       // /api/chips 回應
  chipsErr: null,
  news: null,        // /api/news 回應
  longterm: null,    // /api/longterm 回應
  ov: { open: false, rows: null, fetchedAt: 0, error: null, key: '' }, // 自選股總覽
  profile: null,     // /api/profile 回應
  profileErr: null,
  longtermErr: null,
  newsErr: null,
  twiiBars: null,    // 加權指數日 K，用來算法說會後相對大盤
  bench: { sym: null, bars: null }, // 比較基準：台股用加權指數、其他用 S&P 500
  view: 'daily',
  sub: 'macd',
  rangeN: 126,
  watch: store.get('kl-watch', ['2330', '2317', '2454', '0050', '2603']),
  quotes: new Map(),
  swap: store.get('kl-swap', false),
  theme: store.get('kl-theme', 'system'),
  err: null,
  lastOk: null,
  loadSeq: 0,
};

async function api(path) {
  const r = await fetch(path);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `伺服器回應 ${r.status}`);
  return j;
}

/* ---------- 格式 ---------- */
const isTwSym = (s) => /^\d{4,6}[A-Z]?$/.test(s || '');
const fin = Number.isFinite;
function dp(p, tw) { if (!tw) return 2; return p < 50 ? 2 : p < 500 ? 1 : 0; }
function fp(p, ref, tw = isTwSym(state.symbol)) {
  if (!fin(p)) return '—';
  const d = dp(fin(ref) ? ref : p, tw);
  return p.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
const f2 = (x) => (fin(x) ? x.toFixed(2) : '—');
const pct = (x) => (fin(x) ? (x > 0 ? '+' : '') + (x * 100).toFixed(2) + '%' : '—');
const fv = (x) => (fin(x) ? Math.round(x).toLocaleString('zh-TW') : '—');
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const arrow = (x) => (x > 0 ? '▲' : x < 0 ? '▼' : '');

/* ---------- 主題與配色 ---------- */
const tok = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
function applyTheme() {
  const r = document.documentElement;
  if (state.theme === 'system') r.removeAttribute('data-theme');
  else r.setAttribute('data-theme', state.theme);
  $('#themeBtn').textContent = { system: '自動', light: '淺色', dark: '深色' }[state.theme];
}
function applySwap() {
  const r = document.documentElement;
  r.style.removeProperty('--up');
  r.style.removeProperty('--down');
  if (state.swap) {
    const u = tok('--up'), d = tok('--down');
    r.style.setProperty('--up', d);
    r.style.setProperty('--down', u);
  }
  $('#colorMode').textContent = state.swap ? '綠漲紅跌' : '紅漲綠跌';
}
function palette() {
  const t = {};
  ['panel', 'ink', 'muted', 'line', 'up', 'down', 'warn', 'ma5', 'ma20', 'ma60', 'boll', 'accent'].forEach((k) => { t[k] = tok('--' + k); });
  return t;
}

/* ---------- 圖表 ---------- */
function baseOpts() {
  const p = palette();
  return {
    autoSize: true,
    layout: { background: { type: 'solid', color: p.panel }, textColor: p.muted, fontFamily: 'IBM Plex Mono, ui-monospace, monospace', fontSize: 11 },
    grid: { vertLines: { color: p.line }, horzLines: { color: p.line } },
    rightPriceScale: { borderColor: p.line, minimumWidth: 72 },
    timeScale: { borderColor: p.line, rightOffset: 3, timeVisible: state.view !== 'daily', secondsVisible: false },
    crosshair: { mode: LC.CrosshairMode.Normal },
    localization: { locale: 'zh-TW', dateFormat: 'yyyy-MM-dd' },
  };
}
const main = LC.createChart($('#main'), baseOpts());
const sub = LC.createChart($('#sub'), baseOpts());
let mainReg = [], subReg = [];
let candle = null; // 日 K 的 K 棒 series，用來放事件標記
let syncing = false;
function link(a, b) {
  a.timeScale().subscribeVisibleLogicalRangeChange((r) => {
    if (syncing || !r || state.view === 'intraday') return;
    syncing = true; b.timeScale().setVisibleLogicalRange(r); syncing = false;
  });
}
link(main, sub); link(sub, main);

// 每條 series 帶一個 at(i)，整批 setData 與盤中只更新最後一點都用同一個函式產生資料
function add(chart, reg, kind, opts, at) {
  const s = chart[`add${kind}Series`](opts);
  reg.push({ s, at });
  return s;
}
function clear(chart, reg) { reg.forEach((r) => chart.removeSeries(r.s)); reg.length = 0; }
function fill(reg) { const n = state.bars.length; reg.forEach((r) => r.at && r.s.setData(Array.from({ length: n }, (_, i) => r.at(i)))); }
function updateLast(reg) { const n = state.bars.length; reg.forEach((r) => r.at && r.s.update(r.at(n - 1))); }
const pt = (v, i) => (fin(v) ? { time: state.bars[i].time, value: v } : { time: state.bars[i].time });

function priceFormat() {
  const last = state.bars.at(-1)?.close ?? 1;
  const tw = isTwSym(state.symbol);
  return { type: 'price', precision: dp(last, tw), minMove: 10 ** -dp(last, tw) };
}

function drawDaily() {
  clear(main, mainReg); clear(sub, subReg);
  candle = null;
  main.applyOptions(baseOpts()); sub.applyOptions(baseOpts());
  if (!state.bars.length) return;
  const p = palette(), pf = priceFormat(), B = () => state.bars, I = () => state.ind;
  const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
  const vol = $('#o-vol').checked;

  if (vol) {
    add(main, mainReg, 'Histogram', { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false }, (i) => {
      const b = B()[i], prev = i ? B()[i - 1].close : b.open;
      return { time: b.time, value: b.volume, color: (b.close >= prev ? p.up : p.down) + '55' };
    });
    main.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
  }
  main.priceScale('right').applyOptions({ scaleMargins: { top: 0.06, bottom: vol ? 0.22 : 0.06 } });
  if ($('#o-boll').checked) {
    ['up', 'mid', 'dn'].forEach((k) => add(main, mainReg, 'Line', { ...quiet, color: p.boll, lineWidth: 1, lineStyle: k === 'mid' ? 2 : 0, priceFormat: pf }, (i) => pt(I().bb[k][i], i)));
  }
  candle = add(main, mainReg, 'Candlestick', {
    upColor: p.up, downColor: p.down, borderUpColor: p.up, borderDownColor: p.down, wickUpColor: p.up, wickDownColor: p.down, priceFormat: pf,
  }, (i) => { const b = B()[i]; return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }; });
  ['ma5', 'ma20', 'ma60'].forEach((k) => {
    if ($('#o-' + k).checked) add(main, mainReg, 'Line', { ...quiet, color: p[k], lineWidth: 1.5, priceFormat: pf }, (i) => pt(I()[k][i], i));
  });
  drawAi(p, pf, quiet);

  const fixed = () => ({ priceRange: { minValue: 0, maxValue: 100 } });
  if (state.sub === 'macd') {
    add(sub, subReg, 'Histogram', { ...quiet, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } }, (i) => {
      const v = I().macd.hist[i];
      return fin(v) ? { time: B()[i].time, value: v, color: v >= 0 ? p.up : p.down } : { time: B()[i].time };
    });
    add(sub, subReg, 'Line', { ...quiet, color: p.ma5, lineWidth: 1.5 }, (i) => pt(I().macd.dif[i], i));
    add(sub, subReg, 'Line', { ...quiet, color: p.ma20, lineWidth: 1.5 }, (i) => pt(I().macd.dea[i], i));
  } else if (state.sub === 'rs') {
    const rs = relativeSeries(B(), state.bench.bars);
    const s = add(sub, subReg, 'Line', { ...quiet, color: p.accent, lineWidth: 1.5, priceFormat: { type: 'price', precision: 1, minMove: 0.1 } }, (i) => pt(rs[i], i));
    s.createPriceLine({ price: 100, color: p.muted, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: '與大盤同步' });
  } else if (state.sub === 'rsi') {
    const s = add(sub, subReg, 'Line', { ...quiet, color: p.ma60, lineWidth: 1.5, autoscaleInfoProvider: fixed }, (i) => pt(I().rsi[i], i));
    [70, 30].forEach((v) => s.createPriceLine({ price: v, color: p.muted, lineWidth: 1, lineStyle: 2, axisLabelVisible: true }));
  } else {
    const s = add(sub, subReg, 'Line', { ...quiet, color: p.ma5, lineWidth: 1.5, autoscaleInfoProvider: fixed }, (i) => pt(I().kd.K[i], i));
    add(sub, subReg, 'Line', { ...quiet, color: p.ma20, lineWidth: 1.5 }, (i) => pt(I().kd.D[i], i));
    [80, 20].forEach((v) => s.createPriceLine({ price: v, color: p.muted, lineWidth: 1, lineStyle: 2, axisLabelVisible: true }));
  }
  fill(mainReg); fill(subReg);
  applyMarkers();
  levelLines = []; // 新的 K 棒 series，舊的價格線已隨舊 series 移除
  applyLevels();
}

/* ---------- 技術面解讀 ---------- */
let ta = null, levelLines = [];
function renderTA() {
  const last = state.bars.at(-1)?.close;
  ta = state.bars.length && state.ind ? analyze(state.bars, state.ind, (v) => fp(v, last)) : null;
  if (!ta) {
    $('#taBody').textContent = state.bars.length ? '歷史資料不足 80 個交易日，無法做技術面解讀。' : '載入中…';
    $('#taAsOf').textContent = '';
  } else {
    // sec.html 是 ta.js 用固定字串與數字組出的標記，不含外部資料，可直接放入
    const toneLabel = { bull: '偏多', bear: '偏空', neutral: '' };
    $('#taBody').innerHTML = ta.sections.map((sec) => `<p class="${sec.key} tone-${sec.tone}"><span class="ta-k">${sec.title}${toneLabel[sec.tone] ? `<small>${toneLabel[sec.tone]}</small>` : ''}</span><span>${sec.html}</span></p>`).join('');
    const q = state.quotes.get(state.symbol);
    $('#taAsOf').textContent = q?.date ? `依 ${q.date} ${q.time ?? ''} 價格` : `依 ${state.bars.at(-1).time} 收盤`;
  }
  applyLevels();
}
function applyLevels() {
  if (!candle) return;
  levelLines.forEach((l) => { try { candle.removePriceLine(l); } catch { /* series 已被移除 */ } });
  levelLines = [];
  if (!ta || !$('#o-lv').checked || state.view !== 'daily') return;
  const p = palette();
  const line = (lv, title, color) => levelLines.push(candle.createPriceLine({
    price: lv.price, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: lv.kind === 'ma' ? `${title}（${lv.name}）` : title,
  }));
  // 均線已經畫在圖上，虛線只畫前波高低點；兩邊各取最近一道
  const r = ta.levels.resistances.find((l) => l.kind === 'pivot');
  const s = ta.levels.supports.find((l) => l.kind === 'pivot');
  if (r) line(r, '壓力', p.down);
  if (s) line(s, '支撐', p.up);
}

/* ---------- K 線事件標記：法說會、除權息、新聞 ---------- */
// 把事件日期對到當天或之後的第一個交易日；超過最後一根 K 棒（未來事件）就不標
function toBarDate(d) {
  if (state.idx.has(d)) return d;
  return state.bars.find((b) => b.time > d)?.time ?? null;
}
function localDate(iso) {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: isTwSym(state.symbol) ? 'Asia/Taipei' : 'America/New_York' });
}
function buildEvents() {
  const ev = new Map(); // 交易日 -> [{kind, text}]
  const push = (date, item) => {
    const d = date && toBarDate(date);
    if (!d) return;
    if (!ev.has(d)) ev.set(d, []);
    ev.get(d).push(item);
  };
  for (const c of state.fund?.conferences?.data ?? []) {
    if (c.earnings) push(c.date, { kind: 'conf', text: `法說會 ${c.date.slice(5)}：${c.summary.slice(0, 40)}${c.summary.length > 40 ? '…' : ''}` });
  }
  for (const d of state.longterm?.dividends?.data ?? []) {
    const what = [d.cash > 0 && `現金 ${+d.cash.toFixed(3)} 元`, d.stock > 0 && `股票 ${+d.stock.toFixed(3)} 元`].filter(Boolean).join('、') || d.type;
    push(d.exDate, { kind: 'div', text: `除權息：${what}` });
  }
  // 新聞箭頭只在 Claude 判讀時顯示；關鍵字規則誤判多，不標在圖上
  const news = new Map();
  for (const n of sentimentReliable(state.news) ? state.news.items : []) {
    const d = toBarDate(localDate(n.date));
    if (!d) continue;
    if (!news.has(d)) news.set(d, { bullish: 0, bearish: 0, neutral: 0 });
    news.get(d)[n.sentiment]++;
  }
  for (const [d, c] of news) {
    if (c.bullish || c.bearish) push(d, { kind: c.bullish > c.bearish ? 'bull' : c.bearish > c.bullish ? 'bear' : 'mixed', text: `新聞：利多 ${c.bullish}、利空 ${c.bearish}、中性 ${c.neutral}` });
  }
  return ev;
}
let eventsByDate = new Map();
function applyMarkers() {
  if (!candle) return;
  eventsByDate = $('#o-evt').checked ? buildEvents() : new Map();
  const p = palette(), markers = [];
  for (const [time, list] of [...eventsByDate].sort(([a], [b]) => (a < b ? -1 : 1))) {
    for (const e of list) {
      if (e.kind === 'conf') markers.push({ time, position: 'aboveBar', color: p.accent, shape: 'square', text: '法' });
      else if (e.kind === 'div') markers.push({ time, position: 'belowBar', color: p.warn, shape: 'circle', text: '息' });
      else if (e.kind === 'bull') markers.push({ time, position: 'belowBar', color: p.up, shape: 'arrowUp' });
      else if (e.kind === 'bear') markers.push({ time, position: 'aboveBar', color: p.down, shape: 'arrowDown' });
      else markers.push({ time, position: 'aboveBar', color: p.muted, shape: 'circle' });
    }
  }
  candle.setMarkers(markers);
}

// ---------- AI 走勢模擬（Kronos，實驗）----------
// 清單內的股票：每個交易日盤後由 GitHub 排程產生 /data/kronos.json；
// 其他股票：使用者按下按鈕後，在自己的瀏覽器下載模型（約 30MB）計算（kronos-web.js）。
// 只在日 K、勾選時顯示：中間值實線、偏高／偏低虛線（20 次模擬中 80% 落在之間）
const ai = { data: null, at: 0, busy: false, local: {}, running: null, progress: '' };
const aiItem = () => ($('#o-ai').checked && state.view === 'daily' ? ai.local[state.symbol] ?? ai.data?.items?.[state.symbol] ?? null : null);
// 計算到一半網頁被重新載入（手機記憶體不夠時 Safari 會這樣），下次打開就告訴使用者，並改用較少的模擬次數
const AI_RUN_KEY = 'kl-ai-run';
try {
  const crashed = JSON.parse(sessionStorage.getItem(AI_RUN_KEY) || 'null');
  if (crashed) { ai.crashed = true; ai.progress = '計算失敗：上次計算到一半時網頁被重新載入，通常是手機記憶體不夠。可以再試一次（會改用 10 次模擬，比較省記憶體）。'; }
  sessionStorage.removeItem(AI_RUN_KEY);
} catch { /* 無痕模式 */ }
async function runAiLocal() {
  const sym = state.symbol;
  if (ai.running || !state.bars.length) return;
  ai.running = sym; ai.started = Date.now(); ai.ratio = 0;
  const runs = ai.crashed ? 10 : 20;
  try { sessionStorage.setItem(AI_RUN_KEY, JSON.stringify({ sym, t: Date.now() })); } catch { /* 無痕模式 */ }
  const show = (t, r = ai.ratio) => { ai.progress = t; ai.ratio = r; if (state.symbol === sym) drawAiNote(); };
  const tick = setInterval(() => { if (state.symbol === sym) drawAiNote(); }, 1000); // 每秒更新經過時間，看得出還在跑
  show('準備中…', 0);
  try {
    const { predictKronos } = await import('./kronos-web.js');
    const res = await predictKronos(state.bars, {
      runs,
      // 進度條：下載佔前 60%、載入 5%、計算 35%
      onProgress: (stage, r) => (stage === 'download' ? show(`下載 AI 模型 ${Math.round(r * 100)}%（約 30MB，只有第一次要下載）`, r * 0.6)
        : stage === 'init' ? show('載入模型中…', 0.62) : show(`計算中 ${Math.round(r * 100)}%`, 0.65 + r * 0.35)),
    });
    res.runs = runs;
    ai.local[sym] = res;
    ai.progress = '';
  } catch (e) {
    ai.progress = `計算失敗：${e.message}`;
  }
  clearInterval(tick);
  try { sessionStorage.removeItem(AI_RUN_KEY); } catch { /* 無痕模式 */ }
  ai.running = null;
  if (state.symbol === sym && state.view === 'daily') { keepRange(drawDaily); setRange(); }
}
// 不在清單、也還沒算過時的說明與按鈕
function drawAiNote() {
  const note = $('#aiNote');
  if (ai.running === state.symbol) {
    const sec = Math.round((Date.now() - ai.started) / 1000);
    note.innerHTML = `<b>AI 走勢模擬（實驗）計算中</b>，已經 ${sec} 秒：${esc(ai.progress)}`
      + `<progress class="ai-prog" max="1" value="${ai.ratio.toFixed(3)}"></progress><small>計算時請停留在這個頁面；換到別支股票也會繼續算完。</small>`;
    return;
  }
  const n = ai.data ? Object.keys(ai.data.items).length : 0;
  note.innerHTML = `這檔不在每天盤後自動模擬的清單${n ? `（目前 ${n} 檔）` : ''}。可以在你這台裝置上計算：`
    + `<button type="button" class="btn sm" id="aiRun"${ai.running ? ' disabled' : ''}>${ai.running ? '另一檔計算中…' : '在這台裝置計算'}</button>`
    + `<br><small>第一次會下載約 30MB 的模型（之後瀏覽器會記住），電腦約 10～30 秒，手機可能更久；計算都在你的裝置上，不會上傳任何資料。${ai.progress.startsWith('計算失敗') ? ` ${esc(ai.progress)}` : ''}</small>`;
}
async function loadAi() {
  if (ai.busy || (ai.data && Date.now() - ai.at < 30 * 60 * 1000)) return;
  ai.busy = true;
  try {
    const r = await fetch('/data/kronos.json', { cache: 'no-cache' });
    if (r.ok) { ai.data = await r.json(); ai.at = Date.now(); }
  } catch { /* 沒有資料就不畫 */ }
  ai.busy = false;
}
function drawAi(p, pf, quiet) {
  const note = $('#aiNote');
  const on = $('#o-ai').checked && state.view === 'daily';
  note.hidden = !on;
  if (!on) return;
  const it = aiItem();
  const md = (d) => d.slice(5).replace('-', '/');
  if (!it) { drawAiNote(); return; }
  const start = { time: it.asOf, value: it.last };
  const line = (k) => [start, ...it.dates.map((d, i) => ({ time: d, value: it[k][i] }))];
  add(main, mainReg, 'Line', { ...quiet, color: p.accent, lineWidth: 1, lineStyle: 2, priceFormat: pf, lastValueVisible: true, title: 'AI 偏高' }, null).setData(line('high'));
  add(main, mainReg, 'Line', { ...quiet, color: p.accent, lineWidth: 1, lineStyle: 2, priceFormat: pf, lastValueVisible: true, title: 'AI 偏低' }, null).setData(line('low'));
  add(main, mainReg, 'Line', { ...quiet, color: p.accent, lineWidth: 2, priceFormat: pf, lastValueVisible: true, title: 'AI 中間' }, null).setData(line('mid'));
  const n = it.dates.length, f = (v) => fp(v, it.last);
  note.innerHTML = `<b>AI 走勢模擬（實驗）</b>：以 ${md(it.asOf)} 收盤 ${f(it.last)} 為起點，Kronos 模型模擬 ${it.runs ?? 20} 次接下來 ${n} 個交易日${it.local ? '（在你的裝置上計算）' : ''}。`
    + `${md(it.dates.at(-1))} 中間值 <b>${f(it.mid.at(-1))}</b>，偏低～偏高 ${f(it.low.at(-1))}～${f(it.high.at(-1))}（80% 的模擬落在這之間），模擬中高於起點的有 ${Math.round(it.upShare * 100)}%。`
    + '<br><small>回測（5 檔、150 次）方向準確度約 47%，誤差比「猜價格不變」還大；只是模型的推算，不是預測保證，也不是買賣建議。日期只跳過週末，未排除國定假日。</small>';
}

function setRange() {
  if (state.view !== 'daily' || !state.bars.length) return;
  const n = state.bars.length, k = state.rangeN && state.rangeN < n ? state.rangeN : n;
  const r = { from: n - k - 0.5, to: n - 1 + (aiItem() ? 12 : 3) }; // 開 AI 模擬時右邊留空間給預測
  syncing = true;
  main.timeScale().setVisibleLogicalRange(r);
  sub.timeScale().setVisibleLogicalRange(r);
  syncing = false;
}
function keepRange(fn) {
  const r = main.timeScale().getVisibleLogicalRange();
  fn();
  if (r && state.view === 'daily') {
    syncing = true; main.timeScale().setVisibleLogicalRange(r); sub.timeScale().setVisibleLogicalRange(r); syncing = false;
  }
}

function drawIntraday() {
  clear(main, mainReg); clear(sub, subReg);
  main.applyOptions(baseOpts());
  const it = state.intra;
  if (!it) return;
  if (!it.points.length) { showChartMsg('今日尚未有成交資料'); return; }
  hideChartMsg();
  const p = palette();
  const last = it.points.at(-1).price, prev = it.prevClose ?? it.points[0].price;
  const col = last >= prev ? p.up : p.down;
  const tw = isTwSym(state.symbol);
  const pf = { type: 'price', precision: dp(last, tw), minMove: 10 ** -dp(last, tw) };

  if ($('#o-vol').checked) {
    const v = add(main, mainReg, 'Histogram', { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false, color: p.muted + '66' }, null);
    main.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    v.setData(it.points.map((x) => ({ time: x.time, value: x.volume })));
  }
  main.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: $('#o-vol').checked ? 0.22 : 0.08 } });
  const s = add(main, mainReg, 'Area', {
    lineColor: col, topColor: col + '44', bottomColor: col + '05', lineWidth: 2, priceFormat: pf,
  }, null);
  const data = it.points.map((x) => ({ time: x.time, value: x.price }));
  // 補空白點到收盤時間，讓 X 軸呈現完整交易時段
  if (it.session) {
    for (let t = Math.floor(it.points.at(-1).time / 60) * 60 + 60; t <= it.session.end; t += 60) data.push({ time: t });
  }
  s.setData(data);
  if (fin(prev)) s.createPriceLine({ price: prev, color: p.muted, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: '昨收' });
  main.timeScale().fitContent();
}

/* ---------- 5 分 K 與當沖指標 ---------- */
let k5At = 0;
// 其他週期的 K 線。intraday：盤中週期（範圍以「幾個交易日」計）；週／月 K 的範圍以根數計，0 為全部
const KV = {
  k5: { label: '5分', interval: '5m', intraday: true, ranges: [['今天', 1], ['3日', 3], ['5日', 5]], def: 1 },
  k15: { label: '15分', interval: '15m', intraday: true, ranges: [['3日', 3], ['5日', 5], ['10日', 10], ['20日', 20]], def: 5 },
  k60: { label: '60分', interval: '60m', intraday: true, ranges: [['10日', 10], ['1月', 22], ['3月', 66]], def: 22 },
  wk: { label: '週', interval: '1wk', ranges: [['1年', 52], ['3年', 156], ['5年', 260], ['全部', 0]], def: 156 },
  mo: { label: '月', interval: '1mo', ranges: [['3年', 36], ['5年', 60], ['10年', 120], ['全部', 0]], def: 120 },
};
state.kb = {};      // 週期 → { bars, ind, volumeUnit, at }（5 分 K 用 state.k5）
state.kRange = {};  // 週期 → 使用者選的顯示範圍
function getKB(v) {
  if (KV[v] && !KV[v].intraday) {
    const d = state.kb[v];
    if (!d?.bars?.length) return d ?? null;
    const B = applyQuoteToPeriod(d.bars, state.quotes.get(state.symbol), v);
    return B === d.bars ? d : { ...d, bars: B, ind: compute(B) };
  }
  if (v !== 'k5') return state.kb[v] ?? null;
  const k = state.k5;
  return k ? { bars: k.bars ?? [], volumeUnit: k.volumeUnit, error: k.error, ind: state.dt?.ind } : null;
}
// 依目前的圖表模式重畫
function drawView() {
  if (state.view === 'daily') keepRange(drawDaily);
  else if (KV[state.view]) drawBars(true);
  else drawIntraday();
}
// 各模式能用的疊圖選項：分 K 只有 MA5／MA20、成交量（5 分另有開盤區間與昨日高低）；週／月 K 另有 MA60、布林；當日走勢只有成交量
function setViewControls() {
  const v = state.view, cfg = KV[v];
  const show = v === 'daily' ? ['o-ma5', 'o-ma20', 'o-ma60', 'o-boll', 'o-evt', 'o-lv', 'o-vol', 'o-ai'] : v === 'intraday' ? ['o-vol']
    : cfg.intraday ? ['o-ma5', 'o-ma20', 'o-vol', ...(v === 'k5' ? ['o-lv', 'o-cdp'] : [])] : ['o-ma5', 'o-ma20', 'o-ma60', 'o-boll', 'o-vol'];
  document.querySelectorAll('#overlays label').forEach((l) => { const id = l.querySelector('input')?.id; l.hidden = show ? !show.includes(id) : false; });
  $('#ranges').hidden = v !== 'daily';
  $('#kRanges').hidden = !cfg;
  if (cfg) {
    const cur = state.kRange[v] ?? cfg.def;
    $('#kRanges').innerHTML = cfg.ranges.map(([t, n]) => `<button type="button" data-n="${n}" aria-pressed="${n === cur}">${t}</button>`).join('');
  }
  $('#subWrap').hidden = v === 'intraday';
  $('#subtabs [data-k="rs"]').hidden = v !== 'daily';
  const lv = $('#o-lv').closest('label');
  lv.lastChild.textContent = v === 'k5' ? '開盤區間／昨高低' : '支撐壓力';
}
async function loadBars(v) {
  if (v === 'k5') return loadK5(state.symbol);
  const sym = state.symbol, had = !!state.kb[v];
  try {
    const r = await api(`/api/bars?symbol=${encodeURIComponent(sym)}&interval=${KV[v].interval}`);
    if (sym !== state.symbol) return;
    state.kb[v] = { ...r, ind: compute(r.bars), at: Date.now() };
  } catch (e) {
    if (sym !== state.symbol) return;
    state.kb[v] = { bars: [], error: e.message, at: Date.now() };
  }
  if (state.view === v) { drawBars(had); renderBarsLegend(null); }
}
async function loadK5(sym) {
  k5At = Date.now();
  if (!state.k5) state.dtDrawn = false;
  try {
    const r = await api(`/api/k5?symbol=${encodeURIComponent(sym)}`);
    if (sym !== state.symbol) return;
    state.k5 = r;
  } catch (e) {
    if (sym !== state.symbol) return;
    state.k5 = { bars: [], error: e.message };
  }
  const had = state.view === 'k5' && !!state.dtDrawn;
  renderDT();
  if (state.view === 'k5') { drawBars(had); renderBarsLegend(null); state.dtDrawn = true; }
}
function renderDT() {
  const k = state.k5, grid = $('#dtGrid');
  $('#dtCardAsOf').textContent = '';
  if (!k) { grid.innerHTML = '<p class="f-sum">載入中…</p>'; $('#dtElig').innerHTML = ''; $('#dtChecks').hidden = true; return; }
  const q = state.quotes.get(state.symbol);
  const s = state.dt = k.bars?.length ? dayTradeStats(k.bars, { quote: q }) : null;
  const el = k.eligibility;
  $('#dtElig').innerHTML = !el ? '' : !el.ok ? '<span class="q-flag risk">不能現股當沖</span>'
    : el.sellFirst ? '<span class="q-flag info" title="依證交所／櫃買中心公告，這檔在現股當沖名單上，規則上可以當日沖銷；不代表適合當沖">符合當沖資格</span>' : '<span class="q-flag warn" title="可以先買後賣，但暫停先賣後買">暫停先賣後買</span>';
  if (!s) { grid.innerHTML = `<p class="f-sum f-err">${esc(k.error || '沒有 5 分 K 資料')}</p>`; return; }
  const tw = isTwSym(state.symbol), f = (v) => fp(v, s.price, tw);
  $('#dtCardAsOf').textContent = s.live ? `${s.day.slice(5).replace('-', '/')} 盤中` : `以 ${s.day.slice(5).replace('-', '/')} 的資料`;
  const tile = (label, value, note, t = '') => `<div class="dt-tile ${t}"><span class="dt-k">${label}</span><b class="num">${value}</b><span class="dt-n">${note}</span></div>`;
  const tiles = [];
  if (fin(s.vwap)) tiles.push(tile('成交均價', f(s.vwap), `現價在均價${s.vwapDiff >= 0 ? '之上' : '之下'} <b class="${tone(s.vwapDiff)}">${pct(s.vwapDiff)}</b>`, tone(s.vwapDiff)));
  if (s.orb) {
    const pos = { above: `<b class="up">已突破高點</b>`, below: `<b class="down">已跌破低點</b>`, inside: '仍在區間內' }[s.orbPos];
    tiles.push(tile(`開盤區間（前 ${s.orb.minutes} 分）`, `${f(s.orb.high)}／${f(s.orb.low)}`, `現價 ${f(s.price)}，${pos}`, s.orbPos === 'above' ? 'up' : s.orbPos === 'below' ? 'down' : ''));
  }
  if (fin(s.gap)) {
    const g = Math.abs(s.gap) < 0.001 ? '平盤開出' : `${s.gap > 0 ? '開高' : '開低'} ${pct(s.gap)}`;
    tiles.push(tile('跳空', g, Math.abs(s.gap) < 0.001 ? `昨收 ${f(s.prevClose)}` : s.gapFilled ? `已回補昨收 ${f(s.prevClose)}` : `尚未回補昨收 ${f(s.prevClose)}`, tone(s.gap)));
  }
  if (fin(s.volRatio)) tiles.push(tile('量比', `${s.volRatio.toFixed(2)} 倍`, `到目前成交 ${fv(s.volToday)} ${k.volumeUnit}，開盤第一根之後的量是前 ${s.volDays} 日同時段平均的 ${s.volRatio.toFixed(2)} 倍`, s.volRatio >= 1.5 ? 'warn' : ''));
  tiles.push(tile('今日高低', `${f(s.high)}／${f(s.low)}`, `${fin(s.amplitude) ? `振幅 ${(s.amplitude * 100).toFixed(2)}%，` : ''}${fin(s.rangePos) ? `現價位於區間 ${Math.round(s.rangePos * 100)}% 的位置` : ''}`));
  if (fin(s.prevHigh)) {
    const pos = s.price > s.prevHigh ? '<b class="up">現價高於昨高</b>' : s.price < s.prevLow ? '<b class="down">現價低於昨低</b>' : '現價在昨日區間內';
    tiles.push(tile('昨日高低', `${f(s.prevHigh)}／${f(s.prevLow)}`, pos));
  }
  if (s.pivots) {
    const P = s.pivots, lv = [['R2', P.r2], ['R1', P.r1], ['P', P.p], ['S1', P.s1], ['S2', P.s2]];
    const above = lv.filter(([, v]) => v > s.price).at(-1), below = lv.find(([, v]) => v <= s.price);
    const pos = !above ? '現價在 R2 之上' : !below ? '現價在 S2 之下' : `現價介於 ${below[0]} 與 ${above[0]} 之間`;
    tiles.push(tile('樞紐點', lv.map(([k2, v]) => `<span class="pv">${k2} ${f(v)}</span>`).join(''), pos));
  }
  if (s.cdp) {
    // CDP 逆勢操作：五個價位與開盤價、現價所在的區間（CDP 特別看重開盤價落在哪一區）
    const z = s.cdp, lv = [['AH', z.ah], ['NH', z.nh], ['CDP', z.cdp], ['NL', z.nl], ['AL', z.al]];
    const ZONE = {
      aboveAH: '<b class="up">在 AH（追買點）之上</b>', nhAh: '在 NH（賣出點）～AH 之間', mid: '在 NL～NH 之間（中間震盪區）',
      alNl: '在 AL～NL（買進點）之間', belowAL: '<b class="down">在 AL（追賣點）之下</b>',
    };
    const zp = cdpZone(s.price, z), zo = cdpZone(s.open, z);
    // CDP 照實顯示到小數兩位（不四捨五入成升降單位），方便和自己手算對照
    const fx = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 2 });
    tiles.push(tile('CDP 逆勢操作', lv.map(([k2, v]) => `<span class="pv">${k2} ${fx(v)}</span>`).join(''),
      `開盤 ${f(s.open)} ${ZONE[zo]}；現價 ${ZONE[zp]}`, zp === 'aboveAH' ? 'up' : zp === 'belowAL' ? 'down' : ''));
  }
  {
    const parts = [];
    if (s.maTrend) parts.push(`MA5 ${s.maTrend === 'up' ? '<b class="up">在 MA20 之上</b>' : s.maTrend === 'down' ? '<b class="down">在 MA20 之下</b>' : '與 MA20 糾結'}`);
    if (s.maCross) parts.push(`${s.maCross.dir === 'golden' ? '<b class="up">均線黃金交叉</b>' : '<b class="down">均線死亡交叉</b>'}（${s.maCross.ago ? `${s.maCross.ago} 根前` : '最新一根'}）`);
    if (s.kdCross) parts.push(`${s.kdCross.dir === 'golden' ? '<b class="up">KD 黃金交叉</b>' : '<b class="down">KD 死亡交叉</b>'}（${s.kdCross.ago ? `${s.kdCross.ago} 根前` : '最新一根'}）`);
    const kdTxt = fin(s.K) ? `K ${s.K.toFixed(0)}／D ${s.D.toFixed(0)}` : '—';
    tiles.push(tile('5 分 K 指標', kdTxt + (fin(s.rsi) ? `・RSI ${s.rsi.toFixed(0)}` : ''), parts.join('，') || '均線與 KD 沒有新的交叉', s.maTrend === 'up' ? 'up' : s.maTrend === 'down' ? 'down' : ''));
  }
  const bp = q ? bookPressure(q.bids || [], q.asks || []) : null;
  if (bp) tiles.push(tile('委買委賣', `${fv(bp.bid)}／${fv(bp.ask)}`, bp.buyShare >= 0.6 ? '<b class="up">買方掛單較多</b>' : bp.buyShare <= 0.4 ? '<b class="down">賣方掛單較多</b>' : '買賣掛單相當', ''));
  const dtr = state.chips?.daytrade?.data?.at(-1);
  const dtTotal = dtr && state.bars.find((b) => b.time === dtr.date)?.volume;
  if (dtr && fin(dtTotal) && dtTotal > 0) tiles.push(tile('前一日當沖比率', `${(dtr.volume / dtTotal * 100).toFixed(1)}%`, `${dtr.date.slice(5).replace('-', '/')}：當沖 ${fv(dtr.volume)} 張／成交 ${fv(dtTotal)} 張`, dtr.volume / dtTotal >= 0.4 ? 'warn' : ''));
  grid.innerHTML = tiles.join('');
  renderDTChecks(s, q, el, bp, dtr && fin(dtTotal) && dtTotal > 0 ? dtr.volume / dtTotal : null);
}
// 當沖條件檢查（只有台股）：資格、處置／注意、流動性、波動、跳動成本、掛單厚度、當沖擁擠度
function renderDTChecks(s, q, el, bp, dtRatio) {
  const box = $('#dtChecks');
  if (!isTwSym(state.symbol)) { box.hidden = true; return; }
  const price = q?.price ?? s.price;
  const list = dayTradeChecks({
    daily: state.bars, price, tick: fin(price) ? twTick(price) : null,
    book: bp && (q?.marketState === 'open' || s.live) ? bp : null,
    eligibility: el, events: state.events?.events ?? [], dtRatio,
  });
  if (!list.length) { box.hidden = true; return; }
  const n = (v) => list.filter((x) => x.ok === v).length;
  $('#dtChkSum').innerHTML = `${list.length} 項中：<b class="c-ok">${n(true)} 項符合</b>、<b class="c-mid">${n(null)} 項留意</b>、<b class="c-bad">${n(false)} 項不符合</b>`;
  const icon = { true: ['c-ok', '✓', '符合'], null: ['c-mid', '！', '留意'], false: ['c-bad', '✕', '不符合'] };
  $('#dtChkList').innerHTML = list.map((x) => { const [c, i, t] = icon[x.ok]; return `<li class="${c}"><span class="chk-i" aria-label="${t}">${i}</span><b>${esc(x.label)}</b><span>${esc(x.text)}</span></li>`; }).join('');
  box.hidden = false;
}
// 其他週期的 K 線：K 棒、成交量、均線、副圖；5 分 K 另畫當天的成交均價與開盤區間、昨高低
function drawBars(keep = false) {
  const v = state.view, cfg = KV[v];
  const r = keep ? main.timeScale().getVisibleLogicalRange() : null;
  clear(main, mainReg); clear(sub, subReg);
  candle = null;
  main.applyOptions(baseOpts()); sub.applyOptions(baseOpts());
  const d = getKB(v);
  if (!d) { showChartMsg('載入中…'); return; }
  if (!d.bars.length) { showChartMsg(d.error || `沒有${cfg.label} K 資料`); return; }
  hideChartMsg();
  const B = d.bars, I = d.ind ?? compute(B), p = palette(), tw = isTwSym(state.symbol), last = B.at(-1).close;
  const pf = { type: 'price', precision: dp(last, tw), minMove: 10 ** -dp(last, tw) };
  const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
  const at = (arr) => B.map((b, i) => (fin(arr[i]) ? { time: b.time, value: arr[i] } : { time: b.time }));
  const vol = $('#o-vol').checked;
  if (vol) {
    add(main, mainReg, 'Histogram', { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false }, null)
      .setData(B.map((b, i) => ({ time: b.time, value: b.volume, color: (b.close >= (cfg.intraday ? b.open : (B[i - 1]?.close ?? b.open)) ? p.up : p.down) + '55' })));
    main.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
  }
  main.priceScale('right').applyOptions({ scaleMargins: { top: 0.06, bottom: vol ? 0.22 : 0.06 } });
  if (!cfg.intraday && $('#o-boll').checked) {
    ['up', 'mid', 'dn'].forEach((k) => add(main, mainReg, 'Line', { ...quiet, color: p.boll, lineWidth: 1, lineStyle: k === 'mid' ? 2 : 0, priceFormat: pf }, null).setData(at(I.bb[k])));
  }
  candle = add(main, mainReg, 'Candlestick', {
    upColor: p.up, downColor: p.down, borderUpColor: p.up, borderDownColor: p.down, wickUpColor: p.up, wickDownColor: p.down, priceFormat: pf,
  }, null);
  candle.setData(B.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })));
  ['ma5', 'ma20', ...(cfg.intraday ? [] : ['ma60'])].forEach((k) => {
    if ($('#o-' + k).checked) add(main, mainReg, 'Line', { ...quiet, color: p[k], lineWidth: 1.5, priceFormat: pf }, null).setData(at(I[k]));
  });
  if (v === 'k5' && state.dt) {
    // 成交均價只畫當天（每天重新累計）
    const s = state.dt, today = B.findIndex((b) => b.day === s.day);
    const vw = vwapSeries(B.slice(today));
    add(main, mainReg, 'Line', { ...quiet, color: p.accent, lineWidth: 2, priceFormat: pf, title: '均價' }, null)
      .setData(B.map((b, i) => (i >= today && fin(vw[i - today]) ? { time: b.time, value: vw[i - today] } : { time: b.time })));
    // 參考線的價位也要納入價格軸的範圍，否則超出 K 棒高低的線會在畫面外、看起來像沒畫
    const extra = [];
    if ($('#o-lv').checked) {
      const line = (price, title, color) => { if (!fin(price)) return; extra.push(price); candle.createPriceLine({ price, color, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title }); };
      if (s.orb) { line(s.orb.high, '開盤區間高', p.warn); line(s.orb.low, '開盤區間低', p.warn); }
      line(s.prevHigh, '昨高', p.muted); line(s.prevLow, '昨低', p.muted);
    }
    // CDP 五個價位：AH、AL 用漲跌色，NH、NL 用警示色，CDP 中間值用主色
    if ($('#o-cdp').checked && s.cdp) {
      const z = s.cdp, cl = (price, title, color) => { extra.push(price); candle.createPriceLine({ price, color, lineWidth: 1, lineStyle: 1, axisLabelVisible: true, title }); };
      cl(z.ah, 'AH 追買', p.up); cl(z.nh, 'NH 賣出', p.warn); cl(z.cdp, 'CDP', p.accent); cl(z.nl, 'NL 買進', p.warn); cl(z.al, 'AL 追賣', p.down);
    }
    if (extra.length) {
      candle.applyOptions({
        autoscaleInfoProvider: (orig) => {
          const r = orig();
          if (!r?.priceRange) return r;
          return { ...r, priceRange: { minValue: Math.min(r.priceRange.minValue, ...extra), maxValue: Math.max(r.priceRange.maxValue, ...extra) } };
        },
      });
    }
  }
  const fixed = () => ({ priceRange: { minValue: 0, maxValue: 100 } });
  const subK = state.sub === 'rs' ? 'kd' : state.sub;
  if (subK === 'macd') {
    add(sub, subReg, 'Histogram', { ...quiet, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } }, null)
      .setData(B.map((b, i) => { const x = I.macd.hist[i]; return fin(x) ? { time: b.time, value: x, color: x >= 0 ? p.up : p.down } : { time: b.time }; }));
    add(sub, subReg, 'Line', { ...quiet, color: p.ma5, lineWidth: 1.5 }, null).setData(at(I.macd.dif));
    add(sub, subReg, 'Line', { ...quiet, color: p.ma20, lineWidth: 1.5 }, null).setData(at(I.macd.dea));
  } else if (subK === 'rsi') {
    const r2 = add(sub, subReg, 'Line', { ...quiet, color: p.ma60, lineWidth: 1.5, autoscaleInfoProvider: fixed }, null);
    r2.setData(at(I.rsi));
    [70, 30].forEach((x) => r2.createPriceLine({ price: x, color: p.muted, lineWidth: 1, lineStyle: 2, axisLabelVisible: true }));
  } else {
    const kk = add(sub, subReg, 'Line', { ...quiet, color: p.ma5, lineWidth: 1.5, autoscaleInfoProvider: fixed }, null);
    kk.setData(at(I.kd.K));
    add(sub, subReg, 'Line', { ...quiet, color: p.ma20, lineWidth: 1.5 }, null).setData(at(I.kd.D));
    [80, 20].forEach((x) => kk.createPriceLine({ price: x, color: p.muted, lineWidth: 1, lineStyle: 2, axisLabelVisible: true }));
  }
  // 顯示範圍：盤中週期從第 n 個交易日的第一根開始；週／月 K 取最後 n 根。重畫時維持使用者原本的捲動位置
  let range = r;
  if (!range) {
    const n = state.kRange[v] ?? cfg.def;
    let from = 0;
    if (cfg.intraday) {
      const days = [...new Set(B.map((b) => b.day))];
      let k = Math.min(n, days.length);
      // 「今天」剛開盤只有幾根時，多帶前一天當參考
      if (k === 1 && B.filter((b) => b.day === days.at(-1)).length < 12) k = Math.min(2, days.length);
      from = B.findIndex((b) => b.day === days.at(-k));
    } else if (n) from = Math.max(0, B.length - n);
    range = { from, to: B.length + 2 };
  }
  syncing = true; main.timeScale().setVisibleLogicalRange(range); sub.timeScale().setVisibleLogicalRange(range); syncing = false;
}
function renderBarsLegend(time) {
  const v = state.view, cfg = KV[v], d = getKB(v);
  if (!d?.bars?.length) { $('#legend').innerHTML = ''; $('#sublegend').innerHTML = ''; return; }
  let i = d.bars.length - 1;
  if (time != null) { const j = d.bars.findIndex((b) => b.time === time); if (j >= 0) i = j; }
  const b = d.bars[i], I = d.ind, tw = isTwSym(state.symbol), f = (x) => fp(x, b.close, tw);
  let when;
  if (cfg.intraday) { const t = new Date(b.time * 1000).toISOString(); when = `${t.slice(5, 10).replace('-', '/')} ${t.slice(11, 16)}`; }
  else when = v === 'mo' ? b.time.slice(0, 7) : `${b.time} 當週`;
  const prev = cfg.intraday ? b.open : (d.bars[i - 1]?.close ?? b.open), ch = b.close - prev;
  $('#legend').innerHTML = `<span>${when}</span><span>開 ${f(b.open)}</span><span>高 ${f(b.high)}</span><span>低 ${f(b.low)}</span><span>收 <b class="${tone(ch)}">${f(b.close)}</b></span>`
    + (cfg.intraday ? '' : `<span class="${tone(ch)}">${pct(ch / prev)}</span>`)
    + `<span>量 <b>${fv(b.volume)}</b> ${d.volumeUnit ?? ''}</span>`
    + (I && fin(I.ma5[i]) ? `<span style="color:var(--ma5)">MA5 ${f(I.ma5[i])}</span>` : '') + (I && fin(I.ma20[i]) ? `<span style="color:var(--ma20)">MA20 ${f(I.ma20[i])}</span>` : '')
    + (!cfg.intraday && I && fin(I.ma60[i]) ? `<span style="color:var(--ma60)">MA60 ${f(I.ma60[i])}</span>` : '');
  if (!I) return;
  const subK = state.sub === 'rs' ? 'kd' : state.sub;
  $('#sublegend').innerHTML = subK === 'macd' ? `${cfg.label} MACD・DIF ${f2(I.macd.dif[i])}・DEA ${f2(I.macd.dea[i])}`
    : subK === 'rsi' ? `${cfg.label} RSI(14) ${f2(I.rsi[i])}` : `${cfg.label} KD(9)・K ${f2(I.kd.K[i])}・D ${f2(I.kd.D[i])}`;
}

function redraw() {
  applySwap();
  if (idxc.open && idxc.series) renderIdxCharts();
  renderChipsNow();
  drawView();
  renderLegend(null);
  renderTickers();
  renderQuote();
  renderSignals();
}

/* ---------- 圖例 ---------- */
function renderLegend(i) {
  if (state.view === 'intraday') return renderIntraLegend(null);
  if (KV[state.view]) return renderBarsLegend(null);
  const B = state.bars, I = state.ind;
  if (!B.length) { $('#legend').innerHTML = ''; $('#sublegend').innerHTML = ''; return; }
  if (i == null || i < 0) i = B.length - 1;
  const b = B[i], prev = i ? B[i - 1].close : b.open, ch = b.close - prev, ref = b.close, t = tone(ch);
  const unit = state.hist?.volumeUnit ?? '';
  let h = `<span>${b.time}</span><span>開 <b>${fp(b.open, ref)}</b></span><span>高 <b>${fp(b.high, ref)}</b></span><span>低 <b>${fp(b.low, ref)}</b></span><span>收 <b class="${t}">${fp(b.close, ref)}</b></span><span class="${t}">${pct(ch / prev)}</span><span>量 <b>${fv(b.volume)}</b> ${unit}</span>`;
  [['ma5', 'MA5'], ['ma20', 'MA20'], ['ma60', 'MA60']].forEach(([k, lab]) => {
    if ($('#o-' + k).checked) h += `<span style="color:var(--${k})">${lab} ${fp(I[k][i], ref)}</span>`;
  });
  const evs = eventsByDate.get(b.time);
  if (evs) h += evs.map((e) => `<span class="evt evt-${e.kind}">${esc(e.text)}</span>`).join('');
  $('#legend').innerHTML = h;
  let s;
  if (state.sub === 'macd') s = `<span style="color:var(--ma5)">DIF ${f2(I.macd.dif[i])}</span><span style="color:var(--ma20)">DEA ${f2(I.macd.dea[i])}</span><span class="${tone(I.macd.hist[i])}">OSC ${f2(I.macd.hist[i])}</span>`;
  else if (state.sub === 'rs') {
    const rs = relativeSeries(B.slice(0, i + 1), state.bench.bars).at(-1);
    const parts = [[21, '1 月'], [63, '3 月'], [252, '1 年']].map(([k, lab]) => {
      const r = relativeReturn(B.slice(0, i + 1), state.bench.bars, k);
      return r ? `<span>${lab} <b class="${tone(r.rel)}">${pct(r.rel)}</b></span>` : '';
    }).join('');
    s = state.bench.bars ? `<span style="color:var(--accent)">相對${benchName()} ${f2(rs)}</span>${parts}` : '<span>比較基準載入中…</span>';
  }
  else if (state.sub === 'rsi') s = `<span style="color:var(--ma60)">RSI(14) ${f2(I.rsi[i])}</span>`;
  else s = `<span style="color:var(--ma5)">K(9) ${f2(I.kd.K[i])}</span><span style="color:var(--ma20)">D(9) ${f2(I.kd.D[i])}</span>`;
  $('#sublegend').innerHTML = s;
}
function renderIntraLegend(time) {
  const it = state.intra;
  if (!it || !it.points.length) { $('#legend').innerHTML = ''; return; }
  let x = it.points.at(-1);
  if (time != null) x = it.points.find((p) => p.time === time) || x;
  const hhmm = new Date(x.time * 1000).toISOString().slice(11, 16);
  const ch = fin(it.prevClose) ? x.price - it.prevClose : NaN;
  $('#legend').innerHTML = `<span>${hhmm}</span><span>價 <b class="${tone(ch)}">${fp(x.price)}</b></span><span class="${tone(ch)}">${pct(ch / it.prevClose)}</span><span>量 <b>${fv(x.volume)}</b> ${it.volumeUnit}</span><span>昨收 ${fp(it.prevClose)}</span>`;
}
function onMove(param) {
  if (state.view === 'intraday') return renderIntraLegend(param?.time ?? null);
  if (KV[state.view]) return renderBarsLegend(param?.time ?? null);
  renderLegend(param?.time ? state.idx.get(param.time) : null);
}
main.subscribeCrosshairMove(onMove);
sub.subscribeCrosshairMove(onMove);

function showChartMsg(t) { $('#chartMsg').textContent = t; $('#chartMsg').hidden = false; }
function hideChartMsg() { $('#chartMsg').hidden = true; }

/* ---------- 訊號與統計 ---------- */
const agoTxt = (a) => (a === 0 ? '今日' : `${a} 個交易日前`);
const HORIZON = 20;   // 回測：訊號出現後持有幾個交易日
const WARMUP = 60;    // MA60 需要的暖機天數

// 第 i 根 K 棒當下的各項訊號狀態。label 是可比較的「狀態」，detail 只在畫面上顯示
function signalStates(i) {
  const I = state.ind, c = I.c[i], ref = c, out = [];
  const m5 = I.ma5[i], m20 = I.ma20[i], m60 = I.ma60[i];
  if (fin(m60)) {
    const pos20 = c > m20 ? '站上' : '跌破';
    if (m5 > m20 && m20 > m60) out.push({ k: '均線', tone: 'up', label: '多頭排列', detail: `MA5 > MA20 > MA60，收盤${pos20}月線 ${fp(m20, ref)}` });
    else if (m5 < m20 && m20 < m60) out.push({ k: '均線', tone: 'down', label: '空頭排列', detail: `MA5 < MA20 < MA60，收盤${pos20}月線 ${fp(m20, ref)}` });
    else out.push({ k: '均線', tone: 'flat', label: c > m20 ? '糾結・月線之上' : '糾結・月線之下', detail: `方向未明，月線 ${fp(m20, ref)}` });
  }

  const cx = crossed(I.macd.dif, I.macd.dea, 5, i), h = I.macd.hist[i];
  if (cx) { const g = cx.dir === 'golden'; out.push({ k: 'MACD', tone: g ? 'up' : 'down', label: g ? '黃金交叉' : '死亡交叉', detail: `${agoTxt(cx.ago)} DIF ${g ? '上穿' : '下穿'} DEA，柱狀體 ${f2(h)}` }); }
  else if (fin(h)) out.push({ k: 'MACD', tone: h >= 0 ? 'up' : 'down', label: h >= 0 ? 'DIF 在 DEA 之上' : 'DIF 在 DEA 之下', detail: `柱狀體 ${f2(h)}，較前日${Math.abs(h) > Math.abs(I.macd.hist[i - 1]) ? '擴大' : '收斂'}` });

  const r = I.rsi[i];
  if (r >= 70) out.push({ k: 'RSI', tone: 'warn', label: '超買區', detail: `RSI(14) = ${f2(r)}` });
  else if (r <= 30) out.push({ k: 'RSI', tone: 'warn', label: '超賣區', detail: `RSI(14) = ${f2(r)}` });
  else if (fin(r)) out.push({ k: 'RSI', tone: r >= 50 ? 'up' : 'down', label: r >= 50 ? '偏強（50–70）' : '偏弱（30–50）', detail: `RSI(14) = ${f2(r)}` });

  const K = I.kd.K[i], D = I.kd.D[i], kx = crossed(I.kd.K, I.kd.D, 3, i);
  const zone = K >= 80 ? '高檔' : K <= 20 ? '低檔' : '';
  if (kx) { const g = kx.dir === 'golden'; out.push({ k: 'KD', tone: g ? 'up' : 'down', label: `${zone}${g ? '黃金交叉' : '死亡交叉'}`, detail: `${agoTxt(kx.ago)}，K ${f2(K)} / D ${f2(D)}` }); }
  else if (fin(K)) out.push({ k: 'KD', tone: zone ? 'warn' : K > D ? 'up' : 'down', label: `${zone || '中段'} ${K > D ? 'K > D' : 'K < D'}`, detail: `K ${f2(K)} / D ${f2(D)}` });

  const up = I.bb.up[i], dn = I.bb.dn[i], mid = I.bb.mid[i], pos = (c - dn) / (up - dn);
  if (fin(pos)) {
    const bw = `通道寬 ${((up - dn) / mid * 100).toFixed(1)}%`;
    if (c > up) out.push({ k: '布林', tone: 'warn', label: '突破上軌', detail: `收盤高於上軌 ${fp(up, ref)}，${bw}` });
    else if (c < dn) out.push({ k: '布林', tone: 'warn', label: '跌破下軌', detail: `收盤低於下軌 ${fp(dn, ref)}，${bw}` });
    else out.push({ k: '布林', tone: pos >= 0.5 ? 'up' : 'down', label: pos >= 0.5 ? '通道上半部' : '通道下半部', detail: `位於通道 ${Math.round(pos * 100)}%，上軌 ${fp(up, ref)}／下軌 ${fp(dn, ref)}` });
  }

  const vr = I.v[i] / I.vma20[i], chg = c - I.c[i - 1];
  if (fin(vr) && I.vma20[i] > 0) {
    const label = vr >= 1.5 ? (chg >= 0 ? '價漲量增' : '價跌量增') : vr <= 0.6 ? '量縮' : '量能持平';
    out.push({ k: '量能', tone: vr >= 1.5 ? (chg >= 0 ? 'up' : 'down') : 'flat', label, detail: `成交量為 20 日均量的 ${vr.toFixed(1)} 倍` });
  }
  return out;
}

// 過去處於相同狀態的交易日，之後 HORIZON 天的表現
function backtest(current) {
  const c = state.ind.c, n = c.length - 1, last = n - HORIZON;
  const fwd = (i) => c[i + HORIZON] / c[i] - 1;
  const summarize = (rs, runs) => ({
    days: rs.length, runs,
    upRatio: rs.length ? rs.filter((r) => r > 0).length / rs.length : null,
    mean: rs.length ? rs.reduce((a, r) => a + r, 0) / rs.length : null,
  });
  const all = [];
  for (let i = WARMUP; i <= last; i++) all.push(fwd(i));
  const per = new Map(current.map((s) => [s.k, { rs: [], runs: 0, prev: false }]));
  for (let i = WARMUP; i <= last; i++) {
    const labels = new Map(signalStates(i).map((s) => [s.k, s.label]));
    for (const s of current) {
      const acc = per.get(s.k), match = labels.get(s.k) === s.label;
      if (match) { acc.rs.push(fwd(i)); if (!acc.prev) acc.runs++; }
      acc.prev = match;
    }
  }
  return { baseline: summarize(all, 1), per: new Map([...per].map(([k, a]) => [k, summarize(a.rs, a.runs)])) };
}

function renderSignals() {
  refreshSummary();
  renderTA();
  const B = state.bars, I = state.ind;
  if (!I || B.length < WARMUP + HORIZON + 20) {
    $('#signals').innerHTML = `<li><span class="k">—</span><span class="v"><span class="d">${B.length ? `歷史資料不足 ${WARMUP + HORIZON + 20} 個交易日，無法計算指標與歷史統計` : '載入中…'}</span></span></li>`;
    $('#sigBase').textContent = '';
    return;
  }
  const n = B.length - 1, current = signalStates(n), bt = backtest(current), b = bt.baseline;
  const years = ((Date.parse(B[n].time) - Date.parse(B[WARMUP].time)) / 31557600000).toFixed(1);
  $('#sigBase').innerHTML = `統計期間 ${B[WARMUP].time} 起約 ${years} 年。對照基準：期間內任一交易日收盤買進、持有 ${HORIZON} 個交易日，上漲比例 <b>${(b.upRatio * 100).toFixed(0)}%</b>、平均 ${tpct(b.mean)}。`;
  $('#signals').innerHTML = current.map((s) => {
    const st = bt.per.get(s.k);
    let hist;
    if (!st.days) hist = '過去未出現相同狀態';
    else {
      const few = st.runs < 5 || st.days < 20 ? '・<span class="few">樣本少</span>' : '';
      hist = `過去 ${st.days} 天（${st.runs} 段）處於相同狀態 → ${HORIZON} 日後上漲 <b>${(st.upRatio * 100).toFixed(0)}%</b>、平均 ${tpct(st.mean)}${few}`;
    }
    return `<li><span class="k">${s.k}</span><span class="v"><span class="pill ${s.tone}">${s.label}</span><span class="d num">${s.detail}</span><span class="bt">${hist}</span></span></li>`;
  }).join('');
}
const tpct = (x) => `<span class="${tone(x)}">${pct(x)}</span>`;

// 圖表上方一行：所選區間的報酬與距高點
function renderStats() {
  const B = state.bars, n = B.length;
  if (n < 3 || state.view !== 'daily') { $('#rangeStat').innerHTML = ''; return; }
  const k = state.rangeN && state.rangeN < n ? state.rangeN : n;
  const seg = B.slice(n - k), ref = seg.at(-1).close;
  const ret = ref / seg[0].close - 1, hi = Math.max(...seg.map((x) => x.high));
  let rel = '';
  const rr = relativeReturn(B, state.bench.bars, seg.length - 1);
  if (rr) rel = `・同期${benchName()} ${pct(rr.index)}，<b class="${tone(rr.rel)}">${rr.rel >= 0 ? '強' : '弱'}於大盤 ${pct(Math.abs(rr.rel)).replace('+', '')}</b>`;
  $('#rangeStat').innerHTML = `${seg[0].time} 起 ${seg.length} 個交易日：區間報酬 <b class="${tone(ret)}">${pct(ret)}</b>${rel}・區間最高 ${fp(hi, ref)}，目前距高點 <b>${pct(ref / hi - 1)}</b>`;
}

/* ---------- 報價區 ---------- */
let lastPrice = null;
function renderQuote() {
  const q = state.quotes.get(state.symbol);
  const starred = state.watch.includes(state.symbol);
  $('#starBtn').setAttribute('aria-pressed', starred);
  $('#starBtn').textContent = starred ? '★ 已加入自選' : '☆ 加入自選';
  renderAlertBtn();
  if (!q) {
    $('#qName').textContent = state.symbol || '—';
    $('#qName').className = '';
    $('#qMeta').textContent = '讀取報價中…';
    $('#qLast').textContent = '—'; $('#qChg').textContent = ''; $('#qGrid').innerHTML = ''; $('#book').hidden = true;
    $('#jumpPx').textContent = '';
    return;
  }
  const t = tone(q.change), tw = q.market === 'TW';
  document.title = `${q.name} ${fp(q.price, q.price, tw)} ${pct(q.changePct)}｜K線研究室`;
  // 台股漲停／跌停：名稱上漲色／跌色底並標示
  const lim = tw ? limitState(q) : null;
  $('#qName').innerHTML = `${esc(q.name)}${lim ? `<b class="tk-lim">${lim === 'up' ? '漲停' : '跌停'}</b>` : ''}`;
  $('#qName').className = lim ? `q-lim lim-${lim}` : '';
  $('#qMeta').textContent = [q.code || q.symbol, q.exchange, q.currency, q.date && `${q.date} ${q.time ?? ''} 更新`, `來源 ${q.source === 'TWSE' ? '證交所' : q.source}`].filter(Boolean).join('・');
  const el = $('#qLast');
  el.textContent = fp(q.price, q.price, tw);
  el.className = `last num ${t}`;
  if (lastPrice?.symbol === q.symbol && lastPrice.price !== q.price) {
    el.classList.add(q.price > lastPrice.price ? 'tick-up' : 'tick-down');
    setTimeout(() => el.classList.remove('tick-up', 'tick-down'), 700);
  }
  lastPrice = { symbol: q.symbol, price: q.price };
  $('#qChg').textContent = `${arrow(q.change)} ${fp(Math.abs(q.change), q.price, tw)}  ${pct(q.changePct)}`;
  $('#qChg').className = `chg num ${t}`;
  $('#jumpPx').innerHTML = `<b>${esc(q.name)}</b> <span class="${t}">${fp(q.price, q.price, tw)} ${pct(q.changePct)}</span>`;

  const rel = (v) => (fin(v) && fin(q.prevClose) ? tone(v - q.prevClose) : '');
  const rows = [
    ['開盤', fp(q.open, q.price, tw), rel(q.open)],
    ['最高', fp(q.high, q.price, tw), rel(q.high)],
    ['最低', fp(q.low, q.price, tw), rel(q.low)],
    ['昨收', fp(q.prevClose, q.price, tw), ''],
    ['成交量', `${fv(q.volume)} ${q.volumeUnit ?? ''}`, ''],
    ['振幅', fin(q.high) && fin(q.low) && q.prevClose ? ((q.high - q.low) / q.prevClose * 100).toFixed(2) + '%' : '—', ''],
  ];
  if (fin(q.limitUp)) rows.push(['漲停', fp(q.limitUp, q.price, tw), 'up'], ['跌停', fp(q.limitDown, q.price, tw), 'down']);
  $('#qGrid').innerHTML = rows.map(([a, v, c]) => `<div><dt>${a}</dt><dd class="${c}">${v}</dd></div>`).join('');

  const hasBook = q.bids?.length || q.asks?.length;
  $('#book').hidden = !hasBook;
  if (hasBook) {
    const max = Math.max(1, ...q.bids.map((x) => x.volume || 0), ...q.asks.map((x) => x.volume || 0));
    let h = '';
    for (let i = 0; i < 5; i++) {
      const b = q.bids[i], a = q.asks[i];
      h += `<tr><td class="bv" style="--w:${b ? (b.volume / max * 100).toFixed(0) : 0}%"><span>${b ? fv(b.volume) : ''}</span></td><td class="bp">${b ? fp(b.price, q.price, tw) : ''}</td><td class="ap">${a ? fp(a.price, q.price, tw) : ''}</td><td class="av" style="--w:${a ? (a.volume / max * 100).toFixed(0) : 0}%"><span>${a ? fv(a.volume) : ''}</span></td></tr>`;
    }
    $('#bookBody').innerHTML = h;
    // 委買委賣力道：五檔掛單合計比較（掛單可撤，不等於成交）
    const bp = bookPressure(q.bids, q.asks);
    if (bp) {
      const side = bp.buyShare >= 0.6 ? '<b class="up">買方掛單較多</b>' : bp.buyShare <= 0.4 ? '<b class="down">賣方掛單較多</b>' : '買賣掛單相當';
      $('#bookSum').innerHTML = `<div class="bp-bar" aria-hidden="true"><i class="b" style="flex:${bp.bid}"></i><i class="a" style="flex:${bp.ask}"></i></div>`
        + `<div class="bp-txt">委買 <b>${fv(bp.bid)}</b> 張・委賣 <b>${fv(bp.ask)}</b> 張，${side}${bp.ratio != null ? `（買賣比 ${bp.ratio.toFixed(2)}）` : ''}<span class="bp-note">掛單可隨時撤單，不等於成交，僅供參考</span></div>`;
    } else {
      $('#bookSum').innerHTML = '';
    }
  }
}

/* ---------- 自選股總覽 ---------- */
function renderOv() {
  if (!state.ov.open) return;
  renderOverview({ ...state.ov, watch: state.watch, quotes: state.quotes, current: state.symbol, onPick: (s) => { if (s !== state.symbol) selectSymbol(s); } });
}
async function loadOverview(force = false) {
  const key = state.watch.join(',');
  // 5 分鐘內、清單沒變就不重抓
  if (!force && state.ov.rows && state.ov.key === key && Date.now() - state.ov.fetchedAt < 5 * 60 * 1000) { renderOv(); return; }
  if (!key) { state.ov = { ...state.ov, rows: [], error: null, key }; renderOv(); return; }
  if (state.ov.key !== key) state.ov.rows = null;
  state.ov.error = null;
  renderOv();
  try {
    const d = await api(`/api/overview?symbols=${encodeURIComponent(key)}`);
    state.ov = { ...state.ov, rows: d.rows, fetchedAt: d.fetchedAt, key, error: null };
  } catch (e) {
    state.ov.error = e.message;
  }
  renderOv();
}

// 自選股卡片的 AI 模擬資料：載入後重畫一次卡片
const refreshKronos = () => loadKronos().then((k) => { if (k?.items && k.items !== kronosItems) { kronosItems = k.items; renderTickers(); } });
refreshKronos();
setInterval(refreshKronos, 30 * 60 * 1000); // 頁面開著跨過新預測時也會更新（loadKronos 本身 30 分鐘才重抓）

function renderTickers() {
  if (state.ov.open) {
    renderOv();
    if (state.ov.key !== state.watch.join(',')) loadOverview();
  }
  $('#tickers').innerHTML = state.watch.map((s) => {
    const q = state.quotes.get(s), tw = isTwSym(s);
    // 台股漲停／跌停：卡片整張上漲色／跌色底，並標示文字
    const lim = tw ? limitState(q) : null;
    const price = q ? `<span>${fp(q.price, q.price, tw)}</span> <span class="${tone(q.change)}">${pct(q.changePct)}</span>${lim ? `<b class="tk-lim">${lim === 'up' ? '漲停' : '跌停'}</b>` : ''}` : '<span class="flat">—</span>';
    return `<button class="tk${lim ? ` lim-${lim}` : ''}" type="button" data-s="${esc(s)}" aria-pressed="${s === state.symbol}"><span class="c">${esc(s)}</span><span class="n">${esc(q?.name ?? s)}</span><span class="p num">${price}</span>${kronosItems ? chipModel(modelOf(kronosItems, s), Object.hasOwn(kronosItems, s)) : ''}<span class="x" role="button" aria-label="從自選移除 ${esc(s)}" data-rm="${esc(s)}">×</span></button>`;
  }).join('') || '<span class="flat" style="font-size:13px">還沒有自選股，搜尋後按「加入自選」。</span>';
  // 自選股增減、或中文名稱剛載入時，AI 面板的「我的自選股」區塊跟著更新（價格更新不必重畫）
  const wk = state.watch.map((s) => (state.quotes.get(s)?.name ? s : `${s}?`)).join(',');
  if (wk !== aiWatchKey) { aiWatchKey = wk; aiWatchChanged(); }
}

// 外資在台指期的未平倉淨部位（期交所，前一交易日盤後），附在指數列最後
let lastIndices = [];
async function loadMarket() {
  // 期貨未平倉和現貨買賣超分開抓，一邊失敗不影響另一邊
  const [f, t] = await Promise.allSettled([api('/api/market'), api('/api/inst-total')]);
  if (f.status === 'fulfilled') state.market = f.value.futures;
  if (t.status === 'fulfilled') state.instTotal = t.value;
  renderIndices(lastIndices);
  renderInstMkt();
}

// 大盤三大法人買賣超（上市，億元）：指數列顯示最新一天合計，點開看近 10 個交易日明細
let instMktOpen = store.get('kl-inst-mkt', false);
const yi = (x) => (fin(x) ? `<span class="${tone(x)}">${x > 0 ? '+' : ''}${x.toFixed(1)}</span>` : '—');
function instItem() {
  const d = state.instTotal?.days?.[0];
  if (!d) return '';
  return `<button type="button" class="idx idx-btn" id="instMktBtn" aria-expanded="${instMktOpen}" aria-controls="instMkt" title="上市股票三大法人當日買賣超金額（證交所，盤後約 15:00 公布）"><span class="n">三大法人</span><b class="num ${tone(d.total)}">${d.total > 0 ? '買超' : '賣超'} ${Math.abs(d.total).toFixed(1)} 億</b><span class="num muted">${esc(d.date.slice(5).replace('-', '/'))} ${instMktOpen ? '▴' : '▾'}</span></button>`;
}
function renderInstMkt() {
  const box = $('#instMkt'), days = state.instTotal?.days ?? [];
  box.hidden = !instMktOpen || !days.length;
  if (box.hidden) return;
  const rows = days;
  const sum = (k) => rows.reduce((a, d) => a + d[k], 0);
  box.innerHTML = `<header class="inst-mkt-h"><h3>大盤三大法人買賣超</h3><small>上市股票・單位：億元・正數為買超</small></header>`
    + '<div class="tscroll"><table class="qt num inst-mkt-t"><thead><tr><th>日期</th><th>外資</th><th>投信</th><th>自營商</th><th>合計</th></tr></thead><tbody>'
    + rows.map((d) => `<tr><td>${esc(d.date.slice(5).replace('-', '/'))}</td><td>${yi(d.foreign)}</td><td>${yi(d.trust)}</td><td>${yi(d.dealer)}</td><td><b>${yi(d.total)}</b></td></tr>`).join('')
    + `</tbody><tfoot><tr><td title="近 ${rows.length} 個交易日加總">累計</td><td>${yi(sum('foreign'))}</td><td>${yi(sum('trust'))}</td><td>${yi(sum('dealer'))}</td><td><b>${yi(sum('total'))}</b></td></tr></tfoot></table></div>`
    + `<p class="inst-mkt-f"><small>資料：${esc(state.instTotal.source)}；外資不含外資自營商（已計入自營商），自營商含自行買賣與避險。個股的法人買賣在下方「籌碼」分頁。</small></p>`;
}
$('#indices').addEventListener('click', (e) => {
  if (!e.target.closest('#instMktBtn')) return;
  instMktOpen = !instMktOpen;
  store.set('kl-inst-mkt', instMktOpen);
  renderIndices(lastIndices);
  renderInstMkt();
});

// 大盤（上市）每日成交金額（億元）：指數列顯示今天（盤中是即時累計），點開看近 10 個交易日與 5／20 日平均
let turnOpen = store.get('kl-turn-mkt', false), turnDays = 10;
const yiAmt = (v) => (v >= 10000 ? `${(v / 10000).toFixed(2)} 兆` : `${Math.round(v).toLocaleString('en-US')} 億`);
const avgOf = (arr) => (arr.length ? arr.reduce((a, d) => a + d.value, 0) / arr.length : null);
async function loadTurnover() {
  try { state.turnover = await api('/api/turnover'); } catch { return; }
  renderIndices(lastIndices);
  renderTurnMkt();
  // 委買／委賣統計只在展開時才抓（要向證交所查好幾天）
  if (turnOpen) loadOrderStats();
}
async function loadOrderStats() {
  try { state.orderStats = await api('/api/order-stats'); } catch { state.orderStats ??= { error: true }; }
  renderTurnMkt();
}
// 大盤累計委買／委賣（萬張）：委買張數平常就比委賣多，所以拿「委買是委賣的幾倍」跟前 5 天平均比
function orderStatsHtml() {
  const o = state.orderStats;
  if (!o) return '<p class="turn-sum">大盤委買／委賣統計載入中…</p>';
  if (o.error || !o.days?.length) return '<p class="turn-sum">大盤委買／委賣統計暫時抓不到。</p>';
  const d0 = o.days[0], prev = o.days.slice(1, 6), avg = prev.length ? prev.reduce((a, d) => a + d.ratio, 0) / prev.length : null;
  const wan = (v) => Math.round(v / 1e4).toLocaleString('en-US');
  const vs = avg ? (d0.ratio > avg * 1.03 ? '高於' : d0.ratio < avg * 0.97 ? '低於' : '接近') : '';
  return `<h4 class="turn-h4">大盤委買／委賣<small>（上市累計委託張數，收盤時）</small></h4>`
    + `<p class="turn-sum">${esc(d0.date.slice(5).replace('-', '/'))} 委買 <b>${wan(d0.bidVol)} 萬張</b>、委賣 <b>${wan(d0.askVol)} 萬張</b>，委買是委賣的 <b>${d0.ratio.toFixed(2)} 倍</b>`
    + `${avg ? `，${vs}前 ${prev.length} 天平均 ${avg.toFixed(2)} 倍` : ''}。</p>`
    + '<div class="tscroll"><table class="qt num inst-mkt-t"><thead><tr><th>日期</th><th>委買（萬張）</th><th>委賣（萬張）</th><th>委買÷委賣</th></tr></thead><tbody>'
    + o.days.map((d) => `<tr><td>${esc(d.date.slice(5).replace('-', '/'))}${d.time && d.time < '13:30' ? ` ${esc(d.time.slice(0, 5))}` : ''}</td><td>${wan(d.bidVol)}</td><td>${wan(d.askVol)}</td><td><b>${d.ratio.toFixed(2)}</b></td></tr>`).join('')
    + '</tbody></table></div>'
    + '<p class="inst-mkt-f"><small>委託包含之後撤掉的掛單，只能看出「想買的人多還是想賣的人多」，不等於實際成交；委買張數平常就比委賣多，比值高於平常代表買方掛單比平常積極，低於平常代表賣方比較積極。不是買賣建議。</small></p>';
}
function turnItem() {
  const d = state.turnover?.days?.[0];
  if (!d) return '';
  return `<button type="button" class="idx idx-btn" id="turnMktBtn" aria-expanded="${turnOpen}" aria-controls="turnMkt" title="上市股票當天的總成交金額（證交所）${d.live ? '，盤中為即時累計' : ''}"><span class="n">成交金額</span><b class="num">${yiAmt(d.value)}</b><span class="num muted">${esc(d.date.slice(5).replace('-', '/'))}${d.live ? ' 盤中' : ''} ${turnOpen ? '▴' : '▾'}</span></button>`;
}
function renderTurnMkt() {
  const box = $('#turnMkt'), days = state.turnover?.days ?? [];
  box.hidden = !turnOpen || !days.length;
  if (box.hidden) return;
  const rows = days.slice(0, turnDays);
  // 5／20 日平均不含今天，才能拿今天去比
  const past = days.slice(1), a5 = avgOf(past.slice(0, 5)), a20 = avgOf(past.slice(0, 20)), cur = days[0].value;
  const cmp = (a) => (a ? `<span class="${tone(cur - a)}">${cur >= a ? '+' : ''}${((cur / a - 1) * 100).toFixed(0)}%</span>` : '—');
  box.innerHTML = `<header class="inst-mkt-h"><h3>大盤成交金額</h3><small>上市股票・單位：億元</small></header>`
    + `<p class="turn-sum">${esc(days[0].date.slice(5).replace('-', '/'))}${days[0].live ? `（盤中 ${esc(days[0].time ?? '')}）` : ''} <b>${Math.round(cur).toLocaleString('en-US')} 億</b>，比前 5 日平均 ${a5 ? Math.round(a5).toLocaleString('en-US') : '—'} 億 ${cmp(a5)}、前 20 日平均 ${a20 ? Math.round(a20).toLocaleString('en-US') : '—'} 億 ${cmp(a20)}</p>`
    + '<div class="tscroll"><table class="qt num inst-mkt-t"><thead><tr><th>日期</th><th>成交金額</th><th>比前一日</th><th>加權指數</th><th>漲跌點數</th></tr></thead><tbody>'
    + rows.map((d, i) => {
      const prev = days[i + 1]?.value, diff = prev ? d.value / prev - 1 : null;
      return `<tr><td>${esc(d.date.slice(5).replace('-', '/'))}${d.live ? ' 盤中' : ''}</td><td>${Math.round(d.value).toLocaleString('en-US')}</td>`
        + `<td>${fin(diff) ? `<span class="${tone(diff)}">${diff > 0 ? '+' : ''}${(diff * 100).toFixed(0)}%</span>` : '—'}</td>`
        + `<td>${fin(d.index) ? d.index.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'}</td>`
        + `<td>${fin(d.change) ? `<span class="${tone(d.change)}">${d.change > 0 ? '+' : ''}${Math.round(d.change).toLocaleString('en-US')}</span>` : '—'}</td></tr>`;
    }).join('')
    + `</tbody></table></div><p class="inst-mkt-f"><button type="button" class="btn sm" id="turnMktMore">${turnDays > 10 ? '只看近 10 日' : '顯示近 20 日'}</button>`
    + '<small>資料：證交所每日市場成交資訊；盤中為即時累計金額，收盤後才是全天的數字。成交金額放大代表交易熱絡，不代表漲或跌。</small></p>'
    + orderStatsHtml();
}
$('#indices').addEventListener('click', (e) => {
  if (!e.target.closest('#turnMktBtn')) return;
  turnOpen = !turnOpen;
  store.set('kl-turn-mkt', turnOpen);
  renderIndices(lastIndices);
  renderTurnMkt();
  if (turnOpen && !state.orderStats?.days) loadOrderStats();
});
$('#turnMkt').addEventListener('click', (e) => {
  if (!e.target.closest('#turnMktMore')) return;
  turnDays = turnDays > 10 ? 10 : 20;
  renderTurnMkt();
});
function marketItem() {
  const f = state.market?.foreign;
  if (!f || !fin(f.oiNet)) return '';
  const t = `外資在台指期的未平倉淨部位（${state.market.date ?? ''} 盤後，期交所）。淨空代表外資整體偏向避險或看空，淨多則相反；當日增減 ${f.tradeNet > 0 ? '+' : ''}${fv(f.tradeNet)} 口`;
  return `<span class="idx" title="${esc(t)}"><span class="n">外資台指期</span><b class="num ${tone(f.oiNet)}">${f.oiNet < 0 ? '淨空' : '淨多'} ${fv(Math.abs(f.oiNet))} 口</b><span class="num muted">${esc((state.market.date ?? '').slice(5).replace('-', '/'))}</span></span>`;
}
function renderIndices(list) {
  lastIndices = list;
  $('#indices').innerHTML = list.map((q) => { const d = q.exchange === '期貨' ? 0 : 2; return `<span class="idx"${q.contract ? ` title="${esc(q.contract)}・${esc(q.date || '')} ${esc(q.time || '')}"` : ''}><span class="n">${esc(q.name)}</span><b class="num">${q.price?.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) ?? '—'}</b><span class="num ${tone(q.change)}">${arrow(q.change)} ${q.change == null ? '—' : d ? f2(Math.abs(q.change)) : Math.abs(q.change).toFixed(0)} (${pct(q.changePct)})</span></span>`; }).join('') + marketItem() + instItem() + turnItem();
}

function renderStatus() {
  const el = $('#status');
  const q = state.quotes.get(state.symbol);
  const time = state.lastOk ? state.lastOk.toLocaleTimeString('zh-TW', { hour12: false }) : '';
  el.className = 'status';
  let label;
  if (state.err) { el.classList.add('err'); label = `連線中斷，重試中（${state.err}）`; }
  else if (q?.marketState === 'open') { el.classList.add('open'); label = `盤中即時・${time}`; }
  else if (q?.marketState === 'pre') label = `盤前・${time}`;
  else label = `已收盤・${time}`;
  el.querySelector('span').textContent = label;
}

/* ---------- 資料載入 ---------- */
function rebuildIdx() { state.idx.clear(); state.bars.forEach((b, i) => state.idx.set(b.time, i)); }

async function loadIntraday() {
  try {
    const it = await api(`/api/intraday?symbol=${encodeURIComponent(state.symbol)}`);
    if (it.symbol !== state.symbol) return;
    state.intra = it;
    if (state.view === 'intraday') { drawIntraday(); renderIntraLegend(null); }
  } catch (e) {
    if (state.view === 'intraday') showChartMsg(e.message);
  }
}

function renderFund() {
  refreshSummary();
  renderFundamentals({
    fund: state.fund,
    error: state.fundErr,
    bars: state.bars,
    indexBars: isTwSym(state.symbol) ? state.twiiBars : null,
    quote: state.quotes.get(state.symbol),
    officialPer: state.chips?.valuation?.data?.at(-1) ?? null, // 證交所公布的本益比
  });
}

function miniChartOpts() {
  const o = baseOpts();
  return { ...o, timeScale: { ...o.timeScale, timeVisible: false, rightOffset: 2 }, handleScroll: false, handleScale: false };
}
function renderChipsNow() {
  refreshSummary();
  renderChips({ chips: state.chips, error: state.chipsErr, bars: state.bars, quote: state.quotes.get(state.symbol), palette, chartOpts: miniChartOpts });
  if (state.k5) renderDT(); // 當沖指標裡的前一日當沖比率來自籌碼資料
}
async function loadChips(sym, seq) {
  try {
    const c = await api(`/api/chips?symbol=${encodeURIComponent(sym)}`);
    if (seq !== state.loadSeq) return;
    state.chips = c;
  } catch (e) {
    if (seq !== state.loadSeq) return;
    state.chipsErr = e.message;
  }
  renderChipsNow();
  if (state.fund) renderFund(); // 季報摘要改用證交所本益比
}

function renderLongTermNow() {
  refreshSummary();
  renderEtf(); // 近 12 個月配息來自長期資料的股利紀錄
  renderLongTerm({ longterm: state.longterm, error: state.longtermErr, quote: state.quotes.get(state.symbol) });
}
async function loadLongTerm(sym, seq) {
  try {
    const d = await api(`/api/longterm?symbol=${encodeURIComponent(sym)}`);
    if (seq !== state.loadSeq) return;
    state.longterm = d;
  } catch (e) {
    if (seq !== state.loadSeq) return;
    state.longtermErr = e.message;
  }
  renderLongTermNow();
  if (state.view === 'daily') applyMarkers();
}

function renderNewsNow() {
  renderNews({ news: state.news, error: state.newsErr, profile: state.profile, bars: state.bars, tw: isTwSym(state.symbol) });
}

// 產業比較：個股 vs 類股指數 vs 加權指數。只有台股一般股票有；抓不到就整塊不顯示
// ETF：折溢價、受益權單位數、前十大成分股、近 12 個月配息。代號 00 開頭才查
async function loadEtf(sym, seq) {
  if (!/^00/.test(sym)) return;
  try {
    const r = await api(`/api/etf?symbol=${encodeURIComponent(sym)}`);
    if (seq !== state.loadSeq) return;
    state.etf = r;
  } catch { return; }
  renderEtf();
  refreshSummary();
}
function renderEtf() {
  const r = state.etf;
  if (!r) return;
  const n = r.nav, parts = [];
  if (n && fin(n.nav)) {
    const p = n.premium;
    parts.push(`市價 <b>${n.price}</b>、預估淨值 <b>${n.nav}</b>${fin(p) ? (p >= 0 ? `，溢價 <b class="${p >= 0.01 ? 'down' : ''}">${(p * 100).toFixed(2)}%</b>` : `，折價 <b class="${p <= -0.01 ? 'up' : ''}">${(-p * 100).toFixed(2)}%</b>`) : ''}`);
    if (fin(n.units)) {
      const u = (x) => (Math.abs(x) >= 1e8 ? `${(x / 1e8).toFixed(2)} 億` : `${Math.round(x / 1e4).toLocaleString('zh-TW')} 萬`);
      parts.push(`受益權單位 ${u(n.units)}${fin(n.unitsChange) && n.unitsChange ? `，較前日 <span class="${tone(n.unitsChange)}">${n.unitsChange > 0 ? '+' : '−'}${u(Math.abs(n.unitsChange))}</span>（${n.unitsChange > 0 ? '資金流入' : '資金流出'}）` : ''}`);
    }
    $('#etfAsOf').textContent = n.date ? `${n.date.slice(5)} ${n.time ?? ''}` : '';
  }
  // 近 12 個月配息：長期體質的股利紀錄
  const divs = (state.longterm?.dividends?.data ?? []).filter((d) => Date.now() - Date.parse(d.exDate) <= 365 * 86400 * 1000 && d.cash > 0);
  const px = state.quotes.get(state.symbol)?.price ?? n?.price;
  if (divs.length) {
    const cash = divs.reduce((a, d) => a + d.cash, 0);
    parts.push(`近 12 個月配息 ${divs.length} 次、合計 <b>${+cash.toFixed(3)} 元</b>${fin(px) && px > 0 ? `，以現價計殖利率約 ${(cash / px * 100).toFixed(2)}%` : ''}`);
  }
  $('#etfSum').innerHTML = parts.length ? parts.join('；') + '。' : '<span class="f-err">暫時沒有淨值資料</span>';
  const h = r.holdings?.holdings ?? [];
  $('#etfHoldBlock').hidden = !h.length;
  if (h.length) {
    const max = Math.max(...h.map((x) => x.weight || 0), 0.0001);
    $('#etfHold').innerHTML = '<thead><tr><th>成分股</th><th>比重</th></tr></thead><tbody>'
      + h.slice(0, 10).map((x) => `<tr><td>${/^\d{4}/.test(x.symbol) ? `<a href="#${esc(x.symbol)}">${esc(x.name)}</a> <small>${esc(x.symbol)}</small>` : esc(x.name)}</td>`
        + `<td class="etf-w" style="--w:${((x.weight || 0) / max * 100).toFixed(1)}%">${fin(x.weight) ? (x.weight * 100).toFixed(2) + '%' : '—'}</td></tr>`).join('') + '</tbody>';
  }
  $('#etfCard').hidden = false;
}

// 處置股、注意股、除權息、停資停券：名稱旁顯示標記，詳細內容列在綜合評語的近期事件
async function loadEvents(sym, seq) {
  try {
    const r = await api(`/api/events?symbol=${encodeURIComponent(sym)}`);
    if (seq !== state.loadSeq) return;
    state.events = r;
  } catch { return; }
  renderFlags();
  refreshSummary();
  if (state.k5) renderDT(); // 當沖條件檢查要看是否為處置／注意股
}
function renderFlags() {
  const ev = state.events?.events ?? [];
  const seen = new Set();
  $('#qFlags').innerHTML = ev.filter((e) => !seen.has(e.label) && seen.add(e.label))
    .map((e) => `<span class="q-flag ${e.level}" title="${esc(e.text)}">${esc(e.title)}</span>`).join('');
}

async function loadSector(sym, seq) {
  $('#sectorBlock').hidden = true;
  if (!isTwSym(sym) || /^00/.test(sym)) return;
  try {
    const r = await api(`/api/sector?symbol=${encodeURIComponent(sym)}`);
    if (seq !== state.loadSeq) return;
    state.sector = r;
  } catch { return; }
  renderSector();
  refreshSummary();
}
function renderSector() {
  const r = state.sector;
  if (!r) return;
  const cell = (v) => (fin(v) ? `<td class="${tone(v)}">${pct(v)}</td>` : '<td>—</td>');
  const diff = (a, b) => (fin(a) && fin(b) ? a - b : null);
  const rows = r.rows.filter((x) => fin(x.stock));
  if (!rows.length) return;
  const idxName = r.index.replace('類指數', '類股');
  $('#sectorTable').innerHTML = `<thead><tr><th>期間</th><th>${esc(r.name)}</th><th>${esc(idxName)}</th><th>加權指數</th><th>相對類股</th></tr></thead><tbody>`
    + rows.map((x) => `<tr><td>近 ${x.days} 日</td>${cell(x.stock)}${cell(x.sector)}${cell(x.market)}${cell(diff(x.stock, x.sector))}</tr>`).join('') + '</tbody>';
  $('#sectorTitle').textContent = `產業比較・${r.industry}`;
  $('#sectorNote').textContent = `以 ${r.asOf} 收盤計算，類股指數取自證交所。「相對類股」為正代表同期間漲得比同產業多（或跌得比較少）。${r.note ? r.note + '。' : ''}`;
  $('#sectorBlock').hidden = false;
}

async function loadProfile(sym, seq) {
  try {
    const p = await api(`/api/profile?symbol=${encodeURIComponent(sym)}`);
    if (seq !== state.loadSeq) return;
    state.profile = p;
  } catch (e) {
    if (seq !== state.loadSeq) return;
    state.profileErr = e.message;
  }
  renderProfile({ profile: state.profile, error: state.profileErr });
  renderNewsNow(); // 新聞區的「合作／訂單」分頁與合作對象來自 profile
}

async function loadNews(sym, seq) {
  try {
    const n = await api(`/api/news?symbol=${encodeURIComponent(sym)}`);
    if (seq !== state.loadSeq) return;
    state.news = n;
  } catch (e) {
    if (seq !== state.loadSeq) return;
    state.newsErr = e.message;
  }
  renderNewsNow();
  refreshSummary();
  if (state.view === 'daily') applyMarkers();
}

/* ---------- 比較基準（相對大盤強弱） ---------- */
const benchSymbol = (sym) => (isTwSym(sym) ? '^TWII' : '^GSPC');
// 背景預先載入自選股的財報、籌碼、長期資料（FinMind 每次要 2～4 秒）。伺服器有快取，之後切過去幾乎不用等。
// 等目前這檔載完 8 秒後才開始；一次一檔、每檔間隔 2 秒、最多 8 檔，同一次瀏覽每檔只預載一次
const prefetched = new Set();
let prefetchTimer = null;
function schedulePrefetch() {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(async () => {
    const list = state.watch.filter((x) => isTwSym(x) && x !== state.symbol && !prefetched.has(x)).slice(0, 8);
    for (const x of list) {
      if (document.hidden) break;
      prefetched.add(x);
      const e = encodeURIComponent(x);
      await Promise.allSettled(['fundamentals', 'chips', 'longterm'].map((p) => api(`/api/${p}?symbol=${e}`)));
      await new Promise((r) => setTimeout(r, 2000));
    }
  }, 8000);
}

// 加權指數日 K：相對強弱與法說會反應共用同一次請求（失敗時清掉，下次再試）
let twiiReq = null;
const getTwii = () => (twiiReq ??= api('/api/history?symbol=%5ETWII')
  .then((h) => { state.twiiBars = h.bars; return h; })
  .catch((e) => { twiiReq = null; throw e; }));
function benchName() { return state.bench.sym === '^GSPC' ? 'S&P 500' : '加權指數'; }
async function loadBench(sym, seq) {
  const b = benchSymbol(sym);
  if (state.bench.sym === b && state.bench.bars) return;
  state.bench = { sym: null, bars: null }; // 台股、美股切換時先清掉，避免拿錯的指數比較
  try {
    const h = b === '^TWII' ? await getTwii() : await api(`/api/history?symbol=${encodeURIComponent(b)}`);
    state.bench = { sym: b, bars: h.bars };
  } catch { return; }
  if (seq !== state.loadSeq) return;
  renderStats();
  refreshSummary();
  if (state.view === 'daily' && state.sub === 'rs') keepRange(drawDaily);
  renderLegend(null);
}

async function loadFundamentals(sym, seq) {
  try {
    const [f] = await Promise.all([
      api(`/api/fundamentals?symbol=${encodeURIComponent(sym)}`),
      isTwSym(sym) && !state.twiiBars
        ? getTwii().catch(() => {})
        : null,
    ]);
    if (seq !== state.loadSeq) return;
    state.fund = f;
  } catch (e) {
    if (seq !== state.loadSeq) return;
    state.fundErr = e.message;
  }
  renderFund();
  if (state.view === 'daily') applyMarkers();
}

async function selectSymbol(sym) {
  sym = sym.toUpperCase();
  const seq = ++state.loadSeq;
  state.symbol = sym;
  history.replaceState(null, '', '#' + sym);
  store.set('kl-last', sym); // 登入跳轉回來時網址沒有 #代號，用這個回到原本的股票
  ta = null; // 避免切換股票時短暫畫出上一檔的支撐壓力
  state.bars = []; state.ind = null; state.hist = null; state.intra = null; lastPrice = null;
  $('#alertForm').hidden = true; $('#alertBtn').setAttribute('aria-expanded', false);
  state.fund = null; state.fundErr = null; state.chips = null; state.chipsErr = null; state.news = null; state.newsErr = null; state.longterm = null; state.longtermErr = null; state.profile = null; state.profileErr = null; state.sector = null; state.events = null; renderFlags(); state.etf = null; $('#etfCard').hidden = true;
  clear(main, mainReg); clear(sub, subReg);
  showChartMsg('載入中…');
  renderTickers(); renderQuote(); renderLegend(null); renderSignals(); $('#rangeStat').innerHTML = '';
  resetFundamentals(); resetChips(); resetNews(); renderFund(); renderChipsNow();
  renderNews({ news: null, profile: null });
  renderProfile({ profile: null });
  loadProfile(sym, seq);
  loadSector(sym, seq);
  loadEvents(sym, seq);
  state.k5 = null; state.dt = null; renderDT(); loadK5(sym);
  state.kb = {};
  if (KV[state.view] && state.view !== 'k5') { clear(main, mainReg); clear(sub, subReg); showChartMsg('載入中…'); loadBars(state.view); }
  loadEtf(sym, seq);
  renderLongTermNow();
  loadNews(sym, seq);
  loadLongTerm(sym, seq);
  loadBench(sym, seq);
  loadFundamentals(sym, seq);
  loadChips(sym, seq);
  schedulePrefetch();

  const enc = encodeURIComponent(sym);
  const [hr, qr] = await Promise.allSettled([api(`/api/history?symbol=${enc}`), api(`/api/quote?symbols=${enc}`)]);
  if (seq !== state.loadSeq) return;

  const q = qr.status === 'fulfilled' ? qr.value.quotes[0] : null;
  if (q && !q.error) state.quotes.set(sym, q);
  renderQuote(); renderTickers();
  if (state.longterm) renderLongTermNow(); // 長期體質比報價先回來時，補算殖利率

  if (hr.status === 'rejected') {
    showChartMsg(q?.error || hr.reason.message);
    $('#signals').innerHTML = '';
    poll();
    return;
  }
  state.hist = hr.value;
  state.bars = hr.value.bars.slice();
  if (q && !q.error) mergeLive(state.bars, q);
  state.ind = compute(state.bars);
  rebuildIdx();
  if (state.view === 'daily') {
    if (state.bars.length) hideChartMsg(); else showChartMsg('沒有歷史資料');
    drawDaily(); setRange(); renderLegend(null);
  } else if (state.view === 'intraday') {
    await loadIntraday();
  }
  renderSignals(); renderStats();
  if (state.k5) renderDT(); // 當沖比率與條件檢查要用日 K
  // 基本面、籌碼比 K 線先回來時，補算需要股價的部分（法說會反應、成交量占比）
  if (state.fund) renderFund();
  if (state.chips) renderChipsNow();
  if (state.news) renderNewsNow(); // 新聞的「股價反應」要用日 K
  poll();
}

// 盤中收到新報價：只更新最後一根 K 棒與相關指標，不重畫整張圖
function applyLiveQuote() {
  const q = state.quotes.get(state.symbol);
  if (!q || !state.bars.length) return;
  const before = state.bars.length;
  const prevLast = JSON.stringify(state.bars.at(-1));
  if (!mergeLive(state.bars, q)) return;
  if (state.bars.length === before && JSON.stringify(state.bars.at(-1)) === prevLast) return;
  state.ind = compute(state.bars);
  if (state.bars.length !== before) rebuildIdx();
  if (state.view === 'daily') {
    updateLast(mainReg); updateLast(subReg);
    renderLegend(null);
  }
  renderSignals(); renderStats();
}

let timer = null;
async function poll() {
  clearTimeout(timer);
  // 背景分頁平常不更新；有設到價提醒時改成每 30 秒檢查一次
  const bg = document.hidden;
  if ((bg && !Object.keys(state.alerts).length) || !state.symbol) return;
  const syms = [...new Set([state.symbol, ...state.watch, ...Object.keys(state.alerts)])];
  try {
    // 伺服器一次最多回 40 檔報價，自選股多時分批抓
    const batches = [];
    for (let i = 0; i < syms.length; i += 40) batches.push(syms.slice(i, i + 40));
    const [qrs, ir] = await Promise.all([
      Promise.all(batches.map((b, i) => api(`/api/quote?symbols=${encodeURIComponent(b.join(','))}`).catch((e) => { if (i === 0) throw e; return { quotes: [] }; }))),
      api('/api/indices').catch(() => null),
    ]);
    const qr = { quotes: qrs.flatMap((r) => r.quotes) };
    qr.quotes.forEach((q) => { if (q && !q.error) state.quotes.set(q.symbol, q); });
    checkAlerts();
    if (ir) renderIndices(ir.indices);
    state.err = null;
    state.lastOk = new Date();
    renderQuote(); renderTickers(); applyLiveQuote(); refreshSummary();
    if (state.ov.open) loadOverview(); // 超過 5 分鐘才會真的重抓
    loadIdxCharts(); // 沒展開或一分鐘內抓過就不動
    if (state.view === 'intraday' && state.quotes.get(state.symbol)?.marketState === 'open') loadIntraday();
    // 5 分 K 與當沖指標：盤中每 30 秒重抓；報價每次都會更新現價相關的數字
    if (state.quotes.get(state.symbol)?.marketState === 'open' && Date.now() - k5At > 30000) loadK5(state.symbol);
    else renderDT();
    if (KV[state.view]?.intraday && state.view !== 'k5' && state.quotes.get(state.symbol)?.marketState === 'open' && Date.now() - (state.kb[state.view]?.at ?? 0) > 60000) loadBars(state.view);
    // 週／月 K 的最後一根跟著即時報價更新
    if (KV[state.view] && !KV[state.view].intraday && state.kb[state.view]) { drawBars(true); renderBarsLegend(null); }
  } catch (e) {
    state.err = e.message;
  }
  renderStatus();
  const open = syms.some((s) => state.quotes.get(s)?.marketState === 'open');
  timer = setTimeout(poll, bg ? 30000 : state.err ? 10000 : open ? 5000 : 60000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
// 下半部分頁：一次只顯示一頁，記住上次選的
function showPanel(name) {
  document.querySelectorAll('#secTabs [role=tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.p === name));
  document.querySelectorAll('.sec-panel').forEach((p) => { p.hidden = p.id !== `panel-${name}`; });
  store.set('kl-panel', name);
  // 迷你圖表在隱藏時量不到寬度，切到該頁後重畫一次
  if (name === 'chips') renderChipsNow();
}
$('#secTabs').addEventListener('click', (e) => { const t = e.target.closest('[role=tab]'); if (t) showPanel(t.dataset.p); });
showPanel(['company', 'fund', 'chips', 'long'].includes(store.get('kl-panel')) ? store.get('kl-panel') : 'company');

// 快速跳轉列：下方分頁的按鈕會先切到該頁再捲過去
$('#jump').addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  if (b.dataset.p) showPanel(b.dataset.p);
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.getElementById(b.dataset.go).scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
});
// 報價卡整張捲到畫面上方之後，跳轉列左邊顯示股名與現價（捲動時每個畫面更新最多檢查一次）
let jumpTick = false;
function checkJump() {
  jumpTick = false;
  $('#jump').classList.toggle('stuck', $('.card.quote').getBoundingClientRect().bottom < 0);
}
addEventListener('scroll', () => { if (!jumpTick) { jumpTick = true; requestAnimationFrame(checkJump); } }, { passive: true });
checkJump();

// 自選股總覽表：展開才載入，記住展開狀態
function setOvOpen(on) {
  state.ov.open = on;
  $('#ovCard').hidden = !on;
  $('#ovToggle').setAttribute('aria-expanded', on);
  $('#ovToggle').textContent = on ? '收起總覽表' : '展開總覽表';
  store.set('kl-ov-open', on);
  if (on) loadOverview();
}
$('#ovToggle').addEventListener('click', () => setOvOpen(!state.ov.open));
setOvOpen(store.get('kl-ov-open', false));

// 大盤／台指期當日走勢：展開才載入，之後跟著輪詢最多每分鐘更新一次。
// 後端的時間是「台北時間當成 UTC」，所以這裡一律用 UTC 顯示時:分
const idxBig = { key: null, c: null, mode: store.get('kl-idx-mode', 'line'), per: store.get('kl-idx-per', 'd'), cand: new Map(), shown: null }; // 放大中的走勢圖；mode：line 走勢／candle K 線
const idxc = { open: false, series: null, charts: new Map(), at: 0, busy: false, range: store.get('kl-idx-range', '1d') };
const hhmm = (t) => { const d = new Date(t * 1000); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
// 走勢圖的時間：當日是秒數（時:分），1 月以上是日期字串或 {year, month, day}（月/日）
// 1 年以上是週線，顯示 年/月 才分得出是哪一年
const mdOf = (t) => { const d = new Date(t * 1000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
const miniTime = (t) => {
  if (typeof t === 'number') return idxc.range === '5d' ? `${mdOf(t)} ${hhmm(t)}` : hhmm(t);
  const [y, m, d] = typeof t === 'string' ? t.split('-').map(Number) : [t.year, t.month, t.day];
  return idxc.range.endsWith('y') ? `${y}/${m}` : `${m}/${d}`;
};
const alpha = (c, a) => (/^#[0-9a-f]{6}$/i.test(c) ? c + a : c);
function miniOpts() {
  const p = palette();
  return {
    autoSize: true,
    layout: { background: { type: 'solid', color: p.panel }, textColor: p.muted, fontFamily: 'IBM Plex Mono, ui-monospace, monospace', fontSize: 10 },
    grid: { vertLines: { visible: false }, horzLines: { color: p.line } },
    // 手機上兩欄很窄，價格軸會擠掉一半寬度；上方標題已有價格與高低點，就不顯示軸
    rightPriceScale: { visible: innerWidth > 600, borderVisible: false, scaleMargins: { top: 0.12, bottom: 0.08 } },
    timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, fixLeftEdge: true, fixRightEdge: true, tickMarkFormatter: (t, type) => (typeof t === 'number' && idxc.range === '5d' ? (type <= 2 ? mdOf(t) : hhmm(t)) : miniTime(t)) },
    localization: { locale: 'zh-TW', timeFormatter: (t) => miniTime(t) },
    crosshair: { mode: LC.CrosshairMode.Magnet },
    handleScroll: false, handleScale: false,
  };
}
function renderIdxCharts() {
  const box = $('#idxCharts');
  const list = (idxc.series || []).filter((x) => x.points.length);
  const keys = idxc.range + ':' + list.map((x) => x.key).join();
  if (box.dataset.keys !== keys) {
    idxc.charts.forEach((c) => c.chart.remove());
    idxc.charts.clear();
    box.dataset.keys = keys;
    if (!list.length) { box.innerHTML = '<p class="idx-empty">目前沒有走勢資料</p>'; return; }
    box.innerHTML = list.map((x) => `<div class="mini"><div class="mini-h" data-k="${esc(x.key)}"></div><div class="mini-c" data-c="${esc(x.key)}"></div></div>`).join('');
    list.forEach((x) => idxc.charts.set(x.key, { chart: LC.createChart(box.querySelector(`[data-c="${x.key}"]`), miniOpts()), s: null }));
  }
  for (const x of list) {
    const c = idxc.charts.get(x.key);
    c.chart.applyOptions(miniOpts());
    $(`#idxCharts [data-k="${x.key}"]`).innerHTML = paintIdx(c, x, true);
  }
  if (idxBig.key) openIdxBig(idxBig.key, true); // 放大圖開著時一起更新，保留目前的縮放位置
}
// 把一個指數畫到圖上（小圖與放大圖共用），回傳標題列的 HTML。candles 有給時畫 K 線（放大圖用）
function paintIdx(c, x, fit, candles = null) {
  const p = palette(), d = x.key.startsWith('TXF') ? 0 : 2;
  const base = x.prevClose ?? x.points[0].price, last = x.points.at(-1).price, chg = last - base;
  if (c.s) c.chart.removeSeries(c.s);
  if (c.v) { c.chart.removeSeries(c.v); c.v = null; }
  // 每分鐘成交量（大盤是成交金額）長條：比前一分鐘漲用漲色、跌用跌色。只有當日走勢有
  const hasVol = (!x.range || x.range === '5d') && x.points.some((q) => q.vol > 0);
  if (candles) paintCandles(c, candles, base, d, fit);
  else {
  c.chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.12, bottom: hasVol ? 0.36 : 0.08 } });
  if (hasVol) {
    c.v = c.chart.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
    c.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.68, bottom: 0 }, visible: false });
    // 開盤、收盤集合競價那一分鐘的量是平常的幾十倍，會把其他長條壓扁；高度最多畫到中位數的 4 倍
    const vs = x.points.filter((q) => Number.isFinite(q.vol));
    const sorted = vs.map((q) => q.vol).filter((v) => v > 0).sort((a, b) => a - b);
    const cap = (sorted[sorted.length >> 1] || 1) * 4;
    c.v.setData(vs.map((q, i) => ({
      time: q.time, value: Math.min(q.vol, cap), color: alpha(i && q.price < vs[i - 1].price ? p.down : p.up, '99'),
    })));
  }
  // 高於基準的部分用漲色、低於的用跌色：當日的基準是昨收（期貨為參考價），1 月以上是期間起點的收盤
  c.s = c.chart.addBaselineSeries({
    baseValue: { type: 'price', price: base }, lineWidth: 2, priceLineVisible: false,
    topLineColor: p.up, topFillColor1: alpha(p.up, '40'), topFillColor2: alpha(p.up, '08'),
    bottomLineColor: p.down, bottomFillColor1: alpha(p.down, '08'), bottomFillColor2: alpha(p.down, '40'),
    priceFormat: { type: 'price', precision: d, minMove: 10 ** -d },
  });
  c.s.setData(x.points.map((q) => ({ time: q.time, value: q.price })));
  c.s.createPriceLine({ price: base, color: p.muted, lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: false });
  if (fit) c.chart.timeScale().fitContent();
  }
  // 高低點用交易所公布的值（1 分鐘線只有每分鐘收盤，會漏掉盤中極值）
  const hi = x.high ?? Math.max(...x.points.map((q) => q.price)), lo = x.low ?? Math.min(...x.points.map((q) => q.price));
  const fmt = (v) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const span = x.range ? `<span class="num ${tone(chg)}">${pct(chg / base)}</span>` : '';
  return `<span class="n">${esc(x.name)}</span><b class="num ${tone(chg)}">${fmt(last)} ${arrow(chg)}${fmt(Math.abs(chg))}</b>${span}`
    + `<span class="num r">${x.range ? `${esc(miniTime(x.from))} 起・` : ''}高 ${fmt(hi)}・低 ${fmt(lo)}${hasVol ? `・${x.volUnit === '億' ? '成交' : '量'} ${Math.round(x.points.reduce((a, q) => a + (q.vol || 0), 0)).toLocaleString('en-US')} ${esc(x.volUnit || '')}` : ''}</span>`;
}

// K 線：漲（收≥開）用漲色、跌用跌色；下方成交量長條同色，集合競價那根一樣限高
function paintCandles(c, candles, base, d, fit) {
  const p = palette();
  const hasVol = candles.some((b) => b.vol > 0);
  c.chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.08, bottom: hasVol ? 0.3 : 0.06 } });
  const col = (b) => (b.close >= b.open ? p.up : p.down);
  if (hasVol) {
    c.v = c.chart.addHistogramSeries({ priceScaleId: 'vol', priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false });
    c.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.74, bottom: 0 }, visible: false });
    const sorted = candles.map((b) => b.vol).filter((v) => v > 0).sort((a, b) => a - b);
    const cap = (sorted[sorted.length >> 1] || 1) * 4;
    c.v.setData(candles.map((b) => ({ time: b.time, value: Math.min(b.vol || 0, cap), color: alpha(col(b), '99') })));
  }
  c.s = c.chart.addCandlestickSeries({
    upColor: p.up, downColor: p.down, borderUpColor: p.up, borderDownColor: p.down, wickUpColor: p.up, wickDownColor: p.down,
    priceLineVisible: false, priceFormat: { type: 'price', precision: d, minMove: 10 ** -d },
  });
  c.s.setData(candles.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
  c.s.createPriceLine({ price: base, color: p.muted, lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: false });
  if (fit) c.chart.timeScale().fitContent();
}
// 1～6 個月的日 K 可以合併成週 K（每週一開始；開＝第一天開盤、收＝最後一天收盤）
const PER_RANGES = ['1mo', '3mo', '6mo'];
const idxWeekly = () => PER_RANGES.includes(idxc.range) && idxBig.per === 'w';
function toWeekly(bars) {
  const out = [];
  for (const b of bars) {
    const d = new Date(`${b.time}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // 這週的星期一
    const wk = d.toISOString().slice(0, 10), last = out.at(-1);
    if (last?.wk === wk) { last.high = Math.max(last.high, b.high); last.low = Math.min(last.low, b.low); last.close = b.close; last.end = b.time; }
    else out.push({ wk, time: b.time, end: b.time, open: b.open, high: b.high, low: b.low, close: b.close });
  }
  return out;
}
// 放大圖的 K 線資料：當日向伺服器拿 5 分 K（1 分鐘內不重抓）；1 月以上直接用日／週線的開高低收
function idxCandles(x) {
  if (x.range) {
    const bars = x.points.filter((q) => Number.isFinite(q.open) && Number.isFinite(q.high) && Number.isFinite(q.low))
      .map((q) => ({ time: q.time, open: q.open, high: q.high, low: q.low, close: q.price, vol: q.vol }));
    return idxWeekly() ? toWeekly(bars) : bars;
  }
  const c = idxBig.cand.get(x.key);
  const had = !!c?.list?.length;
  if (had && Date.now() - c.at < 60000) return c.list;
  if (!c?.busy) {
    idxBig.cand.set(x.key, { list: c?.list ?? [], at: c?.at ?? 0, busy: true });
    api(`/api/index-candles?key=${encodeURIComponent(x.key)}`)
      .then((r) => idxBig.cand.set(x.key, { list: r.candles || [], at: Date.now() }))
      .catch(() => idxBig.cand.set(x.key, { list: c?.list ?? [], at: Date.now() }))
      .then(() => { if (idxBig.key === x.key && idxBig.mode === 'candle') openIdxBig(x.key, had); });
  }
  return had ? c.list : null;
}

// ---------- 點小圖放大：可縮放、拖曳，游標（手機按住）顯示該時間點的價格與成交量 ----------
function bigOpts() {
  return {
    ...miniOpts(),
    rightPriceScale: { visible: true, borderVisible: false },
    handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    crosshair: { mode: LC.CrosshairMode.Magnet },
  };
}
function openIdxBig(key, refresh = false) {
  const x = (idxc.series || []).find((s) => s.key === key);
  const dlg = $('#idxBig');
  if (!x?.points.length) { if (refresh) closeIdxBig(); return; }
  if (!refresh || !idxBig.c) {
    closeIdxBig(false);
    if (!dlg.open) dlg.showModal(); // 先打開才量得到圖的寬度，fitContent 才會把整段畫進來
    idxBig.c = { chart: LC.createChart($('#idxBigChart'), bigOpts()), s: null, v: null };
    idxBig.c.chart.subscribeCrosshairMove((prm) => idxBigInfo(prm));
  }
  idxBig.key = key;
  idxBig.c.chart.applyOptions(bigOpts());
  $('#idxBigMode').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.m === idxBig.mode));
  // 日 K／週 K 切換：只有 K 線模式、期間 1～6 個月時顯示
  $('#idxBigPer').hidden = !(idxBig.mode === 'candle' && PER_RANGES.includes(idxc.range));
  $('#idxBigPer').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.p === idxBig.per));
  const candles = idxBig.mode === 'candle' ? idxCandles(x) : null;
  // K 線還在載入（或沒有資料）時先畫走勢線
  idxBig.shown = candles?.length ? candles : null;
  $('#idxBigHead').innerHTML = paintIdx(idxBig.c, x, !refresh || (idxBig.mode === 'candle' && !refresh), idxBig.shown);
  idxBigInfo(null);
}
// 游標所在時間點的價格與成交量（實際數字，不是長條的顯示高度）
function idxBigInfo(prm) {
  const x = (idxc.series || []).find((s) => s.key === idxBig.key);
  const el = $('#idxBigInfo');
  if (!x) return;
  const d = x.key.startsWith('TXF') ? 0 : 2, base = x.prevClose ?? x.points[0].price;
  const nf = (v) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const volTxt = (v) => (Number.isFinite(v) && (!x.range || x.range === '5d') ? `・${x.volUnit === '億' ? '成交' : '量'} ${v.toLocaleString('en-US', { maximumFractionDigits: x.volUnit === '億' ? 1 : 0 })} ${x.volUnit}` : '');
  const b = idxBig.shown && prm?.time != null ? idxBig.shown.find((k) => k.time === prm.time) : null;
  if (b) {
    const t = typeof b.time === 'number' ? `${miniTime(b.time)} 起 ${x.range === '5d' ? 30 : 5} 分鐘` : b.wk ? `${miniTime(b.time)}～${miniTime(b.end)} 這週` : miniTime(b.time);
    el.innerHTML = `${esc(t)}・開 ${nf(b.open)}・高 <span class="up">${nf(b.high)}</span>・低 <span class="down">${nf(b.low)}</span>・收 <b class="num ${tone(b.close - b.open)}">${nf(b.close)}</b>${volTxt(b.vol)}`;
    return;
  }
  const q = !idxBig.shown && prm?.time != null ? x.points.find((pt) => pt.time === prm.time) : null;
  if (!q) {
    const loading = idxBig.mode === 'candle' && !idxBig.shown ? 'K 線載入中（或暫時沒有資料），先顯示走勢。' : '';
    const unit = !idxBig.shown ? '' : x.range === '5d' ? '每根是 30 分鐘；' : x.range ? `每根是一${idxc.range.endsWith('y') || idxWeekly() ? '週' : '天'}；` : '每根是 5 分鐘；';
    el.textContent = loading + unit + (matchMedia('(pointer: coarse)').matches ? '兩指縮放、單指左右滑；按住圖可看該時間點的數字' : '滾輪縮放、按住拖曳左右移動；滑鼠移到圖上看該時間點的數字');
    return;
  }
  el.innerHTML = `${esc(miniTime(q.time))}・<b class="num ${tone(q.price - base)}">${nf(q.price)}</b>（${pct((q.price - base) / base)}）${volTxt(q.vol)}`;
}
function closeIdxBig(closeDlg = true) {
  if (idxBig.c) { idxBig.c.chart.remove(); idxBig.c = null; }
  idxBig.key = null;
  if (closeDlg && $('#idxBig').open) $('#idxBig').close();
}
$('#idxCharts').addEventListener('click', (e) => {
  const m = e.target.closest('.mini');
  if (m) openIdxBig(m.querySelector('[data-k]').dataset.k);
});
$('#idxBigClose').addEventListener('click', () => closeIdxBig());
// 日 K／週 K 切換（記住上次的選擇）
$('#idxBigPer').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-p]');
  if (!b || b.dataset.p === idxBig.per || !idxBig.key) return;
  idxBig.per = b.dataset.p;
  store.set('kl-idx-per', idxBig.per);
  openIdxBig(idxBig.key);
});
// 走勢／K 線切換（記住上次的選擇）
$('#idxBigMode').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-m]');
  if (!b || b.dataset.m === idxBig.mode || !idxBig.key) return;
  idxBig.mode = b.dataset.m;
  store.set('kl-idx-mode', idxBig.mode);
  openIdxBig(idxBig.key);
});
$('#idxBig').addEventListener('close', () => closeIdxBig(false));
// 點對話框外面（背景）也關閉
$('#idxBig').addEventListener('click', (e) => { if (e.target === $('#idxBig')) closeIdxBig(); });

async function loadIdxCharts(force = false) {
  // 當日每分鐘更新；1 月以上是日線，10 分鐘更新一次就夠
  if (!idxc.open || idxc.busy || (!force && Date.now() - idxc.at < (idxc.range === '1d' ? 60000 : 600000))) return;
  idxc.busy = true;
  const range = idxc.range;
  try {
    const series = (await api(`/api/index-charts?range=${range}`)).series;
    if (range === idxc.range) {
      idxc.series = series;
      idxc.at = Date.now();
      renderIdxCharts();
    }
  } catch (e) {
    if (!idxc.series && range === idxc.range) $('#idxCharts').innerHTML = `<p class="idx-empty">走勢載入失敗：${esc(e.message)}</p>`;
  } finally {
    idxc.busy = false;
  }
  // 載入途中切換了期間：丟掉舊期間的資料，改抓新的
  if (range !== idxc.range) loadIdxCharts(true);
}
function setIdxOpen(on) {
  idxc.open = on;
  $('#idxCharts').hidden = !on;
  $('#idxRange').hidden = !on;
  $('#idxToggle').setAttribute('aria-expanded', on);
  $('#idxToggle').textContent = on ? '收起走勢' : '大盤走勢';
  store.set('kl-idx-open', on);
  if (on) loadIdxCharts(true);
}
$('#idxToggle').addEventListener('click', () => setIdxOpen(!idxc.open));
// 走勢期間：當日（分鐘線）／1、3、6 個月（日線），記住上次的選擇
function setIdxRange(r) {
  idxc.range = r;
  store.set('kl-idx-range', r);
  $('#idxRange').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.r === r));
}
setIdxRange(['1d', '5d', '1mo', '3mo', '6mo', '1y', '2y', '3y'].includes(idxc.range) ? idxc.range : '1d');
$('#idxRange').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-r]');
  if (!b || b.dataset.r === idxc.range) return;
  setIdxRange(b.dataset.r);
  idxc.series = null;
  $('#idxCharts').innerHTML = '<p class="idx-empty">載入中…</p>'; $('#idxCharts').dataset.keys = '';
  idxc.charts.forEach((c) => c.chart.remove()); idxc.charts.clear();
  loadIdxCharts(true);
});
setIdxOpen(store.get('kl-idx-open', false));

function setSigExpanded(on) {
  $('#sigPanel').classList.toggle('expanded', on);
  $('#sigToggle').setAttribute('aria-expanded', on);
  $('#sigToggle').textContent = on ? '收起歷史統計' : '顯示歷史統計';
  store.set('kl-sig-expanded', on);
}
$('#sigToggle').addEventListener('click', () => setSigExpanded(!$('#sigPanel').classList.contains('expanded')));
setSigExpanded(store.get('kl-sig-expanded', false));

// 手動改網址的 #代號、或瀏覽器上一頁／下一頁時切換股票
window.addEventListener('hashchange', () => {
  const s = decodeURIComponent(location.hash.slice(1)).toUpperCase();
  if (/^[A-Z0-9.^\-]{1,15}$/.test(s) && s !== state.symbol) selectSymbol(s);
});

/* ---------- 搜尋 ---------- */
const input = $('#searchInput'), list = $('#searchList');
let results = [], active = -1, searchSeq = 0, debounce;
function renderResults(msg) {
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  if (msg) { list.innerHTML = `<li class="empty">${esc(msg)}</li>`; return; }
  list.innerHTML = results.map((r, i) => `<li role="option" id="opt${i}" data-s="${esc(r.symbol)}" aria-selected="${i === active}"><span class="c">${esc(r.symbol)}</span><span class="n">${esc(r.name)}</span><span class="e">${esc(r.exchange ?? '')}</span></li>`).join('');
  input.setAttribute('aria-activedescendant', active >= 0 ? `opt${active}` : '');
}
function closeResults() { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; }
function pick(sym) { closeResults(); input.value = ''; input.blur(); selectSymbol(sym); }
// 中文輸入法（注音、拼音）選字時，輸入框裡會暫時出現「ㄊㄞˊ」這類符號；選字完成前不要搜尋
let composing = false;
const BOPOMOFO = /[㄀-ㄯㆠ-ㆿˇˊˋ˙]/;

async function runSearch(q) {
  const seq = ++searchSeq;
  try {
    const r = await api(`/api/search?q=${encodeURIComponent(q)}`);
    if (seq !== searchSeq) return null;
    results = r.results; active = results.length ? 0 : -1;
    renderResults(results.length ? null : '找不到符合的股票，按 Enter 直接以代號查詢');
    return results;
  } catch (e) {
    if (seq === searchSeq) renderResults(`${e.message}，請再試一次`);
    return null;
  }
}
function onSearchInput() {
  clearTimeout(debounce);
  const q = input.value.trim();
  // 舊結果不能拿來對應新的文字，先清掉，避免 Enter 選到上一次的結果
  results = []; active = -1;
  if (!q) { closeResults(); return; }
  if (composing || BOPOMOFO.test(q)) return;
  debounce = setTimeout(() => runSearch(q), 200);
}
input.addEventListener('compositionstart', () => { composing = true; });
input.addEventListener('compositionend', () => { composing = false; onSearchInput(); });
input.addEventListener('input', (e) => { if (!e.isComposing) onSearchInput(); });
input.addEventListener('keydown', async (e) => {
  if (e.isComposing || e.keyCode === 229) return; // 輸入法選字中的 Enter 是確認選字，不是送出
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!results.length) return;
    e.preventDefault();
    active = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
    renderResults();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const raw = input.value.trim();
    if (active >= 0 && results[active] && !list.hidden) pick(results[active].symbol);
    else if (/^[A-Za-z0-9.^\-]{1,15}$/.test(raw)) pick(raw);
    else if (raw && !BOPOMOFO.test(raw)) {
      // 打完中文名稱馬上按 Enter：不等延遲，直接查並選第一筆
      clearTimeout(debounce);
      const r = await runSearch(raw);
      if (r?.length) pick(r[0].symbol);
    }
  } else if (e.key === 'Escape') closeResults();
});
input.addEventListener('blur', () => setTimeout(closeResults, 150));
list.addEventListener('mousedown', (e) => { const li = e.target.closest('li[data-s]'); if (li) { e.preventDefault(); pick(li.dataset.s); } });

/* ---------- 其他事件 ---------- */
$('#tickers').addEventListener('click', (e) => {
  const rm = e.target.closest('[data-rm]');
  if (rm) {
    state.watch = state.watch.filter((s) => s !== rm.dataset.rm);
    persistWatch();
    renderTickers(); renderQuote();
    return;
  }
  const t = e.target.closest('.tk');
  if (t && t.dataset.s !== state.symbol) selectSymbol(t.dataset.s);
});
$('#starBtn').addEventListener('click', () => {
  const s = state.symbol;
  if (!s) return;
  if (!state.watch.includes(s) && state.watch.length >= MAX_WATCH) { toast(`自選股最多 ${MAX_WATCH} 檔，請先移除一些再加入`); return; }
  state.watch = state.watch.includes(s) ? state.watch.filter((x) => x !== s) : [...state.watch, s];
  persistWatch();
  renderTickers(); renderQuote();
});
$('#ranges').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  state.rangeN = +t.dataset.n;
  $('#ranges').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === t));
  setRange(); renderStats();
});
$('#subtabs').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  state.sub = t.dataset.k;
  $('#subtabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === t));
  drawView(); renderLegend(null);
});
$('#viewTabs').addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t || t.dataset.v === state.view) return;
  state.view = t.dataset.v;
  $('#viewTabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === t));
  const daily = state.view === 'daily';
  setViewControls();
  renderStats();
  if (KV[state.view]) {
    const v = state.view;
    clear(main, mainReg); clear(sub, subReg);
    if (getKB(v)) { drawBars(); renderBarsLegend(null); } else showChartMsg('載入中…');
    if (v === 'k5' || !state.kb[v] || Date.now() - state.kb[v].at > 60000) await loadBars(v);
  } else if (daily) {
    if (state.bars.length) hideChartMsg();
    drawDaily(); setRange(); renderLegend(null);
  } else {
    clear(main, mainReg); clear(sub, subReg);
    if (state.intra) drawIntraday(); else showChartMsg('載入中…');
    await loadIntraday();
  }
});
$('#kRanges').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t || !KV[state.view]) return;
  state.kRange[state.view] = +t.dataset.n;
  $('#kRanges').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === t));
  drawBars();
});
$('#aiNote').addEventListener('click', (e) => { if (e.target.closest('#aiRun')) runAiLocal(); });
$('#overlays').addEventListener('change', async (e) => {
  // AI 模擬：先載入資料，再重畫並把右邊空間讓給預測
  if (e.target.id === 'o-ai' && e.target.checked) await loadAi();
  drawView();
  if (e.target.id === 'o-ai') setRange();
  renderLegend(null);
});
$('#colorMode').addEventListener('click', () => { state.swap = !state.swap; store.set('kl-swap', state.swap); redraw(); });
$('#themeBtn').addEventListener('click', () => {
  state.theme = { system: 'light', light: 'dark', dark: 'system' }[state.theme];
  store.set('kl-theme', state.theme);
  applyTheme(); redraw();
});
try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (state.theme === 'system') redraw(); }); } catch { /* 舊瀏覽器 */ }

/* ---------- 自選股儲存與登入 ---------- */
function persistWatch() {
  store.set('kl-watch', state.watch);
  saveWatch(state.watch); // 登入中才會存到雲端
}
/* ---------- 到價提醒 ---------- */
function saveAlerts() { store.set('kl-alerts', state.alerts); syncPrefs(); }
// 系統通知：有 service worker 就用它發（手機上只有這種方式），否則用 Notification
async function sysNotify(title, body, sym) {
  const opts = { body, tag: `kl-${sym}`, icon: 'icons/icon-192.png', data: { url: `/#${sym}` } };
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
    if (reg) return reg.showNotification(title, opts);
  } catch { /* 改用 Notification */ }
  try { new Notification(title, opts); } catch { /* 不支援，只顯示網頁上的提示 */ }
}
function renderAlertBtn() {
  const a = state.alerts[state.symbol];
  const parts = a ? [fin(a.above) && `≥${a.above}`, fin(a.below) && `≤${a.below}`].filter(Boolean) : [];
  $('#alertBtn').textContent = parts.length ? `提醒 ${parts.join('／')}` : '設定提醒';
  $('#alertBtn').setAttribute('aria-pressed', parts.length > 0);
}
function closeAlertForm() { $('#alertForm').hidden = true; $('#alertBtn').setAttribute('aria-expanded', false); }
$('#alertBtn').addEventListener('click', () => {
  if (!$('#alertForm').hidden) return closeAlertForm();
  const a = state.alerts[state.symbol] || {};
  $('#alertAbove').value = a.above ?? '';
  $('#alertBelow').value = a.below ?? '';
  $('#alertForm').hidden = false;
  $('#alertBtn').setAttribute('aria-expanded', true);
  $('#alertAbove').focus();
});
$('#alertForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const num = (el) => { const v = parseFloat(el.value); return fin(v) && v > 0 ? v : null; };
  const above = num($('#alertAbove')), below = num($('#alertBelow'));
  const q = state.quotes.get(state.symbol);
  // 設定當下就已經超過的價位會立刻觸發，先擋下來
  if (q && fin(q.price) && above != null && above <= q.price) return toast(`「漲到」要高於現價 ${q.price}`);
  if (q && fin(q.price) && below != null && below >= q.price) return toast(`「跌到」要低於現價 ${q.price}`);
  if (above == null && below == null) delete state.alerts[state.symbol];
  else state.alerts[state.symbol] = { above, below, name: q?.name || state.symbol };
  saveAlerts(); closeAlertForm(); renderAlertBtn();
  if (above == null && below == null) return toast('已清除提醒');
  // 通知權限要在使用者按按鈕時才能要求；拒絕或不支援時仍會在網頁上跳出提示
  if ('Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch { /* 不支援 */ } }
  toast('已設定提醒，網頁開著時到價會通知你');
});
$('#alertClear').addEventListener('click', () => {
  delete state.alerts[state.symbol];
  saveAlerts(); closeAlertForm(); renderAlertBtn();
  toast('已清除提醒');
});
function checkAlerts() {
  let changed = false;
  for (const [sym, a] of Object.entries(state.alerts)) {
    const q = state.quotes.get(sym);
    if (!q || !fin(q.price)) continue;
    const up = fin(a.above) && q.price >= a.above, down = fin(a.below) && q.price <= a.below;
    if (!up && !down) continue;
    const msg = `${a.name || sym}（${sym}）${up ? `漲到 ${q.price}，已達設定的 ${a.above} 以上` : `跌到 ${q.price}，已達設定的 ${a.below} 以下`}`;
    toast(`到價提醒：${msg}`);
    try {
      if ('Notification' in window && Notification.permission === 'granted') sysNotify('K線研究室・到價提醒', msg, sym);
    } catch { /* 部分手機瀏覽器不支援直接通知，只顯示網頁上的提示 */ }
    // 只取消觸發的那一邊，另一邊繼續有效
    if (up) a.above = null; else a.below = null;
    if (a.above == null && a.below == null) delete state.alerts[sym];
    changed = true;
  }
  if (changed) { saveAlerts(); renderAlertBtn(); }
}

/* ---------- 個人設定 ---------- */
// 停損停利區塊已移除；舊的成本資料（kl-pos）保留不動，雲端同步時原樣帶著，避免誤刪
const positions = store.get('kl-pos', {});
// 手續費折扣是券商的條件，所有股票共用：0.28＝2.8 折，1＝不打折
let feeDisc = store.get('kl-fee-disc', 1);
// 個人設定的雲端同步：成本與張數、手續費折扣、到價提醒（登入時）
function syncPrefs() { savePrefs({ positions, feeDisc, alerts: state.alerts }); }
// 登入後：雲端與這台裝置的設定合併（同一檔以雲端為準），再存回雲端，讓只在這台裝置上的也同步上去
onAuth(async (user) => {
  if (!user) return;
  const remote = await loadPrefs().catch(() => null);
  if (remote) {
    Object.assign(positions, remote.positions ?? {});
    Object.assign(state.alerts, remote.alerts ?? {});
    if (remote.feeDisc > 0 && remote.feeDisc <= 1) feeDisc = remote.feeDisc;
    store.set('kl-pos', positions); store.set('kl-fee-disc', feeDisc); store.set('kl-alerts', state.alerts);
    renderAlertBtn();
  }
  syncPrefs();
});

// 使用統計：只有管理員帳號登入時才看得到（其他人查詢會被資料庫拒絕，這區就不顯示）
let statsTimer = null;
async function renderSiteStats() {
  const s = await loadVisitStats().catch(() => null);
  const box = $('#siteStats');
  if (!s) { box.hidden = true; clearInterval(statsTimer); statsTimer = null; return; }
  // 固定畫 30 天（今天往前），沒有資料的日子畫成灰色小格，避免只有一兩天時長條被拉滿整個寬度
  const byDay = new Map((s.days ?? []).map((d) => [d.day, d.n]));
  const today = new Date(Date.now() + 8 * 3600 * 1000);
  const days = Array.from({ length: 30 }, (_, i) => {
    const day = new Date(today - (29 - i) * 86400000).toISOString().slice(0, 10);
    return { day, n: byDay.get(day) ?? 0 };
  });
  const max = Math.max(1, ...days.map((d) => d.n));
  box.innerHTML = `<b>使用統計</b>（只有你看得到）：目前線上 <b>${s.online}</b> 人・今天 <b>${s.today}</b> 人・近 7 天 <b>${s.week}</b> 人`
    + `<div class="ss-bars" aria-label="近 30 天每天人數">${days.map((d) => `<span class="${d.n ? '' : 'none'}" title="${esc(d.day.slice(5).replace('-', '/'))}：${d.n} 人" style="height:${d.n ? Math.max(8, d.n / max * 100) : 4}%"></span>`).join('')}</div>`
    + `<div class="ss-axis"><small>${esc(days[0].day.slice(5).replace('-', '/'))}</small><small>近 30 天每天的不重複訪客（匿名計算），滑鼠移到長條上可看人數</small><small>今天</small></div>`;
  box.hidden = false;
  if (!statsTimer) statsTimer = setInterval(renderSiteStats, 2 * 60 * 1000);
}
onAuth(() => renderSiteStats());


let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}
initAccount({
  getLocalWatch: () => state.watch,
  onWatchChange: (list, kind, msg) => {
    if (list) {
      state.watch = mergeWatch(list);
      store.set('kl-watch', state.watch);
      renderTickers(); renderQuote(); poll();
      if (kind === 'remote') toast(`已載入雲端自選股（${state.watch.length} 檔）`);
    }
    if (kind === 'signout') toast('已登出，自選股保留在這台裝置上');
    if (kind === 'deleted') toast('帳號與雲端資料已刪除');
    if (msg) toast(msg);
  },
});

/* ---------- 啟動 ---------- */
// 加入主畫面與系統通知用的 service worker（不快取檔案）
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// 網站更新提醒：分頁開著時，每 5 分鐘（或切回分頁時）比對伺服器上的版本，有新版就提示重新整理
const MY_VER = document.querySelector('script[src*="app.js?v="]')?.getAttribute('src').match(/v=(\w+)/)?.[1];
let verAt = 0;
async function checkVersion() {
  if (!MY_VER || Date.now() - verAt < 5 * 60 * 1000) return;
  verAt = Date.now();
  try {
    const html = await (await fetch('/', { cache: 'no-store' })).text();
    const v = html.match(/app\.js\?v=(\w+)/)?.[1];
    if (v && v !== MY_VER) $('#updBar').hidden = false;
  } catch { /* 連不上就下次再看 */ }
}
setInterval(checkVersion, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkVersion(); });
$('#updBtn').addEventListener('click', () => location.reload());

loadMarket();
setInterval(loadMarket, 30 * 60 * 1000);
loadTurnover();
setInterval(loadTurnover, 60 * 1000); // 盤中成交金額每分鐘更新
// 區塊收合：標題列右邊的按鈕，記住在這台裝置。展開時重畫裡面的圖表（收起時量不到寬度）
const folded = new Set(store.get('kl-folded', []));
document.querySelectorAll('.card > header.fund-head').forEach((head) => {
  const card = head.parentElement, key = head.querySelector('h2')?.id;
  if (!key) return;
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'fold';
  const set = (on) => { card.classList.toggle('folded', on); b.textContent = on ? '展開' : '收起'; b.setAttribute('aria-expanded', !on); };
  b.addEventListener('click', () => {
    const on = !card.classList.contains('folded');
    set(on);
    if (on) folded.add(key); else { folded.delete(key); renderChipsNow(); renderLongTermNow(); renderFund(); }
    store.set('kl-folded', [...folded]);
  });
  head.appendChild(b);
  set(folded.has(key));
});
initHot({ api });
initRevenue({ api });
initAiPick({ api, watch: () => state.watch, nameOf: (s) => state.quotes.get(s)?.name });
initMarketNews({ api });
applyTheme();
applySwap();
const fromHash = decodeURIComponent(location.hash.slice(1));
// 登入跳轉回來時網址沒有 #代號，回到上次看的股票
const lastSym = store.get('kl-last', null);
selectSymbol(/^[A-Za-z0-9.^\-]{1,15}$/.test(fromHash) ? fromHash : lastSym || state.watch[0] || '2330');
