/* =============================================================================
 * 观·藏密壁画 — UI 基础库
 * 详情浮层（图片从卡片位置 morph 到左侧）、录入/编辑弹窗、删除确认、空状态
 * ========================================================================== */

(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function icon(id, cls) {
    return '<svg class="ico ' + (cls || '') + '" aria-hidden="true"><use href="#' + id + '"></use></svg>';
  }
  function dash(v) { return (v === 0 || v) && String(v).trim() !== '' ? esc(v) : '—'; }
  function year(v) { return (v === 0 || v) ? esc(v) + ' 年' : '—'; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function raf(fn) { return requestAnimationFrame(function () { requestAnimationFrame(fn); }); }

  /* ------------------------- 缩略图完整名称提示 ------------------------- */
  var thumbTip = null;
  function hideThumbTip() {
    if (thumbTip) thumbTip.classList.remove('is-show');
  }
  function showThumbTip(anchor, text) {
    if (!text) return;
    if (!thumbTip) {
      thumbTip = el('div', 'd-tip');
      document.body.appendChild(thumbTip);
    }
    thumbTip.textContent = text;
    thumbTip.classList.add('is-show');
    var r = anchor.getBoundingClientRect();
    var tw = thumbTip.offsetWidth;
    var th = thumbTip.offsetHeight;
    var x = Math.min(Math.max(12, r.left + r.width / 2 - tw / 2), window.innerWidth - tw - 12);
    var y = r.top - th - 10;
    if (y < 12) y = r.bottom + 10;
    thumbTip.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
  }

  /* ------------------------------- toast ------------------------------- */
  var toastTimer = null;
  function toast(msg, ms) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('is-show'); }, ms || 2400);
  }

  /* ----------------------------- empty state ---------------------------- */
  function emptyState(host, opts) {
    var node = el('div', 'state');
    node.innerHTML =
      '<h3 class="state__title">' + esc(opts.title || '暂无数据') + '</h3>' +
      (opts.text ? '<p class="state__text">' + esc(opts.text) + '</p>' : '') +
      (opts.hint ? '<p class="state__hint">' + esc(opts.hint) + '</p>' : '');
    if (opts.contact) {
      var textNode = node.querySelector('.state__text');
      if (textNode) {
        var contact = el('span', 'state__contact');
        contact.appendChild(document.createTextNode('合作与建议：'));
        var mail = document.createElement('a');
        mail.className = 'state__mail';
        mail.href = 'mailto:1103605705@qq.com';
        mail.textContent = '1103605705@qq.com';
        contact.appendChild(mail);
        textNode.appendChild(contact);
      }
    }
    if (opts.actionLabel) {
      var lead = opts.actionIcon === false ? '' : icon('i-add', 'ico--16');
      var btn = el('button', 'btn-glass', lead + '<span>' + esc(opts.actionLabel) + '</span>');
      btn.type = 'button';
      btn.addEventListener('click', opts.onAction);
      node.appendChild(btn);
    }
    host.appendChild(node);
    return node;
  }

  /* ---------------------------- image helpers --------------------------- */
  var PLACEHOLDER = 'assets/design/placeholder.jpg';

  function firstImage(item) {
    return (item && item.images && item.images[0]) || (item && item.image) || '';
  }
  /* 卡片用缩略图；主图（无论来自自有图片还是关联壁画）优先，无图时退兜底图 */
  function cardImage(item, fallback) {
    return (item && (item.mainImage || item.thumb || firstImage(item))) || fallback || PLACEHOLDER;
  }
  /* 卡片图走 OSS 实时缩放，避免下发原图；只对本站 OSS 资源追加参数，其他 URL 原样返回 */
  function thumbSrc(url, w) {
    if (!url || typeof url !== 'string' || url.indexOf('data:') === 0) return url;
    var base = (window.MURAL_CONFIG && window.MURAL_CONFIG.assetBase) || '';
    if (!base) return url;
    var host = base.replace(/^https?:\/\//, '').split('/')[0];
    if (url.indexOf('https://' + host) !== 0 && url.indexOf('http://' + host) !== 0) return url;
    return url + (url.indexOf('?') >= 0 ? '&' : '?') + 'x-oss-process=image/resize,w_' + (w || 720) + '/interlace,1/quality,q_70';
  }
  function detailImages(item) {
    var list = (item && item.images) || [];
    return list.filter(Boolean);
  }
  /* 同一幅壁画的大图与缩略图视为同一张：按 M 编号归并，避免详情出现相邻重复图 */
  function muralPhotoKey(src) {
    var m = String(src || '').match(/\/(M\d+)\./);
    return m ? m[1] : String(src || '');
  }
  /* 关联壁画带出的全部图片（同一幅只保留一张，不含占位图） */
  function muralsImages(murals) {
    var out = [];
    var seen = {};
    function push(src) {
      if (!src) return;
      var k = muralPhotoKey(src);
      if (seen[k]) return;
      seen[k] = 1;
      out.push(src);
    }
    (murals || []).forEach(function (m) {
      (m.images || []).forEach(push);
      if (m.thumb) push(m.thumb);
    });
    return out;
  }
  function keyIn(list, src) {
    var k = muralPhotoKey(src);
    return list.filter(function (s) { return muralPhotoKey(s) === k; })[0] || '';
  }
  /* 实体自有图片：剔除关联壁画带的图（按同一幅归并），旧版设主图曾把壁画图片写进实体 images */
  function ownImages(item, murals) {
    var fromMural = {};
    muralsImages(murals).forEach(function (s) { fromMural[muralPhotoKey(s)] = 1; });
    return detailImages(item).filter(function (s) { return !fromMural[muralPhotoKey(s)]; });
  }
  /* 详情左侧图序：主图置顶 → 自有图片 → 关联壁画图片（同一幅只留一张） */
  function galleryImages(item, own, muralImgs, legacyMain) {
    var all = own.concat(muralImgs);
    /* mainImage / 旧主图多为缩略图 URL，按 M 编号匹配到列表里的代表图，避免“主图不在列表”被丢弃 */
    var main = item && item.mainImage ? keyIn(all, item.mainImage) : '';
    /* 更早版本「设为主图」只写 thumb（部分寺庙/人物），卡片一直按 thumb 显示；
       详情也认它，否则卡片与详情会各取一张不同的图 */
    if (!main && item && item.thumb) main = keyIn(all, item.thumb);
    /* 旧数据把壁画图写进了实体 images：只在它确实是自有图时才当作主图，保证默认先展示自有图 */
    if (!main && legacyMain) main = keyIn(own, legacyMain);
    var out = [];
    var seen = {};
    function push(src) {
      if (!src) return;
      var k = muralPhotoKey(src);
      if (seen[k]) return;
      seen[k] = 1;
      out.push(src);
    }
    if (main) push(main);
    own.forEach(push);
    muralImgs.forEach(push);
    return { images: out, main: out[0] || '' };
  }
  function hasRealImage(item) {
    var src = firstImage(item);
    return !!src && src.indexOf('placeholder') < 0;
  }

  /* ========================== 可搜索下拉（统一） ==========================
   * 320×344 · 搜索框 40 · 选项行 40 · 圆角 12 · #1A1A1A + 1px #333
   * ====================================================================== */

  var curPop = null;
  var curAnchor = null;
  var curOpts = null;

  function closeDropdown() {
    if (!curPop) return false;
    var pop = curPop;
    var opts = curOpts;
    curPop = null;
    curAnchor = null;
    curOpts = null;
    pop.classList.remove('is-open');
    setTimeout(function () {
      if (pop.parentNode) pop.parentNode.removeChild(pop);
    }, 180);
    if (opts && opts.onClose) opts.onClose();
    return true;
  }

  function norm(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, '');
  }

  function openDropdown(opts) {
    var anchor = opts.anchor;
    if (!anchor) return;
    if (curPop && curAnchor === anchor) { closeDropdown(); return; }
    closeDropdown();

    var options = opts.options || [];
    var value = opts.value == null ? '' : String(opts.value);
    var pop = el('div', 'sel-pop');
    pop.style.width = (opts.width || 320) + 'px';
    pop.innerHTML =
      '<div class="sel-pop__search"><input class="sel-pop__input" type="text" placeholder="' +
        esc(opts.placeholder || '请输入') + '" autocomplete="off" spellcheck="false">' +
      '</div>' +
      '<div class="sel-pop__list" role="listbox"></div>';
    document.body.appendChild(pop);
    curPop = pop;
    curAnchor = anchor;
    curOpts = opts;

    /* 触摸点开下拉时，系统在 touchend 后补发的合成 click 会落到刚出现的浮层上：
       落进选项区等于替用户选了一项并关闭，落进搜索框则直接聚焦拉起键盘。
       只放行「浮层内先有 pointerdown/touchstart」的真实点击 */
    var openedAt = Date.now();
    var popPressed = false;
    pop.addEventListener('pointerdown', function () { popPressed = true; }, true);
    pop.addEventListener('touchstart', function () { popPressed = true; }, true);
    /* 合成 mousedown 还会把焦点抢到选项按钮上，同样丢弃 */
    pop.addEventListener('mousedown', function (e) {
      if (!popPressed && e.detail > 0 && Date.now() - openedAt < 800) e.preventDefault();
    }, true);
    pop.addEventListener('click', function (e) {
      var ghost = !popPressed && e.detail > 0 && Date.now() - openedAt < 800;
      popPressed = false;
      if (ghost) { e.stopPropagation(); e.preventDefault(); }
    }, true);

    var input = pop.querySelector('.sel-pop__input');
    var list = pop.querySelector('.sel-pop__list');
    var filtered = options.slice();
    var active = -1;

    function paint() {
      list.innerHTML = filtered.length ? filtered.map(function (o, i) {
        var cls = 'sel-pop__opt' + (String(o.id) === value ? ' is-active' : '') + (i === active ? ' is-cursor' : '');
        var count = o.count == null ? '' : '<span class="sel-pop__count">' + esc(o.count) + '</span>';
        return '<button type="button" class="' + cls + '" data-i="' + i + '" role="option">' +
          '<span class="sel-pop__label">' + esc(o.label) + '</span>' + count + '</button>';
      }).join('') : '<div class="sel-pop__empty">无匹配结果</div>';
    }

    function choose(o) {
      if (!o) return;
      value = String(o.id);
      if (opts.onChange) opts.onChange(o.id, o);
      closeDropdown();
    }

    function filter() {
      var q = norm(input.value);
      filtered = !q ? options.slice() : options.filter(function (o) {
        return norm(o.label).indexOf(q) >= 0 || norm(o.group).indexOf(q) >= 0;
      });
      active = filtered.length ? 0 : -1;
      paint();
      var first = list.querySelector('.sel-pop__opt');
      if (first) first.scrollIntoView({ block: 'nearest' });
    }

    filter();

    input.addEventListener('input', filter);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); closeDropdown(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!filtered.length) return;
        active = active < 0 ? 0 : (active + (e.key === 'ArrowDown' ? 1 : -1) + filtered.length) % filtered.length;
        paint();
        var cur = list.querySelector('.is-cursor');
        if (cur) cur.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        choose(filtered[active < 0 ? 0 : active]);
      }
    });

    list.addEventListener('click', function (e) {
      var btn = e.target.closest('.sel-pop__opt');
      if (btn) choose(filtered[+btn.dataset.i]);
    });
    list.addEventListener('mousemove', function (e) {
      var btn = e.target.closest('.sel-pop__opt');
      if (!btn) return;
      var i = +btn.dataset.i;
      if (i === active) return;
      active = i;
      $$('.sel-pop__opt', list).forEach(function (n, idx) { n.classList.toggle('is-cursor', idx === i); });
    });

    placeDropdown();

    raf(function () { pop.classList.add('is-open'); });
    /* 触屏/小屏不自动聚焦搜索框：由用户自己点输入框，键盘弹出时浮层会跟着重排 */
    var finePointer = !window.matchMedia || window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    if (finePointer) setTimeout(function () { input.focus({ preventScroll: true }); }, 0);
  }

  /* 浮层贴住当前可视区。软键盘弹出时只有 visualViewport 会缩小（innerHeight 不变），
     所以绝不能收起浮层——收起后搜索框消失、没法输入；只重排位置并压缩列表高度，
     保证输入框始终在键盘上方可见 */
  function placeDropdown() {
    if (!curPop || !curAnchor) return;
    var pop = curPop;
    var search = pop.querySelector('.sel-pop__search');
    var list = pop.querySelector('.sel-pop__list');
    var vv = window.visualViewport;
    var vx = vv ? vv.offsetLeft : 0;
    var vy = vv ? vv.offsetTop : 0;
    var vw = vv ? vv.width : window.innerWidth;
    var vh = vv ? vv.height : window.innerHeight;
    var pad = 12;
    var gap = 8;
    var w = pop.offsetWidth;
    var r = curAnchor.getBoundingClientRect();

    /* 列表按 280 上限量自然高度：pop 上下内边距 8+8，搜索框与列表间距 8 */
    list.style.maxHeight = '';
    var searchH = search.offsetHeight;
    var listH = Math.min(280, list.scrollHeight);
    var fullH = searchH + gap + listH + 16;

    var left = clamp(r.left, vx + pad, Math.max(vx + pad, vx + vw - w - pad));
    var vTop = vy + pad;
    var vBottom = vy + vh - pad;
    var below = vBottom - (r.bottom + gap);
    var above = (r.top - gap) - vTop;
    var top;
    var room;
    if (below >= fullH || below >= above) {
      top = r.bottom + gap;
      room = Math.max(0, below);
    } else {
      room = Math.min(above, fullH);
      top = r.top - gap - room;
    }
    if (r.top >= vBottom || r.bottom <= vTop) {
      /* 锚点被键盘/视口盖住时浮层贴住可视区底部，输入框始终露在键盘上方 */
      top = Math.max(vTop, vBottom - fullH);
    }
    if (top < vTop) { top = vTop; room = vBottom - top; }
    else room = Math.min(room, vBottom - top);
    if (room < fullH) {
      var listMax = Math.max(80, room - searchH - gap - 16);
      if (listMax < listH) list.style.maxHeight = listMax + 'px';
    }

    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }

  function typingInDropdown() {
    return !!(curPop && document.activeElement && document.activeElement.tagName === 'INPUT' &&
      curPop.contains(document.activeElement));
  }

  if (window.visualViewport) {
    var onViewportChange = function () { if (curPop) placeDropdown(); };
    window.visualViewport.addEventListener('resize', onViewportChange);
    window.visualViewport.addEventListener('scroll', onViewportChange);
  }

  document.addEventListener('pointerdown', function (e) {
    if (!curPop) return;
    if (curPop.contains(e.target)) return;
    if (curAnchor && curAnchor.contains(e.target)) return;
    closeDropdown();
  }, true);

  document.addEventListener('scroll', function (e) {
    if (!curPop) return;
    if (curPop.contains(e.target)) return;
    /* 键盘顶起页面带来的滚动不应关掉浮层，正在输入时只跟随重排 */
    if (typingInDropdown()) { placeDropdown(); return; }
    closeDropdown();
  }, true);

  window.addEventListener('resize', function () {
    /* Android 键盘会直接改变窗口高度：输入中只重排，别关 */
    if (curPop && typingInDropdown()) placeDropdown();
    else closeDropdown();
    if (detail.open) {
      markKvRows($('#detailScroll'));
      /* 容器比例变了，封面焦点要重算 object-position */
      var img = $('#detailHero');
      var f = detailFocus(mediaSrc());
      if (img && f) img.style.objectPosition = focusPos(f, heroAspect(img));
      layoutGalleries($('#detail'));
    }
    var prof = $('#profile');
    if (prof && prof.getAttribute('aria-hidden') === 'false') layoutGalleries(prof);
  });

  /* ============================== DETAIL =============================== */

  var detail = {
    open: false,
    source: null,
    entity: '',
    images: [],
    index: 0,
    pager: true,
    labels: null,
    mediaLabel: '',
    data: null,
    onClose: null,
    heroMainOf: null,
    onPinned: null,
    turntable: '',
    favImg: '',
    closedAt: 0,
    /* 详情栈：详情里点关联实体进到下一个详情时压栈，关闭逐层退回「从哪点进来的」 */
    stack: [],
    lastOpts: null,
    lastTab: ''
  };
  var skipStackPush = false;

  /* 收藏按钮只对「人物 / 壁画」实体出现；记录当前详情实体供按钮读写 */
  var favCtx = null;
  function syncFavBtn() {
    var btn = $('#detailFav');
    if (!btn) return;
    var on = !!(favCtx && window.MuralFav);
    btn.hidden = !on;
    if (!on) return;
    var active = window.MuralFav.has(favCtx.entity, favCtx.id);
    btn.classList.toggle('is-on', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.querySelector('span').textContent = active ? '已收藏' : '收藏';
    var use = btn.querySelector('use');
    if (use) use.setAttribute('href', active ? '#i-star-fill' : '#i-star');
  }
  function updateFavCtx(src) {
    favCtx = detail.entity && detail.data && detail.data.id
      ? { entity: detail.entity, id: detail.data.id, name: detail.data.name || '', img: src || '' }
      : null;
    syncFavBtn();
  }

  function mediaSrc() {
    /* 详情按原比例完整展示，直接用原比例大图（方裁细节图仅供卡片缩略） */
    return detail.images[detail.index] || '';
  }

  /* --------------------- 封面焦点（管理员剪裁封面） ---------------------
   * 长图在卡片里只能露出一个窗口：记下正方形窗口的中心（0..1），
   * 卡片/详情首图用 object-position 把这块挪到正中，任何容器比例都成立。 */
  /* 封面焦点记的是「当时那张图」的裁切；换图/删图后旧焦点必须失效，
     否则卡片会一直按旧图取图（详情已是新图，卡片却还是老图） */
  function focusSrcKey(src) {
    var m = String(src || '').match(/\/(M\d+)\./);
    return m ? m[1] : '';
  }
  function focusOnImages(f, item) {
    var key = focusSrcKey(f.src);
    var srcs = [].concat(item.images || [], item.mainImage || '', item.thumb || '');
    return srcs.some(function (src) {
      return src === f.src || (key && focusSrcKey(src) === key);
    });
  }
  function coverFocusOf(item) {
    var f = item && item.coverFocus;
    if (!f || f.v !== 1 || !f.src) return null;
    return focusOnImages(f, item) ? f : null;
  }
  /* 封面焦点卡片取图：方形窗口只截取长图的一小段宽度，按原图宽高比放大请求宽度，
     否则 480 缩略图裁出来只剩一两百像素，高分屏上明显发糊 */
  function coverSrc(f, boxW) {
    var ar = f && +f.ar > 0 ? +f.ar : 1;
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    var need = Math.round((boxW || 144) * dpr * ar);
    return thumbSrc(f && f.src, Math.max(480, Math.min(2048, need)));
  }
  /* 一张图可能被人物/寺庙/事件等引用：按壁画图名找回该壁画的封面焦点 */
  function coverFocusOfUrl(src) {
    if (!src) return null;
    return window.MuralAPI && window.MuralAPI.coverFocusOf ? window.MuralAPI.coverFocusOf(src) : null;
  }
  /* 卡片取图统一入口：命中壁画封面焦点就返回放大后的取图 URL + object-position，否则原样返回 */
  function focusImage(src, boxW, aspect) {
    var f = coverFocusOfUrl(src);
    if (!f) return { src: src, pos: '' };
    return { src: coverSrc(f, boxW), pos: focusPos(f, aspect) };
  }
  /* aspect = 容器宽/高；返回 object-position 的两个百分比 */
  function focusPos(f, aspect) {
    var ar = f && +f.ar > 0 ? +f.ar : 1;
    aspect = aspect > 0 ? aspect : 1;
    var vw, vh;
    if (ar >= aspect) { vw = aspect / ar; vh = 1; } else { vw = 1; vh = ar / aspect; }
    function p(c, v) {
      if (v >= 1) return 50;
      var x = ((isFinite(c) ? c : .5) - v / 2) / (1 - v);
      return (x < 0 ? 0 : x > 1 ? 1 : x) * 100;
    }
    return p(f.x, vw).toFixed(2) + '% ' + p(f.y, vh).toFixed(2) + '%';
  }
  function detailFocus(src) {
    if (!src) return null;
    if (detail.entity === 'mural' && detail.data) {
      /* 本幅壁画：优先用卡片上记录的焦点源；大图/缩略图变体再按图名匹配 */
      var f = coverFocusOf(detail.data);
      if (f && f.src === src) return f;
    }
    /* 其他实体（或变体图）引用的是壁画图：按图名沿用该壁画的封面裁切 */
    return coverFocusOfUrl(src);
  }
  function heroAspect(img) {
    var clip = img && img.parentNode;
    return clip && clip.clientHeight ? clip.clientWidth / clip.clientHeight : 1;
  }

  /* 大图常要等待（卡片缩略图占满连接时更慢）：先用已缓存的缩略图占位，大图就绪再无缝替换，避免左图空白 */
  var heroFullLoaded = {};
  var heroSwapToken = 0;
  /* 首图与卡片同源同裁切：都用方裁图（detail）cover 到卡片比例，放大层才用原比例大图（large） */
  function heroDisplaySrc(src) {
    return /\/murals\/large\/[^/]+$/.test(src) ? src.replace('/murals/large/', '/murals/detail/') : src;
  }
  function heroThumbOf(src) {
    return /\/murals\/(?:large|detail)\/[^/]+$/.test(src) ? src.replace(/\/murals\/(?:large|detail)\//, '/murals/thumb/') : '';
  }
  function paintHeroSrc(img, src) {
    var token = ++heroSwapToken;
    var disp = heroDisplaySrc(src);
    if (heroFullLoaded[disp]) { img.src = disp; return; }
    var thumb = heroThumbOf(src);
    if (!thumb) { img.src = disp; return; }
    img.src = thumb;
    var pre = new Image();
    pre.onload = function () {
      heroFullLoaded[disp] = 1;
      if (token === heroSwapToken && heroDisplaySrc(mediaSrc()) === disp) img.src = disp;
    };
    pre.src = disp;
  }
  /* 打开详情时先进入 is-hero-pending（隐藏图片操作按钮），等首图真正可显示再一起露面；
     带 morph 的入场还要等幽灵图落位，按钮不会先出现在黑底上 */
  var heroReadyToken = 0;
  function watchHeroReady(img) {
    var node = $('#detail');
    if (!img || !node) return;
    var token = ++heroReadyToken;
    function done() {
      if (token !== heroReadyToken) return;
      img.removeEventListener('load', done);
      img.removeEventListener('error', done);
      node.classList.remove('is-hero-pending');
    }
    img.addEventListener('load', done);
    img.addEventListener('error', done);
    if (img.complete && img.naturalWidth) done();
  }

  /* ------------------------- 人物 3D 视频转台 ------------------------- */
  /* 360° 环绕视频当转台用：拖动距离换角度，角度按比例映射到 currentTime；
   * 双指/滚轮缩放、双击（含快速双击触摸）复位。 */
  var tt = {
    video: null, url: '', dur: 0, angle: 0, vel: 0, target: 0, scale: 1, tx: 0, ty: 0,
    raf: 0, seekRaf: 0, drag: null, pinch: null, pointers: {}, bound: false, lastTap: null,
    blobUrl: '', blobTried: false, framed: false
  };

  function ttActive() { return !!(detail.open && detail.turntable); }
  function ttNorm(a) { a = a % 360; return a < 0 ? a + 360 : a; }

  /* 转台正面帧：视频同目录的 -poster.jpg，卡片与详情占位共用这一张 */
  function ttPosterOf(url) {
    return String(url || '').replace(/\.(mp4|webm|m4v|mov)(\?.*)?$/i, '-poster.jpg');
  }
  /* 视频真正解码出一帧后再撤掉 poster 占位；之前一直保留，避免预览图消失后黑场 */
  function ttFrameReady() {
    tt.framed = true;
    var p = $('#detailHero3dPoster');
    if (p) p.classList.add('is-hidden');
  }

  /* 视频 seek 是异步的：同一帧内只保留最新目标时间，避免拖动时排队丢帧 */
  function ttPump() {
    tt.seekRaf = 0;
    var v = tt.video;
    if (!v || !tt.dur) return;
    if (v.seeking) { tt.seekRaf = requestAnimationFrame(ttPump); return; }
    if (Math.abs(v.currentTime - tt.target) > 0.02) {
      try { v.currentTime = tt.target; } catch (e) {}
    }
  }
  function ttSeek() {
    var v = tt.video;
    if (!v || !tt.dur) return;
    var t = ttNorm(tt.angle) / 360 * tt.dur;
    var max = Math.max(0, tt.dur - 0.04);
    tt.target = t > max ? max : t;
    if (!tt.seekRaf) tt.seekRaf = requestAnimationFrame(ttPump);
  }
  function ttPaintScale() {
    if (!tt.video) return;
    var on = tt.scale > 1.001;
    tt.video.style.transform = on
      ? 'translate3d(' + tt.tx + 'px,' + tt.ty + 'px,0) scale(' + tt.scale + ')'
      : '';
    /* 缩放时解除首图框裁切：放大后的画面以整个媒体区为容器（见 overlay.css） */
    var node = document.getElementById('detail');
    if (node) node.classList.toggle('is-tt-zoom', on);
  }
  /* 平移边界按媒体区（手机为上方图片区）计算，不按 540×720 预览框 */
  function ttClampPan() {
    if (tt.scale <= 1.001) { tt.tx = 0; tt.ty = 0; return; }
    var clip = document.querySelector('#detailMedia .detail__hero-clip');
    var media = document.getElementById('detailMedia');
    if (!clip || !media) return;
    var mx = Math.max(0, (clip.offsetWidth * tt.scale - media.clientWidth) / 2);
    var my = Math.max(0, (clip.offsetHeight * tt.scale - media.clientHeight) / 2);
    tt.tx = clamp(tt.tx, -mx, mx);
    tt.ty = clamp(tt.ty, -my, my);
  }
  function ttStopInertia() {
    if (tt.raf) cancelAnimationFrame(tt.raf);
    tt.raf = 0;
  }
  /* 惯性按时间衰减（vel 单位 °/ms），避免一帧像素速度被放大成整圈狂转 */
  function ttInertia() {
    ttStopInertia();
    var last = performance.now();
    function step(now) {
      if (!ttActive()) { tt.raf = 0; return; }
      var dt = Math.min(48, Math.max(8, now - last));
      last = now;
      tt.angle = ttNorm(tt.angle + tt.vel * dt);
      tt.vel *= Math.exp(-dt / 110);
      ttSeek();
      if (Math.abs(tt.vel) < 0.02) { tt.vel = 0; tt.raf = 0; }
      else tt.raf = requestAnimationFrame(step);
    }
    tt.raf = requestAnimationFrame(step);
  }
  function ttReset() {
    ttStopInertia();
    tt.vel = 0;
    tt.scale = 1;
    tt.tx = 0;
    tt.ty = 0;
    ttPaintScale();
    var from = ttNorm(tt.angle);
    if (from > 180) from -= 360;
    if (Math.abs(from) < 0.5) { tt.angle = 0; ttSeek(); return; }
    var t0 = performance.now();
    function anim(now) {
      var k = Math.min(1, (now - t0) / 320);
      var e = 1 - Math.pow(1 - k, 3);
      tt.angle = from * (1 - e);
      ttSeek();
      if (k < 1) requestAnimationFrame(anim);
    }
    requestAnimationFrame(anim);
  }
  /* 有的静态服务器不支持 Range，视频 seekable 为空、currentTime 写不进去；
   * 这种情况整段拉成 Blob 再播，保证任何环境都能拖动转台。 */
  function ttCheckSeekable() {
    var v = tt.video;
    if (!v || !tt.dur || tt.blobTried) return;
    var end = v.seekable && v.seekable.length ? v.seekable.end(v.seekable.length - 1) : 0;
    if (end > 0.5) return;
    tt.blobTried = true;
    var url = tt.url;
    fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    }).then(function (blob) {
      if (tt.url !== url) return;
      if (tt.blobUrl) { try { URL.revokeObjectURL(tt.blobUrl); } catch (e) {} }
      tt.blobUrl = URL.createObjectURL(blob);
      var keep = tt.angle;
      v.src = tt.blobUrl;
      v.addEventListener('loadedmetadata', function once() {
        v.removeEventListener('loadedmetadata', once);
        tt.dur = isFinite(v.duration) ? v.duration : 0;
        tt.angle = keep;
        ttSeek();
      });
      try { v.load(); } catch (e) {}
    }).catch(function () {});
  }

  function ttSetSource(url) {
    var v = document.getElementById('detailHero3d');
    if (!v) return;
    tt.video = v;
    var psrc = ttPosterOf(url);
    var hasPoster = !!url && psrc !== url;
    if (tt.url !== url) {
      tt.url = url;
      tt.dur = 0;
      tt.blobTried = false;
      tt.framed = false;
      if (tt.blobUrl) { try { URL.revokeObjectURL(tt.blobUrl); } catch (e) {} tt.blobUrl = ''; }
      v.src = url;
      try { v.load(); } catch (e) {}
    }
    var poster = $('#detailHero3dPoster');
    if (poster) {
      if (hasPoster) {
        if (poster.getAttribute('src') !== psrc) poster.src = psrc;
        poster.classList.remove('is-none');
      } else {
        poster.removeAttribute('src');
        poster.classList.add('is-none');
      }
      /* 同一视频二次打开：帧已经在 currentTime=0，直接撤占位 */
      if (v.readyState >= 2 && v.videoWidth && Math.abs(v.currentTime) < 0.05) tt.framed = true;
      poster.classList.toggle('is-hidden', !hasPoster || tt.framed);
    }
    tt.angle = 0;
    tt.vel = 0;
    tt.scale = 1;
    tt.tx = 0;
    tt.ty = 0;
    tt.pointers = {};
    tt.drag = null;
    tt.pinch = null;
    tt.lastTap = null;
    ttStopInertia();
    ttPaintScale();
    try { v.pause(); } catch (e) {}
    if (v.readyState >= 1 && isFinite(v.duration)) {
      tt.dur = v.duration || 0;
      ttSeek();
      ttCheckSeekable();
    }
  }

  function ttBind() {
    if (tt.bound) return;
    var clip = $('#detailMedia .detail__hero-clip');
    var v = document.getElementById('detailHero3d');
    if (!clip || !v) return;
    tt.bound = true;
    tt.video = v;

    v.addEventListener('loadedmetadata', function () {
      tt.dur = isFinite(v.duration) ? v.duration : 0;
      ttSeek();
      ttCheckSeekable();
    });
    /* 首帧解码 / seek 落帧后再撤 poster 占位（含 Blob 回退场景） */
    v.addEventListener('loadeddata', function () {
      if (ttActive() && tt.video === v) ttFrameReady();
    });
    v.addEventListener('seeked', function () {
      if (ttActive() && tt.video === v) ttFrameReady();
    });

    var poster = $('#detailHero3dPoster');
    if (poster) {
      poster.addEventListener('error', function () { poster.classList.add('is-none'); });
    }

    function twoDist() {
      var ids = Object.keys(tt.pointers);
      if (ids.length < 2) return 0;
      var a = tt.pointers[ids[0]], b = tt.pointers[ids[1]];
      var dx = a.x - b.x, dy = a.y - b.y;
      return Math.sqrt(dx * dx + dy * dy);
    }

    clip.addEventListener('pointerdown', function (e) {
      if (!ttActive()) return;
      ttStopInertia();
      tt.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (clip.setPointerCapture) { try { clip.setPointerCapture(e.pointerId); } catch (err) {} }
      var ids = Object.keys(tt.pointers);
      if (ids.length === 1) {
        tt.drag = { id: e.pointerId, x: e.clientX, t: performance.now(), vel: 0 };
      } else if (ids.length === 2) {
        tt.drag = null;
        /* 双指：以两指中点为缩放中心，同时记录平移起点，
           拖中点的两指平移也走同一套公式 */
        var a = tt.pointers[ids[0]], b = tt.pointers[ids[1]];
        var rect = clip.getBoundingClientRect();
        tt.pinch = {
          d0: twoDist(), s0: tt.scale, tx0: tt.tx, ty0: tt.ty,
          mx: (a.x + b.x) / 2 - rect.left - rect.width / 2,
          my: (a.y + b.y) / 2 - rect.top - rect.height / 2
        };
      }
      /* iOS 上暂停态视频需在手势内 play 一次才会缓冲，随即暂停 */
      if (v.readyState < 2) {
        try {
          var pr = v.play();
          if (pr && pr.then) pr.then(function () { v.pause(); ttSeek(); }, function () {});
        } catch (err) {}
      }
      if (e.pointerType === 'touch') e.preventDefault();
    });

    clip.addEventListener('pointermove', function (e) {
      if (!ttActive()) return;
      var p = tt.pointers[e.pointerId];
      if (!p) return;
      p.x = e.clientX;
      p.y = e.clientY;
      if (tt.pinch) {
        if (tt.pinch.d0 > 0) {
          var ids = Object.keys(tt.pointers);
          if (ids.length < 2) return;
          var a = tt.pointers[ids[0]], b = tt.pointers[ids[1]];
          var rect = clip.getBoundingClientRect();
          var mx = (a.x + b.x) / 2 - rect.left - rect.width / 2;
          var my = (a.y + b.y) / 2 - rect.top - rect.height / 2;
          var s2 = clamp(tt.pinch.s0 * twoDist() / tt.pinch.d0, 1, 3.5);
          /* 捏合起点下的图像点始终贴着两指中点：缩放 + 平移一体 */
          var px = (tt.pinch.mx - tt.pinch.tx0) / tt.pinch.s0;
          var py = (tt.pinch.my - tt.pinch.ty0) / tt.pinch.s0;
          tt.scale = s2;
          tt.tx = mx - px * s2;
          tt.ty = my - py * s2;
          ttClampPan();
          ttPaintScale();
        }
        return;
      }
      var d = tt.drag;
      if (!d || d.id !== e.pointerId) return;
      var now = performance.now();
      var dt = Math.max(8, now - (d.t || now));
      var dx = e.clientX - d.x;
      d.x = e.clientX;
      d.t = now;
      /* 向左拖 = 角度增大（物体向右转），与直接拨动转台一致 */
      var da = -dx * 0.5;
      tt.angle = ttNorm(tt.angle + da);
      d.vel = da / dt;
      ttSeek();
    });

    function ttEnd(e) {
      delete tt.pointers[e.pointerId];
      var ids = Object.keys(tt.pointers);
      if (ids.length < 2) tt.pinch = null;
      if (tt.drag && tt.drag.id === e.pointerId) {
        var v0 = tt.drag.vel;
        tt.drag = null;
        /* 甩动才继续滑行，普通慢拖松手即停 */
        tt.vel = Math.abs(v0) < 0.06 ? 0 : Math.max(-0.7, Math.min(0.7, v0));
        if (tt.vel) ttInertia();
      }
      if (ids.length === 1) {
        tt.drag = { id: +ids[0], x: tt.pointers[ids[0]].x, t: performance.now(), vel: 0 };
      }
      /* 触摸连续双击复位（iOS 不一定派发 dblclick） */
      if (e.pointerType === 'touch') {
        var now = performance.now();
        var lp = tt.lastTap;
        if (lp && now - lp.t < 320 && Math.abs(lp.x - e.clientX) < 24 && Math.abs(lp.y - e.clientY) < 24) {
          tt.lastTap = null;
          ttReset();
        } else {
          tt.lastTap = { t: now, x: e.clientX, y: e.clientY };
        }
      }
    }
    clip.addEventListener('pointerup', ttEnd);
    clip.addEventListener('pointercancel', function (e) {
      delete tt.pointers[e.pointerId];
      tt.drag = null;
      tt.pinch = null;
      tt.vel = 0;
    });

    clip.addEventListener('wheel', function (e) {
      if (!ttActive()) return;
      e.preventDefault();
      var s1 = tt.scale;
      var s2 = clamp(s1 * Math.exp(-e.deltaY * 0.0016), 1, 3.5);
      if (s2 === s1) return;
      /* 以光标为缩放中心，再按媒体区边界夹住平移 */
      var r = clip.getBoundingClientRect();
      var px = e.clientX - r.left - r.width / 2;
      var py = e.clientY - r.top - r.height / 2;
      tt.tx = px - (px - tt.tx) * (s2 / s1);
      tt.ty = py - (py - tt.ty) * (s2 / s1);
      tt.scale = s2;
      ttClampPan();
      ttPaintScale();
    }, { passive: false });

    clip.addEventListener('dblclick', function (e) {
      if (!ttActive()) return;
      e.preventDefault();
      ttReset();
    });
  }

  function paintHero() {
    var src = mediaSrc();
    var img = $('#detailHero');
    var empty = $('#detailHeroEmpty');
    /* 图片名跟随当前页：人物/事件的多图按各自对应的壁画名展示 */
    var label = (detail.labels && detail.labels[detail.index]) || detail.mediaLabel || '';
    if (detail.turntable) {
      /* 3D 转台只有一屏：隐藏静态图，提示行 + 1/1 分页（按设计稿 86:4216） */
      img.removeAttribute('src');
      img.style.visibility = 'hidden';
      empty.style.display = 'none';
      $('#detailMediaTitle').textContent = '';
      ttSetSource(detail.turntable);
      $('#pagerCur').textContent = '1';
      $('#pagerTotal').textContent = '1';
      $('#detailPager').style.visibility = detail.pager === false ? 'hidden' : 'visible';
      var ttBtn = $('#detailHeroMain');
      if (ttBtn) ttBtn.hidden = true;
      var ttCrop = $('#detailCrop');
      if (ttCrop) ttCrop.hidden = true;
      var ttPin = $('#detailPin');
      if (ttPin) ttPin.hidden = true;
      updateFavCtx(detail.favImg || src);
      return;
    }
    $('#detailMediaTitle').textContent = label;
    var focus = detailFocus(src);
    if (src) {
      if (focus) {
        /* 剪过封面的图用原图 + 焦点偏移；不再换方裁图，否则选中的区域会被裁掉 */
        img.style.objectPosition = focusPos(focus, heroAspect(img));
        img.src = focus.src;
      } else {
        img.style.objectPosition = '';
        paintHeroSrc(img, src);
      }
      img.style.visibility = 'visible';
      empty.style.display = 'none';
    } else {
      img.removeAttribute('src');
      img.style.objectPosition = '';
      img.style.visibility = 'hidden';
      empty.style.display = 'flex';
    }
    /* 封面剪裁只针对壁画首图，仅管理员可见 */
    var cropBtn = $('#detailCrop');
    if (cropBtn) {
      cropBtn.hidden = !(canEdit() && src && detail.index === 0 &&
        detail.data && detail.entity === 'mural');
    }
    $('#pagerCur').textContent = detail.images.length ? detail.index + 1 : 0;
    $('#pagerTotal').textContent = detail.images.length || 0;
    $('#detailPager').style.visibility = (detail.pager === false || !detail.images.length) ? 'hidden' : 'visible';
    /* 首图上的设主图按钮：跟随当前页判断是否已在主图位 */
    var mainBtn = $('#detailHeroMain');
    if (mainBtn) {
      var cfg = detail.heroMainOf && src ? detail.heroMainOf(src) : null;
      mainBtn.hidden = !cfg;
      if (cfg) {
        mainBtn.disabled = !!cfg.isMain;
        mainBtn.textContent = cfg.isMain ? '当前主图' : '设为主图';
      }
    }
    updateFavCtx(detail.favImg || src);
    paintPinBtn();
  }

  /* 置顶按钮只给管理员看：普通用户既没有按钮，列表上也没有任何置顶标记 */
  function paintPinBtn() {
    var btn = $('#detailPin');
    if (!btn) return;
    var show = canEdit() && detail.entity === 'mural' && !!detail.data;
    btn.hidden = !show;
    if (!show) return;
    var pinned = !!detail.data.pinned;
    btn.textContent = pinned ? '取消置顶' : '置顶';
    btn.setAttribute('aria-pressed', pinned ? 'true' : 'false');
    btn.classList.toggle('is-on', pinned);
  }

  function swapHero(dir) {
    var img = $('#detailHero');
    if (!img.getAttribute('src')) return;
    closeHeroZoom();
    img.classList.add(dir > 0 ? 'swap-out-left' : 'swap-out-right');
    setTimeout(function () {
      detail.index = (detail.index + dir + detail.images.length) % detail.images.length;
      paintHero();
      img.classList.remove('swap-out-left', 'swap-out-right');
      img.classList.add(dir > 0 ? 'swap-in-right' : 'swap-in-left');
      setTimeout(function () { img.classList.remove('swap-in-right', 'swap-in-left'); }, 380);
    }, 180);
  }

  var MORPH_EASE = 'cubic-bezier(.22,.61,.36,1)';

  /* ------------------------- 左侧图像全区域放大 ------------------------- */
  var heroZoom = { el: null, img: null, open: false, s: 1, tx: 0, ty: 0, w: 0, h: 0, drag: null, touched: false, pointers: {}, pinch: null };

  function applyHeroZoom() {
    var z = heroZoom;
    z.img.style.transform = 'translate3d(' + z.tx + 'px,' + z.ty + 'px,0) scale(' + z.s + ')';
  }

  function clampHeroZoom() {
    var z = heroZoom;
    var ov = z.el;
    var mx = Math.max(0, (z.w * z.s - ov.clientWidth) / 2);
    var my = Math.max(0, (z.h * z.s - ov.clientHeight) / 2);
    z.tx = clamp(z.tx, -mx, mx);
    z.ty = clamp(z.ty, -my, my);
  }

  /* 双指：距离决定缩放倍率，中点决定缩放中心/平移（手机端放大层） */
  function heroZoomSpan() {
    var z = heroZoom;
    var ids = Object.keys(z.pointers);
    var a = z.pointers[ids[0]], b = z.pointers[ids[1]];
    var dx = a.x - b.x, dy = a.y - b.y;
    return { d: Math.max(1, Math.sqrt(dx * dx + dy * dy)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function fitHeroZoom() {
    var z = heroZoom;
    var ov = z.el;
    var img = z.img;
    var nw = img.naturalWidth;
    var nh = img.naturalHeight;
    if (!nw || !nh) return;
    var ratio = nw / nh;
    var pad = 56;
    var w = Math.min(ov.clientWidth - pad, (ov.clientHeight - pad) * ratio);
    if (!(w > 0)) return;
    z.w = w;
    z.h = w / ratio;
    img.style.width = Math.round(z.w) + 'px';
    img.style.height = Math.round(z.h) + 'px';
    z.s = 1;
    z.tx = 0;
    z.ty = 0;
    applyHeroZoom();
  }

  function openHeroZoom() {
    var hero = $('#detailHero');
    /* 优先取当前页的原比例大图，避免占位缩略图未替换时放大层也跟着变糊 */
    var src = mediaSrc() || (hero && (hero.currentSrc || hero.getAttribute('src')));
    if (!src) return;
    var z = ensureHeroZoom();
    z.img.src = src;
    z.open = true;
    z.touched = false;
    z.el.classList.add('is-open');
    z.el.setAttribute('aria-hidden', 'false');
    if (z.img.complete && z.img.naturalWidth) fitHeroZoom();
    else z.img.onload = function () {
      z.img.onload = null;
      if (z.open && !z.touched) fitHeroZoom();
    };
  }

  function closeHeroZoom() {
    var z = heroZoom;
    if (!z.el || !z.open) return;
    z.open = false;
    z.drag = null;
    z.pinch = null;
    z.pointers = {};
    /* 记录关闭时刻：触摸抬起后系统补发的合成 click 会落到放大层下面的首图，
       若不拦住会把刚关掉的放大层立刻又打开 */
    z.closedAt = Date.now();
    z.el.classList.remove('is-open', 'is-panning');
    z.el.setAttribute('aria-hidden', 'true');
  }

  function ensureHeroZoom() {
    if (heroZoom.el) return heroZoom;
    var z = heroZoom;
    var ov = el('div', 'detail-zoom');
    ov.id = 'detailZoom';
    ov.setAttribute('aria-hidden', 'true');
    var img = el('img', 'detail-zoom__img');
    img.alt = '';
    img.draggable = false;
    var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    var hint = el('span', 'detail-zoom__hint',
      coarse ? '双指缩放 · 拖动查看 · 点击空白退出' : '滚轮缩放 · 拖动查看 · 点击空白退出');
    ov.appendChild(img);
    ov.appendChild(hint);
    /* 放大层挂在媒体区里：宽高直接跟随左栏（手机上就是上方图片区），
       永远不会盖到右侧信息面板；点击空白关闭仍由 #detail 的 allow 列表放行 */
    $('#detailMedia').appendChild(ov);
    z.el = ov;
    z.img = img;

    ov.addEventListener('wheel', function (e) {
      e.preventDefault();
      z.touched = true;
      var s1 = z.s;
      var s2 = clamp(s1 * Math.exp(-e.deltaY * 0.0016), 1, 6);
      if (s2 === s1) return;
      var r = ov.getBoundingClientRect();
      var px = e.clientX - r.left - r.width / 2;
      var py = e.clientY - r.top - r.height / 2;
      z.tx = px - (px - z.tx) * (s2 / s1);
      z.ty = py - (py - z.ty) * (s2 / s1);
      z.s = s2;
      if (s2 <= 1.001) { z.tx = 0; z.ty = 0; }
      clampHeroZoom();
      applyHeroZoom();
    }, { passive: false });

    ov.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      z.touched = true;
      z.pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      ov.setPointerCapture && ov.setPointerCapture(e.pointerId);
      var ids = Object.keys(z.pointers);
      if (ids.length === 1) {
        z.drag = { x: e.clientX, y: e.clientY, tx: z.tx, ty: z.ty, moved: 0 };
        if (z.s > 1.001) ov.classList.add('is-panning');
      } else if (ids.length === 2) {
        /* 第二指落下即进入双指缩放；单指拖动随之取消，松手也不会误关 */
        z.drag = null;
        ov.classList.remove('is-panning');
        var span = heroZoomSpan();
        var r = ov.getBoundingClientRect();
        z.pinch = {
          d0: span.d, s0: z.s, tx0: z.tx, ty0: z.ty,
          mx: span.x - r.left - r.width / 2,
          my: span.y - r.top - r.height / 2
        };
      }
    });
    ov.addEventListener('pointermove', function (e) {
      var p = z.pointers[e.pointerId];
      if (!p) return;
      p.x = e.clientX;
      p.y = e.clientY;
      if (z.pinch && Object.keys(z.pointers).length >= 2) {
        var span = heroZoomSpan();
        var r = ov.getBoundingClientRect();
        var s2 = clamp(z.pinch.s0 * span.d / z.pinch.d0, 1, 6);
        var mx = span.x - r.left - r.width / 2;
        var my = span.y - r.top - r.height / 2;
        /* 捏合起点下的图像点始终贴着两指中点：缩放 + 平移一体 */
        var px = (z.pinch.mx - z.pinch.tx0) / z.pinch.s0;
        var py = (z.pinch.my - z.pinch.ty0) / z.pinch.s0;
        z.s = s2;
        z.tx = mx - px * s2;
        z.ty = my - py * s2;
        if (s2 <= 1.001) { z.tx = 0; z.ty = 0; }
        clampHeroZoom();
        applyHeroZoom();
        return;
      }
      var d = z.drag;
      if (!d) return;
      var dx = e.clientX - d.x;
      var dy = e.clientY - d.y;
      d.moved = Math.max(d.moved, Math.abs(dx) + Math.abs(dy));
      if (z.s <= 1.001) return;
      z.tx = d.tx + dx;
      z.ty = d.ty + dy;
      clampHeroZoom();
      applyHeroZoom();
    });
    function endDrag(e) {
      delete z.pointers[e.pointerId];
      if (z.pinch) {
        if (Object.keys(z.pointers).length < 2) {
          z.pinch = null;
          z.drag = null;
          ov.classList.remove('is-panning');
        }
        return;
      }
      var d = z.drag;
      if (!d) return;
      z.drag = null;
      ov.classList.remove('is-panning');
      /* 手机上轻点的抖动常超过 6px，阈值放宽到 22，否则点空白退不出放大 */
      var slop = e && e.pointerType === 'touch' ? 22 : 6;
      if (d.moved >= slop) return;
      /* 点在图片本身不退出，只有点图片之外的空白才关闭 */
      var r = z.img.getBoundingClientRect();
      if (e && e.clientX >= r.left && e.clientX <= r.right &&
          e.clientY >= r.top && e.clientY <= r.bottom) return;
      closeHeroZoom();
    }
    ov.addEventListener('pointerup', endDrag);
    ov.addEventListener('pointercancel', function (e) {
      delete z.pointers[e.pointerId];
      z.drag = null;
      if (Object.keys(z.pointers).length < 2) z.pinch = null;
      ov.classList.remove('is-panning');
    });
    return z;
  }

  /* 点击左侧图像进入放大；人物 3D 模型仍走拖动旋转，不抢手势 */
  function bindHeroZoomTrigger() {
    var clip = $('#detailMedia .detail__hero-clip');
    if (!clip) return;
    clip.addEventListener('click', function (e) {
      if (!detail.open) return;
      if (detail.turntable) return;
      /* 刚点空白关掉放大时，合成 click 会落到首图上，忽略它，避免放大层被立刻重开 */
      if (heroZoom.closedAt && Date.now() - heroZoom.closedAt < 450) return;
      if (!$('#detailHero').getAttribute('src')) return;
      e.preventDefault();
      openHeroZoom();
    });
  }
  bindHeroZoomTrigger();
  ttBind();
  /* 首图设主图：不触发放大/3D 拖动 */
  var heroMainBtn = $('#detailHeroMain');
  if (heroMainBtn) {
    heroMainBtn.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    heroMainBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var src = mediaSrc();
      var cfg = detail.heroMainOf && src ? detail.heroMainOf(src) : null;
      if (cfg && !cfg.isMain && cfg.onSet) cfg.onSet(src);
    });
  }
  /* 首图收藏：不触发放大/3D 拖动；未登录时由 favorites.js 拉起登录 */
  var favBtn = $('#detailFav');
  if (favBtn) {
    favBtn.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    favBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (!favCtx || !window.MuralFav) return;
      window.MuralFav.toggle(favCtx);
    });
    window.addEventListener('mural:fav', syncFavBtn);
  }

  /* ------------------------- 封面剪裁编辑器 ------------------------- */
  var coverEdit = null;
  function ensureCoverEdit() {
    if (coverEdit) return coverEdit;
    var ov = el('div', 'cover-edit');
    ov.setAttribute('aria-hidden', 'true');
    ov.innerHTML =
      '<div class="cover-edit__stage">' +
        '<img class="cover-edit__img" alt="" draggable="false">' +
        '<span class="cover-edit__box"></span>' +
      '</div>' +
      '<p class="cover-edit__hint">拖动方框，选择卡片封面要展示的正方形区域</p>' +
      '<div class="cover-edit__actions">' +
        '<button class="btn-glass btn-glass--quiet" type="button" data-act="cancel">取消</button>' +
        '<button class="btn-glass" type="button" data-act="save">保存</button>' +
      '</div>';
    document.body.appendChild(ov);
    var st = {
      ov: ov,
      stage: ov.querySelector('.cover-edit__stage'),
      img: ov.querySelector('.cover-edit__img'),
      box: ov.querySelector('.cover-edit__box'),
      saveBtn: ov.querySelector('[data-act="save"]'),
      src: '',
      nw: 0, nh: 0, w: 0, h: 0, side: 0,
      left: 0, top: 0, drag: null
    };
    st.place = function (left, top) {
      var maxX = Math.max(0, st.w - st.side);
      var maxY = Math.max(0, st.h - st.side);
      st.left = Math.min(maxX, Math.max(0, left));
      st.top = Math.min(maxY, Math.max(0, top));
      st.box.style.left = st.left + 'px';
      st.box.style.top = st.top + 'px';
    };
    st.stage.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      var r = st.stage.getBoundingClientRect();
      var px = e.clientX - r.left;
      var py = e.clientY - r.top;
      var grab = e.target === st.box;
      st.drag = {
        id: e.pointerId,
        dx: grab ? px - st.left : st.side / 2,
        dy: grab ? py - st.top : st.side / 2
      };
      if (!grab) st.place(px - st.side / 2, py - st.side / 2);
      if (st.stage.setPointerCapture) st.stage.setPointerCapture(e.pointerId);
    });
    st.stage.addEventListener('pointermove', function (e) {
      var d = st.drag;
      if (!d || e.pointerId !== d.id) return;
      var r = st.stage.getBoundingClientRect();
      st.place(e.clientX - r.left - d.dx, e.clientY - r.top - d.dy);
    });
    function endDrag(e) {
      if (st.drag && e.pointerId === st.drag.id) st.drag = null;
    }
    st.stage.addEventListener('pointerup', endDrag);
    st.stage.addEventListener('pointercancel', endDrag);
    ov.querySelector('[data-act="cancel"]').addEventListener('click', closeCoverEdit);
    st.saveBtn.addEventListener('click', saveCoverEdit);
    ov.addEventListener('click', function (e) { if (e.target === ov) closeCoverEdit(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && st.ov.classList.contains('is-open')) closeCoverEdit();
    });
    coverEdit = st;
    return st;
  }

  function layoutCoverEdit(f) {
    var st = coverEdit;
    if (!st || !st.img.naturalWidth) return;
    var nw = st.img.naturalWidth;
    var nh = st.img.naturalHeight;
    var maxW = Math.max(160, window.innerWidth - 48);
    var maxH = Math.max(160, window.innerHeight - 200);
    var scale = Math.min(maxW / nw, maxH / nh, 1);
    st.nw = nw;
    st.nh = nh;
    st.w = Math.max(1, Math.round(nw * scale));
    st.h = Math.max(1, Math.round(nh * scale));
    st.side = Math.min(st.w, st.h);
    st.stage.style.width = st.w + 'px';
    st.stage.style.height = st.h + 'px';
    st.box.style.width = st.side + 'px';
    st.box.style.height = st.side + 'px';
    var fx = f && isFinite(f.x) ? f.x : .5;
    var fy = f && isFinite(f.y) ? f.y : .5;
    st.place(fx * st.w - st.side / 2, fy * st.h - st.side / 2);
  }

  function openCoverEdit() {
    if (!canEdit() || detail.entity !== 'mural' || !detail.data) return;
    var src = detail.images[0] || '';
    if (!src) return;
    var st = ensureCoverEdit();
    var f = coverFocusOf(detail.data);
    st.src = src;
    st.ov.classList.add('is-open');
    st.ov.setAttribute('aria-hidden', 'false');
    st.img.onload = function () {
      st.img.onload = null;
      layoutCoverEdit(f);
    };
    st.img.src = src;
    if (st.img.complete && st.img.naturalWidth) {
      st.img.onload = null;
      layoutCoverEdit(f);
    }
  }

  function closeCoverEdit() {
    var st = coverEdit;
    if (!st || !st.ov.classList.contains('is-open')) return;
    st.drag = null;
    st.ov.classList.remove('is-open');
    st.ov.setAttribute('aria-hidden', 'true');
  }

  /* 保存后把当前页已渲染的壁画卡片就地换成新封面，不重排列表/滚动位置 */
  function refreshCoverCards(entity, id, f) {
    if (entity !== 'mural') return;
    $$('.mural-card[data-id="' + id + '"] img').forEach(function (img) {
      img.style.objectPosition = focusPos(f, img.clientWidth / img.clientHeight || 1);
      var src = coverSrc(f, img.clientWidth);
      img.setAttribute('data-src', src);
      var cur = img.getAttribute('src') || '';
      if (cur.indexOf('data:image/gif') !== 0) img.src = src;
    });
  }

  function saveCoverEdit() {
    var st = coverEdit;
    if (!st || detail.entity !== 'mural' || !detail.data) return;
    /* 图片还没就绪时布局是 0，保存会写出 NaN 焦点 */
    if (!st.w || !st.h || !st.side) return;
    var f = {
      v: 1,
      src: st.src,
      x: (st.left + st.side / 2) / st.w,
      y: (st.top + st.side / 2) / st.h,
      ar: st.nw / st.nh
    };
    st.saveBtn.disabled = true;
    window.MuralAPI.update(detail.entity, detail.data.id, { coverFocus: f }).then(function () {
      st.saveBtn.disabled = false;
      detail.data.coverFocus = f;
      closeCoverEdit();
      paintHero();
      refreshCoverCards(detail.entity, detail.data.id, f);
      /* 其他 tab 的卡片图引用了这幅壁画，下次进入时重渲染才能换上新的封面裁切 */
      if (window.MuralMarkDirty) {
        ['person', 'temple', 'event'].forEach(function (e) { window.MuralMarkDirty(e); });
      }
      toast('封面已更新');
    }, function (err) {
      st.saveBtn.disabled = false;
      console.error(err);
      toast('封面保存失败，请稍后再试');
    });
  }

  var cropBtn = $('#detailCrop');
  if (cropBtn) {
    cropBtn.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    cropBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      openCoverEdit();
    });
  }

  /* 首图置顶：管理员专用，置顶状态只存数据，界面不给普通用户任何标记 */
  var pinBtn = $('#detailPin');
  if (pinBtn) {
    pinBtn.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    pinBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (!detail.data || detail.entity !== 'mural') return;
      var next = !detail.data.pinned;
      pinBtn.disabled = true;
      window.MuralAPI.update('mural', detail.data.id, { pinned: next }).then(function (fresh) {
        pinBtn.disabled = false;
        detail.data.pinned = next;
        paintPinBtn();
        toast(next ? '已置顶' : '已取消置顶');
        if (detail.onPinned) detail.onPinned(fresh || detail.data, next);
      }, function (err) {
        pinBtn.disabled = false;
        console.error(err);
        toast('置顶保存失败，请稍后再试');
      });
    });
  }

  window.addEventListener('resize', function () {
    if (heroZoom.open) fitHeroZoom();
  });

  function imgSrcOf(node) {
    if (!node) return '';
    if (node.tagName === 'IMG') return node.currentSrc || node.src || '';
    var bg = getComputedStyle(node).backgroundImage;
    var m = bg && bg.match(/url\(["']?(.*?)["']?\)/);
    return m ? m[1] : '';
  }

  function radiusOf(node, fallback) {
    var r = parseFloat(getComputedStyle(node).borderTopLeftRadius);
    return isFinite(r) && r > 0 ? r : fallback;
  }

  /* 卡片 → 详情：幽灵图尺寸取详情最终矩形，反向 scale 回卡片，落点与 hero 完全重合 */
  function morphFrom(sourceEl, targetEl, duration) {
    var clip = targetEl;
    var hero = $('#detailHero');
    if (!sourceEl || !clip || !sourceEl.isConnected) return null;
    /* 卡片图为了裁掉白边比媒体框大 8px：幽灵图必须量可见媒体框，
       否则入场瞬间会多出 4px 溢到卡片外 */
    var fromNode = sourceEl;
    var mediaBox = sourceEl.tagName === 'IMG' && sourceEl.closest ? sourceEl.closest('.mural-card__media') : null;
    if (mediaBox) fromNode = mediaBox;
    var from = fromNode.getBoundingClientRect();
    /* 冻结 clip 入场过渡，量取最终几何，避免终点偏移 */
    clip.style.transition = 'none';
    clip.style.transform = 'none';
    clip.style.opacity = '1';
    var to = clip.getBoundingClientRect();
    var radiusTo = radiusOf(clip, 24);
    var radiusFrom = radiusOf(fromNode, 16);
    var src = imgSrcOf(sourceEl);
    /* 占位图不做 morph：卡片没有真实壁画时直接从空态淡入 */
    if (!from.width || !to.width || !src || src.indexOf('placeholder') >= 0) {
      clip.style.transition = '';
      clip.style.transform = '';
      clip.style.opacity = '';
      return null;
    }
    var ghost = el('div', 'morph-ghost');
    /* 幽灵图不能再用单张 IMG 铺满：壁画卡片与详情都内缩裁掉 4px 白边，
       直接铺满会把被裁掉的那圈白边重新露出来。改成容器裁切 + 内层放大 8px，
       并让裁切量在飞行中从卡片尺度过渡到详情尺度，首尾都与真实图片重合 */
    var gimg = el('img', 'morph-ghost__img');
    gimg.src = src;
    /* 幽灵图要沿用卡片上的裁切：剪过长图的卡片靠 object-position 取焦点区域，
       幽灵图缺了它就会先显示原图居中段（看起来像换了一张图），落位后才跳回焦点 */
    if (sourceEl.tagName === 'IMG') {
      var imgStyle = getComputedStyle(sourceEl);
      gimg.style.objectFit = 'cover';
      gimg.style.objectPosition = imgStyle.objectPosition || '50% 50%';
    }
    if (mediaBox) {
      /* 多出 8px 的一半在容器外侧，由 ghost 的 overflow:hidden 裁掉 */
      gimg.style.left = '-4px';
      gimg.style.top = '-4px';
      gimg.style.width = 'calc(100% + 8px)';
      gimg.style.height = 'calc(100% + 8px)';
    }
    ghost.appendChild(gimg);
    ghost.style.left = to.left + 'px';
    ghost.style.top = to.top + 'px';
    ghost.style.width = to.width + 'px';
    ghost.style.height = to.height + 'px';
    ghost.style.transformOrigin = '0 0';
    document.body.appendChild(ghost);
    if (hero) hero.style.opacity = '0';
    var sx = from.width / to.width, sy = from.height / to.height;
    var dx = from.left - to.left, dy = from.top - to.top;
    document.body.classList.add('detail-morphing');
    var dur = duration || 880;
    var anim = ghost.animate([
      { transform: 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + sx + ',' + sy + ')', borderRadius: (radiusFrom / sx) + 'px' },
      { transform: 'translate3d(0,0,0) scale(1,1)', borderRadius: radiusTo + 'px' }
    ], { duration: dur, easing: MORPH_EASE, fill: 'both' });
    if (mediaBox) {
      /* 起点按卡片尺度：屏幕上仍是 4px 裁切（local 4/sx），终点是详情里的 4px */
      var gsx = (to.width + 8 / sx) / (to.width + 8);
      var gsy = (to.height + 8 / sy) / (to.height + 8);
      gimg.animate([
        { transform: 'scale(' + gsx + ',' + gsy + ')' },
        { transform: 'scale(1,1)' }
      ], { duration: dur, easing: MORPH_EASE, fill: 'both' });
    }
    anim.onfinish = function () {
      if (hero) hero.style.opacity = '1';
      ghost.remove();
      clip.style.transition = '';
      clip.style.transform = '';
      clip.style.opacity = '';
      document.body.classList.remove('detail-morphing');
    };
    return anim;
  }

  /* 图片栅格（详情画廊与个人主页收藏同一套）：窄屏/折叠屏横持（<1024）左右边距沿用
     容器内边距，卡间距固定 10，卡宽 88–140 弹性；列数与卡宽按容器实测宽计算，
     并把卡宽写进 --thumb-w 给「设为主图」胶囊定位 */
  function layoutGalleries(root) {
    if (!root) return;
    var galleries = root.querySelectorAll('.d-gallery, .profile__grid');
    var phone = window.innerWidth < 1024;
    for (var i = 0; i < galleries.length; i++) {
      var g = galleries[i];
      if (!phone) {
        g.style.gridTemplateColumns = '';
        g.style.removeProperty('--thumb-w');
        continue;
      }
      var w = g.clientWidth;
      if (!w) continue;
      var gap = 10, min = 88, max = 140;
      var n = Math.max(1, Math.floor((w + gap) / (min + gap)));
      var tw = Math.floor((w - (n - 1) * gap) / n);
      if (tw > max) {
        var tw2 = Math.floor((w - n * gap) / (n + 1));
        if (tw2 >= min) { n += 1; tw = tw2; }
        if (tw > max) tw = max;
      }
      g.style.gridTemplateColumns = 'repeat(' + n + ', ' + tw + 'px)';
      g.style.setProperty('--thumb-w', tw + 'px');
    }
  }

  function blockHTML(b) {
    if (b.type === 'text') {
      return '<div class="d-block"><div class="d-label">' + esc(b.label) + '</div><p class="d-text">' + (b.html || esc(b.value || '—')) + '</p></div>';
    }
    if (b.type === 'gallery') {
      var items = (b.items || []).filter(function (it) { return it && (it.name || it.img); });
      if (!items.length) {
        if (!b.empty) return '';
        return '<div class="d-block"><div class="d-label">' + esc(b.label) + '</div>' +
          '<p class="d-text d-text--muted">' + esc(b.empty) + '</p></div>';
      }
      var html = '<div class="d-block"><div class="d-label">' + esc(b.label) + '</div>';
      html += '<div class="d-gallery">' + items.map(function (it) {
        /* 关联壁画图在缩略图里也按该壁画的封面焦点裁切 */
        var gf = detailFocus(it.img);
        var gsrc = gf ? coverSrc(gf, 96) : (it.img || PLACEHOLDER);
        var gStyle = 'background-image:url(' + esc(gsrc) + ')';
        if (gf) gStyle += ';background-position:' + esc(focusPos(gf, 1));
        /* 壁画截图自带白边：缩略图同样放大 8px，容器四边各裁 4px */
        var gThumb = it.mural
          ? '<span class="d-thumb__img d-thumb__img--mural">' +
              '<img alt="" src="' + esc(gsrc) + '"' + (gf ? ' style="object-position:' + esc(focusPos(gf, 1)) + '"' : '') + '>' +
            '</span>'
          : '<span class="d-thumb__img" style="' + gStyle + '"></span>';
        return '<div class="d-gallery__cell' + (it.isMain ? ' is-main' : '') + '">' +
          '<button class="d-thumb" type="button" data-id="' + esc(it.id) + '">' +
            gThumb +
            '<span class="d-thumb__name">' + esc(it.name) + '</span>' +
            (it.meta ? '<span class="d-thumb__meta">' + esc(it.meta) + '</span>' : '') +
          '</button>' +
          (it.onSetMain
            ? '<button class="d-thumb__main" type="button" data-set-main="' + esc(it.id) + '"' + (it.isMain ? ' disabled' : '') + '>' +
                (it.isMain ? '当前主图' : '设为主图') + '</button>'
            : '') +
          '</div>';
      }).join('') + '</div></div>';
      return html;
    }
    if (b.type === 'kvrow') {
      var cells = (b.items || []);
      return '<div class="d-block"><div class="d-kvrow' + (b.nowrap ? ' d-kvrow--nowrap' : '') + '">' + cells.map(function (c) {
        var w = c.w || 48;
        var val = (c.links && c.links.length)
          ? c.links.map(function (l) {
              return '<button class="d-kvrow__link" type="button" data-link-entity="' + esc(l.entity) + '" data-link-id="' + esc(l.id) + '">' + esc(l.text) + '</button>';
            }).join('<span class="d-kvrow__sep">、</span>')
          : dash(c.value);
        /* 单元按内容自然撑开（label/值都不早折行），整行到右安全边距不够时才换行 */
        return '<div class="d-kvrow__cell" style="min-width:' + w + 'px">' +
          '<span class="d-kvrow__k">' + esc(c.label) + '</span>' +
          '<span class="d-kvrow__v">' + val + '</span></div>';
      }).join('') + '</div></div>';
    }
    if (b.type === 'tags') {
      var tags = (b.items || []).filter(Boolean);
      return '<div class="d-block"><div class="d-label">' + esc(b.label) + '</div>' +
        (tags.length ? '<div class="d-tags">' + tags.map(function (t) { return '<span class="d-tag">' + esc(t) + '</span>'; }).join('') + '</div>' : '<p class="d-text d-text--muted">—</p>') + '</div>';
    }
    return '<div class="d-kv"><span class="d-kv__k">' + esc(b.label) + '</span><span class="d-kv__v">' + dash(b.value) + '</span></div>';
  }

  /* 字段条换行后，行首单元不应保留左侧分隔线 */
  function markKvRows(scope) {
    $$('.d-kvrow', scope || document).forEach(function (row) {
      var cells = $$('.d-kvrow__cell', row);
      cells.forEach(function (cell, i) {
        cell.classList.toggle('is-row-start', i > 0 && cell.offsetTop !== cells[i - 1].offsetTop);
      });
    });
  }

  /* 详情字段里的结构化对象：切到对应 tab 并打开它的详情 */
  var RELATED_VIEW = {
    person: { tab: 'deity', module: 'figure' },
    sect: { tab: 'sect', module: 'sect' },
    temple: { tab: 'temple', module: 'temple' },
    event: { tab: 'history', module: 'event' },
    mural: { tab: 'mural', module: 'mural' }
  };

  /* 字段条跳转：把 id 列表解析成 {entity,id,text}，找不到对象的 id 直接丢掉 */
  function refLinks(entity, ids, list, opts) {
    var short = !!(opts && opts.short);
    function tidy(s) {
      return short ? String(s || '').replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim() : s;
    }
    return (ids || []).map(function (id) {
      if (!id) return null;
      var hit = (list || []).filter(function (x) { return x.id === id; })[0];
      if (!hit) return null;
      return { entity: entity, id: id, text: tidy(hit.name || hit.title) };
    }).filter(Boolean);
  }

  function openRelated(entity, id) {
    var ref = RELATED_VIEW[entity];
    var mod = ref && window.Tabs && window.Tabs[ref.module];
    if (!ref || !mod || !mod.openDetail || !id) return;
    var btn = document.querySelector('.nav__tab[data-tab="' + ref.tab + '"]');
    if (btn) btn.click();
    window.MuralAPI.get(entity, id).then(function (item) {
      if (item) mod.openDetail(item, null);
    });
  }

  /* 访客只读：详情不出现编辑动作/设主图，表单与批量弹窗一律拒绝打开 */
  function canEdit() { return !(window.MuralAuth && !window.MuralAuth.canEdit()); }
  function toastReadOnly() { toast('当前为只读浏览，登录后才能编辑'); }

  function readOnlyDetailOpts(opts) {
    var out = Object.assign({}, opts);
    out.actions = null;
    out.heroMainOf = null;
    out.blocks = (opts.blocks || []).map(function (b) {
      if (!b || b.type !== 'gallery' || !b.items) return b;
      var items = b.items.map(function (it) {
        if (!it || !it.onSetMain) return it;
        var copy = Object.assign({}, it);
        delete copy.onSetMain;
        return copy;
      });
      return Object.assign({}, b, { items: items });
    });
    /* 只读访客/普通用户：给一条「提议修改」入口，提交后进投稿审核队列 */
    var contrib = window.MuralContrib;
    if (contrib && contrib.enabled() && opts.entity && opts.data) {
      out.actions = [{
        label: '提议修改',
        onClick: function () { contrib.openEdit(opts.entity, opts.data); }
      }];
    }
    return out;
  }

  /* 详情开合广播给 main.js：由它维护 #/tab/id 深链历史（UI 层不直接操作 history） */
  function emitDetail(action) {
    try {
      var detailData = { action: action, data: detail.data, originTab: detail.originTab || '' };
      var ev;
      try { ev = new window.CustomEvent('mural:detail', { detail: detailData }); }
      catch (e) {
        ev = document.createEvent('CustomEvent');
        ev.initCustomEvent('mural:detail', false, false, detailData);
      }
      window.dispatchEvent(ev);
    } catch (e) { /* 老浏览器忽略 */ }
  }

  function openDetail(opts) {
    /* 关闭后的同一次点按可能穿透到下面的卡片，短暂忽略重开 */
    if (Date.now() - detail.closedAt < 400) return;
    /* 详情里跳关联实体：先把当前详情压栈，关闭时逐层退回上一个详情。
       同一实体同一条记录的重新打开（编辑保存后刷新）不压栈 */
    var sameItem = !!(detail.open && detail.data && opts.data &&
      detail.data.id === opts.data.id && detail.entity === (opts.entity || ''));
    if (detail.open && !sameItem && !skipStackPush && detail.lastOpts) {
      detail.stack.push({ opts: detail.lastOpts, tab: detail.lastTab });
    }
    /* 记录详情链开始时的 tab：链内跨实体跳转（如壁画→绘制人物）会切 tab，
       关闭时回到这里，避免看起来像被甩到别的 tab */
    if (!detail.open) detail.originTab = document.body.dataset.tab || '';
    if (!canEdit()) opts = readOnlyDetailOpts(opts);
    var node = $('#detail');
    closeHeroZoom();
    detail.entity = opts.entity || '';
    detail.images = (opts.images || []).filter(Boolean);
    detail.index = 0;
    detail.pager = opts.pager !== false;
    detail.labels = opts.imageLabels || null;
    detail.mediaLabel = opts.mediaLabel || opts.title || '';
    detail.source = opts.source || null;
    detail.data = opts.data || null;
    detail.onClose = opts.onClose || null;
    detail.heroMainOf = opts.heroMainOf || null;
    detail.onPinned = opts.onPinned || null;
    detail.turntable = opts.turntable || '';
    detail.favImg = opts.favImg || '';

    node.dataset.variant = opts.variant || 'media';
    node.classList.toggle('is-turntable', !!detail.turntable);
    if (!detail.turntable) node.classList.remove('is-tt-zoom');
    $('#detailMediaBar').style.display = 'flex';
    var hint = $('#detailHint');
    hint.hidden = !opts.hint;
    if (opts.hint) $('#detailHintText').textContent = opts.hint;

    $('#detailMediaTitle').textContent = detail.mediaLabel;
    var panel = $('#detailScroll');
    var panelBox = panel.parentNode;
    var stale = panelBox.querySelector('.d-actions');
    if (stale) stale.parentNode.removeChild(stale);
    panel.innerHTML =
      '<div class="d-head' + (opts.pinyin ? '' : ' d-head--solo') + '">' +
        (opts.pinyin ? '<div class="d-kicker">' + esc(opts.pinyin) + '</div>' : '') +
        '<h1 class="d-title">' + esc(opts.title || '') + '</h1>' +
        (opts.tibetan ? '<div class="d-tib" lang="bo">' + esc(opts.tibetan) + '</div>' : '') +
      '</div>' +
      (opts.blocks || []).filter(Boolean).map(blockHTML).filter(Boolean).join('');
    layoutGalleries(panel);

    hideThumbTip();

    markKvRows(panel);

    if (opts.actions && opts.actions.length) {
      var acts = el('div', 'd-actions');
      acts.innerHTML = opts.actions.map(function (a, i) {
        return '<button class="btn-glass' + (a.danger ? ' btn-glass--danger' : '') + '" type="button" data-act="' + i + '"><span>' + esc(a.label) + '</span></button>';
      }).join('');
      panelBox.appendChild(acts);
      $$('[data-act]', acts).forEach(function (btn) {
        btn.addEventListener('click', function () {
          var a = opts.actions[+btn.dataset.act];
          if (a && a.onClick) a.onClick();
        });
      });
    }
    $$('.d-thumb', panel).forEach(function (btn) {
      btn.addEventListener('click', function () { hideThumbTip(); opts.onThumb && opts.onThumb(btn.dataset.id); });
      var nameEl = btn.querySelector('.d-thumb__name');
      var full = nameEl ? nameEl.textContent : '';
      btn.addEventListener('mouseenter', function () { showThumbTip(btn, full); });
      btn.addEventListener('mouseleave', hideThumbTip);
      btn.addEventListener('focus', function () { showThumbTip(btn, full); });
      btn.addEventListener('blur', hideThumbTip);
    });
    $$('[data-set-main]', panel).forEach(function (btn) {
      btn.addEventListener('click', function () { opts.onSetMain && opts.onSetMain(btn.dataset.setMain); });
    });
    $$('[data-link-entity]', panel).forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        openRelated(btn.dataset.linkEntity, btn.dataset.linkId);
      });
    });

    var heroImg = $('#detailHero');
    node.classList.toggle('is-hero-pending', !!(detail.images.length && !detail.turntable));
    paintHero();
    watchHeroReady(heroImg);
    $('#detailMedia').scrollTop = 0;
    /* 手机端详情整屏可滚动，再次打开时复位到顶部 */
    node.scrollTop = 0;
    panel.scrollTop = 0;

    node.classList.add('is-open');
    node.setAttribute('aria-hidden', 'false');
    document.body.classList.add('detail-open');
    detail.open = true;
    emitDetail('open');

    requestAnimationFrame(function () {
      node.classList.add('is-in');
      if (detail.source) morphFrom(detail.source, $('#detailMedia .detail__hero-clip'));
    });

    detail.lastOpts = opts;
    detail.lastTab = document.body.dataset.tab || '';
  }

  function closeDetail() {
    if (!detail.open) return;
    hideThumbTip();
    closeCoverEdit();
    closeHeroZoom();
    /* 从关联实体进来的详情：关闭 = 退回上一层详情，而不是把整层关掉 */
    var prev = detail.stack.length ? detail.stack.pop() : null;
    if (prev && prev.opts) {
      if (prev.tab && document.body.dataset.tab !== prev.tab) {
        var tabBtn = document.querySelector('.nav__tab[data-tab="' + prev.tab + '"]');
        if (tabBtn) tabBtn.click();
      }
      var backOpts = Object.assign({}, prev.opts);
      /* 上一层详情直接呈现，不再从卡片位置飞入 */
      backOpts.source = null;
      skipStackPush = true;
      openDetail(backOpts);
      skipStackPush = false;
      return;
    }
    var node = $('#detail');
    node.classList.remove('is-in');
    node.classList.remove('is-open');
    node.classList.remove('is-hero-pending');
    heroReadyToken++;
    node.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('detail-open');
    detail.open = false;
    detail.closedAt = Date.now();
    /* 3D 转台：停惯性、暂停视频并复位手势状态 */
    if (detail.turntable) {
      ttStopInertia();
      tt.vel = 0;
      tt.drag = null;
      tt.pinch = null;
      tt.pointers = {};
      tt.scale = 1;
      tt.tx = 0;
      tt.ty = 0;
      ttPaintScale();
      if (tt.video) {
        try { tt.video.pause(); tt.video.currentTime = 0; } catch (e) {}
      }
      detail.turntable = '';
      node.classList.remove('is-turntable', 'is-tt-zoom');
    }

    /* 只做整体渐隐：图片不飞回卡片、不留残影，关闭后立刻复位。
       data-variant 不能提前改回 media：一改壁画的首图 4px 内缩就失效、
       人物 3:4 的首图框也会在渐隐中缩回方形，看起来就是从大到小闪过一圈白边 */
    if (detail.onClose) detail.onClose();
    $('#detailHero').style.opacity = '';
    $('#detailHero').style.transition = '';
    $('#detailHint').hidden = true;
    $('#detailMediaBar').style.display = 'flex';
    detail.entity = '';
    detail.images = [];
    detail.source = null;
    detail.lastOpts = null;
    detail.heroMainOf = null;
    detail.onPinned = null;
    detail.favImg = '';
    $('#detailHeroMain').hidden = true;
    $('#detailCrop').hidden = true;
    $('#detailPin').hidden = true;
    favCtx = null;
    syncFavBtn();
    emitDetail('close');
    detail.originTab = '';
    detail.lastTab = '';
    detail.stack = [];
  }

  /* pager */
  $$('#detailPager .pager__btn').forEach(function (b) {
    b.addEventListener('click', function () { if (detail.images.length > 1 && !detail.turntable) swapHero(+b.dataset.step); });
  });
  $('#detailClose').addEventListener('click', closeDetail);
  /* iOS Safari 里 fixed 的关闭键落在可滚动浮层内时，点按偶尔收不到 click；
     按触点坐标兜底一次，并 preventDefault 避免同一次点按再触发下层内容。
     只在「原地轻点」时生效，滚动结束时手指恰好停在按钮上不会误关。 */
  var closeTouchStart = null;
  document.addEventListener('touchstart', function (e) {
    closeTouchStart = (e.touches && e.touches.length === 1)
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() }
      : null;
  }, { passive: true });
  document.addEventListener('touchend', function (e) {
    var s = closeTouchStart;
    closeTouchStart = null;
    if (!detail.open || !s) return;
    var t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    if (Math.abs(t.clientX - s.x) > 12 || Math.abs(t.clientY - s.y) > 12 || Date.now() - s.t > 500) return;
    var r = $('#detailClose').getBoundingClientRect();
    var pad = 10;
    if (t.clientX < r.left - pad || t.clientX > r.right + pad ||
        t.clientY < r.top - pad || t.clientY > r.bottom + pad) return;
    e.preventDefault();
    closeDetail();
  }, { passive: false });
  $('#detailScroll').addEventListener('scroll', hideThumbTip, { passive: true });
  /* 点击详情面板与左侧图像以外的空白区域也关闭详情 */
  $('#detail').addEventListener('click', function (e) {
    if (!detail.open) return;
    var allow = '.detail__panel, .detail-zoom, .detail__hero-clip, .detail__media-bar, .detail__hint, #detailClose';
    /* 缩略图点击会同步重建 #detailScroll，令 e.target 脱离文档；用派发时的路径补判 */
    var inside = e.target.closest(allow);
    if (!inside && e.composedPath) {
      inside = e.composedPath().some(function (n) {
        return n && n.nodeType === 1 && n.matches && n.matches(allow);
      });
    }
    if (inside) return;
    if ($('#modal').classList.contains('is-open') || $('#confirm').classList.contains('is-open')) return;
    closeDetail();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (heroZoom.open) { closeHeroZoom(); return; }
      if ($('#confirm').classList.contains('is-open')) { closeConfirm(false); return; }
      if ($('#modal').classList.contains('is-open')) { closeModal(); return; }
      if (detail.open) closeDetail();
    }
    if (heroZoom.open) return;
    if (detail.open && detail.images.length > 1 && !detail.turntable) {
      if (e.key === 'ArrowRight') swapHero(1);
      if (e.key === 'ArrowLeft') swapHero(-1);
    }
  });

  /* ============================== CONFIRM ============================== */

  var confirmResolve = null;
  var confirmOpenedAt = 0;
  function askConfirm(opts) {
    var node = $('#confirm');
    $('#confirmTitle').textContent = opts.title || '删除';
    $('#confirmText').textContent = opts.text || '删除后不可恢复，确定删除吗？';
    $('#confirmOk').textContent = opts.okText || '删除';
    confirmOpenedAt = Date.now();
    node.classList.add('is-open');
    node.setAttribute('aria-hidden', 'false');
    raf(function () { node.classList.add('is-in'); });
    return new Promise(function (resolve) { confirmResolve = resolve; });
  }
  function closeConfirm(val) {
    var node = $('#confirm');
    node.classList.remove('is-in');
    node.classList.remove('is-open');
    node.setAttribute('aria-hidden', 'true');
    if (confirmResolve) { confirmResolve(val); confirmResolve = null; }
  }
  $('#confirmCancel').addEventListener('click', function () { closeConfirm(false); });
  $('#confirmOk').addEventListener('click', function () { closeConfirm(true); });
  $('#confirm').addEventListener('click', function (e) {
    if (e.target !== $('#confirm')) return;
    /* 触摸抬起后浏览器补发的 click 会命中刚出现的确认层蒙版，
     * 直接把刚打开的确认框关掉——表现为「删除按钮点不动」。开层瞬间忽略。 */
    if (Date.now() - confirmOpenedAt < 400) return;
    closeConfirm(false);
  });

  /* =============================== FORM =============================== */

  /* 审核期首页展示开关：写 visible 布尔；未设置的行按数据层白名单默认 */
  var VISIBLE_OPTIONS = [{ id: 'true', label: '展示' }, { id: 'false', label: '隐藏' }];

  var ENTITY_META = {
    sect:   { label: '教派', enter: '录入教派' },
    event:  { label: '事件', enter: '录入事件' },
    temple: { label: '寺庙', enter: '录入寺庙' },
    person: { label: '人物', enter: '录入人物' },
    mural:  { label: '壁画', enter: '录入壁画' }
  };

  function normName(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, '');
  }

  function fieldSet(entity) {
    switch (entity) {
      case 'sect': return [
        { key: 'name', label: '教派名称', required: true, type: 'text', max: 50, placeholder: '请输入' },
        { key: 'founder', label: '创始人', type: 'select', source: 'person', placeholder: '请选择人物' },
        { key: 'foundedYear', label: '创派时间', type: 'year' },
        { key: 'motherTemple', label: '教派祖寺', type: 'select', source: 'temple', placeholder: '请选择寺庙' },
        { key: 'templeCount', label: '寺庙数', type: 'text', placeholder: '请输入数字' },
        { key: 'buddhaCount', label: '活佛数', type: 'text', placeholder: '请输入数字' },
        { key: 'intro', label: '教派简介', type: 'textarea', max: 2000, placeholder: '请输入' },
        { key: 'images', label: '教派图片', type: 'images', max: 5 }
      ];
      case 'temple': return [
        { key: 'name', label: '寺庙名称', required: true, type: 'text', max: 50, placeholder: '请输入' },
        { key: 'builtYear', label: '修建时间', type: 'year' },
        { key: 'regionId', label: '修建地点', type: 'region', placeholder: '请选择地区' },
        { key: 'lng', label: '经度', type: 'number', step: '0.000001', placeholder: '十进制，如 91.117' },
        { key: 'lat', label: '纬度', type: 'number', step: '0.000001', placeholder: '十进制，如 29.650' },
        { key: 'builder', label: '修建人', type: 'select', source: 'person', placeholder: '请选择人物' },
        { key: 'sectId', label: '所属教派', type: 'select', source: 'sect', placeholder: '请选择教派' },
        { key: 'intro', label: '寺庙简介', type: 'textarea', max: 2000, placeholder: '请输入' },
        { key: 'images', label: '寺庙图片', type: 'images', max: 6 }
      ];
      case 'person': return [
        { key: 'name', label: '人物名称', required: true, type: 'text', max: 50, placeholder: '请输入' },
        { key: 'tibetanName', label: '藏文名', type: 'text', max: 100, placeholder: '请输入藏文名' },
        { key: 'identityId', label: '身份分类', required: true, type: 'enum', enumType: 'identity', placeholder: '请选择身份' },
        { key: 'aliases', label: '人物别名', type: 'text', placeholder: '请输入' },
        { key: 'honorific', label: '人物封号', type: 'text', placeholder: '请输入' },
        { key: 'birthYear', label: '出生时间', type: 'year' },
        { key: 'sectId', label: '所属教派', type: 'select', source: 'sect', placeholder: '请选择教派' },
        { key: 'intro', label: '人物简介', type: 'textarea', max: 2000, placeholder: '请输入' },
        { key: 'muralStyle', label: '绘制特点', type: 'textarea', max: 500, placeholder: '请输入' },
        { key: 'visible', label: '首页展示', type: 'toggle', options: VISIBLE_OPTIONS },
        { key: 'model3dUrl', label: '3D建模', type: 'text', placeholder: '粘贴 360° 环绕视频 URL' },
        { key: 'images', label: '人物图片', type: 'images', max: 5 }
      ];
      case 'event': return [
        { key: 'name', label: '事件名称', required: true, type: 'text', max: 50, placeholder: '请输入' },
        { key: 'year', label: '事件时间', required: true, type: 'year' },
        { key: 'regionId', label: '事件地点', type: 'region', placeholder: '请选择地区' },
        { key: 'personId', label: '关联人物', type: 'select', source: 'person', placeholder: '请选择人物' },
        { key: 'intro', label: '事件简介', type: 'textarea', max: 2000, placeholder: '请输入' },
        { key: 'visible', label: '首页展示', type: 'toggle', options: VISIBLE_OPTIONS },
        { key: 'images', label: '事件图片', type: 'images', max: 5 }
      ];
      case 'mural': return [
        { key: 'name', label: '壁画名称', required: true, type: 'text', max: 50, placeholder: '请输入' },
        { key: 'images', label: '壁画图片', required: true, type: 'images', max: 5 },
        { key: 'subjectId', label: '题材分类', type: 'enum', enumType: 'subject', placeholder: '请选择题材' },
        { key: 'personId', label: '绘制人物', type: 'select', source: 'person', placeholder: '请选择人物' },
        { key: 'eventId', label: '绘制事件', type: 'select', source: 'event', placeholder: '请选择事件' },
        { key: 'period', label: '绘制时期', type: 'year' },
        { key: 'templeId', label: '存放寺庙', type: 'select', source: 'temple', placeholder: '请选择寺庙' },
        { key: 'location', label: '存放位置', type: 'text', placeholder: '请输入' },
        { key: 'artSchoolId', label: '绘画流派', type: 'enum', enumType: 'artSchool', placeholder: '请选择流派' },
        { key: 'conditionId', label: '保存程度', type: 'enum', enumType: 'condition', placeholder: '请选择保存程度' },
        { key: 'imageSource', label: '图片来源', type: 'text', placeholder: '请输入' }
      ];
      default: return [];
    }
  }

  var modalState = { entity: null, item: null, opts: null, images: [], uploading: 0, selects: {}, fieldOpts: {} };

  /* 下拉框统一兜底项：选「其他」= 该字段留空（未分类），与保存程度「其他=未填」口径一致。
   * 用哨兵值避免和真实 id 冲突，提交前转成空字符串。 */
  var OTHER_OPT = { id: '__other__', label: '其他' };

  function sourceOptions(source) {
    return (modalState.selects[source] || []).map(function (it) {
      return { id: it.id, label: it.name || it.label };
    }).concat([OTHER_OPT]);
  }

  function enumOptions(type) {
    var opts = (window.MuralAPI.enums[type] || []).map(function (e) {
      return { id: e.id, label: e.label };
    });
    /* 枚举表里已有「其他」时也挪到末尾，保证所有下拉的兜底项位置一致 */
    var oi = -1;
    opts.forEach(function (o, i) { if (o.label === '其他') oi = i; });
    if (oi >= 0) opts.push(opts.splice(oi, 1)[0]);
    else opts.push(OTHER_OPT);
    return opts;
  }

  function regionOptions() {
    var regions = window.MuralAPI.regions;
    var byId = {};
    regions.forEach(function (r) { byId[r.id] = r; });
    /* 数据覆盖国家/省/市/县各级，全部纳入选项，按上级名称分组 */
    return regions.map(function (r) {
      var parent = byId[r.parentId];
      return { id: r.id, label: r.name, group: parent ? parent.name : '国家 / 地区' };
    }).concat([OTHER_OPT]);
  }

  /* 触发器 + 隐藏 input：与普通输入框同一套盒子样式，选中值统一白色 */
  function dropdownHTML(field, options, value) {
    var chosen = null;
    (options || []).forEach(function (o) {
      if (String(o.id) === String(value)) chosen = o;
    });
    /* 兼容旧数据里直接存名称的字段，编辑时不丢值 */
    if (!chosen && value) chosen = { id: value, label: value };
    return '<span class="field field--select">' +
      '<input type="hidden" data-key="' + field.key + '" value="' + esc(value == null ? '' : value) + '">' +
      '<button type="button" class="field__picker" data-pick="' + field.key + '">' +
        '<span class="field__val' + (chosen ? '' : ' is-empty') + '">' + esc(chosen ? chosen.label : (field.placeholder || '请选择')) + '</span>' +
        icon('i-chev-down', 'ico--20 field__chev') +
      '</button></span>';
  }

  /* 上传图片先压缩，再传到后端落成文件；后端不可用时退回 dataURL */
  var UPLOAD_MAX = 1600;

  function compressImage(file) {
    return new Promise(function (resolve) {
      var reader = new FileReader();
      reader.onerror = function () { resolve(null); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { resolve(file); };
        img.onload = function () {
          var w = img.naturalWidth, h = img.naturalHeight;
          var k = Math.min(1, UPLOAD_MAX / Math.max(w, h));
          if (k === 1 && file.size < 900 * 1024) return resolve(file);
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * k));
          canvas.height = Math.max(1, Math.round(h * k));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(function (blob) { resolve(blob || file); }, 'image/jpeg', 0.82);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function storeImage(file) {
    return compressImage(file).then(function (blob) {
      if (!blob) return '';
      /* 投稿/审核模式：图片先随投稿暂存（试用版走本机压缩，正式版走账号上传） */
      if (modalState.opts && (modalState.opts.mode === 'contribute' || modalState.opts.mode === 'review') && window.MuralContrib) {
        return window.MuralContrib.captureImage(blob);
      }
      /* 纯静态托管只有 Supabase 通道：/api/upload 必然 404，而 guanzang.com
       * 在国内握手就要好几秒，先撞一次再回退会让每次上传凭空多等数秒。 */
      if (window.MURAL_BACKEND === 'supabase') return window.MuralAPI.uploadImage(blob);
      return fetch('/api/upload', {
        method: 'POST',
        headers: { 'Content-Type': blob.type || 'image/jpeg' },
        body: blob
      }).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      }).then(function (data) {
        if (!data || !data.url) throw new Error('no url');
        return data.url;
      }).catch(function () {
        /* 静态托管没有 /api/upload：传 Supabase Storage 换成文件 URL，
         * 绝不回退成内联 base64（否则每次保存都要连图片一起吞吐，慢网必失败） */
        return window.MuralAPI.uploadImage(blob);
      });
    });
  }

  function imagesHTML(field, images) {
    var max = field.max || 5;
    var html = '<div class="field field--images"><div class="thumbs" data-key="' + field.key + '">';
    html += '<button class="thumb thumb--add" type="button" data-add="' + field.key + '">' +
      icon('i-add', 'ico--20') + '<span>上传图片</span><i>' + images.length + '/' + max + '</i></button>';
    images.forEach(function (src, i) {
      html += '<span class="thumb thumb--img"><img src="' + esc(src) + '" alt=""><button class="thumb__x" type="button" data-del="' + i + '">' + icon('i-close', 'ico--16') + '</button></span>';
    });
    var pending = Math.min(modalState.uploading || 0, Math.max(0, max - images.length));
    for (var u = 0; u < pending; u++) {
      html += '<span class="thumb thumb--loading" aria-label="上传中"><i class="thumb__spin"></i><em>上传中</em></span>';
    }
    html += '</div><input type="file" accept="image/*" multiple hidden data-file="' + field.key + '" data-max="' + max + '"></div>';
    return html;
  }

  /* 删除已入库实体的一张图片：确认后立即写库（即使随后取消表单也生效），
   * 未保存的新记录只从表单本地移除。 */
  function deleteImageAt(index, body) {
    /* 投稿只提交草稿：从表单里移除即可，不直接删库、也不弹「彻底删除」确认 */
    if (modalState.opts && modalState.opts.mode === 'contribute') {
      modalState.images.splice(index, 1);
      modalState.imagesDirty = true;
      refreshImages(body);
      return;
    }
    askConfirm({
      title: '删除图片',
      text: '确认后该图片将从数据库中彻底删除，不可恢复。',
      okText: '删除'
    }).then(function (ok) {
      if (!ok) return;
      var removed = modalState.images[index];
      modalState.images.splice(index, 1);
      var item = modalState.item;
      if (item && item.id) {
        var next = modalState.images.slice();
        var patch = { images: next, thumb: next[0] || '' };
        /* 被删的正好是主图时一并清掉，避免卡片继续指向不存在的图片 */
        if (removed && item.mainImage === removed) patch.mainImage = next[0] || '';
        window.MuralAPI.update(modalState.entity, item.id, patch).catch(function () {});
        item.images = next;
        item.thumb = next[0] || '';
        if (patch.mainImage !== undefined) item.mainImage = patch.mainImage;
      }
      refreshImages(body);
    });
  }

  function renderForm(entity, item, muralImgSet) {
    modalState.entity = entity;
    modalState.item = item || null;
    /* 只有编辑已存在的数据才有可删除的对象；投稿/审核模式不允许删除 */
    $('#modalDelete').hidden = !modalState.item || !!(modalState.opts && modalState.opts.mode);
    /* 图片与关联壁画是两套数据：实体图库里不展示关联壁画带来的图片（旧版设主图曾写入 images） */
    var formImages = (item && item.images ? item.images.slice() : []);
    if (muralImgSet && entity !== 'mural') {
      formImages = formImages.filter(function (src) { return !muralImgSet[src]; });
    }
    modalState.images = formImages;
    modalState.uploading = 0;
    /* 投稿模式要区分「用户动过图片」和「表单一进来自带的图」，后者不该算改动 */
    modalState.imagesDirty = false;
    modalState.fieldOpts = {};
    var fields = fieldSet(entity);
    var body = $('#modalBody');
    body.innerHTML = '';

    fields.forEach(function (f) {
      var row = el('div', 'form-row' + (f.type === 'textarea' || f.type === 'images' ? ' form-row--tall' : '') + (f.type === 'images' ? '' : ' form-row--inline'));
      var label = '<label class="form-row__label' + (f.required ? ' is-req' : '') + '">' + esc(f.label) + '</label>';
      var value = item ? item[f.key] : '';
      if (value == null && item) {
        if (f.key === 'personId') value = (item.personIds || [])[0] || '';
        if (f.key === 'eventId') value = (item.eventIds || [])[0] || '';
      }
      /* 未显式设置 visible 时，按白名单规则回显当前实际是否展示 */
      if (f.key === 'visible') {
        value = item ? (window.MuralAPI.homeVisible(entity, item) ? 'true' : 'false') : 'true';
      }
      var control = '';

      if (f.type === 'text') {
        var max = f.max || 100;
        control = '<span class="field' + (f.max ? ' field--counted' : '') + '"><input type="text" data-key="' + f.key + '" maxlength="' + max + '" placeholder="' + esc(f.placeholder || '请输入') + '" value="' + esc(value == null ? '' : value) + '">' +
          (f.max ? '<i class="field__count">' + String(value || '').length + '/' + max + '</i>' : '') + '</span>';
      } else if (f.type === 'number') {
        control = '<span class="field"><input type="number" step="' + (f.step || '1') + '" data-key="' + f.key + '" placeholder="' + esc(f.placeholder || '请输入数字') + '" value="' + esc(value == null ? '' : value) + '"></span>';
      } else if (f.type === 'year') {
        control = '<span class="field"><input type="number" data-key="' + f.key + '" placeholder="请选择年份" value="' + esc(value == null ? '' : value) + '"></span>';
      } else if (f.type === 'textarea') {
        var tmax = f.max || 500;
        /* 简介与图片组件等高（80px），其余多行字段保持原高 */
        control = '<span class="field field--area field--counted' + (f.key === 'intro' ? ' field--intro' : '') + '"><textarea data-key="' + f.key + '" rows="2" maxlength="' + tmax + '" placeholder="' + esc(f.placeholder || '请输入') + '">' + esc(value || '') + '</textarea>' +
          '<i class="field__count">' + String(value || '').length + '/' + tmax + '</i></span>';
      } else if (f.type === 'enum') {
        var eopts = enumOptions(f.enumType);
        modalState.fieldOpts[f.key] = eopts;
        control = dropdownHTML(f, eopts, value);
      } else if (f.type === 'region') {
        var ropts = regionOptions();
        modalState.fieldOpts[f.key] = ropts;
        control = dropdownHTML(f, ropts, value);
      } else if (f.type === 'select') {
        var sopts = sourceOptions(f.source);
        modalState.fieldOpts[f.key] = sopts;
        control = dropdownHTML(f, sopts, value);
      } else if (f.type === 'toggle') {
        modalState.fieldOpts[f.key] = f.options || [];
        control = dropdownHTML(f, f.options || [], value);
      } else if (f.type === 'images') {
        control = imagesHTML(f, modalState.images);
      }
      row.innerHTML = label + control;
      body.appendChild(row);
    });

    /* 投稿模式：给提交者留一段说明（审核时一起看） */
    if (modalState.opts && modalState.opts.mode === 'contribute') {
      var noteRow = el('div', 'form-row form-row--tall');
      var noteVal = modalState.opts.note || '';
      noteRow.innerHTML = '<label class="form-row__label">补充说明</label>' +
        '<span class="field field--area field--counted"><textarea data-key="__note" rows="2" maxlength="200" placeholder="选填：说明改动原因或资料来源">' + esc(noteVal) + '</textarea>' +
        '<i class="field__count">' + String(noteVal).length + '/200</i></span>';
      body.appendChild(noteRow);
    }

    // counters
    $$('.field__count', body).forEach(function (c) {
      var input = c.parentElement.querySelector('input,textarea');
      if (!input) return;
      var max = input.getAttribute('maxlength');
      input.addEventListener('input', function () {
        c.textContent = input.value.length + '/' + max;
      });
    });

    // images
    bindImageBox(body.querySelector('.field--images'), body);

    // 统一风格的可搜索选择器（枚举 / 地区 / 关联数据）
    $$('.field__picker', body).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = btn.dataset.pick;
        var holder = btn.parentElement;
        var hidden = holder.querySelector('input[data-key]');
        var val = btn.querySelector('.field__val');
        var field = fieldSet(modalState.entity).filter(function (f) { return f.key === key; })[0] || {};
        openDropdown({
          anchor: btn,
          options: modalState.fieldOpts[key] || [],
          value: hidden.value,
          placeholder: '请输入',
          onChange: function (v, o) {
            hidden.value = v;
            val.textContent = o.label;
            val.classList.remove('is-empty');
            var row = holder.closest('.form-row');
            if (row) row.classList.remove('is-error');
          }
        });
      });
    });
  }

  /* 图片框必须在节点换新后重新绑定（换新节点会被移出临时容器） */
  function bindImageBox(box, body) {
    if (!box) return;
    $$('[data-add]', box).forEach(function (btn) {
      btn.addEventListener('click', function () { box.querySelector('[data-file="' + btn.dataset.add + '"]').click(); });
    });
    var input = box.querySelector('[data-file]');
    if (input) {
      input.addEventListener('change', function () {
        var files = Array.prototype.slice.call(input.files || []);
        var max = +input.dataset.max;
        files.forEach(function (file) {
          if (modalState.images.length + modalState.uploading >= max) return;
          modalState.uploading += 1;
          refreshImages(body);
          storeImage(file).then(function (src) {
            modalState.uploading -= 1;
            if (src && modalState.images.length < max) {
              modalState.images.push(src);
              modalState.imagesDirty = true;
            }
            refreshImages(body);
          }, function (err) {
            modalState.uploading -= 1;
            refreshImages(body);
            toast(uploadErrorText(err));
          });
        });
        input.value = '';
      });
    }
    $$('[data-del]', box).forEach(function (btn) {
      btn.addEventListener('click', function () { deleteImageAt(+btn.dataset.del, body); });
    });
  }

  /* 上传失败对管理员是有用信息：格式/大小/登录态分开说，原始错误留在控制台 */
  function uploadErrorText(err) {
    var why = (err && err.message) || '';
    if (window.console && console.warn) console.warn('[upload]', err);
    if (/jpeg\/png\/webp|格式/i.test(why)) return '图片上传失败：该格式不支持，请用 JPG 或 PNG';
    if (/8MB|太大/i.test(why)) return '图片上传失败：图片超过 8MB';
    if (/未登录|登录已失效|没有上传权限/i.test(why)) return '图片上传失败：登录已失效，请重新登录';
    if (/network|fetch|load failed|timeout|超时/i.test(why)) return '图片上传失败：网络异常，请重试';
    return '图片上传失败，请检查网络后重试';
  }

  function refreshImages(body) {
    var field = fieldSet(modalState.entity).filter(function (f) { return f.type === 'images'; })[0];
    var wrap = body.querySelector('.field--images');
    if (!wrap) return;
    var tmp = document.createElement('div');
    tmp.innerHTML = imagesHTML(field, modalState.images);
    var next = tmp.firstChild;
    wrap.replaceWith(next);
    bindImageBox(next, body);
  }

  function openModal(entity, item, opts) {
    opts = opts || {};
    /* 投稿/审核模式给非管理员开放表单；写入目标不是 overrides，而是投稿表 */
    var contribMode = opts.mode === 'contribute' || opts.mode === 'review';
    if (!canEdit() && !contribMode) { toastReadOnly(); return; }
    modalState.batch = null;
    modalState.opts = opts;
    var meta = ENTITY_META[entity];
    var title = meta.label;
    if (opts.mode === 'contribute') title = (item ? '提议修改 · ' : '提交收录 · ') + meta.label;
    if (opts.mode === 'review') title = '审核编辑 · ' + meta.label;
    $('#modalTitle').textContent = title;
    $('#modalSubmit').textContent =
      opts.mode === 'contribute' ? '提交审核' : opts.mode === 'review' ? '通过并发布' : '保存';
    $('#modal').classList.add('is-open');
    $('#modal').setAttribute('aria-hidden', 'false');
    document.body.classList.add('modal-open');

    var ensure = ['sect', 'person', 'event', 'temple'];
    Promise.all(ensure.map(function (e) { return window.MuralAPI.list(e).then(function (r) { return [e, r.items || []]; }); })
      .concat([window.MuralAPI.list('mural')]))
      .then(function (pairs) {
        var murals = (pairs.pop() || {}).items || [];
        var muralImgSet = {};
        murals.forEach(function (m) {
          (m.images || []).forEach(function (s) { if (s) muralImgSet[s] = 1; });
          if (m.thumb) muralImgSet[m.thumb] = 1;
        });
        modalState.selects = {};
        pairs.forEach(function (p) { modalState.selects[p[0]] = p[1]; });
        renderForm(entity, item, muralImgSet);
        raf(function () { $('#modal').classList.add('is-in'); });
        var first = $('#modalBody input[type="text"], #modalBody textarea, #modalBody .field__picker');
        if (first) setTimeout(function () { first.focus({ preventScroll: true }); }, 420);
      });
  }

  /* 批量修改弹窗：字段全部可选，空值 = 不修改，由调用方决定如何应用 */
  function openBatch(opts) {
    if (!canEdit()) { toastReadOnly(); return; }
    modalState.batch = opts;
    modalState.entity = null;
    modalState.item = null;
    modalState.images = [];
    modalState.uploading = 0;
    modalState.fieldOpts = {};
    $('#modalDelete').hidden = true;
    $('#modalTitle').textContent = opts.title || '批量修改';
    $('#modalSubmit').textContent = opts.submitText || '应用修改';
    $('#modal').classList.add('is-open');
    $('#modal').setAttribute('aria-hidden', 'false');
    document.body.classList.add('modal-open');

    var body = $('#modalBody');
    body.innerHTML = '';
    (opts.fields || []).forEach(function (f) {
      var row = el('div', 'form-row form-row--inline');
      row.innerHTML = '<label class="form-row__label">' + esc(f.label) + '</label>' +
        dropdownHTML({ key: f.key, placeholder: f.placeholder || '不修改' }, f.options || [], '');
      body.appendChild(row);
      modalState.fieldOpts[f.key] = f.options || [];
    });
    $$('.field__picker', body).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = btn.dataset.pick;
        var holder = btn.parentElement;
        var hidden = holder.querySelector('input[data-key]');
        var val = btn.querySelector('.field__val');
        openDropdown({
          anchor: btn,
          options: modalState.fieldOpts[key] || [],
          value: hidden.value,
          placeholder: '请输入',
          onChange: function (v, o) {
            hidden.value = v;
            val.textContent = o.label;
            val.classList.remove('is-empty');
          }
        });
      });
    });
    raf(function () { $('#modal').classList.add('is-in'); });
  }

  function closeModal() {
    closeDropdown();
    modalState.batch = null;
    $('#modalDelete').hidden = true;
    $('#modalSubmit').textContent = '保存';
    var node = $('#modal');
    node.classList.remove('is-in');
    node.classList.remove('is-open');
    node.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('modal-open');
  }

  function collectForm() {
    var body = $('#modalBody');
    var data = {};
    $$('[data-key]', body).forEach(function (input) {
      if (input.tagName === 'SELECT' || input.tagName === 'INPUT' || input.tagName === 'TEXTAREA') {
        data[input.dataset.key] = input.value.trim ? input.value.trim() : input.value;
      }
    });
    data.images = modalState.images.slice();
    return data;
  }

  function submitModal() {
    if (modalState.batch) {
      var batch = modalState.batch;
      var values = {};
      $$('[data-key]', $('#modalBody')).forEach(function (input) {
        values[input.dataset.key] = String(input.value || '').trim();
      });
      closeModal();
      if (batch.onSubmit) batch.onSubmit(values);
      return;
    }
    var entity = modalState.entity;
    var fields = fieldSet(entity);
    var data = collectForm();
    /* 下拉框的「其他」= 留空（未分类） */
    Object.keys(data).forEach(function (k) {
      if (data[k] === OTHER_OPT.id) data[k] = '';
    });
    var missing = null;
    fields.forEach(function (f) {
      if (f.required && !data[f.key]) missing = f;
      if (f.type === 'images' && f.required && !modalState.images.length) missing = f;
    });
    if (missing) {
      toast((missing.label || '').replace('*', '') + (missing.type === 'images' ? ' 至少上传一张' : ' 为必填项'));
      var row = $('[data-key="' + missing.key + '"]');
      if (row) {
        row.closest('.form-row').classList.add('is-error');
        var focusEl = row.parentElement.querySelector('.field__picker') || row;
        focusEl.focus({ preventScroll: true });
      }
      return;
    }
    /* 新增时重名校验：同名记录已存在则不允许新增 */
    if (!modalState.item) {
      var dupName = normName(data.name);
      window.MuralAPI.list(entity).then(function (res) {
        var dup = (res.items || []).filter(function (r) { return normName(r.name) === dupName; })[0];
        if (!dup) { persistForm(entity, data); return; }
        toast('已存在同名' + ENTITY_META[entity].label + '「' + dup.name + '」，不能重复新增');
        var nameInput = $('[data-key="name"]');
        if (nameInput) {
          nameInput.closest('.form-row').classList.add('is-error');
          nameInput.focus({ preventScroll: true });
        }
      }).catch(function () { persistForm(entity, data); });
      return;
    }
    persistForm(entity, data);
  }

  function persistForm(entity, data) {
    // 归一化
    if (data.foundedYear) data.foundedYear = +data.foundedYear;
    if (data.builtYear) data.builtYear = +data.builtYear;
    if (data.birthYear) data.birthYear = +data.birthYear;
    if (data.year) data.year = +data.year;
    if (data.period) data.period = +data.period;
    if (data.lng) data.lng = +data.lng;
    if (data.lat) data.lat = +data.lat;
    if (data.visible === 'true') data.visible = true;
    else if (data.visible === 'false') data.visible = false;
    /* 原有数据是多对多；编辑时未改选首位则保留完整关联，避免单值表单一保存就丢关系 */
    if ('personId' in data) {
      var prevP = (modalState.item && modalState.item.personIds) || [];
      data.personIds = data.personId
        ? (prevP.length && data.personId === prevP[0] ? prevP.slice() : [data.personId])
        : [];
      delete data.personId;
    }
    if ('eventId' in data) {
      var prevE = (modalState.item && modalState.item.eventIds) || [];
      data.eventIds = data.eventId
        ? (prevE.length && data.eventId === prevE[0] ? prevE.slice() : [data.eventId])
        : [];
      delete data.eventId;
    }
    if (entity === 'mural') data.period = data.period || null;

    var opts = modalState.opts || {};
    if (opts.mode === 'contribute') {
      var note = '';
      if (data.__note !== undefined) { note = String(data.__note || '').trim(); delete data.__note; }
      window.MuralContrib.submitForm(entity, modalState.item, data, note, modalState.imagesDirty).then(function (res) {
        closeModal();
        if (opts.onSubmitted) opts.onSubmitted(res);
      }).catch(function (err) {
        console.error(err);
        toast('提交失败：' + ((err && err.message) || err));
      });
      return;
    }
    if (opts.mode === 'review') {
      delete data.__note;
      window.MuralContrib.approveWithData(opts.contribution, data).then(function () {
        closeModal();
        if (opts.onApproved) opts.onApproved();
      }).catch(function (err) {
        console.error(err);
        toast('发布失败：' + ((err && err.message) || err));
      });
      return;
    }

    var p = modalState.item
      ? window.MuralAPI.update(entity, modalState.item.id, data)
      : window.MuralAPI.create(entity, data);

    p.then(function (row) {
      toast(modalState.item ? '已保存修改' : '已录入' + ENTITY_META[entity].label);
      closeModal();
      if (modalState.opts.onSaved) modalState.opts.onSaved(row);
    }).catch(function (err) {
      console.error(err);
      toast('保存失败：' + err.message);
    });
  }

  /* 弹窗内的删除：确认后从数据库彻底删除，并关闭弹窗与详情 */
  function deleteFromModal() {
    var entity = modalState.entity;
    var item = modalState.item;
    if (!entity || !item) return;
    var label = ENTITY_META[entity].label;
    askConfirm({
      title: '删除' + label,
      text: '删除「' + (item.name || '') + '」后不可恢复，确定删除吗？',
      okText: '删除'
    }).then(function (ok) {
      if (!ok) return;
      window.MuralAPI.remove(entity, item.id).then(function () {
        var opts = modalState.opts || {};
        toast('已删除');
        closeModal();
        closeDetail();
        if (opts.onDeleted) opts.onDeleted(item);
        else if (opts.onSaved) opts.onSaved(null);
      }).catch(function (err) {
        console.error(err);
        toast('删除失败：' + err.message);
      });
    });
  }

  $('#modalClose').addEventListener('click', closeModal);
  $('#modalSubmit').addEventListener('click', submitModal);
  $('#modalDelete').addEventListener('click', deleteFromModal);
  $('#modal').addEventListener('click', function (e) { if (e.target === $('#modal')) closeModal(); });

  /* expose */
  window.UI = {
    $: $, $$: $$, el: el, esc: esc, icon: icon, dash: dash, year: year,
    clamp: clamp, raf: raf, toast: toast, emptyState: emptyState,
    firstImage: firstImage, cardImage: cardImage, thumbSrc: thumbSrc, detailImages: detailImages,
    muralsImages: muralsImages, ownImages: ownImages, galleryImages: galleryImages,
    hasRealImage: hasRealImage,
    coverFocus: coverFocusOf, focusPos: focusPos, coverSrc: coverSrc,
    coverFocusOfUrl: coverFocusOfUrl, focusImage: focusImage,
    placeholder: PLACEHOLDER,
    openDetail: openDetail, closeDetail: closeDetail, openRelated: openRelated, refLinks: refLinks, isDetailOpen: function () { return detail.open; },
    layoutGalleries: layoutGalleries,
    confirm: askConfirm,
    openForm: openModal,
    openBatch: openBatch,
    openDropdown: openDropdown,
    closeDropdown: closeDropdown,
    fieldSet: fieldSet,
    entityLabel: function (e) { return ENTITY_META[e].label; },
    entityEnter: function (e) { return ENTITY_META[e].enter; }
  };
})();