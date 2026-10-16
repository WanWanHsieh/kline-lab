import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FILTERS, applyFilters } from '../public/overview.js';

test('applyFilters 多個條件要同時符合', () => {
  const rows = [
    { symbol: 'A', foreignStreak: 3, trustStreak: 0, trend: 'bull', risk: false, perPct: 0.5, revYoy: 0.1, rsi: 60, price: 10, open: 9 },
    { symbol: 'B', foreignStreak: -7, trustStreak: 12, trend: 'mixed', risk: false, perPct: 0.85, revYoy: 0.5, rsi: 43, price: 10, open: 10 },
    { symbol: 'C', foreignStreak: 0, trustStreak: 3, trend: 'bull', risk: true, perPct: null, revYoy: 0.2, rsi: 75, price: 10, open: 11 },
  ];
  const pick = (...k) => applyFilters(rows, new Set(k)).map((r) => r.symbol);
  assert.deepEqual(pick('inst'), ['A', 'B', 'C']);
  assert.deepEqual(pick('inst', 'noSell'), ['A', 'C']);
  assert.deepEqual(pick('inst', 'noSell', 'safe'), ['A']);
  assert.deepEqual(pick('pe'), ['A']); // 沒有本益比的不列入
  assert.deepEqual(pick('rsi', 'open'), ['A']);
  assert.deepEqual(pick(), ['A', 'B', 'C']);
  assert.equal(FILTERS.length, 8);
});
