import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPoints } from '../public/summary.js';
import { compute } from '../public/indicators.js';

// 一路上漲的 100 根 K 棒：均線多頭排列、RSI 高
const bars = Array.from({ length: 100 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10);
  const c = 100 + i;
  return { time: d, open: c - 0.5, high: c + 1, low: c - 1, close: c, volume: 1000 };
});
const ind = compute(bars);
const find = (pts, side, re) => pts.find((p) => p.side === side && re.test(p.text));

test('buildPoints 依資料分到正面／留意／事件，缺資料的區塊略過', () => {
  const pts = buildPoints({
    symbol: '2464',
    quote: { name: 'X', price: 199, changePct: 0.06, change: 11, marketState: 'closed' },
    bars, ind,
    chips: {
      valuation: { data: [...Array.from({ length: 99 }, (_, i) => ({ date: `d${i}`, per: 10 + i * 0.1, pbr: 2, dy: 1 })), { date: 'last', per: 30, pbr: 2, dy: 1 }] },
      institutional: { data: Array.from({ length: 25 }, (_, i) => ({ foreign: i < 20 ? 100 : -500, trust: 10 })) },
    },
    fund: {
      monthly: { data: [{ period: '2026-08', month: 8, revenue: 100, yoy: 0.5 }] },
      quarterly: { data: [{ label: '2026 Q2', eps: -0.3, epsYoy: null, grossMargin: 0.2, grossMarginPrevQ: 0.25 }] },
    },
  });
  assert.ok(find(pts, 'pos', /多頭排列/));
  assert.ok(find(pts, 'neg', /RSI/));
  assert.ok(find(pts, 'evt', /大漲 \+6\.00%/));
  assert.ok(find(pts, 'neg', /本益比 30\.0 倍，高於近 5 年 100%/));
  assert.ok(find(pts, 'pos', /8 月營收年增/));
  assert.ok(find(pts, 'neg', /虧損/));
  assert.ok(find(pts, 'neg', /毛利率 20\.0%，較上季下滑 5\.0/));
  assert.ok(find(pts, 'neg', /外資連續 5 日賣超/));
});

test('buildPoints 近 3 個月明顯強於大盤時列為偏多', () => {
  const idx = bars.map((b) => ({ time: b.time, close: 1000 })); // 大盤持平，個股一路漲
  const pts = buildPoints({ bars, ind, benchBars: idx, benchName: '加權指數' });
  assert.ok(find(pts, 'pos', /近 3 個月強於加權指數/));
});

test('buildPoints 投信連續買超列為正面', () => {
  const pts = buildPoints({ quote: null, bars: [], ind: null, chips: { institutional: { data: Array.from({ length: 25 }, () => ({ foreign: 0, trust: 10 })) } } });
  assert.ok(find(pts, 'pos', /投信連續 25 日買超，近 20 日累計買超 200 張/));
});

test('buildPoints 本益比失真時改看股價淨值比', () => {
  const val = Array.from({ length: 50 }, (_, i) => ({ date: `d${i}`, per: 500, pbr: 1 + i * 0.1, dy: 0 }));
  const pts = buildPoints({ chips: { valuation: { data: val } } });
  assert.ok(find(pts, 'neg', /獲利偏低使本益比失真/));
  assert.ok(find(pts, 'neg', /股價淨值比 5\.90 倍/));
});

test('buildPoints 關鍵字判斷的新聞不列入，Claude 判讀的才列入', () => {
  const items = Array.from({ length: 5 }, () => ({ sentiment: 'bullish' }));
  const counts = { bullish: 5, bearish: 0, neutral: 0 };
  assert.ok(!find(buildPoints({ news: { method: 'keywords', items, counts } }), 'pos', /新聞/));
  assert.ok(find(buildPoints({ news: { method: 'claude', items, counts } }), 'pos', /新聞偏利多/));
});
