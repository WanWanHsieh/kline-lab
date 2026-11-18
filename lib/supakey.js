// 後端專用的 Supabase service_role key。絕不可傳給前端、寫進任何回應或 log。
// 沒設定時回 null，呼叫端就不去打 Supabase；第一次發現沒設定時 console.warn 一次。
let warned = false;
export function serviceCreds() {
  const url = (process.env.SUPABASE_URL || '').trim(), key = (process.env.SUPABASE_SERVICE_KEY || '').trim(); // 貼上時常夾帶空白或換行
  if (!url) return null; // 沒啟用 Supabase 就不用警告
  if (!key) {
    if (!warned) { warned = true; console.warn('SUPABASE_SERVICE_KEY 未設定：月營收「最新公布」追蹤與訪客統計已停用'); }
    return null;
  }
  return { url, key };
}
