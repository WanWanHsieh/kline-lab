// 市場熱點：熱門類股與熱門議題的近 5／20 日漲跌排行，展開可看組內漲幅較大的股票與相關新聞。
// 按下「市場熱點」才載入，資料每 30 分鐘更新一次（伺服器快取）。

const $ = (s) => document.querySelector(s);
const fin = Number.isFinite;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
const pct = (x) => (fin(x) ? `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%` : '—');
const md = (d) => (d ? d.slice(5).replace('-', '/') : '');

let data = null, key = 'r20', open = false, loading = false, opts = null;

function item(g, max) {
  const v = g[key], w = fin(v) && max > 0 ? Math.min(100, Math.abs(v) / max * 100) : 0;
  const members = g.top.length
    ? `<table class="qt num hot-m"><thead><tr><th>股票</th><th>近 20 日</th><th>近 5 日</th><th>收盤</th></tr></thead><tbody>${
      g.top.map((m) => `<tr><td><a href="#${esc(m.code)}">${esc(m.name)}</a> <small>${esc(m.code)}</small></td><td class="${tone(m.r20)}">${pct(m.r20)}</td><td class="${tone(m.r5)}">${pct(m.r5)}</td><td>${m.close.toLocaleString('en-US', { maximumFractionDigits: 2 })}</td></tr>`).join('')
    }</tbody></table>` : '<p class="hot-none">沒有成交量足夠的成分股</p>';
  const news = g.news?.length
    ? `<ul class="hot-news">${g.news.map((n) => `<li><a href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.title)}</a> <small>${md(n.date.slice(0, 10))}</small></li>`).join('')}</ul>` : '';
  return `<li><details><summary><span class="hot-n">${esc(g.name)}</span><span class="hot-bar ${tone(v)}"><i style="width:${w.toFixed(0)}%"></i></span><b class="num ${tone(v)}">${pct(v)}</b></summary>${members}${news}</details></li>`;
}

function render() {
  const box = $('#hotBody');
  if (!data) { box.innerHTML = `<p class="f-sum">${loading ? '載入中…（第一次要彙整全市場收盤資料，約需數秒）' : ''}</p>`; return; }
  if (data.error) { box.innerHTML = `<p class="f-sum f-err">${esc(data.error)}</p>`; return; }
  const by = (list) => [...list].filter((g) => fin(g[key])).sort((a, b) => b[key] - a[key]);
  const sectors = by(data.sectors), themes = by(data.themes);
  const max = Math.max(...[...sectors, ...themes].map((g) => Math.abs(g[key])), 0.0001);
  const mk = data.market[key];
  $('#hotAsOf').textContent = `資料到 ${md(data.asOf)} 收盤`;
  box.innerHTML = `<p class="f-sum">同期加權指數 <b class="${tone(mk)}">${pct(mk)}</b>（${key === 'r20' ? `近 20 個交易日，${md(data.from20)} 起` : `近 5 個交易日，${md(data.from5)} 起`}）。點一列可以展開看組內漲幅較大的股票和相關新聞，點股票名稱會切換過去。</p>`
    + '<div class="hot-grid">'
    + `<section><h3>類股排行（前 8）</h3><ol class="hot-list">${sectors.slice(0, 8).map((g) => item(g, max)).join('')}</ol>`
    + `<p class="hot-weak">最弱：${sectors.slice(-3).reverse().map((g) => `${esc(g.name)} <span class="${tone(g[key])}">${pct(g[key])}</span>`).join('、')}</p></section>`
    + `<section><h3>熱門議題</h3><ol class="hot-list">${themes.map((g) => item(g, max)).join('')}</ol></section>`
    + '</div>';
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
  if (on) load();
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
