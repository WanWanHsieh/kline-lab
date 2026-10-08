// 長期體質：股利與填息、現金流量、財務體質

import { asOfText } from './fundamentals.js';

const $ = (s) => document.querySelector(s);
const fin = Number.isFinite;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tone = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : 'flat');
const ratio = (x, d = 1) => (fin(x) ? (x * 100).toFixed(d) + '%' : '—');
const yi = (v) => (fin(v) ? (v / 1e8).toLocaleString('en-US', { minimumFractionDigits: Math.abs(v) >= 1e10 ? 0 : 1, maximumFractionDigits: Math.abs(v) >= 1e10 ? 0 : 1 }) : '—');
const tyi = (v) => `<span class="${fin(v) && v < 0 ? 'down' : ''}">${yi(v)}</span>`;
const num = (v, d = 2) => (fin(v) ? v.toFixed(d).replace(/\.?0+$/, '') || '0' : '—');

function errorState(sumSel, tableSel, asOfSel, res, fallback) {
  $(asOfSel).textContent = '';
  $(sumSel).innerHTML = `<span class="f-err">${esc(res?.error || fallback)}</span>`;
  $(tableSel).innerHTML = '';
}

/* ---------- 股利與填息 ---------- */
function renderDividends(res, price) {
  if (res?.error || !res?.data?.length) return errorState('#divSum', '#divTable', '#divAsOf', res, '近幾年沒有除權息紀錄');
  const list = res.data;
  $('#divAsOf').textContent = asOfText(res, list[0].exDate);
  const yearAgo = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const cash1y = list.filter((d) => d.exDate >= yearAgo).reduce((a, d) => a + d.cash, 0);

  const parts = [];
  if (cash1y > 0) {
    parts.push(`近一年除息的現金股利合計 <b>${num(cash1y, 3)} 元</b>`
      + (fin(price) ? `，以目前股價 ${price.toLocaleString('en-US')} 計算，殖利率約 <b>${ratio(cash1y / price, 2)}</b>` : '') + '。');
  } else {
    parts.push('近一年沒有發放現金股利。');
  }
  const recent = list.filter((d) => d.cash > 0 || d.stock > 0).slice(0, 5);
  const filled = recent.filter((d) => d.fillDays != null);
  const open = recent.filter((d) => d.fillDays == null && d.daysSince != null);
  if (recent.length) {
    let s = `近 ${recent.length} 次除權息有 ${filled.length} 次已填息`;
    if (filled.length) s += `，平均 ${Math.round(filled.reduce((a, d) => a + d.fillDays, 0) / filled.length)} 個交易日完成`;
    if (open.length) s += `；${open.length} 次尚未填息（最久已過 ${Math.max(...open.map((d) => d.daysSince))} 個交易日）`;
    parts.push(s + '。');
  }
  // 連續配發現金股利的年數（以除息日所在年份計）
  const years = new Set(list.filter((d) => d.cash > 0).map((d) => +d.exDate.slice(0, 4)));
  let streak = 0;
  for (let y = Math.max(...years); years.has(y); y--) streak++;
  // 連續年數一路延伸到資料最早一年時，只能說「資料範圍內每年都有」，實際可能更久
  const reachedStart = Math.max(...years) - streak + 1 <= +list.at(-1).exDate.slice(0, 4);
  if (streak >= 3) parts.push(reachedStart ? `資料涵蓋的近 ${streak} 年每年都有發放現金股利。` : `已連續 ${streak} 年發放現金股利。`);
  $('#divSum').innerHTML = parts.join(' ');

  $('#divTable').innerHTML = `<thead><tr><th>除權息日</th><th>所屬期間</th><th>現金股利</th><th>股票股利</th><th>除息前收盤</th><th>殖利率</th><th>填息</th></tr></thead><tbody>${
    list.slice(0, 12).map((d) => `<tr><td>${d.exDate}</td><td>${esc(d.period ?? '—')}</td><td>${num(d.cash, 4)}</td><td>${d.stock ? num(d.stock, 4) : '—'}</td><td>${d.beforePrice.toLocaleString('en-US')}</td><td>${ratio(d.yield, 2)}</td><td>${
      d.fillDays != null ? `<span class="up">${d.fillDays} 天</span>` : d.daysSince != null ? `<span class="down">未填息（${d.daysSince} 天）</span>` : '—'
    }</td></tr>`).join('')
  }</tbody><caption>股利單位：元／股。股票股利 1 元代表每 1,000 股配發 100 股。填息天數為交易日，除息當天收盤回到除息前收盤價算 1 天。</caption>`;
}

/* ---------- 現金流量 ---------- */
function renderCashflow(res) {
  if (res?.error || !res?.data?.length) return errorState('#cfSum', '#cfTable', '#cfAsOf', res, '沒有現金流量資料');
  const list = res.data, last4 = list.slice(-4);
  $('#cfAsOf').textContent = asOfText(res, list.at(-1).label);
  const sum = (k) => (last4.every((c) => fin(c[k])) ? last4.reduce((a, c) => a + c[k], 0) : null);
  const ocf = sum('ocf'), capex = sum('capex'), fcf = sum('fcf'), ni = sum('netIncome');
  let h = `近四季營業現金流 <b>${yi(ocf)} 億元</b>、資本支出 ${yi(capex != null ? -capex : null)} 億元，自由現金流 <b>${tyi(fcf)} 億元</b>。`;
  if (fin(ni) && ni > 0 && fin(ocf)) {
    const r = ocf / ni;
    h += ` 營業現金流是同期淨利（${yi(ni)} 億元）的 <b>${r.toFixed(2)} 倍</b>`;
    h += r > 3 ? '；比值偏高主要是淨利很低，參考性有限。'
      : r >= 1 ? '，獲利有確實收到現金。'
      : r > 0 ? '，部分獲利還沒變成現金，常見原因是應收帳款或存貨增加。'
        : '，本業反而流出現金，需要注意。';
  } else if (fin(ni)) {
    h += ' 近四季淨利為負，無法計算現金流與淨利的比值。';
  }
  if (fin(fcf) && fcf < 0) h += ' 自由現金流為負，代表投資支出超過本業賺進的現金，差額要靠既有現金、借款或增資支應。';
  $('#cfSum').innerHTML = h;

  $('#cfTable').innerHTML = `<thead><tr><th>季度</th><th>營業現金流</th><th>資本支出</th><th>自由現金流</th><th>稅後淨利</th><th>現金流／淨利</th></tr></thead><tbody>${
    list.slice(-8).reverse().map((c, i) => `<tr class="${i === 0 ? 'latest' : ''}"><td>${c.label}</td><td>${tyi(c.ocf)}</td><td>${yi(c.capex != null ? -c.capex : null)}</td><td>${tyi(c.fcf)}</td><td>${tyi(c.netIncome)}</td><td>${fin(c.ocfToNi) ? c.ocfToNi.toFixed(2) + ' 倍' : '—'}</td></tr>`).join('')
  }</tbody><caption>單位：億元。財報的現金流量是年初累計數，這裡已換算成單季。</caption>`;
}

/* ---------- 財務體質 ---------- */
function renderBalance(res) {
  if (res?.error || !res?.data?.length) return errorState('#bsSum', '#bsTable', '#bsAsOf', res, '沒有資產負債表資料');
  const list = res.data, L = list.at(-1), Y = list.at(-5);
  $('#bsAsOf').textContent = asOfText(res, L.label);
  let h = `${L.label} 負債比 <b>${ratio(L.debtRatio)}</b>`;
  if (Y && fin(Y.debtRatio)) h += `（一年前 ${ratio(Y.debtRatio)}）`;
  h += `，流動比率 <b>${ratio(L.currentRatio, 0)}</b>`;
  if (fin(L.currentRatio) && L.currentRatio < 1) h += '（流動負債高於流動資產，短期償債壓力較大）';
  if (fin(L.roe)) h += `，股東權益報酬率（ROE，近四季）<b class="${tone(L.roe)}">${ratio(L.roe)}</b>`;
  if (Y && fin(Y.roe) && fin(L.roe)) h += `（一年前 ${ratio(Y.roe)}）`;
  h += `，帳上現金 ${yi(L.cash)} 億元。`;
  $('#bsSum').innerHTML = h;

  $('#bsTable').innerHTML = `<thead><tr><th>季度</th><th>負債比</th><th>流動比率</th><th>ROE（近四季）</th><th>現金</th><th>存貨</th></tr></thead><tbody>${
    list.slice(-8).reverse().map((b, i) => `<tr class="${i === 0 ? 'latest' : ''}"><td>${b.label}</td><td>${ratio(b.debtRatio)}</td><td>${ratio(b.currentRatio, 0)}</td><td><span class="${tone(b.roe)}">${ratio(b.roe)}</span></td><td>${yi(b.cash)}</td><td>${yi(b.inventories)}</td></tr>`).join('')
  }</tbody><caption>現金、存貨單位：億元。ROE 以近四季歸屬母公司淨利 ÷ 期初期末平均股東權益計算。</caption>`;
}

export function renderLongTerm(ctx) {
  const d = ctx.longterm;
  if (!d) {
    ['#divSum', '#cfSum', '#bsSum'].forEach((s) => { $(s).textContent = ctx.error || '載入中…'; });
    ['#divTable', '#cfTable', '#bsTable'].forEach((s) => { $(s).innerHTML = ''; });
    ['#divAsOf', '#cfAsOf', '#bsAsOf', '#ltSrc'].forEach((s) => { $(s).textContent = ''; });
    return;
  }
  $('#ltSrc').textContent = d.sources.length ? `資料來源：${d.sources.join('、')}` : '';
  renderDividends(d.dividends, ctx.quote?.price);
  renderCashflow(d.cashflow);
  renderBalance(d.balance);
}
