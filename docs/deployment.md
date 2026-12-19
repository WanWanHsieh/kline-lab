# 部署與維運設定

回到 [README](../README.md)。

## 登入與雲端自選股（Supabase）

沒設定時，自選股只存在各自的瀏覽器裡、不顯示登入按鈕。設定後可用 Google 或 Email 驗證信登入，每個人的自選股存在 Supabase，換裝置也看得到。

1. 在 [Supabase](https://supabase.com/dashboard) 建立新專案。
2. **SQL Editor** → 貼上 `supabase/schema.sql` 全部內容 → Run。會建立 `watchlists` 資料表與權限（每人只能讀寫自己的資料）。
3. **Authentication → URL Configuration**：
   - Site URL：`https://kline-lab.onrender.com`
   - Redirect URLs 加上：`https://kline-lab.onrender.com/**` 和 `http://localhost:5190/**`
4. **Email 登入**：Authentication → Providers → Email 預設已開啟。Supabase 內建的寄信服務每小時只能寄少量信件，人多時要在 Authentication → SMTP Settings 設定自己的寄信服務。
5. **Google 登入**：
   - 到 [Google Cloud Console](https://console.cloud.google.com/apis/credentials) 建立「OAuth 用戶端 ID」（類型選網頁應用程式）。
   - 「已授權的重新導向 URI」填 `https://<你的專案代號>.supabase.co/auth/v1/callback`。
   - 把用戶端 ID 和密鑰貼到 Supabase 的 Authentication → Providers → Google，並開啟。
6. **Project Settings → API** 複製 Project URL 和 anon public key，到 Render 的 Environment 設定 `SUPABASE_URL`、`SUPABASE_ANON_KEY`。本機測試時用環境變數啟動：`SUPABASE_URL=... SUPABASE_ANON_KEY=... npm start`。

7. **service_role key（後端專用）**：到 Project Settings → API Keys → Secret keys 複製 `sb_secret_...`（建議；不是 anon／publishable key）。舊版 legacy `service_role` key 也可用，但 Supabase 預計 2027 年初停用。只貼到 Render 的 Environment 變數 `SUPABASE_SERVICE_KEY`（`sync: false`，在後台填值）。它能繞過 RLS，**絕不可放前端、commit 或貼在任何公開處**；伺服器也不會把它放進任何 API 回應。
8. **訪客統計與月營收追蹤**（選用）：在 SQL Editor 執行 `supabase/visits.sql`、`supabase/revenue_seen.sql`。兩個函式只開放 service_role 執行。**已經用舊版建過的正式庫**：先部署新版程式並設好 `SUPABASE_SERVICE_KEY`，再單獨執行 `supabase/2026-11-lock-to-service-role.sql` 收緊權限（檔頭有回滾 SQL）。執行前先確認 key 有效：Render Logs 沒有「record_visit 失敗」「mark_revenue_seen 失敗」「SUPABASE_SERVICE_KEY 未設定」的訊息，且在 SQL Editor 執行 `select day, visitor, last_seen from public.site_visits order by last_seen desc limit 5;` 看得到剛剛的新紀錄。

anon key 是設計給瀏覽器公開使用的，資料安全靠資料表的 RLS 權限。用 Email 登入時，請在寄出連結的同一台裝置、同一個瀏覽器打開信中的連結。

## 平日不休眠

`.github/workflows/keepalive.yml` 會在週一到週五台北時間 07:00–23:00，每 5 分鐘呼叫一次 `/healthz`，讓 Render 免費方案在這段時間不休眠（Render 15 分鐘沒人連就會睡）。每月約用 350 小時；整個帳號 750 小時的免費額度由所有免費 web service 共用，超過時全部停到下個月，所以不要改成 24 小時（約 744 小時）。GitHub 排程可能延遲或略過；repo 60 天沒有更新時排程會被自動停用，要到 GitHub 的 Actions 頁面重新啟用。網址改變時記得修改檔案裡的 `SITE_URL`。
