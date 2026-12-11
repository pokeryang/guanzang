/* 寺庙 tab：高德栅格底图（自由缩放/移动）+ 设计稿 120×205 标注卡 + 不交叉引线 + 详情浮层 */
(function () {
  'use strict';

  var UI = window.UI;
  var API = window.MuralAPI;
  var root = null;
  var templeEl = null;
  var mapEl = null;
  var cardsEl = null;
  var map = null;
  var items = [];
  var records = [];
  var sectCache = [];
  var personCache = [];
  var templeFallback = {};  /* templeId -> 关联壁画首图（寺庙未录入图片时的展示兜底） */
  var paintQueued = false;
  var query = '';
  var emptyEl = null;
  var searchTimer = 0;
  /* draw() 会销毁 Leaflet 实例重建；编辑/删除后按这里记录的中心与缩放恢复取景 */
  var viewState = null;
  /* 进入搜索前的取景：清空搜索词后原样退回，而不是重新框选全部 */
  var preSearchView = null;

  var CARD_W = 120;
  var CARD_H = 175;
  var TAIL_H = 30;     /* 卡片朝向落点一侧伸出的三角切图高度 */
  /* 透明 GIF：卡片图只给当前标注集合挂 src，移出集合立即摘掉释放解码位图。
     iPhone Safari 整页解码位图有硬上限，173 张卡一次性下发会直接把进程杀掉 */
  var BLANK_SRC = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  var GLOBAL_VIEW = [29.65, 89.6, 7];
  /* 未填经纬度且无从按地区定位时，默认落在拉萨 */
  var LHASA = [29.65, 91.13];

  /* 卡片相对落点的候选偏移 [dx, dy, flip]：三角尖端直接落在圆点上，
     卡片居中于落点上方；上方无空间时翻到下方。dx 只做小幅避让，三角沿卡片下沿补位 */
  var OFFSETS = [
    [0, -(CARD_H + TAIL_H), 0],
    [0, TAIL_H, 1],
    [-28, -(CARD_H + TAIL_H), 0], [28, -(CARD_H + TAIL_H), 0],
    [-28, TAIL_H, 1], [28, TAIL_H, 1]
  ];

  var TILE_URL = 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}';

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function latlngOf(it) {
    var lat = parseFloat(it.lat);
    var lng = parseFloat(it.lng);
    if (!isFinite(lat) || !isFinite(lng)) return null;
    if (lat < -85 || lat > 85 || lng < -180 || lng > 180) return null;
    return window.L.latLng(lat, lng);
  }

  function normText(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, '');
  }

  function templeHit(item) {
    if (!query) return true;
    return normText([item.name, item.pinyin].join('|')).indexOf(query) >= 0;
  }

  /* 上图集合：真实坐标 + 按地区/拉萨兜底的近似坐标，全部寺庙都在图上 */
  function mapList() {
    return records;
  }

  /* 未填经纬度：按地区层级取已定位寺庙的平均点（区县→市→省→国）；
     同一点上的多座寺庙用小环错开，避免叠成一张卡 */
  var regionIndex = {};
  var regionCoord = {};
  var regionPointCache = {};

  function indexRegions() {
    regionIndex = {};
    regionCoord = {};
    regionPointCache = {};
    (window.MuralAPI.regions || []).forEach(function (r) { regionIndex[r.id] = r; });
    items.forEach(function (it) {
      var lat = parseFloat(it.lat);
      var lng = parseFloat(it.lng);
      if (!isFinite(lat) || !isFinite(lng)) return;
      var id = it.regionId, guard = 0;
      while (id && regionIndex[id] && guard++ < 6) {
        var acc = regionCoord[id] || (regionCoord[id] = { lat: 0, lng: 0, n: 0 });
        acc.lat += lat;
        acc.lng += lng;
        acc.n += 1;
        id = regionIndex[id].parentId;
      }
    });
  }

  function regionPoint(regionId) {
    if (regionId in regionPointCache) return regionPointCache[regionId];
    var id = regionId, guard = 0, out = null;
    while (id && guard++ < 6) {
      var acc = regionCoord[id];
      if (acc && acc.n) { out = window.L.latLng(acc.lat / acc.n, acc.lng / acc.n); break; }
      var reg = regionIndex[id];
      id = reg ? reg.parentId : '';
    }
    regionPointCache[regionId] = out;
    return out;
  }

  function ringAround(base, n) {
    var ring = Math.ceil(n / 6);
    var ang = (n % 6) * Math.PI / 3;
    var r = 0.01 * ring;
    return window.L.latLng(base.lat + Math.sin(ang) * r, base.lng + Math.cos(ang) * r * 1.15);
  }

  /* 搜索时只保留命中的落点/标注，取景自动框住结果；命中的寺庙不论有无图片/壁画都上图 */
  function applyMatch() {
    var matched = [];
    records.forEach(function (rec) {
      rec.match = templeHit(rec.item);
      if (rec.match) matched.push(rec);
    });
    paint();
    if (query) {
      fitAll(true, matched);
    } else if (preSearchView && map) {
      /* 搜索词已清空：退回搜索前的位置与比例尺 */
      map.setView(preSearchView.center, preSearchView.zoom, { animate: true });
      preSearchView = null;
    } else {
      fitAll(true, mapList());
    }
    if (emptyEl) emptyEl.hidden = !(query && !matched.length);
  }

  function search(q) {
    var next = normText(q);
    /* 从无搜索词进入搜索：记下当前取景，用于清空后复原 */
    if (next && !query && map) preSearchView = { center: map.getCenter(), zoom: map.getZoom() };
    query = next;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      if (!map) return;
      applyMatch();
    }, 140);
  }

  function navTopLimit() {
    var nav = document.querySelector('.nav');
    return (nav ? nav.offsetHeight : 100) + 16;
  }

  /* --------------------------- 几何：避让落位 --------------------------- */
  function overlapArea(a, b) {
    var ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    var oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return ox > 0 && oy > 0 ? ox * oy : 0;
  }

  /* 逐张贪心落位：优先上方居中（三角尖端贴落点），再翻到下方；避让控件与提示条 */
  function layoutFor(subset) {
    if (!map || !subset.length) return;
    var vw = templeEl.clientWidth || 1920;
    var vh = templeEl.clientHeight || 1080;
    var minX = 24;
    var maxX = Math.max(minX, vw - CARD_W - 24);
    var minY = navTopLimit();
    var maxY = Math.max(minY, vh - CARD_H - 40);

    subset.forEach(function (rec) {
      var p = map.latLngToContainerPoint(rec.latlng);
      rec.ax = p.x;
      rec.ay = p.y;
    });

    var order = subset.slice().sort(function (a, b) { return a.ay - b.ay; });
    /* 预留：右下缩放控件 / 左下提示条，禁止标注重叠 */
    var rects = [
      { x: vw - 40 - 44 - 20, y: vh - 40 - 160, w: 64, h: 170 },
      { x: 24, y: vh - 96, w: 360, h: 62 }
    ];

    order.forEach(function (rec) {
      var best = null;
      var bestScore = Infinity;
      var clean = null;
      var cleanScore = Infinity;
      /* 锚点在视口外的卡片不做横向钳位：保持落点相对位置，进入视口时能平滑滑入 */
      var onX = rec.ax >= 0 && rec.ax <= vw;
      OFFSETS.forEach(function (off, idx) {
        var flip = !!off[2];
        var wantX = rec.ax - CARD_W / 2 + off[0];
        var wantY = rec.ay + off[1];
        var rx = onX ? clamp(wantX, minX, maxX) : wantX;
        var ry = wantY;
        var rect = { x: rx, y: ry, w: CARD_W, h: CARD_H };
        var score = idx * 8;
        if (ry < minY) score += (minY - ry) * 30;
        if (ry > maxY) score += (ry - maxY) * 30;
        /* 钳位越远，越偏离落点，重罚 */
        score += Math.abs(rx - wantX) * 12;
        if (flip) score += 260;
        var ovSum = 0;
        rects.forEach(function (r) {
          var ov = overlapArea(rect, r);
          if (ov) ovSum += ov;
        });
        score += ovSum * 0.06;

        /* 优先选完全不重叠的位置，其次才比分数 */
        if (!ovSum && score < cleanScore) {
          cleanScore = score;
          clean = { rect: rect, flip: flip };
        }
        if (score < bestScore) {
          bestScore = score;
          best = { rect: rect, flip: flip };
        }
      });
      best = clean || best;
      rec.dx = best.rect.x - rec.ax;
      rec.dy = best.rect.y - rec.ay;
      rec.cx = best.rect.x;
      rec.cy = best.rect.y;
      rec.flip = best.flip;
      /* 只把视口内的卡片作为避让障碍，占位外的互不干扰 */
      if (best.rect.x + CARD_W > 0 && best.rect.x < vw && best.rect.y + CARD_H > 0 && best.rect.y < vh) {
        rects.push(best.rect);
      }
    });
  }

  /* ------------------------------ 渲染层 ------------------------------ */
  function setXY(node, x, y) {
    node.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
  }

  function setCardImg(rec, on) {
    var img = rec.img;
    if (!img) return;
    var want = on ? img.getAttribute('data-src') : BLANK_SRC;
    if (img.getAttribute('src') !== want) img.setAttribute('src', want);
  }

  /* 154 座寺庙：按当前 zoom 的世界像素网格抽稀，避免标注卡/名称在低缩放级挤成一团。
     网格与排序只依赖世界坐标/id，平移时选中的卡片稳定不跳 */
  function thin(list, cellW, cellH, maxN) {
    var zoom = map.getZoom();
    var cells = {};
    var out = [];
    list.slice().sort(function (a, b) {
      return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
    }).forEach(function (rec) {
      if (out.length >= maxN) return;
      var wp = map.project(rec.latlng, zoom);
      var key = Math.floor(wp.x / cellW) + ':' + Math.floor(wp.y / cellH);
      if (cells[key]) return;
      cells[key] = 1;
      out.push(rec);
    });
    return out;
  }

  var lastLayoutKey = '';
  var lastLayoutZoom = null;
  var panning = false;

  function paint() {
    if (!map || !templeEl) return;
    var zoom = map.getZoom();
    var vw = templeEl.clientWidth || 1920;
    var vh = templeEl.clientHeight || 1080;

    /* 视口外扩 220px 先纳入排布：卡片在进入可视区前就已就位，拖动时从边缘平滑滑入 */
    var pad = 220;
    var pool = [];
    records.forEach(function (rec) {
      if (!rec.match) {
        rec.card.classList.add('is-hidden');
        setCardImg(rec, false);
        return;
      }
      var p = map.latLngToContainerPoint(rec.latlng);
      rec.ax = p.x;
      rec.ay = p.y;
      if (p.x > -pad && p.x < vw + pad && p.y > -pad - CARD_H && p.y < vh + pad) pool.push(rec);
    });

    var maxCards = zoom >= 11 ? 40 : zoom >= 8 ? 26 : 16;
    var cardSet = thin(pool, 210, 250, maxCards);
    /* 平移中只跟随地图移动，绝不重排；卡片集合/缩放/视口变化才重新落位 */
    var key = cardSet.map(function (r) { return r.item.id; }).join(',') + '|' + vw + 'x' + vh;
    if (!panning && cardSet.length && (key !== lastLayoutKey || zoom !== lastLayoutZoom)) {
      layoutFor(cardSet);
      lastLayoutKey = key;
      lastLayoutZoom = zoom;
    }

    templeEl.classList.add('is-cards');

    records.forEach(function (rec) {
      if (cardSet.indexOf(rec) < 0) {
        rec.card.classList.add('is-hidden');
        setCardImg(rec, false);
        return;
      }
      rec.card.classList.remove('is-hidden');
      setCardImg(rec, true);
      rec.card.classList.toggle('is-flip', !!rec.flip);
      /* 直接跟随落点：不在绘制时二次钳位，避免平移后多张卡被钉在同一侧边互相叠压 */
      var x = rec.ax + rec.dx;
      var y = rec.ay + rec.dy;
      rec.cx = x;
      rec.cy = y;
      setXY(rec.card, x, y);
    });
  }

  function queuePaint() {
    if (paintQueued) return;
    paintQueued = true;
    requestAnimationFrame(function () {
      paintQueued = false;
      paint();
    });
  }

  /* ------------------------------ 卡片 / 落点 ------------------------------ */
  function cardHTML(item) {
    var year = item.builtYear ? item.builtYear + '年' : '—';
    var fb = templeFallback[item.id];
    /* 寺庙卡图常来自关联壁画：沿用该壁画的封面焦点裁切 */
    var fi = UI.focusImage(UI.thumbSrc(UI.cardImage(item, fb && fb.thumb), 720), 120, 1);
    return '<span class="temple-card__title">' +
        '<span class="temple-card__name">' + UI.esc(item.name) + '</span>' +
        '<span class="temple-card__year"><span>修建时间：</span><b>' + UI.esc(year) + '</b></span>' +
      '</span>' +
      '<span class="temple-card__frame">' +
        '<img class="temple-card__img" alt="" decoding="async" src="' + BLANK_SRC + '" data-src="' + UI.esc(fi.src) + '"' +
          (fi.pos ? ' style="object-position:' + UI.esc(fi.pos) + '"' : '') + '>' +
        /* 设计稿尾部切图：三角形突出于图框外，尖端指向落点 */
        '<span class="temple-card__tail"></span>' +
      '</span>';
  }

  function cardEl(rec) {
    var btn = UI.el('button', 'temple-card');
    btn.type = 'button';
    btn.setAttribute('aria-label', rec.item.name);
    btn.innerHTML = cardHTML(rec.item);
    rec.img = btn.querySelector('.temple-card__img');
    btn.addEventListener('click', function () {
      openDetail(rec.item, rec.img);
    });
    return btn;
  }

  /* ------------------------------ 地图 ------------------------------ */
  var zoomGesturesBound = false;
  var pinchAcc = 0;

  function templeInteractive() {
    return !!(map && templeEl && root && root.classList.contains('is-active'));
  }

  /* 双指缩放只作用于地图：拦截触控板 pinch（ctrl+wheel）与 Safari 手势，
     阻止浏览器把整个网页放大，再把增量交给 Leaflet 缩放 */
  function bindZoomGestures() {
    if (zoomGesturesBound) return;
    zoomGesturesBound = true;

    document.addEventListener('wheel', function (e) {
      if (!e.ctrlKey || !templeInteractive() || !templeEl.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      pinchAcc += -e.deltaY * 0.0125;   /* 约 80px 滚轮累计 = 1 级缩放 */
      if (Math.abs(pinchAcc) < 0.5) return;
      var steps = pinchAcc > 0 ? Math.floor(pinchAcc / 0.5) : Math.ceil(pinchAcc / 0.5);
      pinchAcc -= steps * 0.5;
      var z = clamp(map.getZoom() + steps * 0.5, map.getMinZoom(), map.getMaxZoom());
      var pt = map.mouseEventToContainerPoint(e);
      map.setZoomAround(map.containerPointToLatLng(pt), z, { animate: false });
    }, { capture: true, passive: false });

    function blockGesture(e) {
      if (!templeInteractive()) return;
      e.preventDefault();
    }
    document.addEventListener('gesturestart', blockGesture, { passive: false });
    document.addEventListener('gesturechange', blockGesture, { passive: false });
    document.addEventListener('gestureend', blockGesture, { passive: false });
  }

  function buildMap() {
    mapEl = UI.el('div', 'temple__map-view');
    mapEl.id = 'templeMap';
    templeEl.appendChild(mapEl);

    map = window.L.map(mapEl, {
      zoomControl: false,
      attributionControl: false,
      minZoom: 3,
      maxZoom: 18,
      zoomSnap: 0.5,
      zoomDelta: 0.75,
      wheelPxPerZoomLevel: 80,
      worldCopyJump: true,
      /* 触摸捏合到最小/最大级就停住，不再回弹：回弹会触发一轮原地 zoom 动画，
         手机上表现为地图与标注卡闪一下 */
      bounceAtZoomLimits: false
    });
    window.L.tileLayer(TILE_URL, {
      subdomains: '1234',
      minZoom: 1,
      maxZoom: 18
    }).addTo(map);
    map.setView([GLOBAL_VIEW[0], GLOBAL_VIEW[1]], GLOBAL_VIEW[2], { animate: false });

    bindZoomGestures();

    var zoomBase = null;

    map.on('move', function () {
      panning = true;
      /* 只有 zoom 真的变化才淡出卡片。已在最小级继续向外捏合时，触摸端仍会走
         一次原地 zoomstart/zoomend，按旧逻辑卡片会跟着闪一下 */
      if (zoomBase !== null && map.getZoom() > zoomBase) templeEl.classList.add('is-zooming');
      queuePaint();
    });
    /* 平移结束后若视口内卡片集合有变化，再落一次位（小幅平移不会变，无跳动） */
    map.on('moveend', function () {
      panning = false;
      queuePaint();
    });
    map.on('zoomstart', function () {
      zoomBase = map.getZoom();
      /* 已经在最小级：先不藏卡片，等 move 里确认是放大再藏 */
      if (zoomBase > map.getMinZoom()) templeEl.classList.add('is-zooming');
    });
    map.on('zoomend', function () {
      zoomBase = null;
      templeEl.classList.remove('is-zooming');
      queuePaint();
    });
    map.on('resize', queuePaint);
  }

  function fitAll(animate, subset) {
    if (!map) return;
    var list = subset || records;
    if (!list.length) {
      if (subset) return;
      map.setView([GLOBAL_VIEW[0], GLOBAL_VIEW[1]], GLOBAL_VIEW[2], { animate: false });
      return;
    }
    var pts = list.map(function (r) { return r.latlng; });
    if (pts.length === 1) {
      map.setView(pts[0], 11, { animate: !!animate });
      return;
    }
    var bounds = window.L.latLngBounds(pts);
    /* 桌面 200px 留白给标注卡让位；屏宽不足 800（手机/小平板已取消 800 最小宽）
       时左右各 200 会超过屏宽，Leaflet 会算出异常比例尺，按真实屏宽收窄 */
    var narrow = map.getSize().x < 800;
    map.fitBounds(bounds, {
      paddingTopLeft: narrow ? [24, 110] : [200, 200],
      paddingBottomRight: narrow ? [24, 90] : [200, 180],
      maxZoom: 11,
      animate: !!animate
    });
  }

  function controls() {
    var wrap = UI.el('div', 'temple__ctrl');
    wrap.innerHTML =
      '<button class="temple__zoom" type="button" data-map="in" aria-label="放大">' + UI.icon('i-zoom', 'ico') + '</button>' +
      '<button class="temple__zoom" type="button" data-map="out" aria-label="缩小">' + UI.icon('i-zoom-out', 'ico') + '</button>' +
      '<button class="temple__zoom" type="button" data-map="fit" aria-label="查看全部">' + UI.icon('i-fit', 'ico') + '</button>';
    UI.$$('[data-map]', wrap).forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!map) return;
        var act = btn.dataset.map;
        if (act === 'in') map.zoomIn();
        else if (act === 'out') map.zoomOut();
        else fitAll(true, query ? records.filter(function (r) { return r.match; }) : mapList());
      });
    });
    return wrap;
  }

  function draw() {
    if (map) { map.remove(); map = null; }
    /* 新地图实例：旧卡片的落位缓存全部作废，恢复同一取景时也要重排一次 */
    lastLayoutKey = '';
    lastLayoutZoom = null;
    if (!templeEl) return;

    if (window.PERF && window.PERF.nomap) {
      templeEl.appendChild(UI.el('div', 'temple__nodiag', '诊断模式：地图已关闭'));
      return;
    }

    records = [];
    buildMap();

    cardsEl = UI.el('div', 'temple__cards');
    templeEl.appendChild(cardsEl);

    indexRegions();
    var anchorUse = {};
    items.forEach(function (item) {
      var real = latlngOf(item);
      var latlng = real;
      if (!real) {
        var base = regionPoint(item.regionId) || window.L.latLng(LHASA[0], LHASA[1]);
        var key = base.lat.toFixed(4) + ',' + base.lng.toFixed(4);
        var n = anchorUse[key] || 0;
        anchorUse[key] = n + 1;
        latlng = n ? ringAround(base, n) : base;
      }
      var rec = {
        item: item,
        latlng: latlng,
        dx: 0, dy: -(CARD_H + TAIL_H), cx: null, cy: null,
        match: templeHit(item)
      };
      rec.card = cardEl(rec);
      cardsEl.appendChild(rec.card);
      records.push(rec);
    });

    templeEl.appendChild(UI.el('span', 'temple__veil'));
    templeEl.appendChild(controls());
    templeEl.appendChild(UI.el('div', 'temple__credit', '© 高德地图'));

    emptyEl = UI.emptyState(templeEl, {
      title: '没有找到寺庙',
      text: '试试更换搜索词。',
      contact: true,
      actionLabel: '清除搜索词',
      actionIcon: false,
      onAction: function () {
        /* 清空导航搜索框，search('') 会退回进入搜索前的取景 */
        if (window.NavSearch) { window.NavSearch.clear(); return; }
        var input = document.getElementById('navSearchInput');
        if (input) input.value = '';
        search('');
      }
    });
    emptyEl.hidden = true;
    templeEl.appendChild(emptyEl);

    var matched = records.filter(function (rec) { return rec.match; });
    if (viewState) {
      /* 编辑/删除不该动用户的取景：沿用重绘前的中心与比例尺 */
      map.setView(viewState.center, viewState.zoom, { animate: false });
      viewState = null;
    } else {
      fitAll(false, query ? matched : mapList());
    }
    paint();
    if (emptyEl) emptyEl.hidden = !(query && !matched.length);

    if (!records.length) {
      UI.emptyState(templeEl, {
        title: '暂无寺庙',
        text: '寺庙数据尚未接入，接入后将落点在地图上。',
        hint: '可先用「录入寺庙」添加第一条记录',
        actionLabel: '录入寺庙',
        onAction: create
      });
    }
  }

  /* ------------------------------ 数据 ------------------------------ */
  /* keepView：保留当前地图取景（编辑/删除后原地刷新）；新建时不保留，让新寺庙进入视野 */
  function render(keepView) {
    if (!root) return;
    viewState = keepView && map ? { center: map.getCenter(), zoom: map.getZoom() } : null;
    API.list('temple').then(function (res) {
      var temples = res.items || [];
      return Promise.all([API.list('sect'), API.list('person'), API.fallbackThumbs('temple')]).then(function (arr) {
        sectCache = (arr[0] && arr[0].items) || [];
        personCache = (arr[1] && arr[1].items) || [];
        items = temples;
        templeFallback = arr[2] || {};
      });
    }).then(function () {
      root.innerHTML = '';
      templeEl = UI.el('div', 'temple');
      root.appendChild(templeEl);
      draw();
    });
  }

  function create() {
    UI.openForm('temple', null, {
      onSaved: function (row) {
        render();
        if (!row) return;
        if (row.lng == null || row.lat == null || row.lng === '' || row.lat === '') {
          UI.toast(row.regionId
            ? '已录入寺庙；尚未填写经纬度，按所在地区显示位置'
            : '已录入寺庙；尚未填写经纬度和地区，默认显示在拉萨附近');
        }
      }
    });
  }

  function actionsFor(item) {
    return [
      {
        label: '编辑',
        onClick: function () {
          UI.openForm('temple', item, {
            onSaved: function () {
              render(true);
              API.get('temple', item.id).then(function (fresh) { if (fresh) openDetail(fresh, null); });
            }
          });
        }
      },
      {
        label: '删除', danger: true,
        onClick: function () {
          UI.confirm({
            title: '删除寺庙',
            text: '删除「' + item.name + '」后不可恢复，确定删除吗？',
            okText: '删除'
          }).then(function (ok) {
            if (!ok) return;
            API.remove('temple', item.id).then(function () {
              UI.closeDetail();
              render(true);
              UI.toast('已删除');
            });
          });
        }
      }
    ];
  }

  function openDetail(item, sourceEl) {
    if (!item) return;
    API.muralsOfTemple(item.id).then(function (res) {
      var murals = res.items || [];
      var fb = templeFallback[item.id];
      /* 左图顺序：主图 → 寺庙自有图片 → 关联壁画图片 */
      var own = UI.ownImages(item, murals);
      var muralImgs = UI.muralsImages(murals);
      var legacyMain = (item.images || [])[0] || '';
      var montage = UI.galleryImages(item, own, muralImgs, legacyMain);
      var images = montage.images.length ? montage.images : (fb ? fb.images : []);
      var mainSrc = montage.main || (images[0] || '');
      function isMainSrc(src) {
        return !!src && src === mainSrc;
      }
      function isMainMural(m) {
        if (!mainSrc) return false;
        return (m.images || []).indexOf(mainSrc) >= 0 || m.thumb === mainSrc || UI.cardImage(m) === mainSrc;
      }
      var mainMural = murals.filter(isMainMural)[0] || null;
      /* 每张图取各自名称：来自壁画的图显示壁画名，寺庙自有图显示寺庙名 */
      var imageLabels = images.map(function (src) {
        var hit = murals.filter(function (m) {
          return (m.images || []).indexOf(src) >= 0 || m.thumb === src || UI.cardImage(m) === src;
        })[0];
        return hit ? hit.name : item.name;
      });
      /* 自有图片与壁画图都可设主图：统一写寺庙行的 mainImage（URL） */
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
        API.update('temple', item.id, { mainImage: url }).then(function (fresh) {
          item.mainImage = url;
          records.forEach(function (rec) {
            if (rec.item.id !== item.id) return;
            /* 同步模型，避免之后重绘/重进详情又回到旧图 */
            rec.item.mainImage = url;
            var cardImg = rec.card && rec.card.querySelector('.temple-card__img');
            if (cardImg) {
              var fi = UI.focusImage(UI.thumbSrc(url, 720), 120, 1);
              cardImg.src = fi.src;
              cardImg.style.objectPosition = fi.pos;
            }
          });
          UI.toast('已设为主图');
          openDetail(fresh || item, null);
        });
      }
      UI.openDetail({
        title: item.name,
        pinyin: item.pinyin,
        entity: 'temple',
        mediaLabel: mainMural ? mainMural.name : item.name,
        images: images,
        imageLabels: imageLabels,
        source: sourceEl || null,
        data: item,
        blocks: [
          {
            type: 'kvrow',
            items: [
              { label: '修建人', w: 72, links: UI.refLinks('person', item.builder ? [item.builder] : [], personCache) },
              { label: '修建时间', value: item.builtYear ? item.builtYear + '年' : '', w: 64 },
              { label: '修建地点', value: API.regionName(item.regionId), w: 64 },
              { label: '所属教派', w: 64, links: UI.refLinks('sect', item.sectId ? [item.sectId] : [], sectCache) }
            ]
          },
          (item.eraText && item.eraText !== (item.builtYear ? item.builtYear + '年' : '')
            ? { type: 'text', label: '修建年代', value: item.eraText }
            : null),
          { type: 'text', label: '寺庙简介', value: item.intro || '—' },
          {
            type: 'gallery', label: '寺庙图片', empty: '暂无上传图片',
            items: own.map(function (src, i) {
              return {
                id: 'image|' + src, name: '图片 ' + (i + 1), img: src,
                isMain: isMainSrc(src), onSetMain: true
              };
            })
          },
          {
            type: 'gallery', label: '关联壁画',
            items: murals.map(function (m) {
              return {
                id: m.id, name: m.name, img: UI.cardImage(m), mural: true,
                isMain: isMainMural(m), onSetMain: true
              };
            })
          }
        ],
        actions: actionsFor(item),
        /* 详情首图上的「设为主图」：当前这张无论是自有图还是关联壁画都可设 */
        heroMainOf: function (src) {
          if (!src) return null;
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

  window.addEventListener('resize', function () {
    if (!map || !root || !root.classList.contains('is-active')) return;
    map.invalidateSize();
    queuePaint();
  });

  window.Tabs = window.Tabs || {};
  window.Tabs.temple = {
    init: function (el) {
      root = el;
      API.list('sect').then(function (r) { sectCache = r.items || []; });
      API.list('person').then(function (r) { personCache = r.items || []; });
    },
    render: render,
    enter: function () {
      if (!map) return;
      map.invalidateSize();
      queuePaint();
    },
    leave: function () {},
    create: create,
    search: search,
    openDetail: openDetail
  };
})();