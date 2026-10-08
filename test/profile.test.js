import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractPartners, isPartnership, parseMaterialNews } from '../lib/profile.js';

const names = (list) => list.map((p) => p.name);

test('extractPartners 從中文標題擷取合作對象，排除人名加動詞與本公司', () => {
  const got = names(extractPartners([
    '台積電擬參與馬斯克Terafab！英特爾股價挫逾3% 陳立武重申續合作',
    'Terafab晶片廠將與台積電合作？ 馬斯克最新回應曝光',
    '公告本公司董事會通過與精確實業股份有限公司簽訂合作協議',
    '盟立攜手上銀打造人形機器人關節模組',
    '某公司打入輝達供應鏈',
    '魏哲家談與客戶合作',
    '台積電合作夥伴大會登場',
  ], ['台積電', '台灣積體電路製造', '盟立']));
  assert.ok(got.includes('Terafab'));
  assert.ok(got.includes('精確實業'));
  assert.ok(got.includes('上銀'));
  assert.ok(got.includes('輝達'));
  assert.ok(!got.some((n) => n.includes('魏哲家')));
  assert.ok(!got.includes('台積電'));
  assert.equal(got[0], 'Terafab'); // 出現兩次，排最前面
});

test('extractPartners 從英文標題擷取完整公司名', () => {
  const got = names(extractPartners([
    'Apple partners with The King’s Trust on new Creative Labs in UK',
    'Apple Reportedly Partners With LG Electronics To Enter Smart Home',
    'Apple and Qualcomm renew global patent licensing agreement',
  ], ['Apple', 'AAPL']));
  assert.deepEqual(got.sort(), ['LG Electronics', 'Qualcomm', 'The King’s Trust'].sort());
});

test('isPartnership', () => {
  assert.ok(isPartnership('盟立(2464)在手訂單衝破150億元'));
  assert.ok(isPartnership('Apple and Qualcomm renew agreement'));
  assert.ok(!isPartnership('公告本公司技術長異動'));
});

test('parseMaterialNews 解析重大訊息表格', () => {
  const html = `<table><tr><th>公司代號</th></tr>
<tr class='even'><td>&nbsp;2464</td><td>&nbsp;盟立</td><td>&nbsp;115/04/15</td><td>&nbsp;15:28:03</td><td>&nbsp;公告本公司董事會通過與精確實業股份有限公司
簽訂合作協議</td><td><input type='button'></td></tr></table>`;
  assert.deepEqual(parseMaterialNews(html), [{ date: '2026-04-15', time: '15:28:03', subject: '公告本公司董事會通過與精確實業股份有限公司 簽訂合作協議' }]);
});
