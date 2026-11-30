/* 一次性迁移：把「设为主图」写进 person.images 的壁画图清掉，
 * 改为在 personMural 关联行上打 isMain 标记。
 * 数据源：Supabase overrides 行（id=1）与本地 data/overrides.json（如存在）。
 * 用法：node tools/migrate_main_image.js --dry-run 先看明细，去掉参数执行。 */
'use strict';

const fs = require('fs');
const path = require('path');

const SUPABASE_URL = 'https://nxyzfdrahwmtphngssmy.supabase.co';
const SUPABASE_KEY = 'sb_publishable_V3zR0jiMGnUGasizsjhSww_aOBcZB7q';
const DRY_RUN = process.argv.includes('--dry-run');

/* ---------- 种子数据：壁画图集与关联行 ---------- */
const genSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'data.generated.js'), 'utf8');
const seed = JSON.parse(genSrc.match(/window\.MURAL_DATA = (\{[\s\S]*\});?/)[1]);

const muralImgs = {};   // muralId -> Set(图集+thumb)
const muralPersonIds = {}; // muralId -> personIds[]
seed.entities.mural.forEach(function (m) {
  const set = new Set((m.images || []).filter(Boolean));
  if (m.thumb) set.add(m.thumb);
  muralImgs[m.id] = set;
  muralPersonIds[m.id] = (m.personIds || []).slice();
});
const seedLinkId = {}; // personId|muralId -> 种子关联行 id
seed.entities.personMural.forEach(function (r) {
  seedLinkId[r.personId + '|' + r.muralId] = r.id;
});

function owningMuralId(src) {
  if (typeof src !== 'string' || src.indexOf('assets/murals/') !== 0) return null;
  for (const id in muralImgs) {
    if (muralImgs[id].has(src)) return id;
  }
  const m = src.match(/assets\/murals\/(?:thumb|detail|large)\/(M\d+)\./);
  return m ? m[1] : null;
}

function emptyDelta() { return { v: 1, adds: {}, patches: {}, dels: {} }; }

/* 对一份 overrides 视图计算迁移增量；viewMurals = 种子+远端合并后的 mural personIds，
 * 保证派生关联行 id（PM_<muralId>_<i>）与实际运行时的下标一致 */
function migrateDelta(view, viewMurals) {
  const delta = emptyDelta();
  const report = [];
  const persons = [];

  Object.keys((view.patches && view.patches.person) || {}).forEach(function (id) {
    const p = view.patches.person[id];
    if (p && Array.isArray(p.images)) persons.push({ id: id, images: p.images, src: 'patch' });
  });
  ((view.adds && view.adds.person) || []).forEach(function (row) {
    if (row && row.id && Array.isArray(row.images)) persons.push({ id: row.id, images: row.images, src: 'add' });
  });

  persons.forEach(function (entry) {
    const derived = entry.images.filter(function (s) { return typeof s === 'string' && s.indexOf('assets/murals/') === 0; });
    if (!derived.length) return;
    const own = entry.images.filter(function (s) { return derived.indexOf(s) < 0; });

    const byId = delta.patches.person = delta.patches.person || {};
    byId[entry.id] = Object.assign({}, byId[entry.id], { id: entry.id, images: own, thumb: own[0] || '' });

    /* 旧主图（images[0]）出自哪张壁画，就给哪条关联行打 isMain */
    const owner = owningMuralId(entry.images[0]);
    if (owner) {
      const personsOf = (viewMurals && viewMurals[owner]) || muralPersonIds[owner] || [];
      const linkId = seedLinkId[entry.id + '|' + owner] ||
        'PM_' + owner + '_' + Math.max(0, personsOf.indexOf(entry.id));
      const lById = delta.patches.personMural = delta.patches.personMural || {};
      lById[linkId] = Object.assign({}, lById[linkId], { id: linkId, isMain: true });
      report.push(entry.id + ' <- ' + owner + ' (' + linkId + '), 移除壁画图 ' + derived.length + ' 张');
    } else {
      report.push(entry.id + ' <- 未找到 owning mural, 移除壁画图 ' + derived.length + ' 张');
    }
  });
  return { delta: delta, report: report };
}

function mergeDelta(target, extra) {
  Object.keys(extra.dels || {}).forEach(function (e) {
    const list = target.dels[e] = target.dels[e] || [];
    (extra.dels[e] || []).forEach(function (id) { if (list.indexOf(id) < 0) list.push(id); });
  });
  Object.keys(extra.adds || {}).forEach(function (e) {
    const list = target.adds[e] = target.adds[e] || [];
    (extra.adds[e] || []).forEach(function (row) {
      const i = list.findIndex(function (r) { return r.id === row.id; });
      if (i < 0) list.push(row); else list[i] = Object.assign({}, list[i], row);
    });
  });
  Object.keys(extra.patches || {}).forEach(function (e) {
    const byId = target.patches[e] = target.patches[e] || {};
    const src = extra.patches[e] || {};
    Object.keys(src).forEach(function (id) { byId[id] = Object.assign({}, byId[id], src[id]); });
  });
  return target;
}

const headers = {
  apikey: SUPABASE_KEY,
  Authorization: 'Bearer ' + SUPABASE_KEY,
  'Content-Type': 'application/json'
};

async function main() {
  const res = await fetch(SUPABASE_URL + '/rest/v1/overrides?select=payload&id=eq.1', { headers: headers });
  if (!res.ok) throw new Error('fetch overrides failed: HTTP ' + res.status);
  const rows = await res.json();
  const remote = rows && rows[0] ? rows[0].payload : null;
  if (!remote || remote.v !== 1) throw new Error('云端无 overrides 数据');

  /* 种子 mural personIds 叠加上远端/本地 mural 补丁，得到运行时真实下标 */
  const viewMurals = JSON.parse(JSON.stringify(muralPersonIds));
  function overlayMurals(view) {
    Object.keys((view.patches && view.patches.mural) || {}).forEach(function (id) {
      const p = view.patches.mural[id];
      if (p && Array.isArray(p.personIds)) viewMurals[id] = p.personIds.slice();
    });
    ((view.adds && view.adds.mural) || []).forEach(function (row) {
      if (row && row.id) viewMurals[row.id] = (row.personIds || []).slice();
    });
  }
  overlayMurals(remote);

  const localPath = path.join(__dirname, '..', 'data', 'overrides.json');
  let local = null;
  if (fs.existsSync(localPath)) {
    local = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    overlayMurals(local);
  }

  const { delta, report } = migrateDelta(remote, viewMurals);
  console.log('--- 迁移明细（Supabase）---');
  report.forEach(function (line) { console.log('  ' + line); });
  if (!report.length) console.log('  （无需迁移的人物图片）');

  if (local) {
    const lr = migrateDelta(local, viewMurals);
    console.log('--- 迁移明细（本地 overrides.json）---');
    lr.report.forEach(function (line) { console.log('  ' + line); });
    if (!lr.report.length) console.log('  （无需迁移的人物图片）');
    mergeDelta(delta, lr.delta);
  }

  if (DRY_RUN) { console.log('\n[dry-run] 不写回'); return; }
  const merged = mergeDelta(JSON.parse(JSON.stringify(remote)), delta);
  const wres = await fetch(SUPABASE_URL + '/rest/v1/overrides', {
    method: 'POST',
    headers: Object.assign({}, headers, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify([{ id: 1, payload: merged, updated_at: new Date().toISOString() }])
  });
  if (!wres.ok) throw new Error('write back failed: HTTP ' + wres.status + ' ' + (await wres.text()));
  console.log('\nSupabase 已写回');

  if (local) {
    const localMerged = mergeDelta(local, delta);
    fs.writeFileSync(localPath, JSON.stringify(localMerged, null, 1));
    console.log('本地 data/overrides.json 已更新');
  }
}

main().catch(function (e) { console.error(e); process.exit(1); });
