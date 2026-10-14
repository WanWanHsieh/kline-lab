// 風險與事件：處置股、注意股、除權息、停資停券。
// 資料取自證交所與櫃買中心 OpenAPI（全市場清單，所有股票共用同一份快取，每 30 分鐘更新）。

import { cached, getJSON, HttpError, isTwCode } from './sources.js';

const TWSE = 'https://openapi.twse.com.tw/v1';
const TPEX = 'https://www.tpex.org.tw/openapi/v1';
const DAY = 86400 * 1000;

// 民國日期：1151007、115/10/07 → 2026-10-07
export function rocDate(s) {
  const m = String(s || '').match(/(\d{2,3})\/?(\d{2})\/?(\d{2})/);
  return m ? `${+m[1] + 1911}-${m[2]}-${m[3]}` : null;
}
function period(s) {
  const ds = String(s || '').match(/\d{2,3}\/?\d{2}\/?\d{2}/g) || [];
  return [rocDate(ds[0]), rocDate(ds[1] ?? ds[0])];
}

// 處置措施的撮合頻率：「約每二分鐘撮合一次」「約每2分鐘撮合一次」→ 2
const CN = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
export function matchMinutes(text) {
  const m = String(text || '').match(/約每\s*([0-9０-９一二兩三四五六七八九十]+)\s*分鐘撮合一次/);
  if (!m) return null;
  const s = m[1].replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10));
  if (/^\d+$/.test(s)) return +s;
  if (!s.includes('十')) return CN[s] ?? null;
  const [a, b] = s.split('十');
  return (a ? CN[a] : 1) * 10 + (b ? CN[b] : 0);
}

const md = (d) => d.slice(5).replace('-', '/');
const num = (x) => { const v = parseFloat(x); return Number.isFinite(v) ? v : 0; };

function list(url) {
  return cached(`oa:${url}`, 30 * 60 * 1000, async () => {
    const j = await getJSON(url, { timeout: 15000 });
    if (!Array.isArray(j)) throw new HttpError(502, '資料格式錯誤');
    return j;
  });
}

// src：各清單（抓不到的是 null）；today：台北日期 YYYY-MM-DD
export function buildEvents(code, src, today) {
  const out = [];
  const recent = (d) => d && Date.parse(today) - Date.parse(d) <= 5 * DAY; // 注意股只看近幾天公布的
  const disposal = (start, end, measure, reason, detail) => {
    if (!end || end < today) return;
    const min = matchMinutes(detail);
    out.push({
      kind: 'disposal', level: 'risk', date: start, end, label: '處置',
      title: `處置股${measure ? `（${measure}）` : ''}`,
      text: `${md(start)}～${md(end)} ${min ? `改為約每 ${min} 分鐘撮合一次` : '改為人工管制撮合'}，成交較不連續${reason ? `；原因：${reason}` : ''}`,
    });
  };
  for (const r of src.twsePunish || []) {
    if (r.Code !== code) continue;
    const [s, e] = period(r.DispositionPeriod);
    disposal(s, e, r.DispositionMeasures, r.ReasonsOfDisposition, r.Detail);
  }
  for (const r of src.tpexDisposal || []) {
    if (r.SecuritiesCompanyCode !== code) continue;
    const [s, e] = period(r.DispositionPeriod);
    disposal(s, e, '', r.DispositionReasons, r.DisposalCondition);
  }
  const notice = (date, info) => {
    if (!recent(date)) return;
    out.push({ kind: 'notice', level: 'warn', date, label: '注意', title: '注意股', text: `${md(date)} 公布為注意交易資訊：${String(info || '').trim()}` });
  };
  for (const r of src.twseNotice || []) if (r.Code === code) notice(rocDate(r.Date), r.TradingInfoForAttention);
  for (const r of src.tpexWarning || []) if (r.SecuritiesCompanyCode === code) notice(rocDate(r.Date), r.TradingInformation);

  const exdiv = (date, type, cash, stock) => {
    if (!date || date < today) return;
    const parts = [num(cash) > 0 && `現金股利 ${num(cash).toFixed(2).replace(/\.?0+$/, '')} 元`, num(stock) > 0 && `每股配 ${+num(stock).toFixed(4)} 股`].filter(Boolean);
    const t = String(type || '').replace(/^除/, '');
    out.push({
      kind: 'exdiv', level: 'info', date, label: `除${t}`, title: `除${t}`,
      text: `${md(date)} 除${t}${parts.length ? `，${parts.join('、')}` : ''}；當天開盤參考價會扣掉股利，股價看起來下跌不代表真的跌`,
    });
  };
  for (const r of src.twseExdiv || []) if (r.Code === code) exdiv(rocDate(r.Date), r.Exdividend, r.CashDividend, r.StockDividendRatio);
  for (const r of src.tpexExdiv || []) if (r.SecuritiesCompanyCode === code) exdiv(rocDate(r.ExRrightsExDividendDate), r.ExRrightsExDividend, r.CashDividend, r.StockDividendRatio);

  // 股東會（上市公司；櫃買中心沒有對應的公開清單）：60 天內的才列
  for (const r of src.twseAgm || []) {
    if (r['公司代號'] !== code) continue;
    const d = rocDate(r['股東常(臨時)會日期-日期']);
    if (!d || d < today || Date.parse(d) - Date.parse(today) > 60 * DAY) continue;
    const kind = r['股東常(臨時)會日期-常或臨時'] === '臨時' ? '股東臨時會' : '股東常會';
    const s = rocDate(r['停止過戶起訖日期-起']), e = rocDate(r['停止過戶起訖日期-訖']);
    out.push({ kind: 'agm', level: 'info', date: d, label: '股東會', title: kind, text: `${md(d)} 召開${kind}${s && e ? `，${md(s)}～${md(e)} 停止過戶` : ''}` });
  }
  for (const r of src.twseSuspend || []) {
    if (r.Code !== code) continue;
    const s = rocDate(r.StartDate), e = rocDate(r.EndDate);
    if (!e || e < today) continue;
    out.push({ kind: 'suspend', level: 'info', date: s, end: e, label: '停資停券', title: '停資停券', text: `${md(s)}～${md(e)} 暫停融資融券（${r.Reason || '依規定'}），不能用信用交易買賣` });
  }
  // 同一檔近幾天可能被公布為注意股好幾次（原因不同），合併成一筆：日期取最近一次，內容列出每一次
  const notices = out.filter((e) => e.kind === 'notice').sort((x, y) => (x.date < y.date ? 1 : -1));
  if (notices.length > 1) {
    const merged = {
      ...notices[0], count: notices.length, title: `注意股（近 5 天 ${notices.length} 次）`,
      text: notices.map((e) => e.text).join('；'),
    };
    out.splice(0, out.length, ...out.filter((e) => e.kind !== 'notice'), merged);
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

export async function fetchEvents(symbol) {
  if (!isTwCode(symbol)) return { symbol, events: [], sources: [] };
  const names = {
    twsePunish: `${TWSE}/announcement/punish`,
    twseNotice: `${TWSE}/announcement/notice`,
    twseExdiv: `${TWSE}/exchangeReport/TWT48U_ALL`,
    twseSuspend: `${TWSE}/exchangeReport/BFI84U`,
    twseAgm: `${TWSE}/opendata/t187ap38_L`,
    tpexDisposal: `${TPEX}/tpex_disposal_information`,
    tpexWarning: `${TPEX}/tpex_trading_warning_information`,
    tpexExdiv: `${TPEX}/tpex_exright_prepost`,
  };
  const keys = Object.keys(names);
  const res = await Promise.allSettled(keys.map((k) => list(names[k])));
  if (res.every((r) => r.status === 'rejected')) throw new HttpError(502, '證交所與櫃買中心公告暫時抓不到');
  const src = Object.fromEntries(keys.map((k, i) => [k, res[i].value ?? null]));
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  return { symbol, events: buildEvents(symbol, src, today), sources: ['證交所、櫃買中心公告'] };
}
