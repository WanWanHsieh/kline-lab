// 公司簡介：在做什麼、基本資料、最近的合作與重大訊息

import { asOfText } from './fundamentals.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const url = (u) => (u && /^https?:\/\//i.test(u) ? u : u ? `https://${u.replace(/^\/+/, '')}` : null);

export function renderProfile(ctx) {
  const p = ctx.profile;
  $('#pfAsOf').textContent = p ? asOfText(p) : '';
  if (!p) {
    $('#pfAbout').innerHTML = ctx.error ? `<span class="f-err">${esc(ctx.error)}</span>` : '載入中…';
    ['#pfFacts', '#pfPartners', '#pfDeals', '#pfMaterial'].forEach((s) => { $(s).innerHTML = ''; });
    $('#pfBusiness').hidden = true; $('#pfMaterialBlock').hidden = true;
    return;
  }
  const b = p.basic ?? {};

  // 在做什麼：有維基百科摘要就用它，否則用觀測站的營業項目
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
    ['公司全名', b.name], ['英文名稱', b.englishName], ['產業', b.industry], ['市場', b.market ?? b.exchange],
    ['董事長', b.chairman], ['總經理', b.president], ['成立日期', b.established], ['上市櫃日期', b.listed],
    ['實收資本額', b.capital], ['官方網站', site && `<a href="${esc(site)}" target="_blank" rel="noopener">${esc(b.website)}</a>`], ['地址', b.address],
  ].filter(([, v]) => v);
  $('#pfFacts').innerHTML = facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${k === '官方網站' ? v : esc(v)}</dd></div>`).join('');

  // 合作對象與相關消息
  if (p.partners?.length) {
    $('#pfPartners').innerHTML = `<span class="pl">標題提到的合作對象：</span>${p.partners.slice(0, 12).map((x) => `<span class="chip">${esc(x.name)}${x.count > 1 ? ` <small>×${x.count}</small>` : ''}</span>`).join('')}`;
  } else if (p.deals?.length) {
    $('#pfPartners').innerHTML = '<span class="pl">近期相關消息的標題沒有寫出具體的合作對象名稱，可點下方標題閱讀內文。</span>';
  } else {
    $('#pfPartners').innerHTML = '';
  }
  $('#pfDeals').innerHTML = p.deals?.length
    ? p.deals.map((d) => `<li><span class="stag">${d.kind}</span><div class="nb">${d.link ? `<a href="${esc(d.link)}" target="_blank" rel="noopener">${esc(d.title)}</a>` : `<span>${esc(d.title)}</span>`}<span class="nm">${d.date}・${esc(d.source)}</span></div></li>`).join('')
    : `<li class="f-err">${esc(p.dealsError || '近 90 天沒有找到合作、併購或訂單相關的消息。')}</li>`;

  // 重大訊息（台股）
  const mat = Array.isArray(p.material) ? p.material : null;
  $('#pfMaterialBlock').hidden = !mat;
  if (mat) {
    $('#pfMaterial').innerHTML = mat.length
      ? mat.map((m) => `<li><span class="nm">${m.date}</span><span>${esc(m.subject)}</span></li>`).join('')
      : '<li class="f-err">今年與去年沒有重大訊息。</li>';
    $('#pfMopsLink').href = p.mopsLink;
  }
}
