# K線研究室

即時股價與技術分析網站。台股報價來自臺灣證券交易所「基本市況報導」（含五檔委買委賣），歷史 K 線、當日走勢與美股等其他市場來自 Yahoo Finance。

不需要安裝任何套件，只要 Node.js 18 以上。

```bash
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
- 技術訊號整理與區間統計（報酬、波動率、最大回撤）
- 基本面：近 24 個月營收（月增、年增、累計年增）、近 8 季財報（毛利率、營益率、淨利率、EPS、本益比）
- 法說會：近兩年清單、簡報 PDF、會後隔日／5 日／20 日股價反應與相對大盤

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
