let pw; try { pw = require('playwright'); } catch (e) { pw = require('/tmp/pwtest/node_modules/playwright'); }
const { chromium } = pw;

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: '/Users/a309649/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell'
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto('https://pokeryang.github.io/zangmi/?guest=1', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2600);

  const out = await page.evaluate(async () => {
    const ents = ['sect', 'event', 'person', 'temple', 'mural'];
    const all = {};
    for (const e of ents) all[e] = (await window.MuralAPI.list(e)).items || [];
    const ids = {}; ents.forEach(e => ids[e] = new Set(all[e].map(r => r.id)));
    const enums = window.MuralAPI.enums || {};
    const enumIds = {};
    Object.keys(enums).forEach(k => enumIds[k] = new Set((enums[k] || []).map(x => x.id)));

    const P = { dupIds: [], dupNames: [], emptyName: [], refs: {}, enumMiss: {}, noImage: {}, noPersonArr: {} };
    ents.forEach(e => {
      const seen = new Set(), nm = {};
      all[e].forEach(r => {
        if (seen.has(r.id)) P.dupIds.push(e + ':' + r.id);
        seen.add(r.id);
        if (!String(r.name || '').trim()) P.emptyName.push(e + ':' + r.id);
        if (r.name) nm[r.name] = (nm[r.name] || 0) + 1;
        if (!(r.mainImage || r.thumb || (r.images || []).length)) P.noImage[e] = (P.noImage[e] || 0) + 1;
        if (e === 'mural' && r.personIds === undefined) P.noPersonArr[e] = (P.noPersonArr[e] || 0) + 1;
      });
      Object.keys(nm).forEach(n => { if (nm[n] > 1) P.dupNames.push(e + ':' + n + ' x' + nm[n]); });
    });
    const add = (k, v) => { (P.refs[k] = P.refs[k] || []).push(v); };
    all.mural.forEach(m => (m.personIds || []).forEach(pid => { if (!ids.person.has(pid)) add('mural.personIds→person', m.id + '→' + pid); }));
    all.event.forEach(v => (v.personIds || []).forEach(pid => { if (!ids.person.has(pid)) add('event.personIds→person', v.id + '→' + pid); }));
    all.person.forEach(p => {
      if (p.sectId && !ids.sect.has(p.sectId)) add('person.sectId→sect', p.id + '→' + p.sectId);
      if (p.identityId && enumIds.identity && !enumIds.identity.has(p.identityId)) add('person.identityId→enum', p.id + '→' + p.identityId);
    });
    all.temple.forEach(t => { if (t.sectId && !ids.sect.has(t.sectId)) add('temple.sectId→sect', t.id + '→' + t.sectId); });
    all.mural.forEach(m => {
      if (m.subjectId && enumIds.subject && !enumIds.subject.has(m.subjectId)) add('mural.subjectId→enum', m.id + '→' + m.subjectId);
      if (m.artSchoolId && enumIds.artSchool && !enumIds.artSchool.has(m.artSchoolId)) add('mural.artSchoolId→enum', m.id + '→' + m.artSchoolId);
    });

    // 关系表与行内数组的一致性
    let pm = []; try { pm = (await window.MuralAPI.list('personMural')).items || []; } catch (e) {}
    let pe = []; try { pe = (await window.MuralAPI.list('personEvent')).items || []; } catch (e) {}
    const relP = {}; pm.forEach(r => { if (ids.person.has(r.personId) && ids.mural.has(r.muralId)) (relP[r.muralId] = relP[r.muralId] || new Set()).add(r.personId); });
    let relMismatch = 0, relMiss = 0; const relEx = [];
    all.mural.forEach(m => {
      const a = new Set(m.personIds || []), b = relP[m.id] || new Set();
      if (a.size !== b.size || [...a].some(x => !b.has(x))) {
        relMismatch++;
        if (relEx.length < 6) relEx.push(m.id + ' row=' + a.size + ' rel=' + b.size);
      }
      if (b.size && !a.size) relMiss++;
    });
    const relPE = {}; pe.forEach(r => { if (ids.person.has(r.personId) && ids.event.has(r.eventId)) (relPE[r.eventId] = relPE[r.eventId] || new Set()).add(r.personId); });
    let peMismatch = 0;
    all.event.forEach(v => {
      const a = new Set(v.personIds || []), b = relPE[v.id] || new Set();
      if (a.size !== b.size || [...a].some(x => !b.has(x))) peMismatch++;
    });

    // 云端 payload 里是否有孤儿补丁
    const cfg = window.MURAL_CONFIG || {};
    let orphan = { count: 0, ex: [] }, payloadBytes = 0;
    try {
      const r = await fetch(cfg.supabaseUrl + '/rest/v1/overrides?id=eq.1&select=payload', { headers: { apikey: cfg.supabaseKey, Authorization: 'Bearer ' + cfg.supabaseKey } });
      const rows = await r.json();
      const p = rows[0].payload;
      payloadBytes = JSON.stringify(p).length;
      Object.keys(p.patches || {}).forEach(e => Object.keys(p.patches[e]).forEach(id => {
        if (!ids[e] || !ids[e].has(id)) { orphan.count++; if (orphan.ex.length < 6) orphan.ex.push(e + ':' + id); }
      }));
      (p.adds && Object.keys(p.adds).forEach ? [] : []);
    } catch (e) { orphan.error = String(e); }

    return {
      counts: Object.fromEntries(ents.map(e => [e, all[e].length])),
      relations: { personMural: pm.length, personEvent: pe.length },
      problems: P,
      relationDivergence: { muralRows: relMismatch, eventRows: peMismatch, muralRowEmptyButRelExists: relMiss, ex: relEx },
      orphanPatches: orphan,
      payloadBytes,
      enums: Object.fromEntries(Object.keys(enums).map(k => [k, (enums[k] || []).length]))
    };
  });

  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})();
