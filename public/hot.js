// 市場熱點：熱門類股與熱門議題的近 5／20 日漲跌排行，展開可看組內漲幅較大的股票與相關新聞。
// 按下「市場熱點」才載入，資料每 30 分鐘更新一次（伺服器快取）。

import { safeUrl } from './fundamentals.js';

const $ = (s) => document.querySelector(s);
const fin = Number.isFinite;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
const pct = (x) => (fin(x) ? `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%` : '—');
const md = (d) => (d ? d.slice(5).replace('-', '/') : '');
const pct2 = (x) => (fin(x) ? `${x > 0 ? '+' : ''}${(x * 100).toFixed(2)}%` : '—');

let data = null, key = 'r20', open = false, loading = false, opts = null;
// 今日（盤中即時）：另外抓，每分鐘更新一次
let today = null, todayLoading = false, todayTimer = null;
const r1Of = (g, isTheme) => (today ? (isTheme ? today.themes[g.name] : today.sectors[g.name]) : null);
const withToday = (list, isTheme) => list.map((g) => ({
  ...g, r1: r1Of(g, isTheme),
  top: g.top.map((m) => ({ ...m, r1: today?.quotes[m.code]?.r1 ?? null, now: today?.quotes[m.code]?.price ?? null })),
}));

function item(g, max) {
  const v = g[key], w = fin(v) && max > 0 ? Math.min(100, Math.abs(v) / max * 100) : 0;
  const hasToday = !!today;
  // 今日模式：組內股票依今天漲跌排序
  const top = key === 'r1' ? [...g.top].sort((a, b) => (b.r1 ?? -9) - (a.r1 ?? -9)) : g.top;
  const members = top.length
    ? `<table class="qt num hot-m"><thead><tr><th>股票</th>${hasToday ? '<th>今日</th>' : ''}<th>近 5 日</th><th>近 20 日</th><th>${hasToday ? '現價' : '收盤'}</th></tr></thead><tbody>${
      top.map((m) => `<tr><td><a href="#${esc(m.code)}">${esc(m.name)}</a> <small>${esc(m.code)}</small></td>${hasToday ? `<td class="${tone(m.r1)}">${pct2(m.r1)}</td>` : ''}<td class="${tone(m.r5)}">${pct(m.r5)}</td><td class="${tone(m.r20)}">${pct(m.r20)}</td><td>${(hasToday && fin(m.now) ? m.now : m.close).toLocaleString('en-US', { maximumFractionDigits: 2 })}</td></tr>`).join('')
    }</tbody></table>` : '<p class="hot-none">沒有成交量足夠的成分股</p>';
  const news = g.news?.length
    ? `<ul class="hot-news">${g.news.map((n) => `<li>${safeUrl(n.link) ? `<a href="${esc(safeUrl(n.link))}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a>` : `<span>${esc(n.title)}</span>`} <small>${md(n.date.slice(0, 10))}</small></li>`).join('')}</ul>` : '';
  return `<li><details><summary><span class="hot-n">${esc(g.name)}</span><span class="hot-bar ${tone(v)}"><i style="width:${w.toFixed(0)}%"></i></span><b class="num ${tone(v)}">${key === 'r1' ? pct2(v) : pct(v)}</b></summary>${members}${news}</details></li>`;
}

function render() {
  const box = $('#hotBody');
  // 盤後資料抓不到時，「今日」改用即時資料自己組出類股與議題（類股沒有代表股）
  let d = data;
  if (d?.error && key === 'r1' && today) {
    d = { ...d, sectors: Object.keys(today.sectors).map((name) => ({ name, top: [] })),
      themes: Object.entries(today.themeCodes ?? {}).map(([name, codes]) => ({ name, top: codes.filter((c) => today.quotes[c]).map((code) => ({ code, name: today.quotes[code].name, close: today.quotes[code].price })) })),
      market: {}, partial: true };
  }
  if (!d) { box.innerHTML = `<p class="f-sum">${loading ? '載入中…（第一次要彙整全市場收盤資料，約需數秒）' : ''}</p>`; return; }
  if (d.error && !d.partial) { box.innerHTML = `<p class="f-sum f-err">${esc(d.error)}${key !== 'r1' ? '（可以先看「今日」頁籤）' : ''}</p>`; return; }
  if (key === 'r1' && !today) { box.innerHTML = `<p class="f-sum">${todayLoading ? '載入今日即時資料中…' : '今日即時資料暫時抓不到，請稍後再試。'}</p>`; return; }
  const by = (list) => [...list].filter((g) => fin(g[key])).sort((a, b) => b[key] - a[key]);
  const sectors = by(withToday(d.sectors, false)), themes = by(withToday(d.themes, true));
  const max = Math.max(...[...sectors, ...themes].map((g) => Math.abs(g[key])), 0.0001);
  const mk = key === 'r1' ? today.market : d.market[key];
  $('#hotAsOf').textContent = key === 'r1' ? `${md(today.date)} ${(today.time ?? '').slice(0, 5)} ${today.marketState === 'open' ? '盤中' : '報價'}` : `資料到 ${md(d.asOf)} 收盤`;
  const period = key === 'r1' ? `今日，${today.marketState === 'open' ? '盤中每分鐘更新' : '最新報價'}` : key === 'r20' ? `近 20 個交易日，${md(d.from20)} 起` : `近 5 個交易日，${md(d.from5)} 起`;
  box.innerHTML = `<p class="f-sum">同期加權指數 <b class="${tone(mk)}">${key === 'r1' ? pct2(mk) : pct(mk)}</b>（${period}）。點一列可以展開看組內漲幅較大的股票和相關新聞，點股票名稱會切換過去。</p>`
    + '<div class="hot-grid">'
    + `<section><h3>類股排行（前 8）</h3><ol class="hot-list">${sectors.slice(0, 8).map((g) => item(g, max)).join('')}</ol>`
    + `<p class="hot-weak">最弱：${sectors.slice(-3).reverse().map((g) => `${esc(g.name)} <span class="${tone(g[key])}">${pct(g[key])}</span>`).join('、')}</p></section>`
    + `<section><h3>熱門議題</h3><ol class="hot-list">${themes.map((g) => item(g, max)).join('')}</ol></section>`
    + '</div>';
}

async function loadToday() {
  if (todayLoading || !open) return;
  todayLoading = true; if (key === 'r1') render();
  try { today = await opts.api('/api/hot-today'); } catch { /* 保留上一次的資料 */ }
  todayLoading = false; render();
}

async function load() {
  if (loading || (data && !data.error && Date.now() - data.at < 30 * 60 * 1000)) return;
  loading = true; render();
  try { data = { ...(await opts.api('/api/hot')), at: Date.now() }; } catch (e) { data = { error: e.message }; }
  loading = false; render();
}

function setOpen(on) {
  open = on;
  $('#hotPanel').hidden = !on;
  $('#hotToggle').setAttribute('aria-expanded', on);
  $('#hotToggle').textContent = on ? '收起熱點' : '市場熱點';
  try { localStorage.setItem('kl-hot-open', JSON.stringify(on)); } catch { /* 無痕模式 */ }
  if (on) { load(); loadToday(); }
  clearInterval(todayTimer);
  if (on) todayTimer = setInterval(loadToday, 60 * 1000);
}

export function initHot(o) {
  opts = o;
  $('#hotToggle').addEventListener('click', () => setOpen(!open));
  $('#hotTabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-k]');
    if (!b) return;
    key = b.dataset.k;
    $('#hotTabs').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    render();
  });
  let saved = false;
  try { saved = JSON.parse(localStorage.getItem('kl-hot-open')) === true; } catch { /* 無痕模式 */ }
  setOpen(saved);
}
