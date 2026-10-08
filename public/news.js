// 近期新聞與利多／利空判讀

import { asOfText } from './fundamentals.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LABEL = { bullish: ['利多', 'up'], bearish: ['利空', 'down'], neutral: ['中性', 'flat'] };
const SHOW = 8;

let filter = 'all', showAll = false, lastCtx = null, bound = false;

const fmtDate = (iso) => new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

function render(ctx) {
  const n = ctx.news, sum = $('#newsSum'), list = $('#newsList'), more = $('#newsMore'), tabs = $('#newsTabs');
  $('#newsAsOf').textContent = n ? asOfText(n) : '';
  if (!n) {
    sum.innerHTML = ctx.error ? `<span class="f-err">${esc(ctx.error)}</span>` : '載入中…';
    list.innerHTML = ''; more.hidden = true; tabs.hidden = true; $('#newsAi').hidden = true; $('#newsMethod').textContent = '';
    return;
  }
  if (!n.items.length) {
    sum.innerHTML = '<span class="f-err">近 14 天沒有找到這檔股票的相關新聞。</span>';
    list.innerHTML = ''; more.hidden = true; tabs.hidden = true; $('#newsAi').hidden = true; $('#newsMethod').textContent = '';
    return;
  }

  const c = n.counts, total = n.items.length;
  const seg = (k) => (c[k] ? `<i class="${LABEL[k][1]}" style="flex:${c[k]}" title="${LABEL[k][0]} ${c[k]} 則"></i>` : '');
  sum.innerHTML = `<span>近 14 天 ${total} 則：<b class="up">利多 ${c.bullish}</b>、<b class="down">利空 ${c.bearish}</b>、<b class="flat">中性 ${c.neutral}</b></span>`
    + `<span class="nbar" aria-hidden="true">${seg('bullish')}${seg('neutral')}${seg('bearish')}</span>`;

  $('#newsAi').hidden = !n.summary;
  if (n.summary) $('#newsAi').innerHTML = `<b>Claude 整理：</b>${esc(n.summary)}`;
  $('#newsMethod').textContent = n.method === 'claude'
    ? `由 Claude（${n.model}）依新聞標題判讀。`
    : `${n.note ?? ''}。關鍵字規則只看標題用字，常把描述股價或觀點文章判錯，僅供參考。`;

  tabs.hidden = false;
  tabs.innerHTML = [['all', `全部 ${total}`], ['bullish', `利多 ${c.bullish}`], ['bearish', `利空 ${c.bearish}`], ['neutral', `中性 ${c.neutral}`]]
    .map(([k, t]) => `<button type="button" data-k="${k}" aria-pressed="${k === filter}">${t}</button>`).join('');

  const items = n.items.filter((x) => filter === 'all' || x.sentiment === filter);
  const shown = showAll ? items : items.slice(0, SHOW);
  list.innerHTML = shown.map((x) => {
    const [lab, cls] = LABEL[x.sentiment];
    return `<li><span class="pill ${cls}">${lab}</span><div class="nb"><a href="${esc(x.link)}" target="_blank" rel="noopener">${esc(x.title)}</a>`
      + `<span class="nm">${fmtDate(x.date)}・${esc(x.source)}</span><span class="nr">${esc(x.reason)}</span></div></li>`;
  }).join('') || '<li class="f-err">這個分類沒有新聞。</li>';
  more.hidden = items.length <= SHOW;
  more.textContent = showAll ? `只顯示 ${SHOW} 則` : `顯示全部 ${items.length} 則`;
}

export function renderNews(ctx) {
  lastCtx = ctx;
  if (!bound) {
    $('#newsTabs').addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      filter = t.dataset.k; showAll = false;
      render(lastCtx);
    });
    $('#newsMore').addEventListener('click', () => { showAll = !showAll; render(lastCtx); });
    bound = true;
  }
  render(ctx);
}

export function resetNews() { filter = 'all'; showAll = false; }
