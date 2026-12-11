/* 历史（事件）tab：左侧朝代竖轨 + 纵向时间轴行列表 + 详情浮层 */
(function () {
  'use strict';

  var UI = window.UI;
  var API = window.MuralAPI;
  var root = null;
  var items = [];
  var persons = [];
  var eventFallback = {};   /* eventId -> 关联壁画首图（事件未录入图片时的展示兜底） */
  var railItems = [];
  var listEl = null;
  var innerEl = null;
  var activeEra = -1;         /* 由列表滚动位置推导，-1 表示尚未计算 */
  var suppressSync = false;   /* 轨道点击的平滑滚动期间不回写 activeEra */
  var suppressTarget = -1;    /* 平滑滚动的落点，用于判断是否被手动打断 */
  var settleTimer = null;
  var scrollFrame = null;

  /* 设计稿竖轨时段；唐代之前补一档「古代」，承接佛教初传与吐蕃以前事件 */
  var ERAS = [
    { name: '古代', min: -99999, max: 617 },
    { name: '唐代', min: 618, max: 959 },
    { name: '宋代', min: 960, max: 1246 },
    { name: '元代', min: 1247, max: 1367 },
    { name: '明代', min: 1368, max: 1643 },
    { name: '清代', min: 1644, max: 1911 },
    { name: '现代', min: 1912, max: 9999 }
  ];

  function eraIndex(year) {
    if (year == null || year === '') return -1;
    var y = +year;
    for (var i = 0; i < ERAS.length; i++) {
      if (y >= ERAS[i].min && y <= ERAS[i].max) return i;
    }
    return y < 0 ? 0 : ERAS.length - 1;
  }
  /* 无具体年份（久远劫前 / 本生故事 / 经典所说无具体年代 / 兜率内院等）按「古代」处理 */
  function eraIndexOf(item) {
    var idx = eraIndex(item && item.year);
    return idx >= 0 ? idx : 0;
  }

  function personName(id) {
    var hit = persons.filter(function (p) { return p.id === id; })[0];
    return hit ? hit.name : '';
  }

  function personNames(ids) {
    return (ids || []).map(personName).filter(Boolean).join('、');
  }

  /* 列表内简介最多展示 300 字，超出以省略号收尾；详情仍展示完整简介 */
  function introBrief(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return '暂无简介';
    return s.length > 300 ? s.slice(0, 300) + '…' : s;
  }

  function row(item) {
    var el = UI.el('button', 'event-row');
    el.type = 'button';
    el.dataset.id = item.id;
    var fb = eventFallback[item.id];
    /* 事件卡图常来自关联壁画：沿用该壁画的封面焦点裁切 */
    var fi = UI.focusImage(UI.thumbSrc(UI.cardImage(item, fb && fb.thumb), 480), 480, 1);
    el.innerHTML =
      '<img class="event-row__img" alt="" loading="lazy" decoding="async" src="' + UI.esc(fi.src) + '"' +
        (fi.pos ? ' style="object-position:' + UI.esc(fi.pos) + '"' : '') + '>' +
      '<span class="event-row__dot"></span>' +
      '<span class="event-row__body">' +
        '<span class="event-row__head">' +
          '<span class="event-row__time">' + UI.esc(item.eraText || (item.year ? item.year + ' 年' : '—')) + '</span>' +
          '<span class="event-row__name">' + UI.esc(item.name) + '</span>' +
        '</span>' +
        '<span class="event-row__intro">' + UI.esc(introBrief(item.intro)) + '</span>' +
        '<span class="event-row__meta">' +
          '<span class="event-meta"><span class="event-meta__k">事件地点：</span><span class="event-meta__v">' + UI.dash(API.regionName(item.regionId)) + '</span></span>' +
          '<span class="event-meta"><span class="event-meta__k">关联人物：</span><span class="event-meta__v">' + UI.dash(personNames(item.personIds)) + '</span></span>' +
        '</span>' +
      '</span>';
    el.addEventListener('click', function () {
      openDetail(item, el.querySelector('.event-row__img'));
    });
    return el;
  }

  /* 全部事件按时间顺序连续渲染，朝代只作为轨道高亮，不切分列表 */
  function paintRows(animate) {
    if (!innerEl) return;
    innerEl.innerHTML = '';
    items.forEach(function (it, i) {
      var r = row(it);
      var idx = eraIndexOf(it);
      r.dataset.era = String(idx);
      if (animate) {
        r.classList.add('is-enter');
        r.style.animationDelay = Math.min(i * 0.055, 0.33) + 's';
      }
      innerEl.appendChild(r);
    });
  }

  function applyEra(i) {
    if (i === activeEra) return;
    activeEra = i;
    railItems.forEach(function (r) {
      r.el.classList.toggle('is-active', r.era === i);
    });
    positionDot();
  }

  function firstEra() {
    var nodes = innerEl ? innerEl.children : [];
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].dataset.era !== '') return +nodes[i].dataset.era;
    }
    return 0;
  }

  /* 以视口上方 300px 为参考线取当前朝代；触底时直接取最后一条事件的朝代 */
  function syncEraFromScroll() {
    if (!listEl || !innerEl) return;
    var nodes = innerEl.children;
    var era = firstEra();
    if (!nodes.length) { applyEra(era); return; }
    if (listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 4) {
      for (var j = nodes.length - 1; j >= 0; j--) {
        if (nodes[j].dataset.era !== '') { era = +nodes[j].dataset.era; break; }
      }
    } else {
      var ref = listEl.scrollTop + 300;
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].dataset.era !== '' && nodes[i].offsetTop <= ref) era = +nodes[i].dataset.era;
      }
    }
    applyEra(era);
  }

  function releaseSuppress() {
    suppressSync = false;
    var target = suppressTarget;
    suppressTarget = -1;
    if (target < 0 || !listEl) return;
    /* 落点被用户手动打断时，交还给滚动位置推导 */
    if (Math.abs(listEl.scrollTop - target) > 2) syncEraFromScroll();
  }

  function onScroll() {
    if (suppressSync) {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(releaseSuppress, 260);
      return;
    }
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(function () {
      scrollFrame = null;
      syncEraFromScroll();
    });
  }

  /* 点击朝代：平滑滚动到该朝代第一条事件；该朝代无事件时滚到时间轴末端 */
  function scrollToEra(i) {
    if (!listEl || !innerEl) return;
    var nodes = innerEl.children;
    var target = null;
    for (var k = 0; k < nodes.length; k++) {
      var e = nodes[k].dataset.era;
      if (e !== '' && +e >= i) { target = nodes[k]; break; }
    }
    if (!target) target = nodes[nodes.length - 1];
    if (!target) return;

    var top = Math.max(0, target.offsetTop - 120);
    var max = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
    suppressSync = true;
    suppressTarget = Math.min(top, max);
    clearTimeout(settleTimer);
    settleTimer = setTimeout(releaseSuppress, 260);

    if (target.dataset.era !== '') applyEra(+target.dataset.era);
    listEl.scrollTo({ top: top, behavior: 'smooth' });
  }

  function positionDot() {
    if (!root) return;
    var rail = root.querySelector('.rail');
    var dot = rail && rail.querySelector('.rail__dot');
    var rec = railItems.filter(function (r) { return r.era === activeEra; })[0];
    if (!dot || !rec) return;
    var railBox = rail.getBoundingClientRect();
    var itemBox = rec.el.getBoundingClientRect();
    dot.style.top = (itemBox.top - railBox.top + itemBox.height / 2 - 5) + 'px';
  }

  /* 七档时段时按视口安全区收敛竖轨间距，首项「古代」不被导航遮住 */
  function fitRail() {
    var rail = root && root.querySelector('.rail');
    var list = rail && rail.querySelector('.rail__list');
    if (!list) return;
    var h = (root && root.clientHeight) || window.innerHeight;
    var navH = (document.querySelector('.nav') || { offsetHeight: 100 }).offsetHeight + 16;
    var bottom = h - 56;
    var avail = Math.max(160, bottom - navH);
    var count = ERAS.length;
    var gap = Math.max(10, Math.min(64, (avail - count * 24) / Math.max(1, count - 1)));
    list.style.setProperty('--rail-gap', gap.toFixed(1) + 'px');
    list.style.top = (h / 2).toFixed(1) + 'px';
  }

  function bindDotResize() {
    if (bindDotResize.bound) return;
    bindDotResize.bound = true;
    window.addEventListener('resize', function () { fitRail(); positionDot(); });
  }

  function bindScroll() {
    if (!listEl || listEl.dataset.scroll) return;
    listEl.dataset.scroll = '1';
    listEl.addEventListener('scroll', onScroll, { passive: true });
  }

  function buildRail() {
    var rail = UI.el('div', 'rail');
    rail.innerHTML = '<span class="rail__line"></span><span class="rail__dot"></span><div class="rail__list"></div>';
    var railList = rail.querySelector('.rail__list');
    railItems = [];
    ERAS.forEach(function (e, i) {
      var btn = UI.el('button', 'rail__item', UI.esc(e.name));
      btn.type = 'button';
      btn.addEventListener('click', function () { scrollToEra(i); });
      railList.appendChild(btn);
      railItems.push({ era: i, el: btn });
    });
    return rail;
  }

  /* anchor：{ id, top }，top 为编辑前行相对列表视口顶部的距离（行 offsetTop − scrollTop） */
  function render(keepScrollTop, anchor) {
    if (!root) return;
    Promise.all([API.list('event'), API.list('person'), API.fallbackThumbs('event')]).then(function (res) {
      /* 首页只渲染可见事件；隐藏项仍可按 id 从关联入口打开详情 */
      items = (res[0].items || []).filter(function (it) {
        return API.homeVisible('event', it);
      }).sort(function (a, b) {
        var ya = (a.year == null || a.year === '') ? -99999 : +a.year;
        var yb = (b.year == null || b.year === '') ? -99999 : +b.year;
        return ya - yb;
      });
      persons = res[1].items || [];
      eventFallback = res[2] || {};
      root.innerHTML = '';

      if (!items.length) {
        UI.emptyState(root, {
          title: '暂无历史事件',
          text: '事件数据尚未接入，接入接口后将沿时间轴纵向陈列。',
          hint: '可先用「录入事件」添加第一条记录',
          actionLabel: '录入事件',
          onAction: create
        });
        return;
      }

      var wrap = UI.el('div', 'event');
      wrap.innerHTML = '<span class="event__line"></span>';

      listEl = UI.el('div', 'event__list');
      innerEl = UI.el('div', 'event__inner');
      listEl.appendChild(innerEl);

      wrap.appendChild(listEl);
      wrap.appendChild(buildRail());
      wrap.appendChild(UI.el('div', 'tab-mask tab-mask--bottom'));
      root.appendChild(wrap);

      activeEra = -1;
      bindScroll();
      paintRows(true);
      fitRail();
      /* 编辑改年份会重排列表：按被编辑行重新定位，让它停在原来的屏幕位置；
         没有锚点时退回编辑前的滚动位置，其余情况回到时间轴起点 */
      var anchorTop = anchor && typeof anchor.top === 'number' ? anchor.top : null;
      var anchorRow = null;
      if (anchorTop !== null) {
        for (var n = 0; n < innerEl.children.length; n++) {
          if (innerEl.children[n].dataset.id === anchor.id) { anchorRow = innerEl.children[n]; break; }
        }
      }
      if (anchorRow) {
        var maxTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
        listEl.scrollTop = Math.max(0, Math.min(maxTop, anchorRow.offsetTop - anchorTop));
      } else {
        listEl.scrollTop = typeof keepScrollTop === 'number' && keepScrollTop > 0 ? keepScrollTop : 0;
      }
      syncEraFromScroll();
      positionDot();
      bindDotResize();
    });
  }

  function create() {
    UI.openForm('event', null, { onSaved: render });
  }

  function actionsFor(item) {
    return [
      {
        label: '编辑',
        onClick: function () {
          var keepScrollTop = listEl ? listEl.scrollTop : 0;
          var anchor = null;
          if (listEl && innerEl) {
            for (var i = 0; i < innerEl.children.length; i++) {
              var rowEl = innerEl.children[i];
              if (rowEl.dataset.id === item.id) {
                anchor = { id: item.id, top: rowEl.offsetTop - listEl.scrollTop };
                break;
              }
            }
          }
          UI.openForm('event', item, {
            onSaved: function () {
              render(keepScrollTop, anchor);
              API.get('event', item.id).then(function (fresh) { if (fresh) openDetail(fresh, null); });
            }
          });
        }
      },
      {
        label: '删除', danger: true,
        onClick: function () {
          UI.confirm({
            title: '删除事件',
            text: '删除「' + item.name + '」后不可恢复，确定删除吗？',
            okText: '删除'
          }).then(function (ok) {
            if (!ok) return;
            API.remove('event', item.id).then(function () {
              UI.closeDetail();
              render();
              UI.toast('已删除');
            });
          });
        }
      }
    ];
  }

  function openDetail(item, sourceEl) {
    if (!item) return;
    Promise.all([API.muralsOfEvent(item.id), API.list('temple')]).then(function (res) {
      var murals = res[0].items || [];
      var temples = res[1].items || [];
      var fb = eventFallback[item.id];
      /* 左图顺序：主图 → 事件自有图片 → 关联壁画图片 */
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
      /* 多图时逐张标注归属：壁画的图显示壁画名，事件自有图显示事件名 */
      var imageLabels = images.map(function (src) {
        var hit = murals.filter(function (m) {
          return (m.images || []).indexOf(src) >= 0 || m.thumb === src || UI.cardImage(m) === src;
        })[0];
        return hit ? hit.name : item.name;
      });
      function templeOf(id) {
        var hit = temples.filter(function (t) { return t.id === id; })[0];
        return hit ? hit.name : '';
      }
      /* 自有图片与壁画图都可设主图：统一写事件行的 mainImage（URL） */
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
        API.update('event', item.id, { mainImage: url }).then(function (fresh) {
          item.mainImage = url;
          /* 深链进入时 item 是另取的副本，列表模型也要同步，重绘后才不会回到旧图 */
          items.forEach(function (it) { if (it.id === item.id) it.mainImage = url; });
          var rowImg = innerEl && innerEl.querySelector('.event-row[data-id="' + item.id + '"] .event-row__img');
          if (rowImg) {
            var fi = UI.focusImage(UI.thumbSrc(url, 480), 480, 1);
            rowImg.src = fi.src;
            rowImg.style.objectPosition = fi.pos;
          }
          UI.toast('已设为主图');
          openDetail(fresh || item, null);
        });
      }

      UI.openDetail({
        title: item.name,
        pinyin: item.pinyin,
        entity: 'event',
        variant: 'event',
        mediaLabel: mainMural ? mainMural.name : (item.name || (murals[0] ? murals[0].name : '')),
        images: images,
        imageLabels: imageLabels,
        source: sourceEl || null,
        data: item,
        blocks: [
          {
            type: 'kvrow',
            items: [
              { label: '事件时间', value: item.eraText || (item.year ? item.year + '年' : ''), w: 64 },
              { label: '事件地点', value: API.regionName(item.regionId), w: 64 },
              { label: '关联人物', w: 88, links: UI.refLinks('person', item.personIds, persons) }
            ]
          },
          { type: 'text', label: '事件简介', value: item.intro || '—' },
          {
            type: 'gallery', label: '事件图片', empty: '暂无上传图片',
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
                id: m.id, name: m.name, img: UI.cardImage(m), meta: templeOf(m.templeId), mural: true,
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

  window.Tabs = window.Tabs || {};
  window.Tabs.event = {
    init: function (el) { root = el; },
    render: render,
    enter: function () { if (innerEl) { syncEraFromScroll(); positionDot(); } },
    leave: function () {},
    create: create,
    openDetail: openDetail
  };
})();