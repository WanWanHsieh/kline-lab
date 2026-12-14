// 綜合評語：把網站上各區塊的資料整理成「正面因素／需要留意／近期事件」。
// 只陳述資料，不下買賣結論；隨即時報價重新計算。

import { percentileRank, relativeReturn } from './indicators.js';
import { PER_DISTORT } from './fundamentals.js';
import { sentimentReliable } from './news.js';

const $ = (s) => document.querySelector(s);
const fin = Number.isFinite;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, d = 1) => (fin(x) ? (x > 0 ? '+' : '') + (x * 100).toFixed(d) + '%' : '—');
const p0 = (x) => `${Math.round(x * 100)}%`;
const fv = (x) => Math.round(x).toLocaleString('zh-TW');
const taipeiToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function streak(list, key) {
  const s = Math.sign(list.at(-1)?.[key] ?? 0);
  if (!s) return 0;
  let n = 0;
  for (let i = list.length - 1; i >= 0 && Math.sign(list[i][key]) === s; i--) n++;
  return n * s;
}

// 每一條：{ side: 'pos'|'neg'|'evt', tag, text, short?, dir? }；short 用在開頭的摘要句，dir 是事件的多空方向（1／-1）
export function buildPoints(ctx) {
  const out = [];
  const add = (side, tag, text, short, dir) => out.push({ side, tag, text, short, dir });
  const { quote: q, bars = [], ind } = ctx;
  const n = bars.length - 1;

  /* 技術面 */
  if (ind && n >= 60) {
    const c = ind.c[n], m5 = ind.ma5[n], m20 = ind.ma20[n], m60 = ind.ma60[n];
    if (m5 > m20 && m20 > m60) add('pos', '技術', '均線多頭排列（5 日 > 20 日 > 60 日），中期趨勢向上', '均線多頭排列');
    else if (m5 < m20 && m20 < m60) add('neg', '技術', '均線空頭排列（5 日 < 20 日 < 60 日），中期趨勢向下', '均線空頭排列');
    else if (c < m60) add('neg', '技術', `股價在季線（60 日均線 ${m60.toFixed(1)}）之下`, '股價在季線之下');
    const r = ind.rsi[n];
    if (r >= 70) add('neg', '技術', `RSI ${r.toFixed(0)}，短線漲多，過去常伴隨震盪`);
    else if (r <= 30) add('neg', '技術', `RSI ${r.toFixed(0)}，短線跌深，賣壓仍重`);
    const vr = ind.v[n] / ind.vma20[n];
    if (fin(vr) && vr >= 2) add('evt', '量能', `今日成交量是 20 日均量的 ${vr.toFixed(1)} 倍${q?.marketState === 'open' ? '（盤中累計）' : ''}`);
  }
  // 相對大盤：近 3 個月差距 10 個百分點以上才提
  const rr = ctx.benchBars ? relativeReturn(bars, ctx.benchBars, 63) : null;
  if (rr && Math.abs(rr.rel) >= 0.1) {
    add(rr.rel > 0 ? 'pos' : 'neg', '強弱', `近 3 個月${rr.rel > 0 ? '強' : '弱'}於${ctx.benchName ?? '大盤'} ${pct(Math.abs(rr.rel)).replace('+', '')}（個股 ${pct(rr.stock)}、大盤 ${pct(rr.index)}）`);
  }
  // 相對同產業：近 20 日差距 5 個百分點以上才提
  const sr = ctx.sector?.rows?.find((x) => x.days === 20);
  if (sr && fin(sr.stock) && fin(sr.sector) && Math.abs(sr.stock - sr.sector) >= 0.05) {
    const d = sr.stock - sr.sector, idx = ctx.sector.index.replace('類指數', '類股');
    add(d > 0 ? 'pos' : 'neg', '強弱', `近 20 日${d > 0 ? '強' : '弱'}於${idx} ${pct(Math.abs(d)).replace('+', '')}（個股 ${pct(sr.stock)}、${idx} ${pct(sr.sector)}）`);
  }
  if (q && fin(q.changePct) && Math.abs(q.changePct) >= 0.05) {
    add('evt', '股價', `今日${q.changePct > 0 ? '大漲' : '大跌'} ${pct(q.changePct, 2)}${fin(q.limitUp) && q.price >= q.limitUp ? '，觸及漲停' : fin(q.limitDown) && q.price <= q.limitDown ? '，觸及跌停' : ''}`, null, Math.sign(q.changePct));
  }

  /* 評價 */
  const val = ctx.chips?.valuation?.data;
  if (val?.length) {
    const L = val.at(-1);
    if (!fin(L.per) || L.per > PER_DISTORT) {
      add('neg', '評價', fin(L.per) ? `本益比 ${L.per.toFixed(0)} 倍，獲利偏低使本益比失真` : '近四季虧損，沒有本益比', fin(L.per) ? '獲利偏低、本益比失真' : '近四季虧損');
      const pb = percentileRank(val.map((r) => r.pbr), L.pbr);
      if (fin(pb) && pb >= 0.8) add('neg', '評價', `股價淨值比 ${L.pbr.toFixed(2)} 倍，高於近 5 年 ${p0(pb)} 的交易日`, `股價淨值比在近 5 年高檔（第 ${Math.round(pb * 100)} 百分位）`);
      else if (fin(pb) && pb <= 0.2) add('pos', '評價', `股價淨值比 ${L.pbr.toFixed(2)} 倍，低於近 5 年 ${p0(1 - pb)} 的交易日`);
    } else {
      const pr = percentileRank(val.map((r) => r.per), L.per);
      if (pr >= 0.8) add('neg', '評價', `本益比 ${L.per.toFixed(1)} 倍，高於近 5 年 ${p0(pr)} 的交易日，評價處於歷史高檔`, `本益比在近 5 年高檔（第 ${Math.round(pr * 100)} 百分位）`);
      else if (pr <= 0.2) add('pos', '評價', `本益比 ${L.per.toFixed(1)} 倍，低於近 5 年 ${p0(1 - pr)} 的交易日，評價處於歷史低檔`, `本益比在近 5 年低檔（第 ${Math.round(pr * 100)} 百分位）`);
    }
    if (L.dy >= 4) add('pos', '股利', `現金殖利率 ${L.dy.toFixed(2)}%`);
  }

  /* 營收與財報 */
  const rev = ctx.fund?.monthly?.data;
  if (rev?.length) {
    const L = rev.at(-1), label = `${L.month} 月營收`;
    if (L.yoy >= 0.2) add('pos', '營收', `${label}年增 ${pct(L.yoy)}`);
    else if (L.yoy <= -0.1) add('neg', '營收', `${label}年減 ${pct(-L.yoy).slice(1)}`);
    const s = streak(rev, 'yoy');
    if (s >= 6) add('pos', '營收', `月營收已連續 ${s} 個月年增`);
    else if (s <= -3) add('neg', '營收', `月營收已連續 ${-s} 個月年減`);
    const recent = rev.slice(-36).map((r) => r.revenue);
    if (recent.length >= 12 && L.revenue >= Math.max(...recent)) add('pos', '營收', `${label}創近 ${recent.length} 個月新高`);
  }
  const qs = ctx.fund?.quarterly?.data;
  if (qs?.length) {
    const L = qs.at(-1);
    if (fin(L.eps) && L.eps <= 0) add('neg', '財報', `${L.label} 虧損，EPS ${L.eps.toFixed(2)} 元`);
    else if (L.epsYoy >= 0.2) add('pos', '財報', `${L.label} EPS ${L.eps.toFixed(2)} 元，年增 ${pct(L.epsYoy)}`);
    else if (L.epsYoy <= -0.2) add('neg', '財報', `${L.label} EPS ${L.eps.toFixed(2)} 元，年減 ${pct(-L.epsYoy).slice(1)}`);
    const gm = L.grossMargin - L.grossMarginPrevQ;
    if (gm >= 0.01) add('pos', '財報', `毛利率 ${(L.grossMargin * 100).toFixed(1)}%，較上季提升 ${(gm * 100).toFixed(1)} 個百分點`);
    else if (gm <= -0.01) add('neg', '財報', `毛利率 ${(L.grossMargin * 100).toFixed(1)}%，較上季下滑 ${(-gm * 100).toFixed(1)} 個百分點`);
  }

  /* 籌碼 */
  const inst = ctx.chips?.institutional?.data;
  if (inst?.length >= 20) {
    for (const [k, name] of [['foreign', '外資'], ['trust', '投信']]) {
      const s = streak(inst, k), sum20 = inst.slice(-20).reduce((a, d) => a + d[k], 0);
      if (Math.abs(s) >= 3) add(s > 0 ? 'pos' : 'neg', '籌碼', `${name}連續 ${Math.abs(s)} 日${s > 0 ? '買超' : '賣超'}，近 20 日累計${sum20 >= 0 ? '買超' : '賣超'} ${fv(Math.abs(sum20))} 張`);
    }
  }
  const mg = (ctx.chips?.margin?.data ?? []).filter((r) => fin(r.margin));
  if (mg.length >= 21 && mg.at(-21).margin > 0) {
    const L = mg.at(-1), P = mg.at(-21);
    const mChg = L.margin / P.margin - 1;
    const close = (d) => bars.find((b) => b.time === d)?.close;
    const pxChg = close(L.date) && close(P.date) ? close(L.date) / close(P.date) - 1 : null;
    if (mChg >= 0.1 && fin(pxChg) && pxChg < 0) add('neg', '籌碼', `近 20 日融資增加 ${pct(mChg)}，但股價下跌 ${pct(-pxChg).slice(1)}`);
  }
  // 外資持股比例：近 20 個交易日變動 1 個百分點以上才提
  const hd = ctx.chips?.holding?.data ?? [];
  if (hd.length >= 21) {
    const L = hd.at(-1), P = hd.at(-21), d = L.ratio - P.ratio;
    if (Math.abs(d) >= 1) add(d > 0 ? 'pos' : 'neg', '籌碼', `外資持股比例近 20 日${d > 0 ? '增加' : '減少'} ${Math.abs(d).toFixed(2)} 個百分點（${P.ratio.toFixed(2)}% → ${L.ratio.toFixed(2)}%）`);
  }
  // 當沖比率：最近一天 4 成以上才提
  const dt = ctx.chips?.daytrade?.data ?? [];
  if (dt.length) {
    const L = dt.at(-1), total = bars.find((b) => b.time === L.date)?.volume;
    if (fin(total) && total > 0 && L.volume / total >= 0.4) add('evt', '當沖', `${L.date.slice(5).replace('-', '/')} 當沖比率 ${(L.volume / total * 100).toFixed(0)}%，短線投機成分高，波動可能較大`);
  }
  // ETF 折溢價：超過 ±1% 才提
  const nav = ctx.etf?.nav;
  if (nav && fin(nav.premium) && Math.abs(nav.premium) >= 0.01) add('evt', nav.premium > 0 ? '溢價' : '折價', `市價比預估淨值${nav.premium > 0 ? '高' : '低'} ${(Math.abs(nav.premium) * 100).toFixed(2)}%${nav.premium > 0 ? '，現在買進等於多付錢' : '，現在賣出會少拿錢'}`);
  // 借券賣出餘額：近 20 日增加 30% 以上，且餘額超過 1 天的平均成交量才提
  const sd = ctx.chips?.sbl?.data ?? [];
  if (sd.length >= 21) {
    const L = sd.at(-1), P = sd.at(-21), chg = P.balance ? L.balance / P.balance - 1 : null;
    const vols = bars.slice(-20).map((b) => b.volume).filter(fin);
    const avg = vols.length ? vols.reduce((a, v) => a + v, 0) / vols.length : 0;
    if (fin(chg) && chg >= 0.3 && avg > 0 && L.balance >= avg) add('neg', '籌碼', `借券賣出餘額近 20 日增加 ${pct(chg)}，達 ${fv(L.balance)} 張（約 ${(L.balance / avg).toFixed(1)} 天的平均成交量）`);
  }

  /* 新聞 */
  // 只有 Claude 判讀的新聞多空才列入；關鍵字規則誤判多，不列
  const news = ctx.news;
  if (sentimentReliable(news) && news.items?.length) {
    const c = news.counts, how = '';
    if (c.bearish >= 2 && c.bearish > c.bullish) add('neg', '新聞', `近 14 天新聞利空多於利多（${c.bearish}：${c.bullish}）${how}`);
    else if (c.bullish >= 3 && c.bullish >= 2 * c.bearish) add('pos', '新聞', `近 14 天新聞偏利多（利多 ${c.bullish}、利空 ${c.bearish}）${how}`);
  }

  /* 長期體質 */
  const lt = ctx.longterm;
  const cf = lt?.cashflow?.data?.slice(-4);
  if (cf?.length === 4 && cf.every((x) => fin(x.ocf) && fin(x.netIncome))) {
    const ocf = cf.reduce((a, x) => a + x.ocf, 0), ni = cf.reduce((a, x) => a + x.netIncome, 0), fcf = cf.reduce((a, x) => a + (x.fcf ?? 0), 0);
    if (ni > 0 && ocf / ni < 0.8) add('neg', '體質', `近四季營業現金流只有淨利的 ${(ocf / ni).toFixed(2)} 倍，部分獲利尚未收到現金`);
    if (ocf < 0) add('neg', '體質', '近四季營業現金流為負');
    else if (fcf < 0) add('neg', '體質', '近四季自由現金流為負，投資支出超過本業現金流入');
  }
  const bs = lt?.balance?.data?.at(-1);
  if (bs) {
    if (bs.roe >= 0.15) add('pos', '體質', `ROE（近四季）${(bs.roe * 100).toFixed(1)}%，股東權益報酬率高`);
    else if (fin(bs.roe) && bs.roe < 0.05) add('neg', '體質', `ROE（近四季）${(bs.roe * 100).toFixed(1)}%，獲利能力偏弱`);
    if (bs.currentRatio < 1) add('neg', '體質', `流動比率 ${(bs.currentRatio * 100).toFixed(0)}%，流動負債高於流動資產`);
  }
  const lastDiv = lt?.dividends?.data?.[0];
  if (lastDiv && lastDiv.fillDays == null && lastDiv.daysSince != null && (lastDiv.cash > 0 || lastDiv.stock > 0)) {
    add('evt', '股利', `${lastDiv.exDate} 除權息後尚未填息（已 ${lastDiv.daysSince} 個交易日）`);
  }

  /* 近期事件 */
  const today = taipeiToday();
  // 處置、注意、除權息、停資停券（證交所／櫃買中心公告）
  for (const e of ctx.events ?? []) {
    const d = daysBetween(today, e.date);
    const when = e.kind === 'exdiv' ? (d === 0 ? '（今天）' : d > 0 ? `（還有 ${d} 天）` : '') : '';
    add('evt', e.label, `${e.title === e.label ? '' : `${e.title}：`}${e.text}${when}`);
  }
  const next = (ctx.fund?.conferences?.data ?? []).filter((c) => c.date >= today).at(-1);
  if (next) {
    const d = daysBetween(today, next.date);
    add('evt', '法說', `${next.date.slice(5)} ${next.time ?? ''} ${next.earnings ? '財報法說會' : '法說會／論壇'}（${d === 0 ? '今天' : `還有 ${d} 天`}）`);
  }
  if (rev?.length && ctx.symbol && /^\d/.test(ctx.symbol)) {
    const [y, m, d] = today.split('-').map(Number);
    const want = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    if (rev.at(-1).period < want && d <= 10) add('evt', '營收', `${m === 1 ? 12 : m - 1} 月營收預計於 ${m} 月 10 日前公布`);
  }
  return out;
}

export function renderSummary(ctx) {
  if (!$('#sumHead')) return;
  const q = ctx.quote;
  if (!q || !ctx.ind) {
    $('#sumHead').textContent = '資料載入中，評語會在各區塊資料到齊後逐步補上。';
    ['#sumPos', '#sumNeg', '#sumEvt'].forEach((s) => { $(s).innerHTML = ''; });
    $('#sumAsOf').textContent = '';
    return;
  }
  const pts = buildPoints(ctx);
  const by = (side) => pts.filter((p) => p.side === side);
  const cls = (p) => (p.side === 'pos' || p.dir > 0 ? 'bull' : p.side === 'neg' || p.dir < 0 ? 'bear' : '');
  const li = (list, empty) => list.map((p) => `<li class="${cls(p)}"><span class="stag">${p.tag}</span><span>${esc(p.text)}</span></li>`).join('') || `<li class="none">${empty}</li>`;

  const state = { open: '盤中', pre: '盤前', closed: '收盤' }[q.marketState] ?? '';
  const trend = pts.find((p) => p.tag === '技術' && /排列|季線/.test(p.text));
  const valn = pts.find((p) => p.tag === '評價');
  const revn = pts.find((p) => p.tag === '營收');
  const bits = [trend, valn, revn].filter(Boolean).map((p) => `<span class="${cls(p)}">${esc(p.short ?? p.text)}</span>`);
  $('#sumHead').innerHTML = `<b>${esc(q.name)}</b> ${state} <b class="${q.change > 0 ? 'up' : q.change < 0 ? 'down' : 'flat'}">${q.price?.toLocaleString('en-US')}（${pct(q.changePct, 2)}）</b>`
    + (bits.length ? `：${bits.join('；')}。` : '。');

  const pos = by('pos'), neg = by('neg'), evt = by('evt');
  $('#sumPosN').textContent = pos.length ? `${pos.length} 項` : '';
  $('#sumNegN').textContent = neg.length ? `${neg.length} 項` : '';
  $('#sumPos').innerHTML = li(pos, '目前資料沒有明顯的正面訊號');
  $('#sumNeg').innerHTML = li(neg, '目前資料沒有明顯的警訊');
  $('#sumEvt').innerHTML = li(evt, '近期沒有特別事件');
  $('#sumAsOf').textContent = `依 ${q.date ?? ''} ${q.time ?? ''} 報價整理`;
}
