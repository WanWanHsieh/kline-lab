import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeWatch } from '../public/account.js';

test('mergeWatch 保留順序、去重、轉大寫並過濾格式錯誤', () => {
  assert.deepEqual(mergeWatch(['2330', '2317'], ['2317', 'aapl', '2464', 'bad symbol!', '']), ['2330', '2317', 'AAPL', '2464']);
  assert.deepEqual(mergeWatch(null, undefined, ['^TWII']), ['^TWII']);
});

test('mergeWatch 最多 100 檔（與資料表的限制一致）', () => {
  const many = Array.from({ length: 120 }, (_, i) => String(1000 + i));
  assert.equal(mergeWatch(many).length, 100);
});
