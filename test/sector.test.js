import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sectorIndexName, parseIndexDay, sectorReturns } from '../lib/sector.js';

test('sectorIndexName 優先用細分類，名稱對應到證交所類股指數', () => {
  const av = new Set(['半導體類指數', '電子工業類指數', '觀光餐旅類指數', '化學類指數', '金融保險類指數']);
  assert.equal(sectorIndexName(['電子工業', '半導體業'], av).index, '半導體類指數');
  assert.equal(sectorIndexName(['電子工業'], av).index, '電子工業類指數');
  assert.equal(sectorIndexName(['觀光事業'], av).index, '觀光餐旅類指數');
  assert.equal(sectorIndexName(['化學工業'], av).index, '化學類指數');
  assert.equal(sectorIndexName(['金融業'], av).index, '金融保險類指數');
  assert.equal(sectorIndexName(['文化創意業'], av), null);
});

test('parseIndexDay 取價格指數表，休市時丟錯', () => {
  const m = parseIndexDay({ stat: 'OK', tables: [{ title: '115年10月12日 價格指數(臺灣證券交易所)', data: [['發行量加權股價指數', '49,301.96'], ['半導體類指數', '1,234.5']] }] });
  assert.equal(m.get('發行量加權股價指數'), 49301.96);
  assert.equal(m.get('半導體類指數'), 1234.5);
  assert.throws(() => parseIndexDay({ stat: '很抱歉，沒有符合條件的資料!' }));
});

test('sectorReturns 計算個股、類股、大盤區間漲跌幅', () => {
  const bars = [100, 101, 102, 103, 104, 110].map((close) => ({ close }));
  const r = sectorReturns(bars, 5, [5, 20], { 0: { sector: 220, market: 105 }, 5: { sector: 200, market: 100 } });
  assert.ok(Math.abs(r[0].stock - 0.1) < 1e-9);
  assert.ok(Math.abs(r[0].sector - 0.1) < 1e-9);
  assert.ok(Math.abs(r[0].market - 0.05) < 1e-9);
  assert.equal(r[1].stock, null); // 資料不足 20 日
});
