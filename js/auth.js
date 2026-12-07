/* 观·藏密壁画 — 登录层（Supabase Auth 邮箱密码）
 * 游客可注册/登录并收藏；内容编辑与上传下载仍然只属于管理员账号。
 * 会话存 localStorage 并自动刷新；口令/密钥不进前端，只走 Supabase Auth。
 *
 * 角色判定（前端只决定界面，服务端 RLS 才是最终边界）：
 *   - admin：session.uid === ADMIN_UID，可编辑/上传/下载
 *   - 普通游客：已登录但不是 admin，可收藏，只读
 *   - 本机 localhost / 127.0.0.1 / file:// 且本地后端在线：可编辑（写本地 JSON）
 *   - URL 带 ?guest=1：强制只读，用于预览访客视角
 */
(function () {
  'use strict';

  var CONFIG = window.MURAL_CONFIG || {};
  var URL_BASE = String(CONFIG.supabaseUrl || 'https://nxyzfdrahwmtphngssmy.supabase.co').replace(/\/+$/, '');
  var KEY = CONFIG.supabaseKey || 'sb_publishable_V3zR0jiMGnUGasizsjhSww_aOBcZB7q';
  /* 管理员 uid：与 supabase/allowlist.sql 保持一致；只用于前端隐藏编辑入口 */
  var ADMIN_UID = String(CONFIG.adminUid || '08210ea6-c7e2-4e81-9fb6-a82afbfcfa48');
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
    if (isAdmin()) return true;
    /* 本机免登录只在本地后端（tools/server.py）在线时成立；若本机打开的是纯静态服务，
     * 写入会落到 Supabase 且无 session，服务端必然拒绝——此时不给编辑假象。 */
    return isLocalDev() && window.MURAL_BACKEND === 'local';
  }

  function hasSession() { return !!(session && session.access_token); }

  function isAdmin() { return !!(hasSession() && session.uid && session.uid === ADMIN_UID); }

  function token() { return session ? session.access_token : null; }

  function email() { return session ? (session.email || '') : ''; }

  function nickname() { return session ? (session.nickname || '') : ''; }

  /* 个人主页显示名：优先注册昵称，其次邮箱前缀 */
  function displayName() {
    if (!session) return '';
    return session.nickname || (session.email ? session.email.split('@')[0] : '用户');
  }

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
    var u = json.user || {};
    var meta = u.user_metadata || {};
    var prev = session || {};
    session = {
      access_token: json.access_token,
      refresh_token: json.refresh_token,
      /* 提前 30 秒视为过期，避免边界时刻 401 */
      expires_at: Date.now() + Math.max(30, (json.expires_in || 3600) - 30) * 1000,
      uid: u.id || prev.uid || '',
      email: u.email || prev.email || '',
      nickname: meta.nickname || prev.nickname || ''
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
    if (/email not confirmed/i.test(msg)) msg = '邮箱还未验证，请先点击验证邮件里的链接';
    if (/user already registered|already been registered/i.test(msg)) msg = '该邮箱已注册，请直接登录';
    if (/signups? not allowed|signup.*disabled|disable_signup/i.test(msg)) msg = '站点暂未开放注册，请联系管理员';
    if (/password should be at least|password.*characters/i.test(msg)) msg = '密码至少 6 位';
    if (/invalid email|unable to validate email/i.test(msg)) msg = '邮箱格式不正确';
    if (/rate limit|too many requests|over_email_send_rate_limit/i.test(msg)) msg = '操作太频繁，请稍后再试';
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

  /* 游客注册：Supabase 开了邮箱确认时只创建用户、不返回 session，
   * 需要用户点邮件里的链接后再登录；关闭确认则直接登录。 */
  function signup(mail, password, nick) {
    return fetch(URL_BASE + '/auth/v1/signup', {
      method: 'POST',
      headers: { apikey: KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: mail,
        password: password,
        data: { nickname: nick }
      })
    }).then(function (res) {
      return res.text().then(function (t) {
        if (!res.ok) throw new Error(readError(res, t));
        var j = JSON.parse(t);
        if (j && j.access_token) {
          saveTokens(j);
          return { signedIn: true };
        }
        var u = (j && j.user) || j || {};
        return { signedIn: false, email: u.email || mail };
      });
    });
  }

  /* 修改昵称 / 密码；两者都可选，只提交有变化的字段 */
  function updateProfile(patch) {
    return ensureFresh().then(function (t) {
      var body = {};
      var data = {};
      if (patch && patch.nickname != null) data.nickname = patch.nickname;
      if (Object.keys(data).length) body.data = data;
      if (patch && patch.password) body.password = patch.password;
      return fetch(URL_BASE + '/auth/v1/user', {
        method: 'PUT',
        headers: { apikey: KEY, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }).then(function (res) {
        return res.text().then(function (txt) {
          if (!res.ok) throw new Error(readError(res, txt));
          var u = JSON.parse(txt);
          var meta = u.user_metadata || {};
          if (session) {
            session.uid = u.id || session.uid;
            session.email = u.email || session.email;
            session.nickname = meta.nickname || session.nickname;
            persist();
          }
          return u;
        });
      });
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

  /* --------------------------- 登录 / 注册弹窗 --------------------------- */
  /* 视觉按设计稿 144:8949：580×334 面板、32 内边距、56 标签 + 448 输入、
   * 40 高输入框、底部 100 圆角玻璃按钮；登录只是少了昵称一行。 */
  var modal = null;
  var errNode = null;
  var submitBtn = null;
  var titleNode = null;
  var nickRow = null;
  var nickInput = null;
  var nickCount = null;
  var mailInput = null;
  var pwdInput = null;
  var switchBtn = null;
  var switchHint = null;
  var mode = 'login';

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
          '<h2 class="modal__title" id="authTitle">登录</h2>' +
          '<button class="btn-icon modal__close auth-close" type="button" aria-label="关闭">' +
            '<svg class="ico ico--28"><use href="#i-close"></use></svg>' +
          '</button>' +
        '</header>' +
        '<div class="modal__body auth-body">' +
          '<div class="auth-row" id="authNickRow" hidden>' +
            '<label class="auth-row__label" for="authNick">昵称<i>*</i></label>' +
            '<span class="auth-input">' +
              '<input id="authNick" type="text" maxlength="50" autocomplete="nickname" placeholder="请输入">' +
              '<em class="auth-count" id="authNickCount">0/50</em>' +
            '</span>' +
          '</div>' +
          '<div class="auth-row">' +
            '<label class="auth-row__label" for="authEmail">邮箱<i>*</i></label>' +
            '<span class="auth-input"><input id="authEmail" type="email" autocomplete="username" placeholder="请输入"></span>' +
          '</div>' +
          '<div class="auth-row">' +
            '<label class="auth-row__label" for="authPassword">密码<i>*</i></label>' +
            '<span class="auth-input"><input id="authPassword" type="password" autocomplete="current-password" placeholder="请输入"></span>' +
          '</div>' +
          '<p class="auth-error" id="authError" hidden></p>' +
        '</div>' +
        '<footer class="modal__foot auth-foot">' +
          '<button class="btn-glass modal__submit" id="authSubmit" type="button">登录</button>' +
        '</footer>' +
        '<p class="auth-switch-line"><span id="authSwitchHint">还没有账号？</span>' +
          '<button class="auth-switch" id="authSwitch" type="button">注册</button></p>' +
        '<p class="auth-contact">合作与建议：1103605705@qq.com</p>' +
      '</div>';
    document.body.appendChild(wrap);
    modal = wrap;
    errNode = wrap.querySelector('#authError');
    submitBtn = wrap.querySelector('#authSubmit');
    titleNode = wrap.querySelector('#authTitle');
    nickRow = wrap.querySelector('#authNickRow');
    nickInput = wrap.querySelector('#authNick');
    nickCount = wrap.querySelector('#authNickCount');
    mailInput = wrap.querySelector('#authEmail');
    pwdInput = wrap.querySelector('#authPassword');
    switchBtn = wrap.querySelector('#authSwitch');
    switchHint = wrap.querySelector('#authSwitchHint');

    wrap.querySelector('.auth-close').addEventListener('click', closeLogin);
    wrap.addEventListener('click', function (e) { if (e.target === wrap) closeLogin(); });
    submitBtn.addEventListener('click', doAuth);
    switchBtn.addEventListener('click', function () { setMode(mode === 'login' ? 'signup' : 'login'); });
    nickInput.addEventListener('input', function () {
      nickCount.textContent = nickInput.value.length + '/50';
    });
    [nickInput, mailInput, pwdInput].forEach(function (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); doAuth(); }
      });
    });
    /* 登录弹窗打开时吞掉 Esc，避免同时关掉下面的详情层 */
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !modal.classList.contains('is-open')) return;
      e.stopPropagation();
      closeLogin();
    }, true);
    return wrap;
  }

  function setMode(next) {
    mode = next === 'signup' ? 'signup' : 'login';
    var signup = mode === 'signup';
    titleNode.textContent = signup ? '注册' : '欢迎登录 观藏·壁画';
    submitBtn.textContent = signup ? '完成' : '登录';
    nickRow.hidden = !signup;
    switchHint.textContent = signup ? '已有账号？' : '还没有账号？';
    switchBtn.textContent = signup ? '登录' : '注册';
    pwdInput.setAttribute('autocomplete', signup ? 'new-password' : 'current-password');
    errNode.hidden = true;
    errNode.textContent = '';
    errNode.classList.remove('is-ok');
    if (signup) nickCount.textContent = nickInput.value.length + '/50';
  }

  function openLogin(nextMode) {
    ensureModal();
    if (window.UI && UI.closeDropdown) UI.closeDropdown();
    setMode(nextMode || 'login');
    modal.classList.add('is-open');
    modal.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(function () { modal.classList.add('is-in'); });
    setTimeout(function () {
      var input = mode === 'signup' ? nickInput : mailInput;
      if (input) input.focus({ preventScroll: true });
    }, 120);
  }

  function closeLogin() {
    if (!modal) return;
    modal.classList.remove('is-in');
    modal.classList.remove('is-open');
    modal.setAttribute('aria-hidden', 'true');
  }

  function afterAuth() {
    pwdInput.value = '';
    closeLogin();
    syncButton();
    var admin = isAdmin();
    var fromFav = !admin && window.MuralFav && window.MuralFav.hasPending && window.MuralFav.hasPending();
    if (window.UI && UI.toast) UI.toast(admin ? '管理员已登录' : (fromFav ? '已登录，正在收藏' : '已登录，可以收藏了'));
    if (!admin && !fromFav && window.MuralProfile && window.MuralProfile.open) {
      setTimeout(function () { window.MuralProfile.open(); }, 260);
    }
  }

  function doAuth() {
    var mail = mailInput.value.trim();
    var pwd = pwdInput.value;
    var nick = nickInput.value.trim();
    if (mode === 'signup') {
      if (!nick) { showError('请填写昵称'); nickInput.focus(); return; }
      if (nick.length > 50) { showError('昵称最多 50 个字符'); return; }
    }
    if (!mail || !pwd) { showError('请填写邮箱和密码'); return; }
    if (mode === 'signup' && pwd.length < 6) { showError('密码至少 6 位'); pwdInput.focus(); return; }

    var doingSignup = mode === 'signup';
    submitBtn.disabled = true;
    submitBtn.textContent = doingSignup ? '注册中…' : '登录中…';
    var task = doingSignup ? signup(mail, pwd, nick) : login(mail, pwd).then(function () { return { signedIn: true }; });
    task.then(function (res) {
      submitBtn.disabled = false;
      submitBtn.textContent = doingSignup ? '完成' : '登录';
      if (doingSignup && !res.signedIn) {
        setMode('login');
        mailInput.value = res.email || mail;
        showError('注册成功，请查收邮件完成验证后再登录', true);
        return;
      }
      afterAuth();
    }, function (err) {
      submitBtn.disabled = false;
      submitBtn.textContent = doingSignup ? '完成' : '登录';
      showError(err.message || (doingSignup ? '注册失败' : '登录失败'));
    });
  }

  function showError(msg, ok) {
    errNode.hidden = false;
    errNode.textContent = msg;
    errNode.classList.toggle('is-ok', !!ok);
  }

  /* ------------------------------- 导航入口 ------------------------------- */
  function syncButton() {
    var btn = document.getElementById('accountBtn');
    if (!btn) return;
    var label = btn.querySelector('#accountLabel');
    if (label) label.textContent = hasSession() ? displayName() : '登录';
    btn.hidden = false;
    btn.title = hasSession()
      ? ('已登录：' + (email() || displayName()) + ' · 点击打开个人主页' + (FORCE_GUEST ? '（?guest=1 强制只读预览）' : ''))
      : '登录 / 注册后可以收藏';
    btn.classList.toggle('is-authed', hasSession());
    btn.classList.toggle('is-admin', isAdmin());
  }

  function onAccountClick() {
    if (hasSession()) {
      if (window.MuralProfile && window.MuralProfile.open) window.MuralProfile.open();
      return;
    }
    openLogin('login');
  }

  function init() {
    syncButton();
    var btn = document.getElementById('accountBtn');
    if (btn) btn.addEventListener('click', onAccountClick);
    /* 老会话没有 uid / 昵称，或 token 快过期：后台静默续期一次 */
    var stale = hasSession() && (!session.uid || (session.expires_at && session.expires_at <= Date.now()));
    if (stale) {
      refresh().then(function () { syncButton(); }, function () { syncButton(); });
    }
  }

  window.MuralAuth = {
    canEdit: canEdit,
    hasSession: hasSession,
    isAdmin: isAdmin,
    token: token,
    uid: function () { return session ? (session.uid || '') : ''; },
    email: email,
    nickname: nickname,
    displayName: displayName,
    ensureFresh: ensureFresh,
    authHeaders: authHeaders,
    login: login,
    signup: signup,
    updateProfile: updateProfile,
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
