/* 观·藏密壁画 — 收藏层
 * 游客登录后收藏「人物 / 壁画」，数据存 Supabase public.favorites（RLS 只允许本人读写）。
 * 未登录点收藏：先拉登录框，登录成功后自动补上这次收藏。
 * 服务端 SQL 见 supabase/favorites.sql。
 */
(function () {
  'use strict';

  var CONFIG = window.MURAL_CONFIG || {};
  var URL_BASE = String(CONFIG.supabaseUrl || 'https://nxyzfdrahwmtphngssmy.supabase.co').replace(/\/+$/, '');
  var KEY = CONFIG.supabaseKey || 'sb_publishable_V3zR0jiMGnUGasizsjhSww_aOBcZB7q';
  var TABLE = '/rest/v1/favorites';

  var cache = null;
  var loading = null;
  var pending = null;
  var listeners = [];

  function auth() { return window.MuralAuth; }

  function emit() {
    var ev;
    try {
      ev = window.CustomEvent ? new window.CustomEvent('mural:fav') : null;
    } catch (e) { ev = null; }
    if (!ev) {
      ev = document.createEvent('CustomEvent');
      ev.initCustomEvent('mural:fav', false, false, null);
    }
    window.dispatchEvent(ev);
    listeners.slice().forEach(function (fn) {
      try { fn(cache || []); } catch (e) { console.error(e); }
    });
  }

  function parseError(res, text) {
    var msg = '';
    try {
      var j = JSON.parse(text);
      msg = j.message || j.hint || j.error_description || j.error || '';
    } catch (e) { msg = text || ''; }
    return msg || ('HTTP ' + res.status);
  }

  function request(path, opts) {
    return auth().ensureFresh().then(function (t) {
      var o = opts || {};
      var headers = o.headers || {};
      headers.apikey = KEY;
      headers.Authorization = 'Bearer ' + t;
      o.headers = headers;
      return fetch(URL_BASE + TABLE + path, o).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (txt) { throw new Error(parseError(res, txt)); });
        }
        var ct = res.headers.get('content-type') || '';
        return ct.indexOf('json') >= 0 ? res.json() : null;
      });
    });
  }

  function normalize(rows) {
    return (rows || []).map(function (r) {
      return {
        entity: r.entity,
        id: r.item_id,
        name: r.name || '',
        img: r.img || '',
        createdAt: r.created_at || ''
      };
    });
  }

  function load(force) {
    if (!auth().hasSession()) {
      cache = [];
      return Promise.resolve(cache);
    }
    if (cache && !force) return Promise.resolve(cache);
    if (loading) return loading;
    loading = request('?select=entity,item_id,name,img,created_at&order=created_at.desc').then(function (rows) {
      loading = null;
      cache = normalize(rows);
      emit();
      return cache;
    }, function (err) {
      loading = null;
      console.error('[favorites] load failed:', err);
      if (!cache) cache = [];
      emit();
      return cache;
    });
    return loading;
  }

  function has(entity, id) {
    if (!cache) return false;
    return cache.some(function (x) { return x.entity === entity && x.id === id; });
  }

  function toast(msg) {
    if (window.UI && window.UI.toast) window.UI.toast(msg);
  }

  function add(item) {
    var row = {
      entity: item.entity,
      item_id: item.id,
      name: item.name || '',
      img: item.img || ''
    };
    return request('', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(row)
    }).then(function () {
      if (!cache) cache = [];
      cache = cache.filter(function (x) { return !(x.entity === item.entity && x.id === item.id); });
      cache.unshift({ entity: item.entity, id: item.id, name: item.name || '', img: item.img || '', createdAt: new Date().toISOString() });
      emit();
      toast('已收藏');
      return true;
    });
  }

  function remove(item, silent) {
    var path = '?entity=eq.' + encodeURIComponent(item.entity) +
      '&item_id=eq.' + encodeURIComponent(item.id);
    return request(path, { method: 'DELETE', headers: { Prefer: 'return=minimal' } }).then(function () {
      cache = (cache || []).filter(function (x) { return !(x.entity === item.entity && x.id === item.id); });
      emit();
      if (!silent) toast('已取消收藏');
      return false;
    });
  }

  function toggle(item) {
    if (!item || !item.entity || !item.id) return Promise.resolve(false);
    if (!auth().hasSession()) {
      pending = item;
      auth().openLogin('login');
      toast('登录后即可收藏');
      return Promise.resolve(false);
    }
    var task = has(item.entity, item.id) ? remove(item) : add(item);
    return task.catch(function (err) {
      console.error('[favorites] toggle failed:', err);
      toast('收藏失败，请稍后再试');
      throw err;
    });
  }

  function onChange(fn) {
    if (typeof fn === 'function') listeners.push(fn);
  }

  window.addEventListener('mural:auth', function () {
    cache = null;
    if (!auth() || !auth().hasSession()) {
      pending = null;
      cache = [];
      emit();
      return;
    }
    load(true).then(function () {
      if (!pending) return;
      var item = pending;
      pending = null;
      toggle(item).catch(function () {});
    });
  });

  if (auth() && auth().hasSession()) load(false);

  window.MuralFav = {
    load: load,
    list: function () { return cache || []; },
    has: has,
    add: add,
    remove: remove,
    toggle: toggle,
    onChange: onChange,
    hasPending: function () { return !!pending; }
  };
})();
