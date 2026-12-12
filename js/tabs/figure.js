/* 神明（人物）tab：身份竖轨 + 多行横滑卡片（惯性/自动漂移 + 纵向切换身份） */
(function () {
  'use strict';

  var UI = window.UI;
  var API = window.MuralAPI;
  var root = null;
  var figureEl = null;
  var stack = null;
  var railEl = null;
  var persons = [];
  var personFallback = {};  /* personId -> 关联壁画首图（人物未录入图片时的展示兜底） */
  var rows = [];          /* [{ id, label, el, track, offset, vel, dir, maxShift, content }] */
  var railItems = [];
  var activeRailId = null;
  var activeIndex = 0;
  var rowH = 1080;

  var DRIFT = 18;         /* 自动漂移速度 px/s */
  var MAX_VEL = 2000;
  var ROW_LEFT = 240;     /* 轨道起点，避开左侧身份竖轨 */
  /* 手机竖轨收窄到 64，轨道起点同步左移（与 css/tabs.css 的 ≤799 规则对应） */
  function rowLeft() { return window.innerWidth < 800 ? 72 : ROW_LEFT; }

  /* PRD 神明 tab 只展示这六类身份（对应 IT01–IT06）；「上师」排在最底部 */
  var DEITY_IDENTITIES = ['佛', '菩萨', '本尊', '女尊', '护法', '上师'];

  var WHEEL_STEP = 90;    /* 双指/滚轮累计位移达到该值切换一档身份 */
  var WHEEL_LOCK = 650;   /* 切换后的冷却，避免一次惯性连跳多行 */
  var wheelAcc = 0;
  var wheelLockUntil = 0;

  var wheelX = { vel: 0, lastT: 0, timer: null };

  var last = 0;
  var driftRaf = null;
  var running = false;
  var snapping = false;
  var seq = 0;            /* 身份切换序号，用于丢弃被打断的过渡回调 */

  var gesture = {
    id: null, active: false, axis: '', pt: 'mouse', sx: 0, sy: 0, dx: 0, dy: 0,
    moved: 0, vx: 0, vy: 0, t: 0, lastT: 0
  };

  /* ------------------------------ 卡片 ------------------------------ */
  /* 3D 人物：主图固定为转台正面帧（视频首帧导出的 poster） */
  function modelPoster(url) {
    return String(url || '').replace(/\.(mp4|webm|m4v|mov)(\?.*)?$/i, '-poster.jpg');
  }

  function cardFallbackSrc(item) {
    var fb = personFallback[item.id];
    /* 卡片与详情同源：用 720 方图，320 缩略图在 2x 屏上会糊 */
    return UI.cardImage(item, fb && (fb.images[0] || fb.thumb));
  }

  function cardSrc(item) {
    if (item.model3dUrl) return modelPoster(item.model3dUrl);
    return cardFallbackSrc(item);
  }

  /* 无 src / 加载失败的 <img>，浏览器会画一圈 1px 浅灰描边（Safari 同样）。
     垫一张透明 GIF 让元素始终是「已加载」的合法图片，黑色占位才没有白边 */
  var BLANK_SRC = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  function hasRealSrc(img) {
    var s = img && img.getAttribute('src');
    return !!s && s !== BLANK_SRC;
  }

  function card(item) {
    var el = UI.el('button', 'figure-card');
    el.type = 'button';
    el.dataset.id = item.id;
    var raw = cardSrc(item);
    /* 兜底图来自关联壁画：沿用该壁画的封面焦点，否则其他 tab 会露出未裁的长图 */
    var fi = item.model3dUrl ? { src: raw, pos: '' } : UI.focusImage(raw, 300, 0.75);
    var alt = item.model3dUrl ? cardFallbackSrc(item) : '';
    var altFi = alt ? UI.focusImage(alt, 300, 0.75) : null;
    el.innerHTML =
      '<img class="figure-card__img" alt="" draggable="false" decoding="async" src="' + BLANK_SRC + '" data-src="' + UI.esc(fi.src) + '"' +
        (fi.pos ? ' style="object-position:' + UI.esc(fi.pos) + '"' : '') +
        (alt ? ' data-alt-src="' + UI.esc(altFi.src) + '"' : '') + '>' +
      '<span class="figure-card__head">' +
        '<span class="figure-card__title">' +
          '<span class="figure-card__name">' + UI.esc(item.name) + '</span>' +
          (item.model3dUrl ? '<span class="figure-card__3d">360°旋转</span>' : '') +
        '</span>' +
        (item.tibetanName ? '<span class="figure-card__tib" lang="bo">' + UI.esc(item.tibetanName) + '</span>' : '') +
      '</span>' +
      '<span class="figure-card__intro">' + UI.esc(item.intro || '') + '</span>';
    var img = el.querySelector('.figure-card__img');
    /* 加载失败也退回透明像素：浏览器给破图画的白边同样要去掉。
       退回后 src=BLANK，下次 syncRowImgs/warmRow 会当未加载重新补一次 */
    img.addEventListener('error', function onErr() {
      if (alt && img.getAttribute('src') !== altFi.src) {
        img.setAttribute('src', altFi.src);
        img.style.objectPosition = altFi.pos;
        return;
      }
      img.setAttribute('src', BLANK_SRC);
    });
    el.addEventListener('click', function () {
      openDetail(item, el.querySelector('.figure-card__img'));
    });
    return el;
  }

  /* 每个人物只出现一张卡，不循环平铺 */
  function group(list) {
    var g = UI.el('span', 'figure__group');
    var seen = {};
    list.forEach(function (item) {
      if (!item || seen[item.id]) return;
      seen[item.id] = 1;
      g.appendChild(card(item));
    });
    return g;
  }

  /* 卡片排序：有 360° 视频 > 有上传图 > 仅关联壁画 > 都没有；同档保持数据表原序。
     壁画图片一律按 M 编号命名（assets/murals/M032.jpg），自有上传图不带该编号 */
  function personRank(p) {
    if (p.model3dUrl) return 0;
    var hasOwn = (p.images || []).some(function (s) {
      return s && String(s).indexOf('placeholder') < 0 && !/\/M\d+\./.test(String(s));
    });
    if (hasOwn) return 1;
    return personFallback[p.id] ? 2 : 3;
  }
  /* 人工放置：只在同档内把卡片挪到锚点之前，不跨档破坏上面的排序规则。
     用于甲方单独指定的位置，重导 Excel 也不会丢 */
  var MANUAL_PLACEMENT = [
    { id: 'P028', before: 'P192' }, /* 普贤王如来 → 燃灯佛与宝生佛之间 */
    { id: 'P039', before: 'P027' }, /* 普贤菩萨 → 金刚萨埵与十一面观音之间 */
    { id: 'P018', after: 'P270' }   /* 金刚亥母 → 大孔雀佛母之后 */
  ];
  function placeManual(list) {
    var out = list.slice();
    MANUAL_PLACEMENT.forEach(function (rule) {
      var from = -1;
      out.forEach(function (p, i) { if (p.id === rule.id) from = i; });
      if (from < 0) return;
      var item = out.splice(from, 1)[0];
      var to = -1;
      var anchorId = rule.before || rule.after;
      out.forEach(function (p, i) { if (p.id === anchorId) to = i; });
      if (to < 0 || personRank(item) !== personRank(out[to])) {
        out.splice(from, 0, item);
        return;
      }
      out.splice(rule.after ? to + 1 : to, 0, item);
    });
    return out;
  }
  function orderPeople(list) {
    var sorted = list.slice().sort(function (a, b) { return personRank(a) - personRank(b); });
    return placeManual(sorted);
  }

  function measureRow(row) {
    if (!row || !row.content) return;
    var viewW = (figureEl && figureEl.clientWidth) || 0;
    row.maxShift = Math.max(0, row.content.offsetWidth + rowLeft() - viewW);
    if (row.offset < -row.maxShift) row.offset = -row.maxShift;
    if (row.offset > 0) row.offset = 0;
    applyRow(row);
  }

  function rowH_now() {
    return rowH || 1080;
  }

  function applyRow(row) {
    if (!row) return;
    var t = 'translate3d(' + row.offset + 'px,0,0)';
    if (row.track) row.track.style.transform = t;
    /* 首尾副本与本体保持同一横移量，纵向衔接时无位置跳变 */
    if (row.dup && row.dup.track) row.dup.track.style.transform = t;
  }

  /* 单份卡片不循环：越过首尾就回弹，避免出现重复人物 */
  function clampRow(row, bounce) {
    if (!row) return;
    var max = row.maxShift || 0;
    if (row.offset > 0 || max <= 0) {
      row.offset = 0;
      if (bounce && row.vel > 0) row.vel = -row.vel * 0.3;
      row.dir = -1;
    } else if (row.offset < -max) {
      row.offset = -max;
      if (bounce && row.vel < 0) row.vel = -row.vel * 0.3;
      row.dir = 1;
    }
  }

  function applyStack(extra) {
    if (!stack) return;
    var y = -activeIndex * rowH_now() + (extra || 0);
    stack.style.transform = 'translate3d(0,' + y + 'px,0)';
  }

  /* ------------------------------ 身份行 ------------------------------ */
  function buildRow(identity, list) {
    var el = UI.el('div', 'figure__row');
    el.dataset.identity = identity.id;

    var track = UI.el('span', 'figure__track');
    var g1 = group(list);
    track.appendChild(g1);
    el.appendChild(track);
    el.style.top = (rows.length * rowH_now()) + 'px';

    var row = {
      id: identity.id, label: identity.label, el: el, track: track,
      offset: 0, vel: 0, dir: -1, maxShift: 0, content: g1,
      videoUrls: list.filter(function (p) { return p.model3dUrl; })
        .map(function (p) { return p.model3dUrl; })
    };
    rows.push(row);

    UI.raf(function () { measureRow(row); });
    return el;
  }

  function animateRow(row) {
    if (!row) return;
    UI.$$('.figure-card', row.el).forEach(function (c, i) {
      c.classList.remove('enter');
      void c.offsetWidth;
      c.classList.add('enter');
      c.style.animationDelay = Math.min(i * 0.03, 0.36) + 's';
    });
  }

  /* 加载顺序：当前视野前 5 张图 → 当前行 360° 视频 → 其余图片。
     同域并发连接有限，视频插在 5 张之后才能先于剩余图片占到连接。
     只加载当前身份行的图片：loading=lazy 在 translate3d 轨道里不生效，
     全量 200+ 张会挤占连接、慢网络下可视卡片长时间空白 */
  var WARM_IMG_FIRST = 5;

  function loadImg(img) {
    if (!img || hasRealSrc(img)) return;
    var src = img.getAttribute('data-src');
    if (!src) return;
    img.loading = 'eager';
    img.setAttribute('src', src);
  }

  function queueRowLoad(row, imgs) {
    var first = imgs.slice(0, WARM_IMG_FIRST);
    var rest = imgs.slice(WARM_IMG_FIRST);
    first.forEach(loadImg);
    if (!row._videoWarmed && row.videoUrls && row.videoUrls.length) {
      row._videoWarmed = true;
      if (videoWarmAllowed()) {
        /* 等视频请求真正发出（loadstart）再排其余图片，否则它们会先占满连接，
           视频又排到后面去 */
        warmVideos(row.videoUrls, function () { rest.forEach(loadImg); });
        return;
      }
    }
    rest.forEach(loadImg);
  }

  function warmRow(row) {
    if (!row) return;
    if (window.PERF && window.PERF.batch) { syncRowImgs(row); return; }
    var imgs = UI.$$('.figure-card__img', row.el).filter(function (img) {
      return !hasRealSrc(img) && img.getAttribute('data-src');
    });
    queueRowLoad(row, imgs);
    pumpVideoQueue();
  }

  /* ---- 仅 ?perf=batch：按卡片离视口的远近决定加载/卸载 ----
   * iPhone Safari 整页解码位图超限会直接杀进程；一行 42 张 810×1080 原图
   * 同时解码就是几百 MB。视野外不加载，离屏远的摘掉 src 释放解码缓存。 */
  var IMG_LOAD_MARGIN = 480;
  var IMG_DROP_MARGIN = 1200;

  function syncRowImgs(row) {
    if (!row || !figureEl) return;
    var viewW = figureEl.clientWidth;
    var pending = [];
    UI.$$('.figure-card__img', row.el).forEach(function (img) {
      var src = img.getAttribute('data-src');
      if (!src) return;
      var r = img.getBoundingClientRect();
      if (r.right < -IMG_DROP_MARGIN || r.left > viewW + IMG_DROP_MARGIN) {
        if (hasRealSrc(img)) img.setAttribute('src', BLANK_SRC);
        return;
      }
      if (!hasRealSrc(img) && r.right > -IMG_LOAD_MARGIN && r.left < viewW + IMG_LOAD_MARGIN) {
        pending.push(img);
      }
    });
    queueRowLoad(row, pending);
    pumpVideoQueue();
    row._syncedAt = row.offset;
  }

  /* ---- 360° 视频预热 ----
   * 媒体元素请求视频走 no-cors，不需要 OSS 配 CORS；压缩数据进 HTTP 缓存后，
   * 进详情时 #detailHero3d 用同一 URL 可直接命中，省掉首次加载等待。
   * 只顺序预热当前身份行的视频；省流量/低速网络跳过；打开详情时暂停，
   * 避免和真正的播放器抢带宽。 */
  var warmVideoEl = null;
  var warmQueue = [];
  var warmBusy = false;
  var warmTimer = 0;
  var warmPoll = 0;
  var warmDone = null;
  var warmCheck = null;
  var warmFireStart = null;
  var warmStartCb = null;
  var warmCurrent = '';
  var warmedVideos = {};
  var WARM_VIDEO_TIMEOUT = 20000;

  function videoWarmAllowed() {
    if (window.PERF && window.PERF.warm3d === false) return false;
    var c = navigator.connection;
    if (!c) return true;
    if (c.saveData) return false;
    return c.effectiveType !== 'slow-2g' && c.effectiveType !== '2g';
  }

  function warmVideos(urls, onStart) {
    (urls || []).forEach(function (url) {
      if (!url || warmedVideos[url]) return;
      warmedVideos[url] = 1;
      warmQueue.push(url);
    });
    pumpVideoQueue(onStart);
  }

  function pumpVideoQueue(onStart) {
    if (warmBusy || !warmQueue.length || UI.isDetailOpen()) {
      if (onStart) onStart();
      return;
    }
    if (!warmVideoEl) {
      var v = document.createElement('video');
      v.preload = 'auto';
      v.muted = true;
      v.setAttribute('muted', '');
      v.setAttribute('playsinline', '');
      v.setAttribute('aria-hidden', 'true');
      /* 不能 display:none：部分浏览器不给不可见媒体分配缓冲 */
      v.style.cssText = 'position:fixed;left:-2px;top:-2px;width:2px;height:2px;opacity:0;pointer-events:none;';
      document.body.appendChild(v);
      warmVideoEl = v;
    }
    var el = warmVideoEl;
    var url = warmQueue.shift();
    warmBusy = true;
    warmCurrent = url;
    warmStartCb = onStart || null;
    warmFireStart = function () {
      el.removeEventListener('loadstart', warmFireStart);
      if (!warmStartCb) return;
      var fn = warmStartCb;
      warmStartCb = null;
      fn();
    };
    el.addEventListener('loadstart', warmFireStart);
    var settle = function () {
      if (warmDone !== settle) return;
      el.removeEventListener('progress', check);
      el.removeEventListener('loadedmetadata', check);
      el.removeEventListener('error', settle);
      el.removeEventListener('loadstart', warmFireStart);
      if (warmStartCb) { var fn = warmStartCb; warmStartCb = null; fn(); }
      clearInterval(warmPoll);
      clearTimeout(warmTimer);
      warmDone = null;
      warmCheck = null;
      warmBusy = false;
      if (warmCurrent === url) warmCurrent = '';
      pumpVideoQueue();
    };
    /* 不能缓冲到一半就换下一支：换 src 会中止未完成的请求，
       这一支等于没预热到。等整段基本缓冲完（或超时）再放行。 */
    var check = function () {
      if (!isFinite(el.duration) || el.duration <= 0) return;
      var end = el.buffered.length ? el.buffered.end(el.buffered.length - 1) : 0;
      if (end >= el.duration - 0.5) settle();
    };
    warmDone = settle;
    warmCheck = check;
    el.addEventListener('progress', check);
    el.addEventListener('loadedmetadata', check);
    el.addEventListener('error', settle);
    warmPoll = setInterval(check, 500);
    /* 低电量模式/慢网可能一直缓冲不满，到点放行下一支 */
    warmTimer = setTimeout(settle, WARM_VIDEO_TIMEOUT);
    el.src = url;
    try { el.load(); } catch (e) {}
    /* loadstart 正常几毫秒就到；兜底保证其余图片不会被永久扣住 */
    setTimeout(warmFireStart, 120);
  }

  function pauseWarmVideo(resume) {
    if (!warmVideoEl) return;
    if (warmDone) {
      warmVideoEl.removeEventListener('error', warmDone);
      warmDone = null;
    }
    if (warmCheck) {
      warmVideoEl.removeEventListener('progress', warmCheck);
      warmVideoEl.removeEventListener('loadedmetadata', warmCheck);
      warmCheck = null;
    }
    if (warmFireStart) {
      warmVideoEl.removeEventListener('loadstart', warmFireStart);
      warmFireStart = null;
    }
    /* 不管视频有没有开始，排队中的其余图片都要放行 */
    if (warmStartCb) { var fn = warmStartCb; warmStartCb = null; fn(); }
    clearInterval(warmPoll);
    clearTimeout(warmTimer);
    warmBusy = false;
    /* 切到别的 tab 时保留未加载完的这一支，回到人物 tab 再接着预热 */
    if (resume && warmCurrent) warmQueue.unshift(warmCurrent);
    warmCurrent = '';
    warmVideoEl.removeAttribute('src');
    try { warmVideoEl.load(); } catch (e) {}
  }

  function coolRow(row) {
    if (!row) return;
    UI.$$('.figure-card__img', row.el).forEach(function (img) {
      if (hasRealSrc(img)) img.setAttribute('src', BLANK_SRC);
    });
  }

  function placeRailDot() {
    if (!railEl || !activeRailId) return;
    var dot = railEl.querySelector('.rail__dot');
    var rec = railItems.filter(function (r) { return r.id === activeRailId; })[0];
    if (!dot || !rec) return;
    var railBox = railEl.getBoundingClientRect();
    var itemBox = rec.el.getBoundingClientRect();
    dot.style.top = (itemBox.top - railBox.top + itemBox.height / 2 - 5) + 'px';
  }

  function activeRail(id) {
    activeRailId = id;
    railItems.forEach(function (r) {
      r.el.classList.toggle('is-active', r.id === id);
    });
    placeRailDot();
  }

  function bindRailResize() {
    if (bindRailResize.bound) return;
    bindRailResize.bound = true;
    window.addEventListener('resize', function () {
      if (figureEl && stack) {
        rowH = figureEl.clientHeight || rowH;
        fitRail();
        rows.forEach(function (r, i) {
          r.el.style.top = (i * rowH) + 'px';
          measureRow(r);
          if (window.PERF && window.PERF.batch) syncRowImgs(r);
        });
        applyStack(0);
        capRailToIntro();
      }
      placeRailDot();
    });
  }

  /* 身份竖轨按视口安全区收敛间距并整体居中，保证不压导航、不溢出底部 */
  function fitRail() {
    var list = railEl && railEl.querySelector('.rail__list');
    if (!list || !list.children.length) return;
    var count = list.children.length;
    var h = (figureEl && figureEl.clientHeight) || 1080;
    var navH = (document.querySelector('.nav') || { offsetHeight: 100 }).offsetHeight + 16;
    var bottom = h - 56;
    var avail = Math.max(160, bottom - navH);
    var gap = Math.max(10, Math.min(64, (avail - count * 24) / Math.max(1, count - 1)));
    list.style.setProperty('--rail-gap', gap.toFixed(1) + 'px');
    list.style.top = (h / 2).toFixed(1) + 'px';
  }

  /* 竖轨与卡片都垂直居中：窄屏上最后一项可能压到卡片简介。
     间距先按可用高度放宽（CSS 上限 52/56），这里按实际重叠量再收一次 */
  function capRailToIntro() {
    var list = railEl && railEl.querySelector('.rail__list');
    var row = rows[activeIndex];
    var intro = row && row.el && row.el.querySelector('.figure-card__intro');
    if (!list || !intro || list.children.length < 2) return;
    var gap = parseFloat(getComputedStyle(list).rowGap);
    if (!gap) return;
    /* 列表居中：间距收 Δg，底部上移 Δg*(n-1)/2，所以按重叠量的 2 倍收 */
    for (var i = 0; i < 3; i++) {
      var overlap = list.getBoundingClientRect().bottom + 6 - intro.getBoundingClientRect().top;
      if (overlap <= 0.5) break;
      gap = Math.max(10, gap - overlap * 2 / (list.children.length - 1));
      list.style.setProperty('--rail-gap', gap.toFixed(1) + 'px');
    }
    placeRailDot();
  }

  /* 身份行按「本体 + 同序副本」两段渲染（见 render），纵向首尾衔接靠副本过渡 */
  function identityCount() { return rows.length ? rows.length / 2 : 0; }

  function jumpTo(index) {
    activeIndex = index;
    if (!stack) return;
    stack.classList.add('is-instant');
    applyStack(0);
    void stack.offsetWidth;
    stack.classList.remove('is-instant');
  }

  /* 过渡落在副本段后无感切回本体段（内容完全相同，不产生视觉变化） */
  function normalize() {
    var n = identityCount();
    if (!n || activeIndex < n) return;
    jumpTo(activeIndex - n);
    var row = rows[activeIndex];
    if (row) {
      activeRail(row.id);
      warmRow(row);
    }
  }

  function setActive(i, animate) {
    var n = identityCount();
    if (!n) return;
    var prevRow = rows[activeIndex] || null;
    /* 向前越过第一行（滚轮/点击）：先无感落到同内容的副本段，末行才会从上方露出 */
    if (i < 0) {
      jumpTo(activeIndex + n);
      i += n;
    }
    /* 同一身份存在本体/副本两份，取距当前位置最近的一份，实现首尾相接且不横跨整列 */
    var base = ((i % n) + n) % n;
    var best = base;
    var bestD = Math.abs(base - activeIndex);
    if (Math.abs(base + n - activeIndex) < bestD) best = base + n;
    if (base - n >= 0 && Math.abs(base - n - activeIndex) < Math.abs(best - activeIndex)) best = base - n;
    activeIndex = best;
    if (!stack) return;
    var my = ++seq;
    if (animate !== false) {
      snapping = true;
      stack.classList.add('is-snap');
      var done = function () {
        if (my !== seq) return;
        snapping = false;
        stack.classList.remove('is-snap');
        stack.removeEventListener('transitionend', done);
        normalize();
        /* batch 模式：切走后冷却旧行，只保留当前行的解码位图 */
        if (window.PERF && window.PERF.batch && prevRow && prevRow !== rows[activeIndex]) coolRow(prevRow);
      };
      stack.addEventListener('transitionend', done);
      setTimeout(done, 700);
    }
    applyStack(0);
    var row = rows[activeIndex];
    if (row) {
      activeRail(row.id);
      warmRow(row);
      if (animate) animateRow(row);
    }
  }

  function pickIdentity(id) {
    var idx = -1;
    rows.forEach(function (r, i) { if (r.id === id && idx < 0) idx = i; });
    if (idx < 0 || idx === activeIndex) return;
    setActive(idx, true);
  }

  /* ------------------------------ 渲染 ------------------------------ */
  function render(opts) {
    if (!root) return;
    API.list('person').then(function (res) {
      /* 首页只渲染可见人物；隐藏项仍可按 id 从关联入口打开详情 */
      persons = (res.items || []).filter(function (p) {
        return API.homeVisible('person', p);
      });
      return API.fallbackThumbs('person').then(function (map) {
        personFallback = map || {};
      });
    }).then(function () {
      root.innerHTML = '';
      rows = [];
      railItems = [];
      stack = null;
      railEl = null;
      activeIndex = 0;
      seq += 1;         /* 作废上一轮尚未结束的过渡回调 */

      if (!persons.length) {
        UI.emptyState(root, {
          title: '暂无人物',
          text: '人物数据尚未接入，接入接口后将按身份分类横向陈列。',
          hint: '可先用「录入人物」添加第一条记录',
          actionLabel: '录入人物',
          onAction: create
        });
        return;
      }

      /* 按 DEITY_IDENTITIES 的顺序排列竖轨与身份行（上师置底），不沿用数据表枚举顺序 */
      var enumByLabel = {};
      API.enums.identity.forEach(function (e) { enumByLabel[e.label] = e; });
      var identities = DEITY_IDENTITIES.map(function (label) { return enumByLabel[label]; })
        .filter(function (e) { return !!e; });
      var ids = {};
      persons.forEach(function (p) { if (p.identityId) ids[p.identityId] = (ids[p.identityId] || 0) + 1; });

      figureEl = UI.el('div', 'figure');
      railEl = UI.el('div', 'rail');
      railEl.innerHTML = '<span class="rail__line"></span><span class="rail__dot"></span><div class="rail__list"></div>';
      var railList = railEl.querySelector('.rail__list');

      identities.forEach(function (e) {
        var btn = UI.el('button', 'rail__item' + (ids[e.id] ? '' : ' is-empty'), UI.esc(e.label));
        btn.type = 'button';
        btn.addEventListener('click', function () { pickIdentity(e.id); });
        railList.appendChild(btn);
        railItems.push({ id: e.id, el: btn });
      });

      stack = UI.el('div', 'figure__stack');
      /* 两段同序渲染：前段本体、后段副本，纵向切换时借助副本实现首尾无缝衔接 */
      for (var pass = 0; pass < 2; pass++) {
        identities.forEach(function (e) {
          if (!ids[e.id]) return;
          var list = orderPeople(persons.filter(function (p) { return p.identityId === e.id; }));
          stack.appendChild(buildRow(e, list));
        });
      }
      var half = rows.length / 2;
      for (var d = 0; d < half; d++) {
        rows[d].dup = rows[d + half];
        rows[d + half].dup = rows[d];
      }

      figureEl.appendChild(stack);
      figureEl.appendChild(railEl);
      figureEl.appendChild(UI.el('div', 'tab-mask tab-mask--bottom'));
      root.appendChild(figureEl);

      rowH = figureEl.clientHeight || 1080;
      fitRail();
      rows.forEach(function (r) { r.el.style.top = (rows.indexOf(r) * rowH) + 'px'; });
      stack.classList.add('is-instant');
      applyStack(0);
      requestAnimationFrame(function () { stack.classList.remove('is-instant'); });

      var start = 0;
      rows.forEach(function (r, i) { if (r.id === 'IT01') start = i; /* 默认定位「佛」 */ });
      /* 编辑保存后的重渲染：回到原身份行并保留横滑位置，不跳回「佛」 */
      if (opts && opts.keepId) {
        rows.forEach(function (r, i) {
          if (r.id === opts.keepId && i < identityCount()) start = i;
        });
      }
      if (opts && opts.offsets) {
        rows.forEach(function (r) {
          if (typeof opts.offsets[r.id] === 'number') r.offset = opts.offsets[r.id];
        });
      }
      setActive(start, false);
      capRailToIntro();

      bindGesture();
      bindRailResize();

      if (!running) {
        running = true;
        last = 0;
        driftRaf = requestAnimationFrame(tick);
      }
    });
  }

  /* ------------------------------ 手势 ------------------------------ */
  /* 横向位移/惯性始终作用在本体行上，副本行由 applyRow 同步 */
  function activeRow() {
    var n = identityCount();
    return n ? rows[activeIndex % n] : null;
  }

  function onDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (gesture.id !== null) return;
    /* 竖轨分类是纯点击目标：不参与卡片拖拽，否则手指抖动带来的几像素位移
       会让下面的 click 抑制逻辑把这次点按当成拖拽吞掉 */
    if (e.target && e.target.closest && e.target.closest('.rail__item')) return;
    /* 一触即停：拖拽 / 双指点击都立刻收住惯性 */
    var live = activeRow();
    if (live) { live.vel = 0; live._lastDx = 0; }
    /* 抓住过渡中的身份行：立即落位并作废尚未执行的回调，避免拖拽中被归位 */
    if (stack && stack.classList.contains('is-snap')) {
      seq += 1;
      stack.classList.remove('is-snap');
      normalize();
    }
    wheelX.vel = 0;
    clearTimeout(wheelX.timer);
    gesture.id = e.pointerId;
    gesture.active = true;
    gesture.axis = '';
    gesture.pt = e.pointerType || 'mouse';
    gesture.sx = e.clientX;
    gesture.sy = e.clientY;
    gesture.dx = 0;
    gesture.dy = 0;
    gesture.moved = 0;
    gesture.vx = 0;
    gesture.vy = 0;
    gesture.t = e.timeStamp;
    gesture.lastT = e.timeStamp;
  }

  function onMove(e) {
    if (!gesture.active || e.pointerId !== gesture.id) return;
    var dx = e.clientX - gesture.sx;
    var dy = e.clientY - gesture.sy;
    gesture.moved = Math.max(gesture.moved, Math.abs(dx) + Math.abs(dy));
    if (!gesture.axis) {
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
        gesture.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
        figureEl.classList.add('is-dragging');
        if (gesture.axis === 'x') {
          var r = activeRow();
          if (r) r.vel = 0;
        }
      } else {
        return;
      }
    }
    var dt = Math.max((e.timeStamp - gesture.lastT) / 1000, 0.008);
    var instX = (dx - gesture.dx) / dt;
    var instY = (dy - gesture.dy) / dt;
    gesture.vx = gesture.vx * 0.7 + instX * 0.3;
    gesture.vy = gesture.vy * 0.7 + instY * 0.3;
    gesture.dx = dx;
    gesture.dy = dy;
    gesture.lastT = e.timeStamp;

    if (gesture.axis === 'x') {
      var row = activeRow();
      if (!row) return;
      var prev = row._lastDx || 0;
      row.offset += gesture.dx - prev;
      row._lastDx = gesture.dx;
      clampRow(row, false);
      applyRow(row);
      if (window.PERF && window.PERF.batch && Math.abs(row.offset - (row._syncedAt || 0)) > 320) syncRowImgs(row);
    } else if (gesture.axis === 'y') {
      var n = identityCount();
      /* 在第一行继续下拉：切到内容相同的副本段，向上露出末行，实现首尾衔接 */
      if (n && activeIndex === 0 && gesture.dy > 0) jumpTo(n);
      applyStack(gesture.dy);
    }
  }

  function onUp(e) {
    if (!gesture.active || (e && e.pointerId !== gesture.id)) return;
    var axis = gesture.axis;
    var moved = gesture.moved;
    var dy = gesture.dy;
    var vy = gesture.vy;

    gesture.active = false;
    gesture.id = null;
    gesture.axis = '';
    if (figureEl) figureEl.classList.remove('is-dragging');

    var row = activeRow();
    if (row) row._lastDx = 0;

    if (axis === 'x' && row) {
      if (moved <= tapSlop()) {
        /* 抖动级位移按点击处理：把卡片退回原位，避免轻点后卡片留下偏移 */
        row.offset -= gesture.dx;
        clampRow(row, false);
        applyRow(row);
      } else {
        var sample = gesture.vx;
        row.vel = Math.max(-MAX_VEL, Math.min(MAX_VEL, sample || 0));
        if (Math.abs(row.vel) < 60) row.vel = 0;
        /* 手势方向决定后续自动漂移方向：向左滑继续向左，向右滑继续向右；
           到达首尾时仍由 clampRow 反转（默认左、末端右） */
        var toward = Math.abs(gesture.vx) >= 60 ? gesture.vx : gesture.dx;
        if (toward < 0) row.dir = -1;
        else if (toward > 0) row.dir = 1;
      }
    }

    if (axis === 'y') {
      var target = activeIndex;
      var vh = rowH_now();
      if (Math.abs(vy) > 480) target += vy < 0 ? 1 : -1;
      else if (dy < -vh * 0.16) target += 1;
      else if (dy > vh * 0.16) target -= 1;
      setActive(target, true);
    }

    setTimeout(function () { gesture.moved = 0; }, 0);
    gesture.dx = 0;
    gesture.dy = 0;
    gesture.vx = 0;
    gesture.vy = 0;
    if (moved > 6) gesture.moved = moved;
  }

  /* 电脑触控板双指 / 滚轮：横向滑动卡片，纵向滑动切换身份行 */
  function onWheel(e) {
    if (!rows.length || gesture.active) return;
    if (UI.isDetailOpen() || document.body.classList.contains('detail-morphing')) return;

    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      var row = activeRow();
      if (!row) return;
      e.preventDefault();
      var dx = e.deltaX * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 1 : 1);
      /* 双指横滑只跟手位移，不追加惯性，松手即停 */
      row.vel = 0;
      row.offset -= dx;
      /* 触控板横滑后，自动漂移沿用这次滑动的移动方向 */
      row.dir = dx > 0 ? -1 : 1;
      clampRow(row, false);
      applyRow(row);
      wheelAcc = 0;
      return;
    }

    var now = Date.now();
    if (now < wheelLockUntil) {
      e.preventDefault();
      return;
    }
    var dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rowH_now() : 1);
    wheelAcc += dy;
    if (Math.abs(wheelAcc) < WHEEL_STEP) {
      e.preventDefault();
      return;
    }

    var dir = wheelAcc > 0 ? 1 : -1;
    wheelAcc = 0;
    e.preventDefault();
    wheelLockUntil = now + WHEEL_LOCK;
    setActive(activeIndex + dir, true);
  }

  /* 触摸抖动容差：真机轻点的位移常达 10~20px，超过它才算拖拽 */
  function tapSlop() {
    return gesture.pt === 'touch' ? 26 : 6;
  }

  function bindGesture() {
    if (!figureEl || figureEl.dataset.gesture) return;
    figureEl.dataset.gesture = '1';
    figureEl.addEventListener('pointerdown', onDown);
    figureEl.addEventListener('wheel', onWheel, { passive: false });
    figureEl.addEventListener('dragstart', function (e) { e.preventDefault(); });
    figureEl.addEventListener('click', function (e) {
      if (gesture.moved > tapSlop()) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
    if (!bindGesture.bound) {
      bindGesture.bound = true;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    }
  }

  /* ------------------------------ 帧循环 ------------------------------ */
  function tick(ts) {
    if (!running) return;
    if (window.PERF && (window.PERF.nodrift || window.PERF.flat)) { running = false; driftRaf = 0; return; }
    if (!last) last = ts;
    var dt = Math.min((ts - last) / 1000, 0.064);
    last = ts;

    var row = activeRow();
    if (row && !gesture.active) {
      /* batch 模式：横移超过一段距离后按新视口位置补加载/卸载 */
      if (window.PERF && window.PERF.batch && Math.abs(row.offset - (row._syncedAt || 0)) > 320) syncRowImgs(row);
      var busy = UI.isDetailOpen() || document.body.classList.contains('detail-morphing');
      var momentum = Math.abs(row.vel) > 24;
      if (momentum) {
        row.offset += row.vel * dt;
        row.vel *= Math.exp(-dt * 3.4);
        clampRow(row, true);
        applyRow(row);
      } else {
        row.vel = 0;
        if (!busy && row.maxShift > 0) {
          row.offset += (row.dir || -1) * DRIFT * dt;
          clampRow(row, false);
          applyRow(row);
        }
      }
    }

    driftRaf = requestAnimationFrame(tick);
  }

  /* ------------------------------ 详情 ------------------------------ */
  function create() {
    UI.openForm('person', null, { onSaved: render });
  }

  function actionsFor(item) {
    return [
      {
        label: '编辑',
        onClick: function () {
          UI.openForm('person', item, {
            onSaved: function () {
              /* 保存后重渲染会重建整个 tab：记住当前身份行与横滑位置，保持原地。
                 每行有本体/副本两份，副本的 offset 字段不参与手势只跟视觉同步，只取本体。 */
              var keepId = activeRailId;
              var offsets = {};
              rows.forEach(function (r) {
                if (typeof offsets[r.id] !== 'number') offsets[r.id] = r.offset;
              });
              render({ keepId: keepId, offsets: offsets });
              API.get('person', item.id).then(function (fresh) { if (fresh) openDetail(fresh, null); });
            }
          });
        }
      },
      {
        label: '删除', danger: true,
        onClick: function () {
          UI.confirm({
            title: '删除人物',
            text: '删除「' + item.name + '」后不可恢复，确定删除吗？',
            okText: '删除'
          }).then(function (ok) {
            if (!ok) return;
            API.remove('person', item.id).then(function () {
              UI.closeDetail();
              render();
              UI.toast('已删除');
            });
          });
        }
      }
    ];
  }

  /* 设主图后同步更新卡片（同一人物有首尾两段副本）；data-src 是滚动补加载的源，必须一起改，
     否则卡片离开视野被卸载后再回来会按旧图重载 */
  function refreshCardImg(id, src) {
    persons.forEach(function (p) { if (p.id === id) p.mainImage = src; });
    if (!root) return;
    UI.$$('.figure-card[data-id="' + id + '"] .figure-card__img', root).forEach(function (img) {
      /* 主图若取自关联壁画，同样套用该壁画的封面裁切 */
      var fi = UI.focusImage(src, 300, 0.75);
      img.setAttribute('data-src', fi.src);
      img.src = fi.src;
      img.style.objectPosition = fi.pos;
    });
  }

  function openDetail(item, sourceEl) {
    if (!item) return;
    /* 预热让位给真正的播放器：同一 URL 已进 HTTP 缓存，播放器接着取即可 */
    if (item.model3dUrl) pauseWarmVideo();
    Promise.all([API.muralsOfPerson(item.id), API.list('temple'), API.fallbackThumbs('person')]).then(function (res) {
      var murals = res[0].items || [];
      var temples = res[1].items || [];
      var fb = res[2][item.id];
      /* 左图顺序：主图 → 人物自有图片 → 关联壁画图片 */
      var own = UI.ownImages(item, murals);
      var muralImgs = UI.muralsImages(murals);
      var legacyMural = murals.filter(function (m) { return m.id === (res[0].mainId || null); })[0] || null;
      var legacyMain = legacyMural ? (legacyMural.thumb || (legacyMural.images || [])[0] || '') : '';
      var montage = UI.galleryImages(item, own, muralImgs, legacyMain);
      var images = montage.images.length ? montage.images : (fb ? fb.images : []);
      var mainSrc = montage.main || (images[0] || '');
      /* 旧 personMural.isMain 主图：新主图 mainImage 缺失时，详情首图也要跟预览卡一致（都取该主图壁画） */
      if (!item.mainImage && legacyMural) {
        var legacyRep = (legacyMural.images || [])[0] || legacyMural.thumb || '';
        if (legacyRep) {
          images = [legacyRep].concat(images.filter(function (s) { return s !== legacyRep; }));
          mainSrc = legacyRep;
        }
      }
      function isMainSrc(src) {
        return !!src && src === mainSrc;
      }
      function isMainMural(m) {
        if (!mainSrc) return false;
        return (m.images || []).indexOf(mainSrc) >= 0 || m.thumb === mainSrc || UI.cardImage(m) === mainSrc;
      }
      var mainMural = murals.filter(isMainMural)[0] || null;
      function templeOf(id) {
        var hit = temples.filter(function (t) { return t.id === id; })[0];
        return hit ? hit.name : '';
      }
      /* 自有图片与壁画图都可设主图：统一写人物行的 mainImage（URL） */
      function setMain(ref) {
        var url = '';
        if (ref.indexOf('image|') === 0) {
          url = ref.slice(6);
        } else {
          var m = murals.filter(function (x) { return x.id === ref; })[0];
          if (!m) return;
          url = m.thumb || (m.images || [])[0] || UI.cardImage(m);
        }
        if (!url) return;
        API.update('person', item.id, { mainImage: url }).then(function (fresh) {
          item.mainImage = url;
          refreshCardImg(item.id, url);
          UI.toast('已设为主图');
          openDetail(fresh || item, null);
        });
      }
      var hasModel = !!item.model3dUrl;
      /* 收藏缩略图优先级：3D 正面帧 > 人物图片 > 关联壁画（主图）> 关联壁画（非主图） */
      var favImg = '';
      if (hasModel) favImg = modelPoster(item.model3dUrl);
      if (!favImg && own.length) favImg = (mainSrc && own.indexOf(mainSrc) >= 0) ? mainSrc : own[0];
      if (!favImg && mainMural) {
        favImg = (mainSrc && isMainMural(mainMural) ? mainSrc : '') ||
          (mainMural.images || [])[0] || mainMural.thumb || UI.cardImage(mainMural);
      }
      if (!favImg) {
        murals.forEach(function (m) {
          if (favImg || m === mainMural) return;
          favImg = (m.images || [])[0] || m.thumb || UI.cardImage(m);
        });
      }
      /* 每张图取各自名称：来自壁画的图显示壁画名，人物自有图显示人物名 */
      var imageLabels = images.map(function (src) {
        var hit = murals.filter(function (m) {
          return (m.images || []).indexOf(src) >= 0 || m.thumb === src || UI.cardImage(m) === src;
        })[0];
        return hit ? hit.name : item.name;
      });
      UI.openDetail({
        title: item.name,
        entity: 'person',
        pinyin: item.pinyin,
        tibetan: item.tibetanName || '',
        mediaLabel: mainMural ? mainMural.name : item.name,
        variant: 'person',
        hint: hasModel ? '拖动 360° 旋转，双指缩放，双击复位' : '',
        /* 录入的是 360° 环绕视频时，左图区换成可拖动的视频转台 */
        turntable: hasModel ? item.model3dUrl : '',
        favImg: favImg,
        images: images,
        imageLabels: imageLabels,
        source: sourceEl && hasRealSrc(sourceEl) ? sourceEl : null,
        data: item,
        blocks: [
          {
            type: 'kvrow',
            items: [
              { label: '身份类型', value: API.enumLabel('identity', item.identityId), w: 48 },
              { label: '人物别名', value: item.aliases, w: 48 },
              { label: '人物封号', value: item.honorific, w: 48 },
              { label: '出生时间', value: item.eraText || (item.birthYear ? item.birthYear + '年' : ''), w: 48 },
              { label: '所属教派', w: 48, links: UI.refLinks('sect', item.sectId ? [item.sectId] : [], sectCache) }
            ]
          },
          { type: 'text', label: '人物简介', value: item.intro || '—' },
          { type: 'text', label: '壁画绘制特点', value: item.muralStyle || '—' },
          {
            type: 'gallery', label: '人物图片', empty: '暂无上传图片',
            items: own.map(function (src, i) {
              return {
                id: 'image|' + src, name: '图片 ' + (i + 1), img: src,
                isMain: isMainSrc(src), onSetMain: !hasModel
              };
            })
          },
          {
            type: 'gallery', label: '关联壁画',
            items: murals.map(function (m) {
              return {
                id: m.id, name: m.name, img: UI.cardImage(m), meta: templeOf(m.templeId), mural: true,
                isMain: isMainMural(m), onSetMain: !hasModel
              };
            })
          }
        ],
        actions: actionsFor(item),
        /* 详情首图上的「设为主图」：当前这张无论是自有图还是关联壁画都可设 */
        heroMainOf: function (src) {
          /* 3D 人物的主图固定为转台正面帧，不提供设主图 */
          if (!src || hasModel) return null;
          var m = murals.filter(function (x) {
            return (x.images || []).indexOf(src) >= 0 || x.thumb === src || UI.cardImage(x) === src;
          })[0];
          if (!m && own.indexOf(src) < 0 && !(fb && src === fb.thumb)) return null;
          return {
            isMain: src === mainSrc,
            onSet: function () {
              if (own.indexOf(src) >= 0) setMain('image|' + src);
              else if (m) setMain(m.id);
              else if (fb && fb.muralId) setMain(fb.muralId);
            }
          };
        },
        onThumb: function (id) {
          if (id.indexOf('image|') === 0) return;
          var m = murals.filter(function (x) { return x.id === id; })[0];
          /* 走统一跳转：切到壁画 tab，深链 tab 与实体保持一致 */
          if (m) UI.openRelated('mural', m.id);
        },
        onSetMain: setMain
      });
    });
  }

  var sectCache = null;

  window.Tabs = window.Tabs || {};
  window.Tabs.figure = {
    init: function (el) {
      root = el;
      API.list('sect').then(function (r) { sectCache = r.items || []; });
    },
    render: render,
    enter: function () {
      if (!running && stack) { running = true; last = 0; driftRaf = requestAnimationFrame(tick); }
      pumpVideoQueue();
    },
    leave: function () {
      running = false;
      if (driftRaf) cancelAnimationFrame(driftRaf);
      driftRaf = null;
      pauseWarmVideo(true);
    },
    create: create,
    openDetail: openDetail
  };
})();