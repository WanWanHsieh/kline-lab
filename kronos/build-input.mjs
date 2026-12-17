// 產生 Kronos 的輸入：清單裡每檔最近 100 根日 K（用網站同一套抓資料程式，Yahoo 缺的天會用官方資料補）
// 用法：node kronos/build-input.mjs > kronos/input.json
import { readFile } from 'node:fs/promises';
import { fetchHistory } from '../lib/sources.js';
import { dropUnfinished } from './bars.mjs';

const LOOKBACK = 100;
const { symbols } = JSON.parse(await readFile(new URL('./symbols.json', import.meta.url), 'utf8'));

const items = [];
for (const symbol of symbols) {
  try {
    const h = await fetchHistory(symbol, '1y');
    const bars = dropUnfinished((h.bars || []).filter((b) => [b.open, b.high, b.low, b.close].every(Number.isFinite))).slice(-LOOKBACK);
    if (bars.length < LOOKBACK) throw new Error(`只有 ${bars.length} 根日 K`);
    items.push({ symbol, name: h.name || symbol, bars: bars.map(({ time, open, high, low, close, volume }) => ({ time, open, high, low, close, volume: volume || 0 })) });
  } catch (e) {
    console.error(`${symbol}: ${e.message}`);
  }
}
console.error(`輸入完成：${items.length}／${symbols.length} 檔`);
process.stdout.write(JSON.stringify({ lookback: LOOKBACK, items }));
