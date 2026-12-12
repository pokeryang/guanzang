/* =============================================================================
 * 观·藏密壁画 — 数据接口层
 * -----------------------------------------------------------------------------
 * 所有页面只通过 window.MuralAPI 取数，不直接读本地变量。
 * 本地数据来自 js/data.generated.js（由 tools/import_data.py 从 Excel 生成）。
 * 后端就绪后设置 window.MURAL_CONFIG = { baseURL: 'https://api.example.com' }
 * 即可切换到真实接口；接口契约见下方 ENDPOINTS。
 *
 * ENDPOINTS（REST，均返回 JSON；列表返回 { items, total }）
 *   GET    /sects                  GET    /sects/:id
 *   POST   /sects                  PUT    /sects/:id          DELETE /sects/:id
 *   GET    /temples                GET    /temples/:id
 *   POST   /temples                PUT    /temples/:id        DELETE /temples/:id
 *   GET    /persons                GET    /persons/:id
 *   POST   /persons                PUT    /persons/:id        DELETE /persons/:id
 *   GET    /events                 GET    /events/:id
 *   POST   /events                 PUT    /events/:id         DELETE /events/:id
 *   GET    /murals                 GET    /murals/:id
 *   POST   /murals                 PUT    /murals/:id         DELETE /murals/:id
 *   GET    /relations/person-murals?personId=&muralId=
 *   GET    /relations/person-events?personId=&eventId=
 *   GET    /enums                  （地区 / 身份 / 题材 / 流派）
 *
 * 字段命名（与 PRD 数据表一一对应，camelCase；* 为必填）：
 *   sect   { id, name*, pinyin, founder, foundedYear, eraText, eraPrecision,
 *            motherTemple, templeCount, buddhaCount, intro, images[], thumb,
 *            sourceId, sources[], note }
 *   temple { id, name*, pinyin, builtYear, eraText, eraPrecision, regionId,
 *            lng, lat, builder, sectId, intro, images[], thumb,
 *            sourceId, sources[], note }
 *   person { id, name*, tibetanName, pinyin, identityId*, aliases, honorific,
 *            birthYear, eraText, eraPrecision, sectId, intro, muralStyle,
 *            model3dUrl, images[], thumb, sourceId, sources[], note }
 *   event  { id, name*, pinyin, year*, eraText, eraPrecision, regionId,
 *            personIds[], intro, images[], thumb, sourceId, sources[], note }
 *   mural  { id, name*, pinyin, images[]*, thumb, subjectId, personIds[],
 *            eventIds[], period, eraText, eraPrecision, templeId, location,
 *            artSchoolId, imageSource, sourceId, sources[], note }
 *   personMural { id, personId, muralId, image, sourceId, sources[], note }
 *   personEvent { id, personId, eventId, sourceId, sources[], note }
 *
 * 关联一律存 id：founder / motherTemple / builder / sectId / templeId /
 * personIds / eventIds / regionId / identityId / subjectId / artSchoolId。
 * 展示名称由页面按 id 反查，筛选直接比较 id。
 * ========================================================================== */

(function () {
  'use strict';

  var DATA = window.MURAL_DATA || {
    enums: { identity: [], subject: [], artSchool: [] },
    regions: [], sources: [],
    entities: { sect: [], temple: [], person: [], event: [], mural: [], personMural: [], personEvent: [] },
    meta: {}
  };

  var ENUMS = DATA.enums || { identity: [], subject: [], artSchool: [] };
  var REGIONS = DATA.regions || [];

  var CONFIG = window.MURAL_CONFIG || {};
  var state = {
    mode: CONFIG.baseURL ? 'http' : 'local',
    loading: false
  };
  /* 静态资源前缀：把数据里的 assets/... 改写到对象存储/CDN；留空则用仓库内文件 */
  var ASSET_BASE = String(CONFIG.assetBase || '').replace(/\/+$/, '');

  function clone(list) { return (list || []).map(function (row) { return Object.assign({}, row); }); }

  var store = {};
  ['sect', 'temple', 'person', 'event', 'mural', 'personMural', 'personEvent'].forEach(function (k) {
    store[k] = clone(DATA.entities && DATA.entities[k]);
  });
  var listeners = [];
  /* 壁画图片按 M 编号命名（large/M032.jpg、thumb/M032.jpg 是同一幅），
     其他实体引用壁画图时据此找回该壁画的封面焦点 */
  var focusIndexCache = null;
  function photoKeyOf(src) {
    var m = String(src || '').match(/\/(M\d+)\./);
    return m ? m[1] : '';
  }
  /* 换图/删图后，仍指向旧图的封面焦点要一起清掉，否则卡片会继续按旧图裁切 */
  function focusMatchesRow(f, row) {
    if (!f || !f.src) return false;
    var key = photoKeyOf(f.src);
    var srcs = [].concat(row.images || [], row.mainImage || '', row.thumb || '');
    return srcs.some(function (src) {
      return src === f.src || (key && photoKeyOf(src) === key);
    });
  }
  function invalidateCoverFocus(entity, id, payload) {
    if (entity !== 'mural' || !payload) return payload;
    var row = (store.mural || []).filter(function (r) { return r.id === id; })[0];
    if (!row) return payload;
    var merged = Object.assign({}, row, payload);
    if (!merged.thumb) merged.thumb = (merged.images || [])[0] || '';
    if (merged.coverFocus && !focusMatchesRow(merged.coverFocus, merged)) {
      return Object.assign({}, payload, { coverFocus: null });
    }
    return payload;
  }

  /* 远端增量异步合入后，通知界面「哪些实体已变化」再按需重渲染；
   * 否则首屏用种子数据渲染的列表会一直停留在旧值（如设主图刷新后又变回去）。 */
  var readyDone = false;
  var readyListeners = [];
  function fireReady(touched) {
    if (readyDone) return;
    readyDone = true;
    var map = touched || {};
    readyListeners.slice().forEach(function (fn) { try { fn(map); } catch (e) { console.error(e); } });
    readyListeners.length = 0;
    if (pendingRepair) {
      pendingRepair = false;
      setTimeout(function () {
        if (!canEdit()) { if (window.UI && window.UI.toast) window.UI.toast('登录后再执行 ?repair=1 修复'); return; }
        var n = repairRefs();
        if (window.UI && window.UI.toast) window.UI.toast(n ? '已修复 ' + n + ' 处悬空引用' : '未发现悬空引用');
        if (n) savePersist();
      }, 0);
    }
  }

  var PREFIX = { sect: 'S', temple: 'T', person: 'P', event: 'E', mural: 'M' };

  /* 新 id 取「当前视图 + 待写入增量 + 待删除」里的最大号 +1，
   * 避免删掉末尾记录后新建又复用同一个 id（待同步的删除会把新行一起带走）。
   * 写入已收进单管理员登录后，跨设备并发新建基本不会再出现。 */
  function nextId(entity) {
    var prefix = PREFIX[entity] || 'X';
    var used = {};
    function scan(list) {
      (list || []).forEach(function (row) { if (row && row.id) used[row.id] = 1; });
    }
    scan(store[entity]);
    scan(pending.adds[entity]);
    scan(persist.adds[entity]);
    (pending.dels[entity] || []).forEach(function (id) { used[id] = 1; });
    (persist.dels[entity] || []).forEach(function (id) { used[id] = 1; });
    var max = 0;
    Object.keys(used).forEach(function (id) {
      var m = new RegExp('^' + prefix + '(\\d+)$').exec(String(id));
      if (m) max = Math.max(max, +m[1]);
    });
    var width = entity === 'sect' ? 2 : 3;
    var n = max + 1;
    var id = prefix + String(n).padStart(width, '0');
    while (used[id]) { n++; id = prefix + String(n).padStart(width, '0'); }
    return id;
  }

  /* 上传/保存前把旧数据里残留的 Supabase 公开 URL 规范成 OSS 同路径，
   * 保证写回云端的永远只有 OSS 链接，不需要再定期镜像。 */
  var OSS_CDN = !/[?&]cdn=off(?:&|$)/.test(location.search);
  var SUPA_UPLOAD = /^https?:\/\/[^\/]+\.supabase\.co\/storage\/v1\/object\/public\/uploads\//;

  /* 展示用图片路径统一加资源前缀（只改写相对 assets/ 路径，http/data 原样返回） */
  function cd(url) {
    if (typeof url !== 'string') return url;
    if (OSS_CDN && ASSET_BASE && SUPA_UPLOAD.test(url)) {
      return ASSET_BASE + '/uploads/' + url.replace(SUPA_UPLOAD, '');
    }
    if (!ASSET_BASE || url.indexOf('assets/') !== 0) return url;
    return ASSET_BASE + '/' + url.slice(7);
  }
  /* 保存前递归规范化图片地址（只处理以 Supabase uploads 开头的字符串） */
  function normalizeUploadUrls(node) {
    if (typeof node === 'string') {
      return OSS_CDN && ASSET_BASE && SUPA_UPLOAD.test(node)
        ? ASSET_BASE + '/uploads/' + node.replace(SUPA_UPLOAD, '')
        : node;
    }
    if (node && typeof node === 'object') {
      Object.keys(node).forEach(function (k) { node[k] = normalizeUploadUrls(node[k]); });
    }
    return node;
  }
  function rowAssetBase(row) {
    if (!row) return row;
    if (row.thumb) row.thumb = cd(row.thumb);
    if (row.mainImage) row.mainImage = cd(row.mainImage);
    if (row.model3dUrl) row.model3dUrl = cd(row.model3dUrl);
    if (row.image) row.image = cd(row.image);
    if (Array.isArray(row.images)) row.images = row.images.map(cd);
    return row;
  }
  function applyAssetBase() {
    if (!ASSET_BASE) return;
    Object.keys(store).forEach(function (k) { (store[k] || []).forEach(rowAssetBase); });
  }

  function request(path, options) {
    var base = (window.MURAL_CONFIG && window.MURAL_CONFIG.baseURL || '').replace(/\/$/, '');
    if (!base) return Promise.resolve(null);
    return fetch(base + path, Object.assign({
      headers: { 'Content-Type': 'application/json' }
    }, options)).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + path);
      return res.status === 204 ? null : res.json();
    });
  }

  function emit() {
    focusIndexCache = null;
    listeners.forEach(function (fn) { try { fn(); } catch (e) { console.error(e); } });
  }

  /* ------------------------------ 关联同步 ------------------------------ */
  /* isMain 标记「该壁画是此人物的主图」，存在 personMural 行上；
   * 重建关联行时必须保留，否则壁画改字段后主图标记会丢。 */
  function syncMuralPersons(mural) {
    var wasMain = {};
    store.personMural.forEach(function (r) {
      if (r.muralId === mural.id && r.isMain) wasMain[r.personId] = 1;
    });
    store.personMural = store.personMural.filter(function (r) { return r.muralId !== mural.id; });
    (mural.personIds || []).forEach(function (pid, i) {
      store.personMural.push({
        id: 'PM_' + mural.id + '_' + i,
        personId: pid,
        muralId: mural.id,
        isMain: !!wasMain[pid],
        image: mural.thumb || (mural.images || [])[0] || '',
        sourceId: mural.sourceId || null,
        sources: mural.sources || [],
        note: ''
      });
    });
  }

  function mainMuralIdOf(personId) {
    var hit = store.personMural.filter(function (r) { return r.personId === personId && r.isMain; })[0];
    return hit ? hit.muralId : null;
  }

  function syncEventPersons(event) {
    store.personEvent = store.personEvent.filter(function (r) { return r.eventId !== event.id; });
    (event.personIds || []).forEach(function (pid, i) {
      store.personEvent.push({
        id: 'PE_' + event.id + '_' + i,
        personId: pid,
        eventId: event.id,
        sourceId: event.sourceId || null,
        sources: event.sources || [],
        note: ''
      });
    });
  }

  function removeRow(entity, id) {
    store[entity] = store[entity].filter(function (r) { return r.id !== id; });
    if (entity === 'mural') store.personMural = store.personMural.filter(function (r) { return r.muralId !== id; });
    if (entity === 'event') store.personEvent = store.personEvent.filter(function (r) { return r.eventId !== id; });
    if (entity === 'person') {
      store.personMural = store.personMural.filter(function (r) { return r.personId !== id; });
      store.personEvent = store.personEvent.filter(function (r) { return r.personId !== id; });
    }
  }

  /* 删除实体后清理其他表里指向它的 id（关联字段一律存 id，不清理就会留下悬空键：
   * 编辑下拉里露出裸 id、按人物筛选出现永远空结果的选项）。返回需要持久化的补丁。 */
  function scrubRefs(entity, id) {
    var changes = [];
    function patchRow(e, row, payload) {
      Object.assign(row, payload);
      if (e === 'mural') syncMuralPersons(row);
      if (e === 'event') syncEventPersons(row);
      changes.push({ entity: e, id: row.id, payload: payload });
    }
    if (entity === 'person') {
      store.mural.forEach(function (m) {
        var ids = m.personIds || [];
        if (ids.indexOf(id) < 0) return;
        patchRow('mural', m, { personIds: ids.filter(function (x) { return x !== id; }) });
      });
      store.event.forEach(function (ev) {
        var ids = ev.personIds || [];
        if (ids.indexOf(id) < 0) return;
        patchRow('event', ev, { personIds: ids.filter(function (x) { return x !== id; }) });
      });
      store.sect.forEach(function (s) { if (s.founder === id) patchRow('sect', s, { founder: '' }); });
      store.temple.forEach(function (t) { if (t.builder === id) patchRow('temple', t, { builder: '' }); });
    } else if (entity === 'temple') {
      store.mural.forEach(function (m) { if (m.templeId === id) patchRow('mural', m, { templeId: '' }); });
      store.sect.forEach(function (s) { if (s.motherTemple === id) patchRow('sect', s, { motherTemple: '' }); });
    } else if (entity === 'sect') {
      store.temple.forEach(function (t) { if (t.sectId === id) patchRow('temple', t, { sectId: '' }); });
      store.person.forEach(function (p) { if (p.sectId === id) patchRow('person', p, { sectId: '' }); });
    } else if (entity === 'event') {
      store.mural.forEach(function (m) {
        var ids = m.eventIds || [];
        if (ids.indexOf(id) < 0) return;
        patchRow('mural', m, { eventIds: ids.filter(function (x) { return x !== id; }) });
      });
    }
    return changes;
  }

  /* ?repair=1：修历史数据里已悬空的引用（删除功能早期没做级联）。 */
  function repairRefs() {
    var has = { person: {}, event: {}, temple: {}, sect: {}, mural: {} };
    Object.keys(has).forEach(function (e) { (store[e] || []).forEach(function (r) { has[e][r.id] = 1; }); });
    var fixed = 0;
    function patch(e, row, payload) {
      Object.assign(row, payload);
      if (e === 'mural') syncMuralPersons(row);
      if (e === 'event') syncEventPersons(row);
      var byId = persist.patches[e] = persist.patches[e] || {};
      byId[row.id] = Object.assign({}, byId[row.id], payload, { id: row.id });
      recordPatch(e, row.id, payload);
      fixed++;
    }
    store.mural.forEach(function (m) {
      var pids = (m.personIds || []).filter(function (x) { return has.person[x]; });
      if (pids.length !== (m.personIds || []).length) patch('mural', m, { personIds: pids });
      var eids = (m.eventIds || []).filter(function (x) { return has.event[x]; });
      if (eids.length !== (m.eventIds || []).length) patch('mural', m, { eventIds: eids });
      if (m.templeId && !has.temple[m.templeId]) patch('mural', m, { templeId: '' });
    });
    store.event.forEach(function (ev) {
      var pids = (ev.personIds || []).filter(function (x) { return has.person[x]; });
      if (pids.length !== (ev.personIds || []).length) patch('event', ev, { personIds: pids });
    });
    store.sect.forEach(function (s) {
      var pay = {};
      if (s.founder && !has.person[s.founder]) pay.founder = '';
      if (s.motherTemple && !has.temple[s.motherTemple]) pay.motherTemple = '';
      if (Object.keys(pay).length) patch('sect', s, pay);
    });
    store.temple.forEach(function (t) {
      var pay = {};
      if (t.builder && !has.person[t.builder]) pay.builder = '';
      if (t.sectId && !has.sect[t.sectId]) pay.sectId = '';
      if (Object.keys(pay).length) patch('temple', t, pay);
    });
    store.person.forEach(function (p) {
      if (p.sectId && !has.sect[p.sectId]) patch('person', p, { sectId: '' });
    });
    return fixed;
  }

  /* --------------------------- 修改持久化 ---------------------------
   * 新增 / 修改 / 删除作为增量存到后端（tools/server.py 写入 data/overrides.json，
   * 并同步 js/data.overrides.js 供启动时同步加载），所有浏览器共享；
   * 后端不可用时退回 localStorage，只保存在本机浏览器。 */
  var PENDING_KEY = 'mural.pending.v1';
  /* 云端增量在本机的缓存：刷新时先用它渲染最新值，后台再拉云端校准，避免先闪旧种子数据。
   * v2：存量图片 URL 已迁到 OSS，丢掉 v1 缓存里残留的 Supabase 地址。 */
  var CLOUD_CACHE_KEY = 'mural.cloud.v2';
  /* 旧版把整份快照写进 localStorage；整份回写会覆盖其他页面/设备的改动，仅清理不再读取 */
  var STORE_KEY = 'mural.local.v1';
  var API_BASE = '/api';
  var FILE_MODE = location.protocol === 'file:';
  /* GitHub Pages 上没有 Python 后端，改用 Supabase REST 保存增量（表 overrides 单行 jsonb） */
  var SUPABASE_URL = String(CONFIG.supabaseUrl || 'https://nxyzfdrahwmtphngssmy.supabase.co').replace(/\/+$/, '');
  var SUPABASE_KEY = CONFIG.supabaseKey || 'sb_publishable_V3zR0jiMGnUGasizsjhSww_aOBcZB7q';
  var backend = 'local';
  /* 云端行的乐观锁版本；读不到 rev 列时说明硬化 SQL 还没执行，退回旧的整行 upsert */
  var cloudRev = 0;
  var hasRevColumn = false;
  var pendingRepair = /[?&]repair=1(&|$)/.test(location.search);

  function auth() { return window.MuralAuth || null; }
  function canEdit() { var a = auth(); return a ? a.canEdit() : true; }
  function authToken() { var a = auth(); return a && a.token ? a.token() : null; }
  function blockedReadOnly() {
    if (window.UI && window.UI.toast) window.UI.toast('当前为只读浏览，登录后才能编辑');
    return Promise.reject(new Error('read-only'));
  }
  /* persist = 页面读到的完整视图；pending = 本页尚未确认写入云端的增量。
   * 云端保存只提交 pending，并与云端行做合并，避免旧页面用整份快照冲掉别人的改动。 */
  var persist = { v: 1, adds: {}, patches: {}, dels: {} };
  var pending = { v: 1, adds: {}, patches: {}, dels: {} };
  var saveQueue = Promise.resolve();
  var saveQueued = false;
  var saveFailToastShown = false;

  /* --------------------------- 同步状态提示条 ---------------------------
   * 成功后自动消失；失败/本地文件模式常驻，避免「改了却没进数据库」无感知。 */
  function syncBar() {
    var bar = document.getElementById('syncWarning');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'syncWarning';
    bar.className = 'sync-warning';
    bar.innerHTML = '<span class="sync-warning__text"></span>' +
      '<button class="sync-warning__retry" type="button" hidden>重试同步</button>';
    bar.querySelector('.sync-warning__retry').addEventListener('click', function () {
      var btn = this;
      if (btn.disabled) return;
      btn.disabled = true;
      btn.textContent = '重试中…';
      Promise.resolve(retrySync()).then(function () {
        btn.disabled = false;
        btn.textContent = '重试同步';
      }, function () {
        btn.disabled = false;
        btn.textContent = '重试同步';
      });
    });
    document.body.appendChild(bar);
    return bar;
  }

  function showSyncWarning(text, retry) {
    var bar = syncBar();
    bar.querySelector('.sync-warning__text').textContent = text;
    bar.querySelector('.sync-warning__retry').hidden = !retry;
    bar.classList.add('is-on');
  }

  function hideSyncWarning() {
    var bar = document.getElementById('syncWarning');
    if (bar) bar.classList.remove('is-on');
  }

  function blockedInFileMode() {
    showSyncWarning('当前以本地文件（file://）打开，增删改不会写入数据库。', false);
    if (window.UI && window.UI.toast) window.UI.toast('未写入数据库：请用 8777 端口地址打开本站');
    return Promise.reject(new Error('本地文件模式不写入数据库，请改用 http://127.0.0.1:8777 打开'));
  }

  function emptyDelta() { return { v: 1, adds: {}, patches: {}, dels: {} }; }

  function mergeDelta(target, extra) {
    if (!extra || extra.v !== 1) return target;
    Object.keys(extra.dels || {}).forEach(function (entity) {
      var ids = extra.dels[entity] || [];
      var list = target.dels[entity] = target.dels[entity] || [];
      ids.forEach(function (id) {
        if (list.indexOf(id) < 0) list.push(id);
        if (target.patches[entity]) delete target.patches[entity][id];
        if (target.adds[entity]) target.adds[entity] = target.adds[entity].filter(function (r) { return r.id !== id; });
      });
    });
    Object.keys(extra.adds || {}).forEach(function (entity) {
      var list = target.adds[entity] = target.adds[entity] || [];
      (extra.adds[entity] || []).forEach(function (row) {
        if (!row || !row.id) return;
        var i = list.findIndex(function (r) { return r.id === row.id; });
        if (i < 0) list.push(Object.assign({}, row));
        else list[i] = Object.assign({}, row);
      });
    });
    Object.keys(extra.patches || {}).forEach(function (entity) {
      var byId = target.patches[entity] = target.patches[entity] || {};
      var src = extra.patches[entity] || {};
      Object.keys(src).forEach(function (id) {
        byId[id] = Object.assign({}, byId[id], src[id]);
      });
    });
    return target;
  }

  /* 补丁指向的行可能已被删掉（改过主图又删了人/壁画）：这些补丁永远读不到，
   * 只会让云端 payload 越积越脏。写回前按「基础数据 + 新增行 - 已删行」裁掉。 */
  function pruneOrphanPatches(delta) {
    Object.keys(delta.patches || {}).forEach(function (entity) {
      var known = {};
      ((DATA.entities || {})[entity] || []).forEach(function (row) {
        if (row && row.id) known[row.id] = 1;
      });
      ((delta.adds || {})[entity] || []).forEach(function (row) {
        if (row && row.id) known[row.id] = 1;
      });
      (delta.dels[entity] || []).forEach(function (id) { delete known[id]; });
      var bag = delta.patches[entity] || {};
      Object.keys(bag).forEach(function (id) {
        if (!known[id]) delete bag[id];
      });
      if (!Object.keys(bag).length) delete delta.patches[entity];
    });
  }

  function isEmptyDelta(d) {
    var has = function (obj) {
      return Object.keys(obj || {}).some(function (k) {
        var v = obj[k];
        return Array.isArray(v) ? v.length > 0 : v && Object.keys(v).length > 0;
      });
    };
    return !has(d.adds) && !has(d.patches) && !has(d.dels);
  }

  /* 只记录本页实际改动，云端保存时用它覆盖到最新远端数据之上 */
  function recordAdd(entity, row) {
    (pending.adds[entity] = pending.adds[entity] || []).push(Object.assign({}, row));
  }

  function recordPatch(entity, id, payload) {
    var adds = pending.adds[entity] || [];
    var addIdx = adds.findIndex(function (r) { return r.id === id; });
    if (addIdx >= 0) {
      /* 本页新建、云端还没见过的记录：直接改增量里的整行 */
      adds[addIdx] = Object.assign({}, adds[addIdx], payload, { id: id });
      return;
    }
    var byId = pending.patches[entity] = pending.patches[entity] || {};
    byId[id] = Object.assign({}, byId[id], payload, { id: id });
  }

  function recordDel(entity, id) {
    (pending.dels[entity] = pending.dels[entity] || []).push(id);
    if (pending.patches[entity]) delete pending.patches[entity][id];
    if (pending.adds[entity]) pending.adds[entity] = pending.adds[entity].filter(function (r) { return r.id !== id; });
  }

  /* 写入成功后从 pending 中扣掉已确认的部分；期间新增的改动保留给下一次保存 */
  function subtractDelta(target, done) {
    Object.keys(done.dels || {}).forEach(function (entity) {
      var ids = done.dels[entity] || [];
      target.dels[entity] = (target.dels[entity] || []).filter(function (id) { return ids.indexOf(id) < 0; });
      if (!target.dels[entity].length) delete target.dels[entity];
    });
    Object.keys(done.adds || {}).forEach(function (entity) {
      var saved = done.adds[entity] || [];
      target.adds[entity] = (target.adds[entity] || []).filter(function (row) {
        var hit = saved.filter(function (r) { return r.id === row.id; })[0];
        /* 写回期间又改过的同一行保留，交给下一次保存 */
        return !hit || JSON.stringify(hit) !== JSON.stringify(row);
      });
      if (!target.adds[entity].length) delete target.adds[entity];
    });
    Object.keys(done.patches || {}).forEach(function (entity) {
      var byId = done.patches[entity] || {};
      Object.keys(byId).forEach(function (id) {
        var cur = target.patches[entity] && target.patches[entity][id];
        if (!cur) return;
        Object.keys(byId[id]).forEach(function (field) {
          if (JSON.stringify(cur[field]) === JSON.stringify(byId[id][field])) delete cur[field];
        });
        if (!Object.keys(cur).length) delete target.patches[entity][id];
      });
      if (target.patches[entity] && !Object.keys(target.patches[entity]).length) delete target.patches[entity];
    });
  }

  var hadLocalPending = false;

  function cacheCloud(delta) {
    if (!delta || delta.v !== 1) return;
    try { window.localStorage.setItem(CLOUD_CACHE_KEY, JSON.stringify(delta)); } catch (e) {}
  }

  function loadPersist() {
    if (window.MURAL_OVERRIDES && window.MURAL_OVERRIDES.v === 1) {
      persist = mergeDelta(emptyDelta(), window.MURAL_OVERRIDES);
    }
    /* 上次拉到的云端增量先合入：刷新时首屏直接是最新值，不再先闪旧种子数据 */
    try {
      var cloudRaw = window.localStorage.getItem(CLOUD_CACHE_KEY);
      if (cloudRaw) mergeDelta(persist, JSON.parse(cloudRaw));
    } catch (e) { /* 缓存损坏时忽略，仍走云端拉取 */ }
    /* 上次没写进云端/后端的增量，叠加到视图并保留在 pending 里等联网后补推 */
    try {
      var raw = window.localStorage.getItem(PENDING_KEY);
      if (raw) {
        var saved = JSON.parse(raw);
        mergeDelta(pending, saved);
        mergeDelta(persist, saved);
        hadLocalPending = true;
      }
      /* 旧版整份快照与新逻辑冲突（回写会覆盖他人改动），直接丢弃 */
      window.localStorage.removeItem(STORE_KEY);
    } catch (e) { /* 隐私模式或数据损坏时忽略 */ }
  }

  function notifySaveFailed() {
    if (saveFailToastShown) return;
    saveFailToastShown = true;
    if (window.UI && window.UI.toast) window.UI.toast('保存失败：改动已暂存本机，联网后会自动重试');
  }

  function savePersist() {
    persist.v = 1;
    pending.v = 1;
    if (FILE_MODE) {
      showSyncWarning('当前以本地文件（file://）打开，修改不会同步到数据库。', false);
      try { window.localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch (e) {}
      return Promise.resolve(false);
    }
    /* 批量修改会连续触发几十上百次：合并成一轮，执行时再取当时最新的 pending */
    /* 访客只读：本机暂存不推送（登录后调用重试即可补同步） */
    if (!canEdit()) return Promise.resolve(false);
    if (saveQueued) return saveQueue;
    saveQueued = true;
    saveQueue = saveQueue.then(function () {
      saveQueued = false;
      var snapshot = JSON.parse(JSON.stringify(pending));
      if (isEmptyDelta(snapshot)) { hideSyncWarning(); return true; }
      return backend === 'supabase' ? supabaseSave(snapshot) : localSave(snapshot);
    });
    return saveQueue;
  }

  function localSave(snapshot) {
    return fetch(API_BASE + '/overrides', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(persist)
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      subtractDelta(pending, snapshot);
      try { window.localStorage.removeItem(PENDING_KEY); } catch (e) {}
      saveFailToastShown = false;
      hideSyncWarning();
      return true;
    }).catch(function (err) {
      console.warn('后端保存失败，改存本机浏览器', err);
      showSyncWarning('本次修改尚未同步到数据库（已暂存本机浏览器）。', true);
      try { window.localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch (e) {
        if (window.UI && window.UI.toast) window.UI.toast('保存失败：浏览器存储空间不足');
      }
      notifySaveFailed();
      return false;
    });
  }

  function supabaseHeaders(extra, token) {
    return Object.assign({
      apikey: SUPABASE_KEY,
      /* 写入用登录用户的 access token（hardening.sql 后 anon 只能读）；
       * 读取未登录时退回 publishable key */
      Authorization: 'Bearer ' + (token || authToken() || SUPABASE_KEY),
      'Content-Type': 'application/json'
    }, extra || {});
  }

  /* --------------------------- 图片存储 ---------------------------
   * 上传走 Edge Function 换 OSS 预签名 PUT URL，浏览器直传华东 OSS：
   * AccessKey 只存在于服务端环境变量，前端数据里只保存公开 URL。 */
  var UPLOAD_FN = SUPABASE_URL + '/functions/v1/oss-upload-url';
  function uploadImage(blob) {
    var type = blob.type || 'image/jpeg';
    var a = auth();
    var ready = a && a.ensureFresh ? a.ensureFresh() : Promise.resolve(authToken());
    return ready.then(function (token) {
      return fetch(UPLOAD_FN, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: 'Bearer ' + (token || SUPABASE_KEY),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ type: type, size: blob.size || 0 })
      });
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || !data.uploadUrl) throw new Error('上传失败：' + (data.error || ('HTTP ' + res.status)));
        return data;
      });
    }).then(function (data) {
      return fetch(data.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': data.contentType || type },
        body: blob
      }).then(function (res) {
        if (!res.ok) throw new Error('上传失败 HTTP ' + res.status);
        return data.publicUrl;
      });
    });
  }

  function dataUrlToBlob(uri) {
    var comma = uri.indexOf(',');
    var mime = (uri.slice(0, comma).match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
    var bin = window.atob(uri.slice(comma + 1));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  /* 旧版本/离线时暂存的改动里可能还夹着 data: 图片：写入云端前统一转成文件 URL。
   * 同一串只传一次；任何一张上传失败就整体失败，pending 原样保留等下次再试。 */
  function externalizeImages(node, memo) {
    if (typeof node === 'string') {
      if (node.indexOf('data:image') !== 0) return Promise.resolve(node);
      if (memo[node]) return memo[node];
      memo[node] = uploadImage(dataUrlToBlob(node)).then(null, function (err) {
        delete memo[node];
        throw err;
      });
      return memo[node];
    }
    if (node && typeof node === 'object') {
      var keys = Object.keys(node);
      return keys.reduce(function (chain, key) {
        return chain.then(function () {
          return externalizeImages(node[key], memo);
        }).then(function (v) { node[key] = v; });
      }, Promise.resolve()).then(function () { return node; });
    }
    return Promise.resolve(node);
  }

  /* 读云端行：优先连 rev 一起读（乐观锁需要）；硬化 SQL 还没执行时退回只读 payload。 */
  function readOverrides(cols) {
    return fetch(SUPABASE_URL + '/rest/v1/overrides?select=' + cols + '&id=eq.1', {
      headers: supabaseHeaders()
    }).then(function (res) {
      if (!res.ok) return { error: res.status };
      return res.json().then(function (rows) { return { rows: rows }; });
    });
  }
  function supabaseFetch() {
    return readOverrides('payload,rev').then(function (out) {
      if (!out.error) {
        hasRevColumn = true;
        var row = out.rows && out.rows[0];
        return { payload: row ? (row.payload || null) : null, rev: row && typeof row.rev === 'number' ? row.rev : 0 };
      }
      return readOverrides('payload').then(function (out2) {
        if (out2.error) throw new Error('HTTP ' + out2.error);
        hasRevColumn = false;
        var row2 = out2.rows && out2.rows[0];
        return { payload: row2 ? (row2.payload || null) : null, rev: 0 };
      });
    });
  }

  function applySaveOk(merged, snapshot) {
    cacheCloud(merged);
    subtractDelta(pending, snapshot);
    try { window.localStorage.removeItem(PENDING_KEY); } catch (e) {}
    saveFailToastShown = false;
    hideSyncWarning();
    return true;
  }

  /* 先读云端行，把本页增量合并上去再写回：只改自己动过的字段，
   * 不会把其他页面/设备刚保存的保存程度等改动覆盖掉。
   * 带 rev 条件更新（CAS）：写前读到的 rev 变了就重读重试，避免两个页面互相覆盖。 */
  function supabaseSave(snapshot) {
    var a = auth();
    var ready = a && a.ensureFresh ? a.ensureFresh() : Promise.resolve(null);
    return ready.then(function (token) {
      return attemptSave(token, snapshot, 0);
    }).catch(function (err) {
      console.warn('Supabase 保存失败，改存本机浏览器', err);
      showSyncWarning('本次修改尚未同步到云端（已暂存本机浏览器，联网后自动重试）。', true);
      try { window.localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch (e) {}
      notifySaveFailed();
      return false;
    });
  }

  function attemptSave(token, snapshot, attempt) {
    var merged;
    return supabaseFetch().then(function (remote) {
      merged = remote.payload && remote.payload.v === 1 ? mergeDelta(emptyDelta(), remote.payload) : emptyDelta();
      mergeDelta(merged, snapshot);
      normalizeUploadUrls(merged);
      pruneOrphanPatches(merged);
      cloudRev = remote.rev;
      /* 云端本体已无内联图，这一步主要清理旧暂存/历史数据里残留的 data: 图片，
       * 转存成 OSS 文件后再落库；任何一张失败都宁可整轮失败也不写回 base64 */
      return externalizeImages(merged, {});
    }).then(function () {
      if (!hasRevColumn) return legacyUpsert(merged, snapshot);
      return fetch(SUPABASE_URL + '/rest/v1/overrides?id=eq.1&rev=eq.' + cloudRev, {
        method: 'PATCH',
        headers: supabaseHeaders({ Prefer: 'return=representation' }, token),
        body: JSON.stringify({ payload: merged })
      }).then(function (res) {
        if (!res.ok) return res.text().then(function (t) { throw new Error(t || ('HTTP ' + res.status)); });
        return res.json();
      }).then(function (rows) {
        if (rows && rows.length) {
          cloudRev = typeof rows[0].rev === 'number' ? rows[0].rev : cloudRev + 1;
          return applySaveOk(merged, snapshot);
        }
        if (attempt >= 2) throw new Error('保存冲突：云端已被更新，请重试');
        return attemptSave(token, snapshot, attempt + 1);
      });
    });
  }

  /* 硬化 SQL 未执行时的旧写入口：整行 upsert（没有并发保护，仅作过渡） */
  function legacyUpsert(merged, snapshot) {
    return fetch(SUPABASE_URL + '/rest/v1/overrides', {
      method: 'POST',
      headers: supabaseHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }, authToken()),
      body: JSON.stringify([{ id: 1, payload: merged, updated_at: new Date().toISOString() }])
    }).then(function (res) {
      if (!res.ok) return res.text().then(function (t) { throw new Error(t || ('HTTP ' + res.status)); });
      return applySaveOk(merged, snapshot);
    });
  }

  /* 本地后端可用就用它；GitHub Pages / Cloudflare Pages 等纯静态环境自动切到 Supabase。
   * 静态托管常把未知路径回落到 index.html（200 text/html），必须校验 JSON 与数据结构，
   * 否则会误判「本地后端在线」，既不读云端、保存也写进空处。 */
  function probeBackend() {
    if (FILE_MODE) { window.MURAL_BACKEND = 'local'; return; }
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 1200);
    fetch(API_BASE + '/overrides', { method: 'GET', signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) {
        clearTimeout(timer);
        var ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!res.ok || ct.indexOf('json') < 0) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (j) {
        if (!j || typeof j !== 'object' || (j.v !== 1 && !j.adds && !j.patches && !j.dels)) {
          throw new Error('not overrides payload');
        }
        backend = 'local';
        window.MURAL_BACKEND = 'local';
        if (hadLocalPending) savePersist();
        fireReady({});
      })
      .catch(function () {
        clearTimeout(timer);
        backend = 'supabase';
        window.MURAL_BACKEND = 'supabase';
        pullCloud(0);
      });
  }

  /* 把远端增量合入当前视图；返回有变化的实体表 */
  function applyRemote(remote) {
    var touched = {};
    var payload = remote.payload;
    cloudRev = remote.rev || 0;
    if (payload && payload.v === 1) {
      ['adds', 'patches', 'dels'].forEach(function (k) {
        Object.keys(payload[k] || {}).forEach(function (e) { touched[e] = 1; });
      });
      mergeDelta(persist, payload);
      cacheCloud(payload);
      applyPersist();
      applyAssetBase();
      emit();
    }
    return touched;
  }

  /* 拉云端增量：失败先静默重试一次（手机首屏图片占满连接时偶发超时），
   * 仍失败才提示，且只提示能编辑的管理员——普通访客不能写入，继续用本机缓存渲染即可，
   * 不该看到开发期才需要的同步提示。 */
  function pullCloud(attempt) {
    return supabaseFetch().then(function (remote) {
      var touched = applyRemote(remote);
      if (hadLocalPending) savePersist();
      hideSyncWarning();
      fireReady(touched);
      return true;
    }).catch(function (err) {
      console.warn('Supabase 读取失败', err);
      if (attempt < 1) {
        return new Promise(function (resolve) { setTimeout(resolve, 3000); })
          .then(function () { return pullCloud(attempt + 1); });
      }
      if (canEdit()) {
        showSyncWarning('云端数据读取失败，当前显示本机缓存，稍后会自动重试。', true);
      }
      fireReady({});
      return false;
    });
  }

  /* 手动「重试同步」：先重读云端，再把本机暂存的改动推上去 */
  function retrySync() {
    return pullCloud(1).then(function () { return savePersist(); });
  }

  function applyPersist() {
    Object.keys(persist.dels).forEach(function (entity) {
      (persist.dels[entity] || []).forEach(function (id) { removeRow(entity, id); });
    });
    Object.keys(persist.adds).forEach(function (entity) {
      (persist.adds[entity] || []).forEach(function (row) {
        if (!row || !row.id) return;
        if (store[entity].some(function (r) { return r.id === row.id; })) return;
        store[entity].push(Object.assign({}, row));
        if (entity === 'mural') syncMuralPersons(row);
        if (entity === 'event') syncEventPersons(row);
      });
    });
    /* 关联行补丁必须先于 mural/event 补丁应用：后者触发 syncMuralPersons 重建，
     * 会按重建时行上的 isMain 保留标记；顺序反了标记会落到已被移除的旧行上 */
    var patchKeys = Object.keys(persist.patches).sort(function (a, b) {
      var rank = function (e) { return (e === 'personMural' || e === 'personEvent') ? 0 : 1; };
      return rank(a) - rank(b);
    });
    patchKeys.forEach(function (entity) {
      var byId = persist.patches[entity] || {};
      Object.keys(byId).forEach(function (id) {
        var idx = store[entity].findIndex(function (r) { return r.id === id; });
        if (idx < 0) return;
        var patch = byId[id];
        /* 补丁是整行快照：早于转台视频接入时保存的旧补丁会把空 model3dUrl 一并存到云端，
           从而盖掉基础数据里随代码下发的视频。转台视频不经编辑表单维护，
           空串按「未设置」处理，继承基础数据；下次保存时会把实际地址补进补丁。 */
        if (entity === 'person' && patch && patch.model3dUrl === '' && store[entity][idx].model3dUrl) {
          patch = Object.assign({}, patch);
          delete patch.model3dUrl;
        }
        store[entity][idx] = Object.assign({}, store[entity][idx], patch, { id: id });
        if (entity === 'mural') syncMuralPersons(store[entity][idx]);
        if (entity === 'event') syncEventPersons(store[entity][idx]);
      });
    });
  }

  loadPersist();
  applyPersist();
  applyAssetBase();
  /* 本机待同步增量由 probeBackend 在确认后端后补推，避免用旧视图抢写云端 */

  if (FILE_MODE) {
    var warnFileMode = function () {
      showSyncWarning('当前以本地文件（file://）打开，增删改不会写入数据库。', false);
    };
    if (document.body) warnFileMode();
    else document.addEventListener('DOMContentLoaded', warnFileMode);
    fireReady({});
  } else {
    probeBackend();
  }

  /* ------------------------------- API ------------------------------- */

  function localList(entity, filter) {
    var rows = store[entity] || [];
    if (filter) {
      rows = rows.filter(function (row) {
        return Object.keys(filter).every(function (k) {
          if (filter[k] === undefined || filter[k] === null || filter[k] === '') return true;
          var val = row[k];
          if (Array.isArray(val)) return val.indexOf(filter[k]) >= 0;
          return String(val) === String(filter[k]);
        });
      });
    }
    return { items: rows.slice(), total: rows.length };
  }

  /* 审核期首页可见性：默认只展示白名单，行上的 visible 字段（后台「首页展示」）可覆盖。
     仅列表渲染时过滤；详情按 id 取数，关联入口仍可正常打开被隐藏的条目。 */
  var HOME_EVENT_IDS = {};
  ['E001', 'E002', 'E003', 'E004', 'E005', 'E008', 'E009', 'E010', 'E011',
   'E012', 'E013', 'E015', 'E018', 'E019', 'E020', 'E021', 'E022', 'E023',
   'E024', 'E025', 'E026', 'E027', 'E028', 'E029', 'E030', 'E031', 'E033',
   'E034', 'E037', 'E051', 'E052', 'E054', 'E057', 'E067', 'E069', 'E089',
   'E090', 'E095', 'E099', 'E113', 'E123'].forEach(function (id) { HOME_EVENT_IDS[id] = 1; });
  var HOME_PERSON_NAMES = {};
  ['让炯多杰', '帝洛巴', '那洛巴', '无垢友', '马尔曲杰', '拉钦·贡巴饶赛']
    .forEach(function (name) { HOME_PERSON_NAMES[name] = 1; });

  /* 有自己上传的图片（排除占位图与壁画兜底图），或有 360° 视频（视频帧即卡片图）；
     这两类之外的人物才走六人白名单 */
  function hasOwnMedia(row) {
    if (row.model3dUrl) return true;
    return (row.images || []).some(function (s) {
      return s && String(s).indexOf('placeholder') < 0 && !/\/M\d+\./.test(String(s));
    });
  }

  function homeVisible(entity, row) {
    if (!row) return false;
    if (row.visible === true) return true;
    if (row.visible === false) return false;
    if (entity === 'event') return !!HOME_EVENT_IDS[row.id];
    if (entity === 'person') return !!HOME_PERSON_NAMES[row.name] || hasOwnMedia(row);
    return true;
  }

  var API = {
    config: CONFIG,
    mode: state.mode,
    isDemo: false,
    ready: true,
    uploadImage: uploadImage,
    canEdit: canEdit,
    assetBase: ASSET_BASE,
    meta: DATA.meta || {},
    enums: ENUMS,
    regions: REGIONS,
    sources: DATA.sources || [],

    onChange: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; },
    /* 后端探测 + 远端增量合入完成时回调一次；已就绪则异步立刻回调。
     * 参数是本次远端带来改动的实体集合，界面据此只重渲染受影响的 tab。 */
    onReady: function (fn) {
      if (readyDone) { setTimeout(function () { try { fn({}); } catch (e) { console.error(e); } }, 0); return function () {}; }
      readyListeners.push(fn);
      return function () { readyListeners = readyListeners.filter(function (f) { return f !== fn; }); };
    },

    regionName: function (id) {
      var hit = REGIONS.filter(function (r) { return r.id === id; })[0];
      return hit ? hit.name : '';
    },
    regionPath: function (id) {
      var out = [], cur = REGIONS.filter(function (r) { return r.id === id; })[0];
      var guard = 0;
      while (cur && guard++ < 6) { out.unshift(cur.name); cur = REGIONS.filter(function (r) { return r.id === cur.parentId; })[0]; }
      return out.join(' · ');
    },
    enumLabel: function (type, id) {
      var hit = (ENUMS[type] || []).filter(function (e) { return e.id === id; })[0];
      return hit ? hit.label : '';
    },
    enumId: function (type, label) {
      var hit = (ENUMS[type] || []).filter(function (e) { return e.label === label; })[0];
      return hit ? hit.id : null;
    },
    artSchoolIntro: function (id) {
      var hit = (ENUMS.artSchool || []).filter(function (e) { return e.id === id; })[0];
      return hit ? (hit.intro || '') : '';
    },
    homeVisible: homeVisible,

    list: function (entity, filter) {
      if (state.mode === 'http') {
        var qs = filter ? '?' + new URLSearchParams(filter).toString() : '';
        return request('/' + entity + qs, { method: 'GET' });
      }
      return Promise.resolve(localList(entity, filter));
    },
    get: function (entity, id) {
      if (state.mode === 'http') return request('/' + entity + '/' + id, { method: 'GET' });
      var hit = (store[entity] || []).filter(function (row) { return row.id === id; })[0];
      return Promise.resolve(hit || null);
    },
    /* 任意图片 URL → 所属壁画的封面焦点（按 M 编号匹配大图/缩略图），
       供人物/寺庙/事件等引用壁画图的地方沿用壁画的封面裁切 */
    coverFocusOf: function (src) {
      var key = photoKeyOf(src);
      if (!key) return null;
      if (!focusIndexCache) {
        focusIndexCache = {};
        (store.mural || []).forEach(function (m) {
          var f = m && m.coverFocus;
          if (f && f.v === 1 && f.src) focusIndexCache[photoKeyOf(f.src)] = f;
        });
      }
      return focusIndexCache[key] || null;
    },
    create: function (entity, payload) {
      if (FILE_MODE) return blockedInFileMode();
      if (!canEdit()) return blockedReadOnly();
      if (state.mode === 'http') return request('/' + entity, { method: 'POST', body: JSON.stringify(payload) });
      var row = rowAssetBase(Object.assign({}, payload, { id: nextId(entity) }));
      if (!row.thumb) row.thumb = (row.images || [])[0] || '';
      store[entity].unshift(row);
      if (entity === 'mural') syncMuralPersons(row);
      if (entity === 'event') syncEventPersons(row);
      (persist.adds[entity] = persist.adds[entity] || []).push(row);
      recordAdd(entity, row);
      savePersist();
      emit();
      return Promise.resolve(row);
    },
    update: function (entity, id, payload) {
      if (FILE_MODE) return blockedInFileMode();
      if (!canEdit()) return blockedReadOnly();
      payload = invalidateCoverFocus(entity, id, payload);
      if (state.mode === 'http') return request('/' + entity + '/' + id, { method: 'PUT', body: JSON.stringify(payload) });
      var idx = store[entity].findIndex(function (r) { return r.id === id; });
      if (idx < 0) return Promise.resolve(null);
      store[entity][idx] = Object.assign({}, store[entity][idx], payload, { id: id });
      var row = store[entity][idx];
      if (!row.thumb) row.thumb = (row.images || [])[0] || '';
      if (entity === 'mural') syncMuralPersons(row);
      if (entity === 'event') syncEventPersons(row);
      var byId = persist.patches[entity] = persist.patches[entity] || {};
      byId[id] = Object.assign({}, byId[id], payload, { id: id });
      recordPatch(entity, id, payload);
      savePersist();
      emit();
      return Promise.resolve(row);
    },
    remove: function (entity, id) {
      if (FILE_MODE) return blockedInFileMode();
      if (!canEdit()) return blockedReadOnly();
      if (state.mode === 'http') return request('/' + entity + '/' + id, { method: 'DELETE' });
      /* 先清理其他表里指向它的引用，并把这些改动作为补丁一起同步，
       * 否则删除只在本机生效、云端下次合并又把悬空 id 带回来 */
      var changes = scrubRefs(entity, id);
      removeRow(entity, id);
      if (persist.patches[entity]) delete persist.patches[entity][id];
      if (persist.adds[entity]) persist.adds[entity] = persist.adds[entity].filter(function (r) { return r.id !== id; });
      (persist.dels[entity] = persist.dels[entity] || []).push(id);
      recordDel(entity, id);
      changes.forEach(function (c) {
        var byId = persist.patches[c.entity] = persist.patches[c.entity] || {};
        byId[c.id] = Object.assign({}, byId[c.id], c.payload, { id: c.id });
        recordPatch(c.entity, c.id, c.payload);
      });
      savePersist();
      emit();
      return Promise.resolve(true);
    },

    /* 设人物主图：只改壁画-人物关联行的 isMain 标记，不把壁画图片写进人物 images。
     * 人物无自有图时，卡片/详情由 fallbackThumbs 凭该标记取主图壁画展示。 */
    setMainMural: function (personId, muralId) {
      if (FILE_MODE) return blockedInFileMode();
      if (!canEdit()) return blockedReadOnly();
      if (state.mode === 'http') return request('/relations/person-murals', { method: 'PUT', body: JSON.stringify({ personId: personId, muralId: muralId, isMain: true }) });
      store.personMural.forEach(function (r) {
        if (r.personId !== personId) return;
        var next = r.muralId === muralId;
        if (!!r.isMain === next) return;
        r.isMain = next;
        var byId = persist.patches.personMural = persist.patches.personMural || {};
        byId[r.id] = Object.assign({}, byId[r.id], { id: r.id, isMain: next });
        recordPatch('personMural', r.id, { isMain: next });
      });
      savePersist();
      emit();
      return Promise.resolve(true);
    },

    /* 反查关联 */
    templesOfSect: function (sectId) { return API.list('temple', { sectId: sectId }); },
    muralsOfTemple: function (templeId) { return API.list('mural', { templeId: templeId }); },
    muralsOfPerson: function (personId) {
      if (state.mode === 'http') return request('/relations/person-murals?personId=' + encodeURIComponent(personId), { method: 'GET' }).then(function (rel) {
        var ids = (rel.items || rel || []).map(function (r) { return r.muralId; });
        var mainRow = (rel.items || rel || []).filter(function (r) { return r.isMain; })[0];
        return API.list('mural').then(function (all) {
          return { items: all.items.filter(function (m) { return ids.indexOf(m.id) >= 0; }), total: ids.length, derived: true, mainId: mainRow ? mainRow.muralId : null };
        });
      });
      var ids = store.personMural.filter(function (r) { return r.personId === personId; }).map(function (r) { return r.muralId; });
      return Promise.resolve({
        items: store.mural.filter(function (m) { return ids.indexOf(m.id) >= 0; }),
        total: ids.length,
        derived: true,
        mainId: mainMuralIdOf(personId)
      });
    },
    /* 仅返回壁画表「绘制事件」直连该事件的壁画，不做人物反推 */
    muralsOfEvent: function (eventId) {
      if (state.mode === 'http') {
        return API.list('mural').then(function (all) {
          var items = all.items.filter(function (m) { return (m.eventIds || []).indexOf(eventId) >= 0; });
          return { items: items, total: items.length };
        });
      }
      var items = store.mural.filter(function (m) { return (m.eventIds || []).indexOf(eventId) >= 0; });
      return Promise.resolve({ items: items, total: items.length });
    },
    /* 展示兜底：实体自身未录入图片时，取关联壁画首图（不改写实体 images/thumb） */
    fallbackThumbs: function (entity) {
      var out = {};
      function put(ownerId, mural, isMain) {
        if (!ownerId || !mural || out[ownerId]) return;
        var thumb = mural.thumb || (mural.images || [])[0] || '';
        if (!thumb) return;
        out[ownerId] = {
          thumb: thumb,
          main: !!isMain,
          images: (mural.images || []).filter(Boolean).length ? mural.images.filter(Boolean) : [thumb],
          muralId: mural.id
        };
      }
      if (state.mode === 'http') {
        if (entity === 'person') {
          return Promise.all([
            request('/relations/person-murals', { method: 'GET' }),
            API.list('mural')
          ]).then(function (res) {
            var rel = (res[0] && (res[0].items || res[0])) || [];
            var byId = {};
            (res[1].items || []).forEach(function (m) { byId[m.id] = m; });
            /* 主图标记的关联优先，保证卡片/详情取到的是主图而非任意关联壁画 */
            rel.filter(function (r) { return r.isMain; }).forEach(function (r) { put(r.personId, byId[r.muralId], true); });
            rel.forEach(function (r) { put(r.personId, byId[r.muralId]); });
            return out;
          });
        }
        return API.list('mural').then(function (all) {
          (all.items || []).forEach(function (m) {
            if (entity === 'event') (m.eventIds || []).forEach(function (id) { put(id, m); });
            else put(m.templeId, m);
          });
          return out;
        });
      }
      if (entity === 'person') {
        var muralById = {};
        store.mural.forEach(function (m) { muralById[m.id] = m; });
        /* 主图标记的关联优先，其余关联只做兜底（put 已写入的跳过） */
        store.personMural.filter(function (r) { return r.isMain; }).forEach(function (r) { put(r.personId, muralById[r.muralId], true); });
        store.personMural.forEach(function (r) { put(r.personId, muralById[r.muralId]); });
      } else if (entity === 'temple') {
        store.mural.forEach(function (m) { put(m.templeId, m); });
      } else if (entity === 'event') {
        store.mural.forEach(function (m) {
          (m.eventIds || []).forEach(function (id) { put(id, m); });
        });
      }
      return Promise.resolve(out);
    },
    eventsOfPerson: function (personId) {
      if (state.mode === 'http') return request('/relations/person-events?personId=' + encodeURIComponent(personId), { method: 'GET' });
      var ids = store.personEvent.filter(function (r) { return r.personId === personId; }).map(function (r) { return r.eventId; });
      var events = store.event.filter(function (e) { return ids.indexOf(e.id) >= 0; });
      return Promise.resolve({ items: events, total: events.length });
    },
    /* 筛选下拉：只返回实际有数据的枚举/实体，避免出现必然空结果的选项 */
    usedEnum: function (type, key) {
      var seen = {};
      store.mural.forEach(function (m) { if (m[key]) seen[m[key]] = 1; });
      return (ENUMS[type] || []).filter(function (e) { return seen[e.id]; });
    },
    usedPersons: function () {
      var seen = {};
      store.personMural.forEach(function (r) { if (r.personId) seen[r.personId] = 1; });
      return store.person.filter(function (p) { return seen[p.id]; });
    },
    usedTemples: function () {
      var seen = {};
      store.mural.forEach(function (m) { if (m.templeId) seen[m.templeId] = 1; });
      return store.temple.filter(function (t) { return seen[t.id]; });
    },

    /* 云端投稿审核通过后重拉 overrides：新记录/补丁落库后，列表和关联行立即生效 */
    reload: function () { return pullCloud(1); },

    /* 试用版投稿「通过」后的本地覆盖：只合并到当前内存视图，不写 pending、不写云端。
       刷新后由 js/contrib.js 读取本地已通过的投稿再次注入（真上线走 promote_contribution RPC）。 */
    applyLocalOverlay: function (delta) {
      if (!delta) return;
      function safe(entity) { return !!(entity && store[entity]); }
      Object.keys(delta.dels || {}).forEach(function (entity) {
        if (!safe(entity)) return;
        (delta.dels[entity] || []).forEach(function (id) { removeRow(entity, id); });
      });
      Object.keys(delta.adds || {}).forEach(function (entity) {
        if (!safe(entity)) return;
        (delta.adds[entity] || []).forEach(function (row) {
          if (!row || !row.id) return;
          if (store[entity].some(function (r) { return r.id === row.id; })) return;
          store[entity].push(Object.assign({}, row));
          if (entity === 'mural') syncMuralPersons(row);
          if (entity === 'event') syncEventPersons(row);
        });
      });
      Object.keys(delta.patches || {}).forEach(function (entity) {
        if (!safe(entity)) return;
        var byId = delta.patches[entity] || {};
        Object.keys(byId).forEach(function (id) {
          var idx = store[entity].findIndex(function (r) { return r.id === id; });
          if (idx < 0) return;
          var patch = byId[id];
          if (entity === 'person' && patch && patch.model3dUrl === '' && store[entity][idx].model3dUrl) {
            patch = Object.assign({}, patch);
            delete patch.model3dUrl;
          }
          store[entity][idx] = Object.assign({}, store[entity][idx], patch, { id: id });
          if (entity === 'mural') syncMuralPersons(store[entity][idx]);
          if (entity === 'event') syncEventPersons(store[entity][idx]);
        });
      });
      focusIndexCache = null;
      emit();
    },

    stats: function () {
      return {
        sects: store.sect.length, temples: store.temple.length, persons: store.person.length,
        events: store.event.length, murals: store.mural.length,
        displayedSects: store.sect.filter(function (s) { return s.name !== '无'; }).length
      };
    }
  };

  window.MuralAPI = API;
})();