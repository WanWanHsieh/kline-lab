import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCandleCache, CANDLE_NOTES } from '../public/idxcandles.js';

const settle = () => new Promise((r) => setTimeout(r, 20));

// 模擬 app.js：抓完就重畫，重畫時又會再呼叫一次 get
function setup(reply) {
  const s = { calls: 0, t: 1_000_000, last: undefined, state: undefined, keep: [] };
  const get = createCandleCache(async () => {
    if (++s.calls > 20) return new Promise(() => {}); // 重抓迴圈時停在這裡，避免測試卡死
    return reply(s.calls);
  }, { ttl: 60000, now: () => s.t });
  s.draw = () => { const r = get('t00', (keep) => { s.keep.push(keep); s.draw(); }); s.last = r.list; s.state = r.state; };
  return s;
}

for (const [name, state, reply] of [
  ['空資料', 'empty', () => ({ candles: [] })],
  ['沒有 candles 欄位', 'empty', () => ({})],
  ['請求失敗', 'error', () => { throw new Error('請求太頻繁，請稍後再試'); }],
]) {
  test(`大盤 K 線${name}時，重畫不會不停重抓，滿 1 分鐘才再試`, async () => {
    const s = setup(reply);
    s.draw();
    assert.equal(s.state, 'loading');
    await settle();
    assert.equal(s.calls, 1);
    assert.deepEqual(s.last, []);
    assert.equal(s.state, state);
    s.t += 59999;
    s.draw();
    await settle();
    assert.equal(s.calls, 1);
    s.t += 1;
    s.draw();
    await settle();
    assert.equal(s.calls, 2);
    assert.deepEqual(s.keep, [true, true]); // 一直沒有 K 棒：重畫時保留走勢線的縮放
  });
}

test('大盤 K 線有資料時 1 分鐘內不重抓，更新失敗保留舊資料', async () => {
  const bars = [{ time: 1 }];
  const s = setup((n) => { if (n > 1) throw new Error('502'); return { candles: bars }; });
  s.draw();
  assert.deepEqual(s.last, []);
  s.draw(); // 還在抓，不重複送
  await settle();
  assert.equal(s.calls, 1);
  assert.equal(s.last, bars);
  s.t += 60000;
  s.draw();
  assert.equal(s.last, bars); // 更新期間先用舊資料
  await settle();
  assert.equal(s.calls, 2);
  assert.equal(s.last, bars);
  assert.equal(s.state, 'ok');
  assert.deepEqual(s.keep, [false, true]);
});

test('大盤 K 線先失敗、重試成功：第一次拿到 K 棒才重新調整縮放', async () => {
  const bars = [{ time: 1 }];
  const s = setup((n) => { if (n === 1) throw new Error('502'); return { candles: bars }; });
  s.draw();
  await settle();
  assert.equal(s.state, 'error');
  s.t += 60000;
  s.draw();
  assert.equal(s.state, 'loading');
  await settle();
  assert.equal(s.last, bars);
  assert.equal(s.state, 'ok');
  assert.deepEqual(s.keep, [true, false]);
});

test('每種 K 線狀態都有對應的說明文字', () => {
  assert.equal(CANDLE_NOTES.ok, '');
  for (const k of ['loading', 'error', 'empty']) assert.ok(CANDLE_NOTES[k]);
});

test('大盤 K 線原本有資料、更新後變空：顯示沒有資料，並保留縮放', async () => {
  const s = setup((n) => ({ candles: n === 1 ? [{ time: 1 }] : [] }));
  s.draw();
  await settle();
  s.t += 60000;
  s.draw();
  await settle();
  assert.equal(s.calls, 2);
  assert.equal(s.state, 'empty');
  assert.deepEqual(s.keep, [false, true]);
});
