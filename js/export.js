/* =============================================================================
 * 观·藏密壁画 — 数据导出
 * 把站点当前数据（含增删改后的最新状态）导出为 5 个子表的 xlsx，
 * 列结构与本地《藏密神明数据表-数据版.xlsx》的人物/教派/寺庙/事件/壁画表对应。
 * 无第三方依赖：手写最小 xlsx（ZIP store + inlineStr）。
 * ========================================================================== */
(function () {
  'use strict';

  var API = window.MuralAPI;

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function stampFile() {
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '_' + pad2(d.getHours()) + pad2(d.getMinutes());
  }
  function stampText() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function abs(u) {
    if (!u) return '';
    if (/^(https?:|data:|file:)/i.test(u)) return u;
    return location.origin + '/' + String(u).replace(/^\.?\//, '');
  }
  function arr(v) { return Array.isArray(v) ? v : []; }

  /* ------------------------------ 关系解析 ------------------------------ */
  function normSrc(u) {
    return String(u == null ? '' : u).replace(/^\.?\//, '');
  }

  function makeLookup() {
    var ctx = { persons: [], temples: [], sects: [], events: [], murals: [] };
    function index(list) {
      var map = {};
      list.forEach(function (x) { map[x.id] = x; });
      return map;
    }
    function reload() {
      return Promise.all([
        API.list('person'), API.list('temple'), API.list('sect'), API.list('event'), API.list('mural')
      ]).then(function (res) {
        ctx.persons = res[0].items || [];
        ctx.temples = res[1].items || [];
        ctx.sects = res[2].items || [];
        ctx.events = res[3].items || [];
        ctx.murals = res[4].items || [];
        ctx.personIndex = index(ctx.persons);
        ctx.templeIndex = index(ctx.temples);
        ctx.sectIndex = index(ctx.sects);
        ctx.eventIndex = index(ctx.events);
        return ctx;
      });
    }
    function nameOf(map, id) {
      var hit = id && map[id];
      return hit ? hit.name : '';
    }
    function namesOf(map, ids) {
      return arr(ids).map(function (id) { return nameOf(map, id); }).filter(Boolean).join('、');
    }
    /* 主图 = images[0]（设为主图会把该壁画图片前置）；
       没有手动设主图时，展示用「首张关联壁画」兜底，标注为默认首图 */
    function firstMuralOf(entity, id) {
      var list = ctx.murals;
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        var own = entity === 'temple' ? m.templeId === id : arr(m.personIds).indexOf(id) >= 0;
        if (own && (arr(m.images)[0] || m.thumb)) return m;
      }
      return null;
    }
    function mainSourceOf(entity, item) {
      var src = normSrc(arr(item.images)[0] || item.thumb || '');
      if (src) {
        var hit = ctx.murals.filter(function (m) {
          return arr(m.images).some(function (u) { return normSrc(u) === src; });
        })[0];
        return hit ? hit.name : '自有图片';
      }
      var fm = firstMuralOf(entity, item.id);
      return fm ? fm.name + '（默认首图）' : '';
    }
    return { ctx: ctx, reload: reload, nameOf: nameOf, namesOf: namesOf, mainSourceOf: mainSourceOf };
  }

  /* ------------------------------ sheet 定义 ------------------------------ */
  function sheetsOf(L) {
    var ctx = L.ctx;
    var ts = stampText();

    var PERSON = [
      '人物编号*', '人物名称*', '人物别名', '封号/尊号', '身份类型*', '所属教派',
      '出生年代原文', '出生年代排序值', '出生年代精度', '人物简介', '壁画绘画特点',
      '资料来源', '备注', '人物3d建模', '人物3d建模缩略图', '主图来源', '', '更新时间', '藏文名'
    ];
    var SECT = [
      '教派编号*', '教派名称*', '创派人', '创派年代原文', '创派年代排序值', '创派年代精度',
      '教派祖寺', '寺庙数量', '活佛数量', '教派简介', '教派图片', '资料来源', '备注',
      '图片缩略图', '更新时间'
    ];
    var TEMPLE = [
      '寺庙编号*', '寺庙名称*', '创建人', '所属教派', '创建年代原文', '创建年代排序值',
      '创建年代精度', '寺庙所在地区', '纬度', '经度', '寺庙简介', '寺庙图片', '资料来源',
      '备注', '图片缩略图', '主图来源', '更新时间'
    ];
    var EVENT = [
      '事件编号*', '事件名称*', '发生年代原文', '发生年代排序值', '发生年代精度', '发生地区',
      '事件简介', '资料来源', '备注', '关联人物', '更新时间'
    ];
    var MURAL = [
      '壁画编号*', '壁画名称', '壁画图片*', '存放寺庙', '存放位置', '主要绘制人物',
      '绘制年代原文', '绘制年代排序值', '绘制年代精度', '题材分类', '绘画流派',
      '资料来源', '备注', '绘制事件', '壁画图像缩略图', '保存程度', '更新时间'
    ];

    return [
      {
        name: '人物表', headers: PERSON,
        widths: [10, 18, 20, 14, 10, 12, 16, 12, 10, 50, 40, 24, 20, 26, 22, 22, 6, 20, 24],
        rows: ctx.persons.map(function (p) {
          return [
            p.id, p.name, p.aliases, p.honorific, API.enumLabel('identity', p.identityId),
            L.nameOf(ctx.sectIndex, p.sectId), p.eraText, p.birthYear, p.eraPrecision,
            p.intro, p.muralStyle, arr(p.sources).join('、'), p.note, p.model3dUrl, '',
            L.mainSourceOf('person', p), '', ts, p.tibetanName || ''
          ];
        })
      },
      {
        name: '教派表', headers: SECT,
        widths: [10, 16, 14, 18, 12, 10, 14, 10, 10, 60, 26, 24, 30, 22, 20],
        rows: ctx.sects.map(function (s) {
          return [
            s.id, s.name, L.nameOf(ctx.personIndex, s.founder), s.eraText, s.foundedYear,
            s.eraPrecision, L.nameOf(ctx.templeIndex, s.motherTemple), s.templeCount, s.buddhaCount,
            s.intro, abs(arr(s.images)[0]), arr(s.sources).join('、'), s.note, abs(s.thumb), ts
          ];
        })
      },
      {
        name: '寺庙表', headers: TEMPLE,
        widths: [10, 18, 14, 12, 24, 12, 10, 12, 10, 10, 60, 26, 24, 30, 22, 22, 20],
        rows: ctx.temples.map(function (t) {
          return [
            t.id, t.name, L.nameOf(ctx.personIndex, t.builder), L.nameOf(ctx.sectIndex, t.sectId),
            t.eraText, t.builtYear, t.eraPrecision, API.regionName(t.regionId), t.lat, t.lng,
            t.intro, abs(arr(t.images)[0]), arr(t.sources).join('、'), t.note, abs(t.thumb),
            L.mainSourceOf('temple', t), ts
          ];
        })
      },
      {
        name: '事件表', headers: EVENT,
        widths: [10, 30, 20, 12, 10, 12, 60, 24, 30, 30, 20],
        rows: ctx.events.map(function (e) {
          return [
            e.id, e.name, e.eraText, e.year, e.eraPrecision, API.regionName(e.regionId), e.intro,
            arr(e.sources).join('、'), e.note, L.namesOf(ctx.personIndex, e.personIds), ts
          ];
        })
      },
      {
        name: '壁画表', headers: MURAL,
        widths: [10, 26, 30, 14, 26, 22, 20, 12, 10, 12, 16, 24, 30, 26, 22, 10, 20],
        rows: ctx.murals.map(function (m) {
          return [
            m.id, m.name, abs(arr(m.images)[0]), L.nameOf(ctx.templeIndex, m.templeId), m.location,
            L.namesOf(ctx.personIndex, m.personIds), m.eraText, m.period, m.eraPrecision,
            API.enumLabel('subject', m.subjectId), API.enumLabel('artSchool', m.artSchoolId),
            arr(m.sources).join('、'), m.note, L.namesOf(ctx.eventIndex, m.eventIds),
            abs(m.thumb), API.enumLabel('condition', m.conditionId), ts
          ];
        })
      }
    ];
  }

  /* ------------------------------ 最小 xlsx ------------------------------ */
  var CRC_TABLE = (function () {
    var t = [], c, n, k;
    for (n = 0; n < 256; n++) {
      c = n;
      for (k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  var DOS_DATE = (46 << 9) | (1 << 5) | 1;

  function zipStore(files) {
    var enc = new TextEncoder();
    var parts = [], central = [], offset = 0;
    files.forEach(function (f) {
      var name = enc.encode(f.name);
      var data = f.data;
      var crc = crc32(data);
      var local = new Uint8Array(30 + name.length);
      var dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true);
      dv.setUint16(10, 0, true);
      dv.setUint16(12, DOS_DATE, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, name.length, true);
      dv.setUint16(28, 0, true);
      local.set(name, 30);

      var cd = new Uint8Array(46 + name.length);
      var cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, DOS_DATE, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      cd.set(name, 46);

      parts.push(local, data);
      central.push(cd);
      offset += local.length + data.length;
    });

    var cdSize = central.reduce(function (n, c) { return n + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob(parts.concat(central, [eocd]), {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  function xmlEsc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function colLetters(n) {
    var s = '';
    while (n > 0) {
      var m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function cellXml(col, row, v) {
    if (v === null || v === undefined || v === '') return '';
    var ref = colLetters(col) + row;
    if (typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '"><v>' + v + '</v></c>';
    if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) {
      return '<c r="' + ref + '"><v>' + v + '</v></c>';
    }
    return '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(v) + '</t></is></c>';
  }

  function sheetXml(sheet) {
    var cols = sheet.widths.map(function (w, i) {
      return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>';
    }).join('');
    var rows = [];
    rows.push('<row r="1">' + sheet.headers.map(function (h, i) {
      return h === '' ? '' : '<c r="' + colLetters(i + 1) + '1" t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(h) + '</t></is></c>';
    }).join('') + '</row>');
    sheet.rows.forEach(function (row, ri) {
      var r = ri + 2;
      rows.push('<row r="' + r + '">' + row.map(function (v, ci) {
        return cellXml(ci + 1, r, v);
      }).join('') + '</row>');
    });
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<cols>' + cols + '</cols>' +
      '<sheetData>' + rows.join('') + '</sheetData></worksheet>';
  }

  function workbookBlob(sheets) {
    var enc = new TextEncoder();
    function file(name, text) { return { name: name, data: enc.encode(text) }; }

    var contentTypes =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map(function (s, i) {
        return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
      }).join('') +
      '</Types>';

    var rels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';

    var workbook =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' + sheets.map(function (s, i) {
        return '<sheet name="' + xmlEsc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
      }).join('') + '</sheets></workbook>';

    var workbookRels =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map(function (s, i) {
        return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
      }).join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';

    var styles =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border/></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '<dxfs count="0"/>' +
      '</styleSheet>';

    var files = [
      file('[Content_Types].xml', contentTypes),
      file('_rels/.rels', rels),
      file('xl/workbook.xml', workbook),
      file('xl/_rels/workbook.xml.rels', workbookRels),
      file('xl/styles.xml', styles)
    ];
    sheets.forEach(function (s, i) {
      files.push(file('xl/worksheets/sheet' + (i + 1) + '.xml', sheetXml(s)));
    });
    return zipStore(files);
  }

  function save(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /* ------------------------------ 对外 ------------------------------ */
  function exportAll() {
    var L = makeLookup();
    return L.reload().then(function () {
      var sheets = sheetsOf(L);
      var blob = workbookBlob(sheets);
      save(blob, '藏密神明数据_' + stampFile() + '.xlsx');
      return sheets.map(function (s) { return s.name + ' ' + s.rows.length + ' 行'; });
    });
  }

  function bind() {
    var btn = document.getElementById('exportBtn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      btn.disabled = true;
      window.UI.toast('正在导出 5 个子表…');
      exportAll().then(function (summary) {
        btn.disabled = false;
        window.UI.toast('已导出：' + summary.join('，'));
      }).catch(function (err) {
        btn.disabled = false;
        window.UI.toast('导出失败：' + (err && err.message ? err.message : err));
      });
    });
  }

  window.ExportData = {
    exportAll: exportAll,
    buildSheets: function () {
      var L = makeLookup();
      return L.reload().then(function () { return sheetsOf(L); });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();