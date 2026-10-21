// 自選股總覽表：一列一檔，點列切換到該股票；表頭可排序

import { limitState } from './indicators.js';

const $ = (s) => document.querySelector(s);
const fin = Number.isFinite;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
const pct = (x, d = 1) => (fin(x) ? (x > 0 ? '+' : '') + (x * 100).toFixed(d) + '%' : '—');
const fv = (x) => (fin(x) ? Math.round(x).toLocaleString('zh-TW') : '—');
const TREND = { bull: ['多頭', 'up'], bear: ['空頭', 'down'], mixed: ['盤整', 'flat'] };

// 排序用的數值；字串欄位用代號
const COLS = [
  { key: 'symbol', label: '股票', val: (r) => r.symbol },
  { key: 'price', label: '股價', val: (r) => r.price },
  { key: 'changePct', label: '漲跌', val: (r) => r.changePct },
  // 開盤價與「現價 − 開盤價」的價差（排序依價差幅度，不同價位的股票才能比較）
  { key: 'sinceOpen', label: '開盤', val: (r) => (fin(r.open) && fin(r.price) && r.open ? r.price / r.open - 1 : null) },
  { key: 'hl', label: '今天發生什麼', val: (r) => r.highlights?.length || null },
  { key: 'trend', label: '均線', val: (r) => ({ bull: 1, mixed: 0, bear: -1 }[r.trend] ?? null) },
  { key: 'rsi', label: 'RSI', val: (r) => r.rsi },
  { key: 'ret20', label: '近 20 日', val: (r) => r.ret20 },
  { key: 'perPct', label: '本益比位置', val: (r) => r.perPct },
  { key: 'revYoy', label: '月營收年增', val: (r) => r.revYoy },
  { key: 'foreign20', label: '外資 20 日', val: (r) => r.foreign20 },
];

let sortKey = null, sortDir = -1, lastCtx = null, bound = false;

// 篩選條件：可以複選，全部符合才列出。只是依數字篩選，不代表建議買進
export const FILTERS = [
  { key: 'inst', label: '法人連買', hint: '外資或投信連續 3 日以上買超', test: (r) => r.foreignStreak >= 3 || r.trustStreak >= 3 },
  { key: 'noSell', label: '法人沒有連賣', hint: '外資、投信都沒有連續 3 日以上賣超', test: (r) => !(r.foreignStreak <= -3) && !(r.trustStreak <= -3) },
  { key: 'bull', label: '均線多頭', hint: '5 日 > 20 日 > 60 日均線', test: (r) => r.trend === 'bull' },
  { key: 'safe', label: '排除處置／注意股', hint: '沒有被列為處置股或注意股', test: (r) => !r.risk },
  { key: 'pe', label: '本益比不在高檔', hint: '本益比在近 5 年第 80 百分位以下（沒有本益比或失真的不列入）', test: (r) => Number.isFinite(r.perPct) && r.perPct < 0.8 },
  { key: 'rev', label: '營收年增', hint: '最新月營收年增率大於 0', test: (r) => r.revYoy > 0 },
  { key: 'rsi', label: 'RSI 不過熱', hint: 'RSI 低於 70', test: (r) => Number.isFinite(r.rsi) && r.rsi < 70 },
  { key: 'open', label: '開盤後走強', hint: '現價高於今天開盤價', test: (r) => Number.isFinite(r.price) && Number.isFinite(r.open) && r.price > r.open },
];
let active = new Set((() => { try { return JSON.parse(localStorage.getItem('kl-ov-filter')) || []; } catch { return []; } })());
const saveFilters = () => { try { localStorage.setItem('kl-ov-filter', JSON.stringify([...active])); } catch { /* 無痕模式 */ } };
export const applyFilters = (rows, keys) => rows.filter((r) => FILTERS.filter((f) => keys.has(f.key)).every((f) => f.test(r)));

function cell(r, key) {
  switch (key) {
    case 'symbol': return `<b>${esc(r.name)}</b>${r.lim ? `<b class="tk-lim">${r.lim === 'up' ? '漲停' : '跌停'}</b>` : ''}<small>${esc(r.symbol)}</small>`;
    case 'price': return fin(r.price) ? r.price.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '—';
    case 'changePct': return `<span class="${tone(r.changePct)}">${pct(r.changePct, 2)}</span>`;
    case 'sinceOpen': {
      if (!fin(r.open) || !r.open) return '—';
      const d = fin(r.price) ? +(r.price - r.open).toFixed(2) : null;
      const n = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 2 });
      return `${n(r.open)}<small class="${tone(d)}">價差 ${d == null ? '—' : `${d > 0 ? '+' : d < 0 ? '−' : ''}${n(Math.abs(d))}`}</small>`;
    }
    case 'trend': { const t = TREND[r.trend]; return t ? `<span class="pill ${t[1]}">${t[0]}</span>` : '—'; }
    case 'rsi': return fin(r.rsi) ? `<span class="${r.rsi >= 70 || r.rsi <= 30 ? 'warn' : ''}">${r.rsi.toFixed(0)}</span>` : '—';
    case 'ret20': return `<span class="${tone(r.ret20)}">${pct(r.ret20)}</span>`;
    case 'perPct':
      if (fin(r.perPct)) return `${r.per.toFixed(1)} 倍<small class="${r.perPct >= 0.8 ? 'down' : r.perPct <= 0.2 ? 'up' : ''}">第 ${Math.round(r.perPct * 100)} 百分位</small>`;
      return fin(r.per) && r.per > 100 ? '<small>失真</small>' : '—';
    case 'revYoy': return fin(r.revYoy) ? `<span class="${tone(r.revYoy)}">${pct(r.revYoy)}</span><small>${esc(r.revPeriod?.slice(5) ?? '')} 月</small>` : '—';
    case 'foreign20':
      if (!fin(r.foreign20)) return '—';
      return `<span class="${tone(r.foreign20)}">${r.foreign20 > 0 ? '+' : ''}${fv(r.foreign20)}</span>${Math.abs(r.foreignStreak) >= 3 ? `<small>連 ${Math.abs(r.foreignStreak)} 日${r.foreignStreak > 0 ? '買' : '賣'}</small>` : ''}`;
    case 'hl': return r.highlights?.length ? `<span class="hls">${r.highlights.map((h) => `<span class="hl ${esc(h.tone)}">${esc(h.text)}</span>`).join('')}</span>` : '<small>—</small>';
    default: return '';
  }
}

function render(ctx) {
  const box = $('#ovBody'), note = $('#ovNote');
  if (ctx.error) { box.innerHTML = ''; note.innerHTML = `<span class="f-err">${esc(ctx.error)}</span>`; return; }
  if (!ctx.rows) { box.innerHTML = ''; note.textContent = ctx.watch.length ? '載入中…（每檔要查技術面、本益比、營收與法人資料，第一次約需數秒）' : '還沒有自選股。'; return; }
  // 股價與漲跌用最新的即時報價覆蓋
  const rows = ctx.rows.filter((r) => ctx.watch.includes(r.symbol)).map((r) => {
    const q = ctx.quotes.get(r.symbol);
    return q ? { ...r, price: q.price, changePct: q.changePct, open: q.open ?? r.open, name: q.name ?? r.name, lim: q.market === 'TW' ? limitState(q) : null } : r;
  });
  // 篩選列：顯示每個條件、符合幾檔
  const total = rows.length;
  const shown = applyFilters(rows, active);
  $('#ovFilters').innerHTML = '<span class="ovf-label">篩選</span>'
    + FILTERS.map((f) => `<button type="button" class="ovf" data-f="${f.key}" aria-pressed="${active.has(f.key)}" title="${esc(f.hint)}">${f.label}</button>`).join('')
    + (active.size ? `<span class="ovf-count">符合 <b>${shown.length}</b> / ${total} 檔</span><button type="button" class="ovf-clear" data-f="__clear">清除</button>` : '');
  rows.splice(0, rows.length, ...shown);
  if (active.size && !rows.length) { box.innerHTML = '<p class="ovf-none">沒有符合所有條件的股票，可以少選幾個條件試試。</p>'; return; }
  if (sortKey) {
    const col = COLS.find((c) => c.key === sortKey);
    rows.sort((a, b) => {
      const x = col.val(a), y = col.val(b);
      if (x == null) return 1;
      if (y == null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sortDir;
    });
  }
  box.innerHTML = `<table class="qt ov num"><thead><tr>${COLS.map((c) => `<th data-k="${c.key}" aria-sort="${sortKey === c.key ? (sortDir > 0 ? 'ascending' : 'descending') : 'none'}">${c.label}${sortKey === c.key ? (sortDir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr data-s="${esc(r.symbol)}" class="${r.symbol === ctx.current ? 'latest' : ''}${r.lim ? ` lim-${r.lim}` : ''}">${COLS.map((c) => `<td>${cell(r, c.key)}</td>`).join('')}</tr>`).join('')
  }</tbody></table>`;
  const at = new Date(ctx.fetchedAt).toLocaleTimeString('zh-TW', { hour12: false, hour: '2-digit', minute: '2-digit' });
  note.textContent = `點表頭可排序，點一列可切換到該股票。股價即時更新；其他欄位更新於 ${at}。本益比位置為近 5 年百分位，美股沒有本益比、營收與法人資料。「開盤」下方的價差是現價減今天開盤價。上方的篩選只是依數字條件列出股票（滑鼠移到按鈕上可以看條件），不代表建議買進。「今天發生什麼」列出當天的均線交叉、爆量、60 日新高低、法人連續買賣超、處置／注意股與 7 天內的除權息、股東會。`;
}

export function renderOverview(ctx) {
  lastCtx = ctx;
  if (!bound) {
    $('#ovFilters').addEventListener('click', (e) => {
      const b = e.target.closest('[data-f]');
      if (!b) return;
      if (b.dataset.f === '__clear') active.clear();
      else if (active.has(b.dataset.f)) active.delete(b.dataset.f);
      else active.add(b.dataset.f);
      saveFilters();
      render(lastCtx);
    });
    $('#ovBody').addEventListener('click', (e) => {
      const th = e.target.closest('th[data-k]');
      if (th) {
        sortDir = sortKey === th.dataset.k ? -sortDir : -1;
        sortKey = th.dataset.k;
        render(lastCtx);
        return;
      }
      const tr = e.target.closest('tr[data-s]');
      if (tr) lastCtx.onPick(tr.dataset.s);
    });
    bound = true;
  }
  render(ctx);
}
