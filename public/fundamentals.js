// 基本面區塊：月營收、季度財報、法說會與股價反應

const $ = (s) => document.querySelector(s);
const fin = Number.isFinite;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 外部網址只放行 http/https；其他協定（javascript:、data: 等）回傳 null，呼叫端改顯示純文字
export function safeUrl(u) {
  try {
    const p = new URL(String(u ?? '').trim());
    return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : null;
  } catch { return null; }
}
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
const pct = (x, d = 1) => (fin(x) ? (x > 0 ? '+' : '') + (x * 100).toFixed(d) + '%' : '—');
const ratio = (x) => (fin(x) ? (x * 100).toFixed(1) + '%' : '—');
const tpct = (x, d = 1) => `<span class="${tone(x)}">${pct(x, d)}</span>`;
const pp = (x) => (fin(x) ? `<span class="${tone(x)}">${x > 0 ? '+' : ''}${(x * 100).toFixed(1)} 個百分點</span>` : '—');

function money(v, cur) {
  if (!fin(v)) return '—';
  const yi = v / 1e8, d = Math.abs(yi) >= 100 ? 0 : 1;
  const unit = cur === 'TWD' ? '億元' : cur === 'USD' ? '億美元' : `億 ${cur ?? ''}`;
  return `${yi.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })} ${unit}`;
}
const epsUnit = (cur) => (cur === 'TWD' ? '元' : cur === 'USD' ? '美元' : cur ?? '');
const taipeiToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });

// 「更新於 10/08 16:30・資料至 2026-09」
export function asOfText(res, latest) {
  const at = res?.fetchedAt
    ? new Date(res.fetchedAt).toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    : null;
  return [at && `更新於 ${at}`, latest && `資料至 ${latest}`].filter(Boolean).join('・');
}

// 法說會後的股價反應：以會前最後一個收盤價為基準，計算 1／5／20 個交易日後的漲跌與相對大盤
export function confReaction(conf, bars, indexBars) {
  if (!bars?.length || !conf?.date) return null;
  const afterClose = !!conf.time && conf.time >= '13:30';
  let b = -1;
  for (let i = bars.length - 1; i >= 0; i--) {
    const t = bars[i].time;
    if (afterClose ? t <= conf.date : t < conf.date) { b = i; break; }
  }
  if (b < 0 || b === bars.length - 1) return null;
  // 基準日離法說會太遠（例如資料缺口）就不算
  if ((Date.parse(conf.date) - Date.parse(bars[b].time)) / 86400000 > 7) return null;
  const idx = new Map((indexBars || []).map((x) => [x.time, x.close]));
  const out = { base: bars[b].time };
  for (const k of [1, 5, 20]) {
    const j = b + k;
    if (j >= bars.length) { out[`t${k}`] = null; continue; }
    const r = bars[j].close / bars[b].close - 1;
    const ib = idx.get(bars[b].time), ij = idx.get(bars[j].time);
    out[`t${k}`] = { r, ex: ib && ij ? r - (ij / ib - 1) : null, date: bars[j].time };
  }
  return out;
}

/* ---------- 月營收 ---------- */
function renderRevenue(res, cur) {
  const sum = $('#revSum'), bars = $('#revBars');
  $('#revAsOf').textContent = res?.data?.length ? asOfText(res, res.data.at(-1).period) : '';
  if (res?.error || !res?.data?.length) {
    sum.innerHTML = `<span class="f-err">${esc(res?.error || '沒有月營收資料')}</span>`;
    bars.innerHTML = '';
    bars.hidden = true;
    return;
  }
  bars.hidden = false;
  const list = res.data, L = list.at(-1);
  let h = `<b>${L.year} 年 ${L.month} 月</b>營收 <b>${money(L.revenue, cur)}</b>，月增 ${tpct(L.mom)}、年增 ${tpct(L.yoy)}`;
  if (fin(L.ytdYoy)) h += `；今年前 ${L.month} 個月累計 ${money(L.ytd, cur)}，年增 ${tpct(L.ytdYoy)}`;
  const n = Math.min(list.length, 36), recent = list.slice(-n).map((x) => x.revenue);
  const notes = [];
  if (n >= 12 && L.revenue >= Math.max(...recent)) notes.push(`創近 ${n} 個月新高`);
  else if (n >= 12 && L.revenue <= Math.min(...recent)) notes.push(`為近 ${n} 個月新低`);
  let streak = 0;
  const sign = Math.sign(L.yoy ?? 0);
  for (let i = list.length - 1; i >= 0 && sign && Math.sign(list[i].yoy ?? 0) === sign; i--) streak++;
  if (streak >= 3) notes.push(`已連續 ${streak} 個月年${sign > 0 ? '增' : '減'}`);
  h += notes.length ? `，${notes.join('，')}。` : '。';
  sum.innerHTML = h;

  const last = list.slice(-24), max = Math.max(...last.map((x) => x.revenue));
  bars.innerHTML = last.map((x, i) => {
    const label = i === last.length - 1 ? `${x.month}月` : x.month === 1 ? `${x.year}` : '';
    return `<div class="b ${fin(x.yoy) ? tone(x.yoy) : ''} ${i === last.length - 1 ? 'last' : ''}" style="--h:${(x.revenue / max * 100).toFixed(1)}%" title="${x.period}　${money(x.revenue, cur)}　月增 ${pct(x.mom)}　年增 ${pct(x.yoy)}">${label ? `<span>${label}</span>` : ''}</div>`;
  }).join('');
  if (!bars.nextElementSibling?.classList.contains('revlegend')) {
    bars.insertAdjacentHTML('afterend', '<div class="revlegend"><span><i style="background:var(--up)"></i>較去年同月成長</span><span><i style="background:var(--down)"></i>較去年同月衰退</span><span>滑鼠移到長條上看數字</span></div>');
  }
}

/* ---------- 季度財報 ---------- */
// 本益比超過這個值時，代表獲利太低，數字失真
export const PER_DISTORT = 100;

function renderQuarterly(res, cur, price, official) {
  const sum = $('#qSum'), table = $('#qTable');
  $('#qAsOf').textContent = res?.data?.length ? asOfText(res, res.data.at(-1).label) : '';
  if (res?.error || !res?.data?.length) {
    sum.innerHTML = `<span class="f-err">${esc(res?.error || '沒有季報資料')}</span>`;
    table.innerHTML = '';
    return;
  }
  const list = res.data, L = list.at(-1), u = epsUnit(cur);
  let h = `<b>${L.label}</b> 營收 <b>${money(L.revenue, cur)}</b>（季增 ${tpct(L.revenueQoq)}、年增 ${tpct(L.revenueYoy)}），`
    + `毛利率 <b>${ratio(L.grossMargin)}</b>（較上季 ${pp(L.grossMargin - L.grossMarginPrevQ)}），營業利益率 ${ratio(L.operatingMargin)}，`
    + `稅後淨利 ${money(L.netIncome, cur)}，EPS <b>${fin(L.eps) ? L.eps.toFixed(2) : '—'} ${u}</b>（年增 ${tpct(L.epsYoy)}）。`;
  const last4 = list.slice(-4);
  if (last4.length === 4 && last4.every((q) => fin(q.eps))) {
    const ttm = last4.reduce((a, q) => a + q.eps, 0);
    h += ` 近四季 EPS 合計 <b>${ttm.toFixed(2)} ${u}</b>`;
    // 台股優先用證交所公布的本益比，和「評價區間」一致；沒有時才自己算
    const pe = official?.per ?? (fin(price) && ttm > 0 ? price / ttm : null);
    const src = official?.per != null ? `（證交所 ${official.date.slice(5)} 公布）` : `（以目前股價 ${fin(price) ? price.toLocaleString('en-US') : '—'} 計算）`;
    if (ttm <= 0) h += '，近四季合計虧損，沒有本益比';
    else if (fin(pe) && pe > PER_DISTORT) h += `，本益比 ${pe.toFixed(1)} 倍${src}；獲利偏低，本益比失真，不適合用來判斷股價貴或便宜`;
    else if (fin(pe)) h += `，本益比約 <b>${pe.toFixed(1)} 倍</b>${src}`;
    h += '。';
  }
  sum.innerHTML = h;

  const rows = list.slice(-8).reverse();
  table.innerHTML = `<thead><tr><th>季度</th><th>營收</th><th>季增</th><th>年增</th><th>毛利率</th><th>營益率</th><th>淨利率</th><th>EPS</th><th>EPS 年增</th></tr></thead><tbody>${
    rows.map((q, i) => `<tr class="${i === 0 ? 'latest' : ''}"><td>${q.label}</td><td>${money(q.revenue, cur).replace(/ .*/, '')}</td><td>${tpct(q.revenueQoq)}</td><td>${tpct(q.revenueYoy)}</td><td>${ratio(q.grossMargin)}</td><td>${ratio(q.operatingMargin)}</td><td>${ratio(q.netMargin)}</td><td>${fin(q.eps) ? q.eps.toFixed(2) : '—'}</td><td>${tpct(q.epsYoy)}</td></tr>`).join('')
  }</tbody>`;
  table.insertAdjacentHTML('beforeend', `<caption style="caption-side:bottom;text-align:left;font-size:11px;color:var(--muted);padding-top:6px">營收單位：${cur === 'TWD' ? '億元' : cur === 'USD' ? '億美元' : '億'}；EPS 單位：${u}</caption>`);
}

/* ---------- 法說會 ---------- */
let showAll = false, lastCtx = null, bound = false;

function reactionHtml(r) {
  if (!r) return '<div class="react na">尚無會後股價資料</div>';
  const cell = (k, f) => (r[k] ? (f === 'r' ? tpct(r[k].r) : tpct(r[k].ex)) : '<span class="flat">—</span>');
  return `<div class="react num" title="基準日 ${r.base}"><span class="h"></span><span class="h">隔日</span><span class="h">5 日</span><span class="h">20 日</span>`
    + `<span class="rl">股價</span><span>${cell('t1', 'r')}</span><span>${cell('t5', 'r')}</span><span>${cell('t20', 'r')}</span>`
    + `<span class="rl">相對大盤</span><span>${cell('t1', 'ex')}</span><span>${cell('t5', 'ex')}</span><span>${cell('t20', 'ex')}</span></div>`;
}

function renderConferences(ctx) {
  const res = ctx.fund?.conferences, sum = $('#confSum'), list = $('#confList'), more = $('#confMore');
  $('#confAsOf').textContent = res?.data ? asOfText(res) : '';
  if (res?.error || !res?.data?.length) {
    sum.innerHTML = `<span class="f-err">${esc(res?.error || '近兩年沒有法說會紀錄')}</span>`;
    list.innerHTML = '';
    more.hidden = true;
    return;
  }
  const today = taipeiToday();
  const items = res.data.map((c) => ({ ...c, upcoming: c.date >= today, reaction: c.date < today || c.date === today ? confReaction(c, ctx.bars, ctx.indexBars) : null }));

  const parts = [];
  const next = items.filter((c) => c.upcoming).at(-1);
  if (next) parts.push(`下一場法說會：<b>${next.date} ${esc(next.time ?? '')}</b>（${esc(next.place)}）。`);
  const pool = items.filter((c) => c.earnings && c.reaction?.t1);
  const used = pool.length >= 2 ? pool : items.filter((c) => c.reaction?.t1);
  if (used.length) {
    const avg = (f) => { const v = used.map(f).filter(fin); return v.length ? v.reduce((a, x) => a + x, 0) / v.length : null; };
    const ups = used.filter((c) => c.reaction.t1.r > 0).length;
    parts.push(`近兩年 ${used.length} 場${pool.length >= 2 ? '財報' : ''}法說會後，隔日股價平均 ${tpct(avg((c) => c.reaction.t1.r), 2)}（${ups} 次上漲、${used.length - ups} 次下跌或持平），相對大盤平均 ${tpct(avg((c) => c.reaction.t1.ex), 2)}；5 個交易日後平均 ${tpct(avg((c) => c.reaction.t5?.r), 2)}。`);
    if (used.length < 10) parts.push(`<br><span class="f-err">樣本只有 ${used.length} 場，平均值容易被單一事件左右，僅供參考。</span>`);
  }
  sum.innerHTML = parts.join('') || '近兩年的法說會都早於可取得的股價資料。';

  const shown = showAll ? items : items.slice(0, 6);
  list.innerHTML = shown.map((c) => {
    const tag = c.upcoming ? '<span class="tag soon">即將召開</span>' : c.earnings ? '<span class="tag earn">財報法說</span>' : '<span class="tag">論壇／說明會</span>';
    const links = [
      safeUrl(c.slidesZh) && `<a href="${esc(safeUrl(c.slidesZh))}" target="_blank" rel="noopener noreferrer">簡報（中文 PDF）</a>`,
      safeUrl(c.slidesEn) && `<a href="${esc(safeUrl(c.slidesEn))}" target="_blank" rel="noopener noreferrer">簡報（英文 PDF）</a>`,
      safeUrl(c.website) && `<a href="${esc(safeUrl(c.website))}" target="_blank" rel="noopener noreferrer">公司投資人網頁</a>`,
    ].filter(Boolean).join('');
    return `<li><div class="when"><b>${c.date}${c.endDate ? ` – ${c.endDate.slice(5)}` : ''}</b><small>${esc(c.time ?? '')}</small>${tag}</div>`
      + `<div class="what"><p>${esc(c.summary)}</p><span class="place">${esc(c.place)}</span>${links ? `<div class="links">${links}</div>` : ''}</div>`
      + `${c.upcoming ? '<div class="react na">尚未召開</div>' : reactionHtml(c.reaction)}</li>`;
  }).join('');
  more.hidden = items.length <= 6;
  more.textContent = showAll ? '只顯示最近 6 場' : `顯示全部 ${items.length} 場`;
}

export function renderFundamentals(ctx) {
  lastCtx = ctx;
  if (!bound) {
    $('#confMore').addEventListener('click', () => { showAll = !showAll; if (lastCtx) renderConferences(lastCtx); });
    bound = true;
  }
  if (!ctx.fund) {
    ['#revSum', '#qSum', '#confSum'].forEach((s) => { $(s).textContent = ctx.error || '載入中…'; });
    ['#revAsOf', '#qAsOf', '#confAsOf'].forEach((s) => { $(s).textContent = ''; });
    $('#revBars').innerHTML = ''; $('#qTable').innerHTML = ''; $('#confList').innerHTML = ''; $('#confMore').hidden = true;
    $('#fundSrc').textContent = '';
    return;
  }
  const cur = ctx.fund.currency || ctx.quote?.currency;
  $('#fundSrc').textContent = `資料來源：${ctx.fund.sources.join('、')}`;
  renderRevenue(ctx.fund.monthly, cur);
  renderQuarterly(ctx.fund.quarterly, cur, ctx.quote?.price, ctx.officialPer);
  renderConferences(ctx);
}

export function resetFundamentals() { showAll = false; }
