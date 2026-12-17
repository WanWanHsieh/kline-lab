// Kronos 預測跑完後，替這次名單的每檔股票拍一張「新聞傾向」快照，寫進 kronos-history.json 與 kronos.json。
// 判讀直接呼叫正式站的 /api/news（沿用網站的 Claude 判讀與用量上限，GitHub 不需要另外放 API key）。
// 同一個預測起點只拍一次：已經有快照的不重拍，事後對答案才公平。失敗的股票就跳過，不影響預測結果。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SITE = process.env.SITE_URL || 'https://kline-lab.onrender.com';
const DATA = process.env.KRONOS_DATA_DIR ? `${process.env.KRONOS_DATA_DIR.replace(/[\\/]$/, '')}/` : fileURLToPath(new URL('../public/data/', import.meta.url));

// /api/news 回應 → 快照：偏多則數多於偏空是 up，反之 down，一樣多是 flat。
// 沒有任何新聞時不拍（可能是新聞來源暫時抓不到），下次執行再補
export function newsTone(p) {
  const c = p?.counts;
  if (!c) return null;
  const b = c.bullish | 0, s = c.bearish | 0, n = c.neutral | 0;
  if (b + s + n === 0) return null;
  const tone = b > s ? 'up' : s > b ? 'down' : 'flat';
  return { tone, b, s, n, by: p.method === 'claude' ? 'claude' : 'keywords' };
}

// 要拍快照的股票：最新起點日、不是指數、歷史紀錄裡還沒有新聞
export function pending(latest, hist) {
  const items = Object.entries(latest?.items ?? {}).filter(([sym]) => !sym.startsWith('^'));
  const asOf = items.reduce((m, [, v]) => (v.asOf > m ? v.asOf : m), '');
  const done = new Set(hist.filter((h) => h.asOf === asOf && h.news).map((h) => h.symbol));
  return { asOf, symbols: items.filter(([sym, v]) => v.asOf === asOf && !done.has(sym)).map(([sym]) => sym) };
}

async function getJSON(url, timeout) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { 'User-Agent': 'kline-lab-kronos' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function wake() {
  // Render 免費版閒置會睡著，先叫醒（最多等約 3 分鐘）
  for (let i = 0; i < 12; i++) {
    try { await getJSON(`${SITE}/healthz`, 15000); return true; } catch { await new Promise((r) => setTimeout(r, 5000)); }
  }
  return false;
}

// 總時限：超過就停，先存已完成的（workflow 這一步上限 20 分鐘，留時間寫檔與推送）
const DEADLINE_MS = 15 * 60 * 1000;

async function main() {
  const start = Date.now();
  const kp = `${DATA}kronos.json`, hp = `${DATA}kronos-history.json`;
  const latest = JSON.parse(readFileSync(kp, 'utf8'));
  const hist = JSON.parse(readFileSync(hp, 'utf8'));
  const { asOf, symbols } = pending(latest, hist);
  if (!symbols.length) { console.log('news: nothing to do'); return; }
  if (!(await wake())) { console.log('news: site not reachable, skipped'); return; }
  const got = {};
  for (const sym of symbols) { // 一檔一檔來，避免同時打太多 Claude 判讀
    if (Date.now() - start > DEADLINE_MS) { console.log('news: time limit reached, saving what is done'); break; }
    try {
      const snap = newsTone(await getJSON(`${SITE}/api/news?symbol=${encodeURIComponent(sym)}`, 90000));
      if (snap) got[sym] = snap;
    } catch (e) { console.log(`news: ${sym} failed (${e.message})`); }
  }
  for (const h of hist) if (h.asOf === asOf && got[h.symbol]) h.news = got[h.symbol];
  for (const [sym, v] of Object.entries(latest.items)) if (v.asOf === asOf && got[sym]) v.news = got[sym];
  writeFileSync(hp, JSON.stringify(hist));
  writeFileSync(kp, JSON.stringify(latest));
  const by = Object.values(got).reduce((m, x) => ({ ...m, [x.by]: (m[x.by] || 0) + 1 }), {});
  console.log(`news: ${Object.keys(got).length}/${symbols.length} saved for ${asOf}`, by);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
