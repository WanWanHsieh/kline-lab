// 大盤籌碼：三大法人在台指期（臺股期貨）的未平倉淨口數，資料取自期交所 OpenAPI（每個交易日盤後更新）。

import { cached, getJSON, getText, HttpError } from './sources.js';

const URL = 'https://openapi.taifex.com.tw/v1/MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate';
const num = (x) => { const v = parseFloat(String(x ?? '').replace(/,/g, '')); return Number.isFinite(v) ? v : null; };
const NAME = { 外資及陸資: 'foreign', 外資: 'foreign', 投信: 'trust', 自營商: 'dealer' };

// 期交所 OpenAPI 有時回 JSON、有時回 CSV（中文欄名），都轉成 JSON 版的欄位名稱
const CSV_KEYS = { 日期: 'Date', 商品名稱: 'ContractCode', 身份別: 'Item', 多空交易口數淨額: 'TradingVolume(Net)', 多空未平倉口數淨額: 'OpenInterest(Net)' };
export function parseTaifexRows(text) {
  const t = String(text || '').replace(/^﻿/, '').trim();
  if (t.startsWith('[')) return JSON.parse(t);
  const [head, ...lines] = t.split(/\r?\n/);
  const cols = head.split(',').map((h) => CSV_KEYS[h.trim()] ?? h.trim());
  return lines.filter(Boolean).map((l) => Object.fromEntries(l.split(',').map((v, i) => [cols[i], v.trim()])));
}

export function parseFuturesOI(rows) {
  const tx = (rows || []).filter((r) => r.ContractCode === '臺股期貨');
  if (!tx.length) return null;
  const d = String(tx[0].Date || '');
  const out = { date: d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : null };
  for (const r of tx) {
    const k = NAME[String(r.Item).trim()];
    if (k) out[k] = { oiNet: num(r['OpenInterest(Net)']), tradeNet: num(r['TradingVolume(Net)']) };
  }
  return out.foreign ? out : null;
}

export function fetchMarket() {
  return cached('taifex:inst', 30 * 60 * 1000, async () => {
    let rows;
    try { rows = parseTaifexRows(await getText(URL, { timeout: 15000 })); } catch { throw new HttpError(502, '期交所三大法人資料格式不符'); }
    const r = parseFuturesOI(rows);
    if (!r) throw new HttpError(502, '期交所三大法人資料格式不符');
    return { futures: r, source: '期交所' };
  });
}

// ---------- 大盤三大法人買賣超（上市，每日金額）：FinMind 彙整證交所的「三大法人買賣金額統計表」----------
// 外資含外資自營商、自營商含自行買賣與避險；單位轉成億元
const INST_KEY = { Foreign_Investor: 'foreign', Foreign_Dealer_Self: 'foreign', Investment_Trust: 'trust', Dealer_self: 'dealer', Dealer_Hedging: 'dealer', total: 'total' };
export function parseInstTotals(rows, n = 20) {
  const days = new Map();
  for (const r of rows || []) {
    const k = INST_KEY[r.name];
    if (!k || !r.date) continue;
    const d = days.get(r.date) ?? { date: r.date, foreign: 0, trust: 0, dealer: 0, total: 0 };
    d[k] += ((+r.buy || 0) - (+r.sell || 0)) / 1e8;
    days.set(r.date, d);
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-n).reverse(); // 新的在前
}
export function fetchInstTotals() {
  return cached('fm:inst-total', 30 * 60 * 1000, async () => {
    const start = new Date(Date.now() + 8 * 3600 * 1000 - 45 * 86400000).toISOString().slice(0, 10);
    const headers = process.env.FINMIND_TOKEN ? { Authorization: `Bearer ${process.env.FINMIND_TOKEN}` } : {};
    const j = await getJSON(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockTotalInstitutionalInvestors&start_date=${start}`, { headers, timeout: 15000 });
    const days = parseInstTotals(j?.data);
    if (!days.length) throw new HttpError(502, '大盤三大法人資料暫時抓不到');
    return { days, source: '證交所（FinMind 彙整）' };
  });
}
