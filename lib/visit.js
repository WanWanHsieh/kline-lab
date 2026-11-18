// 訪客回報：前端 ping /api/visit?v=<uuid>，由伺服器用 service_role key 代為呼叫 Supabase 的 record_visit。
// 統計失敗不該影響頁面，所以不論成功失敗都回 ok。
import { serviceCreds } from './supakey.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s) => typeof s === 'string' && UUID_RE.test(s);

// 同一 IP 同一 uuid 在 ttlMs 內只放行一次。Map 依插入時間排序，所以過期的一定在最前面；有數量上限避免被灌爆記憶體。
export function createDedupe({ ttlMs = 60000, maxKeys = 10000, now = Date.now } = {}) {
  const seen = new Map(); // key -> 到期時間
  return function firstTime(key) {
    const t = now();
    for (const [k, exp] of seen) { if (exp > t) break; seen.delete(k); }
    if (seen.has(key)) return false;
    seen.set(key, t + ttlMs);
    while (seen.size > maxKeys) seen.delete(seen.keys().next().value);
    return true;
  };
}

const dedupe = createDedupe();

export async function recordVisit(ip, visitor) {
  const creds = serviceCreds();
  if (!creds) return;
  if (!dedupe(`${ip}|${visitor.toLowerCase()}`)) return;
  try {
    const r = await fetch(`${creds.url}/rest/v1/rpc/record_visit`, {
      method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { apikey: creds.key, Authorization: `Bearer ${creds.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_visitor: visitor }),
    });
    if (!r.ok) console.error(`record_visit 失敗：HTTP ${r.status}`);
  } catch (e) {
    console.error('record_visit 失敗：', e?.name || 'error'); // 只記錯誤類型，不記 key 或網址
  }
}
