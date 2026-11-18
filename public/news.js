// 近期新聞：利多／利空判讀，以及「合作／訂單」分頁（資料來自 /api/profile）

import { asOfText, safeUrl } from './fundamentals.js';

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

// 新聞利多／利空是否可信：只有 Claude 判讀才算，關鍵字規則不算（關鍵字只標「偏正面／偏負面」，也不畫在 K 線圖上）
export const sentimentReliable = (news) => news?.method === 'claude';
const KW_LABEL = { bullish: ['偏正面', 'up'], bearish: ['偏負面', 'down'], neutral: ['中性', 'flat'] };

// ---------- 新聞出來後股價的實際反應（事後的事實，不是預測） ----------
// 收盤後（台股 13:30、美股 16:00 紐約時間）或休市日的新聞，算到下一個交易日。
// bars：日 K（time 為 YYYY-MM-DD，依交易所當地日期），回傳 { day, d0, d1 }：反應日、當天漲跌％、隔天漲跌％
export function newsReaction(iso, bars, tw) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t) || !bars?.length) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tw ? 'Asia/Taipei' : 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const after = +parts.hour * 60 + +parts.minute >= (tw ? 13 * 60 + 30 : 16 * 60);
  const i = bars.findIndex((b) => (after ? b.time > date : b.time >= date));
  if (i < 1) return i === -1 ? { day: null, d0: null, d1: null } : null;
  const chg = (k) => (bars[k] && bars[k - 1]?.close ? (bars[k].close / bars[k - 1].close - 1) * 100 : null);
  return { day: bars[i].time, d0: chg(i), d1: chg(i + 1) };
}

const pctTxt = (x) => `${x > 0 ? '+' : ''}${x.toFixed(1)}%`;
const toneOf = (x) => (x > 0.05 ? 'up' : x < -0.05 ? 'down' : 'flat');
function reactionHtml(r) {
  if (!r) return '';
  if (!r.day) return '<span class="n-react">股價反應：收盤後發布，看下一個交易日</span>';
  const p = (lab, x) => (Number.isFinite(x) ? `${lab} <b class="${toneOf(x)}">${pctTxt(x)}</b>` : `${lab} —`);
  return `<span class="n-react">股價反應（${esc(r.day.slice(5).replace('-', '/'))}）：${p('當天', r.d0)}、${p('隔天', r.d1)}</span>`;
}

// 網址不合格（非 http/https）時只顯示標題文字，不輸出 <a>
function linkOrText(link, title) {
  const u = safeUrl(link);
  return u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(title)}</a>` : `<span>${esc(title)}</span>`;
}

function newsItem(x, tagged, react, kw) {
  const body = `<div class="nb">${linkOrText(x.link, x.title)}`
    + `<span class="nm">${x.dated === 'indexed' ? `<span class="n-idx" title="這是 Google News 收錄這則新聞的時間，可能比原文發布時間晚（舊文章重新被收錄時會差很多），請點開確認原文日期">${fmtDate(x.date)} 收錄</span>` : fmtDate(x.date)}・${esc(x.source)}</span>${reactionHtml(react)}${tagged ? `<span class="nr">${esc(x.reason)}</span>` : ''}</div>`;
  if (!tagged) return `<li class="plain">${body}</li>`;
  const [lab, cls] = (kw ? KW_LABEL : LABEL)[x.sentiment];
  return `<li><span class="pill ${cls}">${lab}</span>${body}</li>`;
}

// 正面／負面新聞之後，股價當天實際上漲的有幾則（只算已經有反應日的）
export function reactionStats(items, reacts) {
  const s = { bullish: { up: 0, n: 0 }, bearish: { up: 0, n: 0 } };
  items.forEach((x, i) => {
    const r = reacts[i];
    if (!s[x.sentiment] || !Number.isFinite(r?.d0)) return;
    s[x.sentiment].n++;
    if (r.d0 > 0) s[x.sentiment].up++;
  });
  return s;
}

function dealItem(d) {
  const title = linkOrText(d.link, d.title);
  return `<li><span class="stag">${d.kind}</span><div class="nb">${title}<span class="nm">${d.date}・${esc(d.source)}</span></div></li>`;
}

function render(ctx) {
  const n = ctx.news, deals = ctx.profile?.deals ?? null;
  const sum = $('#newsSum'), list = $('#newsList'), more = $('#newsMore'), tabs = $('#newsTabs');
  $('#newsAsOf').textContent = n ? asOfText(n) : '';
  renderPartners(ctx.profile);

  const items = n?.items ?? [];
  const c = n?.counts ?? { bullish: 0, bearish: 0, neutral: 0 };
  // Claude 判讀時顯示利多／利空；關鍵字規則誤判較多，改標「偏正面／偏負面」並說明限制
  const tagged = !!n && items.length > 0;
  const kw = !sentimentReliable(n);
  const L = kw ? KW_LABEL : LABEL;
  const reacts = items.map((x) => newsReaction(x.date, ctx.bars, ctx.tw));
  const rs = reactionStats(items, reacts);
  const statTxt = (k) => (rs[k].n ? `${L[k][0]}的 ${rs[k].n} 則，當天股價上漲 ${rs[k].up} 則` : '');
  const stats = [statTxt('bullish'), statTxt('bearish')].filter(Boolean).join('；');
  if (!n) {
    sum.innerHTML = ctx.error ? `<span class="f-err">${esc(ctx.error)}</span>` : '載入中…';
  } else if (!items.length) {
    sum.innerHTML = '<span class="f-err">近 14 天沒有找到這檔股票的相關新聞。</span>';
  } else if (tagged) {
    const seg = (k) => (c[k] ? `<i class="${LABEL[k][1]}" style="flex:${c[k]}" title="${LABEL[k][0]} ${c[k]} 則"></i>` : '');
    sum.innerHTML = `<span>近 14 天 ${items.length} 則：<b class="up">${L.bullish[0]} ${c.bullish}</b>、<b class="down">${L.bearish[0]} ${c.bearish}</b>、<b class="flat">中性 ${c.neutral}</b></span>`
      + `<span class="nbar" aria-hidden="true">${seg('bullish')}${seg('neutral')}${seg('bearish')}</span>`
      + (stats ? `<span class="n-stat">${stats}</span>` : '');
  }
  $('#newsAi').hidden = !n?.summary;
  if (n?.summary) $('#newsAi').innerHTML = `<b>Claude 整理：</b>${esc(n.summary)}`;
  $('#newsMethod').textContent = !n ? '' : !kw
    ? `由 Claude（${n.model}）依新聞標題判讀。`
    : '偏正面／偏負面是用標題關鍵字自動判斷（例如「創新高、接單」算正面，「虧損、下修」算負面），反諷或「虧損收斂」這類句子會判斷錯，大約七成準，請以原文為準。';

  const tabDefs = [];
  if (items.length) {
    tabDefs.push(['all', `全部 ${items.length}`]);
    tabDefs.push(['bullish', `${L.bullish[0]} ${c.bullish}`], ['bearish', `${L.bearish[0]} ${c.bearish}`], ['neutral', `中性 ${c.neutral}`]);
  }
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
    rows = items.map((x, i) => [x, reacts[i]]).filter(([x]) => filter === 'all' || x.sentiment === filter);
    html = (showAll ? rows : rows.slice(0, SHOW)).map(([x, r]) => newsItem(x, tagged, r, kw)).join('') || (items.length ? '<li class="f-err">這個分類沒有新聞。</li>' : '');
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
