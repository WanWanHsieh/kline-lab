// 市場要聞（公告欄）：近 48 小時可能影響大盤的新聞標題，預設顯示 4 則，可展開全部或整個收起。
// 每 15 分鐘更新一次（伺服器也快取 15 分鐘）。

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SHOW = 4;

let data = null, opts = null, more = false;
let open = true;
try { open = JSON.parse(localStorage.getItem('kl-mnews-open') ?? 'true') !== false; } catch { /* 無痕模式 */ }

// 台北時間 月/日 時:分
const when = (iso) => { const d = new Date(Date.parse(iso) + 8 * 3600 * 1000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };

function render() {
  const box = $('#mNews');
  if (!data?.items?.length) { box.hidden = true; return; }
  box.hidden = false;
  const list = more ? data.items : data.items.slice(0, SHOW);
  box.innerHTML = `<header class="mnews-h"><h3>市場要聞</h3><small>近 48 小時可能影響大盤的消息・鉅亨網</small>`
    + `<button type="button" class="btn sm" id="mNewsToggle" aria-expanded="${open}">${open ? '收起' : '展開'}</button></header>`
    + (open ? `<ul class="mnews-list">${list.map((n) => `<li><span class="mnews-t num">${esc(when(n.date))}</span>`
      + `<a href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.title)}</a>`
      + `<span class="mnews-tags">${n.topics.map((t) => `<span class="mnews-tag">${esc(t)}</span>`).join('')}</span></li>`).join('')}</ul>`
      + `<footer class="mnews-f">${data.items.length > SHOW ? `<button type="button" class="btn sm" id="mNewsMore">${more ? '只看最新 4 則' : `顯示全部 ${data.items.length} 則`}</button>` : ''}`
      + '<small>依標題關鍵字挑選（利率、通膨、關稅、AI 科技股、大盤急漲急跌、匯率、地緣政治、外資動向），只整理消息，不判斷利多利空，也不是買賣建議。</small></footer>' : '');
}

async function load() {
  try { data = await opts.api('/api/market-news'); } catch { /* 抓不到就先不顯示 */ }
  render();
}

export function initMarketNews(o) {
  opts = o;
  $('#mNews').addEventListener('click', (e) => {
    if (e.target.closest('#mNewsToggle')) {
      open = !open;
      try { localStorage.setItem('kl-mnews-open', JSON.stringify(open)); } catch { /* 無痕模式 */ }
      render();
    } else if (e.target.closest('#mNewsMore')) { more = !more; render(); }
  });
  load();
  setInterval(load, 15 * 60 * 1000);
}
