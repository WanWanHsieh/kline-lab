-- 把 mark_revenue_seen 與 record_visit 收緊成只有 service_role 能執行（anon／authenticated 不再能呼叫）。
-- 給「已經用舊版 SQL 建好」的正式庫單獨執行；在 SQL Editor 貼上整段，可重複執行。
--
-- 執行順序（務必照做）：
--   1. 先部署新版程式（後端新增 /api/visit，前端改打它；月營收改用 service key）。
--   2. 在 Render 設定環境變數 SUPABASE_SERVICE_KEY（Supabase → Project Settings → API Keys → Secret keys 的 sb_secret_...，建議；
--      舊版 legacy service_role key 也可用，但 Supabase 預計 2027 年初停用）。
--   3. 確認網站正常後，才執行本檔。
-- 確認 service key 有效（執行本檔前務必做）：
--   a. Render Logs 沒有「record_visit 失敗」或「mark_revenue_seen 失敗」的訊息，也沒有「SUPABASE_SERVICE_KEY 未設定」。
--   b. 開幾次網站後，到 SQL Editor 查最新訪客紀錄，確認 last_seen 是剛剛的時間（由新版程式寫入）：
--        select day, visitor, last_seen from public.site_visits order by last_seen desc limit 5;
-- 若順序顛倒：舊版程式還在用 anon 呼叫，會被拒絕 -> 月營收「最新公布」追蹤失效、訪客統計中斷（網站其他功能不受影響）。
--
-- 回滾（重新開放給 anon、authenticated；只在需要退回舊版程式時執行）：
--   grant execute on function public.mark_revenue_seen(text, text[]) to anon, authenticated;
--   grant execute on function public.record_visit(uuid) to anon, authenticated;

revoke execute on function public.mark_revenue_seen(text, text[]) from public, anon, authenticated;
grant execute on function public.mark_revenue_seen(text, text[]) to service_role;

revoke execute on function public.record_visit(uuid) from public, anon, authenticated;
grant execute on function public.record_visit(uuid) to service_role;
