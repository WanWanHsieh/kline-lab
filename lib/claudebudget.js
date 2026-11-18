// 全站 Claude 呼叫用量上限：滾動 1 小時 + 台北時間每日，避免有人枚舉代號燒費用。
// 上限設為 0 代表關閉 AI 判讀（isDisabled() 為 true）；負數或非數字的環境變數視為沒設，用預設值。
// 額度是「單一程序」的記憶體計數：服務重啟會歸零，多個實例各自計算（實際全站上限 = 實例數 × 上限）。
// 只在要送出請求時呼叫 tryConsume()；有名額就先扣（失敗也算一次，因為請求可能已計費）。

const HOUR = 3600 * 1000;
const TPE_OFFSET = 8 * HOUR;

function envInt(name, fallback, env = process.env) {
  const v = Number.parseInt(env[name], 10);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

// 台北時間的日期字串（UTC+8，無日光節約）
export const taipeiDay = (ms) => new Date(ms + TPE_OFFSET).toISOString().slice(0, 10);

export function createBudget({ perHour, perDay, now = Date.now } = {}) {
  const stamps = []; // 滾動視窗內每次呼叫的時間（遞增）
  let day = null, dayCount = 0;
  return {
    // 回傳 true 表示可以呼叫並已扣一次；false 表示已達上限（不扣）
    tryConsume() {
      const t = now();
      const hourLimit = perHour ?? envInt('CLAUDE_MAX_PER_HOUR', 60);
      const dayLimit = perDay ?? envInt('CLAUDE_MAX_PER_DAY', 500);
      while (stamps.length && stamps[0] <= t - HOUR) stamps.shift();
      const d = taipeiDay(t);
      if (d !== day) { day = d; dayCount = 0; }
      if (stamps.length >= hourLimit || dayCount >= dayLimit) return false;
      stamps.push(t);
      dayCount++;
      return true;
    },
    isDisabled() { return (perHour ?? envInt('CLAUDE_MAX_PER_HOUR', 60)) === 0 || (perDay ?? envInt('CLAUDE_MAX_PER_DAY', 500)) === 0; },
    usage() { return { lastHour: stamps.length, today: dayCount }; },
  };
}

// 全站共用的預設額度（環境變數每次判斷時才讀，只在程式內讀取）
export const claudeBudget = createBudget();
