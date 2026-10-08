// 公司簡介：在做什麼與幾項基本資料（合作／訂單消息放在新聞區的「合作／訂單」分頁）

import { asOfText } from './fundamentals.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const url = (u) => (u && /^https?:\/\//i.test(u) ? u : u ? `https://${u.replace(/^\/+/, '')}` : null);

export function renderProfile(ctx) {
  const p = ctx.profile;
  $('#pfAsOf').textContent = p ? asOfText(p) : '';
  if (!p) {
    $('#pfAbout').innerHTML = ctx.error ? `<span class="f-err">${esc(ctx.error)}</span>` : '載入中…';
    $('#pfFacts').innerHTML = '';
    $('#pfBusiness').hidden = true;
    return;
  }
  const b = p.basic ?? {};

  // 在做什麼：有維基百科摘要就用它，否則用觀測站的登記營業項目
  if (p.about) {
    $('#pfAbout').innerHTML = `${esc(p.about.text)} <a href="${esc(p.about.url)}" target="_blank" rel="noopener" class="src-link">維基百科</a>`;
  } else if (b.mainBusiness) {
    $('#pfAbout').textContent = b.mainBusiness;
  } else {
    $('#pfAbout').innerHTML = `<span class="f-err">${esc(b.error || '沒有找到公司簡介')}</span>`;
  }
  $('#pfBusiness').hidden = !(p.about && b.mainBusiness);
  if (p.about && b.mainBusiness) $('#pfBusiness').innerHTML = `<b>登記營業項目：</b>${esc(b.mainBusiness)}`;

  const site = url(b.website);
  const facts = [
    ['產業', b.industry ? esc(b.industry) : null],
    ['董事長', b.chairman ? esc(b.chairman) : null],
    ['成立日期', b.established],
    ['上市櫃日期', b.listed],
    ['官方網站', site && `<a href="${esc(site)}" target="_blank" rel="noopener">${esc(b.website)}</a>`],
  ].filter(([, v]) => v);
  $('#pfFacts').innerHTML = facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}
