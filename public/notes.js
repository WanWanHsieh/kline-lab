// 觀察筆記：每檔股票可以寫筆記，自動記下當時的日期與股價，之後回頭對照實際走勢。
// 登入時存在雲端（Supabase notes 表），未登入時存在這台裝置；登入後會把這台裝置上的筆記搬到雲端。

import { cloud, onAuth } from './account.js';

const $ = (s) => document.querySelector(s);
const KEY = 'kl-notes';
const SHOW = 3; // 預設只顯示最新幾則
const fin = Number.isFinite;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const local = {
  all() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } },
  save(o) { try { localStorage.setItem(KEY, JSON.stringify(o)); } catch { /* 無痕模式等情況 */ } },
};

let opts = null, notes = [], showAll = false, armed = null, cloudErr = null, sym = null;

async function list(s) {
  const c = cloud();
  cloudErr = null;
  if (c) {
    const { data, error } = await c.client.from('notes').select('id,body,price,created_at').eq('symbol', s).order('created_at', { ascending: false }).limit(200);
    if (!error) return data.map((r) => ({ id: r.id, body: r.body, price: r.price == null ? null : +r.price, ts: r.created_at }));
    // 雲端表還沒建立或暫時失敗：先顯示這台裝置上的筆記
    console.error('load notes failed', error);
    cloudErr = /does not exist|schema cache/i.test(error.message) ? '雲端筆記尚未啟用，先存在這台裝置上' : '雲端筆記讀取失敗，先顯示這台裝置上的筆記';
  }
  return (local.all()[s] || []).slice().sort((a, b) => (a.ts < b.ts ? 1 : -1));
}

async function add(s, body, price) {
  const c = cloud();
  if (c && !cloudErr) {
    const { error } = await c.client.from('notes').insert({ symbol: s, body, price });
    if (error) throw new Error(/上限/.test(error.message) ? '筆記已達 2000 則上限' : `存到雲端失敗：${error.message}`);
    return;
  }
  const all = local.all();
  const id = crypto.randomUUID?.() ?? String(Date.now());
  all[s] = [...(all[s] || []), { id, body, price, ts: new Date().toISOString() }];
  local.save(all);
}

async function remove(s, id) {
  const c = cloud();
  if (c && !cloudErr) {
    const { error } = await c.client.from('notes').delete().eq('id', id);
    if (error) throw new Error(`刪除失敗：${error.message}`);
    return;
  }
  const all = local.all();
  all[s] = (all[s] || []).filter((n) => n.id !== id);
  if (!all[s].length) delete all[s];
  local.save(all);
}

// 登入後：把這台裝置上的筆記搬到雲端，成功才清掉本機的
async function migrate() {
  const c = cloud();
  const all = local.all();
  const rows = Object.entries(all).flatMap(([s, l]) => l.map((n) => ({ symbol: s, body: n.body, price: n.price, created_at: n.ts })));
  if (!c || !rows.length) return;
  const { error } = await c.client.from('notes').insert(rows);
  if (error) { console.error('migrate notes failed', error); return; }
  local.save({});
  opts.toast(`已把這台裝置上的 ${rows.length} 則筆記存到雲端`);
}

const when = (ts) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function render() {
  const q = opts.getQuote();
  const now = q?.price;
  $('#notesWhere').textContent = cloudErr || (cloud() ? '已登入：存在雲端，換裝置也看得到' : '未登入：只存在這台裝置；登入後會自動搬到雲端');
  $('#notesWhere').classList.toggle('f-err', !!cloudErr);
  const shown = showAll ? notes : notes.slice(0, SHOW);
  $('#noteList').innerHTML = shown.map((n) => {
    let since = '';
    if (fin(n.price) && fin(now) && n.price) {
      const r = now / n.price - 1, t = r > 0 ? 'up' : r < 0 ? 'down' : 'flat';
      since = `，至今 <b class="${t}">${r > 0 ? '+' : ''}${(r * 100).toFixed(1)}%</b>`;
    }
    return `<li><div class="note-meta"><span>${when(n.ts)}${fin(n.price) ? `・當時 ${n.price.toLocaleString('en-US')}` : ''}${since}</span>`
      + `<button type="button" class="note-del" data-id="${esc(n.id)}">${armed === n.id ? '確定刪除？' : '刪除'}</button></div>`
      + `<p class="note-body">${esc(n.body)}</p></li>`;
  }).join('') || '<li class="note-empty">還沒有筆記。寫下你現在觀察的理由或條件，之後可以回頭對照走勢。</li>';
  const more = notes.length - SHOW;
  $('#noteMore').hidden = more <= 0;
  $('#noteMore').textContent = showAll ? '只看最新幾則' : `顯示全部 ${notes.length} 則`;
}

export async function loadNotes(s) {
  sym = s; showAll = false; armed = null;
  notes = [];
  if (!opts) return;
  render();
  try { notes = await list(s); } catch (e) { cloudErr = e.message; }
  if (s === sym) render();
}

export function initNotes(o) {
  opts = o;
  $('#noteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = $('#noteBody').value.trim();
    if (!body || !sym) return;
    if (body.length > 1000) return opts.toast('每則筆記最多 1000 字');
    const btn = $('#noteSave');
    btn.disabled = true;
    try {
      const price = opts.getQuote()?.price;
      await add(sym, body, fin(price) ? price : null);
      $('#noteBody').value = '';
      notes = await list(sym);
      render();
    } catch (err) {
      opts.toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });
  // 刪除要按兩次：第一次變成「確定刪除？」
  $('#noteList').addEventListener('click', async (e) => {
    const b = e.target.closest('.note-del');
    if (!b) return;
    const id = b.dataset.id;
    if (armed !== id) { armed = id; render(); return; }
    armed = null;
    try { await remove(sym, id); notes = await list(sym); } catch (err) { opts.toast(err.message); }
    render();
  });
  $('#noteMore').addEventListener('click', () => { showAll = !showAll; render(); });
  onAuth(async (user) => {
    if (user) await migrate();
    if (sym) loadNotes(sym);
  });
}
