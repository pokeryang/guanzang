/* 投稿中心：注册用户提交新条目 / 提议修改已有条目，管理员审核后发布。
 *
 * 入口：默认开启，全站可用；?contrib=0 可临时关闭入口（应急开关）。
 *       未登录访客点「投稿」或「提议修改」会打开登录/注册弹窗。
 *
 * 两种数据通道：
 *   mock  —— 仅 /test/ 试用快照与 ?contrib=mock。投稿与「已通过」的本地覆盖存在
 *            localStorage，不写 Supabase、不碰线上 overrides。
 *   cloud —— 正式通道：已登录用户提交写 Supabase contributions，
 *            通过/驳回走 promote_contribution / reject_contribution RPC。
 *            contributions 表未建时禁止提交并提示「尚未开通」，不会退回本机试用库。
 *
 * 审核差异：编辑类投稿在提交时记录被改字段的基线（base），审核页逐字段对比当前值，
 * 原记录在提交后被改过会提示「已过期」，可选择仍然覆盖（期2）。
 */
(function () {
  'use strict';

  var Q = location.search;
  var ENABLED = !/[?&]contrib=0(?:&|$)/.test(Q);
  if (!ENABLED) return;

  var UI = window.UI;
  var API = window.MuralAPI;
  var AUTH = window.MuralAuth;
  var CONFIG = window.MURAL_CONFIG || {};

  var SB_URL = String(CONFIG.supabaseUrl || '').replace(/\/+$/, '');
  var SB_KEY = CONFIG.supabaseKey || '';

  var MOCK_KEY = 'mural.contrib.mock.v1';
  var OVERLAY_KEY = 'mural.contrib.overlay.v1';
  var ROLE_KEY = 'mural.contrib.role.v1';
  var FORCE_MOCK = /[?&]contrib=mock(?:&|$)/.test(Q) || !!window.CONTRIB_TEST;
  /* /test/index.html 是 OSS 上的试用快照：允许未登录试投，数据只留本机 */
  var TRIAL = FORCE_MOCK || /\/test\/index\.html$/.test(location.pathname);
  var cloudReady = true;         // contributions 表是否已就绪（cloud 通道）

  var ENTITY_LABEL = { sect: '教派', temple: '寺庙', person: '人物', event: '事件', mural: '壁画' };
  var STATUS = {
    pending: { label: '待审核', cls: 'pending' },
    approved: { label: '已发布', cls: 'approved' },
    rejected: { label: '已驳回', cls: 'rejected' },
    withdrawn: { label: '已撤回', cls: 'withdrawn' }
  };
  var PREFIX = { sect: 'S', temple: 'T', person: 'P', event: 'E', mural: 'M' };

  var channel = 'mock';          // mock | cloud
  var readyPromise = null;
  var names = null;              // {sect:{id:name}, ...}
  var activeTab = 'mine';
  var detailId = null;           // 当前查看的投稿 id（null = 列表）
  var mock = loadJSON(MOCK_KEY, { seq: {}, items: [] });
  var overlay = loadJSON(OVERLAY_KEY, { adds: {}, patches: {} });
  var role = localStorage.getItem(ROLE_KEY) === 'admin' ? 'admin' : 'user';

  /* ------------------------------ 基础工具 ------------------------------ */

  function loadJSON(key, dflt) {
    try {
      var v = JSON.parse(localStorage.getItem(key) || 'null');
      return v && typeof v === 'object' ? v : dflt;
    } catch (e) { return dflt; }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      UI.toast('本机存储已满：请删除部分试用投稿后再试');
      return false;
    }
  }

  function uid() {
    return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function hash(str) {
    var h = 5381;
    for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }

  function timeText(ts) {
    var d = new Date(ts);
    return pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2) + ' ' +
      pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2);
  }

  function signedIn() { return !!(AUTH && AUTH.hasSession()); }
  function isStaff() { return (AUTH && AUTH.isAdmin()) || (channel === 'mock' && role === 'admin'); }
  function whoami() { return signedIn() ? (AUTH.displayName() || '用户') : '试用用户'; }
  function myId() { return signedIn() ? (AUTH.uid() || '') : 'trial-user'; }

  function esc(s) { return UI.esc(s); }

  /* ------------------------------ 数据通道 ------------------------------ */

  function sb(path, opts) {
    opts = opts || {};
    var headers = {
      apikey: SB_KEY,
      'Content-Type': 'application/json'
    };
    var token = AUTH && AUTH.token && AUTH.token();
    if (token) headers.Authorization = 'Bearer ' + token;
    return fetch(SB_URL + path, {
      method: opts.method || 'GET',
      headers: Object.assign(headers, opts.headers || {}),
      body: opts.body
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
        if (!res.ok) {
          var msg = (data && (data.message || data.error || data.hint)) || ('HTTP ' + res.status);
          throw new Error(msg);
        }
        return data;
      });
    });
  }

  /* 试用快照走本机库；正式版只走云端。表未建时 cloudReady=false，禁止提交并提示 */
  function resolveChannel() {
    if (readyPromise) return readyPromise;
    if (TRIAL) {
      channel = 'mock';
      readyPromise = Promise.resolve(channel);
      return readyPromise;
    }
    channel = 'cloud';
    readyPromise = signedIn()
      ? sb('/rest/v1/contributions?select=id&limit=1').then(function () {
          cloudReady = true;
          return channel;
        }).catch(function () {
          cloudReady = false;
          return channel;
        })
      : Promise.resolve(channel);
    return readyPromise;
  }

  function list() {
    return resolveChannel().then(function () {
      if (channel === 'cloud') {
        if (!cloudReady) return [];
        return sb('/rest/v1/contributions?select=*&order=created_at.desc&limit=200')
          .then(function (rows) { return fillTargetNames((rows || []).map(fromRow)); });
      }
      return mock.items.slice().sort(function (a, b) { return b.ts - a.ts; });
    });
  }

  /* 云端行不存名称，而修改提案的 payload 常不含 name：回查目标记录补名称，
     否则列表与详情只能显示「（未命名）」 */
  function fillTargetNames(items) {
    var need = {};
    items.forEach(function (c) {
      if (c.kind === 'edit' && c.targetId && !c.payload.name) need[c.entity] = true;
    });
    var ents = Object.keys(need);
    if (!ents.length) return items;
    return Promise.all(ents.map(function (e) {
      return API.list(e).then(function (r) { return [e, r.items || []]; });
    })).then(function (pairs) {
      var map = {};
      pairs.forEach(function (p) {
        map[p[0]] = {};
        p[1].forEach(function (row) { map[p[0]][row.id] = row.name || row.title || row.id; });
      });
      items.forEach(function (c) {
        if (!c.payload.name && map[c.entity]) c.name = map[c.entity][c.targetId] || '';
      });
      return items;
    });
  }

  function fromRow(r) {
    return {
      id: r.id,
      ts: Date.parse(r.created_at) || Date.now(),
      kind: r.kind,
      entity: r.entity,
      targetId: r.target_id,
      payload: r.payload || {},
      base: r.base || null,
      baseHash: r.base_hash || '',
      note: r.note || '',
      status: r.status,
      rejectReason: r.reject_reason || '',
      resultId: r.result_id || '',
      userName: r.user_email ? String(r.user_email).split('@')[0] : '用户',
      ownerId: r.user_id
    };
  }

  function toRow(c) {
    return {
      id: c.cloudId || undefined,
      kind: c.kind,
      entity: c.entity,
      target_id: c.targetId || null,
      payload: c.payload,
      base: c.base || null,
      base_hash: c.baseHash || null,
      note: c.note || null
    };
  }

  /* ------------------------------ 字段与差异 ------------------------------ */

  function fieldMeta(entity) {
    var list = (UI.fieldSet && UI.fieldSet(entity)) || [];
    return list.map(function (f) {
      var out = { key: f.key, label: f.label, type: f.type, enumType: f.enumType, source: f.source };
      if (f.type === 'select' && f.source === 'person') {
        out.type = 'names';
        if (f.key === 'personId') out.key = 'personIds';
      } else if (f.type === 'select' && f.source === 'event') {
        out.type = 'names';
        if (f.key === 'eventId') out.key = 'eventIds';
      } else if (f.type === 'select') {
        out.type = 'names';
      } else if (f.type === 'enum') {
        out.type = 'enum';
      } else if (f.type === 'region') {
        out.type = 'region';
      } else if (f.type === 'toggle') {
        out.type = 'bool';
      }
      return out;
    });
  }

  function loadNames() {
    if (names) return Promise.resolve(names);
    return Promise.all(['sect', 'temple', 'person', 'event'].map(function (e) {
      return API.list(e).then(function (r) { return [e, r.items || []]; });
    })).then(function (pairs) {
      names = { sect: {}, temple: {}, person: {}, event: {} };
      pairs.forEach(function (p) {
        p[1].forEach(function (row) { names[p[0]][row.id] = row.name || row.title || row.id; });
      });
      return names;
    });
  }

  function valueOf(row, key) {
    if (!row) return '';
    if (key === 'personIds') return row.personIds || [];
    if (key === 'eventIds') return row.eventIds || [];
    if (key === 'visible') return row.visible;
    return row[key];
  }

  function normVal(v) {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v)) return v.filter(Boolean).join('\u0001');
    return String(v);
  }

  /* 编辑类投稿：逐字段找出「提交后被改过」的键 */
  function staleKeys(c, current) {
    if (!c.base || !current) return [];
    return Object.keys(c.base).filter(function (key) {
      return normVal(valueOf(current, key)) !== normVal(c.base[key]);
    });
  }

  function fmtValue(entity, meta, v) {
    if (meta.type === 'images') return '';
    if (meta.type === 'bool') return v === true || v === 'true' ? '展示' : '不展示';
    if (meta.type === 'names') {
      var arr = [];
      if (Array.isArray(v)) arr = v;
      else if (v) arr = [v];
      return arr.map(function (id) { return (names && names[meta.source] && names[meta.source][id]) || id; }).join('、');
    }
    if (meta.type === 'enum') return API.enumLabel(meta.enumType, v) || (v || '');
    if (meta.type === 'region') return API.regionPath(v) || (v || '');
    if (typeof v === 'number') return String(v);
    return v == null ? '' : String(v);
  }

  /* ------------------------------ 试用版本地覆盖 ------------------------------ */

  function replayOverlay() {
    if (!overlay || channel !== 'mock') return;
    API.applyLocalOverlay(overlay);
  }

  function overlayDeltaFor(c) {
    var delta = { adds: {}, patches: {} };
    if (c.kind === 'new') {
      var id = c.resultId;
      var row = Object.assign({}, c.payload, { id: id });
      if (!row.thumb) row.thumb = (row.images || [])[0] || '';
      (delta.adds[c.entity] = delta.adds[c.entity] || []).push(row);
      (overlay.adds[c.entity] = overlay.adds[c.entity] || []).push(row);
    } else {
      var patch = Object.assign({}, c.payload, { id: c.targetId });
      (delta.patches[c.entity] = delta.patches[c.entity] || {})[c.targetId] = patch;
      (overlay.patches[c.entity] = overlay.patches[c.entity] || {})[c.targetId] = patch;
    }
    saveJSON(OVERLAY_KEY, overlay);
    API.applyLocalOverlay(delta);
  }

  function nextTrialId(entity) {
    var n = (mock.seq[entity] || 0) + 1;
    mock.seq[entity] = n;
    return (PREFIX[entity] || 'X') + '9' + pad(n, 5);
  }

  /* ------------------------------ 提交 ------------------------------ */

  /* 正式版投稿必须登录；试用快照允许未登录试投 */
  function requireLogin() {
    if (TRIAL || signedIn()) return true;
    if (AUTH && AUTH.openLogin) AUTH.openLogin();
    UI.toast('登录或注册后即可投稿');
    return false;
  }

  function openEdit(entity, item) {
    if (!entity || !item || !item.id) return;
    if (!requireLogin()) return;
    UI.openForm(entity, item, {
      mode: 'contribute',
      onSubmitted: function () {
        openCenter('mine');
        UI.toast('已提交审核，通过后会更新到站内');
      }
    });
  }

  function openNew(entity) {
    if (!requireLogin()) return;
    UI.openForm(entity, null, {
      mode: 'contribute',
      onSubmitted: function () {
        openCenter('mine');
        UI.toast('已提交审核，通过后会更新到站内');
      }
    });
  }

  function submitForm(entity, item, data, note, imagesDirty) {
    return resolveChannel().then(function () {
      if (!signedIn() && channel === 'cloud') throw new Error('请先登录');
      if (channel === 'cloud' && !cloudReady) throw new Error('投稿功能尚未开通，请联系管理员');
      var metas = fieldMeta(entity);
      var byKey = {};
      metas.forEach(function (m) { byKey[m.key] = m; });

      var kind = item && item.id ? 'edit' : 'new';
      var payload = {};
      var base = null;

      if (kind === 'edit') {
        metas.forEach(function (m) {
          /* 表单里的绘制人物/事件是单选，落库字段是 personIds/eventIds，
             差异必须按落库字段比较，否则改关联会被静默丢掉 */
          var key = m.key === 'personId' ? 'personIds' : m.key === 'eventId' ? 'eventIds' : m.key;
          if (!(key in data)) return;
          /* 表单载入时会剔除旧版写进 images 的关联壁画图，未动图片就不算改动 */
          if (m.type === 'images' && !imagesDirty) return;
          var now = valueOf(data, key);
          var old = valueOf(item, key);
          /* 旧记录没写 visible 时，表单回显的是「实际是否展示」，按同一口径比较 */
          if (key === 'visible' && old === undefined && API.homeVisible) old = API.homeVisible(entity, item);
          if (normVal(now) === normVal(old)) return;
          payload[key] = now;
          base = base || {};
          base[key] = old;
        });
        if (!Object.keys(payload).length) throw new Error('还没有修改任何内容');
      } else {
        payload = Object.assign({}, data);
      }

      var name = payload.name || (item && item.name) || '';
      var c = {
        id: uid(),
        ts: Date.now(),
        kind: kind,
        entity: entity,
        targetId: kind === 'edit' ? item.id : null,
        payload: payload,
        base: base,
        baseHash: base ? hash(JSON.stringify(base)) : '',
        note: note || '',
        status: 'pending',
        rejectReason: '',
        resultId: '',
        userName: whoami(),
        ownerId: myId(),
        name: name
      };

      if (channel === 'cloud') {
        return sb('/rest/v1/contributions', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(toRow(c))
        }).then(function (rows) {
          if (rows && rows[0]) c.cloudId = rows[0].id;
        });
      }

      mock.items.push(c);
      if (!saveJSON(MOCK_KEY, mock)) throw new Error('本机存储不足');
      refreshNav();
      return c;
    });
  }

  /* 审核人改过内容后通过：payload 用表单结果 */
  function approveWithData(c, data) {
    if (!c) return Promise.reject(new Error('投稿不存在'));
    return doApprove(c, Object.assign({}, data));
  }

  function doApprove(c, payloadOverride) {
    var payload = payloadOverride || c.payload;
    if (channel === 'cloud') {
      return sb('/rest/v1/rpc/promote_contribution', {
        method: 'POST',
        body: JSON.stringify({ p_id: c.cloudId || c.id, p_payload: payloadOverride || null })
      }).then(function () {
        UI.toast('已发布');
        /* promote 写的是云端 overrides，重拉后新记录与关联行才会出现在当前页面 */
        return API.reload ? API.reload().then(refreshAfterAction) : refreshAfterAction();
      });
    }

    c.payload = payload;
    c.status = 'approved';
    c.resultId = c.kind === 'new' ? nextTrialId(c.entity) : c.targetId;
    saveJSON(MOCK_KEY, mock);
    overlayDeltaFor(c);
    if (window.MuralShell && window.MuralShell.repaint) window.MuralShell.repaint();
    UI.toast(c.kind === 'new' ? '已发布，可在对应 tab 查看' : '修改已发布');
    return refreshAfterAction();
  }

  function approve(c, editFirst) {
    if (editFirst) {
      Promise.all([API.get(c.entity, c.targetId), loadNames()]).then(function (res) {
        var current = res[0];
        var base = c.kind === 'edit' ? Object.assign({}, current || {}, c.payload) : Object.assign({}, c.payload);
        UI.openForm(c.entity, base, {
          mode: 'review',
          contribution: c,
          note: c.note,
          onApproved: function () {
            UI.toast('已发布');
            detailId = null;
            refreshAfterAction();
          }
        });
      });
      return;
    }
    if (c.kind !== 'edit') { doApprove(c); return; }
    API.get(c.entity, c.targetId).then(function (current) {
      var conflicts = staleKeys(c, current);
      if (!conflicts.length) { doApprove(c); return; }
      UI.confirm({
        title: '记录已被修改',
        text: '提交后原记录又被改动（' + conflicts.length + ' 个字段）。仍然用这次投稿覆盖吗？',
        okText: '仍然覆盖'
      }).then(function (ok) { if (ok) doApprove(c); });
    });
  }

  function withdraw(c) {
    UI.confirm({
      title: '撤回投稿',
      text: '撤回后这条投稿不再进入审核队列，可以重新提交。',
      okText: '撤回'
    }).then(function (ok) {
      if (!ok) return;
      if (channel === 'cloud') {
        sb('/rest/v1/contributions?id=eq.' + encodeURIComponent(c.cloudId || c.id), {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify({ status: 'withdrawn' })
        }).then(refreshAfterAction, function (err) { UI.toast('撤回失败：' + err.message); });
        return;
      }
      c.status = 'withdrawn';
      saveJSON(MOCK_KEY, mock);
      refreshAfterAction();
    });
  }

  function rejectAsk(c) {
    var box = document.getElementById('contribAsk');
    var input = document.getElementById('contribReason');
    input.value = '';
    box.hidden = false;
    box.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(function () { box.classList.add('is-open'); input.focus(); });

    function close() {
      box.classList.remove('is-open');
      box.setAttribute('aria-hidden', 'true');
      setTimeout(function () { box.hidden = true; }, 240);
      document.getElementById('contribAskOk').onclick = null;
      document.getElementById('contribAskCancel').onclick = null;
    }
    document.getElementById('contribAskCancel').onclick = close;
    document.getElementById('contribAskOk').onclick = function () {
      var reason = String(input.value || '').trim();
      if (!reason) { input.focus(); UI.toast('请填写驳回原因'); return; }
      close();
      if (channel === 'cloud') {
        sb('/rest/v1/rpc/reject_contribution', {
          method: 'POST',
          body: JSON.stringify({ p_id: c.cloudId || c.id, p_reason: reason })
        }).then(refreshAfterAction, function (err) { UI.toast('驳回失败：' + err.message); });
        return;
      }
      c.status = 'rejected';
      c.rejectReason = reason;
      saveJSON(MOCK_KEY, mock);
      refreshAfterAction();
    };
  }

  /* ------------------------------ 渲染 ------------------------------ */

  var root = null;

  function refreshAfterAction() {
    detailId = null;
    refreshNav();
    return renderList();
  }

  function pendingList(items) {
    return items.filter(function (c) { return c.status === 'pending'; });
  }

  function refreshNav() {
    var btn = document.getElementById('contribBtn');
    if (!btn) return;
    btn.hidden = false;
    var badge = document.getElementById('contribCount');
    if (!badge) return;
    /* 未登录访客不拉投稿列表（按钮保留，点击会打开登录/注册） */
    if (!TRIAL && !signedIn()) {
      badge.hidden = true;
      if (window.NavFit) window.NavFit.sync(true);
      return;
    }
    list().then(function (items) {
      var pend = pendingList(items);
      var n = isStaff()
        ? pend.length
        : pend.filter(function (c) { return c.ownerId === myId(); }).length;
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.hidden = !n;
      var rv = document.getElementById('contribReviewCount');
      if (rv) { rv.textContent = pend.length; rv.hidden = !pend.length; }
      if (window.NavFit) window.NavFit.sync(true);
    }).catch(function () {});
  }

  function chip(status) {
    var s = STATUS[status] || STATUS.pending;
    return '<span class="c-chip c-chip--' + s.cls + '">' + s.label + '</span>';
  }

  function kindChip(c) {
    return '<span class="c-chip c-chip--kind">' + (c.kind === 'new' ? '新增' : '修改') + '</span>';
  }

  function itemHTML(c) {
    var name = c.payload.name || c.name || '（未命名）';
    var html = '<button class="c-item" data-contrib="' + esc(c.id) + '" type="button">';
    html += '<span class="c-item__top">' + kindChip(c) +
      '<span>' + esc(ENTITY_LABEL[c.entity] || c.entity) + '</span>' + chip(c.status) +
      '<span style="margin-left:auto">' + timeText(c.ts) + '</span></span>';
    html += '<span class="c-item__name">' + esc(name) + '</span>';
    if (c.note) html += '<span class="c-item__note">' + esc(c.note) + '</span>';
    if (c.status === 'rejected' && c.rejectReason) {
      html += '<span class="c-item__reason">驳回原因：' + esc(c.rejectReason) + '</span>';
    }
    html += '</button>';
    return html;
  }

  function emptyHTML(main, sub) {
    return '<div class="c-empty"><p>' + esc(main) + '</p><span>' + esc(sub || '') + '</span></div>';
  }

  function renderBar() {
    var bar = document.getElementById('contribBar');
    if (!bar) return;
    var tabs = bar.querySelectorAll('[data-ctab]');
    Array.prototype.forEach.call(tabs, function (t) {
      t.classList.toggle('is-active', t.dataset.ctab === activeTab);
    });
    var reviewTab = bar.querySelector('[data-ctab="review"]');
    if (reviewTab) reviewTab.hidden = channel === 'mock' ? false : !isStaff();
    var roleBtn = document.getElementById('contribRole');
    if (roleBtn) {
      var showRole = channel === 'mock';
      roleBtn.hidden = !showRole;
      if (showRole) roleBtn.textContent = '试用身份：' + (role === 'admin' ? '管理员' : '用户');
    }
    var newBtn = document.getElementById('contribNew');
    if (newBtn) newBtn.hidden = activeTab === 'review';
  }

  function renderList() {
    var body = document.getElementById('contribBody');
    if (!body) return Promise.resolve();
    detailId = null;
    if (activeTab === 'review' && !isStaff()) activeTab = 'mine';
    renderBar();
    if (channel === 'cloud' && !cloudReady) {
      body.innerHTML = emptyHTML('投稿功能尚未开通',
        '管理员执行 supabase/contributions.sql 并部署上传函数后即可使用');
      return Promise.resolve();
    }
    return list().then(function (items) {
      var html = '';
      if (activeTab === 'review') {
        var pend = pendingList(items);
        var reviewBadge = document.getElementById('contribReviewCount');
        if (reviewBadge) { reviewBadge.textContent = pend.length; reviewBadge.hidden = !pend.length; }
        html = pend.length
          ? pend.map(itemHTML).join('')
          : emptyHTML('没有待审核的投稿', '用户提交新条目或提议修改后会出现在这里');
      } else {
        var mine = items.filter(function (c) { return c.ownerId === myId() || channel === 'mock'; });
        html = mine.length
          ? mine.map(itemHTML).join('')
          : emptyHTML('还没有提交记录', '点下方「提交新条目」，或在详情页点「提议修改」');
      }
      body.innerHTML = html;
      body.querySelectorAll('[data-contrib]').forEach(function (btn) {
        btn.addEventListener('click', function () { openDetail(btn.dataset.contrib); });
      });
    }).catch(function (err) {
      body.innerHTML = emptyHTML('读取投稿失败', err.message || '');
    });
  }

  function findItem(id) {
    return list().then(function (items) {
      return items.filter(function (c) { return c.id === id || c.cloudId === id; })[0] || null;
    });
  }

  function openDetail(id) {
    detailId = id;
    findItem(id).then(function (c) {
      if (!c) { renderList(); return; }
      loadNames().then(function () { renderDetail(c); });
    });
  }

  function renderDetail(c) {
    var body = document.getElementById('contribBody');
    if (!body) return;
    var metas = fieldMeta(c.entity);
    var byKey = {};
    metas.forEach(function (m) { byKey[m.key] = m; });
    var name = c.payload.name || c.name || '（未命名）';
    var html = '<button class="c-back" id="contribBack" type="button">' +
      UI.icon('i-chev-left', 'ico--18') + '返回列表</button>';
    html += '<div class="c-detail__head">' + kindChip(c) + '<h3 class="c-detail__name">' + esc(name) + '</h3></div>';
    html += '<p class="c-detail__meta">' + esc(ENTITY_LABEL[c.entity] || c.entity) + ' · ' +
      esc(c.userName || '用户') + ' · ' + timeText(c.ts) + ' · ' + (STATUS[c.status] || STATUS.pending).label + '</p>';

    if (c.status === 'rejected' && c.rejectReason) {
      html += '<p class="c-note"><b>驳回原因：</b>' + esc(c.rejectReason) + '</p>';
    }

    function staleHTML(current) {
      var keys = staleKeys(c, current);
      if (!keys.length) return '';
      var labels = keys.map(function (k) { return (byKey[k] && byKey[k].label) || k; });
      return '<p class="c-stale">原记录在提交后已被修改：<b>' + esc(labels.join('、')) + '</b>。' +
        '通过会覆盖这些字段，请确认。</p>';
    }

    var pending = c.status === 'pending';
    var isEdit = c.kind === 'edit';

    function renderBody(current) {
      var diff = '';
      if (isEdit) {
        diff = '<div class="c-diff"><div class="c-diff__row is-head"><span>字段</span><span>原值</span><span>提交值</span></div>';
        Object.keys(c.payload).forEach(function (key) {
          var meta = byKey[key] || { key: key, label: key, type: 'text' };
          var old = c.base ? c.base[key] : valueOf(current || {}, key);
          var nv = c.payload[key];
          if (meta.type === 'images') {
            diff += '<div class="c-diff__row"><span class="c-diff__key">' + esc(meta.label) + '</span>' +
              '<span class="c-diff__old">' + thumbsHTML(old) + '</span>' +
              '<span class="c-diff__new">' + thumbsHTML(nv) + '</span></div>';
          } else {
            diff += '<div class="c-diff__row"><span class="c-diff__key">' + esc(meta.label) + '</span>' +
              '<span class="c-diff__old">' + esc(fmtValue(c.entity, meta, old) || '—') + '</span>' +
              '<span class="c-diff__new">' + esc(fmtValue(c.entity, meta, nv) || '—') + '</span></div>';
          }
        });
        diff += '</div>';
      } else {
        diff = '<div class="c-diff c-diff--new"><div class="c-diff__row is-head"><span>字段</span><span>提交值</span></div>';
        Object.keys(c.payload).forEach(function (key) {
          var meta = byKey[key] || { key: key, label: key, type: 'text' };
          var v = c.payload[key];
          if (meta.type === 'images') {
            if (!(v || []).length) return;
            diff += '<div class="c-diff__row"><span class="c-diff__key">' + esc(meta.label) + '</span>' +
              '<span class="c-diff__new">' + thumbsHTML(v) + '</span></div>';
          } else {
            var text = fmtValue(c.entity, meta, v);
            if (!text) return;
            diff += '<div class="c-diff__row"><span class="c-diff__key">' + esc(meta.label) + '</span>' +
              '<span class="c-diff__new">' + esc(text) + '</span></div>';
          }
        });
        diff += '</div>';
      }

      var note = c.note ? '<p class="c-note"><b>提交说明：</b>' + esc(c.note) + '</p>' : '';
      var actions = '';
      if (pending && isStaff()) {
        actions = '<div class="c-detail__actions">' +
          '<button class="btn-glass" data-act="approve" type="button">通过并发布</button>' +
          '<button class="btn-glass" data-act="edit" type="button">编辑后通过</button>' +
          '<button class="btn-glass btn-glass--danger" data-act="reject" type="button">驳回</button></div>';
      } else if (pending) {
        actions = '<div class="c-detail__actions">' +
          '<button class="btn-glass" data-act="withdraw" type="button">撤回投稿</button></div>';
      }
      body.innerHTML = html + (isEdit ? staleHTML(current) : '') + diff + note + actions;
      var back = document.getElementById('contribBack');
      if (back) back.addEventListener('click', function () { renderList(); });
      body.querySelectorAll('[data-act]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var act = btn.dataset.act;
          if (act === 'approve') approve(c, false);
          if (act === 'edit') approve(c, true);
          if (act === 'reject') rejectAsk(c);
          if (act === 'withdraw') withdraw(c);
        });
      });
    }

    if (isEdit && c.status === 'pending') {
      API.get(c.entity, c.targetId).then(renderBody, function () { renderBody(null); });
    } else {
      renderBody(null);
    }
  }

  function thumbsHTML(list) {
    var imgs = (list || []).filter(Boolean);
    if (!imgs.length) return '—';
    return '<span class="c-thumbs">' + imgs.slice(0, 4).map(function (src) {
      return '<img src="' + esc(src) + '" alt="" loading="lazy">';
    }).join('') + '</span>';
  }

  /* ------------------------------ 面板开合 ------------------------------ */

  function openCenter(tab) {
    if (!requireLogin()) return;
    var node = document.getElementById('contrib');
    if (!node) return;
    activeTab = tab === 'review' && !isStaff() ? 'mine' : (tab || 'mine');
    node.classList.add('is-open');
    node.setAttribute('aria-hidden', 'false');
    document.body.classList.add('contrib-open');
    renderList();
    requestAnimationFrame(function () { node.classList.add('is-in'); });
  }

  function closeCenter() {
    var node = document.getElementById('contrib');
    if (!node) return;
    node.classList.remove('is-in');
    node.classList.remove('is-open');
    node.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('contrib-open');
  }

  function isOpen() {
    var node = document.getElementById('contrib');
    return !!(node && node.classList.contains('is-open'));
  }

  /* ------------------------------ 初始化 ------------------------------ */

  function bind() {
    var btn = document.getElementById('contribBtn');
    if (btn) btn.addEventListener('click', function () { openCenter('mine'); });
    var close = document.getElementById('contribClose');
    if (close) close.addEventListener('click', closeCenter);
    var panel = document.getElementById('contrib');
    if (panel) {
      panel.addEventListener('click', function (e) {
        if (e.target === panel) closeCenter();
      });
    }
    var bar = document.getElementById('contribBar');
    if (bar) {
      bar.addEventListener('click', function (e) {
        var tab = e.target.closest('[data-ctab]');
        if (tab) {
          if (tab.dataset.ctab === 'review' && !isStaff()) {
            if (channel !== 'mock') { UI.toast('当前账号没有审核权限'); return; }
            role = 'admin';
            localStorage.setItem(ROLE_KEY, role);
            UI.toast('已切换为管理员身份');
          }
          activeTab = tab.dataset.ctab;
          renderList();
          refreshNav();
          return;
        }
        if (e.target.closest('#contribRole')) {
          role = role === 'admin' ? 'user' : 'admin';
          localStorage.setItem(ROLE_KEY, role);
          UI.toast('试用身份：' + (role === 'admin' ? '管理员（可审核）' : '普通用户（只能投稿）'));
          renderList();
          refreshNav();
        }
      });
    }
    var newBtn = document.getElementById('contribNew');
    if (newBtn) {
      newBtn.addEventListener('click', function () {
        var opts = ['person', 'mural', 'temple', 'event', 'sect'].map(function (e) {
          return { id: e, label: ENTITY_LABEL[e] };
        });
        UI.openDropdown({
          anchor: newBtn,
          options: opts,
          placeholder: '选择条目类型',
          onChange: function (entity) { openNew(entity); }
        });
      });
    }
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (document.getElementById('modal') && document.getElementById('modal').classList.contains('is-open')) return;
      var ask = document.getElementById('contribAsk');
      if (ask && !ask.hidden) {
        document.getElementById('contribAskCancel').click();
        return;
      }
      if (isOpen()) closeCenter();
    });
    window.addEventListener('mural:auth', function () {
      /* 登录态变化后重新探测云端通道（注册新用户首次进入也能立即投稿） */
      readyPromise = null;
      resolveChannel().then(function () { refreshNav(); if (isOpen()) renderList(); });
    });
    if (API && API.onReady) {
      API.onReady(function () {
        refreshNav();
        resolveChannel().then(function () { replayOverlay(); });
      });
    }
  }

  function init() {
    if (!document.getElementById('contrib')) return;
    bind();
    var btn = document.getElementById('contribBtn');
    if (btn) btn.hidden = false;
    if (window.NavFit) window.NavFit.sync(true);
    resolveChannel().then(function () {
      replayOverlay();
      refreshNav();
    });
  }

  window.MuralContrib = {
    enabled: function () { return true; },
    channel: function () { return channel; },
    openCenter: openCenter,
    openEdit: openEdit,
    openNew: openNew,
    submitForm: submitForm,
    approveWithData: approveWithData,
    captureImage: captureImage
  };

  /* 投稿图：试用版压到 640 宽以内直接存本机；正式版走账号上传（Edge Function） */
  function captureImage(blob) {
    if (channel === 'cloud') return API.uploadImage(blob);
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('图片读取失败')); };
      img.onload = function () {
        var max = 640;
        var k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        try {
          resolve(canvas.toDataURL('image/jpeg', 0.6));
        } catch (e) { reject(e); }
      };
      img.src = url;
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
