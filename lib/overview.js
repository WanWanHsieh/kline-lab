// 自選股總覽：每檔一列的重點數字。資料都走既有的快取（報價 4 秒、日 K 10 分鐘、FinMind 2–6 小時）。

import { isTwCode, fetchQuotes, fetchHistory } from './sources.js';
import { loadTwRevenue, loadTwValuation, loadTwInstitutional } from './fundamentals.js';
import { sma, rsi, percentileRank } from '../public/indicators.js';

const fin = Number.isFinite;

// 技術面摘要：均線排列、RSI、近 20 個交易日漲跌
export function techSummary(bars) {
  if (!bars || bars.length < 61) return null;
  const c = bars.map((b) => b.close), n = c.length - 1;
  const m5 = sma(c, 5)[n], m20 = sma(c, 20)[n], m60 = sma(c, 60)[n];
  const trend = m5 > m20 && m20 > m60 ? 'bull' : m5 < m20 && m20 < m60 ? 'bear' : 'mixed';
  return { trend, rsi: +rsi(c)[n].toFixed(1), ret20: c[n] / c[n - 20] - 1 };
}

function streak(list, key) {
  const s = Math.sign(list.at(-1)?.[key] ?? 0);
  if (!s) return 0;
  let k = 0;
  for (let i = list.length - 1; i >= 0 && Math.sign(list[i][key]) === s; i--) k++;
  return k * s;
}

async function row(symbol, quote) {
  const out = {
    symbol,
    name: quote?.name ?? symbol,
    price: quote?.price ?? null,
    changePct: quote?.changePct ?? null,
    currency: quote?.currency ?? null,
    error: quote?.error ?? null,
  };
  const tasks = [fetchHistory(symbol, '2y').then((h) => Object.assign(out, techSummary(h.bars))).catch(() => {})];
  if (isTwCode(symbol)) {
    tasks.push(
      loadTwValuation(symbol).then((v) => {
        const rows = v.data ?? [], last = rows.at(-1);
        if (!last) return;
        out.per = last.per;
        // 本益比失真（虧損或超過 100 倍）時不算百分位
        out.perPct = fin(last.per) && last.per <= 100 ? percentileRank(rows.map((r) => r.per), last.per) : null;
      }),
      loadTwRevenue(symbol).then((r) => {
        const last = r.data?.at(-1);
        if (last) { out.revYoy = last.yoy; out.revPeriod = last.period; }
      }),
      loadTwInstitutional(symbol).then((r) => {
        const list = r.data ?? [];
        if (list.length >= 20) {
          out.foreign20 = list.slice(-20).reduce((a, d) => a + d.foreign, 0);
          out.foreignStreak = streak(list, 'foreign');
        }
      }),
    );
  }
  await Promise.all(tasks.map((t) => t.catch(() => {})));
  return out;
}

export async function fetchOverview(symbols) {
  const quotes = await fetchQuotes(symbols);
  const rows = [];
  // 一次最多同時處理 3 檔，避免一口氣對 FinMind 發出太多請求
  for (let i = 0; i < symbols.length; i += 3) {
    rows.push(...await Promise.all(symbols.slice(i, i + 3).map((s, k) => row(s, quotes[i + k]))));
  }
  return { rows, fetchedAt: Date.now() };
}
