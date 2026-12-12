/* 观·藏密壁画 — 个人主页（设计稿 144:6846）
 * 左侧 432×576 预览 + 收藏胶囊 + 分页；右侧用户名（后跟编辑铅笔）/邮箱、
 * 收藏人物/壁画、96×96 收藏网格、底部「加功德 + 个人计数」与「退出」。
 * 收藏数据来自 MuralFav（Supabase public.favorites）。
 */
(function () {
  'use strict';

  var UI = window.UI;
  var $ = UI.$;
  var state = { kind: 'person', index: 0, open: false, built: false, edit: null, closedAt: 0, reopenedAt: 0 };
  /* 从收藏进入的详情：记录列表滚动位置（桌面滚 .profile__scroll，手机滚 .profile 本身），
     该详情关闭后回到个人主页同一位置 */
  var returnPos = null;      /* 详情已打开，关闭时恢复 */
  var pendingReturn = null;  /* 已发起打开，等详情 open 事件确认 */

  function auth() { return window.MuralAuth; }
  function fav() { return window.MuralFav; }

  /* 收藏行存的是收藏当时的快照（name/img）。记录后来被删/改名/换图/删图，
     快照不会跟着变：直接渲染会出现「点进去内容已不存在」的死卡。
     所以渲染前用当前数据核对存在性，孤儿收藏静默清掉，名称以现记录为准。 */
  var liveMaps = { person: null, mural: null };
  var liveOk = { person: false, mural: false };
  var liveLoading = null;
  var deadSrc = {};
  var probed = {};

  function recOf(it) { return (liveMaps[it.entity] || {})[it.id] || null; }
  function liveImg(it) {
    var rec = recOf(it);
    if (!rec) return '';
    if (it.entity === 'mural') return UI.cardImage(rec);
    return rec.mainImage || (rec.images || [])[0] || '';
  }
  function imgOf(it) {
    var src = it.img || liveImg(it);
    if (src && deadSrc[src]) src = liveImg(it);
    if (src && deadSrc[src]) src = '';
    return src || UI.placeholder;
  }
  /* 快照图可能已被删（OSS 404）：探一次，失败就换现记录的图，再失败用占位图 */
  function probe(items) {
    items.forEach(function (it) {
      var src = it.img || liveImg(it);
      if (!src || probed[src] || src === UI.placeholder) return;
      probed[src] = true;
      var im = new Image();
      im.onerror = function () { deadSrc[src] = true; render(); };
      im.src = src;
    });
  }
  function refreshLive() {
    if (liveLoading) return liveLoading;
    liveLoading = Promise.all(['person', 'mural'].map(function (e) {
      return window.MuralAPI.list(e).then(function (r) {
        var m = {};
        (r.items || []).forEach(function (row) { m[row.id] = row; });
        liveMaps[e] = m;
        liveOk[e] = true;
      }, function () {
        liveMaps[e] = liveMaps[e] || {};
        liveOk[e] = false;
      });
    })).then(function () {
      liveLoading = null;
      prune();
      render();
    });
    return liveLoading;
  }
  /* 只清「确认拉到了全量列表」的实体，列表请求失败时不动收藏，避免误删 */
  function prune() {
    var f = fav();
    if (!f) return;
    f.list().forEach(function (x) {
      if (!liveOk[x.entity] || !liveMaps[x.entity] || liveMaps[x.entity][x.id]) return;
      f.remove(x, true).catch(function () {});
    });
  }

  function node() { return document.getElementById('profile'); }

  function esc(s) { return UI.esc(s == null ? '' : s); }

  function build() {
    if (state.built) return;
    var wrap = document.createElement('div');
    wrap.className = 'profile';
    wrap.id = 'profile';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', '个人主页');
    wrap.innerHTML =
      '<div class="profile__media">' +
        '<div class="profile__stage">' +
          '<div class="profile__hero-clip" id="profileHeroClip">' +
            '<img class="profile__hero" id="profileHero" alt="">' +
            '<div class="profile__empty" id="profileEmpty">' +
              '<svg class="ico ico--40"><use href="#i-image"></use></svg>' +
              '<span>还没有收藏</span>' +
            '</div>' +
            '<button class="detail__fav profile__fav is-on" id="profileFav" type="button" hidden>' +
              '<svg class="ico" aria-hidden="true"><use href="#i-star-fill"></use></svg>' +
              '<span>已收藏</span>' +
            '</button>' +
          '</div>' +
          '<div class="profile__bar">' +
            '<h2 class="profile__title" id="profileTitle"></h2>' +
            '<div class="profile__pager" id="profilePager">' +
              '<button class="pager__btn" type="button" data-step="-1" aria-label="上一张"><svg class="ico ico--20"><use href="#i-chev-left"></use></svg></button>' +
              '<span class="profile__num"><b id="profileCur">1</b><i>/</i><span id="profileTotal">0</span></span>' +
              '<button class="pager__btn" type="button" data-step="1" aria-label="下一张"><svg class="ico ico--20"><use href="#i-chev-right"></use></svg></button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<aside class="profile__panel">' +
        '<div class="profile__scroll">' +
          '<header class="profile__head">' +
            '<div class="profile__ident">' +
              '<div class="profile__name-row">' +
                '<h1 class="profile__name" id="profileName">用户名</h1>' +
                '<button class="profile__edit-ico" id="profileEditBtn" type="button" aria-label="编辑资料" title="编辑资料">' +
                  '<svg class="ico ico--20" aria-hidden="true"><use href="#i-edit"></use></svg>' +
                '</button>' +
              '</div>' +
              '<p class="profile__email" id="profileEmail">邮箱：</p>' +
            '</div>' +
            '<button class="btn-icon profile__close" id="profileClose" type="button" aria-label="关闭个人主页">' +
              '<svg class="ico ico--24"><use href="#i-close"></use></svg>' +
            '</button>' +
          '</header>' +
          '<div class="profile__main">' +
            '<div class="profile__tabs" role="tablist">' +
              '<button class="profile__tab is-active" type="button" data-kind="person" role="tab" aria-selected="true">收藏人物</button>' +
              '<button class="profile__tab" type="button" data-kind="mural" role="tab" aria-selected="false">收藏壁画</button>' +
            '</div>' +
            '<div class="profile__grid" id="profileGrid"></div>' +
            '<p class="profile__empty-grid" id="profileEmptyGrid" hidden>还没有收藏，去人物或壁画详情点「收藏」吧</p>' +
          '</div>' +
          '<div class="profile__foot">' +
            '<button class="btn-glass profile__merit" id="profileMeritBtn" type="button" aria-label="加功德" title="加功德">' +
              '<span class="profile__merit-ico-wrap">' +
                '<svg class="ico profile__merit-ico" viewBox="0 0 32 32" aria-hidden="true">' +
                  '<g transform="translate(16 15)">' +
                    '<g class="pw-swing">' +
                      '<g transform="translate(-16 -15)">' +
                        '<circle cx="16" cy="4.9" r="1.6" fill="#E3B653"/>' +
                        '<rect x="15.4" y="6.3" width="1.2" height="1.5" fill="#96631A"/>' +
                        '<rect x="8.4" y="9.1" width="15.2" height="11.3" rx="1" fill="url(#meritPwGold)"/>' +
                        '<g clip-path="url(#meritPwBody)">' +
                          '<g class="pw-tube">' +
                            '<rect x="2.4" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                            '<rect x="6" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                            '<rect x="9.6" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                            '<rect x="13.2" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                            '<rect x="16.8" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                            '<rect x="20.4" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                            '<rect x="24" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                            '<rect x="27.6" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                            '<rect x="31.2" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                            '<rect x="34.8" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                            '<rect x="38.4" y="9.1" width="2" height="11.3" fill="#FFEFC8" opacity=".55"/>' +
                          '</g>' +
                        '</g>' +
                        '<rect x="8.4" y="9.1" width="15.2" height="11.3" rx="1" fill="url(#meritPwShade)"/>' +
                        '<rect x="7.6" y="7.5" width="16.8" height="1.8" rx=".9" fill="#96631A"/>' +
                        '<rect x="7.6" y="20.2" width="16.8" height="1.8" rx=".9" fill="#96631A"/>' +
                        '<rect x="14.5" y="21.9" width="3" height="6.1" rx="1.2" fill="#7E5A1E"/>' +
                      '</g>' +
                    '</g>' +
                  '</g>' +
                '</svg>' +
                '<span class="profile__merit-fx" id="profileMeritFx" aria-hidden="true"></span>' +
              '</span>' +
              '<span class="profile__merit-label">加功德</span>' +
              '<b class="profile__merit-count" id="profileMeritCount">0</b>' +
            '</button>' +
            '<button class="btn-glass profile__logout" id="profileLogoutBtn" type="button">退出</button>' +
          '</div>' +
        '</div>' +
      '</aside>';
    document.body.appendChild(wrap);

    wrap.querySelector('#profileClose').addEventListener('click', close);
    wrap.addEventListener('click', function (e) {
      if (e.target === wrap) close();
    });
    wrap.querySelector('#profileHeroClip').addEventListener('click', function () {
      openEntity(current());
    });
    /* 左侧点击非图片区域（图片以外、分页器以外）关闭浮层，与其它详情一致 */
    wrap.querySelector('.profile__media').addEventListener('click', function (e) {
      var t = e.target;
      if (t.closest && (t.closest('#profileHeroClip') || t.closest('.profile__pager'))) return;
      close();
    });
    wrap.querySelector('#profileFav').addEventListener('click', function (e) {
      e.stopPropagation();
      var item = current();
      if (!item) return;
      fav().remove(item).then(render, function () {});
    });
    UI.$$('.profile__pager .pager__btn', wrap).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var items = list();
        if (items.length < 2) return;
        state.index = (state.index + (+btn.dataset.step) + items.length) % items.length;
        renderPreview();
      });
    });
    UI.$$('.profile__tab', wrap).forEach(function (tab) {
      tab.addEventListener('click', function () {
        state.kind = tab.dataset.kind;
        state.index = 0;
        render();
      });
    });
    wrap.querySelector('#profileEditBtn').addEventListener('click', openEdit);
    wrap.querySelector('#profileLogoutBtn').addEventListener('click', doLogout);
    if (window.Merit && window.Merit.bindProfile) window.Merit.bindProfile(wrap);
    state.built = true;
  }

  function list() {
    var items = (fav() ? fav().list() : []).filter(function (x) { return x.entity === state.kind; });
    var m = liveMaps[state.kind];
    if (!m) return [];                 /* 现记录还没拉回来：先空白，不闪死卡也不闪「还没有收藏」 */
    if (!liveOk[state.kind]) return items;  /* 列表拉取失败：退回快照，至少不丢收藏 */
    return items.filter(function (x) { return !!m[x.id]; }).map(function (x) {
      var rec = m[x.id];
      return { entity: x.entity, id: x.id, name: rec.name || x.name, img: x.img, createdAt: x.createdAt };
    });
  }

  function current() {
    var items = list();
    if (!items.length) return null;
    if (state.index >= items.length) state.index = 0;
    return items[state.index];
  }

  function renderHeader() {
    var root = node();
    if (!root) return;
    root.querySelector('#profileName').textContent = auth().displayName() || '用户';
    root.querySelector('#profileEmail').textContent = '邮箱：' + (auth().email() || '—');
  }

  function renderPreview() {
    var root = node();
    if (!root) return;
    var item = current();
    var img = root.querySelector('#profileHero');
    var empty = root.querySelector('#profileEmpty');
    var favBtn = root.querySelector('#profileFav');
    var title = root.querySelector('#profileTitle');
    var pager = root.querySelector('#profilePager');
    var items = list();

    if (!item) {
      img.classList.remove('profile__hero--mural');
      img.removeAttribute('src');
      img.style.visibility = 'hidden';
      empty.style.display = liveMaps[state.kind] ? 'flex' : 'none';
      favBtn.hidden = true;
      title.textContent = '';
      pager.style.visibility = 'hidden';
      return;
    }
    img.classList.toggle('profile__hero--mural', item.entity === 'mural');
    img.style.visibility = 'visible';
    img.src = imgOf(item);
    empty.style.display = 'none';
    favBtn.hidden = false;
    title.textContent = item.name || '';
    pager.style.visibility = 'visible';
    root.querySelector('#profileCur').textContent = state.index + 1;
    root.querySelector('#profileTotal').textContent = items.length;
  }

  function renderGrid() {
    var root = node();
    if (!root) return;
    var items = list();
    var grid = root.querySelector('#profileGrid');
    var empty = root.querySelector('#profileEmptyGrid');
    UI.$$('.profile__tab', root).forEach(function (tab) {
      var on = tab.dataset.kind === state.kind;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (!items.length) {
      grid.innerHTML = '';
      empty.hidden = !liveMaps[state.kind];
      return;
    }
    empty.hidden = true;
    grid.innerHTML = items.map(function (it, i) {
      /* 壁画截图带白边：收藏缩略图同样放大 8px，容器四边各裁 4px */
      var isMural = it.entity === 'mural';
      var src = imgOf(it);
      return '<button class="profile-card' + (i === state.index ? ' is-active' : '') + '" type="button" data-index="' + i + '" title="' + esc(it.name) + '">' +
        '<span class="profile-card__img' + (isMural ? ' profile-card__img--mural' : '') + '"' +
          (isMural ? '' : ' style="background-image:url(' + esc(src) + ')"') + '>' +
          (isMural ? '<img alt="" src="' + esc(src) + '">' : '') +
        '</span>' +
        '<span class="profile-card__name">' + esc(it.name || '—') + '</span>' +
      '</button>';
    }).join('');
    UI.$$('.profile-card', grid).forEach(function (card) {
      card.addEventListener('click', function () {
        state.index = +card.dataset.index;
        render();
      });
      card.addEventListener('dblclick', function () {
        state.index = +card.dataset.index;
        openEntity(current());
      });
    });
    /* 手机端收藏栅格与详情画廊同一套：按容器实测列数列宽（间距 10、卡宽 88–140） */
    if (UI.layoutGalleries) UI.layoutGalleries(root);
    probe(items);
  }

  function render() {
    if (!state.open) return;
    renderHeader();
    renderGrid();
    renderPreview();
  }

  function open() {
    if (!auth() || !auth().hasSession()) {
      auth().openLogin('login');
      return;
    }
    /* 关闭后的同一次点按可能穿透到底层，短暂忽略重开 */
    if (Date.now() - state.closedAt < 400) return;
    build();
    var root = node();
    render();
    root.classList.add('is-open');
    root.setAttribute('aria-hidden', 'false');
    document.body.classList.add('profile-open');
    state.open = true;
    window.requestAnimationFrame(function () { root.classList.add('is-in'); });
    fav().load(true).then(refreshLive, refreshLive);
  }

  function close() {
    if (!state.open) return;
    var root = node();
    root.classList.remove('is-in');
    root.classList.remove('is-open');
    root.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('profile-open');
    state.open = false;
    state.closedAt = Date.now();
  }

  function scrollPos(root) {
    var panelScroll = root && root.querySelector('.profile__scroll');
    return { root: root ? root.scrollTop : 0, panel: panelScroll ? panelScroll.scrollTop : 0 };
  }

  function scrollToPos(root, pos) {
    if (!root || !pos) return;
    root.scrollTop = pos.root || 0;
    var panelScroll = root.querySelector('.profile__scroll');
    if (panelScroll) panelScroll.scrollTop = pos.panel || 0;
  }

  /* 从收藏进入的详情关闭后回到个人主页，并恢复列表滚动位置。
     直接呈现、不做淡入/位移：避免详情关闭瞬间露出底层 tab 再切回收藏的闪跳 */
  function reopenAt(pos) {
    if (state.open) return;
    if (!auth() || !auth().hasSession()) return;
    build();
    var root = node();
    render();
    refreshLive();
    root.classList.add('is-instant');
    root.classList.add('is-open');
    root.classList.add('is-in');
    scrollToPos(root, pos);
    root.setAttribute('aria-hidden', 'false');
    document.body.classList.add('profile-open');
    state.open = true;
    state.reopenedAt = Date.now();
    window.requestAnimationFrame(function () {
      scrollToPos(root, pos);
      root.classList.remove('is-instant');
    });
  }

  /* iOS Safari：fixed 关闭键在可滚动浮层里偶尔收不到 click，按触点坐标兜底；
     只在原地轻点时生效，滚动结束恰好停在按钮上不误关 */
  var closeTouchStart = null;
  document.addEventListener('touchstart', function (e) {
    closeTouchStart = (e.touches && e.touches.length === 1)
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() }
      : null;
  }, { passive: true });
  document.addEventListener('touchend', function (e) {
    var s = closeTouchStart;
    closeTouchStart = null;
    if (!state.open || !s) return;
    /* 从收藏进详情再关闭：这一次点按的 touchdown 早于个人主页重开，
       它的落点往往正压在右上角关闭键上，不能让同一次点按把刚重开的主页又关掉 */
    if (state.reopenedAt && s.t < state.reopenedAt) return;
    if (state.edit && state.edit.classList.contains('is-open')) return;
    var t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    if (Math.abs(t.clientX - s.x) > 12 || Math.abs(t.clientY - s.y) > 12 || Date.now() - s.t > 500) return;
    var btn = node() && node().querySelector('#profileClose');
    if (!btn) return;
    var r = btn.getBoundingClientRect();
    var pad = 10;
    if (t.clientX < r.left - pad || t.clientX > r.right + pad ||
        t.clientY < r.top - pad || t.clientY > r.bottom + pad) return;
    e.preventDefault();
    close();
  }, { passive: false });

  function openEntity(item) {
    if (!item) return;
    var pos = scrollPos(node());
    close();
    var tab = item.entity === 'person' ? 'deity' : 'mural';
    var mod = window.Tabs && (item.entity === 'person' ? window.Tabs.figure : window.Tabs.mural);
    var btn = document.querySelector('.nav__tab[data-tab="' + tab + '"]');
    if (btn) btn.click();
    window.MuralAPI.get(item.entity, item.id).then(function (fresh) {
      if (fresh && mod && mod.openDetail) {
        pendingReturn = pos;
        mod.openDetail(fresh, null);
        /* 详情层 400ms 内抑制重开时不会有 open 事件，兜底退回收藏 */
        window.setTimeout(function () {
          if (pendingReturn !== pos) return;
          pendingReturn = null;
          if (!(UI.isDetailOpen && UI.isDetailOpen())) reopenAt(pos);
        }, 1200);
      } else {
        reopenAt(pos);
        if (UI.toast) UI.toast('内容已不存在');
      }
    }, function () {
      reopenAt(pos);
      if (UI.toast) UI.toast('内容加载失败');
    });
  }

  /* 只有从收藏打开的那一链详情，关闭后才回到收藏 */
  window.addEventListener('mural:detail', function (e) {
    var d = e.detail || {};
    if (d.action === 'open') {
      if (pendingReturn !== null) { returnPos = pendingReturn; pendingReturn = null; }
      return;
    }
    if (d.action !== 'close' || returnPos === null) return;
    var pos = returnPos;
    returnPos = null;
    reopenAt(pos);
  });

  /* ------------------------------ 编辑资料 ------------------------------ */
  function buildEdit() {
    if (state.edit) return state.edit;
    var wrap = document.createElement('div');
    wrap.className = 'modal profile-edit';
    wrap.id = 'profileEdit';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.innerHTML =
      '<div class="modal__panel">' +
        '<header class="modal__head">' +
          '<h2 class="modal__title">编辑资料</h2>' +
          '<button class="btn-icon modal__close" type="button" id="profileEditClose" aria-label="关闭">' +
            '<svg class="ico ico--28"><use href="#i-close"></use></svg>' +
          '</button>' +
        '</header>' +
        '<div class="modal__body auth-body">' +
          '<div class="auth-row">' +
            '<label class="auth-row__label" for="profileNick">昵称<i>*</i></label>' +
            '<span class="auth-input"><input id="profileNick" type="text" maxlength="50" autocomplete="nickname" placeholder="请输入"></span>' +
          '</div>' +
          '<div class="auth-row">' +
            '<label class="auth-row__label" for="profilePwd">新密码</label>' +
            '<span class="auth-input"><input id="profilePwd" type="password" autocomplete="new-password" placeholder="留空则不修改"></span>' +
          '</div>' +
          '<p class="auth-error" id="profileEditError" hidden></p>' +
        '</div>' +
        '<footer class="modal__foot">' +
          '<button class="btn-glass modal__submit" id="profileEditSave" type="button">保存</button>' +
        '</footer>' +
      '</div>';
    document.body.appendChild(wrap);
    state.edit = wrap;
    wrap.querySelector('#profileEditClose').addEventListener('click', closeEdit);
    wrap.addEventListener('click', function (e) { if (e.target === wrap) closeEdit(); });
    wrap.querySelector('#profileEditSave').addEventListener('click', saveEdit);
    wrap.querySelector('#profilePwd').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); saveEdit(); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || !wrap.classList.contains('is-open')) return;
      e.stopPropagation();
      closeEdit();
    }, true);
    return wrap;
  }

  function openEdit() {
    var wrap = buildEdit();
    var nick = wrap.querySelector('#profileNick');
    var pwd = wrap.querySelector('#profilePwd');
    var err = wrap.querySelector('#profileEditError');
    nick.value = auth().nickname() || auth().displayName() || '';
    pwd.value = '';
    err.hidden = true;
    err.textContent = '';
    err.classList.remove('is-ok');
    wrap.classList.add('is-open');
    wrap.setAttribute('aria-hidden', 'false');
    window.requestAnimationFrame(function () { wrap.classList.add('is-in'); });
    window.setTimeout(function () { nick.focus({ preventScroll: true }); }, 120);
  }

  function closeEdit() {
    if (!state.edit) return;
    state.edit.classList.remove('is-in');
    state.edit.classList.remove('is-open');
    state.edit.setAttribute('aria-hidden', 'true');
  }

  function editError(msg, ok) {
    var err = state.edit.querySelector('#profileEditError');
    err.hidden = false;
    err.textContent = msg;
    err.classList.toggle('is-ok', !!ok);
  }

  function saveEdit() {
    var wrap = state.edit;
    var nick = wrap.querySelector('#profileNick').value.trim();
    var pwd = wrap.querySelector('#profilePwd').value;
    var btn = wrap.querySelector('#profileEditSave');
    if (!nick) { editError('请填写昵称'); return; }
    if (nick.length > 50) { editError('昵称最多 50 个字符'); return; }
    if (pwd && pwd.length < 6) { editError('密码至少 6 位'); return; }
    btn.disabled = true;
    btn.textContent = '保存中…';
    auth().updateProfile({ nickname: nick, password: pwd || '' }).then(function () {
      btn.disabled = false;
      btn.textContent = '保存';
      closeEdit();
      renderHeader();
      if (UI.toast) UI.toast('资料已更新');
    }, function (err) {
      btn.disabled = false;
      btn.textContent = '保存';
      editError(err.message || '保存失败');
    });
  }

  function doLogout() {
    auth().logout().then(function () {
      closeEdit();
      close();
      if (UI.toast) UI.toast('已退出登录');
    });
  }

  window.addEventListener('mural:auth', function () {
    if (!state.open) return;
    if (!auth().hasSession()) { close(); return; }
    render();
  });
  window.addEventListener('mural:fav', function () {
    render();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !state.open) return;
    if (state.edit && state.edit.classList.contains('is-open')) return;
    var am = document.getElementById('authModal');
    if (am && am.classList.contains('is-open')) return;
    close();
  }, true);

  window.MuralProfile = {
    open: open,
    close: close,
    isOpen: function () { return state.open; }
  };
})();
