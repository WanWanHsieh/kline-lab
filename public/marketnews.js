// 市場要聞（公告欄）：近 48 小時可能影響大盤的新聞標題，預設顯示 4 則，可展開全部或整個收起。
// 每 15 分鐘更新一次（伺服器也快取 15 分鐘）。

import { newsReaction } from './news.js';
import { safeUrl } from './fundamentals.js';

const $ = (s) => document.querySelector(s);
const PILL = { bullish: ['偏正面', 'up'], bearish: ['偏負面', 'down'], neutral: ['中性', 'flat'] };
const pctTxt = (x) => `${x > 0 ? '+' : ''}${x.toFixed(1)}%`;
const toneOf = (x) => (x > 0.05 ? 'up' : x < -0.05 ? 'down' : 'flat');
let twii = null; // 加權指數近一個月日線 [{time, close}]，算「新聞出來後大盤實際漲跌」
function reactTxt(iso) {
  const r = newsReaction(iso, twii, true);
  if (!r) return '';
  if (!r.day) return '<span class="mnews-react">加權指數反應：收盤後發布，看下一個交易日</span>';
  const p = (lab, x) => (Number.isFinite(x) ? `${lab} <b class="${toneOf(x)}">${pctTxt(x)}</b>` : `${lab} —`);
  return `<span class="mnews-react">加權指數反應（${esc(r.day.slice(5).replace('-', '/'))}）：${p('當天', r.d0)}、${p('隔天', r.d1)}</span>`;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SHOW = 4;

let data = null, opts = null, more = false;
let open = true;
try { open = JSON.parse(localStorage.getItem('kl-mnews-open') ?? 'true') !== false; } catch { /* 無痕模式 */ }

// 台北時間 月/日 時:分
const when = (iso) => { const d = new Date(Date.parse(iso) + 8 * 3600 * 1000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };

function render() {
  const box = $('#mNews');
  if (!data) { box.hidden = true; return; } // 第一次載入中
  box.hidden = false;
  const head = (sub) => `<header class="mnews-h"><h3>市場要聞</h3><small>${esc(sub)}</small>`
    + `<button type="button" class="btn sm" id="mNewsToggle" aria-expanded="${open}">${open ? '收起' : '展開'}</button></header>`;
  // 抓不到或沒有符合的消息時也顯示，才知道公告欄在、只是暫時沒資料
  if (data.error || !data.items?.length) {
    box.innerHTML = head('近 48 小時可能影響大盤的消息')
      + (open ? `<p class="mnews-empty">${data.error ? '新聞來源暫時連不上，15 分鐘內會自動重試。' : '近 48 小時沒有符合條件的大盤消息。'}</p>` : '');
    return;
  }
  const list = more ? data.items : data.items.slice(0, SHOW);
  box.innerHTML = head(`近 48 小時可能影響大盤的消息・${(data.sources ?? ['鉅亨網']).join('、')}`)
    + (open ? `<ul class="mnews-list">${list.map((n) => `<li>${PILL[n.sentiment] ? `<span class="pill ${PILL[n.sentiment][1]}" title="${esc(n.reason)}">${PILL[n.sentiment][0]}</span>` : ''}<span class="mnews-t num">${esc(when(n.date))}</span>`
      + (() => {
        const u = safeUrl(n.link);
        const inner = `${esc(n.title)}${n.source && n.source !== '鉅亨網' ? ` <small class="mnews-src">${esc(n.source)}</small>` : ''}`;
        return u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${inner}</a>` : `<span>${inner}</span>`;
      })()
      + `<span class="mnews-tags">${n.topics.map((t) => `<span class="mnews-tag">${esc(t)}</span>`).join('')}</span>${reactTxt(n.date)}</li>`).join('')}</ul>`
      + `<footer class="mnews-f">${data.items.length > SHOW ? `<button type="button" class="btn sm" id="mNewsMore">${more ? '只看最新 4 則' : `顯示全部 ${data.items.length} 則`}</button>` : ''}`
      + '<small>依標題關鍵字挑選（利率、通膨、關稅、AI 科技股、大盤急漲急跌、匯率、地緣政治、外資動向）。偏正面／偏負面也是用標題關鍵字自動判斷（例如「降息、反彈」算正面，「升息、拋售」算負面），會有誤判，請以原文為準。「加權指數反應」是新聞出來後大盤實際的漲跌（13:30 收盤後的新聞算下一個交易日），是事後的事實；不是股價預測，也不是買賣建議。</small></footer>' : '');
}

async function load() {
  const idx = opts.api('/api/index-charts?range=1mo').then((r) => {
    const t = r.series?.find((s) => s.key === 't00');
    if (t?.points?.length) twii = [{ time: t.from, close: t.prevClose }, ...t.points.map((p) => ({ time: p.time, close: p.price }))];
  }).catch(() => {}); // 抓不到就不顯示反應
  try { data = await opts.api('/api/market-news'); } catch (e) { if (!data?.items?.length) data = { error: e.message }; } // 有舊資料就保留
  render();
  await idx; render();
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
