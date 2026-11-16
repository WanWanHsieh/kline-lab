# K線研究室

[![Tests](https://github.com/WanWanHsieh/kline-lab/actions/workflows/test.yml/badge.svg)](https://github.com/WanWanHsieh/kline-lab/actions/workflows/test.yml)

即時股價與技術分析網站。台股報價來自臺灣證券交易所「基本市況報導」（含五檔委買委賣），歷史 K 線、當日走勢與美股等其他市場來自 Yahoo Finance。

需要 Node.js 18 以上。

```bash
npm install
npm start
```

打開 http://localhost:5190 。要換埠號：`PORT=8080 npm start`。開發時用 `npm run dev` 會在改檔後自動重啟。

## 部署到 Render

專案根目錄的 `render.yaml` 已設定好（新加坡機房、免費方案、健康檢查 `/healthz`）。

1. 把專案推到 GitHub
2. Render → New → Blueprint → 選這個 repo → Apply

免費方案閒置 15 分鐘會休眠，下一次開啟約需 30–60 秒喚醒。

## 功能

- 搜尋：輸入代號（2330、00878、AAPL）或中文名稱（鴻海）、英文名稱（nvidia）
- 即時報價：盤中每 5 秒更新，收盤後每 60 秒；切到其他分頁時暫停
- 台股五檔、漲停／跌停價、大盤與櫃買指數
- 日 K 圖：MA5／MA20／MA60、布林通道、成交量，副圖 MACD／RSI／KD；盤中即時價會併入今日 K 棒
- 當日走勢（1 分鐘線，含昨收參考線）
- 技術訊號：每個訊號附上「過去處於相同狀態後 20 個交易日的上漲比例與平均報酬」，並和任一天買進的基準比較
- 區間統計（報酬、波動率、最大回撤）
- 評價區間：本益比、股價淨值比、殖利率在近 5 年的百分位與 20／50／80 百分位線
- 籌碼：三大法人每日買賣超、連續買賣天數、近 5／20／60 日累計；融資融券餘額與券資比
- 基本面：近 24 個月營收（月增、年增、累計年增）、近 8 季財報（毛利率、營益率、淨利率、EPS、本益比）
- 法說會：近兩年清單、簡報 PDF、會後隔日／5 日／20 日股價反應與相對大盤

- 技術面解讀：依均線、MACD、RSI、KD、布林通道與量價寫成分段文章（趨勢、動能、量價、波動、關鍵價位、觀察重點），並在 K 線圖上畫出近半年波段高低點算出的支撐與壓力
- 自選股總覽表：所有自選股的股價、均線、RSI、近 20 日漲跌、本益比位置、月營收年增、外資 20 日買賣超，可排序、點列切換
- 本益比河流圖：近四季 EPS × 近 5 年本益比分布的 5 個倍數，看股價落在歷史哪個區間
- 相對大盤強弱：區間報酬與大盤比較、副圖「強弱」（台股比加權指數、美股比 S&P 500）
- 綜合評語：把各區塊資料依固定規則整理成「偏多因素（紅）／偏空因素（綠）／近期事件」，隨即時報價更新；只陳述資料，不給買賣建議
- 公司簡介：在做什麼（維基百科摘要或觀測站登記營業項目）、董事長／總經理／成立與上市日期等基本資料、近期重大訊息，以及從重大訊息與新聞標題篩出的合作、併購、訂單消息與合作對象
- 長期體質：歷年股利、殖利率與填息天數；單季營業現金流、資本支出、自由現金流與現金流／淨利；負債比、流動比率、近四季 ROE
- K 線事件標記：財報法說會（法）、除權息（息）、當天新聞偏利多／利空（▲▼），游標移到該日會顯示內容
- 近期新聞：近 14 天相關新聞（過濾討論區與基金持股申報），每則標示利多／利空／中性

新聞判讀有兩種模式：設定環境變數 `ANTHROPIC_API_KEY` 時由 Claude（`claude-opus-5-5`，effort `low`，含拒答時的伺服器端備援模型）判讀標題並整理重點；未設定時用關鍵字規則，準確度較低。結果每檔股票快取 30 分鐘。

月營收與季報來自 [FinMind](https://finmindtrade.com/)，未登入每小時限 300 次請求（伺服器端已快取 6–12 小時）。流量大時可註冊免費帳號，把 token 設成環境變數 `FINMIND_TOKEN`。
- 自選股清單、紅漲綠跌／綠漲紅跌、深淺色（存在瀏覽器 localStorage）

## API

| 路徑 | 說明 |
| --- | --- |
| `GET /api/quote?symbols=2330,AAPL` | 即時報價，最多 40 檔 |
| `GET /api/history?symbol=2330&range=2y` | 日 K（`6mo`／`1y`／`2y`／`5y`） |
| `GET /api/intraday?symbol=2330` | 當日 1 分鐘走勢 |
| `GET /api/indices` | 加權指數、櫃買指數 |
| `GET /api/fundamentals?symbol=2330` | 月營收、季度財報、法說會（台股）；季度財報（其他市場） |
| `GET /api/profile?symbol=2330` | 公司基本資料、主要業務、維基百科摘要、重大訊息、近 90 天合作／訂單消息與合作對象 |
| `GET /api/overview?symbols=2330,2317` | 自選股總覽（技術面、本益比位置、月營收、外資） |
| `GET /api/longterm?symbol=2330` | 股利與填息天數、單季現金流量、負債比／流動比率／ROE（台股） |
| `GET /api/news?symbol=2330` | 近 14 天新聞標題與利多／利空判讀（Google 新聞） |
| `GET /api/chips?symbol=2330` | 近 5 年本益比／股價淨值比／殖利率、三大法人買賣超、融資融券（台股） |
| `GET /api/search?q=鴻海` | 搜尋股票 |

伺服器端有短暫快取（報價 4–5 秒、走勢 20 秒、日 K 10 分鐘），多個瀏覽器同時開也不會對資料來源發出重複請求。

## 結構

```
server.js            HTTP 伺服器與 API 路由
lib/sources.js       抓取並正規化證交所、Yahoo 資料
public/              前端（index.html、app.js、app.css）
public/indicators.js 技術指標，前端與測試共用
test/                npm test
```

## 注意

- 兩個資料來源都是公開但非官方授權的介面，格式或存取限制可能改變；證交所報價為「基本市況報導」的揭示資料，可能有數秒延遲，Yahoo 的資料可能有更長延遲。
- 台股休市判斷用的是「報價日期不是今天」，國定假日不會誤判為盤中。
- 技術指標僅供學習與研究，不構成投資建議。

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

anon key 是設計給瀏覽器公開使用的，資料安全靠資料表的 RLS 權限。用 Email 登入時，請在寄出連結的同一台裝置、同一個瀏覽器打開信中的連結。

## 交易時段不休眠

`.github/workflows/keepalive.yml` 會在週一到週五台北時間 08:00–13:50，每 10 分鐘呼叫一次 `/healthz`，讓 Render 免費方案在台股交易時段不休眠（每月約用 130 小時）。GitHub 排程可能延遲幾分鐘；repo 60 天沒有更新時排程會被自動停用，要到 GitHub 的 Actions 頁面重新啟用。網址改變時記得修改檔案裡的 `SITE_URL`。
