# K線研究室（stock-analyzer）

## 用途與對象
- 免費的台股／美股研究網站：即時報價、K 線與技術指標、籌碼、財報、新聞集中在同一頁。
- 網址：https://kline-lab.onrender.com
- 對象：一般台股投資人；網站只陳述資料，不提供買賣建議。
- 完整功能與 API 清單見 README.md。

## 架構與檔案位置
- 無框架 Node.js（ESM，Node >= 22），依賴只有 `@anthropic-ai/sdk`、`zod`。
- `server.js`：HTTP server、路由表、靜態檔、限流、安全標頭（含 CSP）、大檔串流。
- `lib/`：資料來源與功能模組（各模組皆有測試涵蓋，不一定同名）。
  - `sources.js`：報價、K 線等主要資料來源（證交所、櫃買、Yahoo、FinMind 等）。
  - `market.js`：大盤籌碼、成交金額、三大法人。
  - `fundamentals.js`、`profile.js`、`etf.js`、`events.js`：財報、公司簡介、ETF、法說會與除權息。
  - `news.js`：個股新聞與利多／利空判讀（Claude 或關鍵字規則）。
  - `marketnews.js`：市場要聞。
  - `hot.js`、`sector.js`、`overview.js`、`daytrade.js`：市場熱點、類股、總覽、當沖指標。
  - `revrank.js`：月營收排行與「最新公布」追蹤。
  - `safefetch.js`：SSRF 防護的外部抓取（`safeGetText`）。
  - `ratelimit.js`：依客戶端 IP 限流。
  - `claudebudget.js`：全站 Claude 呼叫的每小時／每日上限。
  - `visit.js`：訪客統計。
  - `supakey.js`：Supabase service key 標頭處理。
- `public/`：前端原生 ES modules（`app.js`、`ta.js`、`indicators.js` 等）、`index.html`、PWA（`sw.js`、`manifest.webmanifest`）。
  - Kronos：`kronos-web.js` + `kronos-worker.js`，在瀏覽器以 onnxruntime-web 跑 ONNX 模型。
  - 預測結果在 `public/data/`（由 Actions 產生）。
- `supabase/*.sql`：資料表、RLS、函式（`schema.sql`、`prefs.sql`、`notes.sql`、`revenue_seen.sql`、`visits.sql`、`2026-11-lock-to-service-role.sql`）。
- `kronos/`：每日預測 Python（`predict.py`）與輸入產生（`build-input.mjs`、`symbols.json`）。
- `test/`：`node:test` 測試；`testutil/server.js`：測試用伺服器啟動器。
- `.github/workflows/`：`test.yml`（CI）、`kronos.yml`（每日預測）、`keepalive.yml`（平日台北約 06:00–23:00 喚醒 Render：每天觸發 4 段、每段在 job 內每 5 分鐘 ping 一次，不靠高頻排程，因為 GitHub 會略過）。

## 指令
- `npm test`：`node --test`，需 Node 22。
- `npm start`：`node server.js`；`npm run dev`：`node --watch server.js`（連接埠讀 `PORT`）。

## 部署
- 流程：PR 合併進 GitHub `main` → Render 自動部署（`render.yaml` 以 Blueprint 管理）。
- Render 健康檢查：`/healthz`。
- Kronos 每日預測：`kronos.yml` 排程（週一到五台北 18:30），結果推回 main 觸發部署。
- 環境變數（全部在 Render 後台設定，`sync: false`；沒設定時對應功能停用或降級）：
  - 祕密：`ANTHROPIC_API_KEY`、`SUPABASE_SERVICE_KEY`、`FINMIND_TOKEN`。
  - 非祕密但仍不寫進版控：`SUPABASE_URL`、`SUPABASE_ANON_KEY`（會下發給前端，anon key 靠 RLS 保護）。
  - 選填：`CLAUDE_MAX_PER_HOUR`（預設 60）、`CLAUDE_MAX_PER_DAY`（預設 500），設 0 關閉 AI 判讀。
- 祕密絕不進版控、不進前端、不寫進文件或日誌。

## 開發規範與已確立的決定
- 流程
  - 一律分支 + PR；合併前 CI（`test.yml`）要過。
  - commit 與 PR 不加 AI 署名（`Co-Authored-By` 等）。
- 測試
  - 不得連外部網路。
  - 需要伺服器時用 `testutil/server.js`（隨機空閒埠，避開 5190）。
  - 不要在 `public/` 建暫存檔。
- 安全
  - 外部第三方決定的網址一律用 `lib/safefetch.js` 的 `safeGetText`（SSRF 防護）。
  - 使用者輸入查表白名單用 `Object.hasOwn`。
  - 前端外部連結經 `safeUrl`、HTML 經 `esc`。
  - CSP 在 `server.js`；新增外部資源要同步更新 CSP；CDN script 要有 SRI。
- 客戶端 IP
  - 只信 `cf-connecting-ip` / `true-client-ip`（Render 前有 Cloudflare）。
  - `X-Forwarded-For` 已實測可偽造，不要用。
- Supabase
  - 寫入用的 security definer 函式（`mark_revenue_seen`、`record_visit`）只 grant 給 `service_role`。
  - 後端用 `SUPABASE_SERVICE_KEY` 呼叫；新版 `sb_secret_` key 只放 `apikey` 標頭（見 `lib/supakey.js`）。
  - 其他使用者資料表靠 RLS。
  - SQL 變更：先部署程式，再到 Supabase 執行；並附回滾 SQL。
- Claude API
  - 新聞判讀用 `claude-sonnet-5-5`。
  - 全站有每小時／每日呼叫上限（`lib/claudebudget.js`，單一程序記憶體計數，重啟歸零）。
  - 降級結果（關鍵字規則）用短 TTL 快取。
- 資源
  - Render 免費版 512MB：大檔用串流（`server.js`），快取要有上限。
- 程序生命週期
  - `server.js` 收到 SIGTERM／SIGINT 會優雅關閉：停止接新連線、處理完進行中請求，逾時（約 10 秒）強制結束。
  - `uncaughtException` 會記 log，走同一套關閉流程後以 exit 1 結束，交由 Render 重啟。
  - 所有回應帶 HSTS（`Strict-Transport-Security`）。

## 怎樣算完成
- `npm test` 全過。
- reviewer 審過。
- CI 綠燈。
- 合併部署後在正式站確認：Render Logs 無錯誤、相關功能實際可用。

## 已知未做（低優先）
- 需要上游資料的約 25 條路由缺測試（需重構 `server.js` 才能注入假上游）。
- RSI／KD 遇到 NaN，後續整條線會變 NaN。
- Claude 用量達上限時，前端沒有提示。
