// Kronos AI 走勢模擬（在使用者的瀏覽器裡計算）：實際運算在背景執行緒 kronos-worker.js，畫面不會卡住。
// 同一個 worker 重複使用，模型只載入一次。

let worker = null;

export function predictKronos(bars, { days = 10, runs = 20, onProgress = () => {} } = {}) {
  worker ??= new Worker('/kronos-worker.js');
  return new Promise((ok, fail) => {
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.stage, m.r);
      else if (m.type === 'done') ok(m.result);
      else fail(new Error(m.message));
    };
    worker.onerror = (e) => { worker = null; fail(new Error(e.message || 'AI 計算元件載入失敗')); };
    worker.postMessage({ bars: bars.map(({ time, open, high, low, close, volume }) => ({ time, open, high, low, close, volume })), days, runs });
  });
}
