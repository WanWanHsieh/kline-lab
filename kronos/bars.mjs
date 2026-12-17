// 台股收盤後才算數：排程常延遲到盤中才執行，這時日 K 的最後一根是今天還沒收完的盤中價，
// 拿來當「收盤」會讓預測起點與對答案用的實際收盤都不對。台北時間 14:30 以前，去掉今天那根。
export function dropUnfinished(bars, now = Date.now()) {
  const tp = new Date(now + 8 * 3600 * 1000);
  const today = tp.toISOString().slice(0, 10);
  const closed = tp.getUTCHours() * 60 + tp.getUTCMinutes() >= 14 * 60 + 30;
  return !closed && bars.at(-1)?.time === today ? bars.slice(0, -1) : bars;
}
