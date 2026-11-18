# K線研究室

[![Tests](https://github.com/WanWanHsieh/kline-lab/actions/workflows/test.yml/badge.svg)](https://github.com/WanWanHsieh/kline-lab/actions/workflows/test.yml)
![Node.js 22](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
[![Live](https://img.shields.io/badge/網站-kline--lab.onrender.com-2563eb)](https://kline-lab.onrender.com)

**免費的台股／美股研究網站：即時報價、K 線與技術指標、籌碼、財報、新聞，集中在同一頁。**
資料來自證交所、櫃買中心、期交所、公開資訊觀測站等十多個公開來源，伺服器整理、快取後再給前端。
整套系統跑在免費方案上（Render、Supabase、GitHub Actions），AI 走勢模擬直接在使用者的瀏覽器裡計算，不花任何 API 費用。

👉 https://kline-lab.onrender.com （免費主機：平日台股交易時段保持運作，其他時間第一次開啟需約 30–60 秒喚醒）

![首頁：大盤、市場要聞、自選股與五檔報價](docs/screenshot.png)
![個股：綜合評語、日 K 與技術訊號](docs/chart.png)

> 網站只陳述資料，不提供買賣建議。

## 技術重點

開發過程中實際遇到的問題與解法整理在 [開發紀錄](docs/dev-log.md)。

| 面向 | 做法 |
| --- | --- |
| 多來源資料整合 | 13 個資料模組（`lib/`）把證交所 MIS、TPEx、TAIFEX、MOPS、FinMind、Yahoo、鉅亨網、Google 新聞的不同格式正規化成同一種結構；主要來源失敗時自動改用備援來源（例如月營收：FinMind → 公開資訊觀測站） |
| 效能 | 伺服器端分層快取（報價 4–5 秒、走勢 20 秒、日 K 10 分鐘、財報 6–12 小時），多人同時開也不會重複打資料來源；文字回應 gzip 壓縮（`app.js` 125 KB → 41 KB），靜態檔用 ETag 做 304 |
| 瀏覽器端 AI | Kronos 時間序列模型轉成 ONNX，用 `onnxruntime-web` 在 Web Worker 裡執行，畫面不卡；另由 GitHub Actions 每個交易日盤後批次計算清單股票並自動部署 |
| 零成本維運 | Render 免費方案 750 小時／月由兩個服務共用，用 GitHub Actions 只在交易時段喚醒（約 130 小時／月）；Supabase 用 RLS 讓每個人只能讀寫自己的自選股 |
| 品質 | 近 200 個 `node:test` 單元／整合測試（資料解析、指標計算、API 伺服器），每次 push 由 GitHub Actions 自動執行 |
| 無框架前端 | 原生 ES Modules + [lightweight-charts](https://github.com/tradingview/lightweight-charts)，不需要打包工具；PWA 可加到手機主畫面 |

## 架構

```mermaid
flowchart LR
  subgraph 使用者瀏覽器
    UI[前端 ES Modules<br/>lightweight-charts]
    W[Web Worker<br/>Kronos ONNX 模型]
  end
  subgraph Render 免費方案
    S[Node.js HTTP 伺服器<br/>路由・快取・gzip]
  end
  subgraph 公開資料來源
    T[證交所 / 櫃買 / 期交所]
    M[公開資訊觀測站 / FinMind]
    Y[Yahoo / 鉅亨網 / Google 新聞]
  end
  DB[(Supabase<br/>登入・自選股・提醒)]
  GA[GitHub Actions<br/>測試・盤後 AI 批次・交易時段喚醒]

  UI -- /api/* --> S
  S --> T & M & Y
  UI -- 登入與同步 --> DB
  UI --> W
  GA -- 預測結果 commit 回 main，Render 自動部署 --> S
```

## 功能

**大盤**
- 加權、櫃買、台指期日／夜盤、小那斯達克期，當日走勢、1 週到 1 年區間，可放大成走勢圖或 K 線（日 K／週 K）並顯示成交量
- 市場要聞（依關鍵字標示偏正面／偏負面，並附上新聞發布後大盤的實際反應）、市場熱點、營收排行、三大法人與成交金額

**個股**
- 即時報價與五檔：盤中每 5 秒更新，切到其他分頁時暫停
- K 線圖：日／週／月 K 與 5／15／60 分 K，MA、布林通道、成交量，副圖 MACD／RSI／KD／相對大盤強弱；標記法說會、除權息、新聞事件，並畫出支撐與壓力
- 技術訊號：每個訊號附上「過去出現相同狀態後 20 個交易日的上漲比例與平均報酬」，和隨機買進的基準比較
- 綜合評語：把技術面、營收、財報、籌碼依固定規則整理成偏多／偏空因素與近期事件
- 當沖指標、技術面解讀文章、ETF 資訊、公司簡介與重大訊息
- 評價與籌碼：本益比／股價淨值比／殖利率歷史百分位、本益比河流圖、三大法人、融資融券
- 基本面：月營收、季報、法說會與會後股價反應；長期體質：股利與填息、現金流、負債比、ROE
- 近期新聞：利多／利空判讀，並標示新聞後當天與隔天的股價反應

**帳號**
- Google 或 Email 登入，自選股（最多 100 檔）、到價提醒與偏好設定跨裝置同步；未登入時存在瀏覽器裡

## 本機執行

需要 Node.js 22 以上。

```bash
npm install
npm start      # http://localhost:5190，PORT=8080 npm start 可換埠號
npm run dev    # 改檔後自動重啟
npm test       # 執行全部測試
```

| 環境變數 | 用途 | 必要 |
| --- | --- | --- |
| `SUPABASE_URL`、`SUPABASE_ANON_KEY` | 登入與雲端自選股；沒設定時不顯示登入按鈕 | 否 |
| `SUPABASE_SERVICE_KEY` | Supabase 的 service_role key，只給後端用（月營收「最新公布」追蹤、訪客統計）；沒設定時這兩項停用。**祕密**，只放 Render 環境變數，絕不放前端或版控 | 否 |
| `FINMIND_TOKEN` | FinMind 免費帳號 token，提高月營收／季報的請求上限 | 否 |
| `ANTHROPIC_API_KEY` | 用 Claude 判讀新聞；沒設定時用關鍵字規則（目前網站用這個） | 否 |

## 部署到 Render

專案根目錄的 `render.yaml` 已設定好（新加坡機房、免費方案、健康檢查 `/healthz`）：Render → New → Blueprint → 選這個 repo → Apply。之後推到 `main` 會自動部署。

## 專案結構

```
server.js              HTTP 伺服器：API 路由、快取、gzip、靜態檔
lib/                   各資料來源的抓取與正規化（報價、財報、籌碼、新聞、大盤…）
public/                前端（index.html、app.js 與各區塊模組、Service Worker）
public/indicators.js   技術指標，前端與測試共用
public/models/kronos/  Kronos ONNX 模型
kronos/                盤後批次計算腳本（GitHub Actions 執行）
supabase/              資料表與 RLS 權限 SQL
test/                  node:test 測試
.github/workflows/     CI 測試、Kronos 盤後批次、交易時段喚醒
```

## 主要 API

| 路徑 | 說明 |
| --- | --- |
| `GET /api/quote?symbols=2330,AAPL` | 即時報價，最多 40 檔 |
| `GET /api/history?symbol=2330&range=2y` | 日 K（`6mo`／`1y`／`2y`／`5y`） |
| `GET /api/bars?symbol=2330&interval=15m` | 15／60 分 K、週 K、月 K（`15m`／`60m`／`1wk`／`1mo`） |
| `GET /api/intraday?symbol=2330` | 當日 1 分鐘走勢 |
| `GET /api/index-charts?range=5d` | 大盤走勢（當日、1 週～1 年） |
| `GET /api/index-candles?key=t00` | 大盤當日 5 分 K |
| `GET /api/fundamentals?symbol=2330` | 月營收、季報、法說會 |
| `GET /api/chips?symbol=2330` | 評價百分位、三大法人、融資融券 |
| `GET /api/longterm?symbol=2330` | 股利與填息、現金流、負債比、ROE |
| `GET /api/news?symbol=2330` | 近 14 天新聞與利多／利空判讀 |
| `GET /api/overview?symbols=2330,2317` | 自選股總覽，最多 100 檔 |
| `GET /api/market-news` | 市場要聞 |
| `GET /api/search?q=鴻海` | 搜尋股票 |

完整路由見 `server.js`。

## 注意

- 資料來源都是公開但非官方授權的介面，格式或存取限制可能改變；證交所報價可能有數秒延遲，Yahoo 的資料可能延遲更久。
- 技術指標、統計與 AI 模擬僅供學習與研究，不構成投資建議。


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

## 交易時段不休眠

`.github/workflows/keepalive.yml` 會在週一到週五台北時間 08:00–13:50，每 10 分鐘呼叫一次 `/healthz`，讓 Render 免費方案在台股交易時段不休眠（每月約用 130 小時）。GitHub 排程可能延遲幾分鐘；repo 60 天沒有更新時排程會被自動停用，要到 GitHub 的 Actions 頁面重新啟用。網址改變時記得修改檔案裡的 `SITE_URL`。
