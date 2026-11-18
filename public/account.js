// 登入（Email 驗證信、Google）與雲端自選股。
// 伺服器沒設定 SUPABASE_URL／SUPABASE_ANON_KEY 時，登入按鈕不顯示，自選股照舊只存在瀏覽器。

const $ = (s) => document.querySelector(s);
const SYMBOL = /^[A-Z0-9.^=-]{1,15}$/;
export const MAX_WATCH = 100;
const MAX = MAX_WATCH;

// 合併兩份清單：保留順序、去重、過濾格式不對的代號，最多 100 檔
export function mergeWatch(...lists) {
  const out = [];
  for (const list of lists) for (const s of list ?? []) {
    const v = String(s).toUpperCase();
    if (SYMBOL.test(v) && !out.includes(v)) out.push(v);
  }
  return out.slice(0, MAX);
}

let client = null, user = null, onChange = () => {}, saveTimer = null;
const authListeners = [];

async function loadRemote() {
  const { data, error } = await client.from('watchlists').select('symbols').eq('user_id', user.id).maybeSingle();
  if (error) throw error;
  return data?.symbols ?? null;
}

async function saveRemote(symbols) {
  const { error } = await client.from('watchlists').upsert({ user_id: user.id, symbols: mergeWatch(symbols) });
  if (error) throw error;
}

function setStatus(text, isError = false) {
  const el = $('#authMsg');
  el.textContent = text;
  el.classList.toggle('f-err', isError);
}

function renderButton() {
  const btn = $('#authBtn');
  btn.hidden = !client;
  btn.textContent = user ? (user.email?.split('@')[0] ?? '已登入') : '登入';
  btn.title = user ? `${user.email}：自選股已同步到雲端，點此管理帳號` : '登入後自選股會存在雲端，換裝置也看得到';
  // 視窗內容依登入狀態切換：未登入顯示登入方式，已登入顯示帳號管理
  $('#authSignedOut').hidden = !!user;
  $('#authSignedIn').hidden = !user;
  $('#authTitle').textContent = user ? '我的帳號' : '登入 K線研究室';
  if (user) $('#authWho').textContent = user.email ?? '';
  $('#authDeleteConfirm').hidden = true;
}

// 登入後：雲端清單與本機清單合併後存回雲端
async function afterSignIn(localWatch) {
  try {
    const remote = await loadRemote();
    const merged = mergeWatch(remote ?? [], localWatch);
    if (!remote || merged.length !== remote.length) await saveRemote(merged);
    onChange(merged, 'remote');
  } catch (e) {
    console.error('load watchlist failed', e);
    onChange(null, 'error', '雲端自選股讀取失敗，暫時使用這台裝置上的清單');
  }
}

export async function initAccount({ getLocalWatch, onWatchChange }) {
  onChange = onWatchChange;
  startHeartbeat(); // 不依賴 Supabase，未設定登入時也要統計
  let cfg;
  try {
    cfg = await (await fetch('/api/config')).json();
  } catch { return; }
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || !window.supabase) return;

  client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
  });

  const dialog = $('#authDialog');
  $('#authBtn').addEventListener('click', () => {
    setStatus('');
    renderButton();
    dialog.showModal();
    if (!user) $('#authEmail').focus();
  });
  $('#authClose').addEventListener('click', () => dialog.close());
  $('#authSignOut').addEventListener('click', async () => {
    await client.auth.signOut();
    dialog.close();
  });
  // 刪除帳號：先在視窗內再確認一次（不用瀏覽器的 confirm）
  $('#authDelete').addEventListener('click', () => { $('#authDeleteConfirm').hidden = false; });
  $('#authDeleteCancel').addEventListener('click', () => { $('#authDeleteConfirm').hidden = true; });
  $('#authDeleteYes').addEventListener('click', async () => {
    $('#authDeleteYes').disabled = true;
    setStatus('刪除中…');
    const { error } = await client.rpc('delete_my_account');
    $('#authDeleteYes').disabled = false;
    if (error) {
      setStatus(`刪除失敗：${error.message}`, true);
      return;
    }
    await client.auth.signOut().catch(() => {}); // 帳號已刪，清掉這台裝置上的登入狀態
    dialog.close();
    onChange(null, 'deleted');
  });
  // 登入後回到同一頁；網址要先加到 Supabase 的 Redirect URLs
  const redirectTo = `${location.origin}${location.pathname}`;
  $('#authGoogle').addEventListener('click', async () => {
    const { error } = await client.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } });
    if (error) setStatus(`Google 登入失敗：${error.message}`, true);
  });
  $('#authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#authEmail').value.trim();
    if (!email) return;
    $('#authSend').disabled = true;
    setStatus('寄送中…');
    const { error } = await client.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo } });
    $('#authSend').disabled = false;
    if (error) setStatus(/rate limit/i.test(error.message) ? '寄信次數太頻繁，請稍等幾分鐘再試。' : `寄送失敗：${error.message}`, true);
    else setStatus(`已寄出登入連結到 ${email}，請在這台裝置上用同一個瀏覽器打開信中的連結。`);
  });

  client.auth.onAuthStateChange((event, session) => {
    const prev = user;
    user = session?.user ?? null;
    renderButton();
    if (user && (!prev || prev.id !== user.id)) {
      dialog.open && dialog.close();
      // 回呼裡不要 await Supabase 呼叫，避免和 auth 鎖互卡
      setTimeout(() => afterSignIn(getLocalWatch()), 0);
    }
    if (!user && prev) onChange(null, 'signout');
    // 其他模組（觀察筆記）要知道登入狀態改變；同樣延後執行，避免和 auth 鎖互卡
    if ((user?.id ?? null) !== (prev?.id ?? null)) setTimeout(() => authListeners.forEach((fn) => fn(user)), 0);
  });
  // 登入連結回來時網址會帶 ?code=。必須等 Supabase 用它換到 session（getSession 會等初始化完成）
  // 之後才能清掉網址，太早清掉會讓登入失敗
  if (/[?&](code|error)=/.test(location.search)) {
    const params = new URLSearchParams(location.search);
    const { data, error } = await client.auth.getSession();
    const err = params.get('error_description') || (!data?.session && error?.message);
    if (err) {
      dialog.showModal();
      setStatus(`登入失敗：${err}。請在同一個瀏覽器重新登入一次。`, true);
    }
    history.replaceState(null, '', `${location.pathname}${location.hash}`);
  }
  renderButton();
}

// 自選股變更時呼叫；登入中會延遲 0.8 秒後存到雲端，連續操作只存最後一次
export function saveWatch(symbols) {
  if (!client || !user) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveRemote(symbols).catch((e) => {
      console.error('save watchlist failed', e);
      onChange(null, 'error', '自選股同步到雲端失敗，已先存在這台裝置上');
    });
  }, 800);
}

export const isSignedIn = () => !!user;
// 已登入時回傳 Supabase client 與使用者，未登入（或網站沒設定登入）回傳 null
export const cloud = () => (client && user ? { client, user } : null);
export function onAuth(fn) { authListeners.push(fn); }

// ---------- 匿名使用統計 ----------
// 每個瀏覽器一組隨機代碼（不含任何個人資料、跟帳號無關），網頁開著時每 2 分鐘回報一次「還在看」
function visitorId() {
  try {
    let v = localStorage.getItem('kl-vid');
    if (!v) { v = crypto.randomUUID(); localStorage.setItem('kl-vid', v); }
    return v;
  } catch { return null; }
}
function startHeartbeat() {
  const vid = visitorId();
  if (!vid) return;
  const ping = () => { if (!document.hidden) fetch('/api/visit?v=' + encodeURIComponent(vid), { cache: 'no-store' }).catch(() => {}); };
  ping();
  setInterval(ping, 2 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ping(); });
}
// 只有管理員帳號查得到；其他人（或統計表還沒建立）回傳 null
export async function loadVisitStats() {
  if (!client || !user) return null;
  const { data, error } = await client.rpc('get_visit_stats');
  return error ? null : data;
}

// 個人設定（停損停利成本、手續費折扣、到價提醒）：登入時存在 Supabase 的 user_prefs 表，一人一筆。
// 表還沒建立時（PGRST205）就停用雲端同步，只存在這台裝置
let prefsOff = false, prefsTimer = null;
const tableMissing = (e) => e && (e.code === 'PGRST205' || /does not exist|schema cache/i.test(e.message || ''));
export async function loadPrefs() {
  const c = cloud();
  if (!c || prefsOff) return null;
  const { data, error } = await c.client.from('user_prefs').select('data').eq('user_id', c.user.id).maybeSingle();
  if (error) { if (tableMissing(error)) prefsOff = true; else console.error('load prefs failed', error); return null; }
  return data?.data ?? null;
}
// 連續修改只存最後一次（1 秒後）
export function savePrefs(data) {
  const c = cloud();
  if (!c || prefsOff) return;
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(async () => {
    const { error } = await c.client.from('user_prefs').upsert({ user_id: c.user.id, data });
    if (error) { if (tableMissing(error)) prefsOff = true; else console.error('save prefs failed', error); }
  }, 1000);
}
