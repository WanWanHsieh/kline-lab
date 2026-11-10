// 營收排行：全市場最新月營收，依年增率／累計年增率／月增率／營收金額排序，可依規模、產業篩選，
// 預設排除併購、建案認列、證券、低基期等一次性或特殊因素。按下「營收排行」才載入。

const $ = (s) => document.querySelector(s);
const fin = Number.isFinite;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
const pct = (x) => (fin(x) ? `${x > 0 ? '+' : ''}${x.toFixed(1)}%` : '—');

const SORTS = [['yoy', '年增率'], ['cum', '累計年增'], ['mom', '月增率'], ['rev', '營收金額'], ['eps', 'EPS']];
// 最新公布：0＝全部；1＝今天新增；3＝近 3 天新增（網站記錄每家第一次出現在官方資料的日期）
const NEWS = [[0, '全部'], [1, '今天新增'], [3, '近 3 天新增']];
const SIZES = [[0, '全部'], [3, '3 億以上'], [10, '10 億以上'], [50, '50 億以上']];
const LIMIT = 50;

let data = null, loading = false, open = false, opts = null;
let st = { sort: 'yoy', size: 3, ind: '', clean: true, q: '', fresh: 0 };
try { st = { ...st, ...JSON.parse(localStorage.getItem('kl-rev-opts') || '{}') }; } catch { /* 無痕模式 */ }
const save = () => { try { localStorage.setItem('kl-rev-opts', JSON.stringify(st)); } catch { /* 無痕模式 */ } };

const taipeiDay = (offset = 0) => new Date(Date.now() + 8 * 3600 * 1000 - offset * 86400000).toISOString().slice(0, 10);
export function filterRevenue(rows, s, today = taipeiDay()) {
  const q = (s.q || '').trim();
  const since = s.fresh ? new Date(Date.parse(today) - (s.fresh - 1) * 86400000).toISOString().slice(0, 10) : null;
  return rows
    .filter((r) => !since || (r.seen && r.seen >= since))
    .filter((r) => r.rev >= s.size && (!s.ind || r.ind === s.ind) && (!s.clean || !r.flags.length) && fin(r[s.sort]))
    .filter((r) => !q || r.code.includes(q) || r.name.includes(q))
    .sort((a, b) => b[s.sort] - a[s.sort]);
}

function controls() {
  const inds = [...new Set(data.rows.map((r) => r.ind))].filter(Boolean).sort((a, b) => a.localeCompare(b, 'zh-Hant'));
  return `<div class="rev-ctrl">
    <span class="tabs" role="group" aria-label="排序">${SORTS.map(([k, t]) => `<button type="button" data-sort="${k}" aria-pressed="${st.sort === k}">${t}</button>`).join('')}</span>
    ${data.tracking ? `<span class="tabs" role="group" aria-label="最新公布">${NEWS.map(([v, t]) => `<button type="button" data-fresh="${v}" aria-pressed="${(st.fresh || 0) === v}">${t}</button>`).join('')}</span>` : ''}
    <span class="tabs" role="group" aria-label="營收規模">${SIZES.map(([v, t]) => `<button type="button" data-size="${v}" aria-pressed="${st.size === v}">${t}</button>`).join('')}</span>
    <select id="revInd" aria-label="產業"><option value="">全部產業</option>${inds.map((i) => `<option ${i === st.ind ? 'selected' : ''}>${esc(i)}</option>`).join('')}</select>
    <label class="rev-clean"><input type="checkbox" id="revClean" ${st.clean ? 'checked' : ''}> 排除一次性因素</label>
    <input type="search" id="revQ" placeholder="代號或名稱" value="${esc(st.q)}" aria-label="搜尋公司">
  </div>`;
}

function render() {
  const box = $('#revBody');
  if (!data) { box.innerHTML = `<p class="f-sum">${loading ? '載入中…（全市場月營收約 2,000 家，第一次約需數秒）' : ''}</p>`; return; }
  if (data.error) { box.innerHTML = `<p class="f-sum f-err">${esc(data.error)}</p>`; return; }
  const [y, m] = data.month.split('-');
  $('#revAsOf').textContent = `${y} 年 ${+m} 月營收${data.incomeQ ? `・EPS 為 ${data.incomeQ.replace(' Q', ' 年前 ')} 季累計` : ''}`;
  // 月中以前證交所彙總檔還沒更新時，資料改從公開資訊觀測站來，公司還在陸續申報
  $('#revSrc').textContent = data.source === 'mops'
    ? `資料來源：公開資訊觀測站（各公司陸續申報中，目前 ${data.rows.length.toLocaleString('en-US')} 家；證交所彙總檔約月中更新）`
    : '資料來源：證交所、櫃買中心（每月 10 日前公布）';
  const list = filterRevenue(data.rows, st);
  const focusQ = document.activeElement?.id === 'revQ';
  box.innerHTML = controls()
    + `<p class="rev-count">符合 <b>${list.length}</b> 家，列出前 ${Math.min(LIMIT, list.length)} 家${st.clean ? '（已排除併購、建案認列、證券、低基期）' : ''}</p>`
    + `<div class="tscroll"><table class="qt num rev-t"><thead><tr><th>#</th><th>公司</th><th>產業</th><th>月營收（億）</th><th>年增</th><th>月增</th><th>累計年增</th><th title="今年累計至最新一季（官方綜合損益表）">EPS（元）</th><th title="今年累計至最新一季">稅前淨利（億）</th><th>公司說明</th></tr></thead><tbody>${
      list.slice(0, LIMIT).map((r, i) => `<tr><td>${i + 1}</td><td><a href="#${esc(r.code)}">${esc(r.name)}</a> <small>${esc(r.code)}・${esc(r.mk)}</small></td><td><small>${esc(r.ind)}</small></td>`
        + `<td>${r.rev.toLocaleString('en-US', { maximumFractionDigits: 1 })}</td><td class="${tone(r.yoy)}">${pct(r.yoy)}</td><td class="${tone(r.mom)}">${pct(r.mom)}</td><td class="${tone(r.cum)}">${pct(r.cum)}</td>`
        + `<td class="${tone(r.eps)}">${fin(r.eps) ? r.eps.toFixed(2) : '—'}</td><td class="${tone(r.pretax)}">${fin(r.pretax) ? r.pretax.toLocaleString('en-US', { maximumFractionDigits: 1 }) : '—'}</td>`
        + `<td class="rev-note">${r.seen ? `<span class="rev-new">${esc(r.seen.slice(5).replace('-', '/'))} 新增</span>` : ''}${r.flags.map((f) => `<span class="rev-flag">${esc(f)}</span>`).join('')}<span title="${esc(r.note)}">${esc(r.note)}</span></td></tr>`).join('')
    }</tbody></table></div>`;
  if (focusQ) { const q = $('#revQ'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
}

async function load() {
  if (loading || (data && !data.error)) return;
  loading = true; render();
  try { data = await opts.api('/api/revenue-rank'); } catch (e) { data = { error: e.message }; }
  loading = false; render();
}

function setOpen(on) {
  open = on;
  $('#revPanel').hidden = !on;
  $('#revToggle').setAttribute('aria-expanded', on);
  $('#revToggle').textContent = on ? '收起營收' : '營收排行';
  try { localStorage.setItem('kl-rev-open', JSON.stringify(on)); } catch { /* 無痕模式 */ }
  if (on) load();
}

export function initRevenue(o) {
  opts = o;
  $('#revToggle').addEventListener('click', () => setOpen(!open));
  const box = $('#revBody');
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-sort], button[data-size], button[data-fresh]');
    if (!b) return;
    if (b.dataset.fresh) st.fresh = +b.dataset.fresh;
    if (b.dataset.sort) st.sort = b.dataset.sort;
    if (b.dataset.size) st.size = +b.dataset.size;
    save(); render();
  });
  box.addEventListener('change', (e) => {
    if (e.target.id === 'revInd') st.ind = e.target.value;
    if (e.target.id === 'revClean') st.clean = e.target.checked;
    save(); render();
  });
  box.addEventListener('input', (e) => { if (e.target.id === 'revQ') { st.q = e.target.value; render(); } });
  let saved = false;
  try { saved = JSON.parse(localStorage.getItem('kl-rev-open')) === true; } catch { /* 無痕模式 */ }
  setOpen(saved);
}
