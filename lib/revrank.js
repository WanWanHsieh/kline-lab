// 營收排行：證交所、櫃買中心每月公布的全市場月營收彙總（上市＋上櫃），標出常見的一次性因素。
// 資料一個月更新一次（每月 10 日前公布），伺服器快取 6 小時。

import { cached, getJSON, HttpError } from './sources.js';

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

// 民國年月 11509 → 2026-09
const ym = (s) => (/^\d{5}$/.test(s) ? `${+s.slice(0, 3) + 1911}-${s.slice(3)}` : s);

export function fetchRevenueRank() {
  return cached('revrank', 6 * 3600 * 1000, async () => {
    const [a, b] = await Promise.allSettled([
      getJSON('https://openapi.twse.com.tw/v1/opendata/t187ap05_L', { timeout: 30000 }),
      getJSON('https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O', { timeout: 30000 }),
    ]);
    const rows = [...parseRevenue(a.value, '上市'), ...parseRevenue(b.value, '上櫃')];
    if (!rows.length) throw new HttpError(502, '月營收資料暫時抓不到');
    // 以筆數最多的資料年月為準（少數公司可能還是上個月的）
    const count = {};
    for (const r of rows) count[r.ym] = (count[r.ym] || 0) + 1;
    const month = Object.entries(count).sort((x, y) => y[1] - x[1])[0][0];
    const list = rows.filter((r) => r.ym === month).map(({ ym: _, pub: __, ...r }) => r);
    return { month: ym(month), published: rows.find((r) => r.ym === month)?.pub ?? null, partial: a.status === 'rejected' || b.status === 'rejected', rows: list };
  });
}
