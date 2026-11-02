// Kronos AI 走勢模擬（在使用者的瀏覽器裡計算）：用 onnxruntime-web 執行 8 位元量化的 Kronos-small。
// 流程跟官方 KronosPredictor 一樣：最近 100 根日 K 標準化 → tokenizer 轉成兩層 token →
// 逐根預測下一根（先抽 s1、再依 s1 抽 s2，top-p 0.9）→ 整段 token 轉回 K 線 → 還原價格。
// 模型：https://github.com/shiyu-coder/Kronos（MIT License），檔案在 /models/kronos/。

const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
const MODELS = ['tok_enc', 'dec_s1', 'dec_s2', 'tok_dec'];
const LOOKBACK = 100, TOP_P = 0.9, CLIP = 5;

let ort = null, sessions = null, loading = null;

function loadScript(src) {
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src; s.onload = ok; s.onerror = () => fail(new Error('AI 計算元件下載失敗'));
    document.head.appendChild(s);
  });
}

// 下載模型（顯示進度）；瀏覽器會快取，第二次幾乎不用等
async function fetchModel(name, onBytes) {
  const r = await fetch(`/models/kronos/${name}.onnx`);
  if (!r.ok || !r.body) throw new Error('AI 模型下載失敗');
  const reader = r.body.getReader(), chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); n += value.length; onBytes(value.length);
  }
  const buf = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  return buf;
}

export function loadKronos(onProgress = () => {}) {
  if (sessions) return Promise.resolve();
  loading ??= (async () => {
    if (!window.ort) await loadScript(`${ORT_URL}ort.min.js`);
    ort = window.ort;
    ort.env.wasm.wasmPaths = ORT_URL;
    ort.env.wasm.numThreads = 1; // 網站沒有跨來源隔離，多執行緒無法使用
    const TOTAL = 30e6;
    let got = 0;
    const bufs = [];
    for (const m of MODELS) bufs.push(await fetchModel(m, (b) => { got += b; onProgress('download', Math.min(1, got / TOTAL)); }));
    onProgress('init', 1);
    sessions = {};
    for (let i = 0; i < MODELS.length; i++) sessions[MODELS[i]] = await ort.InferenceSession.create(bufs[i], { executionProviders: ['wasm'] });
  })().catch((e) => { loading = null; throw e; });
  return loading;
}

const ymd = (d) => d.toISOString().slice(0, 10);
// 未來的交易日：只跳過週末（跟每天盤後產生的結果一致）
function businessDays(from, n) {
  const out = [], d = new Date(`${from}T00:00:00Z`);
  while (out.length < n) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() % 6) out.push(ymd(d));
  }
  return out;
}
// 時間特徵：分、時（日 K 都是 0）、星期（週一 = 0）、日、月
const stampOf = (s) => { const d = new Date(`${s}T00:00:00Z`); return [0, 0, (d.getUTCDay() + 6) % 7, d.getUTCDate(), d.getUTCMonth() + 1]; };

// top-p 抽樣：保留機率由高到低累加到 0.9 為止的候選（至少一個），再依機率抽
function sampleTopP(logits, off, V) {
  const idx = Array.from({ length: V }, (_, i) => i).sort((a, b) => logits[off + b] - logits[off + a]);
  const mx = logits[off + idx[0]];
  const p = idx.map((i) => Math.exp(logits[off + i] - mx));
  const sum = p.reduce((a, b) => a + b, 0);
  let cum = 0, k = 0;
  for (; k < V; k++) { if (k > 0 && cum > TOP_P) break; cum += p[k] / sum; }
  let r = Math.random() * p.slice(0, k).reduce((a, b) => a + b, 0);
  for (let i = 0; i < k; i++) { r -= p[i]; if (r <= 0) return idx[i]; }
  return idx[k - 1];
}

const big = (arr) => BigInt64Array.from(arr, (v) => BigInt(v));

// bars：日 K [{time:'YYYY-MM-DD', open, high, low, close, volume}]；回傳格式同 /data/kronos.json 的 items
export async function predictKronos(bars, { days = 10, runs = 20, onProgress = () => {} } = {}) {
  await loadKronos(onProgress);
  const hist = bars.filter((b) => [b.open, b.high, b.low, b.close].every(Number.isFinite)).slice(-LOOKBACK);
  if (hist.length < LOOKBACK) throw new Error(`日 K 不足 ${LOOKBACK} 根，無法模擬`);
  const T0 = hist.length, F = 6, B = runs;

  // 標準化：開高低收、量、金額（量 × 均價），各欄減平均除以標準差，限制在 ±5
  const rows = hist.map((b) => { const v = b.volume || 0; return [b.open, b.high, b.low, b.close, v, v * (b.open + b.high + b.low + b.close) / 4]; });
  const mu = Array(F).fill(0), sd = Array(F).fill(0);
  rows.forEach((r) => r.forEach((v, j) => { mu[j] += v / T0; }));
  rows.forEach((r) => r.forEach((v, j) => { sd[j] += (v - mu[j]) ** 2 / T0; }));
  for (let j = 0; j < F; j++) sd[j] = Math.sqrt(sd[j]);
  const x = new Float32Array(B * T0 * F);
  for (let b = 0; b < B; b++) rows.forEach((r, t) => r.forEach((v, j) => { x[(b * T0 + t) * F + j] = Math.max(-CLIP, Math.min(CLIP, (v - mu[j]) / (sd[j] + 1e-5))); }));

  const S = sessions;
  const enc = await S.tok_enc.run({ x: new ort.Tensor('float32', x, [B, T0, F]) });
  let s1 = Array.from(enc.s1.data, Number), s2 = Array.from(enc.s2.data, Number);
  const dates = businessDays(hist.at(-1).time, days);
  const stamps = [...hist.map((b) => stampOf(b.time)), ...dates.map(stampOf)];

  let T = T0;
  for (let step = 0; step < days; step++) {
    onProgress('predict', step / days);
    await new Promise((r) => setTimeout(r)); // 讓畫面有機會更新進度
    const st = new Float32Array(B * T * 5);
    for (let b = 0; b < B; b++) for (let t = 0; t < T; t++) st.set(stamps[t], (b * T + t) * 5);
    const o1 = await S.dec_s1.run({ s1: new ort.Tensor('int64', big(s1), [B, T]), s2: new ort.Tensor('int64', big(s2), [B, T]), stamp: new ort.Tensor('float32', st, [B, T, 5]) });
    const V1 = o1.logits.dims[1];
    const a = Array.from({ length: B }, (_, b) => sampleTopP(o1.logits.data, b * V1, V1));
    const o2 = await S.dec_s2.run({ ctx: o1.ctx, s1_last: new ort.Tensor('int64', big(a), [B, 1]) });
    const V2 = o2.logits.dims[1];
    const c = Array.from({ length: B }, (_, b) => sampleTopP(o2.logits.data, b * V2, V2));
    const n1 = [], n2 = [];
    for (let b = 0; b < B; b++) { n1.push(...s1.slice(b * T, (b + 1) * T), a[b]); n2.push(...s2.slice(b * T, (b + 1) * T), c[b]); }
    s1 = n1; s2 = n2; T++;
  }
  onProgress('predict', 1);

  // token → 位元（±1/√20），再由 tokenizer 解碼成標準化的 K 線
  const q = new Float32Array(B * T * 20), sc = 1 / Math.sqrt(20);
  for (let i = 0; i < B * T; i++) for (let k = 0; k < 10; k++) {
    q[i * 20 + k] = ((s1[i] >> k) & 1 ? 1 : -1) * sc;
    q[i * 20 + 10 + k] = ((s2[i] >> k) & 1 ? 1 : -1) * sc;
  }
  const z = (await S.tok_dec.run({ q: new ort.Tensor('float32', q, [B, T, 20]) })).z.data;
  const close = (b, t) => z[(b * T + t) * F + 3] * (sd[3] + 1e-5) + mu[3];
  const paths = Array.from({ length: B }, (_, b) => dates.map((_, i) => close(b, T0 + i)));

  const quant = (arr, p) => { const s = [...arr].sort((m, n) => m - n), i = (s.length - 1) * p, lo = Math.floor(i); return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo); };
  const col = (i) => paths.map((p) => p[i]);
  const last = hist.at(-1).close;
  return {
    name: null, asOf: hist.at(-1).time, last, dates, local: true,
    low: dates.map((_, i) => quant(col(i), 0.1)), mid: dates.map((_, i) => quant(col(i), 0.5)), high: dates.map((_, i) => quant(col(i), 0.9)),
    upShare: paths.filter((p) => p.at(-1) > last).length / B,
  };
}
