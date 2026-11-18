// 後端專用的 Supabase service_role key。絕不可傳給前端、寫進任何回應或 log。
// 沒設定時回 null，呼叫端就不去打 Supabase；第一次發現沒設定時 console.warn 一次。
let warned = false;
// 呼叫 Supabase 的 REST／RPC 時要帶的認證標頭。
// 新版 publishable／secret key（sb_ 開頭）不是 JWT：官方文件說要放在 apikey 標頭，「not on Authorization: Bearer」；
// 放進 Bearer 會被當成 JWT 驗證而失敗。舊版 legacy key（JWT，例如 eyJ 開頭）仍需要 apikey 加 Bearer 兩者都帶。
export function supabaseAuthHeaders(key) {
  if (String(key).startsWith('sb_')) return { apikey: key };
  return { apikey: key, Authorization: `Bearer ${key}` };
}

export function serviceCreds() {
  const url = (process.env.SUPABASE_URL || '').trim(), key = (process.env.SUPABASE_SERVICE_KEY || '').trim(); // 貼上時常夾帶空白或換行
  if (!url) return null; // 沒啟用 Supabase 就不用警告
  if (!key) {
    if (!warned) { warned = true; console.warn('SUPABASE_SERVICE_KEY 未設定：月營收「最新公布」追蹤與訪客統計已停用'); }
    return null;
  }
  return { url, key };
}
