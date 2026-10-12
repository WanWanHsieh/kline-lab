// 技術面解讀：從 K 線與指標算出支撐／壓力，並寫成分段文章。純規則、不呼叫外部服務。

import { percentileRank } from './indicators.js';

const fin = Number.isFinite;
const pct = (x, d = 1) => (fin(x) ? (x > 0 ? '+' : '') + (x * 100).toFixed(d) + '%' : '—');
const absPct = (x, d = 1) => (fin(x) ? (Math.abs(x) * 100).toFixed(d) + '%' : '—');

/* ---------- 支撐與壓力 ---------- */
// 波段高低點：左右各 w 根內的最高／最低。
// 左側要嚴格低於（高於）它、右側可以相等，這樣持平的一段只取第一根，不會每根都算
export function pivots(bars, w = 5, lookback = 150) {
  const highs = [], lows = [];
  const start = Math.max(w, bars.length - lookback);
  for (let i = start; i < bars.length - w; i++) {
    let isH = true, isL = true;
    for (let j = i - w; j <= i + w; j++) {
      if (j === i) continue;
      if (j < i ? bars[j].high >= bars[i].high : bars[j].high > bars[i].high) isH = false;
      if (j < i ? bars[j].low <= bars[i].low : bars[j].low < bars[i].low) isL = false;
    }
    if (isH) highs.push({ i, price: bars[i].high });
    if (isL) lows.push({ i, price: bars[i].low });
  }
  return { highs, lows };
}

// 相差 1.5% 以內的價位合併成一個區，觸及次數越多越有參考性
export function clusterLevels(points, tol = 0.015) {
  const sorted = [...points].sort((a, b) => a.price - b.price);
  const out = [];
  for (const p of sorted) {
    const last = out.at(-1);
    if (last && (p.price - last.min) / last.min <= tol) {
      last.points.push(p); last.max = p.price;
      last.price = last.points.reduce((a, x) => a + x.price, 0) / last.points.length;
      last.lastIndex = Math.max(last.lastIndex, p.i);
    } else {
      out.push({ price: p.price, min: p.price, max: p.price, points: [p], lastIndex: p.i });
    }
  }
  return out.map((c) => ({ price: c.price, touches: c.points.length, lastIndex: c.lastIndex }));
}

export function keyLevels(bars, ind) {
  const n = bars.length - 1, price = bars[n].close;
  const { highs, lows } = pivots(bars);
  // 波段點需要右側 5 根 K 棒才能確認，前 10 天（不含今天）的高低點另外補進來，避免漏掉剛創的高點
  const start = Math.max(0, n - 10), recent = bars.slice(start, n);
  const rHigh = recent.reduce((a, b, k) => (b.high > a.price ? { i: start + k, price: b.high } : a), { i: n, price: -Infinity });
  const rLow = recent.reduce((a, b, k) => (b.low < a.price ? { i: start + k, price: b.low } : a), { i: n, price: Infinity });
  const levels = clusterLevels([...highs, ...lows, rHigh, rLow].filter((p) => fin(p.price)));
  // 離現價不到 0.5% 的價位沒有參考意義
  const above = levels.filter((l) => l.price > price * 1.005).sort((a, b) => a.price - b.price);
  const below = levels.filter((l) => l.price < price * 0.995).sort((a, b) => b.price - a.price);
  const res = above.slice(0, 2).map((l) => ({ ...l, kind: 'pivot' }));
  const sup = below.slice(0, 2).map((l) => ({ ...l, kind: 'pivot' }));
  // 均線也是常見的支撐／壓力
  for (const [k, name] of [['ma20', '月線'], ['ma60', '季線']]) {
    const v = ind[k][n];
    if (!fin(v)) continue;
    (v < price ? sup : res).push({ price: v, kind: 'ma', name, touches: 0 });
  }
  sup.sort((a, b) => b.price - a.price);
  res.sort((a, b) => a.price - b.price);
  const yearBars = bars.slice(-252);
  return {
    price,
    supports: sup.slice(0, 3),
    resistances: res.slice(0, 3),
    yearHigh: Math.max(...yearBars.map((b) => b.high)),
    yearLow: Math.min(...yearBars.map((b) => b.low)),
  };
}

/* ---------- 背離 ---------- */
// 最近兩個波段高點：價格創高但 RSI 沒有 → 頂背離；低點反之 → 底背離。
// 價格差 1% 以上、RSI 差 5 以上才算，避免把小波動當成訊號
export function divergence(bars, rsi, lookback = 60) {
  const n = bars.length;
  const { highs, lows } = pivots(bars, 3, lookback);
  const recent = (list) => list.filter((p) => p.i >= n - lookback && fin(rsi[p.i])).slice(-2);
  const [h1, h2] = recent(highs);
  const [l1, l2] = recent(lows);
  if (h1 && h2 && h2.price > h1.price * 1.01 && rsi[h2.i] < rsi[h1.i] - 5) return { type: 'bearish', a: h1, b: h2 };
  if (l1 && l2 && l2.price < l1.price * 0.99 && rsi[l2.i] > rsi[l1.i] + 5) return { type: 'bullish', a: l1, b: l2 };
  return null;
}

/* ---------- 文章 ---------- */
export function analyze(bars, ind, fmt = (v) => v.toFixed(2)) {
  const n = bars.length - 1;
  if (n < 80 || !ind) return null;
  const c = ind.c[n], m5 = ind.ma5[n], m20 = ind.ma20[n], m60 = ind.ma60[n];
  const lv = keyLevels(bars, ind);
  const sections = [];
  // 標記：U 偏多（紅）、D 偏空（綠）、W 警示（橘）、B 重點數字（粗體）。內容都是程式算出的數字與固定字串，不含外部輸入
  const U = (s) => `<em class="t-up">${s}</em>`;
  const D = (s) => `<em class="t-down">${s}</em>`;
  const W = (s) => `<em class="t-warn">${s}</em>`;
  const B = (s) => `<b>${s}</b>`;
  const push = (key, title, html, score) => sections.push({
    key, title, html, text: html.replace(/<[^>]+>/g, ''),
    tone: score > 0 ? 'bull' : score < 0 ? 'bear' : 'neutral',
  });
  const levelText = (l) => `${B(fmt(l.price))}（${l.kind === 'ma' ? l.name : l.touches > 1 ? `前波高低點，觸及 ${l.touches} 次` : '前波高低點'}）`;

  // 趨勢
  {
    let score = 0;
    // 直接列出站上、跌破哪幾條，避免「站上 2 條均線（5、20、60 日）」被誤讀成三條都站上
    const ma = [[5, m5], [20, m20], [60, m60]];
    const up = ma.filter(([, m]) => c > m).map(([d]) => d), dn = ma.filter(([, m]) => c <= m).map(([d]) => d);
    const maPos = [up.length && `站上 ${B(up.join('、'))} 日均線`, dn.length && `在 ${B(dn.join('、'))} 日均線之下`].filter(Boolean).join('，');
    const slope20 = (m20 - ind.ma20[n - 5]) / ind.ma20[n - 5];
    let t;
    if (m5 > m20 && m20 > m60) { t = `均線呈${U('多頭排列')}（5 日 > 20 日 > 60 日），中期趨勢向上`; score += 2; }
    else if (m5 < m20 && m20 < m60) { t = `均線呈${D('空頭排列')}（5 日 < 20 日 < 60 日），中期趨勢向下`; score -= 2; }
    else t = '均線糾結、排列不一致，趨勢方向還不明確';
    let s = `收盤 ${B(fmt(c))}，${maPos}；${t}。`;
    const dir = slope20 > 0.002 ? U('上升') : slope20 < -0.002 ? D('下降') : '持平';
    s += `月線（${B(fmt(m20))}）近 5 日${dir} ${absPct(slope20)}`;
    if (c >= m60) s += `，股價在季線（${B(fmt(m60))}）之上。`;
    else { s += `，股價${D('跌破季線')}（${B(fmt(m60))}）。`; score -= 1; }
    const toHigh = c / lv.yearHigh - 1, toLow = c / lv.yearLow - 1;
    s += toHigh > -0.03 ? ` 距一年高點 ${B(fmt(lv.yearHigh))} 只差 ${B(absPct(toHigh))}，處於${W('高檔區')}。`
      : toLow < 0.05 ? ` 距一年低點 ${B(fmt(lv.yearLow))} 只有 ${B(absPct(toLow))}，處於${W('低檔區')}。`
        : ` 距一年高點 ${B(fmt(lv.yearHigh))} 還有 ${absPct(toHigh)}，距一年低點 ${B(fmt(lv.yearLow))} 已上漲 ${absPct(toLow)}。`;
    push('trend', '趨勢', s, score);
  }

  // 動能
  {
    let score = 0;
    const h = ind.macd.hist;
    let shrink = 0, grow = 0;
    for (let i = n; i > n - 5 && fin(h[i - 1]); i--) {
      if (Math.abs(h[i]) < Math.abs(h[i - 1])) { if (grow) break; shrink++; } else { if (shrink) break; grow++; }
    }
    const dif = ind.macd.dif[n], dea = ind.macd.dea[n];
    let s = `MACD 的 DIF ${dif > dea ? U('在 DEA 之上') : D('在 DEA 之下')}、${dif > 0 ? '位於零軸上方' : '位於零軸下方'}`;
    score += dif > dea ? 1 : -1;
    if (shrink >= 2) s += `，柱狀體連續 ${B(shrink)} 天縮小，${W(`${h[n] > 0 ? '上漲' : '下跌'}力道正在減弱`)}`;
    else if (grow >= 2) s += `，柱狀體連續 ${B(grow)} 天放大，${h[n] > 0 ? U('上漲力道增強') : D('下跌力道增強')}`;
    s += '。';
    const r = ind.rsi[n], r5 = ind.rsi[n - 5];
    const rTag = r >= 70 ? `，進入${W('超買區')}` : r <= 30 ? `，進入${W('超賣區')}` : r >= 50 ? `，${U('偏強')}` : `，${D('偏弱')}`;
    s += ` RSI(14) 為 ${B(r.toFixed(1))}${rTag}，較 5 日前${r > r5 + 2 ? '上升' : r < r5 - 2 ? '下降' : '持平'}。`;
    if (r < 70 && r > 30) score += r >= 50 ? 1 : -1;
    const K = ind.kd.K[n], Dv = ind.kd.D[n], pK = ind.kd.K[n - 1], pD = ind.kd.D[n - 1];
    const cross = pK <= pD && K > Dv ? 'golden' : pK >= pD && K < Dv ? 'death' : null;
    const zone = K >= 80 ? '高檔' : K <= 20 ? '低檔' : '中段';
    s += ` KD 位於${zone === '中段' ? zone : W(zone)}（K ${B(K.toFixed(1))}／D ${B(Dv.toFixed(1))}）`;
    s += cross === 'golden' ? `，今天出現${U('黃金交叉')}` : cross === 'death' ? `，今天出現${D('死亡交叉')}` : K > Dv ? '，K 在 D 之上' : '，K 在 D 之下';
    if (cross) score += cross === 'golden' ? 1 : -1;
    if (zone === '高檔' && cross === 'death') s += `，${W('短線常見整理')}`;
    if (zone === '低檔' && cross === 'golden') s += `，${U('短線有反彈跡象')}`;
    s += '。';
    const dv = divergence(bars, ind.rsi);
    if (dv?.type === 'bearish') {
      s += ` 另外出現${D('RSI 頂背離')}：股價波段高點從 ${fmt(dv.a.price)} 墊高到 ${fmt(dv.b.price)}，RSI 卻從 ${ind.rsi[dv.a.i].toFixed(0)} 降到 ${ind.rsi[dv.b.i].toFixed(0)}，代表追價力道沒有跟上。`;
      score -= 1;
    }
    if (dv?.type === 'bullish') {
      s += ` 另外出現${U('RSI 底背離')}：股價波段低點從 ${fmt(dv.a.price)} 降到 ${fmt(dv.b.price)}，RSI 卻從 ${ind.rsi[dv.a.i].toFixed(0)} 升到 ${ind.rsi[dv.b.i].toFixed(0)}，代表賣壓有減輕跡象。`;
      score += 1;
    }
    push('momentum', '動能', s, score);
  }

  // 量價
  {
    let score = 0;
    let upV = 0, downV = 0, upD = 0, downD = 0;
    for (let i = n - 9; i <= n; i++) {
      if (bars[i].close >= bars[i - 1].close) { upV += bars[i].volume; upD++; } else { downV += bars[i].volume; downD++; }
    }
    const vr = ind.v[n] / ind.vma20[n];
    let s = `近 10 個交易日上漲 ${B(upD)} 天、下跌 ${B(downD)} 天`;
    if (upD && downD) {
      const ratio = (upV / upD) / (downV / downD);
      s += `，上漲日的平均成交量是下跌日的 ${B(ratio.toFixed(1))} 倍`;
      if (ratio >= 1.2) { s += `，${U('買盤較積極，量價配合')}`; score += 1; }
      else if (ratio <= 0.8) { s += `，${D('下跌時量比較大，賣壓較重')}`; score -= 1; }
      else s += '，買賣力道相當';
    }
    s += `。今日成交量為 20 日均量的 ${B(fin(vr) ? vr.toFixed(1) : '—')} 倍`;
    const chg = c / ind.c[n - 1] - 1;
    if (vr >= 1.5) {
      s += chg >= 0 ? `，${U('價漲量增')}` : `，${D('價跌量增')}，要留意賣壓`;
      score += chg >= 0 ? 1 : -1;
    } else if (vr <= 0.6) s += `，${W('量能明顯萎縮')}，觀望氣氛濃`;
    s += '。';
    push('volume', '量價', s, score);
  }

  // 波動（只描述，不計多空）
  {
    const bw = (i) => (ind.bb.up[i] - ind.bb.dn[i]) / ind.bb.mid[i];
    const bws = []; for (let i = Math.max(20, n - 120); i <= n; i++) bws.push(bw(i));
    const p = percentileRank(bws, bw(n));
    const pos = (c - ind.bb.dn[n]) / (ind.bb.up[n] - ind.bb.dn[n]);
    let s = `布林通道寬度 ${B(absPct(bw(n)))}，在近半年屬於${p <= 0.2 ? W('偏窄') : p >= 0.8 ? W('偏寬') : '中等'}的水準（第 ${Math.round(p * 100)} 百分位）`;
    if (p <= 0.2) s += `，${W('波動收斂，通常醞釀較大的方向性變動')}`;
    if (p >= 0.8) s += '，波動放大';
    s += `。股價位於通道 ${B(`${Math.round(pos * 100)}%`)} 的位置`;
    if (pos >= 1) s += `，${U('已突破上軌')} ${B(fmt(ind.bb.up[n]))}`;
    else if (pos <= 0) s += `，${D('已跌破下軌')} ${B(fmt(ind.bb.dn[n]))}`;
    else if (pos >= 0.8) s += `，${W('接近上軌')} ${B(fmt(ind.bb.up[n]))}`;
    else if (pos <= 0.2) s += `，${W('接近下軌')} ${B(fmt(ind.bb.dn[n]))}`;
    s += '。';
    push('volatility', '波動', s, 0);
  }

  // 關鍵價位
  {
    const r1 = lv.resistances[0], s1 = lv.supports[0];
    let s = r1
      ? `上方${D('壓力')} ${lv.resistances.map(levelText).join('、')}，最近一道距現價 ${B(absPct(r1.price / c - 1))}。`
      : `股價已在近半年波段高點之上，${U('上方沒有明顯的前波壓力')}，一年高點為 ${B(fmt(lv.yearHigh))}。`;
    s += s1
      ? ` 下方${U('支撐')} ${lv.supports.map(levelText).join('、')}，最近一道距現價 ${B(absPct(1 - s1.price / c))}。`
      : ` ${D('下方沒有明顯的前波支撐')}。`;
    push('levels', '關鍵價位', s, 0);
  }

  // 觀察重點（條件句，不下結論）
  {
    const r1 = lv.resistances.find((l) => l.kind === 'pivot') ?? lv.resistances[0];
    const s1 = lv.supports[0];
    const parts = [];
    if (r1) parts.push(`若收盤${U(`站上 ${B(fmt(r1.price))}`)} 且成交量放大，代表突破${r1.kind === 'ma' ? r1.name : '前波壓力'}`);
    if (s1) parts.push(`若${D(`跌破 ${B(fmt(s1.price))}`)}${s1.kind === 'ma' ? `（${s1.name}）` : ''}，短線結構轉弱，下一道支撐在 ${lv.supports[1] ? B(fmt(lv.supports[1].price)) : '更低的位置'}`);
    if (ind.rsi[n] >= 70 || ind.kd.K[n] >= 80) parts.push(`${W('指標在高檔')}，短線拉回整理的機會較高，可留意是否守住月線`);
    if (ind.rsi[n] <= 30 || ind.kd.K[n] <= 20) parts.push(`${W('指標在低檔')}，可留意是否出現止跌的長下影線或量縮`);
    push('watch', '觀察重點', parts.length ? parts.join('；') + '。' : '目前沒有明確的突破或跌破價位可供觀察。', 0);
  }

  return { levels: lv, sections };
}
