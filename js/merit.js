/* 加功德：导航栏全站累计 + 个人主页个人累计（个人点击同时累加到全站）。
 * 静态站没有可写的自有后端，用公开计数服务保存；失败时点击先留在本机，
 * 联网后自动补传，页面上始终显示「云端已确认 + 本机待上传」。 */
(function () {
  'use strict';

  var BASE = 'https://abacus.jasoncameron.dev';
  var NS = 'guan-cangmi';
  var SWING_EASE = 'cubic-bezier(.3,.5,.3,1)';
  var TUBE_EASE = 'cubic-bezier(.15,.8,.25,1)';
  var SWING_MS = 1220;
  var TUBE_MS = 1050;
  var TUBE_STEP = 10.8;
  var TUBE_PITCH = 3.6;   /* 竖纹间距；TUBE_STEP 恰好是它的 3 倍 */

  function readInt(key) {
    try {
      var n = parseInt(localStorage.getItem(key) || '0', 10);
      return isFinite(n) && n > 0 ? n : 0;
    } catch (e) { return 0; }
  }
  function writeInt(key, n) {
    try { localStorage.setItem(key, String(n)); } catch (e) { /* 隐私模式忽略 */ }
  }
  function fmt(n) {
    return String(Math.max(0, n | 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /* 震动反馈：Android 走 Vibration API；iOS Safari 没有该 API，
     用 17.4+ 的 switch 控件点击触发系统触感（必须在用户手势内同步调用）。
     隐藏控件仅用于触发触感，不参与布局与读屏。 */
  var hapticLabel = null;
  function buzz() {
    try {
      if (typeof navigator.vibrate === 'function') { navigator.vibrate(15); return; }
      if (!hapticLabel) {
        var id = 'haptic-switch';
        var label = document.createElement('label');
        label.setAttribute('for', id);
        label.setAttribute('aria-hidden', 'true');
        label.style.display = 'none';
        var box = document.createElement('input');
        box.type = 'checkbox';
        box.id = id;
        box.setAttribute('switch', '');
        box.setAttribute('tabindex', '-1');
        box.style.display = 'none';
        (document.body || document.documentElement).appendChild(box);
        (document.body || document.documentElement).appendChild(label);
        hapticLabel = label;
      }
      hapticLabel.click();
    } catch (e) { /* 无震动能力的设备静默 */ }
  }

  /* 转经筒：筒心阻尼甩动 + 筒身竖纹扫过。
     连点从当前角度/位移续接；竖纹每次恰好走 3 个间距，首尾图案同相，不会跳变 */
  function matrixOf(el) {
    var t = window.getComputedStyle(el).transform;
    if (!t || t === 'none') return null;
    var m = t.match(/matrix\(([^)]+)\)/);
    if (!m) return null;
    var p = m[1].split(',');
    return { a: parseFloat(p[0]), b: parseFloat(p[1]), tx: parseFloat(p[4]) };
  }

  function dropLater(node, ms) {
    setTimeout(function () {
      if (node.parentNode) node.parentNode.removeChild(node);
    }, ms);
  }

  function Counter(opt) {
    this.key = opt.key || '';
    this.remoteKey = opt.remoteKey || '';
    this.pendingKey = opt.pendingKey || '';
    this.label = opt.label || '功德';
    this.scope = opt.scope || '';
    this.toastOn = !!opt.toast;
    this.guestPrompt = !!opt.guestPrompt;
    this.remote = 0;
    this.pending = 0;
    this.sending = false;
    this.timer = 0;
    this.backoff = 400;
    this.gen = 0;
    this.toastAt = 0;
    this.fxSlot = 0;
    this.swingAnim = null;
    this.tubeAnim = null;
    /* 计数入口挂在按钮上，飘字各自独立渲染 */
    this.targets = [];
    this.onAdd = opt.onAdd || null;
  }

  Counter.prototype.total = function () { return this.remote + this.pending; };

  Counter.prototype.save = function () {
    if (!this.remoteKey) return;
    writeInt(this.remoteKey, this.remote);
    writeInt(this.pendingKey, this.pending);
  };

  Counter.prototype.render = function () {
    var n = fmt(this.total());
    for (var i = 0; i < this.targets.length; i++) {
      var t = this.targets[i];
      if (t.countEl) t.countEl.textContent = n;
      if (t.btn) t.btn.title = this.label + (this.scope ? ' · ' + this.scope + ' ' + n : ' · ' + n);
    }
  };

  Counter.prototype.toast = function (msg) {
    if (!this.toastOn) return;
    var now = Date.now();
    if (now - this.toastAt < 1200) return;
    this.toastAt = now;
    if (window.UI && UI.toast) UI.toast(msg);
  };

  Counter.prototype.attach = function (btn, countEl, fxEl, icoEl) {
    var self = this;
    var target = { btn: btn, countEl: countEl, fxEl: fxEl, icoEl: icoEl };
    /* 详情面板/个人主页每次重建：先剔除已脱离文档的旧入口，避免数组无限增长 */
    this.targets = this.targets.filter(function (t) {
      return t.btn && document.body.contains(t.btn);
    });
    this.targets.push(target);
    if (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        self.hit(target);
      });
    }
    this.render();
    return target;
  };

  Counter.prototype.bind = function (btn, countEl, fxEl, icoEl) {
    return this.attach(btn, countEl, fxEl, icoEl);
  };

  /* 切换计数目标（换账号）：放弃进行中的请求，按新的本地缓存重建 */
  Counter.prototype.reset = function (key, remoteKey, pendingKey) {
    if (this.timer) { clearTimeout(this.timer); this.timer = 0; }
    this.gen += 1;
    this.key = key || '';
    this.remoteKey = remoteKey || '';
    this.pendingKey = pendingKey || '';
    this.remote = this.remoteKey ? readInt(this.remoteKey) : 0;
    this.pending = this.pendingKey ? readInt(this.pendingKey) : 0;
    this.sending = false;
    this.backoff = 400;
    this.render();
  };

  Counter.prototype.load = function () {
    var self = this;
    var gen = this.gen;
    var key = this.key;
    if (!key) return;
    fetch(BASE + '/get/' + encodeURIComponent(NS) + '/' + encodeURIComponent(key), { cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (gen !== self.gen) return;
        if (data && typeof data.value === 'number') {
          self.remote = Math.max(self.remote, data.value);
          self.save();
          self.render();
        }
      })
      .catch(function () { /* 离线：先用本机缓存 */ })
      .then(function () { if (gen === self.gen && self.pending > 0) self.schedule(300); });
  };

  Counter.prototype.schedule = function (ms) {
    if (this.timer || this.sending) return;
    var self = this;
    this.timer = setTimeout(function () { self.flush(); }, ms || this.backoff);
  };

  Counter.prototype.flush = function () {
    this.timer = 0;
    if (this.sending || this.pending <= 0 || !this.key) return;
    var self = this;
    var gen = this.gen;
    var key = this.key;
    var remoteKey = this.remoteKey;
    var pendingKey = this.pendingKey;
    this.sending = true;
    fetch(BASE + '/hit/' + encodeURIComponent(NS) + '/' + encodeURIComponent(key), { cache: 'no-store' })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (!data || typeof data.value !== 'number') throw new Error('bad response');
        if (gen !== self.gen) {
          /* 请求期间换了账号：按旧 key 结算，避免下次登录重复补传 */
          var left = readInt(pendingKey);
          if (left > 0) writeInt(pendingKey, left - 1);
          return;
        }
        self.remote = Math.max(self.remote, data.value);
        self.pending = Math.max(0, self.pending - 1);
        self.backoff = 400;
        self.save();
        self.render();
      })
      .catch(function () {
        /* 计数服务不可达：保留待传数，指数退避重试 */
        if (gen === self.gen) self.backoff = Math.min(self.backoff * 2, 15000);
      })
      .then(function () {
        if (gen !== self.gen) return;
        self.sending = false;
        if (self.pending > 0) self.schedule(self.backoff);
      });
  };

  Counter.prototype.swing = function (icoEl) {
    if (!icoEl || !icoEl.animate) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var body = icoEl.querySelector('.pw-swing');
    var tube = icoEl.querySelector('.pw-tube');
    if (!body || !tube) return;

    var m = matrixOf(body);
    var from = m ? Math.atan2(m.b, m.a) * 180 / Math.PI : 0;
    if (this.swingAnim) this.swingAnim.cancel();
    /* 摇晃同时轻微胀大（峰值 1.08），回正时缩回原尺寸 */
    this.swingAnim = body.animate([
      { transform: 'rotate(' + from + 'deg) scale(1)', offset: 0, easing: SWING_EASE },
      { transform: 'rotate(-11deg) scale(1.08)', offset: .08, easing: SWING_EASE },
      { transform: 'rotate(9.5deg) scale(1.03)', offset: .19, easing: SWING_EASE },
      { transform: 'rotate(-8deg) scale(1.06)', offset: .32, easing: SWING_EASE },
      { transform: 'rotate(6.5deg) scale(1.03)', offset: .45, easing: SWING_EASE },
      { transform: 'rotate(-5deg) scale(1.04)', offset: .58, easing: SWING_EASE },
      { transform: 'rotate(3.5deg) scale(1.02)', offset: .71, easing: SWING_EASE },
      { transform: 'rotate(-2deg) scale(1.01)', offset: .83, easing: SWING_EASE },
      { transform: 'rotate(.7deg) scale(1)', offset: .93, easing: SWING_EASE },
      { transform: 'rotate(0deg) scale(1)', offset: 1 }
    ], { duration: SWING_MS, delay: 100, fill: 'both' });

    var tm = matrixOf(tube);
    var tx = tm ? tm.tx : 0;
    /* 竖纹是有限的一组矩形：每次点击累积 -10.8px 会把纹样推出裁切区，
       点几次后筒身就空了。按间距取余把相位收在一个周期内（图案同相，肉眼无跳变），
       保证位移始终有界、竖纹永远覆盖筒身。 */
    tx = tx % TUBE_PITCH;
    if (this.tubeAnim) this.tubeAnim.cancel();
    this.tubeAnim = tube.animate([
      { transform: 'translateX(' + tx + 'px)', offset: 0, easing: TUBE_EASE },
      { transform: 'translateX(' + (tx - TUBE_STEP) + 'px)', offset: 1 }
    ], { duration: TUBE_MS, delay: 40, fill: 'both' });
    /* 结束后把相位归零：10.8 是 3 个间距，图案同相，肉眼无变化 */
    var self = this;
    var anim = this.tubeAnim;
    anim.onfinish = function () {
      if (self.tubeAnim !== anim) return;
      anim.cancel();
      tube.style.transform = '';
    };
  };

  Counter.prototype.spawnFx = function (fxEl) {
    if (!fxEl) return;
    var olds = fxEl.querySelectorAll('.merit__ring');
    for (var i = 0; i < olds.length; i++) {
      if (olds[i].parentNode) olds[i].parentNode.removeChild(olds[i]);
    }
    var ring = document.createElement('span');
    ring.className = 'merit__ring';
    ring.addEventListener('animationend', function () {
      if (ring.parentNode) ring.parentNode.removeChild(ring);
    });
    dropLater(ring, 700);
    fxEl.appendChild(ring);

    /* 连点时沿图标横向错开、纵向错层，避免多个 +1 叠成一团 */
    var wide = window.innerWidth >= 480;
    var xs = wide ? [-30, -15, 0, 15, 30] : [-12, -6, 0, 6, 12];
    var slot = this.fxSlot;
    this.fxSlot = (this.fxSlot + 1) % xs.length;
    var plus = document.createElement('span');
    plus.className = 'merit__plus';
    plus.textContent = '+1';
    plus.style.marginLeft = (xs[slot] + Math.random() * 4 - 2).toFixed(1) + 'px';
    plus.style.top = (slot * 4) + 'px';
    plus.addEventListener('animationend', function () {
      if (plus.parentNode) plus.parentNode.removeChild(plus);
    });
    dropLater(plus, 1200);
    fxEl.appendChild(plus);
  };

  Counter.prototype.hit = function (target) {
    if (!this.key) {
      /* 个人计数按账号存：未登录先走登录弹窗（与收藏一致） */
      if (this.guestPrompt && window.MuralAuth && !MuralAuth.hasSession()) {
        MuralAuth.openLogin('login');
        if (window.UI) UI.toast('登录后即可加功德');
      }
      return;
    }
    target = target || this.targets[0];
    buzz();
    this.pending += 1;
    this.save();
    this.render();
    if (target) {
      this.swing(target.icoEl);
      this.spawnFx(target.fxEl);
    }
    if (this.toastOn && window.innerWidth < 480) this.toast('功德 +1 · 全站 ' + fmt(this.total()));
    this.schedule();
    /* 个人功德 +1 同时计入平台总功德（个人字段 ↔ 全站汇总） */
    if (this.onAdd) this.onAdd();
  };

  /* 不带动效地 +1：用于个人点击后同步累加全站计数 */
  Counter.prototype.bump = function () {
    if (!this.key) return;
    this.pending += 1;
    this.save();
    this.render();
    this.schedule();
  };

  /* ------------------------------ 全站（导航栏） ------------------------------ */
  var globalCounter = new Counter({
    key: 'merit',
    remoteKey: 'merit.remote.v1',
    pendingKey: 'merit.pending.v1',
    label: '加功德',
    scope: '全站',
    toast: true,
    /* 已登录用户在导航点加功德，同样计入其个人功德 */
    onAdd: function () { if (uid()) personal.bump(); }
  });

  function initGlobal() {
    var btn = document.getElementById('meritBtn');
    if (!btn) return;
    globalCounter.bind(btn, document.getElementById('meritCount'), document.getElementById('meritFx'), btn.querySelector('.merit__ico'));
    globalCounter.load();
    window.addEventListener('online', function () {
      globalCounter.backoff = 400;
      globalCounter.schedule(200);
    });
  }

  /* ------------------------------ 个人（个人主页） ------------------------------ */
  var personal = new Counter({
    label: '加功德',
    scope: '个人',
    guestPrompt: true,
    onAdd: function () { globalCounter.bump(); }
  });

  function uid() {
    return (window.MuralAuth && window.MuralAuth.uid) ? (window.MuralAuth.uid() || '') : '';
  }

  function syncPersonal() {
    var u = uid();
    personal.reset(
      u ? 'merit-user-' + u : '',
      u ? 'merit.p.remote.v1.' + u : '',
      u ? 'merit.p.pending.v1.' + u : ''
    );
    if (u) personal.load();
  }

  /* 个人主页的加功德入口 */
  function bindProfile(root) {
    if (!root) return;
    var btn = root.querySelector('#profileMeritBtn');
    if (!btn) return;
    personal.attach(
      btn,
      root.querySelector('#profileMeritCount'),
      root.querySelector('#profileMeritFx'),
      btn.querySelector('.profile__merit-ico')
    );
    syncPersonal();
  }

  window.Merit = { bindProfile: bindProfile };

  window.addEventListener('mural:auth', function () { syncPersonal(); });

  /* 有会话时先就绪个人计数，保证导航处点击也能记到个人名下 */
  if (uid()) syncPersonal();

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initGlobal);
  else initGlobal();
})();
