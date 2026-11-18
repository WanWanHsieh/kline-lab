// 簡單的 token bucket 限流（不用外部套件）。
// 每個 key（通常是 IP）有一個桶子：容量 capacity、每秒補 refillPerSec 個 token；
// 每次請求依成本扣 token，不夠就拒絕並回報要等幾秒。
// Map 有上限（maxKeys，超過時淘汰最久沒活動的），也提供 sweep() 定期清掉已經補滿的桶子，避免記憶體無限成長。

export function createLimiter({ capacity, refillPerSec, maxKeys = 10000, now = Date.now }) {
  const buckets = new Map(); // key -> { tokens, t }；Map 依「最近活動」排序（每次使用都重新插入到最後）

  function refill(b, t) {
    b.tokens = Math.min(capacity, b.tokens + ((t - b.t) / 1000) * refillPerSec);
    b.t = t;
  }

  function take(key, cost = 1) {
    const t = now();
    const need = Math.min(Math.max(cost, 0), capacity);
    let b = buckets.get(key);
    if (b) {
      buckets.delete(key);
      refill(b, t);
    } else {
      b = { tokens: capacity, t };
    }
    buckets.set(key, b);
    while (buckets.size > maxKeys) buckets.delete(buckets.keys().next().value);
    if (b.tokens >= need) {
      b.tokens -= need;
      return { ok: true, retryAfter: 0 };
    }
    return { ok: false, retryAfter: Math.max(1, Math.ceil((need - b.tokens) / refillPerSec)) };
  }

  function sweep() {
    const t = now();
    for (const [k, b] of buckets) {
      refill(b, t);
      if (b.tokens >= capacity) buckets.delete(k);
    }
  }

  return { take, sweep, size: () => buckets.size };
}

// 取得用戶端 IP：Render 在前面有反向代理，真正的來源在 x-forwarded-for 第一個值；沒有就用連線位址
export function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (xff && xff.length <= 64 && /^[0-9a-fA-F:.]+$/.test(xff)) return xff;
  return req.socket?.remoteAddress || 'unknown';
}

// ---------- 站台用的限流參數與各 API 成本 ----------
// 每 IP：容量 240、每秒補 4。自選股 100 檔盤中每 5 秒 poll（/api/quote 每批最多 40 檔，分 3 批，成本 3+3+2=8）
// 約每秒 1.6 點，遠低於補充速度 4，留餘裕給共用 NAT 的多人。
export const IP_LIMIT = { capacity: 240, refillPerSec: 4, maxKeys: 10000 };
// 全站總桶子：只在真正異常（例如灌流量）時才會觸發，正常使用（幾十人同時盤中 poll）遠低於這個量
export const GLOBAL_LIMIT = { capacity: 6000, refillPerSec: 100, maxKeys: 1 };

const symbolCount = (p, max) => Math.min(max, (p.get('symbols') || '').split(',').filter((x) => x.trim()).length);
// ip：每 IP 桶子的成本；global：全站桶子的成本。
// /api/quote 有 cached() 合併同代號的上游呼叫，全站只計 1；/api/overview 計 ip 成本的一半。
const COSTS = {
  '/api/quote': (p) => ({ ip: 1 + Math.ceil(symbolCount(p, 40) / 20), global: 1 }), // ip 1~3
  '/api/overview': (p) => { const ip = 2 + Math.ceil(symbolCount(p, 100) / 5); return { ip, global: Math.ceil(ip / 2) }; }, // ip 2~22
};
export const apiCost = (pathname, params) => (COSTS[pathname] ? COSTS[pathname](params) : { ip: 1, global: 1 });
