// 放大圖的當日 5 分 K 快取：同一個 key 在 ttl 內不重抓，沒資料或失敗也一樣。
// onLoaded 會重畫放大圖、再次呼叫 get；失敗時若不等 ttl，就會變成不停重抓，直到被限流。
export function createCandleCache(api, { ttl = 60000, now = Date.now } = {}) {
  const cache = new Map(); // key -> { list, at, busy, failed }

  // 回傳 { list, state }：list 是目前有的 K 棒（可能是空陣列）；state 為 ok／loading／error／empty。
  // 需要更新時在背景抓，抓完呼叫 onLoaded(keepView)：只有「第一次拿到 K 棒」是 false（要重新調整縮放），其他都保留使用者的縮放
  return function get(key, onLoaded) {
    let c = cache.get(key);
    if (!c || (!c.busy && now() - c.at >= ttl)) {
      const old = c?.list ?? [];
      c = { list: old, at: c?.at ?? 0, busy: true, failed: false };
      cache.set(key, c);
      api(`/api/index-candles?key=${encodeURIComponent(key)}`)
        .then((r) => ({ list: r?.candles || [], failed: false }), () => ({ list: old, failed: true })) // 失敗時保留舊資料
        .then((next) => {
          cache.set(key, { ...next, at: now(), busy: false });
          onLoaded(old.length > 0 || !next.list.length);
        });
    }
    return { list: c.list, state: c.list.length ? 'ok' : c.busy ? 'loading' : c.failed ? 'error' : 'empty' };
  };
}

// 放大圖沒有 K 棒可畫、先顯示走勢線時的說明
export const CANDLE_NOTES = {
  ok: '',
  loading: 'K 線載入中，先顯示走勢。',
  error: 'K 線載入失敗，稍後會自動重試，先顯示走勢。',
  empty: 'K 線暫時沒有資料，先顯示走勢。',
};
