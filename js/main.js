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

  /* 真机验证通过后转正：懒渲染+分批+按视口加载成为默认行为（防 iOS Safari 内存超限崩溃）。
     ?perf=off 退回旧全量渲染；?perf= 取 1/lazy/nowc/flat/nomap/noblur/nodrift/batch/safe 仍可单独调，
     nowarm3d 关掉人物行 360° 视频预热 */
  var PERF = (function () {
    var m = /[?&]perf=([^&]*)/.exec(location.search);
    var v = m ? m[1] : '';
    var safe = v === 'safe';
    var off = v === 'off' || v === '0';
    return {
      lazy: !off,
      nowc: !off,
      flat: safe || v === 'flat',
      nomap: safe || v === 'nomap',
      noblur: safe || v === 'noblur',
      nodrift: safe || v === 'nodrift',
      batch: !off,
      warm3d: !off && v !== 'nowarm3d'
    };
  })();
  window.PERF = PERF;
  ['nowc', 'flat', 'noblur', 'nodrift'].forEach(function (k) {
    if (PERF[k]) document.documentElement.classList.add('perf-' + k);
  });
  var lazyDone = {};

  /* ------------------------------- 登录态 -------------------------------
   * 公开站默认只读：访客看不到录入/下载/批量修改与详情里的编辑动作。
   * 登录（或 localhost 调试）后恢复全部入口。 */
  function editable() { return !(window.MuralAuth && !window.MuralAuth.canEdit()); }

  function applyAuthUI() {
    var admin = editable();
    var enter = $('#enterBtn');
    if (enter) enter.hidden = !admin;
    var exp = $('#exportBtn');
    if (exp) exp.hidden = !admin;
    document.body.dataset.role = admin ? 'admin' : 'guest';
    if (window.MuralAuth) window.MuralAuth.syncButton();
    syncNavFit(true);
  }

  /* ---------------------- 导航按显示优先级让位 ----------------------
   * 显示优先级（高→低）：logo ＞ 账号 ＞ tab ＞ 加功德 ＞ 筛选 ＞ 搜索 ＞ 站名 ＞ 录入 ＞ 下载
   * 宽度不足时按相反顺序收起；「文字收成图标」「筛选收成胶囊」等既有适配保留。
   * 每收一项重新量一次，直到 tab 条不再被挤压为止。 */
  var NAV_DROP = ['export', 'enter', 'name', 'contrib', 'search', 'filters', 'merit'];
  var navFitSig = '';

  function navSqueezed() {
    var nav = document.getElementById('nav');
    if (!nav) return false;
    /* 按自然宽度量：取消 flex 伸缩后累加三块的实际宽度；
       不用 scrollWidth 是因为溢出的部分若落进 padding 区，浏览器不会计入 scrollWidth。
       玻璃指示器是绝对定位，也不会被算进来。 */
    nav.classList.add('is-measuring');
    var cs = getComputedStyle(nav);
    var need = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    var gap = parseFloat(cs.columnGap) || 0;
    var count = 0;
    for (var i = 0; i < nav.children.length; i++) {
      var el = nav.children[i];
      if (getComputedStyle(el).display === 'none') continue;
      need += el.getBoundingClientRect().width;
      count++;
    }
    if (count > 1) need += gap * (count - 1);
    nav.classList.remove('is-measuring');
    return need > nav.clientWidth + 1;
  }

  function syncNavFit(force) {
    var nav = document.getElementById('nav');
    var filters = document.getElementById('navFilters');
    if (!nav || !nav.clientWidth) return;
    var filtersNeed = filters ? (parseFloat(filters.dataset.need) || 0) : 0;
    var sig = [nav.clientWidth, document.body.dataset.tab || '',
      document.body.dataset.role || '', filtersNeed].join('|');
    if (!force && sig === navFitSig) return;
    navFitSig = sig;

    NAV_DROP.forEach(function (key) { nav.classList.remove('is-drop-' + key); });
    var filtersShown = false;
    if (filters) {
      var fcs = getComputedStyle(filters);
      /* 手机端筛选在非壁画 tab 以 visibility:hidden 占位，不算真正显示 */
      filtersShown = fcs.display !== 'none' && fcs.visibility !== 'hidden';
    }
    if (filters) filters.classList.remove('is-collapsed');
    /* 展开态筛选组宽度即折叠阈值，首次显示时补量一次 */
    if (filtersShown) {
      var need = Math.ceil(filters.scrollWidth);
      if (need) filters.dataset.need = need;
    }
    if (navSqueezed()) {
      /* 先收成胶囊（筛选仍在），仍放不下再按优先级整项隐藏 */
      if (filtersShown) filters.classList.add('is-collapsed');
      if (navSqueezed()) {
        for (var i = 0; i < NAV_DROP.length; i++) {
          nav.classList.add('is-drop-' + NAV_DROP[i]);
          if (!navSqueezed()) break;
        }
      }
    }
    /* 让位会改变 tab 条的宽度和位置，指示器需要跟着重新对齐 */
    moveGlider(false);
  }

  window.NavFit = { sync: syncNavFit };

  window.addEventListener('mural:auth', function () {
    applyAuthUI();
    var meta = NAV[current];
    var mod = meta && window.Tabs[meta.module];
    if (mod && mod.render) mod.render();
  });

  /* ------------------------------- 深链 -------------------------------
   * #/deity/P001 可直接打开对应详情；开合详情用 pushState/history.back 维护历史，
   * 刷新与分享链接都停留在同一实体。history 只在这一层操作，UI/Tab 不发感知。 */
  var ROUTE_ENTITY = { history: 'event', deity: 'person', sect: 'sect', temple: 'temple', mural: 'mural' };
  var suppressRouteOpen = false;
  var routeOpened = false;

  function routeOfHash() {
    var m = /^#\/([a-z]+)\/([^/?#]+)$/.exec(location.hash || '');
    if (!m || !ROUTE_ENTITY[m[1]]) return null;
    return { tab: m[1], id: decodeURIComponent(m[2]) };
  }
  /* 线上 index 注入了指向 OSS 的 <base>，'#'/相对路径会被解析到那个源，
     history.pushState 直接抛 SecurityError 且被 catch 吞掉（深链、返回关闭全部失效）。
     这里用当前文档地址去掉 hash 拼绝对 URL，http 与 file:// 本地打开都成立 */
  function pageURL() { return (location.href || '').split('#')[0]; }
  function routeURL(tab, id) { return pageURL() + '#/' + tab + '/' + encodeURIComponent(id); }

  function openRoute(route) {
    if (!route) return;
    setTab(route.tab);
    var entity = ROUTE_ENTITY[route.tab];
    window.MuralAPI.get(entity, route.id).then(function (item) {
      if (!item) return;
      var mod = window.Tabs[NAV[route.tab].module];
      if (!mod || !mod.openDetail) return;
      suppressRouteOpen = true;
      mod.openDetail(item, null);
      suppressRouteOpen = false;
    });
  }

  function openInitialRoute() {
    if (routeOpened) return;
    routeOpened = true;
    var route = routeOfHash();
    if (route) openRoute(route);
  }

  window.addEventListener('mural:detail', function (e) {
    var d = e.detail || {};
    if (d.action === 'open') {
      if (suppressRouteOpen) return;
      var data = d.data;
      if (!data || !data.id || !current) return;
      var st = history.state;
      if (st && st.muralRoute && st.muralRoute.tab === current && st.muralRoute.id === data.id) return;
      /* 深链进入时详情层可能异步才 emit（模块先取关联数据），history.state 仍是空的，
         但 hash 已经指向这条详情：不能再 push 一条相同 URL 的历史，否则关闭时
         history.back() 回到同一条记录，详情永远关不掉 */
      var cur = routeOfHash();
      if (!st && cur && cur.tab === current && cur.id === data.id) return;
      var next = { tab: current, id: data.id };
      try {
        /* 详情内跳关联实体（上一个详情仍开着）时替换当前历史记录，不新增。
           否则关闭要走 history.back()，会退回上一条属于别的 tab 的详情路由，被弹到那个 tab。 */
        if ((st && st.muralRoute) || (cur && (cur.tab !== next.tab || cur.id !== next.id))) {
          history.replaceState({ muralRoute: next }, '', routeURL(current, data.id));
        } else {
          history.pushState({ muralRoute: next }, '', routeURL(current, data.id));
        }
      } catch (err) {}
      return;
    }
    if (d.action === 'close') {
      /* 关闭只清掉地址里的深链，不退回历史：历史栈上一条可能是别的 tab 的详情路由 */
      try { history.replaceState(null, '', pageURL()); } catch (err) {}
      /* 详情链内跳关联实体（壁画→绘制人物）会切 tab，关闭后回到进入详情前的 tab */
      if (d.originTab && d.originTab !== current) setTab(d.originTab);
    }
  });

  window.addEventListener('popstate', function () {
    var route = routeOfHash();
    if (route) { openRoute(route); return; }
    if (window.UI) window.UI.closeDetail();
  });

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

  /* ------------------------------ 切换 tab ---------------------------- */
  /* 跨 tab 联动：壁画封面变了，引用这幅壁画的人物/寺庙/事件 tab 下次进入时重渲染 */
  window.MuralMarkDirty = function (entity) {
    Object.keys(NAV).forEach(function (key) {
      if (NAV[key].entity === entity) dirty[key] = true;
    });
  };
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

    var mod = window.Tabs[meta.module];
    if (PERF.lazy && mod && mod.render && !lazyDone[key]) {
      lazyDone[key] = 1;
      delete dirty[key];
      mod.render();
    } else if (dirty[key] && mod && mod.render) { delete dirty[key]; mod.render(); }
    /* 渲染会改变导航可用控件宽度：先按优先级定下让位项，再量 tab 位置 */
    syncNavFit();
    moveGlider(instant);
    if (mod && mod.enter) mod.enter();

    var enterLabel = $('#enterLabel');
    if (enterLabel) enterLabel.textContent = UI.entityEnter(meta.entity);
  }

  /* 双指缩放只允许组件内部自己处理：寺庙地图（Leaflet）、人物 3D 转台、
     详情放大层（双指放大图片）。其余任何页面 / 任何端都不允许浏览器缩放整页。 */
  function pinchAllowed(target) {
    return current === 'temple' && !!(target && target.closest && target.closest('.temple'));
  }
  function componentPinchAllowed(target) {
    if (!target || !target.closest) return false;
    /* 地图：Leaflet 用 touch 事件自己算捏合缩放（容器已 touch-action:none） */
    if (target.closest('.temple__map-view, .leaflet-container')) return true;
    /* 人物 3D 转台：两指距离缩放模型，同样自己接管 */
    if (target.closest('.detail__hero-clip') && target.closest('.detail.is-turntable')) return true;
    /* 详情放大层：pointer 双指缩放图片 */
    if (target.closest('.detail-zoom')) return true;
    return false;
  }

  /* 手机 tap 兜底：手指轻点常带 10~30px 抖动，越过浏览器 ~10px 的 tap 阈值后
   * 会直接 pointercancel，click 永远不来——表现为「按钮看得见但点不动」。
   * 这里用 touchstart/move/end 自建轻量 tap：位移小、时间短的触摸补发一次 click。 */
  function bindTapFallback() {
    var SLOP = 28;
    var DUR = 700;
    var SELECTOR = 'button, a, [role="button"], .figure-card, .brand, label, #confirm';
    var sx = 0, sy = 0, t0 = 0, maxD = 0, target = null, multi = false, sawClick = false;
    var synthEl = null, synthAt = 0;

    document.addEventListener('click', function (e) {
      sawClick = true;
      /* 补发点击后浏览器若又补一个原生 click，吞掉避免双触发 */
      if (e.isTrusted && synthEl && Date.now() - synthAt < 400 && synthEl.contains(e.target)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);

    document.addEventListener('touchstart', function (e) {
      if (e.touches.length > 1) { multi = true; target = null; return; }
      multi = false;
      sawClick = false;
      var t = e.touches[0];
      sx = t.clientX; sy = t.clientY; t0 = Date.now(); maxD = 0;
      target = e.target;
    }, { capture: true, passive: true });

    document.addEventListener('touchmove', function (e) {
      if (!target || e.touches.length > 1) { multi = true; return; }
      var t = e.touches[0];
      maxD = Math.max(maxD, Math.abs(t.clientX - sx) + Math.abs(t.clientY - sy));
    }, { capture: true, passive: true });

    document.addEventListener('touchend', function () {
      var el = target;
      var dt = Date.now() - t0;
      var moved = maxD;
      target = null;
      if (!el || multi || dt > DUR || moved > SLOP || sawClick) return;
      /* 没有可点击的祖先时直接对触点元素补发：详情空白处关闭、图像放大等
         依赖冒泡的处理器，也需要收到这次「点击」 */
      var hit = el.closest ? (el.closest(SELECTOR) || el) : el;
      if (!hit || !hit.isConnected) return;
      if (/^(input|textarea|select)$/i.test(hit.tagName)) return;
      if (typeof hit.click !== 'function') return;
      setTimeout(function () {
        if (sawClick || !hit.isConnected) return;
        synthEl = hit;
        synthAt = Date.now();
        hit.click();
      }, 0);
    }, { capture: true, passive: true });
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
    /* iOS Safari 会忽略 user-scalable=no，gesture* 在个别版本也不可靠：
       两指及以上的 touchmove 直接拦掉默认行为（必须 passive:false 才拦得住），
       只放行地图与 3D 转台这类自己处理捏合的组件 */
    document.addEventListener('touchmove', function (e) {
      if (!e.touches || e.touches.length < 2) return;
      if (componentPinchAllowed(e.target)) return;
      if (e.cancelable) e.preventDefault();
    }, { capture: true, passive: false });
  }

  /* 防保存：屏蔽图片/视频的右键菜单与拖拽；截图、录屏、开发者工具无法从网页侧阻止 */
  function protectMedia() {
    document.addEventListener('contextmenu', function (e) {
      var t = e.target;
      if (t && t.closest && t.closest('img, video')) e.preventDefault();
    });
    document.addEventListener('dragstart', function (e) {
      var t = e.target;
      if (t && /^(IMG|VIDEO)$/.test(t.tagName)) e.preventDefault();
    });
  }

  /* ------------------------------ 启动 -------------------------------- */
  function boot() {
    applyAuthUI();
    guardPinch();
    protectMedia();
    bindTapFallback();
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
    var backendAuthSynced = false;
    function renderAll() {
      if (mods.sect) mods.sect.render();
      if (mods.event) mods.event.render();
      if (mods.figure) mods.figure.render();
      if (mods.temple) mods.temple.render();
      if (mods.mural) mods.mural.render();
    }
    /* 投稿审核通过后由 js/contrib.js 调一次，让列表拿到本地合并后的数据 */
    window.MuralShell = { repaint: renderAll };
    function firstPaint() {
      if (painted) return;
      painted = true;
      if (!PERF.lazy) renderAll();
      setTab('deity', true);
      openInitialRoute();
    }
    if (window.MuralAPI && MuralAPI.onReady) {
      MuralAPI.onReady(function (touched) {
        /* 后端探测晚于 boot：本地后端在线时免登录可编辑，就绪后补一次权限 UI */
        if (!backendAuthSynced) { backendAuthSynced = true; applyAuthUI(); }
        if (!painted) { firstPaint(); return; }
        Object.keys(NAV).forEach(function (key) {
          if (!touched || !touched[NAV[key].entity]) return;
          var mod = window.Tabs[NAV[key].module];
          if (key === current) { if (mod && mod.render) mod.render(); }
          else dirty[key] = true;
        });
        /* 深链详情可能早于云端增量合入打开（还停在种子/上次缓存），合入后按同一路由补一次 */
        var route = routeOfHash();
        if (route && touched && touched[ROUTE_ENTITY[route.tab]] && UI.isDetailOpen()) openRoute(route);
      });
    }
    setTimeout(firstPaint, 1200);
    window.addEventListener('resize', function () { syncNavFit(true); moveGlider(true); });

    /* 加功德计数、账号文案等异步变化会挤动 tab 条，尺寸一变就重新对齐指示器 */
    if (window.ResizeObserver) {
      var navRO = new ResizeObserver(function () { moveGlider(false); });
      ['.nav__left', '#navTabs', '#navActions'].forEach(function (sel) {
        var el = document.querySelector(sel);
        if (el) navRO.observe(el);
      });
    }

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { syncNavFit(true); moveGlider(true); });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();