/* 壁画 tab：导航筛选 + 等距小卡网格 + 详情浮层 */
(function () {
  'use strict';

  var UI = window.UI;
  var API = window.MuralAPI;
  var root = null;
  var navFilters = null;
  var scrollEl = null;
  var plane = null;

  var murals = [];
  var persons = [];
  var events = [];
  var temples = [];

  var cards = [];      /* 已挂载的卡片 [{ item, el, c, r }] */
  var cardsById = {};  /* id -> rec，用于批量修改/选择回填 */

  var state = { subject: '', person: '', temple: '', school: '', condition: '', q: '' };
  /* 进入搜索/筛选前的位置：窄列表会把滚动夹到顶部，条件全部取消后回到原处 */
  var preCondScroll = -1;
  var emptyNode = null;
  var footEl = null;        /* 底部「合作与建议」 */
  var barEl = null;         /* 右侧自绘滑条 */
  var barThumb = null;
  var barTop = 0;

  var TOP = 120;
  var CARD_W = 144;               /* 桌面/平板卡宽（设计稿） */
  var GAP_X = 48;
  var PITCH_X = CARD_W + GAP_X;   /* 192，大/中屏按固定间距算列数 */
  var CARD_TEXT_H = 80;           /* 卡内文字区：名称 16+22、字段 8+34 */
  var GAP_Y = 48;                 /* 行间距（与设计稿一致） */
  /* 手机：左右边距 20、卡片间距 12 固定，卡宽随视口弹性，限制在这个区间 */
  var PHONE_SIDE = 20;
  var PHONE_GAP = 12;
  var PHONE_CARD_MIN = 130;
  var PHONE_CARD_MAX = 200;
  /* 左右安全边距：大屏 120 起（居中后余量自然更大）；800–1099 画布即视口宽、
     按 48 间距铺满；手机（<800）画布收成视口宽，边距固定 20、列间距固定 12 */
  var SIDE_LG = 120;
  var SIDE_MD = 40;
  var SIDE_SM = 56;
  var SIDE_BREAK = 1100;
  var PHONE_BREAK = 800;
  function isPhone() { return window.innerWidth < PHONE_BREAK; }
  function sideMargin() {
    if (window.innerWidth >= SIDE_BREAK) return SIDE_LG;
    return isPhone() ? PHONE_SIDE : SIDE_MD;
  }

  /* ------------------------------ 数据映射 ------------------------------ */
  function nameOf(list, id) {
    var hit = list.filter(function (x) { return x.id === id; })[0];
    return hit ? hit.name : '';
  }
  function personNames(ids) {
    return (ids || []).map(function (id) { return nameOf(persons, id); }).filter(Boolean);
  }
  function eventNames(ids) {
    return (ids || []).map(function (id) { return nameOf(events, id); }).filter(Boolean);
  }
  function infoValue(id) {
    if (!id) return '';
    return API.enumLabel('subject', id);
  }
  function schoolName(id) { return API.enumLabel('artSchool', id); }
  function templeName(id) { return nameOf(temples, id); }
  /* 详情字段条宽度有限：去掉括号内的原文/别名，完整内容在下方简介中呈现 */
  function shortLabel(s) { return String(s || '').replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim(); }

  /* 默认排序：保存程度高 → 新上传（自有图片） → 有人物/事件关联 → 其余。
     保存程度「其他」按未填处理；自有图片=不带 M 编号的图，壁画原图均按 M 编号命名 */
  var CONDITION_RANK = { C1: 0, C2: 1, C3: 2 };
  function isUploadedSrc(src) {
    return !!src && String(src).indexOf('placeholder') < 0 && !/\/M\d+\./.test(String(src));
  }
  function muralRank(m) {
    if (CONDITION_RANK[m.conditionId] != null) return CONDITION_RANK[m.conditionId];
    if ((m.images || []).some(isUploadedSrc) || isUploadedSrc(m.thumb)) return 3;
    if ((m.personIds || []).length || (m.eventIds || []).length) return 4;
    return 5;
  }
  function sortMurals(list) {
    return list.slice().sort(function (a, b) {
      /* 管理员置顶的排最前；普通用户只看到排序结果，卡片上没有任何置顶标记 */
      var pa = a.pinned ? 1 : 0;
      var pb = b.pinned ? 1 : 0;
      if (pa !== pb) return pb - pa;
      return muralRank(a) - muralRank(b);
    });
  }

  /* ------------------------------ 卡片 ------------------------------ */
  /* 图片按进入视口再加载：1400+ 张卡若一次下发 src，会把连接队列占满，
     导致其他 tab 可见卡片的缩略图长时间空白（慢网络尤其明显） */
  var thumbIO = null;
  function loadThumb(el) {
    var img = el.querySelector('.mural-card__media img');
    if (!img || img.getAttribute('src')) return;
    var src = img.getAttribute('data-src');
    if (src) img.setAttribute('src', src);
  }
  function watchThumb(el) {
    if (!('IntersectionObserver' in window) || !scrollEl) { loadThumb(el); return; }
    if (!thumbIO) {
      thumbIO = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (!en.isIntersecting) return;
          thumbIO.unobserve(en.target);
          loadThumb(en.target);
        });
      }, { root: scrollEl, rootMargin: '600px 0px' });
    }
    thumbIO.observe(el);
  }

  function cardInner(item) {
    var pnames = personNames(item.personIds);
    var enames = eventNames(item.eventIds);
    var subj = infoValue(item.subjectId);
    var row1 = pnames.length ? ['绘制人物', pnames[0]]
      : enames.length ? ['绘制事件', enames[0]]
      : ['题材分类', subj];

    /* 管理员剪过封面：卡片改用原图 + 焦点偏移，不再用预设方裁图 */
    var f = UI.coverFocus(item);
    var media = f
      ? '<span class="mural-card__media"><img alt="" decoding="async" style="object-position:' +
          UI.esc(UI.focusPos(f, 1)) + '" data-src="' + UI.esc(UI.coverSrc(f, Math.round(gridW))) + '"></span>'
      : '<span class="mural-card__media"><img alt="" decoding="async" data-src="' + UI.esc(UI.cardImage(item)) + '"></span>';

    return media +
      '<span class="mural-card__name">' + UI.esc(item.name) + '</span>' +
      '<span class="mural-card__rows">' +
        '<span class="mural-row"><i>' + UI.esc(row1[0]) + '</i><b>' + UI.dash(row1[1]) + '</b></span>' +
        '<span class="mural-row"><i>存放寺庙</i><b>' + UI.dash(templeName(item.templeId)) + '</b></span>' +
      '</span>' +
      '<span class="mural-card__tick" aria-hidden="true"></span>';
  }

  function card(item, index) {
    var el = UI.el('button', 'mural-card');
    el.type = 'button';
    el.dataset.index = index;
    el.dataset.id = item.id;

    el.innerHTML = cardInner(item);
    el.addEventListener('click', function () {
      var cur = el.__rec ? el.__rec.item : item;
      if (selecting) {
        /* 刚结束一次滑动连选：浏览器仍会在落点卡片上补一次 click，忽略它 */
        if (Date.now() - dragGuard < 300) return;
        toggleSelected(el, cur);
        return;
      }
      openDetail(cur, el.querySelector('.mural-card__media img'));
    });
    watchThumb(el);
    return el;
  }

  /* ------------------------------ 批量修改 ------------------------------ */
  var selecting = false;
  var selected = {};
  var batchBar = null;
  var dragGuard = 0;

  /* 窗口化后卡片可能未挂载：按 id 从可见集合取数据，元素只在挂载时存在 */
  function selectedList() {
    var out = [];
    Object.keys(selected).forEach(function (id) {
      var item = itemIndex[id];
      var el = cardsById[id] ? cardsById[id].el : null;
      if (!item) {
        var rec = cards.filter(function (r) { return r.item.id === id; })[0];
        if (rec) { item = rec.item; el = rec.el; }
      }
      if (item) out.push({ id: id, item: item, el: el });
    });
    return out;
  }

  function updateBatchBar() {
    if (!batchBar) return;
    var n = Object.keys(selected).length;
    batchBar.querySelector('.mural-batch__count').textContent = '已选 ' + n + ' 幅';
    batchBar.querySelector('.mural-batch__apply').disabled = !n;
  }

  function toggleSelected(el, item) {
    if (selected[item.id]) delete selected[item.id];
    else selected[item.id] = 1;
    el.classList.toggle('is-selected', !!selected[item.id]);
    updateBatchBar();
  }

  function setSelecting(on) {
    selecting = !!on;
    if (!on) {
      selected = {};
      cards.forEach(function (rec) { rec.el.classList.remove('is-selected'); });
    }
    if (scrollEl) scrollEl.classList.toggle('is-selecting', selecting);
    if (batchBar) batchBar.classList.toggle('is-selecting', selecting);
    updateBatchBar();
  }

  var BATCH_OTHER = '__other__';
  function batchOptions(type) {
    return [{ id: '', label: '不修改' }].concat((API.enums[type] || []).map(function (e) {
      return { id: e.id, label: e.label };
    })).concat([{ id: BATCH_OTHER, label: '其他（清空该字段）' }]);
  }

  function openBatchModal() {
    var targets = selectedList();
    if (!targets.length) { UI.toast('请先选择壁画'); return; }
    UI.openBatch({
      title: '批量修改（已选 ' + targets.length + ' 幅）',
      submitText: '应用修改',
      fields: [
        { key: 'subjectId', label: '题材分类', options: batchOptions('subject') },
        {
          key: 'personId', label: '绘制人物',
          options: [{ id: '', label: '不修改（保留原有）' }].concat(persons.map(function (p) {
            return { id: p.id, label: p.name };
          })).concat([{ id: BATCH_OTHER, label: '其他（清空该字段）' }])
        },
        { key: 'artSchoolId', label: '绘画流派', options: batchOptions('artSchool') },
        { key: 'conditionId', label: '保存程度', options: batchOptions('condition') }
      ],
      onSubmit: applyBatch
    });
  }

  function applyBatch(values) {
    var patch = {};
    if (values.subjectId) patch.subjectId = values.subjectId === BATCH_OTHER ? '' : values.subjectId;
    if (values.artSchoolId) patch.artSchoolId = values.artSchoolId === BATCH_OTHER ? '' : values.artSchoolId;
    if (values.conditionId) patch.conditionId = values.conditionId === BATCH_OTHER ? '' : values.conditionId;
    if (values.personId) patch.personIds = values.personId === BATCH_OTHER ? [] : [values.personId];
    if (!Object.keys(patch).length) { UI.toast('没有选择要修改的字段'); return; }

    var targets = selectedList();
    var failed = 0;
    UI.toast('正在修改 ' + targets.length + ' 幅壁画…');
    targets.reduce(function (chain, rec) {
      return chain.then(function () {
        return API.update('mural', rec.item.id, patch).then(function (fresh) {
          rec.item = Object.assign({}, rec.item, fresh || {}, patch);
          /* 窗口化后卡片可能已卸载，元素存在时才刷新内容 */
          if (rec.el) rec.el.innerHTML = cardInner(rec.item);
          /* 分批模式按 murals 重建可见集合，源数组也要同步 */
          for (var i = 0; i < murals.length; i++) {
            if (murals[i].id === rec.item.id) { murals[i] = rec.item; break; }
          }
        }).catch(function () { failed++; });
      });
    }, Promise.resolve()).then(function () {
      setSelecting(false);
      applyView(false);
      UI.toast(failed ? '有 ' + failed + ' 幅修改失败' : '已修改 ' + targets.length + ' 幅壁画');
    });
  }

  /* 滑动连选：选择模式下按住拖出选框，命中的卡片加入已选；从卡片上起手同样生效 */
  function marqueeStart(e) {
    if (!selecting || e.button) return;
    if (e.target.closest('.mural-batch')) return;
    var sx = e.clientX, sy = e.clientY;
    var moved = false;
    var box = null;
    e.preventDefault();

    function ensureBox() {
      if (box) return;
      box = document.createElement('div');
      box.className = 'mural-marquee';
      document.body.appendChild(box);
    }

    function onMove(ev) {
      var dx = Math.abs(ev.clientX - sx), dy = Math.abs(ev.clientY - sy);
      if (!moved && dx + dy < 6) return;
      moved = true;
      ensureBox();
      var x = Math.min(sx, ev.clientX), y = Math.min(sy, ev.clientY);
      var w = Math.abs(ev.clientX - sx), h = Math.abs(ev.clientY - sy);
      box.style.left = x + 'px';
      box.style.top = y + 'px';
      box.style.width = w + 'px';
      box.style.height = h + 'px';
      var right = x + w, bottom = y + h;
      cards.forEach(function (rec) {
        if (rec.el.style.display === 'none') return;
        var r = rec.el.getBoundingClientRect();
        if (r.left < right && r.right > x && r.top < bottom && r.bottom > y) {
          if (!selected[rec.item.id]) toggleSelected(rec.el, rec.item);
        }
      });
    }
    function onUp() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (box && box.parentNode) box.parentNode.removeChild(box);
      if (moved) dragGuard = Date.now();
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function buildBatchBar() {
    batchBar = UI.el('div', 'mural-batch');
    batchBar.innerHTML =
      '<button class="btn-glass mural-batch__toggle" type="button">' + UI.icon('i-edit') + '<span>批量修改</span></button>' +
      '<div class="mural-batch__panel">' +
        '<span class="mural-batch__count">已选 0 幅</span>' +
        '<button class="btn-glass mural-batch__apply" type="button" disabled>修改</button>' +
        '<button class="btn-glass btn-glass--quiet mural-batch__cancel" type="button">取消</button>' +
      '</div>';
    batchBar.querySelector('.mural-batch__toggle').addEventListener('click', function () { setSelecting(true); });
    batchBar.querySelector('.mural-batch__cancel').addEventListener('click', function () { setSelecting(false); });
    batchBar.querySelector('.mural-batch__apply').addEventListener('click', openBatchModal);
    root.appendChild(batchBar);
  }

  /* 当前列数 / 列间距 / 卡宽 / 画布宽。手机端边距 20、列间距 12 固定，
     卡宽按可用宽弹性并限制在 130–200；宽到能放下更多列时自动增列 */
  var gridGap = GAP_X;
  var gridW = CARD_W;
  function pitchY() { return gridW + CARD_TEXT_H + GAP_Y; }

  function metrics() {
    var viewW = (scrollEl && scrollEl.clientWidth) || 1440;
    var cols, gap, w = CARD_W;
    if (isPhone()) {
      cols = Math.max(1, Math.floor((viewW - PHONE_SIDE * 2 + PHONE_GAP) / (PHONE_CARD_MIN + PHONE_GAP)));
      w = Math.floor((viewW - PHONE_SIDE * 2 - (cols - 1) * PHONE_GAP) / cols);
      if (w > PHONE_CARD_MAX) w = PHONE_CARD_MAX;
      if (w < PHONE_CARD_MIN) w = PHONE_CARD_MIN;
      gap = PHONE_GAP;
    } else {
      var avail = Math.max(CARD_W, viewW - sideMargin() * 2);
      cols = Math.max(1, Math.floor((avail + GAP_X) / PITCH_X));
      gap = GAP_X;
    }
    gridGap = gap;
    gridW = w;
    return { cols: cols, gap: gap, width: cols * w + (cols - 1) * gap, cardW: w };
  }
  function colsFor() { return metrics().cols; }

  function place(rec, index, cols) {
    var c = index % cols;
    var r = Math.floor(index / cols);
    var x = c * (gridW + gridGap);
    var y = TOP + r * pitchY();
    if (window.PERF && window.PERF.flat) {
      rec.el.style.transform = '';
      rec.el.style.left = x + 'px';
      rec.el.style.top = y + 'px';
    } else {
      rec.el.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    }
    rec.c = c;
    rec.r = r;
  }

  /* 一次性布局：默认路径用，与线上行为一致 */
  function layoutAll(list) {
    if (!list.length) return;
    var m = metrics();
    var cols = m.cols;
    var maxY = 0;
    plane.style.setProperty('--mural-w', m.cardW + 'px');
    list.forEach(function (rec, i) {
      place(rec, i, cols);
      maxY = Math.max(maxY, TOP + rec.r * pitchY() + m.cardW + CARD_TEXT_H);
    });
    plane.style.width = m.width + 'px';
    plane.style.height = (maxY + 200) + 'px';
    syncFilterClip();
    syncBarSoon();
  }

  /* 窗口化虚拟滚动（仅 ?perf=batch）：只挂载视口上下各 2 行的卡，
     画布高度按全部可见项撑满，滚动距离与滚动条位置仍是真实的；
     切出窗口的行连同 IntersectionObserver 一起卸载，DOM 与合成层数量恒定在一屏多 */
  var OVERSCAN_ROWS = 2;
  var visibleItems = [];   /* 当前筛选下的全部可见项（不只是已挂载的） */
  var itemIndex = {};      /* id -> item，卡片未挂载时也能回填数据 */
  var mountedRows = {};    /* 行号 -> [rec]，窗口内已挂载的行 */
  var viewCols = 0;
  var viewGap = 0;         /* 当前已挂载卡片用的列间距，resize 后用它判断要不要重挂 */
  var viewCardW = 0;       /* 当前已挂载卡片用的卡宽（手机随视口弹性） */
  var scrollRaf = 0;

  function isBatch() { return !!(window.PERF && window.PERF.batch); }

  function setPlaneSize() {
    var m = metrics();
    viewCols = m.cols;
    viewGap = m.gap;
    viewCardW = m.cardW;
    var rows = Math.ceil(visibleItems.length / m.cols);
    plane.style.setProperty('--mural-w', m.cardW + 'px');
    plane.style.width = m.width + 'px';
    plane.style.height = (TOP + rows * pitchY() + 152) + 'px';
    syncBarSoon();
  }

  function mountRow(r, cols) {
    if (mountedRows[r]) return;
    var start = r * cols;
    var end = Math.min(start + cols, visibleItems.length);
    if (start >= end) return;
    var list = [];
    for (var i = start; i < end; i++) {
      var item = visibleItems[i];
      var el = card(item, i);
      plane.appendChild(el);
      var rec = { item: item, el: el, c: 0, r: r };
      el.__rec = rec;
      place(rec, i, cols);
      if (selected[item.id]) el.classList.add('is-selected');
      cardsById[item.id] = rec;
      list.push(rec);
      cards.push(rec);
    }
    mountedRows[r] = list;
  }

  function unmountRow(r) {
    var list = mountedRows[r];
    if (!list) return;
    delete mountedRows[r];
    list.forEach(function (rec) {
      if (thumbIO) thumbIO.unobserve(rec.el);
      if (rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
      if (cardsById[rec.item.id] === rec) delete cardsById[rec.item.id];
    });
    cards = cards.filter(function (rec) { return list.indexOf(rec) < 0; });
  }

  function unmountAll() {
    Object.keys(mountedRows).forEach(function (r) { unmountRow(parseInt(r, 10)); });
    cards = [];
    cardsById = {};
    mountedRows = {};
  }

  /* 按当前滚动位置重算窗口：先卸载窗口外的行，再补挂窗口内的行 */
  function updateWindow(force) {
    if (!plane || !visibleItems.length) return;
    var cols = viewCols || colsFor();
    var rows = Math.ceil(visibleItems.length / cols);
    var scrollTop = scrollEl ? scrollEl.scrollTop : 0;
    var viewH = scrollEl ? scrollEl.clientHeight : 0;
    var first = Math.floor((scrollTop - TOP) / pitchY()) - OVERSCAN_ROWS;
    var last = Math.floor((scrollTop + viewH - TOP) / pitchY()) + OVERSCAN_ROWS;
    if (first < 0) first = 0;
    if (last > rows - 1) last = rows - 1;
    Object.keys(mountedRows).forEach(function (k) {
      var r = parseInt(k, 10);
      if (r < first || r > last) unmountRow(r);
    });
    for (var r = first; r <= last; r++) mountRow(r, cols);
    if (force) syncFilterClip();
  }

  var barRaf = 0;
  function syncBarSoon() {
    if (barRaf) return;
    barRaf = requestAnimationFrame(function () { barRaf = 0; syncBar(); });
  }

  /* 滑条：thumb 高度按可视占比，位置按滚动比例；内容不溢出时整条隐藏 */
  function syncBar() {
    if (!barEl || !barThumb || !scrollEl) return;
    var viewH = scrollEl.clientHeight;
    var total = scrollEl.scrollHeight;
    var max = total - viewH;
    /* 空态只剩页脚撑着 100% 画布时不留滑条 */
    if (emptyNode || max <= 1 || viewH <= 0) { barEl.classList.add('is-off'); return; }
    barEl.classList.remove('is-off');
    var trackH = barEl.clientHeight;
    var h = Math.round(trackH * viewH / total);
    if (h < 36) h = 36;
    if (h > trackH) h = trackH;
    barThumb.style.height = h + 'px';
    barTop = Math.round((scrollEl.scrollTop / max) * (trackH - h));
    barThumb.style.transform = 'translateY(' + barTop + 'px)';
  }

  function bindBar() {
    var drag = null;
    function maxScroll() { return Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight); }
    function moveTo(clientY) {
      if (!drag) return;
      var rect = barEl.getBoundingClientRect();
      var thumbH = barThumb.offsetHeight || 36;
      var span = Math.max(1, barEl.clientHeight - thumbH);
      var ratio = Math.min(1, Math.max(0, (clientY - rect.top - drag.offset) / span));
      scrollEl.scrollTop = ratio * maxScroll();
    }
    barEl.addEventListener('pointerdown', function (e) {
      if (barEl.classList.contains('is-off') || maxScroll() <= 1) return;
      e.preventDefault();
      var rect = barEl.getBoundingClientRect();
      var thumbH = barThumb.offsetHeight || 36;
      var hit = e.clientY - rect.top;
      var within = hit >= barTop && hit <= barTop + thumbH;
      drag = { offset: within ? hit - barTop : thumbH / 2 };
      barEl.classList.add('is-drag');
      if (!within) moveTo(e.clientY);
      if (barEl.setPointerCapture) { try { barEl.setPointerCapture(e.pointerId); } catch (err) {} }
    });
    barEl.addEventListener('pointermove', function (e) { if (drag) moveTo(e.clientY); });
    function end() { if (!drag) return; drag = null; barEl.classList.remove('is-drag'); }
    barEl.addEventListener('pointerup', end);
    barEl.addEventListener('pointercancel', end);
  }

  function buildBar() {
    barEl = UI.el('div', 'mural__bar is-off');
    barThumb = UI.el('div', 'mural__bar-thumb');
    barEl.appendChild(barThumb);
    bindBar();
    root.appendChild(barEl);
  }

  /* 页脚放在画布之后（画布自带底部留白），空状态插到页脚前面 */
  function buildFoot() {
    footEl = UI.el('div', 'mural__foot');
    footEl.innerHTML = '合作与建议：<a href="mailto:1103605705@qq.com">1103605705@qq.com</a>';
    scrollEl.appendChild(footEl);
    syncBarSoon();
  }

  function onScroll() {
    if (!plane || scrollRaf) return;
    scrollRaf = requestAnimationFrame(function () {
      scrollRaf = 0;
      if (isBatch()) updateWindow(false);
      syncBar();
    });
  }

  function clearEmpty() {
    if (emptyNode) {
      if (emptyNode.parentNode) emptyNode.parentNode.removeChild(emptyNode);
      emptyNode = null;
    }
  }

  function showEmpty() {
    clearEmpty();
    plane.style.width = '0px';
    plane.style.height = '0px';
    var filtered = state.subject || state.person || state.temple || state.school || state.condition;
    emptyNode = UI.emptyState(scrollEl, {
      title: state.q ? '没有找到相关壁画' : '没有符合条件的壁画',
      text: state.q ? '试试更换关键词，或清除全部条件。' : '试试放宽筛选条件，或重新选择分类。',
      contact: true,
      actionLabel: (state.q || filtered) ? '清除全部条件' : '录入壁画',
      actionIcon: (state.q || filtered) ? false : undefined,
      onAction: function () {
        clearAllConditions();
      }
    });
    if (footEl && footEl.parentNode === scrollEl) scrollEl.insertBefore(emptyNode, footEl);
    /* 结果从长列表缩成空态时滚动位置会被夹到底部，回到顶部让空态居中 */
    if (scrollEl) scrollEl.scrollTop = 0;
    syncBarSoon();
  }

  /* 默认路径：卡片在 render 时一次性建好，这里只切 display 并对可见卡重排 */
  function applyViewAll(resetScroll) {
    var visible = [];
    cards.forEach(function (rec) {
      rec.vis = matches(rec.item);
      rec.el.style.display = rec.vis ? '' : 'none';
      if (rec.vis) visible.push(rec);
    });
    if (!visible.length) { showEmpty(); return; }
    clearEmpty();
    layoutAll(visible);
    /* 筛选后从长列表缩成短列表时与批量路径一致，从顶部开始 */
    if (resetScroll && scrollEl) scrollEl.scrollTop = 0;
  }

  /* 分批路径：筛选变化时重建可见集合与项目索引，只挂载首屏窗口 */
  function applyViewBatch(resetScroll) {
    visibleItems = murals.filter(matches);
    itemIndex = {};
    visibleItems.forEach(function (m) { itemIndex[m.id] = m; });
    /* 已选但被筛掉的卡不再参与批量修改，避免计数与可见选择不一致 */
    Object.keys(selected).forEach(function (id) {
      if (!itemIndex[id]) delete selected[id];
    });
    unmountAll();
    plane.innerHTML = '';
    clearEmpty();
    if (!visibleItems.length) {
      plane.style.width = '0px';
      plane.style.height = '0px';
      showEmpty();
      return;
    }
    if (resetScroll && scrollEl) scrollEl.scrollTop = 0;
    setPlaneSize();
    updateWindow(true);
    updateBatchBar();
    syncFilterClip();
  }

  /* 按当前筛选 + 搜索词重建可见集合 */
  function applyView(resetScroll) {
    if (!plane) return;
    if (isBatch()) { applyViewBatch(resetScroll); return; }
    applyViewAll(resetScroll);
  }

  /* 窗口尺寸变化：列数或列间距变了就重挂窗口，否则只按新视口重算挂载范围 */
  function relayout() {
    if (!plane) { syncFilterClip(); syncBarSoon(); return; }
    if (!isBatch()) { applyViewAll(); return; }
    if (!visibleItems.length) { syncFilterClip(); syncBarSoon(); return; }
    var m = metrics();
    if (m.cols !== viewCols || m.gap !== viewGap || m.cardW !== viewCardW) {
      unmountAll();
      plane.innerHTML = '';
      setPlaneSize();
    }
    updateWindow(true);
    syncBarSoon();
  }

  /* 三项均布：左 logo / 中间筛选 / 右侧按钮。可用宽度放不下四项筛选时，
     整组折叠为一个「筛选」菜单，按钮仍固定在右侧 48 安全边距 */
  var filterToggle = null;
  var filterMenu = null;

  function closeFilterMenu() {
    if (!filterMenu) return;
    var pop = filterMenu;
    filterMenu = null;
    pop.classList.remove('is-open');
    if (filterToggle) filterToggle.classList.remove('is-open');
    setTimeout(function () { if (pop.parentNode) pop.parentNode.removeChild(pop); }, 160);
  }

  function positionFilterMenu(pop, anchor) {
    var r = anchor.getBoundingClientRect();
    var w = pop.offsetWidth;
    var h = pop.offsetHeight;
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var left = Math.max(12, Math.min(r.left + r.width / 2 - w / 2, vw - w - 12));
    var top = r.bottom + 8;
    if (top + h > vh - 12) top = Math.max(12, r.top - h - 8);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }

  function openFilterMenu() {
    if (!filterToggle) return;
    if (filterMenu) { closeFilterMenu(); return; }
    /* 筛选菜单与搜索下拉互斥：已有下拉先退场，再出新菜单，避免两层浮层叠在一起 */
    if (UI.closeDropdown && UI.closeDropdown()) {
      setTimeout(buildFilterMenu, 180);
    } else {
      buildFilterMenu();
    }
  }

  function buildFilterMenu() {
    if (!filterToggle || filterMenu) return;
    var pop = UI.el('div', 'filter-menu');
    defs().forEach(function (def) {
      if (def.key === 'person') withOther(def, countOf(function (m) { return !personIdsOf(m).length; }));
      if (def.key === 'temple') withOther(def, countOf(function (m) { return !m.templeId; }));
      var val = state[def.key];
      var chosen = def.options.filter(function (o) { return o.value === val; })[0];
      var row = UI.el('button', 'filter-menu__opt' + (val ? ' is-set' : ''));
      row.type = 'button';
      row.innerHTML = '<span>' + UI.esc(def.label) + '</span><b>' +
        UI.esc(chosen ? chosen.label : '全部') + '</b>' + UI.icon('i-chev-down');
      row.addEventListener('click', function () {
        var options = allOption(def);
        UI.openDropdown({
          /* 菜单行本身随即移除：下拉挂回「筛选」按钮，紧挨着 tab 而不是悬在原行位置 */
          anchor: filterToggle || row,
          options: options,
          value: val,
          placeholder: '请输入',
          total: def.options.length,
          onChange: function (v) {
            setCondition(def.key, v, true);
          }
        });
        closeFilterMenu();
      });
      pop.appendChild(row);
    });
    document.body.appendChild(pop);
    filterMenu = pop;
    positionFilterMenu(pop, filterToggle);
    filterToggle.classList.add('is-open');
    requestAnimationFrame(function () { pop.classList.add('is-open'); });
  }

  document.addEventListener('pointerdown', function (e) {
    if (!filterMenu) return;
    if (filterMenu.contains(e.target)) return;
    if (filterToggle && filterToggle.contains(e.target)) return;
    closeFilterMenu();
  }, true);

  /* 筛选折叠与导航让位统一交给 NavFit（main.js）：按导航实测宽度和显示优先级收起 */
  function syncFilterClip() {
    if (window.NavFit && window.NavFit.sync) window.NavFit.sync();
  }

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    closeFilterMenu();
    if (!cards.length) { syncFilterClip(); return; }
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(relayout, 120);
  });

  /* 小屏软键盘弹出时收起筛选菜单（只收菜单，搜索框在导航里另有入口） */
  if (window.visualViewport) {
    var vvH = window.visualViewport.height;
    window.visualViewport.addEventListener('resize', function () {
      var h = window.visualViewport.height;
      var keyboard = vvH - h > 120;
      vvH = h;
      if (keyboard) closeFilterMenu();
    });
  }

  /* ------------------------------ 筛选条 ------------------------------ */
  /* 下拉选项后标注收录的壁画数量（全量统计，不随其他筛选联动） */
  function countOf(match) {
    var n = 0;
    for (var i = 0; i < murals.length; i++) if (match(murals[i])) n++;
    return n;
  }

  /* 「其他」兜底：选择其他 = 显式选了「其他」+ 尚未选择该属性的记录 */
  function personIdsOf(m) { return m.personIds || (m.personId ? [m.personId] : []); }
  function otherIdOf(type) {
    var hit = (API.enums[type] || []).filter(function (e) { return e.label === '其他'; })[0];
    return hit ? hit.id : null;
  }
  function enumKnown(type, id) {
    return (API.enums[type] || []).some(function (e) { return e.id === id; });
  }
  /* 枚举型「其他」：未设置、显式选了其他、或枚举表里没有的旧值都归入这一类 */
  function otherEnumHit(id, type, otherId) {
    return !id || id === otherId || !enumKnown(type, id);
  }
  var OTHER_SUBJECT = otherIdOf('subject');
  var OTHER_SCHOOL = otherIdOf('artSchool');
  var OTHER_CONDITION = otherIdOf('condition');
  var OTHER_PERSON = '__other_person__';
  var OTHER_TEMPLE = '__other_temple__';

  function defs() {
    var list = [
      { key: 'subject', label: '题材', other: OTHER_SUBJECT, options: API.usedEnum('subject', 'subjectId').map(function (e) {
        return { value: e.id, label: e.label, count: countOf(function (m) {
          if (e.id === OTHER_SUBJECT) return otherEnumHit(m.subjectId, 'subject', OTHER_SUBJECT);
          return m.subjectId === e.id;
        }) };
      }) },
      { key: 'person', label: '人物', other: OTHER_PERSON, options: API.usedPersons().map(function (p) {
        return { value: p.id, label: p.name, count: countOf(function (m) { return personIdsOf(m).indexOf(p.id) >= 0; }) };
      }) },
      { key: 'temple', label: '寺庙', other: OTHER_TEMPLE, options: API.usedTemples().map(function (t) {
        return { value: t.id, label: t.name, count: countOf(function (m) { return m.templeId === t.id; }) };
      }) },
      { key: 'school', label: '流派', other: OTHER_SCHOOL, options: API.usedEnum('artSchool', 'artSchoolId').map(function (e) {
        return { value: e.id, label: e.label, count: countOf(function (m) {
          if (e.id === OTHER_SCHOOL) return otherEnumHit(m.artSchoolId, 'artSchool', OTHER_SCHOOL);
          return m.artSchoolId === e.id;
        }) };
      }) },
      { key: 'condition', label: '保存', other: OTHER_CONDITION, options: (API.enums.condition || []).map(function (e) {
        return { value: e.id, label: e.label, count: countOf(function (m) {
          if (e.id === OTHER_CONDITION) return otherEnumHit(m.conditionId, 'condition', OTHER_CONDITION);
          return m.conditionId === e.id;
        }) };
      }) }
    ];
    /* 五项筛选都保证有「其他」结尾：勾选其他 = 未设置/未收录的壁画 */
    list.forEach(function (def) {
      var count = null;
      if (def.key === 'person') count = countOf(function (m) { return !personIdsOf(m).length; });
      else if (def.key === 'temple') count = countOf(function (m) { return !m.templeId; });
      else if (def.key === 'subject') count = countOf(function (m) { return otherEnumHit(m.subjectId, 'subject', OTHER_SUBJECT); });
      else if (def.key === 'school') count = countOf(function (m) { return otherEnumHit(m.artSchoolId, 'artSchool', OTHER_SCHOOL); });
      else if (def.key === 'condition') count = countOf(function (m) { return otherEnumHit(m.conditionId, 'condition', OTHER_CONDITION); });
      if (count != null) withOther(def, count);
    });
    return list;
  }

  /* 人物/寺庙没有枚举表，补一个「其他」选项兜住未设置该属性的壁画；
   * 枚举表自带的「其他」也统一挪到末尾，五项筛选兜底项位置一致 */
  function withOther(def, count) {
    if (!def.other) return def;
    var idx = -1;
    def.options.forEach(function (o, i) { if (o.value === def.other) idx = i; });
    var opt = idx >= 0 ? def.options.splice(idx, 1)[0] : { value: def.other, label: '其他' };
    opt.label = '其他';
    opt.count = count;
    def.options.push(opt);
    return def;
  }

  function allOption(def) {
    return [{ id: '', label: '全部', count: murals.length }].concat(def.options.map(function (o) {
      return { id: o.value, label: o.label, count: o.count };
    }));
  }

  function hasConditions() {
    return !!(state.q || state.subject || state.person || state.temple || state.school || state.condition);
  }

  function restoreScroll() {
    if (!scrollEl || preCondScroll < 0) return;
    var keep = preCondScroll;
    preCondScroll = -1;
    scrollEl.scrollTop = keep;
    if (isBatch()) updateWindow(true);
    syncBarSoon();
  }

  /* 条件变化统一入口：从「无条件」进入时记下位置，回到「无条件」时复原；
   * 仍在条件中（如只清掉搜索但筛选还在）保持当前行为，列表从顶部开始 */
  function setCondition(key, value, rebuildFilters) {
    if (state[key] === value) return;
    var was = hasConditions();
    if (!was && value && scrollEl) preCondScroll = scrollEl.scrollTop;
    state[key] = value;
    if (rebuildFilters) buildFilters();
    applyView(true);
    if (was && !hasConditions()) restoreScroll();
  }

  function clearAllConditions() {
    if (!hasConditions()) { create(); return; }
    state = { subject: '', person: '', temple: '', school: '', condition: '', q: '' };
    buildFilters();
    applyView(true);
    restoreScroll();
    /* 输入框只清文本，state.q 已是空，不会再触发一次重排 */
    if (window.NavSearch) window.NavSearch.clear();
  }

  function buildFilters() {
    if (!navFilters) return;
    closeFilterMenu();
    navFilters.innerHTML = '';
    defs().forEach(function (def) {
      if (def.key === 'person') withOther(def, countOf(function (m) { return !personIdsOf(m).length; }));
      if (def.key === 'temple') withOther(def, countOf(function (m) { return !m.templeId; }));
      var val = state[def.key];
      var chosen = def.options.filter(function (o) { return o.value === val; })[0];
      var wrap = UI.el('div', 'filter' + (val ? ' is-set' : ''));
      var btn = UI.el('button', 'filter__btn');
      btn.type = 'button';
      var labelText = chosen ? chosen.label : def.label;
      btn.innerHTML = '<span>' + UI.esc(labelText) + '</span>' + UI.icon('i-chev-down');
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var options = allOption(def);
        wrap.classList.add('is-open');
        UI.openDropdown({
          anchor: btn,
          options: options,
          value: val,
          placeholder: '请输入',
          total: def.options.length,
          onChange: function (v) {
            setCondition(def.key, v, true);
          },
          onClose: function () { wrap.classList.remove('is-open'); }
        });
      });
      wrap.appendChild(btn);
      navFilters.appendChild(wrap);
    });

    filterToggle = UI.el('button', 'nav__filter-toggle' + (state.subject || state.person || state.temple || state.school || state.condition ? ' is-set' : ''));
    filterToggle.type = 'button';
    filterToggle.innerHTML = '<span>筛选</span>' + UI.icon('i-chev-down');
    filterToggle.addEventListener('click', function (e) {
      e.stopPropagation();
      openFilterMenu();
    });
    navFilters.appendChild(filterToggle);

    /* 量取展开态下四项筛选的固有宽度作为折叠阈值，量完恢复折叠态 */
    var wasCollapsed = navFilters.classList.contains('is-collapsed');
    navFilters.classList.remove('is-collapsed');
    navFilters.dataset.need = Math.ceil(navFilters.scrollWidth);
    if (wasCollapsed) navFilters.classList.add('is-collapsed');
    syncFilterClip();
  }

  /* ------------------------------ 渲染 ------------------------------ */
  function normText(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, '');
  }

  function matches(m) {
    if (state.condition === OTHER_CONDITION) {
      if (!otherEnumHit(m.conditionId, 'condition', OTHER_CONDITION)) return false;
    } else if (state.condition && m.conditionId !== state.condition) return false;
    if (state.subject) {
      if (state.subject === OTHER_SUBJECT) {
        if (!otherEnumHit(m.subjectId, 'subject', OTHER_SUBJECT)) return false;
      } else if (m.subjectId !== state.subject) return false;
    }
    if (state.school) {
      if (state.school === OTHER_SCHOOL) {
        if (!otherEnumHit(m.artSchoolId, 'artSchool', OTHER_SCHOOL)) return false;
      } else if (m.artSchoolId !== state.school) return false;
    }
    if (state.temple) {
      if (state.temple === OTHER_TEMPLE) {
        if (m.templeId) return false;
      } else if (m.templeId !== state.temple) return false;
    }
    if (state.person) {
      var ids = personIdsOf(m);
      if (state.person === OTHER_PERSON) {
        if (ids.length) return false;
      } else if (ids.indexOf(state.person) < 0) return false;
    }
    if (state.q) {
      /* 名称 / 拼音命中；人物与寺庙请用左侧筛选项 */
      if (normText([m.name, m.pinyin].join('|')).indexOf(state.q) < 0) return false;
    }
    return true;
  }

  /* keepScrollTop：编辑保存后重建列表时沿用原来的浏览位置 */
  function render(keepScrollTop) {
    if (!root) return;
    var keep = typeof keepScrollTop === 'number' && keepScrollTop > 0 ? keepScrollTop : 0;
    Promise.all([
      API.list('mural'), API.list('person'), API.list('event'), API.list('temple')
    ]).then(function (res) {
      murals = sortMurals(res[0].items || []);
      persons = res[1].items || [];
      events = res[2].items || [];
      temples = res[3].items || [];

      buildFilters();
      root.innerHTML = '';
      cards = [];
      cardsById = {};
      mountedRows = {};
      itemIndex = {};
      visibleItems = [];
      viewCols = 0;
      viewGap = 0;
      viewCardW = 0;
      scrollRaf = 0;
      plane = null;
      emptyNode = null;
      footEl = null;
      barEl = null;
      barThumb = null;
      selecting = false;
      selected = {};
      batchBar = null;
      if (thumbIO) { thumbIO.disconnect(); thumbIO = null; }

      scrollEl = UI.el('div', 'mural');
      plane = UI.el('div', 'mural__plane');
      scrollEl.appendChild(plane);
      root.appendChild(scrollEl);
      root.appendChild(UI.el('div', 'tab-mask tab-mask--bottom'));
      buildBar();
      scrollEl.addEventListener('scroll', onScroll, { passive: true });

      if (!murals.length) {
        emptyNode = UI.emptyState(scrollEl, {
          title: '暂无壁画',
          text: '壁画数据尚未接入，接入后将以等距卡片网格陈列。',
          hint: '可先用「录入壁画」添加第一条记录',
          actionLabel: '录入壁画',
          onAction: create
        });
        buildFoot();
        return;
      }

      if (!isBatch()) {
        murals.forEach(function (item, i) {
          var el = card(item, i);
          plane.appendChild(el);
          var rec = { item: item, el: el, c: 0, r: 0 };
          el.__rec = rec;
          cards.push(rec);
        });
      }

      buildFoot();
      buildBatchBar();
      scrollEl.addEventListener('pointerdown', marqueeStart);
      applyView(true);
      if (keep) {
        scrollEl.scrollTop = keep;
        if (isBatch()) updateWindow(true);
      }
      syncBarSoon();
    });
  }

  var searchTimer = 0;
  function search(q) {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      setCondition('q', normText(q), false);
    }, 90);
  }

  function create() {
    UI.openForm('mural', null, { onSaved: render });
  }

  function actionsFor(item) {
    return [
      {
        label: '编辑',
        onClick: function () {
          var keep = scrollEl ? scrollEl.scrollTop : 0;
          UI.openForm('mural', item, {
            onSaved: function () {
              render(keep);
              API.get('mural', item.id).then(function (fresh) { if (fresh) openDetail(fresh, null); });
            }
          });
        }
      },
      {
        label: '删除', danger: true,
        onClick: function () {
          var keep = scrollEl ? scrollEl.scrollTop : 0;
          UI.confirm({
            title: '删除壁画',
            text: '删除「' + item.name + '」后不可恢复，确定删除吗？',
            okText: '删除'
          }).then(function (ok) {
            if (!ok) return;
            API.remove('mural', item.id).then(function () {
              UI.closeDetail();
              render(keep);
              UI.toast('已删除');
            });
          });
        }
      }
    ];
  }

  function openDetail(item, sourceEl) {
    if (!item) return;
    /* 从人物/事件/寺庙详情跨 tab 打开时，壁画 tab 的引用缓存可能尚未填充 */
    if (!persons.length || !events.length || !temples.length) {
      Promise.all([API.list('person'), API.list('event'), API.list('temple')]).then(function (res) {
        if (!persons.length) persons = res[0].items || [];
        if (!events.length) events = res[1].items || [];
        if (!temples.length) temples = res[2].items || [];
        buildDetail(item, sourceEl);
      });
      return;
    }
    buildDetail(item, sourceEl);
  }

  function buildDetail(item, sourceEl) {
    var school = schoolName(item.artSchoolId);
    var periodText = item.period ? item.period + '年' : '';
    var eraText = item.eraText || '';
    var blocks = [
      {
        type: 'kvrow',
        nowrap: true,
        items: [
          { label: '题材分类', value: infoValue(item.subjectId), w: 48 },
          { label: '绘制人物', w: 48, links: UI.refLinks('person', item.personIds, persons) },
          { label: '绘制事件', w: 48, links: UI.refLinks('event', item.eventIds, events) },
          { label: '绘制时期', value: periodText, w: 48 },
          { label: '存放寺庙', w: 48, links: UI.refLinks('temple', item.templeId ? [item.templeId] : [], temples, { short: true }) },
          { label: '绘画流派', value: shortLabel(school), w: 48 },
          { label: '保存程度', value: API.enumLabel('condition', item.conditionId), w: 48 }
        ]
      }
    ];
    if (eraText && eraText !== periodText) {
      blocks.push({ type: 'text', label: '完整绘制年代', value: eraText });
    }
    blocks.push(
      { type: 'text', label: '存放位置', value: item.location || '—' },
      { type: 'text', label: '绘画流派简介', value: API.artSchoolIntro(item.artSchoolId) || '—' },
      { type: 'text', label: '壁画来源', value: item.imageSource || '—' }
    );
    UI.openDetail({
      title: item.name,
      entity: 'mural',
      variant: 'mural',
      pinyin: item.pinyin,
      mediaLabel: item.name,
      images: UI.detailImages(item),
      source: sourceEl || null,
      data: item,
      blocks: blocks,
      actions: actionsFor(item),
      onPinned: function () {
        /* 置顶会改变列表顺序：详情保持打开，背后列表就地重排 */
        render(scrollEl ? scrollEl.scrollTop : 0);
      }
    });
  }

  window.Tabs = window.Tabs || {};
  window.Tabs.mural = {
    init: function (el) {
      root = el;
      navFilters = document.getElementById('navFilters');
    },
    render: render,
    enter: function () { if (plane) relayout(); syncFilterClip(); },
    leave: function () {
      if (selecting) setSelecting(false);
      UI.closeDropdown();
      closeFilterMenu();
    },
    create: create,
    search: search,
    openDetail: openDetail
  };
})();