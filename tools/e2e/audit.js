let pw; try { pw = require('playwright'); } catch (e) { pw = require('/tmp/pwtest/node_modules/playwright'); }
const { chromium } = pw;

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: '/Users/a309649/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell'
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  const failed = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', e => errors.push('pageerror: ' + String(e).slice(0, 300)));
  page.on('requestfailed', r => failed.push(r.url().slice(0, 160) + ' :: ' + (r.failure() || {}).errorText));
  page.on('response', r => {
    if (r.status() >= 400 && !/favicon/.test(r.url())) failed.push(r.status() + ' ' + r.url().slice(0, 160));
  });

  await page.goto('https://pokeryang.github.io/zangmi/?guest=1', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);

  const data = await page.evaluate(async () => {
    const ents = ['sect', 'event', 'person', 'temple', 'mural'];
    const out = { counts: {}, problems: {} };
    const all = {};
    for (const e of ents) {
      const res = await window.MuralAPI.list(e);
      all[e] = res.items || [];
      out.counts[e] = all[e].length;
    }
    const ids = {};
    for (const e of ents) ids[e] = new Set(all[e].map(r => r.id));

    const P = out.problems;
    P.dupIds = [];
    P.dupNames = [];
    P.dangling = [];
    P.noImage = {};
    P.emptyName = [];

    for (const e of ents) {
      const seen = new Set();
      const names = {};
      all[e].forEach(r => {
        if (seen.has(r.id)) P.dupIds.push(e + ':' + r.id);
        seen.add(r.id);
        if (!r.name || !String(r.name).trim()) P.emptyName.push(e + ':' + r.id);
        const n = String(r.name || '').trim();
        if (n) names[n] = (names[n] || 0) + 1;
        if (!(r.mainImage || r.thumb || (r.images || []).length)) P.noImage[e] = (P.noImage[e] || 0) + 1;
      });
      Object.keys(names).forEach(n => { if (names[n] > 1) P.dupNames.push(e + ':' + n + ' x' + names[n]); });
    }

    const ref = (src, field, target, id) => {
      if (id && !ids[target].has(id)) P.dangling.push(src + '.' + field + ' -> ' + target + ':' + id);
    };
    all.mural.forEach(m => {
      (m.personIds || []).forEach(pid => ref('mural:' + m.id, 'personIds', 'person', pid));
      ref('mural:' + m.id, 'subjectId', 'event', m.subjectId);
      ref('mural:' + m.id, 'sectId', 'sect', m.sectId);
      ref('mural:' + m.id, 'templeId', 'temple', m.templeId);
    });
    all.event.forEach(ev => {
      (ev.personIds || []).forEach(pid => ref('event:' + ev.id, 'personIds', 'person', pid));
    });
    all.person.forEach(p => {
      ref('person:' + p.id, 'sectId', 'sect', p.sectId);
      ref('person:' + p.id, 'templeId', 'temple', p.templeId);
    });
    all.temple.forEach(t => ref('temple:' + t.id, 'sectId', 'sect', t.sectId));

    P.dupTempleNames = (() => {
      const c = {};
      all.temple.forEach(t => { const n = String(t.name || '').trim(); if (n) c[n] = (c[n] || 0) + 1; });
      return Object.keys(c).filter(n => c[n] > 1).map(n => n + ' x' + c[n]);
    })();
    P.templeNoGeo = all.temple.filter(t => t.lng == null || t.lat == null).length;
    P.muralsNoImg = (P.noImage.mural || 0);
    P.detail = {
      guestRole: document.body.dataset.role,
      authLoaded: !!window.MuralAuth,
      tabs: Object.keys(window.Tabs || {})
    };
    return out;
  });

  // 五个 tab 渲染检查
  const tabNames = ['deity', 'history', 'sect', 'temple', 'mural'];
  const render = {};
  for (const t of tabNames) {
    await page.evaluate(tab => {
      const btn = document.querySelector('.nav__tab[data-tab="' + tab + '"]');
      if (btn) btn.click();
    }, t);
    await page.waitForTimeout(900);
    render[t] = await page.evaluate(() => {
      const v = document.querySelector('.view.is-active') || document.querySelector('.view[style*="display: block"]');
      const cards = document.querySelectorAll('.fig-card, .figure-card, .event-row, .sect-card, .temple-card, .mural-card, .m-card, .mural-item, .card');
      return { activeTab: document.body.dataset.tab, nodes: cards.length, visible: v ? v.id : null };
    });
  }

  // 详情打开/关闭
  await page.evaluate(() => document.querySelector('.nav__tab[data-tab="mural"]').click());
  await page.waitForTimeout(1200);
  const detail = await page.evaluate(() => {
    const card = document.querySelector('#view-mural .mural-card, #view-mural .m-card, #view-mural [data-id]');
    if (!card) return { opened: false, reason: 'no card' };
    card.click();
    return { opened: !!document.querySelector('.detail.is-open, .detail[aria-hidden="false"]'), hash: location.hash };
  });
  await page.waitForTimeout(700);
  const detailAfter = await page.evaluate(() => ({
    open: !!document.querySelector('.detail.is-open'),
    hash: location.hash,
    actionsHidden: (() => {
      const del = document.querySelector('.detail .detail__actions');
      return del ? getComputedStyle(del).display === 'none' : 'no-actions-node';
    })()
  }));

  console.log(JSON.stringify({ data, render, detail, detailAfter, errors: errors.slice(0, 12), failed: failed.slice(0, 12) }, null, 2));
  await browser.close();
})();
