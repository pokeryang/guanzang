/* 站点入口：导航切换、玻璃指示器、拖拽手势、模块编排 */
(function () {
  'use strict';

  var UI = window.UI;
  var $ = UI.$;

  var NAV = {
    history: { module: 'event', entity: 'event', view: 'view-history' },
    deity: { module: 'figure', entity: 'person', view: 'view-deity' },
    sect: { module: 'sect', entity: 'sect', view: 'view-sect' },
    temple: { module: 'temple', entity: 'temple', view: 'view-temple' },
    mural: { module: 'mural', entity: 'mural', view: 'view-mural' }
  };
  var current = null;
  /* 云端增量合入后才需要补渲染的 tab（首次渲染已等待就绪，通常为空） */
  var dirty = {};

  /* 导航搜索：壁画 / 寺庙 tab 共用一条输入框，各自记住关键词 */
  var SEARCH_TABS = { mural: '', temple: '' };

  function moduleOf(key) {
    var meta = NAV[key];
    return meta ? window.Tabs[meta.module] : null;
  }

  function initSearch() {
    var input = $('#navSearchInput');
    if (!input) return;
    input.addEventListener('input', function () {
      if (!(current in SEARCH_TABS)) return;
      SEARCH_TABS[current] = input.value;
      var mod = moduleOf(current);
      if (mod && mod.search) mod.search(input.value);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      window.NavSearch.clear();
      input.blur();
    });
    window.NavSearch = {
      clear: function () {
        if (!(current in SEARCH_TABS)) return;
        input.value = '';
        SEARCH_TABS[current] = '';
        var mod = moduleOf(current);
        if (mod && mod.search) mod.search('');
      }
    };
  }

  function syncSearchInput(key) {
    var input = $('#navSearchInput');
    if (input) input.value = SEARCH_TABS[key] || '';
  }

  /* -------------------------- 拖拽手势（统一） -------------------------- */
  window.dragX = function (node, opts) {
    opts = opts || {};
    var down = false;
    var lx = 0, ly = 0, moved = 0;

    function onDown(e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      down = true;
      lx = e.clientX;
      ly = e.clientY;
      moved = 0;
      if (opts.onStart) opts.onStart(e);
    }
    function onMove(e) {
      if (!down) return;
      var dx = e.clientX - lx;
      var dy = e.clientY - ly;
      lx = e.clientX;
      ly = e.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved > 4) {
        node.classList.add('is-dragging');
        if (opts.onDrag) opts.onDrag(dx, dy, e);
      }
    }
    function onUp() {
      if (!down) return;
      down = false;
      node.classList.remove('is-dragging');
      if (opts.onEnd) opts.onEnd(moved);
      setTimeout(function () { moved = 0; }, 0);
    }

    node.addEventListener('pointerdown', onDown);
    /* 卡片内图片会触发浏览器原生拖拽，中断 pointermove，需屏蔽 */
    node.addEventListener('dragstart', function (e) { e.preventDefault(); });
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    node.addEventListener('click', function (e) {
      if (moved > 4) {
        e.preventDefault();
        e.stopPropagation();
      }
      moved = 0;
    }, true);
  };

  /* ---------------------------- 导航指示器 ---------------------------- */
  function moveGlider(instant) {
    var tabs = $('#navTabs');
    var g = $('#navGlider');
    var active = tabs.querySelector('.nav__tab.is-active');
    if (!active) return;
    if (instant) document.body.classList.add('is-booting');
    g.style.width = active.offsetWidth + 'px';
    g.style.transform = 'translateX(' + active.offsetLeft + 'px)';
    if (instant) {
      UI.raf(function () { document.body.classList.remove('is-booting'); });
    }
  }

  /* 切换时玻璃框做一次「放大再收回」的呼吸 */
  function pulseGlider() {
    var g = $('#navGlider');
    if (!g) return;
    g.classList.remove('is-pulse');
    void g.offsetWidth;
    g.classList.add('is-pulse');
  }

  /* ------------------------------ 切换 tab ---------------------------- */
  function setTab(key, instant) {
    if (!NAV[key]) key = 'deity';
    if (current === key && !instant) return;
    var prev = current;
    current = key;

    var meta = NAV[key];
    var target = document.getElementById(meta.view);

    if (prev) {
      var prevMeta = NAV[prev];
      var prevView = document.getElementById(prevMeta.view);
      if (prevView) prevView.classList.remove('is-active');
      var prevMod = window.Tabs[prevMeta.module];
      if (prevMod && prevMod.leave) prevMod.leave();
    }

    document.body.dataset.tab = key;
    syncSearchInput(key);
    UI.$$('.nav__tab').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.tab === key);
    });

    if (target) target.classList.add('is-active');
    moveGlider(instant);
    if (!instant) pulseGlider();

    var mod = window.Tabs[meta.module];
    if (dirty[key] && mod && mod.render) { delete dirty[key]; mod.render(); }
    if (mod && mod.enter) mod.enter();

    var enterLabel = $('#enterLabel');
    if (enterLabel) enterLabel.textContent = UI.entityEnter(meta.entity);
  }

  /* 双指缩放只允许出现在地图内：其余 tab / 详情 / 弹窗一律阻止整页缩放 */
  function pinchAllowed(target) {
    return current === 'temple' && !!(target && target.closest && target.closest('.temple'));
  }

  function guardPinch() {
    document.addEventListener('wheel', function (e) {
      if (!e.ctrlKey || pinchAllowed(e.target)) return;
      e.preventDefault();
    }, { capture: true, passive: false });
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (type) {
      document.addEventListener(type, function (e) {
        e.preventDefault();  /* Safari 手势缩放一律拦下：地图的双指缩放由 Leaflet 触摸事件处理，不靠页面缩放 */
      }, { passive: false });
    });
  }

  /* ------------------------------ 启动 -------------------------------- */
  function boot() {
    guardPinch();
    initSearch();
    var mods = window.Tabs || {};
    ['sect', 'event', 'figure', 'temple', 'mural'].forEach(function (name) {
      var mod = mods[name];
      if (!mod) return;
      var key = Object.keys(NAV).filter(function (k) { return NAV[k].module === name; })[0];
      var el = key ? document.getElementById(NAV[key].view) : null;
      if (el && mod.init) mod.init(el);
    });

    UI.$$('.nav__tab').forEach(function (btn) {
      btn.addEventListener('click', function () { setTab(btn.dataset.tab); });
    });
    var brand = document.querySelector('.brand');
    if (brand) {
      brand.addEventListener('click', function (e) {
        e.preventDefault();
        setTab('deity');
      });
    }

    var enterBtn = $('#enterBtn');
    if (enterBtn) {
      enterBtn.addEventListener('click', function () {
        var meta = NAV[current];
        var mod = meta && window.Tabs[meta.module];
        if (mod && mod.create) mod.create();
      });
    }

    /* 首屏等后端探测/云端增量合入完成后再渲染一次，避免先用种子数据渲染、
     * 之后云端补丁（如设主图）合入却不刷新列表；超时则先渲染再按实体补渲染。 */
    var painted = false;
    function renderAll() {
      if (mods.sect) mods.sect.render();
      if (mods.event) mods.event.render();
      if (mods.figure) mods.figure.render();
      if (mods.temple) mods.temple.render();
      if (mods.mural) mods.mural.render();
    }
    function firstPaint() {
      if (painted) return;
      painted = true;
      renderAll();
      setTab('deity', true);
    }
    if (window.MuralAPI && MuralAPI.onReady) {
      MuralAPI.onReady(function (touched) {
        if (!painted) { firstPaint(); return; }
        Object.keys(NAV).forEach(function (key) {
          if (!touched || !touched[NAV[key].entity]) return;
          var mod = window.Tabs[NAV[key].module];
          if (key === current) { if (mod && mod.render) mod.render(); }
          else dirty[key] = true;
        });
      });
    }
    setTimeout(firstPaint, 1200);
    window.addEventListener('resize', function () { moveGlider(true); });

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { moveGlider(true); });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();