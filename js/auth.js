/* 观·藏密壁画 — 登录层（Supabase Auth 邮箱密码，单管理员账号）
 * 公开站默认只读；只有登录后（或本机 localhost 调试）才允许增删改。
 * 会话存 localStorage 并自动刷新；口令/密钥不进前端，只走 Supabase Auth。
 *
 * 判定 canEdit()：
 *   - 已登录：可编辑
 *   - 本机 localhost / 127.0.0.1 / file:// 且本地后端在线：可编辑（写本地 JSON）
 *   - URL 带 ?guest=1：强制只读，用于预览访客视角
 */
(function () {
  'use strict';

  var CONFIG = window.MURAL_CONFIG || {};
  var URL_BASE = String(CONFIG.supabaseUrl || 'https://nxyzfdrahwmtphngssmy.supabase.co').replace(/\/+$/, '');
  var KEY = CONFIG.supabaseKey || 'sb_publishable_V3zR0jiMGnUGasizsjhSww_aOBcZB7q';
  var SESSION_KEY = 'mural.session.v1';
  var FORCE_GUEST = /[?&]guest=1(&|$)/.test(location.search);

  var session = null;
  var refreshing = null;

  try {
    session = JSON.parse(window.localStorage.getItem(SESSION_KEY) || 'null');
    if (!session || !session.access_token) session = null;
  } catch (e) { session = null; }

  function isLocalDev() {
    var h = location.hostname;
    return location.protocol === 'file:' || h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
  }

  function canEdit() {
    if (FORCE_GUEST) return false;
    if (hasSession()) return true;
    /* 本机免登录只在本地后端（tools/server.py）在线时成立；若本机打开的是纯静态服务，
     * 写入会落到 Supabase 且无 session，服务端必然拒绝——此时不给编辑假象。 */
    return isLocalDev() && window.MURAL_BACKEND === 'local';
  }

  function hasSession() { return !!(session && session.access_token); }

  function token() { return session ? session.access_token : null; }

  function email() { return session ? (session.email || '') : ''; }

  function persist() {
    try {
      if (session) window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else window.localStorage.removeItem(SESSION_KEY);
    } catch (e) { /* 隐私模式忽略 */ }
    emit();
  }

  function emit() {
    var ev;
    try {
      ev = new window.CustomEvent('mural:auth');
    } catch (e) {
      ev = document.createEvent('CustomEvent');
      ev.initCustomEvent('mural:auth', false, false, null);
    }
    window.dispatchEvent(ev);
  }

  function saveTokens(json) {
    var prevEmail = session && session.email;
    session = {
      access_token: json.access_token,
      refresh_token: json.refresh_token,
      /* 提前 30 秒视为过期，避免边界时刻 401 */
      expires_at: Date.now() + Math.max(30, (json.expires_in || 3600) - 30) * 1000,
      email: (json.user && json.user.email) || prevEmail || ''
    };
    persist();
  }

  function clearSession() {
    session = null;
    persist();
  }

  function readError(res, text) {
    var msg = '';
    try {
      var j = JSON.parse(text);
      msg = j.error_description || j.msg || j.message || j.error || '';
    } catch (e) { msg = text || ''; }
    if (!msg) msg = '请求失败（HTTP ' + res.status + '）';
    if (/invalid login credentials/i.test(msg)) msg = '邮箱或密码不正确';
    if (/email not confirmed/i.test(msg)) msg = '该账号尚未验证，请先在 Supabase 里确认用户';
    return msg;
  }

  function refresh() {
    if (!session || !session.refresh_token) return Promise.reject(new Error('未登录'));
    if (refreshing) return refreshing;
    refreshing = fetch(URL_BASE + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { apikey: KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token })
    }).then(function (res) {
      return res.text().then(function (t) {
        if (!res.ok) throw new Error(readError(res, t));
        return JSON.parse(t);
      });
    }).then(function (j) {
      refreshing = null;
      saveTokens(j);
      return session.access_token;
    }, function (err) {
      refreshing = null;
      clearSession();
      throw err;
    });
    return refreshing;
  }

  function ensureFresh() {
    if (!hasSession()) return Promise.reject(new Error('未登录'));
    if (session.expires_at && session.expires_at > Date.now()) return Promise.resolve(session.access_token);
    return refresh();
  }

  function login(mail, password) {
    return fetch(URL_BASE + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: mail, password: password })
    }).then(function (res) {
      return res.text().then(function (t) {
        if (!res.ok) throw new Error(readError(res, t));
        return JSON.parse(t);
      });
    }).then(function (j) {
      saveTokens(j);
      return true;
    });
  }

  function logout() {
    var t = token();
    clearSession();
    if (!t) return Promise.resolve();
    return fetch(URL_BASE + '/auth/v1/logout', {
      method: 'POST',
      headers: { apikey: KEY, Authorization: 'Bearer ' + t }
    }).catch(function () { /* 本地已清，网络失败忽略 */ });
  }

  function authHeaders() {
    return { apikey: KEY, Authorization: 'Bearer ' + (token() || KEY) };
  }

  /* ------------------------------- 登录弹窗 ------------------------------- */
  var modal = null;
  var errNode = null;
  var submitBtn = null;

  function ensureModal() {
    if (modal) return modal;
    var wrap = document.createElement('div');
    wrap.className = 'modal auth-modal';
    wrap.id = 'authModal';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.innerHTML =
      '<div class="modal__panel">' +
        '<header class="modal__head">' +
          '<h2 class="modal__title">管理员登录</h2>' +
          '<button class="btn-icon modal__close auth-close" type="button" aria-label="关闭">' +
            '<svg class="ico ico--28"><use href="#i-close"></use></svg>' +
          '</button>' +
        '</header>' +
        '<div class="modal__body auth-body">' +
          '<div class="form-row"><label class="form-row__label">邮箱</label>' +
            '<span class="field"><input id="authEmail" type="email" autocomplete="username" placeholder="请输入邮箱"></span></div>' +
          '<div class="form-row"><label class="form-row__label">密码</label>' +
            '<span class="field"><input id="authPassword" type="password" autocomplete="current-password" placeholder="请输入密码"></span></div>' +
          '<p class="auth-error" id="authError" hidden></p>' +
          '<p class="auth-hint">公开访问为只读。登录后可新增、编辑、删除与上传图片。</p>' +
        '</div>' +
        '<footer class="modal__foot">' +
          '<button class="btn-glass modal__submit" id="authSubmit" type="button">登录</button>' +
        '</footer>' +
      '</div>';
    document.body.appendChild(wrap);
    modal = wrap;
    errNode = wrap.querySelector('#authError');
    submitBtn = wrap.querySelector('#authSubmit');

    wrap.querySelector('.auth-close').addEventListener('click', closeLogin);
    wrap.addEventListener('click', function (e) { if (e.target === wrap) closeLogin(); });
    submitBtn.addEventListener('click', doLogin);
    wrap.querySelector('#authEmail').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); doLogin(); }
    });
    wrap.querySelector('#authPassword').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); doLogin(); }
    });
    /* 登录弹窗打开时吞掉 Esc，避免同时关掉下面的详情层 */
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !modal.classList.contains('is-open')) return;
      e.stopPropagation();
      closeLogin();
    }, true);
    return wrap;
  }

  function openLogin() {
    ensureModal();
    if (window.UI && UI.closeDropdown) UI.closeDropdown();
    errNode.hidden = true;
    errNode.textContent = '';
    modal.classList.add('is-open');
    modal.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(function () { modal.classList.add('is-in'); });
    setTimeout(function () {
      var input = modal.querySelector('#authEmail');
      if (input) input.focus({ preventScroll: true });
    }, 120);
  }

  function closeLogin() {
    if (!modal) return;
    modal.classList.remove('is-in');
    modal.classList.remove('is-open');
    modal.setAttribute('aria-hidden', 'true');
  }

  function doLogin() {
    var mail = modal.querySelector('#authEmail').value.trim();
    var pwd = modal.querySelector('#authPassword').value;
    if (!mail || !pwd) { showError('请填写邮箱和密码'); return; }
    submitBtn.disabled = true;
    submitBtn.textContent = '登录中…';
    login(mail, pwd).then(function () {
      submitBtn.disabled = false;
      submitBtn.textContent = '登录';
      modal.querySelector('#authPassword').value = '';
      closeLogin();
      if (window.UI && UI.toast) UI.toast('已登录，编辑入口已开启');
      syncButton();
    }, function (err) {
      submitBtn.disabled = false;
      submitBtn.textContent = '登录';
      showError(err.message || '登录失败');
    });
  }

  function showError(msg) {
    errNode.hidden = false;
    errNode.textContent = msg;
  }

  /* ------------------------------- 导航入口 ------------------------------- */
  function syncButton() {
    var btn = document.getElementById('accountBtn');
    if (!btn) return;
    var label = btn.querySelector('#accountLabel');
    var editable = canEdit();
    if (label) label.textContent = hasSession() ? (editable ? '退出' : '退出登录') : '登录';
    btn.hidden = false;
    btn.title = hasSession()
      ? ('当前账号：' + (email() || '已登录') + (FORCE_GUEST ? '（?guest=1 强制只读预览）' : ''))
      : '管理员登录后可编辑';
    btn.classList.toggle('is-authed', hasSession());
  }

  function onAccountClick() {
    if (hasSession()) {
      logout().then(function () {
        if (window.UI && UI.toast) UI.toast('已退出登录，当前为只读浏览');
        syncButton();
      });
      return;
    }
    openLogin();
  }

  function init() {
    syncButton();
    var btn = document.getElementById('accountBtn');
    if (btn) btn.addEventListener('click', onAccountClick);
    /* 已登录但 token 快过期：后台静默续期 */
    if (hasSession() && session.expires_at && session.expires_at <= Date.now()) {
      refresh().then(syncButton, function () { syncButton(); });
    }
  }

  window.MuralAuth = {
    canEdit: canEdit,
    hasSession: hasSession,
    token: token,
    email: email,
    ensureFresh: ensureFresh,
    authHeaders: authHeaders,
    login: login,
    logout: logout,
    refresh: refresh,
    openLogin: openLogin,
    syncButton: syncButton,
    isLocalDev: isLocalDev,
    isForcedGuest: FORCE_GUEST
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
