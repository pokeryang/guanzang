/* 地球视图：原生 WebGL 球体（无第三方库）。地图缩到最小时淡入，可拖动旋转、点击进入地图 */
(function () {
  'use strict';

  var VS = [
    'attribute vec3 aPos;',
    'attribute vec2 aUv;',
    'uniform mat4 uMvp;',
    'uniform mat4 uRot;',
    'varying vec2 vUv;',
    'varying vec3 vNormal;',
    'void main() {',
    '  vec4 p = uRot * vec4(aPos, 1.0);',
    '  vNormal = p.xyz;',
    '  vUv = aUv;',
    '  gl_Position = uMvp * p;',
    '}'
  ].join('\n');

  var FS = [
    'precision mediump float;',
    'uniform sampler2D uTex;',
    'varying vec2 vUv;',
    'varying vec3 vNormal;',
    'void main() {',
    '  vec3 n = normalize(vNormal);',
    '  vec3 l = normalize(vec3(-0.5, 0.42, 0.8));',
    '  float diff = clamp(dot(n, l), 0.0, 1.0);',
    '  vec3 tex = texture2D(uTex, vUv).rgb;',
    '  vec3 col = tex * (0.16 + 0.86 * diff);',
    '  float rim = pow(1.0 - clamp(dot(n, vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 3.0);',
    '  col += vec3(0.28, 0.5, 0.85) * rim * 0.5;',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  var FOV = 36 * Math.PI / 180;
  var CAM_D = 3;
  var RAD = 0.7 * Math.tan(FOV / 2) * CAM_D;

  function mat4() { return new Float32Array(16); }

  function mul(a, b) {
    var o = new Float32Array(16);
    for (var c = 0; c < 4; c++) {
      for (var r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] +
          a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }

  function perspective(fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2);
    var o = mat4();
    o[0] = f / aspect;
    o[5] = f;
    o[10] = (far + near) / (near - far);
    o[11] = -1;
    o[14] = (2 * far * near) / (near - far);
    return o;
  }

  function rotX(a) {
    var c = Math.cos(a), s = Math.sin(a), o = mat4();
    o[0] = 1; o[5] = c; o[6] = s; o[9] = -s; o[10] = c; o[15] = 1;
    return o;
  }

  function rotY(a) {
    var c = Math.cos(a), s = Math.sin(a), o = mat4();
    o[0] = c; o[2] = -s; o[5] = 1; o[8] = s; o[10] = c; o[15] = 1;
    return o;
  }

  function create(el, opts) {
    opts = opts || {};
    if (!el || !window.WebGLRenderingContext) return null;

    var box = document.createElement('div');
    box.className = 'temple__globe';
    box.setAttribute('aria-hidden', 'true');
    var canvas = document.createElement('canvas');
    box.appendChild(canvas);
    el.appendChild(box);

    var gl = canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: true }) ||
             canvas.getContext('experimental-webgl');
    if (!gl) { box.remove(); return null; }

    function compile(type, src) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    }

    var vs = compile(gl.VERTEX_SHADER, VS);
    var fs = compile(gl.FRAGMENT_SHADER, FS);
    if (!vs || !fs) { box.remove(); return null; }
    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { box.remove(); return null; }

    /* ---------- 经纬网格球体 ---------- */
    var SEG_W = 96, SEG_H = 48;
    var pos = new Float32Array((SEG_W + 1) * (SEG_H + 1) * 3);
    var uv = new Float32Array((SEG_W + 1) * (SEG_H + 1) * 2);
    var idx = new Uint16Array(SEG_W * SEG_H * 6);
    var k = 0, k2 = 0, k3 = 0;
    for (var iy = 0; iy <= SEG_H; iy++) {
      var phi = Math.PI / 2 - (iy / SEG_H) * Math.PI;
      var cy = Math.cos(phi), sy = Math.sin(phi);
      for (var ix = 0; ix <= SEG_W; ix++) {
        var lam = -Math.PI + (ix / SEG_W) * Math.PI * 2;
        pos[k++] = cy * Math.sin(lam);
        pos[k++] = sy;
        pos[k++] = cy * Math.cos(lam);
        uv[k2++] = ix / SEG_W;
        uv[k2++] = iy / SEG_H;
      }
    }
    for (var y = 0; y < SEG_H; y++) {
      for (var x = 0; x < SEG_W; x++) {
        var a = y * (SEG_W + 1) + x;
        var b = a + SEG_W + 1;
        idx[k3++] = a; idx[k3++] = b; idx[k3++] = a + 1;
        idx[k3++] = a + 1; idx[k3++] = b; idx[k3++] = b + 1;
      }
    }

    var vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
    var ubo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, ubo);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    var ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);

    var aPos = gl.getAttribLocation(prog, 'aPos');
    var aUv = gl.getAttribLocation(prog, 'aUv');
    var uMvp = gl.getUniformLocation(prog, 'uMvp');
    var uRot = gl.getUniformLocation(prog, 'uRot');
    var uTex = gl.getUniformLocation(prog, 'uTex');

    /* ---------- 纹理 / 投影 ---------- */
    var tex = gl.createTexture();
    var ready = false;
    var img = new Image();
    img.onload = function () {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      ready = true;
      if (on) start();
    };
    img.crossOrigin = 'anonymous';
    img.src = opts.texture;

    var yaw = opts.yaw != null ? opts.yaw : -1.56;
    var pitch = opts.pitch != null ? opts.pitch : 0.16;
    var camK = 1;   /* 取景倍率：1 = 完整地球取景，>1 推近球面（用于与地图比例尺对齐） */
    var on = false;
    var raf = 0;
    var lastTs = 0;
    var lastInput = 0;
    var mvp = null;

    function resize() {
      var w = el.clientWidth || 1920;
      var h = el.clientHeight || 1080;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var cw = Math.round(w * dpr), ch = Math.round(h * dpr);
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      var p = perspective(FOV, w / h, 0.1, 20);
      var view = mat4();
      view[0] = view[5] = view[10] = view[15] = 1;
      view[14] = -CAM_D;
      var model = mat4();
      model[0] = model[5] = model[10] = RAD * camK;
      model[15] = 1;
      mvp = mul(p, mul(view, model));
      if (on && ready) draw(0);
    }

    function rotation() {
      return mul(rotX(pitch), rotY(yaw));
    }

    function draw(dt) {
      if (!ready || !mvp) return;
      if (!dragging && Date.now() - lastInput > 2200) yaw += dt * 0.045;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(prog);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(uTex, 0);
      gl.uniformMatrix4fv(uMvp, false, mvp);
      gl.uniformMatrix4fv(uRot, false, rotation());
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, ubo);
      gl.enableVertexAttribArray(aUv);
      gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
    }

    function frame(ts) {
      if (!on) { raf = 0; return; }
      var dt = lastTs ? Math.min((ts - lastTs) / 1000, 0.05) : 0.016;
      lastTs = ts;
      draw(dt);
      raf = window.requestAnimationFrame(frame);
    }

    function start() {
      if (raf) return;
      lastTs = 0;
      raf = window.requestAnimationFrame(frame);
    }

    function stop() {
      if (raf) window.cancelAnimationFrame(raf);
      raf = 0;
    }

    /* ---------- 交互：拖动旋转 / 点击进入地图 ---------- */
    var dragging = false;
    var sx = 0, sy = 0, lx = 0, ly = 0, moved = 0;

    function worldToObject(v) {
      var cp = Math.cos(-pitch), sp = Math.sin(-pitch);
      var y1 = cp * v[1] - sp * v[2];
      var z1 = sp * v[1] + cp * v[2];
      var cy = Math.cos(-yaw), syw = Math.sin(-yaw);
      return [cy * v[0] + syw * z1, y1, -syw * v[0] + cy * z1];
    }

    function pick(clientX, clientY) {
      var r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      var nx = ((clientX - r.left) / r.width) * 2 - 1;
      var ny = 1 - ((clientY - r.top) / r.height) * 2;
      var th = Math.tan(FOV / 2);
      var dx = nx * th * (r.width / r.height);
      var dy = ny * th;
      var dz = -1;
      var len = Math.sqrt(dx * dx + dy * dy + 1);
      dx /= len; dy /= len; dz /= len;
      var b = CAM_D * dz;
      var R = RAD * camK;
      var c = CAM_D * CAM_D - R * R;
      var disc = b * b - c;
      if (disc < 0) return null;
      var t = -b - Math.sqrt(disc);
      if (t < 0) return null;
      var obj = worldToObject([dx * t / R, dy * t / R, (CAM_D + dz * t) / R]);
      var lat = Math.asin(Math.max(-1, Math.min(1, obj[1]))) * 180 / Math.PI;
      var lon = Math.atan2(obj[0], obj[2]) * 180 / Math.PI;
      return { lat: lat, lon: lon };
    }

    function enterAt(clientX, clientY) {
      var hit = pick(clientX, clientY);
      if (!hit) return;
      if (opts.onPick) opts.onPick(hit.lat, hit.lon);
    }

    box.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      dragging = true;
      moved = 0;
      sx = lx = e.clientX;
      sy = ly = e.clientY;
      lastInput = Date.now();
      box.classList.add('is-drag');
      if (box.setPointerCapture) { try { box.setPointerCapture(e.pointerId); } catch (err) {} }
    });
    box.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var dx = e.clientX - lx, dy = e.clientY - ly;
      lx = e.clientX;
      ly = e.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      yaw += dx * 0.0055;
      pitch = Math.max(-0.95, Math.min(0.95, pitch + dy * 0.0055));
      lastInput = Date.now();
    });
    function endDrag(e) {
      if (!dragging) return;
      dragging = false;
      box.classList.remove('is-drag');
      lastInput = Date.now();
      if (moved < 6 && e.type === 'pointerup') enterAt(e.clientX, e.clientY);
    }
    box.addEventListener('pointerup', endDrag);
    box.addEventListener('pointercancel', endDrag);
    box.addEventListener('wheel', function (e) {
      e.preventDefault();
      e.stopPropagation();
      lastInput = Date.now();
      if (e.deltaY < 0) {
        if (opts.onWheel) opts.onWheel(e.deltaY);
        else enterAt(e.clientX, e.clientY);
      }
    }, { passive: false });

    window.addEventListener('resize', function () { if (on) resize(); });

    resize();

    return {
      /* 0 = 完全收起，1 = 完整地球；cam 为取景倍率，球体按地图比例尺缩放，无布尔切换 */
      setProgress: function (p, cam) {
        p = Math.max(0, Math.min(1, p || 0));
        if (cam && Math.abs(cam - camK) > 0.001) {
          camK = cam;
          if (mvp) resize();
        }
        box.style.opacity = p.toFixed(3);
        box.style.visibility = p > 0.002 ? 'visible' : 'hidden';
        box.style.pointerEvents = p > 0.9 ? 'auto' : 'none';
        box.classList.toggle('is-on', p > 0.002);
        box.setAttribute('aria-hidden', p > 0.002 ? 'false' : 'true');
        var run = p > 0.002;
        if (run === on) return;
        on = run;
        if (on) { resize(); if (ready) start(); }
        else stop();
      },
      /* 让指定经纬度正对镜头（与地图中心一致，过渡时两张画面不各转各的） */
      setCenter: function (lat, lng) {
        yaw = -lng * Math.PI / 180;
        pitch = Math.max(-1.2, Math.min(1.2, lat * Math.PI / 180));
        lastInput = Date.now();
      },
      resize: resize,
      el: box
    };
  }

  window.Globe = { create: create };
})();