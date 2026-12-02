/* 加功德：全站累计敲击数。
 * 静态站没有可写的自有后端，用公开计数服务保存；失败时点击先留在本机，
 * 联网后自动补传，页面上始终显示「云端已确认 + 本机待上传」。 */
(function () {
  var BASE = 'https://abacus.jasoncameron.dev';
  var NS = 'guan-cangmi';
  var KEY = 'merit';
  var REMOTE_KEY = 'merit.remote.v1';
  var PENDING_KEY = 'merit.pending.v1';

  var remote = 0;
  var pending = 0;
  var sending = false;
  var timer = 0;
  var backoff = 400;
  var toastAt = 0;
  var fxSlot = 0;
  var spinAnim = null;
  var btn, countEl, fxEl, icoEl;

  function readInt(key) {
    try {
      var n = parseInt(localStorage.getItem(key) || '0', 10);
      return isFinite(n) && n > 0 ? n : 0;
    } catch (e) { return 0; }
  }
  function writeInt(key, n) {
    try { localStorage.setItem(key, String(n)); } catch (e) { /* 隐私模式忽略 */ }
  }
  function save() {
    writeInt(REMOTE_KEY, remote);
    writeInt(PENDING_KEY, pending);
  }
  function fmt(n) {
    return String(Math.max(0, n | 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function total() { return remote + pending; }

  function render() {
    var n = fmt(total());
    if (countEl) countEl.textContent = n;
    if (btn) btn.title = '加功德 · 全站 ' + n;
  }

  function toast(msg) {
    var now = Date.now();
    if (now - toastAt < 1200) return;
    toastAt = now;
    if (window.UI && UI.toast) UI.toast(msg);
  }

  /* 从当前角度继续，连点时不会突然跳回 0°，每次点击都完整转一圈 */
  function currentDeg(el) {
    var t = window.getComputedStyle(el).transform;
    if (!t || t === 'none') return 0;
    var m = t.match(/matrix\(([^)]+)\)/);
    if (!m) return 0;
    var p = m[1].split(',');
    var deg = Math.atan2(parseFloat(p[1]), parseFloat(p[0])) * 180 / Math.PI;
    return (deg % 360 + 360) % 360;
  }

  function spin() {
    if (!icoEl) return;
    if (!icoEl.animate) {
      icoEl.classList.remove('is-spin');
      void icoEl.offsetWidth;
      icoEl.classList.add('is-spin');
      return;
    }
    var from = currentDeg(icoEl);
    if (spinAnim) spinAnim.cancel();
    spinAnim = icoEl.animate([
      { transform: 'rotate(' + from + 'deg)' },
      { transform: 'rotate(' + (from + 360) + 'deg)' }
    ], { duration: 620, easing: 'cubic-bezier(.3, .72, .25, 1)' });
  }

  function dropLater(node, ms) {
    setTimeout(function () {
      if (node.parentNode) node.parentNode.removeChild(node);
    }, ms);
  }

  function spawnFx() {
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
    var slot = fxSlot;
    fxSlot = (fxSlot + 1) % xs.length;
    var plus = document.createElement('span');
    plus.className = 'merit__plus';
    plus.textContent = '+1';
    plus.style.marginLeft = (xs[slot] + Math.random() * 4 - 2).toFixed(1) + 'px';
    plus.style.bottom = (-slot * 5) + 'px';
    plus.addEventListener('animationend', function () {
      if (plus.parentNode) plus.parentNode.removeChild(plus);
    });
    dropLater(plus, 1200);
    fxEl.appendChild(plus);
  }

  function schedule(ms) {
    if (timer || sending) return;
    timer = setTimeout(flush, ms || backoff);
  }

  function flush() {
    timer = 0;
    if (sending || pending <= 0) return;
    sending = true;
    fetch(BASE + '/hit/' + encodeURIComponent(NS) + '/' + encodeURIComponent(KEY), { cache: 'no-store' })
      .then(function (res) { return res.json(); })
      .then(function (data) {
        if (!data || typeof data.value !== 'number') throw new Error('bad response');
        remote = Math.max(remote, data.value);
        pending = Math.max(0, pending - 1);
        backoff = 400;
        save();
        render();
      })
      .catch(function () {
        /* 计数服务不可达：保留待传数，指数退避重试 */
        backoff = Math.min(backoff * 2, 15000);
      })
      .then(function () {
        sending = false;
        if (pending > 0) schedule(backoff);
      });
  }

  function hit() {
    pending += 1;
    save();
    render();
    spin();
    spawnFx();
    if (window.innerWidth < 480) toast('功德 +1 · 全站 ' + fmt(total()));
    schedule();
  }

  function init() {
    btn = document.getElementById('meritBtn');
    if (!btn) return;
    countEl = document.getElementById('meritCount');
    fxEl = document.getElementById('meritFx');
    icoEl = btn.querySelector('.merit__ico');

    remote = readInt(REMOTE_KEY);
    pending = readInt(PENDING_KEY);
    render();
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      hit();
    });
    window.addEventListener('online', function () { backoff = 400; schedule(200); });

    fetch(BASE + '/get/' + encodeURIComponent(NS) + '/' + encodeURIComponent(KEY), { cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (data && typeof data.value === 'number') {
          remote = Math.max(remote, data.value);
          save();
          render();
        }
      })
      .catch(function () { /* 离线：先用本机缓存 */ })
      .then(function () { if (pending > 0) schedule(300); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
