// 營收排行：證交所、櫃買中心每月公布的全市場月營收彙總（上市＋上櫃），標出常見的一次性因素。
// 資料一個月更新一次（每月 10 日前公布），伺服器快取 6 小時。

import { cached, getJSON, HttpError } from './sources.js';
import { serviceCreds, supabaseAuthHeaders } from './supakey.js';

const num = (x) => { const v = parseFloat(String(x ?? '').replace(/,/g, '')); return Number.isFinite(v) ? v : null; };
const plain = (s) => String(s ?? '').replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/\s+/g, ' ').trim();

// 一次性或特殊因素：併入子公司、建案完工交屋、證券業（跟成交量連動）、去年基期太低
export function revenueFlags(r) {
  const flags = [];
  const note = r.note || '';
  if (/併入|納入|合併.{0,6}(子公司|營收)|收購|併購/.test(note)) flags.push('併購／子公司');
  if (r.ind === '建材營造' || /交屋|完工|過戶/.test(note)) flags.push('建案認列');
  if (/金融/.test(r.ind) && /證券|經紀|手續費/.test(note + r.name)) flags.push('證券');
  if (Number.isFinite(r.yoy) && r.yoy >= 300 && Number.isFinite(r.last) && r.last < 1) flags.push('低基期');
  return flags;
}

export function parseRevenue(list, market) {
  return (list || []).map((r) => {
    const row = {
      code: String(r['公司代號'] ?? '').trim(), name: String(r['公司名稱'] ?? '').trim(), ind: String(r['產業別'] ?? '').trim(), mk: market,
      ym: String(r['資料年月'] ?? ''), pub: String(r['出表日期'] ?? ''),
      rev: num(r['營業收入-當月營收']) / 1e5, last: num(r['營業收入-去年當月營收']) / 1e5, // 千元 → 億元
      yoy: num(r['營業收入-去年同月增減(%)']), mom: num(r['營業收入-上月比較增減(%)']), cum: num(r['累計營業收入-前期比較增減(%)']),
      note: plain(r['備註']).replace(/^-$/, '').slice(0, 80),
    };
    row.flags = revenueFlags(row);
    return row;
  }).filter((r) => r.code && Number.isFinite(r.rev) && r.rev > 0);
}

// ---------- 季損益（官方綜合損益表，今年累計至最新一季）----------
// 一般業、金控、保險、銀行、證券、異業各一份；欄位名稱各業別略有不同
const IS_KINDS = ['ci', 'fh', 'ins', 'basi', 'bd', 'mim'];
export function parseIncome(list) {
  const pick = (r, keys) => { for (const k of keys) { const v = num(r[k]); if (v != null) return v; } return null; };
  return (list || []).map((r) => ({
    code: String(r['公司代號'] ?? r.SecuritiesCompanyCode ?? '').trim(),
    year: +(r['年度'] ?? r.Year), season: +(r['季別'] ?? r.Season),
    eps: pick(r, ['基本每股盈餘（元）']),
    pretax: pick(r, ['稅前淨利（淨損）', '繼續營業單位稅前損益', '繼續營業單位稅前淨利（淨損）', '繼續營業單位稅前純益（純損）']), // 千元
  })).filter((x) => x.code);
}
function fetchIncome() {
  return cached('income:latest', 12 * 3600 * 1000, async () => {
    const urls = [
      ...IS_KINDS.map((k) => `https://openapi.twse.com.tw/v1/opendata/t187ap06_L_${k}`),
      ...IS_KINDS.map((k) => `https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap06_O_${k}`),
    ];
    const res = await Promise.allSettled(urls.map((u) => getJSON(u, { timeout: 30000 })));
    const m = new Map();
    for (const r of res) for (const x of parseIncome(r.value)) m.set(x.code, x);
    return m;
  });
}

// ---------- 最新公布：記錄每家公司第一次出現在官方營收檔的日期（存在 Supabase） ----------
// 第一次記錄某個月份時，已經在檔案裡的公司視為「記錄開始前就公布」，不算今天新增
// 函式只開放 service_role 執行，所以用 SUPABASE_SERVICE_KEY（只在後端使用）；沒設定就不呼叫
export async function markSeen(month, codes) {
  const creds = serviceCreds();
  if (!creds) return null;
  const { url, key } = creds;
  try {
    const r = await fetch(`${url}/rest/v1/rpc/mark_revenue_seen`, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { ...supabaseAuthHeaders(key), 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_ym: month, p_codes: codes }),
    });
    if (!r.ok) { console.error(`mark_revenue_seen 失敗：HTTP ${r.status}`); return null; }
    const list = await r.json();
    // 函式拒絕寫入（例如月份不在允許範圍）時回空陣列：視為沒有追蹤，tracking 會是 false
    if (!Array.isArray(list) || !list.length) return null;
    return new Map(list.map((x) => [x.code, x.first_seen]));
  } catch (e) { console.error('mark_revenue_seen 失敗：', e?.name || 'error'); return null; } // 不記 key 與網址
}

// 民國年月 11509 → 2026-09
const ym = (s) => (/^\d{5}$/.test(s) ? `${+s.slice(0, 3) + 1911}-${s.slice(3)}` : s);

// ---------- 公開資訊觀測站的「全體公司當月營收」彙總頁（各公司申報後就會出現） ----------
// 證交所／櫃買中心的 OpenAPI 彙總檔要到每月中旬才換新月份；在那之前改用這個頁面，月初 10 日左右就看得到。
// 頁面是 Big5 編碼，依產業分段；欄位：代號、名稱、當月營收、上月營收、去年當月營收、上月比較增減(%)、
// 去年同月增減(%)、當月累計營收、去年累計營收、前期比較增減(%)、備註（金額單位千元）
export function parseMopsRevenue(html, market, month) {
  const out = [];
  for (const sec of String(html).split(/產業別：/).slice(1)) {
    const ind = sec.match(/^\s*([^<\s]+)/)?.[1] ?? '';
    for (const m of sec.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const c = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) => plain(x[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')));
      if (c.length < 11 || !/^[0-9A-Z]{4,6}$/.test(c[0])) continue;
      const row = {
        code: c[0], name: c[1], ind, mk: market, ym: month, pub: null,
        rev: num(c[2]) / 1e5, last: num(c[4]) / 1e5, mom: num(c[5]), yoy: num(c[6]), cum: num(c[9]),
        note: c[10].replace(/^-$/, '').slice(0, 80),
      };
      row.flags = revenueFlags(row);
      if (row.code && Number.isFinite(row.rev) && row.rev > 0) out.push(row);
    }
  }
  return out;
}
async function mopsRevenue(rocYm) {
  const [y, m] = [rocYm.slice(0, 3), +rocYm.slice(3)];
  const one = async (mk, label) => {
    const r = await fetch(`https://mopsov.twse.com.tw/nas/t21/${mk}/t21sc03_${y}_${m}_0.html`, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new HttpError(502, `公開資訊觀測站回應 ${r.status}`);
    return parseMopsRevenue(new TextDecoder('big5').decode(await r.arrayBuffer()), label, rocYm);
  };
  const res = await Promise.allSettled([one('sii', '上市'), one('otc', '上櫃')]);
  return res.flatMap((x) => x.value ?? []);
}
// 上個月（民國年月），例如 11 月時是 11510
function lastMonthRoc(now = Date.now()) {
  const d = new Date(now + 8 * 3600 * 1000);
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
  return `${d.getUTCFullYear() - 1911}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function fetchRevenueRank() {
  return cached('revrank', 3600 * 1000, async () => {
    const [a, b] = await Promise.allSettled([
      getJSON('https://openapi.twse.com.tw/v1/opendata/t187ap05_L', { timeout: 30000 }),
      getJSON('https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O', { timeout: 30000 }),
    ]);
    let rows = [...parseRevenue(a.value, '上市'), ...parseRevenue(b.value, '上櫃')];
    // 以筆數最多的資料年月為準（少數公司可能還是上個月的）
    const count = {};
    for (const r of rows) count[r.ym] = (count[r.ym] || 0) + 1;
    let month = Object.entries(count).sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
    let source = 'openapi';
    // OpenAPI 還沒換到上個月：改用公開資訊觀測站（已經有 300 家以上申報才換，避免月初只有少數幾家）
    const want = lastMonthRoc();
    if (!month || month < want) {
      const mops = await mopsRevenue(want).catch(() => []);
      if (mops.length >= 300) { rows = mops; month = want; source = 'mops'; }
    }
    if (!rows.length) throw new HttpError(502, '月營收資料暫時抓不到');
    const list = rows.filter((r) => r.ym === month).map(({ ym: _, pub: __, ...r }) => r);
    const [income, seen] = await Promise.all([fetchIncome().catch(() => new Map()), markSeen(ym(month), list.map((r) => r.code))]);
    let incomeQ = null;
    for (const r of list) {
      const x = income.get(r.code);
      if (x) { r.eps = x.eps; r.pretax = x.pretax == null ? null : x.pretax / 1e5; incomeQ ??= `${x.year + 1911} Q${x.season}`; }
      const d = seen?.get(r.code);
      r.seen = d && d > '2000' ? d : null; // 記錄開始前就公布的是 null
    }
    return { month: ym(month), published: rows.find((r) => r.ym === month)?.pub ?? null, partial: source === 'openapi' && (a.status === 'rejected' || b.status === 'rejected'), source, incomeQ, tracking: !!seen, rows: list };
  });
}
