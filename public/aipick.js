// AI 模擬上漲排行：用每天盤後 Kronos 模擬的「隔日」結果，排出模擬中隔天收盤高於起點比例最高的股票，
// 盤中／收盤後用即時報價對答案；過去的命中率用 kronos-history.json（下一次執行時補上的隔日實際收盤）計算。
// 只是模型推算與事後對照，不是買賣建議。按下「AI 模擬排行」才載入。

const $ = (s) => document.querySelector(s);
const fin = Number.isFinite;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
const pct = (x, d = 1) => (fin(x) ? `${x > 0 ? '+' : ''}${(x * 100).toFixed(d)}%` : '—');
const md = (d) => (d ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}` : '');

export const TOP_N = 10;
export const STAT_DAYS = 20;
const isStock = (sym) => !sym.startsWith('^'); // 加權指數不能直接買，不列入排名

// 依隔日上漲比例排名；同分（模擬 20 次，比例只有 5% 一格）再比中間值的預估漲幅。
// 只取最新的起點日：個別股票資料落後時，混進來會變成跨多天對答案
export function rankPicks(items, n = TOP_N) {
  const ok = Object.entries(items || {})
    .filter(([sym, v]) => isStock(sym) && fin(v.upShare1) && fin(v.last) && v.last > 0 && fin(v.mid1 ?? v.mid?.[0]));
  const asOf = ok.reduce((m, [, v]) => (v.asOf > m ? v.asOf : m), '');
  return ok.filter(([, v]) => v.asOf === asOf)
    .map(([sym, v]) => ({ symbol: sym, name: v.name, asOf: v.asOf, next: v.dates?.[0], last: v.last, up: v.upShare1, exp: (v.mid1 ?? v.mid[0]) / v.last - 1, news: v.news ?? null }))
    .sort((a, b) => b.up - a.up || b.exp - a.exp)
    .slice(0, n);
}

// 過去的命中率：每個預測日用同一套規則排出前 n 名，看隔日收盤是否高於起點；
// 對照組是同一天清單內全部股票隔日上漲的比例（模型要比這個高才算有挑股票的能力）。
// 只算已有隔日收盤的股票：當天停牌或之後移出清單的會被下一名遞補，名單可能和當天畫面略有不同
export function hitStats(history, { days = STAT_DAYS, n = TOP_N } = {}) {
  const byDay = new Map();
  for (const h of history || []) {
    if (!isStock(h.symbol) || !fin(h.upShare1) || !fin(h.close1) || !fin(h.last) || !(h.last > 0)) continue;
    if (!byDay.has(h.asOf)) byDay.set(h.asOf, []);
    byDay.get(h.asOf).push(h);
  }
  const dates = [...byDay.keys()].sort().slice(-days);
  let picks = 0, hits = 0, all = 0, allUp = 0;
  const perDay = dates.map((d) => {
    const rows = byDay.get(d);
    const top = rows.slice().sort((a, b) => b.upShare1 - a.upShare1 || (b.mid1 ?? 0) / b.last - (a.mid1 ?? 0) / a.last).slice(0, n);
    const h = top.filter((r) => r.close1 > r.last).length;
    picks += top.length; hits += h;
    all += rows.length; allUp += rows.filter((r) => r.close1 > r.last).length;
    return { asOf: d, date1: top[0]?.date1, n: top.length, hits: h };
  });
  return {
    days: dates.length, picks, hits, rate: picks ? hits / picks : null,
    baseRate: all ? allUp / all : null, last: perDay.at(-1) ?? null,
  };
}

// 新聞傾向的對照：預測當下拍的新聞快照（偏多／偏空）和隔日漲跌是否一致，以及「模型前 n 名且新聞偏多」的命中率。
// 只看有新聞快照的預測日（最近 days 個）；前 n 名用當天全部股票排（和 hitStats 同一套），再挑出新聞偏多的
export function newsStats(history, { days = STAT_DAYS, n = TOP_N } = {}) {
  const byDay = new Map();
  for (const h of history || []) {
    if (!isStock(h.symbol) || !fin(h.upShare1) || !fin(h.close1) || !fin(h.last) || !(h.last > 0)) continue;
    if (!byDay.has(h.asOf)) byDay.set(h.asOf, []);
    byDay.get(h.asOf).push(h);
  }
  const dates = [...byDay.keys()].filter((d) => byDay.get(d).some((r) => r.news)).sort().slice(-days);
  const cnt = () => ({ n: 0, up: 0 });
  const out = { days: dates.length, bull: cnt(), bear: cnt(), both: cnt(), top: cnt() };
  const add = (c, r) => { c.n++; if (r.close1 > r.last) c.up++; };
  for (const d of dates) {
    const rows = byDay.get(d);
    for (const r of rows) {
      if (r.news?.tone === 'up') add(out.bull, r);
      else if (r.news?.tone === 'down') add(out.bear, r);
    }
    const top = rows.slice().sort((a, b) => b.upShare1 - a.upShare1 || (b.mid1 ?? 0) / b.last - (a.mid1 ?? 0) / a.last).slice(0, n);
    top.forEach((r) => add(out.top, r));
    top.filter((r) => r.news?.tone === 'up').forEach((r) => add(out.both, r));
  }
  return out;
}

const NEWS_TXT = { up: ['偏多', 'up'], down: ['偏空', 'down'], flat: ['中性', 'flat'], none: ['無新聞', 'flat'] };
export function newsCell(nw) {
  if (!nw || !Object.hasOwn(NEWS_TXT, nw.tone)) return '<td class="flat">—</td>';
  const [txt, cls] = NEWS_TXT[nw.tone];
  const title = `利多 ${nw.b | 0} 則、利空 ${nw.s | 0} 則、中性 ${nw.n | 0} 則（${nw.by === 'claude' ? 'AI 判讀' : '關鍵字判讀'}）`;
  return `<td class="${cls}" title="${esc(title)}">${txt}${nw.tone === 'none' ? '' : ` <small>${nw.b | 0}:${nw.s | 0}</small>`}</td>`;
}

// 單一股票在最新一次模擬裡的隔日結果（給自選股用）；不在清單、或資料落後（不是最新起點日）時回傳 null
export function modelOf(items, sym) {
  const all = Object.values(items || {}).filter((v) => fin(v.upShare1));
  const asOf = all.reduce((m, v) => (v.asOf > m ? v.asOf : m), '');
  const v = items && Object.hasOwn(items, sym) ? items[sym] : null;
  if (!v || !isStock(sym) || v.asOf !== asOf || !fin(v.upShare1) || !(v.last > 0)) return null;
  return { up: v.upShare1, exp: (v.mid1 ?? v.mid?.[0]) / v.last - 1, asOf: v.asOf, news: v.news ?? null };
}

// 自選股卡片上的一行模型資料（中性用語，不是建議）
export function chipModel(m, inList) {
  if (!inList) return '<span class="ai" title="這檔不在每日 AI 模擬清單（約 60 檔權值股）">不在模擬清單</span>';
  if (!m) return '';
  const news = m.news && Object.hasOwn(NEWS_TXT, m.news.tone) ? `・新聞${NEWS_TXT[m.news.tone][0]}` : '';
  const title = `以 ${md(m.asOf)} 收盤為起點，模擬 20 次中隔天收盤較高的比例；預估漲跌 ${pct(m.exp)}（模型推算，不是買賣建議）`;
  return `<span class="ai" title="${esc(title)}">模擬上漲 ${Math.round(m.up * 100)}%${news}</span>`;
}

// 自選股中模擬偏漲／偏跌明顯的股票：上漲比例 ≥ 70% 或預估 ≥ +2% 算偏漲，≤ 30% 或 ≤ −2% 算偏跌；
// 兩邊條件都碰到（例如比例高但中間值跌）以上漲比例為準。不在清單的另外列出；在清單但資料落後的不列
export const WATCH_UP = 0.7, WATCH_DOWN = 0.3, WATCH_EXP = 0.02;
export function watchSplit(items, watch) {
  const up = [], down = [], out = [];
  for (const sym of new Set(watch || [])) {
    if (!(items && Object.hasOwn(items, sym))) { out.push(sym); continue; }
    const m = modelOf(items, sym);
    if (!m || !fin(m.exp)) continue;
    const bull = m.up >= WATCH_UP || m.exp >= WATCH_EXP, bear = m.up <= WATCH_DOWN || m.exp <= -WATCH_EXP;
    if (!bull && !bear) continue;
    const row = { symbol: sym, name: items[sym].name, ...m };
    const isUp = bull && bear ? m.up >= 0.5 : bull;
    if (isUp) up.push(row); else down.push(row);
  }
  up.sort((a, b) => b.up - a.up || b.exp - a.exp);
  down.sort((a, b) => a.up - b.up || a.exp - b.exp);
  return { up, down, out };
}

// nameOf：自選股卡片已載入的中文名稱（kronos.json 的名稱是英文）
function watchBlock(items, watch, nameOf) {
  if (!watch?.length) return '';
  const { up, down, out } = watchSplit(items, watch);
  const li = (r) => {
    const news = r.news && Object.hasOwn(NEWS_TXT, r.news.tone) ? `新聞${NEWS_TXT[r.news.tone][0]}` : '';
    return `<li><a href="#${esc(r.symbol)}">${esc(nameOf?.(r.symbol) || quotes?.[r.symbol]?.name || r.name || r.symbol)}</a> <small>${esc(r.symbol)}</small>`
      + ` <span>${Math.round(r.up * 100)}%</span> <span class="${tone(r.exp)}">${pct(r.exp)}</span>${news ? ` <small>${news}</small>` : ''}</li>`;
  };
  const col = (title, cls, rows) => `<div class="ai-wcol"><h4 class="${cls}">${title}</h4>`
    + (rows.length ? `<ul>${rows.map(li).join('')}</ul>` : '<p class="rev-count">沒有</p>') + '</div>';
  const body = up.length || down.length
    ? `<div class="ai-wgrid">${col('模擬偏漲', 'up', up)}${col('模擬偏跌', 'down', down)}</div>`
    : '<p class="rev-count">自選股目前沒有明顯偏漲或偏跌</p>';
  return `<div class="ai-watch"><h3 title="模擬上漲比例 ≥ 70% 或預估漲跌 ≥ +2% 算偏漲；≤ 30% 或 ≤ −2% 算偏跌（模型推算，不是買賣建議）">我的自選股</h3>${body}`
    + (out.length ? `<p class="rev-count">不在模擬清單：${out.map(esc).join('、')}</p>` : '') + '</div>';
}

// 共用的 Kronos 資料：自選股與排行面板都用；30 分鐘內不重抓，抓失敗保留舊資料
let shared = null, sharedAt = 0, sharedP = null;
export function loadKronos() {
  if (shared && Date.now() - sharedAt < 30 * 60 * 1000) return Promise.resolve(shared);
  sharedP ??= fetch('/data/kronos.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((k) => { if (k) { shared = k; sharedAt = Date.now(); } sharedP = null; return shared; });
  return sharedP;
}

// 台北時間的盤中狀態：預測日當天才有實際漲跌可對
export function sessionOf(asOf, quoteDate, now = Date.now()) {
  const tp = new Date(now + 8 * 3600 * 1000);
  const today = tp.toISOString().slice(0, 10);
  const mins = tp.getUTCHours() * 60 + tp.getUTCMinutes();
  if (!quoteDate || quoteDate <= asOf) return 'wait'; // 報價還停在預測起點那天：預測日還沒開盤（或遇到休市）
  if (quoteDate === today && mins < 13 * 60 + 30) return 'live';
  return 'closed';
}

// 報價日期在開盤前就會換成今天（還沒有成交，價格＝昨收），要有開盤價或成交量才算預測日已經開始交易
export const traded = (q, asOf) => !!q && !q.error && q.date > asOf && fin(q.price) && (fin(q.open) || q.volume > 0);

// 名單是不是在預測「報價這一天」：排程延遲時，畫面上可能還是前天起點的舊名單，這時拿今天的價格對答案會跨兩天。
// 報價日就是模型的下一個平日 → 是；否則（中間遇到休市，或名單過期）看報價的昨收是否等於名單的起點價，多數相符才算
// （除權息當天個別股票的參考價會不同，所以看多數）
export function listFresh(picks, quotes) {
  const t = picks.map((p) => [p, quotes?.[p.symbol]]).filter(([p, q]) => traded(q, p.asOf));
  if (!t.length) return true;
  if (t[0][1].date === picks[0].next) return true;
  const same = t.filter(([p, q]) => fin(q.prevClose) && Math.abs(q.prevClose - p.last) <= p.last * 1e-6).length;
  return same * 2 > t.length;
}

let kronos = null, history = null, quotes = null, loading = false, open = false, opts = null, timer = null, loadedAt = 0;

function render() {
  const box = $('#aiBody');
  if (loading && !kronos) { box.innerHTML = '<p class="f-sum">載入中…</p>'; return; }
  if (!kronos) { box.innerHTML = '<p class="f-sum f-err">目前沒有 AI 模擬資料，請稍後再試。</p>'; return; }
  const picks = rankPicks(kronos.items);
  if (!picks.length) { box.innerHTML = '<p class="f-sum f-err">這一次的模擬資料還沒有隔日預測，下一次盤後更新後才會出現。</p>'; return; }
  const asOf = picks[0].asOf;
  const qd = picks.map((p) => quotes?.[p.symbol]).find((q) => traded(q, asOf))?.date;
  const stale = !listFresh(picks, quotes);
  const ses = stale ? 'stale' : sessionOf(asOf, qd);
  const target = ses === 'wait' ? (picks[0].next ? `${md(picks[0].next)}（遇休市順延）` : '下一個交易日') : md(qd);
  $('#aiAsOf').textContent = stale ? `${md(asOf)} 收盤起點的舊名單，今天的新名單還沒產生` : `以 ${md(asOf)} 收盤為起點，預測 ${target}`;
  const gen = kronos.generatedAt ? new Date(kronos.generatedAt) : null;
  const genTxt = gen ? `${gen.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })} 產生` : '';

  let todayHits = 0, todayN = 0;
  const rows = picks.map((p, i) => {
    const q = quotes?.[p.symbol];
    const act = (ses === 'live' || ses === 'closed') && traded(q, asOf) ? q.price / p.last - 1 : null;
    if (act != null) { todayN++; if (act > 0) todayHits++; }
    const mark = act == null ? '<span class="flat">—</span>' : act > 0 ? '<span class="up" aria-label="命中">✓</span>' : '<span class="down" aria-label="未命中">✗</span>';
    return `<tr><td>${i + 1}</td><td><a href="#${esc(p.symbol)}">${esc(q?.name || p.name)}</a> <small>${esc(p.symbol)}</small></td>`
      + `<td>${Math.round(p.up * 100)}%</td><td class="${tone(p.exp)}">${pct(p.exp)}</td>${newsCell(p.news)}`
      + `<td class="${tone(act)}">${act == null ? '—' : pct(act, 2)}</td><td>${mark}</td></tr>`;
  }).join('');

  const st = hitStats(history);
  const tile = (label, val, sub = '') => `<div class="dt-tile"><small>${label}</small><b>${val}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const todayLbl = ses === 'live' ? '今日目前命中（盤中）' : '今日命中';
  const tiles = `<div class="ai-tiles">`
    + tile(todayLbl, todayN ? `${todayHits} / ${todayN}` : '—', ses === 'wait' ? '尚未開盤' : stale ? '名單未更新，不對答案' : '')
    + tile(st.days ? `近 ${st.days} 個預測日命中率` : '過去命中率', st.rate == null ? '累積中' : `${Math.round(st.rate * 100)}%`, st.picks ? `${st.hits} / ${st.picks} 檔次` : '上線後開始累積')
    + tile('同期清單全部股票上漲比例', st.baseRate == null ? '累積中' : `${Math.round(st.baseRate * 100)}%`, '命中率要比這個高，才代表模型有挑股票的能力')
    + `</div>`;
  const ns = newsStats(history);
  const rate = (c) => (c.n ? `${Math.round((c.up / c.n) * 100)}%` : '累積中');
  const cnt = (c, empty) => (c.n ? `${c.up} / ${c.n} 檔次${c.n < 20 ? '（樣本少）' : ''}` : empty);
  const newsTiles = `<div class="ai-tiles">`
    + tile('新聞偏多的股票隔日上漲比例', rate(ns.bull), cnt(ns.bull, '新聞快照上線後開始累積'))
    + tile('新聞偏空的股票隔日上漲比例', rate(ns.bear), cnt(ns.bear, '偏多要明顯高於偏空，新聞才有參考價值'))
    + tile('模型前 10 名且新聞偏多的命中率', rate(ns.both), ns.both.n ? `${cnt(ns.both)}；同期前 10 名全部 ${rate(ns.top)}` : '和同期前 10 名全部的命中率比較')
    + `</div>`;
  // 今天這一輪（asOf 起點）的收盤價要等盤後排程寫進歷史，在那之前「上一次」仍是前一輪
  const pending = (ses === 'live' || ses === 'closed') && st.last && st.last.asOf < asOf
    ? `；${md(asOf)} 預測 ${md(qd)} 的結果收盤後由排程補上（台北 18:17 起）` : '';
  const lastTxt = st.last ? `<p class="rev-count">上一次（${md(st.last.asOf)} 預測 ${md(st.last.date1)}）命中 <b>${st.last.hits} / ${st.last.n}</b>${pending}</p>` : '';

  box.innerHTML = watchBlock(kronos.items, opts.watch?.(), opts.nameOf) + tiles + newsTiles + lastTxt
    + `<div class="tscroll"><table class="qt num ai-t"><thead><tr><th>#</th><th>股票</th><th title="模擬 20 次中，隔天收盤高於起點的比例">模擬上漲比例</th><th title="模擬中間值相對起點的漲跌">預估漲跌</th><th title="名單產生時近期新聞的利多:利空則數">新聞</th><th>${ses === 'live' ? '目前漲跌' : '實際漲跌'}</th><th>結果</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + `<p class="rev-count">${esc(genTxt)}${ses === 'live' ? '・盤中每分鐘更新' : ''}</p>`;
}

async function loadQuotes() {
  const picks = kronos ? rankPicks(kronos.items) : [];
  if (!picks.length) return;
  try {
    const j = await opts.api(`/api/quote?symbols=${picks.map((p) => encodeURIComponent(p.symbol)).join(',')}`);
    // 回傳順序與查詢順序相同（Yahoo 備援的 code 會帶 .TW，不能拿來對）
    quotes = Object.fromEntries(picks.map((p, i) => [p.symbol, j.quotes?.[i]]).filter(([, q]) => q && !q.error));
  } catch { /* 報價失敗就只顯示預測 */ }
}
async function load() {
  if (loading) return;
  loading = true; render();
  try {
    loadedAt = Date.now();
    const [k, h] = await Promise.all(['/data/kronos.json', '/data/kronos-history.json'].map((u) => fetch(u, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)));
    kronos = k ?? kronos; history = h ?? history; // 重抓失敗時保留舊資料
    await loadQuotes();
  } finally { loading = false; }
  render();
}
function tick() {
  if (!open || document.hidden) return;
  // 名單可能在面板開著時更新（排程延遲），每 30 分鐘重抓一次
  if (Date.now() - loadedAt > 30 * 60 * 1000) { load(); return; }
  // 平日盤中才需要更新報價（台北 9:00～13:35）
  const tp = new Date(Date.now() + 8 * 3600 * 1000), mins = tp.getUTCHours() * 60 + tp.getUTCMinutes();
  if ([0, 6].includes(tp.getUTCDay()) || mins < 9 * 60 || mins > 13 * 60 + 35) return;
  loadQuotes().then(render);
}
function setOpen(on) {
  open = on;
  $('#aiPanel').hidden = !on;
  $('#aiToggle').setAttribute('aria-expanded', on);
  $('#aiToggle').textContent = on ? '收起 AI 排行' : 'AI 模擬排行';
  try { localStorage.setItem('kl-ai-open', JSON.stringify(on)); } catch { /* 無痕模式 */ }
  clearInterval(timer); timer = null;
  if (on) { load(); timer = setInterval(tick, 60 * 1000); }
}
// 自選股增減時重畫（面板開著且已有資料才需要）
export function aiWatchChanged() { if (open && kronos && !loading) render(); }
export function initAiPick(o) {
  opts = o;
  $('#aiToggle').addEventListener('click', () => setOpen(!open));
  let saved = false;
  try { saved = JSON.parse(localStorage.getItem('kl-ai-open')) === true; } catch { /* 無痕模式 */ }
  setOpen(saved);
}
