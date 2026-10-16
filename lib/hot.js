// 市場熱點：熱門類股（證交所類股指數）與熱門議題（網站整理的主題股名單）近 5／20 日的漲跌，
// 附各組裡漲幅較大的股票與相關新聞。只是依漲跌排序的資料整理，不是推薦。

import { cached, getJSON, HttpError, fetchHistory, twStockList, misQuotes, normalizeMis, fetchTwQuotes } from './sources.js';
import { indexDay, sectorIndexName } from './sector.js';
import { cnyesNews } from './news.js';

const H24 = 24 * 3600 * 1000;
const num = (x) => { const v = parseFloat(String(x ?? '').replace(/,/g, '')); return Number.isFinite(v) ? v : null; };

// 議題（概念股）名單：只列各議題常被提到的代表股，可能不完整；代號查不到的會自動略過
export const THEMES = [
  { name: 'AI 伺服器', kw: '伺服器', codes: ['2382', '3231', '6669', '2317', '2356', '3706'] },
  { name: '散熱', kw: '散熱', codes: ['3017', '3324', '3653', '2421', '6230', '8996'] },
  { name: '記憶體', kw: '記憶體', codes: ['2408', '2344', '2337', '8299', '3260', '4967'] },
  { name: '矽光子／CPO', kw: '矽光子', codes: ['3363', '3450', '4979', '3081', '4977', '6442'] },
  { name: '先進封裝／CoWoS', kw: 'CoWoS', codes: ['3131', '6187', '3583', '6640', '3711'] },
  { name: 'PCB／CCL', kw: 'PCB', codes: ['2383', '6274', '6213', '3037', '8046', '2368'] },
  { name: '矽晶圓', kw: '矽晶圓', codes: ['6488', '5483', '3532', '6182'] },
  { name: '被動元件', kw: '被動元件', codes: ['2327', '2492', '3026', '6173'] },
  { name: '重電', kw: '重電', codes: ['1519', '1503', '1513', '1514', '1504'] },
  { name: '機器人', kw: '機器人', codes: ['2049', '1590', '4583', '2359', '8374'] },
  { name: '航運', kw: '航運', codes: ['2603', '2609', '2615', '2606', '2637'] },
  { name: '塑化', kw: '塑化', codes: ['1301', '1303', '1326', '6505', '1314', '1312'] },
  { name: '金融', kw: '金控', codes: ['2881', '2882', '2891', '2886', '2884'] },
];

// 某一天上市＋上櫃所有股票的收盤與成交量（張）
export function parseTwseAll(j) {
  const t = (j?.tables || []).find((x) => (x.fields || []).includes('證券代號') && (x.fields || []).includes('收盤價'));
  if (!t) return [];
  const f = (k) => t.fields.indexOf(k);
  const [c, n, v, cl] = [f('證券代號'), f('證券名稱'), f('成交股數'), f('收盤價')];
  return t.data.map((r) => ({ code: String(r[c]).trim(), name: String(r[n]).trim(), close: num(r[cl]), vol: num(r[v]) == null ? null : num(r[v]) / 1000 }));
}
export function parseTpexAll(j) {
  const t = j?.tables?.[0];
  if (!t?.fields) return [];
  const f = (re) => t.fields.findIndex((x) => re.test(String(x)));
  const [c, n, cl, v] = [f(/^代號/), f(/^名稱/), f(/^收盤/), f(/成交股數/)];
  return (t.data || []).map((r) => ({ code: String(r[c]).trim(), name: String(r[n]).trim(), close: num(r[cl]), vol: num(r[v]) == null ? null : num(r[v]) / 1000 }));
}
function allDay(date) {
  const d8 = date.replace(/-/g, ''), slash = date.replace(/-/g, '/');
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10) === date;
  return cached(`all:${d8}`, today ? 10 * 60 * 1000 : H24, async () => {
    const [a, b] = await Promise.all([
      getJSON(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${d8}&type=ALLBUT0999&response=json`, { timeout: 15000 }).then(parseTwseAll),
      getJSON(`https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=${encodeURIComponent(slash)}&type=EW&response=json`, { timeout: 15000 }).then(parseTpexAll).catch(() => []),
    ]);
    const m = new Map();
    for (const r of [...a, ...b]) if (r.code && Number.isFinite(r.close) && r.close > 0) m.set(r.code, r);
    if (m.size < 500) throw new HttpError(502, '當日收盤資料不完整');
    return m;
  });
}

const ret = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b ? a / b - 1 : null);

// 由個股的三天收盤算出漲跌；成交量太小（不到 300 張）的不列入，避免冷門股把排名拉歪
export function memberRows(codes, d0, d5, d20, minVol = 300) {
  return codes.map((code) => {
    const a = d0.get(code);
    if (!a) return null;
    return { code, name: a.name, close: a.close, vol: a.vol, r5: ret(a.close, d5.get(code)?.close), r20: ret(a.close, d20.get(code)?.close) };
  }).filter((x) => x && Number.isFinite(x.r20) && (x.vol ?? 0) >= minVol);
}
const avg = (list) => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);

// 鉅亨網關鍵字新聞（最近 14 天，最多 3 則）。搜尋會比對內文，只留標題真的有關鍵字的；標題裡的 <mark> 標記拿掉
const plain = (t) => String(t).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim();
async function keywordNews(q) {
  return cached(`hotnews:${q}`, 30 * 60 * 1000, async () => {
    const j = await getJSON(`https://ess.api.cnyes.com/ess/api/v1/news/keyword?q=${encodeURIComponent(q)}&limit=10&page=1`, { timeout: 10000 });
    const since = Date.now() / 1000 - 14 * 86400;
    return (j?.data?.items ?? [])
      .map((x) => ({ ...x, title: plain(x.title ?? '') }))
      .filter((x) => x.title && x.publishAt >= since && !/^(盤中速報|鉅亨速報)/.test(x.title) && x.title.toLowerCase().includes(q.toLowerCase()))
      .slice(0, 3)
      .map((x) => ({ title: x.title, link: `https://news.cnyes.com/news/id/${x.newsId}`, date: new Date(x.publishAt * 1000).toISOString() }));
  });
}

export function fetchHot() {
  return cached('hot', 30 * 60 * 1000, async () => {
    // 交易日：用加權指數的日 K，從最新往回找有完整收盤資料的那天
    const bars = (await fetchHistory('^TWII', '6mo')).bars;
    const dates = bars.map((b) => b.time).reverse();
    let i0 = 0, idx0, all0;
    for (; i0 < 3; i0++) {
      try { [idx0, all0] = await Promise.all([indexDay(dates[i0]), allDay(dates[i0])]); break; } catch { /* 當天還沒公布，往前一天 */ }
    }
    if (!idx0) throw new HttpError(502, '證交所收盤資料暫時抓不到');
    const d5 = dates[i0 + 5], d20 = dates[i0 + 20];
    const [idx5, idx20, all5, all20] = await Promise.all([indexDay(d5), indexDay(d20), allDay(d5), allDay(d20)]);
    const MARKET = '發行量加權股價指數';
    const market = { r5: ret(idx0.get(MARKET), idx5.get(MARKET)), r20: ret(idx0.get(MARKET), idx20.get(MARKET)) };

    // 類股：證交所類股指數（排除兩倍、反向等衍生指數）；成分股用 FinMind 產業分類對應（含上櫃同產業）
    const list = await twStockList().catch(() => []);
    const bySector = new Map();
    for (const s of list) {
      if (s.isEtf) continue;
      const pick = sectorIndexName(s.industries || [], idx0);
      if (!pick) continue;
      if (!bySector.has(pick.index)) bySector.set(pick.index, []);
      bySector.get(pick.index).push(s.symbol);
    }
    const sectors = [...idx0.keys()]
      .filter((k) => /類指數$/.test(k) && !/兩倍|反向|報酬|電子工業|化學生技醫療|水泥窯製|塑膠化工|其他類/.test(k))
      .map((k) => {
        const members = memberRows(bySector.get(k) ?? [], all0, all5, all20).sort((a, b) => b.r20 - a.r20);
        return { name: k.replace('類指數', ''), r5: ret(idx0.get(k), idx5.get(k)), r20: ret(idx0.get(k), idx20.get(k)), count: members.length, top: members.slice(0, 6) };
      })
      .filter((s) => Number.isFinite(s.r20));

    // 議題：成分股等權平均
    const themes = THEMES.map((t) => {
      const members = memberRows(t.codes, all0, all5, all20, 0).sort((a, b) => b.r20 - a.r20);
      return { name: t.name, kw: t.kw, r5: avg(members.map((m) => m.r5).filter(Number.isFinite)), r20: avg(members.map((m) => m.r20)), count: members.length, top: members };
    }).filter((t) => t.count);

    // 新聞：近 20 日漲最多的前 3 個類股與前 3 個議題
    const hotSectors = [...sectors].sort((a, b) => b.r20 - a.r20).slice(0, 3);
    const hotThemes = [...themes].sort((a, b) => b.r20 - a.r20).slice(0, 3);
    // 類股：用「這個類股近 20 日漲最多的股票」在鉅亨網依代號標記的個股新聞（比用類股名稱搜尋準）
    await Promise.all([
      ...hotSectors.map(async (s) => {
        const lead = s.top[0];
        if (!lead) { s.news = []; return; }
        const name = lead.name.replace(/[*＊]$/, '');
        s.newsKw = name;
        const items = await cnyesNews(lead.code, [name, lead.code]).catch(() => []);
        s.news = items.filter((n) => !/^(盤中速報|鉅亨速報)/.test(n.title)).slice(0, 3).map(({ title, link, date }) => ({ title, link, date }));
      }),
      ...hotThemes.map(async (t) => { t.news = await keywordNews(t.kw).catch(() => []); }),
    ]);
    return { asOf: dates[i0], from5: d5, from20: d20, market, sectors, themes, fetchedAt: Date.now() };
  });
}

// ---------- 今日（盤中即時） ----------
// 類股指數用證交所即時報價（t01～t31），議題與各類股的代表股用個股即時報價；每分鐘更新一次
export function fetchHotToday() {
  return cached('hot:today', 60 * 1000, async () => {
    // 盤後資料（證交所網站）抓不到時，今日排行照樣用即時資料算，只是類股沒有代表股
    const base = await fetchHot().catch(() => null);
    const idxCodes = ['tse_t00.tw', ...Array.from({ length: 31 }, (_, i) => `tse_t${String(i + 1).padStart(2, '0')}.tw`)];
    const idx = (await misQuotes(idxCodes)).map((m) => normalizeMis(m)).filter((q) => Number.isFinite(q.changePct));
    const mk = idx.find((q) => q.code === 't00');
    const sectorR1 = new Map(idx.filter((q) => q.code !== 't00').map((q) => [String(q.name).replace('類指數', ''), q.changePct]));
    const codes = [...new Set([...(base?.sectors ?? []).flatMap((s) => s.top.map((m) => m.code)), ...THEMES.flatMap((t) => t.codes)])];
    const quotes = await fetchTwQuotes(codes).catch(() => new Map());
    const q1 = Object.fromEntries([...quotes].filter(([, q]) => Number.isFinite(q.changePct)).map(([c, q]) => [c, { price: q.price, r1: q.changePct, name: q.name }]));
    const themes = THEMES.map((t) => {
      const rs = t.codes.map((c) => q1[c]?.r1).filter(Number.isFinite);
      return { name: t.name, r1: rs.length ? rs.reduce((a, v) => a + v, 0) / rs.length : null };
    });
    return {
      time: mk?.time ?? null, date: mk?.date ?? null, marketState: mk?.marketState ?? null,
      market: mk?.changePct ?? null,
      sectors: Object.fromEntries(sectorR1), themes: Object.fromEntries(themes.map((t) => [t.name, t.r1])), quotes: q1,
      // 盤後資料不可用時，前端用這份名單畫今日排行
      themeCodes: Object.fromEntries(THEMES.map((t) => [t.name, t.codes])), baseError: base ? null : '盤後資料暫時抓不到',
    };
  });
}
