// 當沖資格：是否為現股當沖標的、是否暫停先賣後買（證交所、櫃買中心每日公告）。

import { cached, getJSON, HttpError, isTwCode, fetchK5, twStockList } from './sources.js';

export const list = (url) => cached(`oa:${url}`, 60 * 60 * 1000, async () => {
  const j = await getJSON(url, { timeout: 15000 });
  // 空陣列多半是上游異常；丟錯讓 cached 不快取，下次請求會重抓
  if (!Array.isArray(j) || !j.length) throw new HttpError(502, '資料格式錯誤');
  return j;
});

// 回傳 { ok: 可現股當沖, sellFirst: 可先賣後買 }；清單抓不到時回傳 null
export function dayTradeEligibility(code, twse, tpex) {
  // 空陣列視同沒抓到（上游異常時會回 []），不能拿來判定「不在名單上」
  const hasT = Array.isArray(twse) && twse.length > 0, hasO = Array.isArray(tpex) && tpex.length > 0;
  if (!hasT && !hasO) return null;
  const a = (hasT ? twse : []).find((r) => r.Code === code);
  if (a) return { ok: true, sellFirst: a.Suspension !== 'Y' };
  const b = (hasO ? tpex : []).find((r) => r['證券代號'] === code);
  if (b) return { ok: true, sellFirst: !String(b['暫停現股賣出後現款買進當沖註記'] || '').trim() };
  // 兩份清單都有抓到卻都沒有這檔，才判定為不能當沖（例如處置股）
  return hasT && hasO ? { ok: false, sellFirst: false } : null;
}

export async function fetchDayTrade(symbol) {
  const k5 = await fetchK5(symbol);
  let eligibility = null;
  if (isTwCode(symbol)) {
    const [a, b] = await Promise.allSettled([
      list('https://openapi.twse.com.tw/v1/exchangeReport/TWTB4U'),
      list('https://www.tpex.org.tw/openapi/v1/tpex_securities'),
    ]);
    eligibility = dayTradeEligibility(symbol, a.value ?? null, b.value ?? null);
  }
  return { ...k5, eligibility };
}
