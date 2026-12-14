// 評價區間（本益比、股價淨值比、殖利率）與籌碼（三大法人、融資融券）

import { percentileRank, quantile } from './indicators.js';
import { asOfText, PER_DISTORT } from './fundamentals.js';

const $ = (s) => document.querySelector(s);
const fin = Number.isFinite;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
const pct = (x, d = 1) => (fin(x) ? (x > 0 ? '+' : '') + (x * 100).toFixed(d) + '%' : '—');
const tpct = (x, d = 1) => `<span class="${tone(x)}">${pct(x, d)}</span>`;
const fv = (x) => (fin(x) ? Math.round(x).toLocaleString('zh-TW') : '—');
const signed = (x) => (fin(x) ? `<span class="${tone(x)}">${x > 0 ? '+' : ''}${fv(x)}</span>` : '—');

const perDistorted = (per) => !fin(per) || per > PER_DISTORT;

let valKey = null, instKey = 'total', lastCtx = null, bound = false, instDays = 10; // valKey 為 null 時依資料自動選

/* ---------- 迷你圖表 ---------- */
const charts = {};
function chart(id, opts) {
  if (!charts[id]) charts[id] = { c: window.LightweightCharts.createChart($('#' + id), opts), series: [] };
  const ch = charts[id];
  ch.c.applyOptions(opts);
  ch.series.forEach((s) => ch.c.removeSeries(s));
  ch.series = [];
  return ch;
}
function add(ch, kind, opts) { const s = ch.c[`add${kind}Series`](opts); ch.series.push(s); return s; }
function clearChart(id) { if (charts[id]) { charts[id].series.forEach((s) => charts[id].c.removeSeries(s)); charts[id].series = []; } }

function showError(ids, msg) {
  ids.sum.innerHTML = `<span class="f-err">${esc(msg)}</span>`;
  ids.chart.hidden = true;
  clearChart(ids.chart.id);
}

/* ---------- 評價區間 ---------- */
const META = {
  per: { name: '本益比', d: 1, fmt: (v) => `${v.toFixed(1)} 倍` },
  pbr: { name: '股價淨值比', d: 2, fmt: (v) => `${v.toFixed(2)} 倍` },
  dy: { name: '殖利率', d: 2, fmt: (v) => `${v.toFixed(2)}%` },
};

function renderValuation(ctx) {
  const res = ctx.chips?.valuation, tiles = $('#valTiles'), sum = $('#valSum'), el = $('#valChart');
  $('#valAsOf').textContent = '';
  if (res?.error || !res?.data?.length) {
    tiles.innerHTML = '';
    showError({ sum, chart: el }, res?.error || '沒有評價資料');
    return;
  }
  const rows = res.data, last = rows.at(-1);
  $('#valAsOf').textContent = asOfText(res, last.date);
  const years = Math.max(1, Math.round((Date.parse(last.date) - Date.parse(rows[0].date)) / 31557600000));
  const yearAgo = new Date(Date.parse(last.date) - 365 * 86400000).toISOString().slice(0, 10);
  const stats = {};
  for (const k of Object.keys(META)) {
    const all = rows.map((r) => r[k]), cur = last[k];
    stats[k] = {
      cur,
      p: percentileRank(all, cur),
      p1: percentileRank(rows.filter((r) => r.date >= yearAgo).map((r) => r[k]), cur),
      min: quantile(all, 0), q20: quantile(all, 0.2), med: quantile(all, 0.5), q80: quantile(all, 0.8), max: quantile(all, 1),
    };
  }

  const perBad = perDistorted(stats.per.cur);
  const perHighShare = rows.filter((r) => r.per > PER_DISTORT).length / rows.length;
  if (perBad) { stats.per.p = null; stats.per.p1 = null; }
  // 本益比失真時預設改看股價淨值比
  const key = valKey ?? (perBad ? 'pbr' : 'per');

  tiles.innerHTML = Object.entries(META).map(([k, m]) => {
    const s = stats[k];
    const val = fin(s.cur) ? m.fmt(s.cur) : '—';
    const note = k === 'per' && perBad
      ? (fin(s.cur) ? '獲利偏低，本益比失真' : '近四季虧損，無本益比')
      : fin(s.p) ? `高於近 ${years} 年 ${Math.round(s.p * 100)}% 的交易日` : '無資料';
    return `<button type="button" class="tile" data-k="${k}" aria-pressed="${k === key}"><span class="l">${m.name}</span><span class="v">${val}</span><span class="p">${note}</span>${fin(s.p) ? `<span class="prank" aria-hidden="true"><i style="left:${(s.p * 100).toFixed(1)}%"></i></span>` : ''}</button>`;
  }).join('');

  $('#valTabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.k === key));
  const m = META[key], s = stats[key];
  if (key === 'per' && perBad) {
    sum.innerHTML = fin(s.cur)
      ? `本益比目前 <b>${m.fmt(s.cur)}</b>。近四季 EPS 很低，本益比超過 ${PER_DISTORT} 倍時主要反映獲利偏低，不適合拿來判斷股價貴或便宜，所以不計算百分位。這種情況可以改看股價淨值比，或觀察營收和毛利率是否在改善。`
      : '<span class="f-err">公司近四季合計虧損，沒有本益比。可以改看股價淨值比，或觀察營收和毛利率是否在改善。</span>';
  } else if (!fin(s.cur)) {
    sum.innerHTML = '<span class="f-err">目前沒有這項數值。</span>';
  } else {
    let h = `${m.name}目前 <b>${m.fmt(s.cur)}</b>，高於近 ${years} 年 <b>${Math.round(s.p * 100)}%</b> 的交易日`;
    if (fin(s.p1)) h += `、近 1 年 ${Math.round(s.p1 * 100)}% 的交易日`;
    h += `。近 ${years} 年最低 ${m.fmt(s.min)}、最高 ${m.fmt(s.max)}，中位數 ${m.fmt(s.med)}；`
      + `有六成的交易日落在 ${m.fmt(s.q20)} – ${m.fmt(s.q80)} 之間（20 至 80 百分位）。`;
    if (key === 'dy') h += ' 殖利率和本益比方向相反：殖利率越高，代表以目前股價計算的現金股利報酬越高。';
    if (key === 'per' && perHighShare >= 0.1) h += ` 注意：近 ${years} 年有 ${Math.round(perHighShare * 100)}% 的交易日本益比超過 ${PER_DISTORT} 倍（獲利偏低的期間），歷史區間被拉高，百分位的參考性較低。`;
    sum.innerHTML = h;
  }

  el.hidden = false;
  const p = ctx.palette(), ch = chart('valChart', ctx.chartOpts());
  // 本益比目前正常、但歷史上有失真的高點時，Y 軸只畫到 PER_DISTORT，避免被極端值壓扁
  const capAxis = key === 'per' && !perBad && perHighShare > 0;
  const line = add(ch, 'Line', {
    color: p.accent, lineWidth: 1.5, priceLineVisible: false, priceFormat: { type: 'price', precision: m.d, minMove: 10 ** -m.d },
    ...(capAxis ? { autoscaleInfoProvider: () => ({ priceRange: { minValue: Math.min(s.min, 0), maxValue: PER_DISTORT } }) } : {}),
  });
  line.setData(rows.map((r) => (fin(r[key]) ? { time: r.date, value: r[key] } : { time: r.date })));
  [[s.q20, '20 百分位'], [s.med, '中位數'], [s.q80, '80 百分位']].forEach(([v, title]) => {
    if (fin(v) && !(key === 'per' && perBad)) line.createPriceLine({ price: v, color: p.muted, lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title });
  });
  ch.c.timeScale().fitContent();
}

/* ---------- 三大法人 ---------- */
const GROUPS = [['foreign', '外資'], ['trust', '投信'], ['dealer', '自營商'], ['total', '合計']];
const sumLast = (list, key, n) => list.slice(-n).reduce((a, d) => a + d[key], 0);
function streak(list, key) {
  const s = Math.sign(list.at(-1)[key]);
  if (!s) return 0;
  let n = 0;
  for (let i = list.length - 1; i >= 0 && Math.sign(list[i][key]) === s; i--) n++;
  return n * s;
}
const streakText = (n) => (n > 0 ? `<span class="up">連 ${n} 日買超</span>` : n < 0 ? `<span class="down">連 ${-n} 日賣超</span>` : '—');
const bs = (x) => (x > 0 ? `買超 <span class="up">${fv(x)}</span> 張` : x < 0 ? `賣超 <span class="down">${fv(-x)}</span> 張` : '持平');

function renderInstitutional(ctx) {
  const res = ctx.chips?.institutional, sum = $('#instSum'), table = $('#instTable'), el = $('#instChart');
  $('#instAsOf').textContent = '';
  if (res?.error || !res?.data?.length) {
    table.innerHTML = ''; $('#instDaily').innerHTML = ''; $('#instMore').hidden = true;
    showError({ sum, chart: el }, res?.error || '沒有法人買賣資料');
    return;
  }
  const list = res.data, L = list.at(-1);
  $('#instAsOf').textContent = asOfText(res, L.date);
  let h = `最新交易日 ${L.date}：外資${bs(L.foreign)}、投信${bs(L.trust)}、自營商${bs(L.dealer)}，合計${bs(L.total)}`;
  const vol = ctx.bars?.find((b) => b.time === L.date)?.volume;
  if (vol > 0 && L.total) h += `，約占當日成交量 ${(Math.abs(L.total) / vol * 100).toFixed(1)}%`;
  h += '。';
  const notes = [['foreign', '外資'], ['trust', '投信']]
    .map(([k, name]) => { const s = streak(list, k); return Math.abs(s) >= 3 ? `${name}已連續 ${Math.abs(s)} 個交易日${s > 0 ? '買超' : '賣超'}` : null; })
    .filter(Boolean);
  if (notes.length) h += ` ${notes.join('；')}。`;
  if (res.partial) h += ` <small class="muted">（歷史資料補齊中，目前只有近 ${list.length} 個交易日，近 20／60 日加總可能不完整）</small>`;
  sum.innerHTML = h;

  table.innerHTML = `<thead><tr><th>法人（張）</th><th>${L.date.slice(5)}</th><th>近 5 日</th><th>近 20 日</th><th>近 60 日</th><th>連續</th></tr></thead><tbody>${
    GROUPS.map(([k, name]) => `<tr class="${k === 'total' ? 'latest' : ''}"><td>${name}</td><td>${signed(L[k])}</td><td>${signed(sumLast(list, k, 5))}</td><td>${signed(sumLast(list, k, 20))}</td><td>${signed(sumLast(list, k, 60))}</td><td>${streakText(streak(list, k))}</td></tr>`).join('')
  }</tbody>`;

  el.hidden = false;
  const p = ctx.palette(), opts = ctx.chartOpts();
  const ch = chart('instChart', { ...opts, leftPriceScale: { visible: true, borderColor: p.line } });
  const hist = add(ch, 'Histogram', { priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'volume' } });
  hist.setData(list.map((d) => ({ time: d.date, value: d[instKey], color: d[instKey] >= 0 ? p.up : p.down })));
  let acc = 0;
  const cum = add(ch, 'Line', { priceScaleId: 'left', color: p.accent, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'volume' } });
  cum.setData(list.map((d) => ({ time: d.date, value: (acc += d[instKey]) })));
  ch.c.timeScale().fitContent();
  renderInstDaily(ctx, list);
}

// 每日明細：最近 10（或 20）個交易日，最新在上；附當天收盤與漲跌，方便對照籌碼與股價
function renderInstDaily(ctx, list) {
  const bars = ctx.bars || [], idx = new Map(bars.map((b, i) => [b.time, i]));
  const rows = list.slice(-instDays).reverse();
  const px = (d) => {
    const i = idx.get(d);
    if (i == null) return '<td>—</td><td>—</td>';
    const c = bars[i].close, p = i ? bars[i - 1].close : null, ch = p ? c / p - 1 : null;
    return `<td>${c.toLocaleString('en-US', { maximumFractionDigits: 2 })}</td><td>${tpct(ch, 2)}</td>`;
  };
  $('#instDaily').innerHTML = '<thead><tr><th>日期</th><th>外資</th><th>投信</th><th>自營商</th><th>合計</th><th>收盤</th><th>漲跌</th></tr></thead><tbody>'
    + rows.map((d, k) => `<tr class="${k === 0 ? 'latest' : ''}"><td>${d.date.slice(5).replace('-', '/')}</td><td>${signed(d.foreign)}</td><td>${signed(d.trust)}</td><td>${signed(d.dealer)}</td><td>${signed(d.total)}</td>${px(d.date)}</tr>`).join('')
    + '</tbody>';
  $('#instDailyTitle').textContent = `每日明細（近 ${rows.length} 個交易日，單位：張）`;
  const more = $('#instMore');
  more.hidden = list.length <= 10;
  more.textContent = instDays > 10 ? '只看近 10 日' : '顯示近 20 日';
}

/* ---------- 融資融券（只留摘要；異常時綜合評語也會提醒） ---------- */
function renderMargin(ctx) {
  const res = ctx.chips?.margin, sum = $('#marginSum');
  $('#marginAsOf').textContent = '';
  const rows = (res?.data || []).filter((r) => fin(r.margin));
  if (res?.error || !rows.length) {
    sum.innerHTML = `<span class="f-err">${esc(res?.error || '沒有融資融券資料（部分股票不能信用交易）')}</span>`;
    return;
  }
  const L = rows.at(-1), P = rows.at(-21) ?? rows[0];
  $('#marginAsOf').textContent = asOfText(res, L.date);
  const close = (d) => ctx.bars?.find((b) => b.time === d)?.close;
  // 資料不足 21 天（例如伺服器剛啟動、還在補資料）時不算近 20 日變化，避免顯示誤導的 0%
  const has20 = rows.length >= 21;
  const mChg = has20 && P.margin ? L.margin / P.margin - 1 : null;
  const pxChg = has20 && close(L.date) && close(P.date) ? close(L.date) / close(P.date) - 1 : null;
  let h = `融資餘額 <b>${fv(L.margin)} 張</b>（${L.date}，單日 ${signed(L.marginChange)} 張）`;
  if (fin(mChg)) h += `，近 20 個交易日 ${tpct(mChg)}`;
  if (fin(pxChg)) h += `，同期股價 ${tpct(pxChg)}`;
  h += `；融券餘額 ${fv(L.short)} 張（單日 ${signed(L.shortChange)} 張）`;
  if (L.margin > 0 && fin(L.short)) h += `，券資比 ${(L.short / L.margin * 100).toFixed(2)}%`;
  h += '。';
  if (fin(mChg) && fin(pxChg) && Math.abs(mChg) >= 0.05) {
    h += mChg > 0 && pxChg < 0 ? ' 融資增加但股價下跌：散戶用借款加碼、股價卻走弱。'
      : mChg < 0 && pxChg > 0 ? ' 融資減少但股價上漲：漲勢不是靠融資推動。'
        : mChg > 0 ? ' 融資與股價同步增加。' : ' 融資與股價同步減少。';
  }
  if (res.partial) h += ` <small class="muted">（歷史資料補齊中，目前只有近 ${rows.length} 個交易日${has20 ? '' : '，近 20 日變化補齊後顯示'}）</small>`;
  sum.innerHTML = h;
}

/* ---------- 外資持股比例、借券賣出餘額 ---------- */
function renderHolding(ctx) {
  const h = ctx.chips?.holding, b = ctx.chips?.sbl, sum = $('#holdSum'), el = $('#holdChart'), legend = $('#holdLegend');
  $('#holdAsOf').textContent = '';
  // 借券賣出餘額一直是 0（多數中小型股）就不畫、只寫一句
  const hr = h?.data || [], sbl = b?.data || [], sr = sbl.some((r) => r.balance > 0) ? sbl : [];
  if (!hr.length && !sbl.length) {
    legend.innerHTML = '';
    return showError({ sum, chart: el }, h?.error || b?.error || '沒有外資持股與借券資料');
  }
  const parts = [];
  let last = null;
  if (hr.length) {
    const L = hr.at(-1), P = hr.at(-21) ?? hr[0], d = L.ratio - P.ratio;
    last = L.date;
    parts.push(`外資持股比例 <b>${L.ratio.toFixed(2)}%</b>，近 20 個交易日 <span class="${tone(d)}">${d >= 0 ? '+' : ''}${d.toFixed(2)}</span> 個百分點`
      + (d >= 1 ? '，外資持續加碼' : d <= -1 ? '，外資持續減碼' : ''));
  }
  if (sr.length) {
    const L = sr.at(-1), P = sr.at(-21) ?? sr[0];
    last = last && last > L.date ? last : L.date;
    const chg = P.balance ? L.balance / P.balance - 1 : null;
    const vols = (ctx.bars || []).slice(-20).map((x) => x.volume).filter(fin);
    const avg = vols.length ? vols.reduce((a, v) => a + v, 0) / vols.length : null;
    let t = `借券賣出餘額 <b>${fv(L.balance)} 張</b>，近 20 個交易日 ${tpct(chg)}`;
    if (fin(avg) && avg > 0) t += `，約等於 ${(L.balance / avg).toFixed(1)} 天的平均成交量`;
    parts.push(t);
  } else if (sbl.length) {
    parts.push('近期沒有借券賣出餘額');
    last = last ?? sbl.at(-1).date;
  }
  $('#holdAsOf').textContent = asOfText(hr.length ? h : b, last);
  sum.innerHTML = parts.join('；') + '。';

  el.hidden = false;
  const p = ctx.palette(), opts = ctx.chartOpts();
  // 外資持股比例在右軸、借券賣出餘額在左軸
  const ch = chart('holdChart', { ...opts, leftPriceScale: { visible: sr.length > 0, borderColor: p.line } });
  if (sr.length) {
    add(ch, 'Histogram', { priceScaleId: 'left', color: alpha(p.down, '66'), priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'volume' } })
      .setData(sr.map((r) => ({ time: r.date, value: r.balance })));
  }
  if (hr.length) {
    add(ch, 'Line', { color: p.accent, lineWidth: 2, priceLineVisible: false, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } })
      .setData(hr.map((r) => ({ time: r.date, value: r.ratio })));
  }
  ch.c.timeScale().fitContent();
  legend.innerHTML = (hr.length ? `<span><i style="background:${p.accent}"></i>外資持股比例 %（右軸）</span>` : '')
    + (sr.length ? `<span><i style="background:${alpha(p.down, '66')}"></i>借券賣出餘額 張（左軸）</span>` : '');
}
const alpha = (c, a) => (/^#[0-9a-f]{6}$/i.test(c) ? c + a : c);

/* ---------- 當沖比率 ---------- */
function renderDayTrade(ctx) {
  const res = ctx.chips?.daytrade, sum = $('#dtSum');
  $('#dtAsOf').textContent = '';
  const vol = new Map((ctx.bars || []).map((b) => [b.time, b.volume]));
  const rows = (res?.data || []).map((r) => ({ ...r, total: vol.get(r.date) })).filter((r) => fin(r.total) && r.total > 0);
  if (res?.error || !rows.length) {
    sum.innerHTML = `<span class="f-err">${esc(res?.error || '沒有當沖資料（部分股票不能當沖）')}</span>`;
    return;
  }
  const L = rows.at(-1), ratio = L.volume / L.total;
  const last20 = rows.slice(-20), avg = last20.reduce((a, r) => a + r.volume / r.total, 0) / last20.length;
  $('#dtAsOf').textContent = asOfText(res, L.date);
  sum.innerHTML = `當沖比率 <b>${(ratio * 100).toFixed(1)}%</b>（當沖 ${fv(L.volume)} 張／成交 ${fv(L.total)} 張），近 ${last20.length} 個交易日平均 ${(avg * 100).toFixed(1)}%。`
    + (ratio >= 0.4 ? ' <span class="f-err">比率偏高，短線投機成分多，股價波動可能較大。</span>' : '');
}

/* ---------- 本益比河流圖 ---------- */
function renderRiver(ctx) {
  const res = ctx.chips?.river, sum = $('#riverSum'), el = $('#riverChart'), legend = $('#riverLegend');
  $('#riverAsOf').textContent = '';
  const fail = (msg) => {
    sum.innerHTML = `<span class="f-err">${esc(msg)}</span>`;
    legend.innerHTML = '';
    el.hidden = true;
    clearChart('riverChart');
  };
  if (res?.error || !res?.data) return fail(res?.error || '沒有河流圖資料');
  const { multiples, points } = res.data;
  const last = points.at(-1);
  // 最新一筆本益比失真（虧損或超過 100 倍）時沒有當天的點，河道沒有參考意義
  const lastBar = ctx.bars?.at(-1)?.time;
  if (lastBar && (Date.parse(lastBar) - Date.parse(last.date)) / 86400000 > 10) {
    return fail('目前近四季獲利偏低或虧損，本益比失真，河流圖沒有參考意義；可改看上方的股價淨值比。');
  }
  // 最高與最低河道相差 3 倍以上，代表過去獲利波動大、河道很寬
  const wide = multiples.at(-1) / multiples[0] > 3;
  $('#riverAsOf').textContent = asOfText(res, last.date);

  const price = ctx.quote?.price ?? last.close, eps = last.eps;
  const levels = multiples.map((m) => ({ m, v: eps * m }));
  const fmtP = (v) => v.toLocaleString('en-US', { maximumFractionDigits: v >= 100 ? 0 : 2 });
  let pos;
  const upper = levels.find((l) => l.v >= price);
  const lower = [...levels].reverse().find((l) => l.v < price);
  if (!lower) pos = `低於最低的 ${levels[0].m} 倍河道（${fmtP(levels[0].v)}），以近 5 年標準來看處於<b class="up">偏低</b>區`;
  else if (!upper) pos = `高於最高的 ${levels.at(-1).m} 倍河道（${fmtP(levels.at(-1).v)}），以近 5 年標準來看處於<b class="down">偏高</b>區`;
  else pos = `介於 ${lower.m} 倍（${fmtP(lower.v)}）與 ${upper.m} 倍（${fmtP(upper.v)}）河道之間`;
  sum.innerHTML = `近四季 EPS <b>${eps.toFixed(2)} 元</b>，目前股價 <b>${fmtP(price)}</b> ${pos}。`
    + (wide ? ' <span class="f-err">這檔股票過去獲利波動大，河道很寬，參考性較低。</span>' : '');

  el.hidden = false;
  const p = ctx.palette();
  // 由便宜到昂貴：綠 → 藍 → 灰 → 橘 → 紅（跟著紅漲綠跌設定的 --down／--up）
  const colors = [p.down, p.ma20, p.muted, p.warn, p.up];
  const pick = (i) => colors[Math.round(i * (colors.length - 1) / Math.max(1, levels.length - 1))];
  const ch = chart('riverChart', ctx.chartOpts());
  const pf = { type: 'price', precision: price >= 100 ? 0 : 2, minMove: price >= 100 ? 1 : 0.01 };
  levels.forEach((l, i) => {
    add(ch, 'Line', { color: pick(i), lineWidth: 1, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false, title: `${l.m}倍`, priceFormat: pf })
      .setData(points.map((pt) => ({ time: pt.date, value: +(pt.eps * l.m).toFixed(2) })));
  });
  add(ch, 'Line', { color: p.ink, lineWidth: 2, priceLineVisible: false, priceFormat: pf, title: '股價' })
    .setData(points.map((pt) => ({ time: pt.date, value: pt.close })));
  ch.c.timeScale().fitContent();
  legend.innerHTML = levels.map((l, i) => `<span><i style="background:${pick(i)}"></i>${l.m} 倍</span>`).join('') + `<span><i style="background:${p.ink}"></i>股價</span>`;
}

/* ---------- 對外 ---------- */
export function resetChips() { valKey = null; }

export function renderChips(ctx) {
  lastCtx = ctx;
  if (!bound) {
    $('#valTiles').addEventListener('click', (e) => {
      const t = e.target.closest('.tile');
      if (!t) return;
      valKey = t.dataset.k;
      $('#valTabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.k === valKey));
      renderValuation(lastCtx);
    });
    $('#valTabs').addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      valKey = t.dataset.k;
      $('#valTabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === t));
      renderValuation(lastCtx);
    });
    $('#instMore').addEventListener('click', () => { instDays = instDays > 10 ? 10 : 20; renderInstitutional(lastCtx); });
    $('#instTabs').addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      instKey = t.dataset.k;
      $('#instTabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === t));
      renderInstitutional(lastCtx);
    });
    bound = true;
  }
  if (!ctx.chips) {
    ['#valSum', '#instSum', '#marginSum', '#holdSum', '#dtSum'].forEach((s) => { $(s).textContent = ctx.error || '載入中…'; });
    $('#holdLegend').innerHTML = '';
    $('#valTiles').innerHTML = ''; $('#instTable').innerHTML = '';
    ['valChart', 'instChart', 'riverChart', 'holdChart'].forEach(clearChart);
    $('#riverSum').textContent = ctx.error || '載入中…'; $('#riverLegend').innerHTML = '';
    $('#chipsSrc').textContent = '';
    return;
  }
  $('#chipsSrc').textContent = ctx.chips.sources.length ? `資料來源：${ctx.chips.sources.join('、')}` : '';
  renderValuation(ctx);
  renderInstitutional(ctx);
  renderMargin(ctx);
  renderHolding(ctx);
  renderDayTrade(ctx);
  renderRiver(ctx);
}
