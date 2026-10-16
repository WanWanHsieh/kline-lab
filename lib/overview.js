// 自選股總覽：每檔一列的重點數字。資料都走既有的快取（報價 4 秒、日 K 10 分鐘、FinMind 2–6 小時）。

import { isTwCode, fetchQuotes, fetchHistory } from './sources.js';
import { loadTwRevenue, loadTwValuation, loadTwInstitutional } from './fundamentals.js';
import { fetchEvents } from './events.js';
import { sma, rsi, percentileRank, crossed } from '../public/indicators.js';

const fin = Number.isFinite;

// 技術面摘要：均線排列、RSI、近 20 個交易日漲跌
export function techSummary(bars) {
  if (!bars || bars.length < 61) return null;
  const c = bars.map((b) => b.close), n = c.length - 1;
  const m5 = sma(c, 5)[n], m20 = sma(c, 20)[n], m60 = sma(c, 60)[n];
  const trend = m5 > m20 && m20 > m60 ? 'bull' : m5 < m20 && m20 < m60 ? 'bear' : 'mixed';
  return { trend, rsi: +rsi(c)[n].toFixed(1), ret20: c[n] / c[n - 20] - 1 };
}

// 「今天發生什麼」：只挑當天（最後一根 K 棒）出現的技術面變化
export function barHighlights(bars) {
  const out = [];
  if (!bars || bars.length < 61) return out;
  const c = bars.map((b) => b.close), v = bars.map((b) => b.volume), n = c.length - 1;
  const x = crossed(sma(c, 5), sma(c, 20), 1);
  if (x) out.push({ text: x.dir === 'golden' ? '5 日線向上穿過 20 日線' : '5 日線向下跌破 20 日線', tone: x.dir === 'golden' ? 'up' : 'down' });
  const vma = sma(v, 20)[n - 1];
  if (fin(vma) && vma > 0 && v[n] >= vma * 2) out.push({ text: `成交量是 20 日均量的 ${(v[n] / vma).toFixed(1)} 倍`, tone: 'warn' });
  const prev = c.slice(n - 60, n);
  if (c[n] > Math.max(...prev)) out.push({ text: '收盤創 60 日新高', tone: 'up' });
  else if (c[n] < Math.min(...prev)) out.push({ text: '收盤創 60 日新低', tone: 'down' });
  return out;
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
    open: quote?.open ?? null,
    currency: quote?.currency ?? null,
    error: quote?.error ?? null,
    highlights: [],
  };
  const hl = out.highlights;
  if (fin(quote?.changePct) && Math.abs(quote.changePct) >= 0.05) hl.push({ text: `今日${quote.changePct > 0 ? '大漲' : '大跌'} ${(quote.changePct * 100).toFixed(1)}%`, tone: quote.changePct > 0 ? 'up' : 'down' });
  const tasks = [fetchHistory(symbol, '2y').then((h) => { Object.assign(out, techSummary(h.bars)); hl.push(...barHighlights(h.bars)); }).catch(() => {})];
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
          out.trustStreak = streak(list, 'trust');
          for (const [k, name] of [['foreign', '外資'], ['trust', '投信']]) {
            const st = streak(list, k);
            if (Math.abs(st) >= 3) hl.push({ text: `${name}連 ${Math.abs(st)} 日${st > 0 ? '買超' : '賣超'}`, tone: st > 0 ? 'up' : 'down' });
          }
        }
      }),
      // 處置、注意、除權息、股東會等（近 7 天內）
      fetchEvents(symbol).then((r) => {
        const soon = new Date(Date.now() + 8 * 3600 * 1000 + 7 * 86400 * 1000).toISOString().slice(0, 10);
        out.risk = r.events.some((e) => e.kind === 'disposal' || e.kind === 'notice');
        for (const e of r.events) if (e.kind === 'disposal' || e.kind === 'notice' || e.date <= soon) hl.push({ text: e.kind === 'notice' ? `注意股${e.count > 1 ? ` ×${e.count}` : ''}` : `${e.title}${e.kind === 'disposal' ? '' : ` ${e.date.slice(5).replace('-', '/')}`}`, tone: e.level === 'info' ? 'info' : 'warn' });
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
