/* 教派 tab：横向全屏卡片 + 详情浮层 */
(function () {
  'use strict';

  var UI = window.UI;
  var API = window.MuralAPI;
  var root = null;
  var items = [];
  var persons = [];
  var temples = [];

  /* 关联字段存 id，展示时解析为名称；旧数据直接存名称则原样显示 */
  function refName(list, id) {
    if (!id) return '';
    var hit = list.filter(function (x) { return x.id === id; })[0];
    return hit ? hit.name : id;
  }

  function hasCover(item) {
    return !!(item && (item.mainImage || item.thumb || (item.images && item.images[0])));
  }

  /* 寺庙数/活佛数只对四大教派展示；其余教派留空，0 也不显示 */
  var MAJOR_SECTS = { '宁玛派': 1, '萨迦派': 1, '噶举派': 1, '格鲁派': 1 };

  /* 卡片顺序按策展排，不跟 Excel 行序走；未列出的沿用「有封面优先」 */
  var SECT_ORDER = ['宁玛派', '格鲁派', '噶举派', '萨迦派'];
  function sectCount(item, key) {
    if (!MAJOR_SECTS[item.name]) return '';
    var v = item[key];
    if (v == null || String(v).trim() === '') return '';
    return +v > 0 ? v : '';
  }

  function card(item, first) {
    var el = UI.el('button', 'sect-card' + (first ? ' sect-card--first' : ''));
    el.type = 'button';
    el.dataset.id = item.id;
    el.innerHTML =
      '<img class="sect-card__img" alt="" loading="lazy" decoding="async" src="' + UI.esc(UI.thumbSrc(UI.cardImage(item), 720)) + '">' +
      '<span class="sect-card__veil"></span>' +
      '<span class="sect-card__body">' +
        '<span class="sect-card__head">' +
          '<span class="sect-card__name">' + UI.esc(item.name) + '</span>' +
        '</span>' +
        '<span class="sect-card__rule"></span>' +
        '<span class="sect-card__stats">' +
          stat(48, '创始人', refName(persons, item.founder)) +
          stat(64, '创派时间', compactYear(item.foundedYear)) +
          stat(64, '祖寺', refName(temples, item.motherTemple)) +
        '</span>' +
      '</span>';
    el.addEventListener('click', function () {
      openDetail(item, el.querySelector('.sect-card__img'));
    });
    return el;
  }

  function compactYear(v) {
    if (v == null || v === '') return '';
    var n = +v;
    if (!isFinite(n)) return String(v);
    return (n < 0 ? '前' + Math.abs(n) : n) + '年';
  }

  function stat(w, label, value) {
    return '<span class="sect-stat" style="width:' + w + 'px"><abbr>' + UI.esc(label) + '</abbr><b>' + UI.dash(value) + '</b></span>';
  }

  function render() {
    if (!root) return;
    API.list('sect').then(function (res) {
      items = (res.items || []).filter(function (s) { return s.name !== '无'; });
      var pos = {};
      items.forEach(function (s, i) { pos[s.id] = i; });
      var listed = {}, head = [], rest = [];
      SECT_ORDER.forEach(function (name) { listed[name] = 1; });
      SECT_ORDER.forEach(function (name) {
        items.forEach(function (it) { if (it.name === name) head.push(it); });
      });
      items.forEach(function (it) { if (!listed[it.name]) rest.push(it); });
      /* 有封面的教派优先，组内保持原有顺序 */
      rest.sort(function (a, b) { return ((hasCover(b) ? 1 : 0) - (hasCover(a) ? 1 : 0)) || (pos[a.id] - pos[b.id]); });
      items = head.concat(rest);
      return Promise.all([API.list('person'), API.list('temple')]).then(function (refs) {
        persons = refs[0].items || [];
        temples = refs[1].items || [];
      });
    }).then(function () {
      root.innerHTML = '';
      if (!items.length) {
        UI.emptyState(root, {
          title: '暂无教派',
          text: '教派数据尚未接入，接入接口后将在此以横向卡片陈列。',
          hint: '可先用「录入教派」添加第一条记录',
          actionLabel: '录入教派',
          onAction: function () { create(); }
        });
        return;
      }
      var wrap = UI.el('div', 'sect');
      var track = UI.el('div', 'sect__track drag-x');
      items.forEach(function (it, i) { track.appendChild(card(it, i === 0)); });
      wrap.appendChild(track);
      root.appendChild(wrap);

      window.dragX(track, {
        onDrag: function (dx) { track.scrollLeft -= dx; }
      });
      track.addEventListener('wheel', function (e) {
        /* 手机竖排时交回浏览器原生纵向滚动；只有横向可滚才把滚轮转成横滑 */
        if (track.scrollWidth <= track.clientWidth + 1) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          track.scrollLeft += e.deltaY;
          e.preventDefault();
        }
      }, { passive: false });
    });
  }

  function create() {
    UI.openForm('sect', null, { onSaved: render });
  }

  function actionsFor(item) {
    return [
      {
        label: '编辑',
        onClick: function () {
          UI.openForm('sect', item, {
            onSaved: function () {
              render();
              API.get('sect', item.id).then(function (fresh) { if (fresh) openDetail(fresh, null); });
            }
          });
        }
      },
      {
        label: '删除', danger: true,
        onClick: function () {
          UI.confirm({
            title: '删除教派',
            text: '删除「' + item.name + '」后不可恢复，确定删除吗？',
            okText: '删除'
          }).then(function (ok) {
            if (!ok) return;
            API.remove('sect', item.id).then(function () {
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
    Promise.all([API.templesOfSect(item.id), API.fallbackThumbs('temple')]).then(function (res) {
      var sectTemples = res[0].items || [];
      var templeFallback = res[1] || {};
      var own = UI.detailImages(item);
      var legacyMain = (item.images || [])[0] || '';
      var mainSrc = item.mainImage && own.indexOf(item.mainImage) >= 0 ? item.mainImage : (legacyMain || '');
      var images = mainSrc ? [mainSrc].concat(own.filter(function (s) { return s !== mainSrc; })) : own.slice();
      function isMainSrc(src) {
        return !!src && src === mainSrc;
      }
      /* 教派图片同样可设主图：写教派行的 mainImage（URL） */
      function setMain(src) {
        if (!src) return;
        API.update('sect', item.id, { mainImage: src }).then(function (fresh) {
          item.mainImage = src;
          /* 深链进入时 item 是另取的副本，列表模型也要同步，重绘后才不会回到旧图 */
          items.forEach(function (it) { if (it.id === item.id) it.mainImage = src; });
          if (root) {
            var cardImg = root.querySelector('.sect-card[data-id="' + item.id + '"] .sect-card__img');
            if (cardImg) cardImg.src = src;
          }
          UI.toast('已设为主图');
          openDetail(fresh || item, null);
        });
      }
      UI.openDetail({
        title: item.name,
        pinyin: item.pinyin,
        entity: 'sect',
        mediaLabel: item.name,
        images: images,
        source: sourceEl || null,
        data: item,
        blocks: [
          {
            type: 'kvrow',
            items: [
              { label: '创派人', w: 88, links: UI.refLinks('person', item.founder ? [item.founder] : [], persons) },
              { label: '创派时间', value: item.eraText || (item.foundedYear ? item.foundedYear + '年' : ''), w: 64 },
              /* 祖寺可能不属于该教派寺庙列表，用全量寺庙解析名称 */
              { label: '教派祖寺', w: 72, links: UI.refLinks('temple', item.motherTemple ? [item.motherTemple] : [], temples) },
              { label: '寺庙数', value: sectCount(item, 'templeCount'), w: 48 },
              { label: '活佛数', value: sectCount(item, 'buddhaCount'), w: 48 }
            ]
          },
          (item.eraText && item.eraText !== compactYear(item.foundedYear)
            ? { type: 'text', label: '创派年代', value: item.eraText }
            : null),
          { type: 'text', label: '教派简介', value: item.intro || '—' },
          {
            type: 'gallery', label: '教派图片', empty: '暂无上传图片',
            items: own.map(function (src, i) {
              return {
                id: 'image|' + src, name: '图片 ' + (i + 1), img: src,
                isMain: isMainSrc(src), onSetMain: true
              };
            })
          },
          {
            type: 'gallery', label: '关联寺庙',
            items: sectTemples.map(function (t) {
              /* 主图（自有图或关联壁画）优先；没有主图取第一个关联壁画；都没有用占位图 */
              var fb = templeFallback[t.id];
              return { id: t.id, name: t.name, img: UI.cardImage(t, fb && fb.thumb) };
            })
          }
        ],
        actions: actionsFor(item),
        /* 详情首图上的「设为主图」 */
        heroMainOf: function (src) {
          if (!src || own.indexOf(src) < 0) return null;
          return { isMain: isMainSrc(src), onSet: function () { setMain(src); } };
        },
        onThumb: function (id) {
          if (id.indexOf('image|') === 0) return;
          var t = sectTemples.filter(function (x) { return x.id === id; })[0];
          /* 走统一跳转：切到寺庙 tab，深链 tab 与实体保持一致 */
          if (t) UI.openRelated('temple', t.id);
        },
        onSetMain: function (ref) {
          if (ref.indexOf('image|') === 0) setMain(ref.slice(6));
        }
      });
    });
  }

  window.Tabs = window.Tabs || {};
  window.Tabs.sect = {
    init: function (el) { root = el; },
    render: render,
    enter: function () {},
    leave: function () {},
    create: create,
    openDetail: openDetail
  };
})();