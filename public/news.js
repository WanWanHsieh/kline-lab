// 近期新聞：利多／利空判讀，以及「合作／訂單」分頁（資料來自 /api/profile）

import { asOfText } from './fundamentals.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LABEL = { bullish: ['利多', 'up'], bearish: ['利空', 'down'], neutral: ['中性', 'flat'] };
const SHOW = 8;

let filter = 'all', showAll = false, lastCtx = null, bound = false;

const fmtDate = (iso) => new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

function renderPartners(profile) {
  const el = $('#newsPartners');
  const list = profile?.partners ?? [];
  el.hidden = !list.length;
  if (list.length) {
    el.innerHTML = `<span class="pl">近 90 天標題提到的合作對象：</span>${list.slice(0, 12).map((x) => `<span class="chip">${esc(x.name)}${x.count > 1 ? ` <small>×${x.count}</small>` : ''}</span>`).join('')}`;
  }
}

function newsItem(x) {
  const [lab, cls] = LABEL[x.sentiment];
  return `<li><span class="pill ${cls}">${lab}</span><div class="nb"><a href="${esc(x.link)}" target="_blank" rel="noopener">${esc(x.title)}</a>`
    + `<span class="nm">${fmtDate(x.date)}・${esc(x.source)}</span><span class="nr">${esc(x.reason)}</span></div></li>`;
}

function dealItem(d) {
  const title = d.link ? `<a href="${esc(d.link)}" target="_blank" rel="noopener">${esc(d.title)}</a>` : `<span>${esc(d.title)}</span>`;
  return `<li><span class="stag">${d.kind}</span><div class="nb">${title}<span class="nm">${d.date}・${esc(d.source)}</span></div></li>`;
}

function render(ctx) {
  const n = ctx.news, deals = ctx.profile?.deals ?? null;
  const sum = $('#newsSum'), list = $('#newsList'), more = $('#newsMore'), tabs = $('#newsTabs');
  $('#newsAsOf').textContent = n ? asOfText(n) : '';
  renderPartners(ctx.profile);

  const items = n?.items ?? [];
  const c = n?.counts ?? { bullish: 0, bearish: 0, neutral: 0 };
  if (!n) {
    sum.innerHTML = ctx.error ? `<span class="f-err">${esc(ctx.error)}</span>` : '載入中…';
  } else if (!items.length) {
    sum.innerHTML = '<span class="f-err">近 14 天沒有找到這檔股票的相關新聞。</span>';
  } else {
    const seg = (k) => (c[k] ? `<i class="${LABEL[k][1]}" style="flex:${c[k]}" title="${LABEL[k][0]} ${c[k]} 則"></i>` : '');
    sum.innerHTML = `<span>近 14 天 ${items.length} 則：<b class="up">利多 ${c.bullish}</b>、<b class="down">利空 ${c.bearish}</b>、<b class="flat">中性 ${c.neutral}</b></span>`
      + `<span class="nbar" aria-hidden="true">${seg('bullish')}${seg('neutral')}${seg('bearish')}</span>`;
  }
  $('#newsAi').hidden = !n?.summary;
  if (n?.summary) $('#newsAi').innerHTML = `<b>Claude 整理：</b>${esc(n.summary)}`;
  $('#newsMethod').textContent = !n ? '' : n.method === 'claude'
    ? `由 Claude（${n.model}）依新聞標題判讀。`
    : `${n.note ?? ''}。關鍵字規則只看標題用字，常把描述股價或觀點文章判錯，僅供參考。`;

  const tabDefs = [];
  if (items.length) tabDefs.push(['all', `全部 ${items.length}`], ['bullish', `利多 ${c.bullish}`], ['bearish', `利空 ${c.bearish}`], ['neutral', `中性 ${c.neutral}`]);
  if (deals) tabDefs.push(['deals', `合作／訂單 ${deals.length}`]);
  if (!tabDefs.some(([k]) => k === filter)) filter = tabDefs[0]?.[0] ?? 'all';
  tabs.hidden = !tabDefs.length;
  tabs.innerHTML = tabDefs.map(([k, t]) => `<button type="button" data-k="${k}" aria-pressed="${k === filter}">${t}</button>`).join('');

  let rows, html;
  if (filter === 'deals') {
    rows = deals ?? [];
    html = (showAll ? rows : rows.slice(0, SHOW)).map(dealItem).join('')
      || `<li class="f-err">${esc(ctx.profile?.dealsError || '近 90 天沒有找到合作、併購或訂單相關的消息。')}</li>`;
  } else {
    rows = items.filter((x) => filter === 'all' || x.sentiment === filter);
    html = (showAll ? rows : rows.slice(0, SHOW)).map(newsItem).join('') || (items.length ? '<li class="f-err">這個分類沒有新聞。</li>' : '');
  }
  list.innerHTML = html;
  more.hidden = rows.length <= SHOW;
  more.textContent = showAll ? `只顯示 ${SHOW} 則` : `顯示全部 ${rows.length} 則`;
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
