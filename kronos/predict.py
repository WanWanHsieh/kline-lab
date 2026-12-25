# Kronos 走勢模擬：讀 kronos/input.json，每檔模擬 RUNS 次接下來 DAYS 個交易日，
# 輸出每天的偏低（第 10 百分位）／中間值／偏高（第 90 百分位）到 public/data/kronos.json，
# 並把每次的隔日與 5 日預測記在 public/data/kronos-history.json，之後用來對照實際走勢、算準確度
# （首頁「AI 模擬上漲排行」用隔日預測排名，並用下一次執行時補上的隔日實際收盤對答案）。
# 模型：https://github.com/shiyu-coder/Kronos（MIT License），Kronos-small
# 用法：python kronos/predict.py <Kronos 程式碼資料夾>
import json, os, sys, time
from datetime import datetime, timedelta, timezone
import pandas as pd

sys.path.append(sys.argv[1] if len(sys.argv) > 1 else 'Kronos')
from model import Kronos, KronosTokenizer, KronosPredictor

DAYS, RUNS, HISTORY_DAYS = 10, 20, 180
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'public', 'data')

inp = json.load(open(os.path.join(ROOT, 'kronos', 'input.json'), encoding='utf-8'))
# revision：固定模型檔的版本，來源更新時不會自動換掉
tok = KronosTokenizer.from_pretrained('NeoQuasar/Kronos-Tokenizer-base', revision='0e0117387f39004a9016484a186a908917e22426')
model = Kronos.from_pretrained('NeoQuasar/Kronos-small', revision='901c26c1332695a2a8f243eb2f37243a37bea320')
predictor = KronosPredictor(model, tok, max_context=512)

items, t0 = {}, time.time()
for it in inp['items']:
    df = pd.DataFrame(it['bars'])
    df['timestamps'] = pd.to_datetime(df['time'])
    # 只跳過週末，國定假日照算（模型只需要大概的日期間隔）
    future = pd.Series(pd.bdate_range(df.timestamps.iloc[-1] + pd.Timedelta(days=1), periods=DAYS))
    x = df[['open', 'high', 'low', 'close', 'volume']]
    outs = predictor.predict_batch([x] * RUNS, [df.timestamps] * RUNS, [future] * RUNS,
                                   pred_len=DAYS, T=1.0, top_p=0.9, sample_count=1, verbose=False)
    paths = pd.DataFrame([o['close'].values for o in outs])
    last = float(df.close.iloc[-1])
    r4 = lambda s: [round(float(v), 4) for v in s]
    items[it['symbol']] = {
        'name': it['name'], 'asOf': it['bars'][-1]['time'], 'last': last,
        'dates': future.dt.strftime('%Y-%m-%d').tolist(),
        'low': r4(paths.quantile(0.1)), 'mid': r4(paths.median()), 'high': r4(paths.quantile(0.9)),
        'upShare': round(float((paths.iloc[:, -1] > last).mean()), 3),
        'upShare5': round(float((paths.iloc[:, 4] > last).mean()), 3),
        'upShare1': round(float((paths.iloc[:, 0] > last).mean()), 3),
    }
    print(f"{it['symbol']} 完成（{time.time() - t0:.0f} 秒）", flush=True)

now = datetime.now(timezone(timedelta(hours=8)))
os.makedirs(OUT, exist_ok=True)
latest = {'generatedAt': now.isoformat(timespec='seconds'), 'model': 'Kronos-small', 'lookback': inp['lookback'],
          'days': DAYS, 'runs': RUNS, 'items': items}

# 歷史紀錄：同一檔同一個資料日只留最新一筆；只保留最近 HISTORY_DAYS 天
hp = os.path.join(OUT, 'kronos-history.json')
hist = json.load(open(hp, encoding='utf-8')) if os.path.exists(hp) else []
keep = {(h['symbol'], h['asOf']): h for h in hist}
for sym, v in items.items():
    old = keep.get((sym, v['asOf']), {})
    keep[(sym, v['asOf'])] = {'symbol': sym, 'asOf': v['asOf'], 'last': v['last'], 'mid5': v['mid'][4], 'upShare5': v['upShare5'],
                              'mid1': v['mid'][0], 'upShare1': v['upShare1']}
    # 同一個起點日重跑（模擬是隨機的）時，隔日預測沿用第一次公布的：畫面上的排行與事後算命中率的名單才會一致
    if 'upShare1' in old:
        keep[(sym, v['asOf'])].update(mid1=old['mid1'], upShare1=old['upShare1'])
        v['mid1'], v['upShare1'] = old['mid1'], old['upShare1']
    else:
        v['mid1'] = v['mid'][0]
    # 新聞傾向（kronos/news.mjs 寫入）也沿用第一次的快照
    if 'news' in old:
        keep[(sym, v['asOf'])]['news'] = v['news'] = old['news']
# 補上隔日實際收盤：用這次抓到的日 K，找預測起點的下一根（實際的下一個交易日，國定假日自然跳過）
bars_of = {it['symbol']: it['bars'] for it in inp['items']}
for h in keep.values():
    if 'close1' in h or h['symbol'] not in bars_of:
        continue
    bars = bars_of[h['symbol']]
    idx = next((i for i, b in enumerate(bars) if b['time'] == h['asOf']), None)
    if idx is not None and idx + 1 < len(bars):
        h['date1'], h['close1'] = bars[idx + 1]['time'], float(bars[idx + 1]['close'])
cut = (now - timedelta(days=HISTORY_DAYS)).strftime('%Y-%m-%d')
hist = sorted((h for h in keep.values() if h['asOf'] >= cut), key=lambda h: (h['asOf'], h['symbol']))
json.dump(hist, open(hp, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
# kronos.json 在歷史紀錄之後才寫：要帶上沿用的隔日預測（mid1、upShare1）
json.dump(latest, open(os.path.join(OUT, 'kronos.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(f'完成 {len(items)} 檔，共 {time.time() - t0:.0f} 秒')
