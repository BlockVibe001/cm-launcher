/* ============================================================
   像素风内置动态壁纸（原创程序化绘制）
   ------------------------------------------------------------
   · 320×180 设计分辨率，CSS 放大时 image-rendering: pixelated
     所有绘制坐标都对齐整数像素，边缘是硬像素，不做平滑
   · 不使用任何 Mojang 贴图 / 图标 / logo，全部由方块拼出来
   · 颜色全部从主题令牌 --accent / --accent-2 / --bg-0 与
     body[data-mode] 推导；切主题立即重绘
   · 对外只暴露 list / paint。paint 每次画一帧：
       paint(canvas, id, { t, px, py, palette })
     t   = 秒（决定云、麦浪、粒子、呼吸）
     px  = -1..1 鼠标横向（视差）
     py  = -1..1 鼠标纵向
     传同一 t 就得到静态首帧，可供缩略图 / 低性能模式使用
   ============================================================ */

(function () {
  'use strict';

  var W = 320;
  var H = 180;
  var TAU = Math.PI * 2;

  /* ---------------- 颜色工具 ---------------- */

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  function parseColor(str) {
    if (!str) return null;
    str = String(str).trim();
    var m = str.match(/^#([0-9a-f]{3,8})$/i);
    if (m) {
      var h = m[1];
      if (h.length === 3) {
        return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
      }
      if (h.length === 6 || h.length === 8) {
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
      }
      return null;
    }
    m = str.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
    if (m) return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])];
    return null;
  }

  function rgba(c, a) {
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + clamp01(a).toFixed(3) + ')';
  }

  function mix(a, b, k) {
    return [
      Math.round(a[0] + (b[0] - a[0]) * k),
      Math.round(a[1] + (b[1] - a[1]) * k),
      Math.round(a[2] + (b[2] - a[2]) * k),
    ];
  }

  function rng(seed) {
    var s = (seed >>> 0) || 0x9e3779b9;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /* ---------------- 基础绘制 ---------------- */

  function fill(c, x, y, w, h, col) {
    x = Math.round(x); y = Math.round(y);
    w = Math.round(w); h = Math.round(h);
    if (w <= 0 || h <= 0) return;
    // 允许直接传 [r,g,b]，避免调用方漏写 rgba() 时 fillStyle 非法、沿用上一个颜色
    if (Object.prototype.toString.call(col) === '[object Array]') col = rgba(col, 1);
    c.fillStyle = col;
    c.fillRect(x, y, w, h);
  }

  function disc(c, cx, cy, rad, col) {
    cx = Math.round(cx); cy = Math.round(cy); rad = Math.round(rad);
    if (rad < 1) { fill(c, cx, cy, 1, 1, col); return; }
    for (var y = -rad; y <= rad; y++) {
      var w = Math.floor(Math.sqrt(rad * rad - y * y + 0.4));
      fill(c, cx - w, cy + y, w * 2 + 1, 1, col);
    }
  }

  /** 方块状柔光：逐行像素圆 + 平滑衰减，不会出现同心圆环 */
  function glow(c, cx, cy, rad, col, a) {
    rad = Math.round(rad);
    cx = Math.round(cx);
    cy = Math.round(cy);
    if (rad < 2) { fill(c, cx, cy, 1, 1, rgba(col, a)); return; }
    c.save();
    c.globalCompositeOperation = 'lighter';
    for (var y = -rad; y <= rad; y++) {
      var w = Math.floor(Math.sqrt(rad * rad - y * y + 0.4));
      if (w < 0) continue;
      var d = Math.min(1, Math.sqrt(w * w + y * y) / rad);
      var aa = a * Math.pow(1 - d, 1.7);
      if (aa < 0.004) continue;
      fill(c, cx - w, cy + y, w * 2 + 1, 1, rgba(col, aa));
    }
    c.restore();
  }

  /** 分层色带天空：25 条硬边横带，像素风的「渐变」 */
  function sky(c, y0, y1, top, mid, low) {
    var bands = Math.max(6, Math.round((y1 - y0) / 3));
    for (var i = 0; i < bands; i++) {
      var k = i / (bands - 1);
      var col = k < 0.62 ? mix(top, mid, k / 0.62) : mix(mid, low, (k - 0.62) / 0.38);
      fill(c, 0, y0 + (y1 - y0) * i / bands, W, (y1 - y0) / bands + 1, rgba(col, 1));
    }
  }

  function starfield(c, seed, count, maxY, col, t, aMin, aMax) {
    var r = rng(seed);
    c.save();
    c.globalCompositeOperation = 'lighter';
    for (var i = 0; i < count; i++) {
      var x = Math.floor(r() * W);
      var y = Math.floor(r() * maxY);
      var big = r() < 0.88 ? 1 : 2;
      var tw = 0.5 + 0.5 * Math.sin(t * 0.6 + i * 1.7);
      var a = aMin + (aMax - aMin) * tw;
      fill(c, x, y, big, big, rgba(col, a));
    }
    c.restore();
  }

  /** 方块山脊：若干像素宽、平顶的柱体拼成剪影；雪只落在峰顶（按绝对高度线） */
  function ridge(c, baseY, amp, step, col, seed, t, drift, capCol) {
    var r = rng(seed);
    var xs = [];
    var ys = [];
    for (var x = -step; x < W + step; x += step) {
      var n = Math.sin((x + drift) * 0.035 + seed * 0.37) * 0.55
        + Math.sin((x + drift) * 0.011 + seed * 1.7) * 0.45;
      xs.push(x);
      ys.push(baseY - Math.round(n * amp + (r() - 0.5) * amp * 0.3));
    }
    // 绝对雪线：高出这条线的山体整块积雪，而不是沿阈值贴一串白点
    var snowY = baseY - Math.round(amp * 0.55);
    for (var i = 0; i < xs.length; i++) {
      var top = ys[i];
      fill(c, xs[i], top, step + 1, H - top, col);
      // 山顶 1px 微亮，先勾勒剪影，避免整片山体糊成一团
      fill(c, xs[i], top, step + 1, 1, rgba(mix(col, [255, 255, 255], 0.10), 0.65));
      if (capCol && top < snowY) {
        // 雪线本身带一点起伏，不是一条水平切线
        var lineY = snowY + Math.round(Math.sin(xs[i] * 0.055 + seed) * 1.5 + r() * 2);
        if (lineY > top) {
          fill(c, xs[i], top, step + 1, lineY - top, rgba(capCol, 0.36));
          fill(c, xs[i], top, step + 1, 1, rgba(capCol, 0.62));     // 峰顶最亮
          fill(c, xs[i], lineY, step + 1, 1, rgba(capCol, 0.18));   // 雪的边缘
          // 零星残雪顺着坡往下挂，雪线不会像一刀切
          if (r() < 0.3) fill(c, xs[i], lineY, step + 1, 1 + Math.round(r() * 3), rgba(capCol, 0.18));
        }
      }
      // 岩壁竖纹理，给平涂的剪影一点体积
      if (i % 3 === 0 && top > snowY + 2) {
        fill(c, xs[i] + step - 1, top + 5, 1, H - top - 5, rgba([0, 0, 0], 0.10));
      }
    }
  }

  /** 方块云：一条薄云带 + 2~4 个云团，底部受光 */
  function clouds(c, seed, t, yA, yB, col, rim, drift, offX, count) {
    var r = rng(seed);
    var n = count || 3;
    for (var i = 0; i < n; i++) {
      var w = 60 + Math.round(r() * 62);
      var y = yA + Math.round(r() * (yB - yA));
      var span = W + 240;
      var x = ((r() * span + t * drift + (offX || 0)) % span) - 120;
      // 云的底带 + 蓬松的上沿：同色合并到一条路径里，避免每 2px 一次 fillRect
      var hi = mix(col, [255, 255, 255], 0.10);
      c.fillStyle = rgba(col, 1);
      c.beginPath();
      c.rect(x, y + 5, w, 3);
      var tops = [];
      for (var cxp = 0; cxp < w; cxp += 2) {
        var u = cxp / w;
        var arc = Math.min(1, Math.sin(u * Math.PI) * 1.5);
        var hh = 2 + Math.round(8 * arc * (0.55 + 0.45 * Math.sin(u * 9 + i * 2.3)) / 2) * 2;
        tops.push(x + cxp, y + 5 - hh, hh);
        c.rect(x + cxp, y + 5 - hh, 2, hh);
      }
      c.fill();
      // 上沿 1px 受光
      c.fillStyle = rgba(hi, 1);
      c.beginPath();
      for (var tp = 0; tp < tops.length; tp += 3) c.rect(tops[tp], tops[tp + 1], 2, 1);
      c.fill();
      // 受光下沿
      fill(c, x + 4, y + 8, w - 8, 1, rgba(rim, 0.42));
      fill(c, x + Math.round(w * 0.3), y + 9, Math.round(w * 0.3), 1, rgba(rim, 0.2));
    }
  }

  /** 像素圆角团块：用于堆出有机的云，而不是一格格方砖 */
  function blob(c, x, y, w, h, col) {
    x = Math.round(x); y = Math.round(y);
    w = Math.round(w); h = Math.round(h);
    if (w < 3 || h < 3) { fill(c, x, y, w, h, col); return; }
    fill(c, x + 1, y, w - 2, h, col);
    fill(c, x, y + 1, w, h - 2, col);
  }

  /** 阴天云层：三层云堆叠，每朵云由若干圆角团块拼成，底部一线受光 */
  function cloudBands(c, seed, t, col, rim, offX) {
    var r = rng(seed);
    var layers = [
      { y: 6, a: 0.30, h: 22, sp: 1.1 },
      { y: 20, a: 0.34, h: 18, sp: 1.8 },
      { y: 34, a: 0.30, h: 14, sp: 2.7 },
    ];
    for (var layer = 0; layer < layers.length; layer++) {
      var L = layers[layer];
      var count = 3 + layer;
      for (var i = 0; i < count; i++) {
        var w = 86 + Math.round(r() * 92);
        var span = W + 300;
        var x = ((r() * span + t * L.sp + (offX || 0) * (0.3 + layer * 0.25)) % span) - 150;
        var baseY = L.y + Math.round(r() * 8);
        var a = L.a - i * 0.012;
        var colA = rgba(col, a);
        // 主体：三行台阶，底边平、上沿略收
        fill(c, x + 6, baseY - 9, w - 12, 9, colA);
        fill(c, x + 2, baseY - 6, w - 4, 6, colA);
        fill(c, x, baseY - 3, w, 3, colA);
        // 上沿 2~4 个圆角团，云才会蓬
        var lumps = 2 + Math.floor(r() * 3);
        for (var k = 0; k < lumps; k++) {
          var lw = Math.round(w * (0.16 + r() * 0.24));
          var lh = 6 + Math.round(r() * 11);
          blob(c, x + Math.round(r() * Math.max(1, w - lw)), baseY - 9 - lh, lw, lh + 3, colA);
        }
        // 底沿受光：断续的 1px，暗示云层下缘
        for (var sx = x + 3; sx < x + w - 3; sx += 3) {
          if (r() < 0.5) fill(c, sx, baseY - 1, 2, 1, rgba(rim, 0.10));
          if (r() < 0.18) fill(c, sx, baseY - 2, 2, 1, rgba(rim, 0.16));
        }
        // 云底的一点暗部，压出体积
        if (r() < 0.5) fill(c, x + 10, baseY - 4, Math.round(w * 0.4), 2, rgba([0, 0, 0], 0.08));
      }
    }
  }

  function bird(c, x, y, col) {
    fill(c, x, y, 1, 1, col);
    fill(c, x + 1, y + 1, 1, 1, col);
    fill(c, x + 2, y, 1, 1, col);
  }

  /** 雪松剪影：一层层变宽的方块三角，雪只落在最顶端 */
  function spruce(c, x, baseY, h, col, capCol) {
    var levels = Math.max(3, Math.round(h / 4));
    var step = h / levels;
    for (var i = 0; i < levels; i++) {
      var y = baseY - h + Math.round(i * step);
      var half = 1 + Math.round(i * step * 0.34);
      fill(c, x - half, y, half * 2 + 1, Math.max(2, Math.round(step) + 1), col);
      if (capCol) {
        if (i === 0) fill(c, x - half, y, half * 2 + 1, 1, rgba(capCol, 0.42));
        else if (i < 3) fill(c, x - half, y, half * 2 + 1, 1, rgba(capCol, 0.13));
      }
    }
  }

  /** 远景麦田：一条连续的麦穗边缘，不画单根长杆（避免「黑刺」） */
  function wheatFringe(c, baseY, col, tip, t) {
    fill(c, 0, baseY - 1, W, 2, rgba(col, 0.9));
    for (var x = 0; x < W; x += 2) {
      var sway = Math.round(Math.sin(t * 0.8 + x * 0.09) * 0.6);
      fill(c, x + sway, baseY - 3, 1, 2, rgba(tip, 0.75));
      if (x % 6 === 0) fill(c, x + sway, baseY - 4, 1, 1, rgba(tip, 0.5));
    }
  }

  /** 麦子：一丛多根；下半直杆 + 上半随风偏移 + 麦穗 + 麦芒 + 垂叶
   *
   * 性能：几何只算一次（按 seed/间距/高度缓存成类型化数组），每帧只做
   *   ① 查预生成的正弦表得到每根 ±1~3px 的摆动量
   *   ② 按颜色分 6 批，一次 beginPath + 多次 rect + 一次 fill
   * 比逐根 fillRect 少两个数量级的样式切换（实测 1800 个 2×2 矩形：
   * 逐条 fillRect ≈ 2.5~4.6ms/帧，整条路径 ≈ 0.30ms/帧）。
   */
  var SIN_N = 512;
  var SIN_T = new Float32Array(SIN_N);
  for (var si = 0; si < SIN_N; si++) SIN_T[si] = Math.sin(si / SIN_N * TAU);

  /** 相位 → 正弦值（查表，避免每帧每根麦子调 Math.sin） */
  function sinQ(a) {
    var k = (a * (SIN_N / TAU)) | 0;
    return SIN_T[((k % SIN_N) + SIN_N) % SIN_N];
  }

  var wheatLayerCache = Object.create(null);

  function wheatLayer(cfg) {
    var key = [
      cfg.seed, cfg.baseY, cfg.spacing, cfg.blades || 1, cfg.hMin, cfg.hVar,
      cfg.baseJitter, cfg.sway, cfg.phase, cfg.skip ? cfg.skip.join('-') : '',
    ].join('|');
    var L = wheatLayerCache[key];
    if (L) return L;

    var r = rng(cfg.seed);
    var blades = cfg.blades || 1;
    var bx = [], top = [], hh = [], ph = [], sAmt = [], leaf = [], leaf2 = [], hlx = [];
    var headW = cfg.headW;
    for (var x = -10; x < W + 10; x += cfg.spacing) {
      if (cfg.skip && x > cfg.skip[0] && x < cfg.skip[1]) continue;
      for (var b = 0; b < blades; b++) {
        var ox = b === 0 ? 0 : Math.round((r() - 0.5) * cfg.spacing * 0.8);
        var jitter = r();
        var h = cfg.hMin + Math.round(r() * cfg.hVar);
        var baseY = cfg.baseY + Math.round((r() - 0.5) * cfg.baseJitter);
        var t0 = baseY - h;
        bx.push(x + ox);
        top.push(t0);
        hh.push(h);
        // 相位项全部在这里算掉：x 的相位固定，jitter 的相位固定，每帧只剩 t 项
        ph.push(x * 0.075 + cfg.phase + jitter * 1.4);
        sAmt.push(cfg.sway * (0.55 + jitter * 0.45));
        leaf.push(jitter > 0.45 ? t0 + Math.round(h * 0.5) : -1);
        leaf2.push(jitter > 0.72 ? 1 : 0);
        hlx.push(x + ox - Math.floor(headW / 2));
      }
    }

    var n = bx.length;
    L = {
      n: n,
      bx: Int16Array.from(bx),
      top: Int16Array.from(top),
      hgt: Int16Array.from(hh),
      ph: Float32Array.from(ph),
      sAmt: Float32Array.from(sAmt),
      leaf: Int16Array.from(leaf),
      leaf2: Uint8Array.from(leaf2),
      hlx: Int16Array.from(hlx),
      sw: Int8Array.from(new Array(n).fill(0)),
    };
    wheatLayerCache[key] = L;
    return L;
  }

  function wheat(c, cfg) {
    var L = wheatLayer(cfg);
    var n = L.n;
    if (!n) return;
    var bx = L.bx, top = L.top, hgt = L.hgt, ph = L.ph, sAmt = L.sAmt, sw = L.sw;
    var headW = cfg.headW, headH = cfg.headH;
    var stalkW = cfg.stalkW || 1;
    var base = cfg.t * 0.7;
    var i, s, hx, ty;

    // ① 每根麦子本帧的摆动量（查表）
    for (i = 0; i < n; i++) sw[i] = Math.round(sinQ(base + ph[i]) * sAmt[i]);

    // ② 按颜色分批：茎 / 茎顶 / 麦穗 / 受光边 / 麦芒 / 垂叶
    c.fillStyle = cfg.stalk;
    c.beginPath();
    for (i = 0; i < n; i++) c.rect(bx[i], top[i] + 6, stalkW, hgt[i] - 6);
    c.fill();

    c.fillStyle = cfg.stalkLit;
    c.beginPath();
    for (i = 0; i < n; i++) {
      s = sw[i];
      c.rect(bx[i] + (s > 0 ? 1 : s < 0 ? -1 : 0), top[i], stalkW, 7);
    }
    c.fill();

    c.fillStyle = cfg.head;
    c.beginPath();
    for (i = 0; i < n; i++) c.rect(L.hlx[i] + sw[i], top[i] - headH + 1, headW, headH);
    c.fill();

    if (cfg.rim) {
      c.fillStyle = rgba(cfg.rim, 0.7);
      c.beginPath();
      for (i = 0; i < n; i++) c.rect(L.hlx[i] + sw[i] + headW - 1, top[i] - headH + 1, 1, headH);
      c.fill();
    }

    c.fillStyle = cfg.awn;
    c.beginPath();
    for (i = 0; i < n; i++) {
      hx = L.hlx[i] + sw[i];
      ty = top[i] - headH;
      c.rect(hx, ty, headW, 1);                                  // 穗顶
      c.rect(hx - 1, ty - 1, 1, 1);                              // 左芒
      c.rect(hx + headW, ty - 1, 1, 1);                          // 右芒
      c.rect(hx + Math.floor(headW / 2), ty - 2, 1, 1);          // 顶芒
    }
    c.fill();

    c.fillStyle = cfg.leaf;
    c.beginPath();
    for (i = 0; i < n; i++) {
      if (L.leaf[i] < 0) continue;
      c.rect(bx[i] - 2, L.leaf[i], 2, 1);
      if (L.leaf2[i]) c.rect(bx[i] - 3, L.leaf[i] + 1, 1, 1);
    }
    c.fill();
  }

  /** 泥土块：底色 + 深浅麻点 + 亮边/暗边 */
  function dirtBlock(c, x, y, w, h, pal, seed) {
    fill(c, x, y, w, h, rgba(pal.base, 1));
    var r = rng(seed);
    var n = Math.round(w * h / 32);
    for (var i = 0; i < n; i++) {
      var bx = x + Math.floor(r() * w);
      var by = y + Math.floor(r() * h);
      fill(c, bx, by, r() < 0.4 ? 2 : 1, 1, rgba(r() < 0.6 ? pal.dark : pal.light, 0.75));
    }
    fill(c, x, y, w, 1, rgba(pal.light, 0.9));
    fill(c, x, y, 1, h, rgba(pal.light, 0.3));
    fill(c, x + w - 1, y, 1, h, rgba(pal.dark, 0.55));
    fill(c, x, y + h - 1, w, 1, rgba(pal.dark, 0.45));
    // 外描边，让方块在麦田里立得住
    fill(c, x, y, w, 1, rgba(mix(pal.dark, [0, 0, 0], 0.35), 0.35));
  }

  /* ---------------- 主题调色 ---------------- */

  function readPalette() {
    var cs = getComputedStyle(document.body);
    var accent = parseColor(cs.getPropertyValue('--accent')) || [34, 197, 94];
    var accent2 = parseColor(cs.getPropertyValue('--accent-2')) || accent;
    var bg0 = parseColor(cs.getPropertyValue('--bg-0')) || [11, 15, 23];
    var mode = document.body.getAttribute('data-mode') || 'dark';
    return {
      accent: accent,
      accent2: accent2,
      base: mode === 'oled' ? [0, 0, 0] : bg0,
      mode: mode,
      light: mode === 'light',
      oled: mode === 'oled',
    };
  }

  /** 由少量主色派生出远 / 中 / 近三层麦色 */
  function wheatTones(base, head, awn, leaf, shadow) {
    return {
      far: {
        stalk: mix(base, shadow, 0.55),
        stalkLit: mix(base, head, 0.5),
        head: mix(head, shadow, 0.28),
        awn: mix(awn, shadow, 0.2),
        leaf: mix(leaf, shadow, 0.5),
      },
      mid: {
        stalk: base,
        stalkLit: mix(base, head, 0.6),
        head: head,
        awn: awn,
        leaf: leaf,
      },
      near: {
        stalk: mix(base, shadow, 0.62),
        stalkLit: mix(base, head, 0.45),
        head: mix(head, shadow, 0.42),
        awn: mix(awn, shadow, 0.3),
        leaf: mix(leaf, shadow, 0.45),
        rim: mix(head, [255, 255, 255], 0.18),
      },
    };
  }

  function wheatPal(P, v) {
    var A = P.accent;
    var light = P.light;
    var o = {};
    var base, head, awn, leaf, shadow;

    if (v === 'night') {
      if (light) {
        o.sky0 = [174, 190, 216]; o.sky1 = [206, 212, 226]; o.sky2 = [232, 232, 236];
        o.cloud = [152, 164, 184]; o.cloudRim = [232, 236, 242];
        o.moon = [252, 252, 246]; o.moonDark = [206, 206, 206];
        o.star = [96, 116, 146];
        o.hillFar = [152, 162, 180]; o.hillNear = [132, 144, 164];
        o.mist = [238, 242, 248];
        o.soil = [168, 170, 180];
        o.dirt = { base: [148, 118, 88], dark: [120, 94, 68], light: [176, 144, 110] };
        o.hair = [62, 46, 34]; o.skin = [232, 190, 150]; o.skinDark = [198, 156, 118];
        o.pants = [96, 104, 120]; o.shoe = [66, 58, 50];
        o.eye = [44, 44, 54]; o.rim = [255, 255, 255];
        o.fly = mix(A, [255, 228, 150], 0.5);
        o.bird = [92, 104, 124];
        base = [198, 178, 118]; head = [236, 214, 148]; awn = [250, 232, 178]; leaf = [166, 152, 104]; shadow = [128, 110, 70];
      } else {
        o.sky0 = [4, 6, 16]; o.sky1 = [10, 16, 32]; o.sky2 = [24, 36, 56];
        o.cloud = [34, 44, 64]; o.cloudRim = [86, 110, 140];
        o.moon = [232, 240, 250]; o.moonDark = [172, 186, 206];
        o.star = [235, 242, 255];
        o.hillFar = [16, 24, 40]; o.hillNear = [10, 15, 26];
        o.mist = [60, 80, 106];
        o.soil = [18, 20, 24];
        o.dirt = { base: [62, 52, 42], dark: [44, 36, 30], light: [82, 68, 54] };
        o.hair = [44, 34, 28]; o.skin = [208, 168, 134]; o.skinDark = [162, 126, 100];
        o.pants = [58, 64, 82]; o.shoe = [38, 30, 26];
        o.eye = [16, 18, 24]; o.rim = [148, 170, 204];
        o.fly = mix(A, [255, 224, 140], 0.55);
        o.bird = [62, 74, 96];
        base = [78, 78, 66]; head = [128, 126, 96]; awn = [156, 150, 110]; leaf = [52, 54, 48]; shadow = [26, 28, 26];
      }
    } else if (v === 'dawn') {
      if (light) {
        o.sky0 = [190, 208, 228]; o.sky1 = [228, 220, 222]; o.sky2 = [252, 232, 206];
        o.cloud = [238, 228, 226]; o.cloudRim = [255, 242, 220];
        o.hillFar = [166, 160, 178]; o.hillNear = [142, 136, 156];
        o.mist = [255, 244, 232];
        o.soil = [188, 168, 152];
        o.dirt = { base: [154, 124, 92], dark: [124, 96, 68], light: [182, 150, 114] };
        o.hair = [60, 44, 34]; o.skin = [236, 194, 154]; o.skinDark = [202, 160, 122];
        o.pants = [92, 100, 116]; o.shoe = [62, 54, 46];
        o.eye = [44, 44, 54]; o.rim = [255, 248, 232];
        o.bird = [104, 100, 120];
        o.fly = mix(A, [255, 232, 160], 0.5);
        base = [204, 170, 88]; head = [244, 210, 130]; awn = [254, 230, 166]; leaf = [154, 124, 60]; shadow = [112, 82, 36];
        o.sunCore = [255, 250, 226]; o.sunHalo = [255, 216, 168];
      } else {
        o.sky0 = [42, 56, 94]; o.sky1 = [126, 120, 148]; o.sky2 = [232, 178, 152];
        o.cloud = [104, 88, 112]; o.cloudRim = [252, 182, 142];
        o.hillFar = [76, 68, 96]; o.hillNear = [56, 48, 70];
        o.mist = [246, 214, 196];
        o.soil = [54, 44, 48];
        o.dirt = { base: [112, 80, 52], dark: [84, 58, 38], light: [140, 104, 68] };
        o.hair = [52, 38, 30]; o.skin = [230, 186, 146]; o.skinDark = [196, 154, 116];
        o.pants = [60, 66, 84]; o.shoe = [40, 32, 26];
        o.eye = [20, 20, 26]; o.rim = [255, 226, 190];
        o.bird = [70, 64, 82];
        o.fly = mix(A, [255, 225, 150], 0.5);
        base = [182, 148, 78]; head = [230, 196, 120]; awn = [248, 220, 150]; leaf = [128, 102, 50]; shadow = [82, 60, 26];
        o.sunCore = [255, 240, 210]; o.sunHalo = [255, 192, 142];
      }
    } else {
      // 黄昏（默认 / 主打）
      if (light) {
        o.sky0 = [176, 198, 224]; o.sky1 = [234, 216, 206]; o.sky2 = [252, 228, 194];
        o.cloud = [222, 202, 200]; o.cloudRim = [255, 244, 224];
        o.hillFar = [176, 166, 182]; o.hillNear = [150, 140, 158];
        o.mist = [255, 238, 220];
        o.soil = [150, 126, 110];
        o.dirt = { base: [148, 112, 74], dark: [118, 86, 56], light: [176, 140, 100] };
        o.hair = [58, 42, 32]; o.skin = [234, 192, 152]; o.skinDark = [200, 158, 120];
        o.pants = [88, 96, 112]; o.shoe = [60, 52, 44];
        o.eye = [40, 40, 50]; o.rim = [255, 246, 224];
        o.bird = [110, 100, 120];
        o.fly = mix(A, [230, 190, 110], 0.5);
        base = [204, 168, 84]; head = [244, 206, 122]; awn = [252, 226, 158]; leaf = [152, 122, 58]; shadow = [110, 80, 34];
        o.sunCore = [255, 248, 220]; o.sunHalo = [255, 214, 152];
      } else {
        o.sky0 = [24, 18, 44]; o.sky1 = [72, 44, 62]; o.sky2 = [148, 88, 64];
        o.cloud = [108, 74, 82]; o.cloudRim = [214, 140, 108];
        o.hillFar = [44, 30, 52]; o.hillNear = [30, 20, 36];
        o.mist = [120, 84, 78];
        o.soil = [46, 30, 26];
        o.dirt = { base: [116, 80, 50], dark: [86, 56, 36], light: [146, 104, 66] };
        o.hair = [48, 34, 26]; o.skin = [226, 178, 138]; o.skinDark = [190, 144, 108];
        o.pants = [70, 78, 100]; o.shoe = [50, 40, 32];
        o.eye = [18, 18, 24]; o.rim = [255, 214, 160];
        o.bird = [30, 22, 34];
        o.fly = mix(A, [255, 224, 140], 0.55);
        base = [166, 122, 52]; head = [226, 180, 92]; awn = [244, 204, 120]; leaf = [110, 82, 36]; shadow = [70, 48, 18];
        o.sunCore = [255, 214, 150]; o.sunHalo = [255, 160, 90];
      }
    }

    // 衣着 / 围巾统一由强调色推导
    o.shirt = light ? mix(A, [240, 244, 248], 0.4) : mix(A, [20, 22, 30], 0.38);
    o.shirtDark = light ? mix(A, [70, 76, 86], 0.55) : mix(A, [8, 10, 14], 0.72);
    o.shirtHi = light ? [255, 255, 255] : mix(A, [255, 255, 255], 0.55);
    o.scarf = light ? mix(A, [255, 255, 255], 0.5) : mix(A, [255, 255, 255], 0.2);

    if (P.oled) {
      o.sky0 = mix(o.sky0, [0, 0, 0], 0.62);
      o.sky1 = mix(o.sky1, [0, 0, 0], 0.34);
      o.hillFar = mix(o.hillFar, [0, 0, 0], 0.35);
      o.hillNear = mix(o.hillNear, [0, 0, 0], 0.35);
    }

    var tones = wheatTones(base, head, awn, leaf, shadow);
    o.far = tones.far;
    o.mid = tones.mid;
    o.near = tones.near;
    return o;
  }

  /* ---------------- 场景 1-3：麦田（黄昏 / 夜晚 / 清晨） ---------------- */

  function wheatPerson(c, pal, t) {
    var bob = Math.sin(t * 0.85) > 0.42 ? 1 : 0;
    var x = 84;          // 躯干左边界
    var seat = 156;      // 坐面
    var ty = seat - bob;
    var outline = mix(pal.shirtDark, [0, 0, 0], 0.5);

    // 坐面的落影，让人物真正「坐」在田里
    fill(c, 62, seat + 14, 54, 2, rgba(mix(pal.soil, [0, 0, 0], 0.5), 0.45));
    // 靠背的泥土块（在后）
    dirtBlock(c, 58, 138, 26, 18, pal.dirt, 3);
    // 坐的泥土块
    dirtBlock(c, 66, seat, 46, 14, pal.dirt, 4);

    // 腿：大腿搭在坐块上、小腿垂下、鞋尖朝右（先画，躯干压在上面）
    fill(c, x + 14, ty - 6, 16, 6, pal.pants);
    fill(c, x + 14, ty - 6, 16, 1, rgba(pal.skinDark, 0.25));
    fill(c, x + 28, ty - 6, 6, 12, pal.pants);
    fill(c, x + 28, ty - 6, 1, 12, rgba([0, 0, 0], 0.3));
    fill(c, x + 27, ty + 6, 9, 3, pal.shoe);
    fill(c, x + 34, ty + 6, 3, 2, pal.shoe);
    fill(c, x + 27, ty + 8, 10, 1, rgba([0, 0, 0], 0.35));

    // 远侧手臂（撑在身后）
    fill(c, x - 5, ty - 19, 4, 12, pal.shirtDark);
    fill(c, x - 5, ty - 7, 4, 4, pal.skinDark);

    // 躯干：先暗轮廓再主体，保证在金色麦田里有干净的剪影
    fill(c, x - 1, ty - 23, 18, 24, rgba(outline, 0.9));
    fill(c, x, ty - 22, 16, 22, pal.shirt);
    fill(c, x, ty - 22, 4, 22, pal.shirtDark);
    fill(c, x + 13, ty - 22, 2, 22, rgba(pal.shirtHi, 0.28));

    // 围巾
    fill(c, x - 1, ty - 25, 18, 4, pal.scarf);
    fill(c, x + 11, ty - 21, 5, 11, pal.scarf);
    fill(c, x + 11, ty - 11, 5, 1, rgba([0, 0, 0], 0.18));

    // 头：轮廓 + 皮肤
    fill(c, x, ty - 38, 16, 16, rgba(outline, 0.9));
    fill(c, x + 1, ty - 37, 14, 14, pal.skin);
    fill(c, x + 1, ty - 24, 14, 1, pal.skinDark);

    // 头发
    fill(c, x + 1, ty - 39, 14, 3, pal.hair);
    fill(c, x, ty - 38, 3, 12, pal.hair);
    fill(c, x + 9, ty - 39, 6, 3, pal.hair);
    fill(c, x + 13, ty - 36, 2, 4, pal.hair);

    // 眼睛 / 鼻（面朝右，朝向太阳）
    fill(c, x + 11, ty - 32, 2, 2, pal.eye);
    fill(c, x + 14, ty - 30, 1, 1, pal.skinDark);

    // 近侧手臂：搭在膝盖上
    fill(c, x + 11, ty - 21, 5, 11, pal.shirt);
    fill(c, x + 11, ty - 10, 5, 2, pal.skin);
    fill(c, x + 15, ty - 9, 7, 3, pal.skin);
    fill(c, x + 15, ty - 9, 7, 1, rgba(pal.skinDark, 0.35));

    // 边缘光（右上方的太阳 / 月亮）
    fill(c, x + 15, ty - 39, 1, 16, rgba(pal.rim, 0.35));
    fill(c, x + 16, ty - 22, 1, 24, rgba(pal.rim, 0.2));
    fill(c, x + 2, ty - 39, 13, 1, rgba(pal.rim, 0.3));
    fill(c, x + 31, ty - 7, 1, 12, rgba(pal.rim, 0.18));
    fill(c, x + 35, ty + 5, 2, 4, rgba(pal.rim, 0.22));
  }

  /** 密集麦茬：只在地平线附近铺一层肌理，缓存后不影响帧率 */
  function wheatBed(c, y0, y1, seed, tone) {
    var r = rng(seed);
    for (var y = y0; y <= y1; y += 2) {
      for (var x = -1; x < W + 1; x++) {
        if (r() < 0.42) continue;
        var h = 1 + Math.round(r() * 3);
        fill(c, x, y - h, 1, h, rgba(r() < 0.5 ? tone.stalkLit : tone.stalk, 0.5 + r() * 0.4));
        if (r() < 0.12) fill(c, x, y - h - 1, 1, 1, rgba(tone.head, 0.7));
      }
    }
  }

  /* 麦田静态层（天空 / 山 / 田土 / 远景麦）按主题缓存，避免 30fps 下重复铺几万像素 */
  var wheatCache = Object.create(null);
  var WHEAT_CACHE_MAX = 12;

  function wheatBg(P, v) {
    var key = v + '|' + (P.mode || 'dark') + '|' + P.accent.join('.') + '|' + P.accent2.join('.');
    var hit = wheatCache[key];
    if (hit) return hit;
    var cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    var c = cv.getContext('2d');
    c.imageSmoothingEnabled = false;
    drawWheatBg(c, P, v);
    var keys = Object.keys(wheatCache);
    if (keys.length >= WHEAT_CACHE_MAX) delete wheatCache[keys[0]];
    wheatCache[key] = cv;
    return cv;
  }

  function drawWheatBg(c, P, v) {
    var pal = wheatPal(P, v);
    var light = P.light;

    sky(c, 0, 106, pal.sky0, pal.sky1, pal.sky2);

    if (v === 'night') {
      starfield(c, 71, light ? 40 : 140, 100, pal.star, 0, light ? 0.1 : 0.25, light ? 0.5 : 0.95);
      glow(c, 252, 34, 26, pal.moon, light ? 0.05 : 0.1);
      disc(c, 252, 34, 7, pal.moon);
      fill(c, 249, 31, 2, 2, rgba(pal.moonDark, 0.5));
      fill(c, 254, 36, 2, 1, rgba(pal.moonDark, 0.4));
      fill(c, 251, 37, 1, 2, rgba(pal.moonDark, 0.35));
    } else {
      var sx = 254;
      var sy = v === 'dawn' ? 92 : 86;
      glow(c, sx, sy, 40, pal.sunHalo, light ? 0.06 : 0.11);
      glow(c, sx, sy, 20, pal.sunHalo, light ? 0.09 : 0.16);
      disc(c, sx, sy, 10, rgba(pal.sunHalo, 0.42));
      disc(c, sx, sy, v === 'dawn' ? 7 : 9, pal.sunCore);
      disc(c, sx, sy - 1, 4, rgba(mix(pal.sunCore, [255, 255, 255], 0.6), 0.7));
    }

    ridge(c, 96, 10, 7, pal.hillFar, 31, 0, 0);
    ridge(c, 102, 7, 6, pal.hillNear, 47, 0, 0);
    if (v === 'dawn' || light) {
      for (var i = 0; i < 4; i++) fill(c, 0, 84 + i * 5, W, 5, rgba(pal.mist, 0.06));
    }

    // 田土：从地平线往下逐层变暗，给麦田一个「进深」
    for (var j = 0; j < 8; j++) {
      fill(c, 0, 104 + j * 10, W, 11, mix(pal.soil, [0, 0, 0], j / 7 * 0.45));
    }
    fill(c, 0, 104, W, 1, rgba(pal.mist, 0.16));
    fill(c, 0, 105, W, 1, rgba(mix(pal.far.head, pal.soil, 0.5), 0.5));

    // 麦田实体底色：不铺这层的话，杆与杆之间会露出黑土，看着像一排排电线
    var fg = c.createLinearGradient(0, 114, 0, H);
    fg.addColorStop(0, rgba(mix(pal.far.stalk, pal.mid.stalk, 0.4), 1));
    fg.addColorStop(0.42, rgba(mix(pal.mid.stalk, pal.near.stalk, 0.55), 1));
    fg.addColorStop(1, rgba(pal.near.stalk, 1));
    c.fillStyle = fg;
    c.fillRect(0, 114, W, H - 114);

    wheatFringe(c, 109, mix(pal.far.stalk, pal.soil, 0.45), pal.far.head, 0);
    wheatBed(c, 110, 124, 71, pal.far);

    wheat(c, {
      seed: 9, baseY: 128, hMin: 8, hVar: 5, baseJitter: 2, spacing: 4,
      blades: 2, stalkW: 1, headW: 2, headH: 3, sway: 1, phase: 0.4, t: 0,
      stalk: pal.far.stalk, stalkLit: pal.far.stalkLit, head: pal.far.head, awn: pal.far.awn, leaf: pal.far.leaf,
    });
    wheat(c, {
      seed: 17, baseY: 140, hMin: 12, hVar: 7, baseJitter: 3, spacing: 5,
      blades: 2, stalkW: 1, headW: 3, headH: 4, sway: 2, phase: 2.1, t: 0,
      stalk: pal.mid.stalk, stalkLit: pal.mid.stalkLit, head: pal.mid.head, awn: pal.mid.awn, leaf: pal.mid.leaf,
    });
    wheat(c, {
      seed: 29, baseY: 152, hMin: 15, hVar: 8, baseJitter: 3, spacing: 6,
      blades: 2, stalkW: 2, headW: 3, headH: 5, sway: 2, phase: 3.2, t: 0,
      stalk: pal.mid.stalk, stalkLit: pal.mid.stalkLit, head: pal.mid.head, awn: pal.mid.awn, leaf: pal.mid.leaf,
    });
    // 下半部再铺两层密麦：把土壤盖住，避免出现「一排排竖线 + 黑底」的条形码感
    wheat(c, {
      seed: 37, baseY: 164, hMin: 12, hVar: 8, baseJitter: 3, spacing: 3,
      blades: 2, stalkW: 1, headW: 2, headH: 4, sway: 1, phase: 1.4, t: 0,
      stalk: pal.mid.stalk, stalkLit: pal.mid.stalkLit, head: pal.mid.head, awn: pal.mid.awn, leaf: pal.mid.leaf,
    });
    wheat(c, {
      seed: 43, baseY: 178, hMin: 15, hVar: 8, baseJitter: 3, spacing: 4,
      blades: 2, stalkW: 2, headW: 3, headH: 5, sway: 1, phase: 2.9, t: 0,
      stalk: pal.near.stalk, stalkLit: pal.near.stalkLit, head: pal.near.head, awn: pal.near.awn, leaf: pal.near.leaf,
    });
    wheat(c, {
      seed: 47, baseY: 188, hMin: 16, hVar: 10, baseJitter: 2, spacing: 5,
      blades: 2, stalkW: 2, headW: 3, headH: 5, sway: 1, phase: 5.5, t: 0,
      stalk: pal.near.stalk, stalkLit: pal.near.stalkLit, head: pal.near.head, awn: pal.near.awn, leaf: pal.near.leaf,
    });
  }

  function wheatDynamic(c, P, t, o) {
    var v = o.variant || 'dusk';
    var pal = wheatPal(P, v);
    var px = Math.round((o.px || 0) * 5);

    // 云：从缓存层之上单独漂移，所以云色必须和天空拉开一点
    clouds(c, v === 'night' ? 33 : 15, t, v === 'night' ? 28 : 24, v === 'night' ? 70 : 62,
      pal.cloud, pal.cloudRim, v === 'night' ? 0.55 : 1.1, px * 0.35, v === 'night' ? 3 : 4);

    if (v !== 'night') {
      bird(c, 196, 66, rgba(pal.bird, 0.5));
      bird(c, 210, 60, rgba(pal.bird, 0.36));
    }

    // 风过麦田的亮带：极低对比，只让画面「动」起来（同色合并成一条路径）
    c.save();
    c.globalAlpha = P.light ? 0.5 : 1;
    c.fillStyle = rgba(pal.near.rim, 0.045);
    c.beginPath();
    for (var i = 0; i < 4; i++) {
      var yy = 118 + i * 13;
      var off = ((t * 9 + i * 47) % W + W) % W;
      for (var x = 0; x < W; x += 9) {
        c.rect((x + off) % W, yy + Math.round(Math.sin(t * 0.5 + i) * 2), 6, 1);
      }
    }
    c.fill();
    c.restore();

    // 人物
    wheatPerson(c, pal, t);

    // 近景麦丛：随风摆动，幅度最大；让开人物避免糊住
    wheat(c, {
      seed: 23, baseY: 176, hMin: 10, hVar: 7, baseJitter: 3, spacing: 9,
      blades: 3, stalkW: 2, headW: 3, headH: 5, sway: 2, phase: 4.3, t: t,
      skip: [58, 136], rim: pal.near.rim,
      stalk: pal.near.stalk, stalkLit: pal.near.stalkLit, head: pal.near.head, awn: pal.near.awn, leaf: pal.near.leaf,
    });
    wheat(c, {
      seed: 41, baseY: 194, hMin: 20, hVar: 10, baseJitter: 4, spacing: 12,
      blades: 3, stalkW: 3, headW: 4, headH: 6, sway: 3, phase: 5.1, t: t,
      skip: [50, 140], rim: pal.near.rim,
      stalk: pal.near.stalk, stalkLit: pal.near.stalkLit, head: pal.near.head, awn: pal.near.awn, leaf: pal.near.leaf,
    });

    if (v === 'night' || v === 'dusk') {
      var fr = rng(77);
      var n = v === 'night' ? (P.light ? 8 : 16) : 5;
      for (var k = 0; k < n; k++) {
        var fx = 16 + Math.round(fr() * 288);
        var fy = 126 + Math.round(fr() * 44);
        var a = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * 1.6 + k * 1.9));
        glow(c, fx, fy, 3, pal.fly, 0.14 * a);
        fill(c, fx, fy, 1, 1, rgba(pal.fly, 0.55 + 0.4 * a));
      }
    }
  }

  /* ---------------- 场景 4：夜晚星空山脊 ---------------- */

  function ridgePal(P) {
    var light = P.light;
    var o = light ? {
      sky0: [172, 192, 214], sky1: [198, 206, 220], sky2: [224, 226, 230],
      moon: [250, 250, 246], moonDark: [206, 208, 206], star: [96, 116, 146],
      far: [148, 158, 174], midR: [126, 138, 156], near: [100, 112, 132],
      cap: [255, 255, 255], fog: [255, 255, 255],
      pine: [78, 94, 104], pineTop: [236, 244, 248],
      snowGround: [230, 236, 242], snowHi: [255, 255, 255],
    } : {
      sky0: [4, 7, 16], sky1: [8, 14, 26], sky2: [18, 30, 48],
      moon: [232, 240, 250], moonDark: [172, 186, 206], star: [235, 242, 255],
      far: [18, 28, 44], midR: [12, 20, 34], near: [7, 12, 20],
      cap: [138, 158, 184], fog: [120, 150, 180],
      pine: [5, 10, 16], pineTop: [30, 48, 64],
      snowGround: [16, 24, 34], snowHi: [120, 150, 176],
    };
    o.glow = mix(P.accent, [80, 200, 220], 0.42);
    if (P.oled) {
      o.sky0 = [0, 0, 0];
      o.sky1 = mix(o.sky1, [0, 0, 0], 0.5);
    }
    return o;
  }

  function snowFall(c, seed, count, t, col, speed, maxY) {
    var r = rng(seed);
    for (var i = 0; i < count; i++) {
      var x0 = r() * W;
      var y0 = r() * maxY;
      var sp = 0.4 + r() * 0.8;
      var a = 0.3 + r() * 0.45;
      var x = x0 + Math.sin(t * 0.3 + i) * 4;
      var y = (y0 + t * speed * sp) % maxY;
      fill(c, x, y, 1, 1, rgba(col, a));
    }
  }

  /** 静态层：天空、星月、山脊、雪地、松林（只在主题/尺寸变化时画一次） */
  function ridgeStatic(c, P) {
    var pal = ridgePal(P);

    sky(c, 0, H, pal.sky0, pal.sky1, pal.sky2);
    starfield(c, 11, P.light ? 50 : 150, 112, pal.star, 0, P.light ? 0.1 : 0.22, P.light ? 0.5 : 1);
    glow(c, 258, 30, 26, pal.moon, P.light ? 0.04 : 0.09);
    disc(c, 258, 30, 6, pal.moon);
    fill(c, 256, 28, 2, 2, rgba(pal.moonDark, 0.5));
    fill(c, 260, 33, 1, 1, rgba(pal.moonDark, 0.4));
    glow(c, 96, 128, 58, pal.glow, P.light ? 0.02 : 0.028);

    ridge(c, 120, 26, 9, pal.far, 21, 0, 0, pal.cap);
    ridge(c, 134, 22, 6, pal.midR, 33, 0, 0, pal.cap);
    ridge(c, 148, 14, 5, pal.near, 45, 0, 0, null);

    var fr = rng(5);
    for (var i = 0; i < 14; i++) {
      var y = 118 + Math.round(fr() * 12);
      var x = Math.round(fr() * W);
      var w = 20 + Math.round(fr() * 50);
      fill(c, x, y, w, 1, rgba(pal.fog, 0.1));
    }

    // 雪地：起伏的方块边缘，别做成一条灰横杠
    var gr = rng(15);
    for (var gx = -4; gx < W + 4; gx += 4) {
      var gy = 164 - Math.round(Math.sin(gx * 0.04) * 2 + gr() * 2);
      fill(c, gx, gy, 5, H - gy, pal.snowGround);
      if (gr() < 0.55) fill(c, gx, gy, 5, 1, rgba(pal.snowHi, 0.2));
    }

    var tr = rng(9);
    for (var k = 0; k < 12; k++) {
      var tx = Math.round(-6 + k * 28 + (tr() - 0.5) * 10);
      spruce(c, tx, 169, 18 + Math.round(tr() * 8), pal.pine, pal.pineTop);
    }

    // 近景松树压住左右两角，给画面一个近景层次
    spruce(c, 16, 198, 58, pal.pine, pal.pineTop);
    spruce(c, 304, 198, 66, pal.pine, pal.pineTop);
  }

  function ridgeDynamic(c, P, t) {
    var pal = ridgePal(P);
    snowFall(c, 3, P.light ? 30 : 60, t, pal.snowHi, 6, 168);
  }

  /* ---------------- 场景 5：下界熔岩 ---------------- */

  function netherPal(P) {
    var o = P.light ? {
      sky0: [150, 120, 120], sky1: [188, 140, 124], sky2: [226, 170, 138],
      cliffFar: [126, 86, 80], cliffNear: [104, 68, 64],
      lava1: [255, 186, 110], lava3: [190, 78, 30], crust: [96, 54, 46],
      ember: [255, 196, 130], ash: [150, 128, 120],
    } : {
      sky0: [14, 3, 6], sky1: [40, 9, 9], sky2: [104, 30, 14],
      cliffFar: [44, 10, 10], cliffNear: [30, 7, 8],
      lava1: [255, 166, 72], lava3: [150, 38, 10], crust: [60, 22, 14],
      ember: [255, 186, 110], ash: [120, 90, 84],
    };
    o.glow = mix([255, 120, 48], P.accent, 0.18);
    if (P.oled) o.sky0 = [0, 0, 0];
    return o;
  }

  function netherCliff(c, baseY, amp, col, rim, seed, drift) {
    var r = rng(seed);
    for (var x = -8; x < W + 8; x += 8) {
      var n = Math.sin((x + drift) * 0.05 + seed) * 0.6 + Math.sin((x + drift) * 0.017 + seed * 1.7) * 0.4;
      var y = baseY - Math.round(n * amp + (r() - 0.5) * amp * 0.6);
      fill(c, x, y, 9, H - y, col);
      // 崖顶台阶：让剪影有方块感，而不是一条平滑曲线
      fill(c, x + 2, y, 5, 2, mix(col, [0, 0, 0], 0.16));
      if (r() < 0.5) fill(c, x, y, 3, 3, col);
      if (r() < 0.38) fill(c, x + 4, y - 2, 4, 2, col);
      // 岩壁裂纹 + 朝熔岩一侧的微光
      if (r() < 0.34) fill(c, x + 3, y + 5, 1, 5 + Math.round(r() * 12), rgba([0, 0, 0], 0.3));
      fill(c, x, y, 9, 1, rgba(rim, 0.32));
      fill(c, x + 1, y + 1, 7, 1, rgba(rim, 0.14));
      if (r() < 0.30) fill(c, x, y + 3, 1, 6, rgba(rim, 0.12));
    }
  }

  function embers(c, seed, count, t, col, topY, botY) {
    var r = rng(seed);
    for (var i = 0; i < count; i++) {
      var x0 = r() * W;
      var y0 = r() * (botY - topY);
      var sp = 4 + r() * 9;
      var ph = r() * TAU;
      var y = botY - ((y0 + t * sp) % (botY - topY));
      var x = x0 + Math.sin(t * 0.5 + ph) * 3;
      var a = 0.35 + 0.5 * (0.5 + 0.5 * Math.sin(t * 2 + ph));
      fill(c, x, y, 1, 1, rgba(col, a));
      if (i % 5 === 0) glow(c, x, y, 2, col, 0.08);
    }
  }

  var LAVA_TOP = 140;

  function netherStatic(c, P) {
    var pal = netherPal(P);

    sky(c, 0, 144, pal.sky0, pal.sky1, pal.sky2);

    // 熔岩把天空下半截烤亮
    glow(c, 168, 146, 96, pal.glow, P.light ? 0.05 : 0.12);
    glow(c, 48, 150, 56, pal.glow, P.light ? 0.03 : 0.07);

    netherCliff(c, 112, 28, pal.cliffFar, pal.glow, 21, 0);
    netherCliff(c, 132, 24, pal.cliffNear, pal.glow, 33, 0);

    // 熔岩上方的热辉光 + 熔岩底色（渐变部分只画一次）
    for (var hz = 0; hz < 9; hz++) {
      fill(c, 0, LAVA_TOP - 1 - hz * 2, W, 2, rgba(pal.glow, 0.012 + hz * 0.006));
    }
    for (var i = 0; i < 10; i++) {
      var k = i / 9;
      fill(c, 0, LAVA_TOP + i * (H - LAVA_TOP) / 10 - 1, W, (H - LAVA_TOP) / 10 + 2,
        rgba(mix(pal.lava1, pal.lava3, k * k), 1));
    }

    // 结壳岩：厚一点的暗块，顶部有台阶、底部被熔岩照亮
    var cr = rng(12);
    var crY = 0;
    for (var q = 0; q < 4; q++) {
      var bx = Math.round(10 + cr() * (W - 60));
      var by = LAVA_TOP + 6 + Math.round(cr() * 14);
      if (Math.abs(by - crY) < 6) by += 8;
      crY = by;
      var bw = 12 + Math.round(cr() * 18);
      var bh = 4 + Math.round(cr() * 3);
      fill(c, bx, by, bw, bh, rgba(pal.crust, 1));
      fill(c, bx + Math.round(bw * 0.28), by - 1, Math.round(bw * 0.44), 1, rgba(pal.crust, 1));
      fill(c, bx, by, bw, 1, rgba(mix(pal.crust, pal.glow, 0.55), 0.95));
      fill(c, bx + 2, by + bh, bw - 4, 1, rgba(pal.glow, 0.3));
      if (bw > 18) fill(c, bx + Math.round(bw * 0.55), by + 1, 4, 2, rgba([0, 0, 0], 0.3));
    }

    // ---- 前景岩壁：锯齿状黑岩压住左右两角，朝熔岩一侧带暖光 ----
    var rock = function (x0, x1, topY, seed) {
      var rr = rng(seed);
      for (var rx = x0; rx < x1; rx += 4) {
        var ry = topY + Math.round(Math.sin(rx * 0.08) * 3 + rr() * 4);
        fill(c, rx, ry, 5, H - ry, pal.cliffNear);
        fill(c, rx, ry, 5, 1, rgba(pal.glow, 0.24 + rr() * 0.18));
        if (rr() < 0.45) fill(c, rx + 2, ry + 4, 1, 5 + Math.round(rr() * 10), rgba([0, 0, 0], 0.32));
      }
    };
    rock(-8, 100, 156, 61);
    rock(228, W + 8, 148, 67);
  }

  function netherDynamic(c, P, t) {
    var pal = netherPal(P);

    // 表面：起伏的熔岩线 + 间断的黑色结壳
    for (var x = 0; x < W; x += 4) {
      var ly = LAVA_TOP + Math.round(Math.sin(x * 0.05 + t * 0.5) * 1.4
        + Math.sin(x * 0.016 - t * 0.28) * 2.2);
      fill(c, x, ly, 4, 1, rgba(mix(pal.lava1, [255, 240, 196], 0.6), 0.9));
      fill(c, x, ly + 1, 4, 1, rgba(mix(pal.lava1, [255, 210, 140], 0.35), 0.6));
      if (Math.sin(x * 0.05 + t * 0.5) > 0.6) fill(c, x, ly + 2, 3, 1, rgba(pal.lava1, 0.55));
      if ((x / 4) % 8 === 0) fill(c, x - 1, ly - 2, 6, 2, rgba(pal.crust, 0.92));
    }
    // 缓慢流动的熔岩团：2px 高的亮块，比 1px 细线更像液态
    var lr = rng(8);
    for (var j = 0; j < 18; j++) {
      var span = W + 80;
      var sx = ((lr() * span + t * (1.4 + lr() * 2)) % span) - 40;
      var sy = LAVA_TOP + 4 + Math.round(lr() * (H - LAVA_TOP - 10));
      var sw = 6 + Math.round(lr() * 22);
      fill(c, sx, sy, sw, 2, rgba(mix(pal.lava1, [255, 236, 178], 0.5), 0.24 + lr() * 0.24));
      fill(c, sx + 2, sy, Math.round(sw * 0.5), 1, rgba([255, 250, 220], 0.28));
    }

    embers(c, 19, P.light ? 14 : 34, t, pal.ember, 110, 178);

    var ar = rng(4);
    for (var m = 0; m < 40; m++) {
      var ax = ar() * W;
      var ay = (ar() * 140 + t * (6 + ar() * 8)) % 140;
      fill(c, ax, ay, 1, 1, rgba(pal.ash, 0.18 + ar() * 0.3));
    }
  }

  /* ---------------- 场景 6：末地虚空 ---------------- */

  function endPal(P) {
    var o = P.light ? {
      sky0: [188, 182, 208], sky1: [206, 200, 222], sky2: [224, 218, 232],
      islandTop: [120, 112, 146], islandBody: [96, 88, 120],
      islandRim: [255, 255, 255], islandDark: [80, 72, 100],
      dust: [130, 110, 180],
    } : {
      sky0: [4, 4, 10], sky1: [10, 8, 20], sky2: [16, 12, 30],
      islandTop: [58, 50, 88], islandBody: [38, 32, 60],
      islandRim: [170, 150, 226], islandDark: [20, 16, 38],
      dust: [190, 176, 240],
    };
    o.haze = mix(P.accent, [150, 120, 220], 0.5);
    if (P.oled) o.sky0 = [0, 0, 0];
    return o;
  }

  function endIsland(c, x, topY, w, h, pal, seed) {
    var r = rng(seed * 97 + 13);
    var rimSoft = mix(pal.islandRim, pal.islandTop, 0.3);
    // 顶面：4px 一块的阶梯地貌，起伏±1px，像方块地表
    var rimLine = mix(rimSoft, pal.islandTop, 0.35);
    for (var i = 0; i < w; i += 4) {
      var bw = Math.min(4, w - i);
      var by = topY + (r() < 0.32 ? -1 : 0);
      fill(c, x + i, by, bw, 4, pal.islandTop);
      // 顶面是一条连续但明暗不匀的边缘线，不是缝衣针脚
      fill(c, x + i, by, bw, 1, rimLine);
      if (r() < 0.3) fill(c, x + i, by, bw, 1, rimSoft);
      // 顶面小碎石
      if (r() < 0.22) fill(c, x + i + 1, by - 1, 2, 1, pal.islandTop);
    }
    // 侧壁：4 级台阶向下收窄，左右收进量各自随机，避免整齐的倒金字塔
    var tiers = 4;
    var y = topY + 4;
    var tierH = Math.max(4, Math.round((h - 4) / tiers));
    var leftIn = 0;
    var rightIn = 0;
    for (var s = 0; s < tiers; s++) {
      leftIn += 2 + Math.round(r() * 3);
      rightIn += 1 + Math.round(r() * 3);
      var cw = w - leftIn - rightIn;
      if (cw < 4) break;
      var cx = x + leftIn;
      var shade = mix(pal.islandBody, pal.islandDark, s / (tiers - 1) * 0.75);
      fill(c, cx, y, cw, tierH, shade);
      // 左侧暗面 / 右侧细亮边，把方块地压出体积
      fill(c, cx, y, Math.max(1, Math.round(cw * 0.28)), tierH, rgba(pal.islandDark, 0.45));
      fill(c, cx + cw - 1, y, 1, tierH, rgba(rimSoft, 0.14));
      // 台阶转角处的小凸块，破掉整齐的梯形
      if (r() < 0.5) {
        var px2 = r() < 0.5 ? cx - 2 : cx + cw;
        fill(c, px2, y + 1, 2, 2 + Math.round(r() * 2), shade);
      }
      y += tierH;
    }
    // 岛底垂下的方块碎片
    var bottomW = Math.max(4, Math.round(w * 0.3));
    for (var k = 0; k < 3; k++) {
      if (r() < 0.55) {
        fill(c, x + Math.round((w - bottomW) / 2) + Math.round(r() * bottomW), y, 1 + Math.round(r() * 2), 2 + Math.round(r() * 5), pal.islandBody);
      }
    }
  }

  /** 近景大陆：起伏的方块顶面 + 侧壁，压住画面底部 */
  function endGround(c, pal) {
    var r = rng(64);
    for (var x = -4; x < W + 4; x += 6) {
      var y = 151 - Math.round(Math.sin(x * 0.02) * 2 + r() * 4);
      fill(c, x, y, 7, 3, pal.islandTop);
      fill(c, x, y + 3, 7, H - y - 3, pal.islandBody);
      fill(c, x, y + 3, 7, 1, rgba(pal.islandRim, 0.14));
      // 顶面碎石与零散的亮边
      if (r() < 0.35) fill(c, x + 2, y - 1, 3, 1, pal.islandTop);
      if (r() < 0.25) fill(c, x + 1, y - 2, 1, 1, rgba(pal.islandRim, 0.45));
      if (r() < 0.4) fill(c, x + 3, y + 6, 3, 2, rgba(pal.islandRim, 0.05));
    }
  }

  function endStatic(c, P) {
    var pal = endPal(P);

    sky(c, 0, H, pal.sky0, pal.sky1, pal.sky2);
    glow(c, 200, 90, 110, pal.haze, P.light ? 0.04 : 0.07);
    glow(c, 70, 34, 80, pal.haze, 0.04);

    // 岛下紫光：先铺一层，岛压上去才有「悬浮在虚空里」的感觉
    glow(c, 186, 118, 52, pal.haze, 0.07);
    glow(c, 246, 68, 34, pal.haze, 0.06);
    glow(c, 52, 132, 40, pal.haze, 0.05);
    endIsland(c, 226, 34, 44, 26, pal, 1);
    endIsland(c, 150, 72, 72, 40, pal, 2);
    endIsland(c, 24, 96, 58, 32, pal, 3);
    endIsland(c, 104, 122, 36, 18, pal, 4);

    endGround(c, pal);
  }

  function endDynamic(c, P, t) {
    var pal = endPal(P);
    var r = rng(31);
    for (var i = 0; i < (P.light ? 26 : 52); i++) {
      var x = r() * W;
      var y0 = r() * H;
      var sp = 2 + r() * 5;
      var y = (y0 - t * sp + H * 2) % H;
      var a = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * 1.1 + i));
      fill(c, x, y, 1, 1, rgba(pal.dust, a));
      if (i % 9 === 0) glow(c, x, y, 2, pal.dust, 0.07);
    }
  }

  /* ---------------- 场景 7：雨天平原 ---------------- */

  function rainPal(P) {
    var o = P.light ? {
      sky0: [172, 188, 206], sky1: [198, 208, 218], sky2: [214, 220, 226],
      cloud: [128, 142, 158], cloudRim: [196, 206, 216],
      hillFar: [150, 162, 174], hillNear: [128, 140, 154],
      ground: [176, 184, 190], grass: [134, 152, 132], puddle: [140, 162, 180], rain: [96, 118, 138],
    } : {
      sky0: [12, 18, 26], sky1: [24, 34, 44], sky2: [38, 52, 66],
      cloud: [30, 42, 54], cloudRim: [70, 90, 106],
      hillFar: [24, 34, 44], hillNear: [18, 26, 34],
      ground: [20, 26, 30], grass: [36, 52, 40], puddle: [52, 72, 88], rain: [164, 192, 216],
    };
    o.glint = mix(P.accent, [170, 210, 230], 0.55);
    if (P.oled) {
      o.sky0 = [0, 0, 0];
      o.ground = [8, 10, 12];
      o.grass = [14, 22, 18];
      o.puddle = [26, 36, 44];
    }
    return o;
  }

  function rainFall(c, seed, count, t, col, maxY) {
    var r = rng(seed);
    for (var i = 0; i < count; i++) {
      var x = r() * W;
      var y0 = r() * maxY;
      var len = 3 + Math.floor(r() * 4);
      var sp = 30 + r() * 24;
      var a = 0.22 + r() * 0.3;
      var y = (y0 + t * sp) % maxY;
      fill(c, x, y, 1, len, rgba(col, a));
    }
  }

  /** 像素椭圆环：水面涟漪 */
  function ripple(c, cx, cy, rad, col, a) {
    if (rad < 1) return;
    var last = -1;
    for (var x = -rad; x <= rad; x++) {
      var v = rad * rad - x * x;
      if (v < 0) continue;
      var yy = Math.round(Math.sqrt(v) * 0.42);
      if (yy === last) continue;
      last = yy;
      fill(c, cx + x, cy - yy, 1, 1, rgba(col, a));
      fill(c, cx + x, cy + yy, 1, 1, rgba(col, a * 0.7));
    }
  }

  // 积水位置固定，静态层与涟漪共用同一份数据
  var RAIN_PUDDLES = (function () {
    var pr = rng(13);
    var list = [];
    for (var i = 0; i < 5; i++) {
      list.push({
        x: 24 + Math.round(pr() * 268),
        y: 158 + Math.round(pr() * 12),
        w: 14 + Math.round(pr() * 20),
      });
    }
    return list;
  })();

  function rainStatic(c, P) {
    var pal = rainPal(P);

    sky(c, 0, H, pal.sky0, pal.sky1, pal.sky2);
    ridge(c, 130, 14, 6, pal.hillFar, 61, 0, 0);
    ridge(c, 139, 9, 5, pal.hillNear, 71, 0, 0);

    // 草地：地平线上一条矮草带（不是一堵绿篱），越靠近画面下缘越暗
    fill(c, 0, 143, W, H - 143, pal.ground);
    for (var gi = 0; gi < 5; gi++) {
      fill(c, 0, 158 + gi * 5, W, 5, rgba([0, 0, 0], 0.05 + gi * 0.02));
    }
    fill(c, 0, 143, W, 1, rgba(mix(pal.grass, pal.hillNear, 0.55), 0.75));
    var gr = rng(23);
    for (var x = -3; x < W + 3; x += 2) {
      var gh = 2 + Math.round(gr() * 4);
      var gy = 145 - Math.round(gr() * 2);
      fill(c, x, gy, 2, gh, rgba(pal.grass, 0.9));
      if (gr() < 0.28) fill(c, x, gy - 2, 1, 2, rgba(pal.grass, 0.72));
      if (gr() < 0.2) fill(c, x, gy, 2, 1, rgba(mix(pal.grass, pal.rain, 0.3), 0.55));
    }

    // 积水：椭圆水面（中间宽、上下收窄），带天空反射和雨光
    for (var i = 0; i < RAIN_PUDDLES.length; i++) {
      var pd = RAIN_PUDDLES[i];
      var cx = pd.x;
      var cy = pd.y;
      var pw = pd.w;
      fill(c, cx - pw + 4, cy, pw * 2 - 8, 1, rgba(pal.puddle, 0.88));
      fill(c, cx - pw, cy + 1, pw * 2, 1, rgba(pal.puddle, 0.95));
      fill(c, cx - pw + 2, cy + 2, pw * 2 - 4, 1, rgba(pal.puddle, 0.9));
      fill(c, cx - pw + 5, cy + 3, pw * 2 - 10, 1, rgba(pal.puddle, 0.68));
      // 天空反射：上沿一条冷亮线
      fill(c, cx - pw + 6, cy + 1, Math.round(pw * 0.8), 1, rgba(pal.rain, 0.22));
      fill(c, cx - pw + 4, cy, Math.round(pw * 0.5), 1, rgba(pal.rain, 0.14));
      fill(c, cx - pw + 8, cy + 3, Math.round(pw * 0.55), 1, rgba(pal.glint, 0.1));
    }
  }

  function rainDynamic(c, P, t, o) {
    var pal = rainPal(P);
    var px = Math.round((o.px || 0) * 4);

    cloudBands(c, 0, t, pal.cloud, pal.cloudRim, px * 0.3);

    // 雨点涟漪：每个水坑两圈错开的扩散环
    for (var k = 0; k < RAIN_PUDDLES.length; k++) {
      var pd = RAIN_PUDDLES[k];
      for (var j = 0; j < 2; j++) {
        var ph2 = (t * 0.34 + k * 0.41 + j * 0.5) % 1;
        var rad = 1 + Math.round(ph2 * 7);
        ripple(c, pd.x + (k - 2) * 5, pd.y + 1, rad, pal.glint, 0.22 * (1 - ph2));
      }
    }

    // 雨丝：远景细、近景粗
    rainFall(c, P.light ? 8 : 5, P.light ? 80 : 150, t, pal.rain, 152);
    var nr = rng(19);
    for (var q = 0; q < 12; q++) {
      var rx = nr() * W;
      var ry = (nr() * 150 + t * 90) % 150;
      fill(c, rx, ry, 1, 5 + Math.round(nr() * 4), rgba(pal.rain, 0.34));
    }

    var sr = rng(17);
    for (var s = 0; s < 26; s++) {
      var sx = sr() * W;
      var sy = 146 + sr() * 26;
      fill(c, sx, sy, 1, 1, rgba(pal.rain, 0.18 + sr() * 0.2));
    }
  }

  /* ---------------- 场景 8：极光方块森林 ---------------- */

  function auroraPal(P) {
    var o = P.light ? {
      sky0: [186, 204, 222], sky1: [206, 218, 230], sky2: [220, 228, 236],
      star: [110, 128, 156], moon: [252, 252, 248], moonDark: [212, 214, 212],
      pineFar: [92, 110, 120], pineNear: [72, 90, 102],
      snow: [236, 242, 246], snowHi: [255, 255, 255],
    } : {
      sky0: [3, 7, 12], sky1: [6, 14, 24], sky2: [10, 24, 38],
      star: [225, 238, 250], moon: [220, 235, 245], moonDark: [176, 194, 208],
      pineFar: [6, 14, 20], pineNear: [3, 9, 13],
      snow: [28, 42, 54], snowHi: [160, 190, 200],
    };
    o.aurora1 = mix(P.accent, [70, 230, 190], 0.45);
    o.aurora2 = mix(P.accent2, [150, 120, 255], 0.35);
    if (P.oled) o.sky0 = [0, 0, 0];
    return o;
  }

  /** 像素极光帘幕：竖向光帘，底边最亮、向上渐隐，两端淡出；2px 列降低填充次数 */
  function auroraCurtain(c, t, baseY, amp, height, col, alpha, phase, x0, x1) {
    for (var x = Math.round(x0); x < x1; x += 2) {
      var u = (x - x0) / (x1 - x0);
      var env = Math.sin(u * Math.PI);
      env = env * env * (0.74 + 0.26 * Math.sin(u * 9 + phase));   // 两端淡出，中间略起伏
      if (env < 0.03) continue;
      var edge = baseY
        + Math.sin(x * 0.022 + t * 0.17 + phase) * amp
        + Math.sin(x * 0.008 + phase * 1.7) * amp * 0.55;
      var hh = height * (0.58 + 0.42 * Math.sin(x * 0.019 + t * 0.21 + phase));
      // 竖向光柱：低频决定聚散，高频决定柱宽；再做一次幂压暗，让柱间隙真的暗下去
      // （只叠加两条正弦时整体亮度太均匀，远看会变成一条横向绿色雾带）
      var ray = 0.16
        + 0.36 * (0.5 + 0.5 * Math.sin(x * 0.10 + t * 0.35 + phase * 2))
        + 0.52 * (0.5 + 0.5 * Math.sin(x * 0.55 - t * 0.75 + phase));
      ray = Math.pow(ray, 1.35);
      var steps = 3;
      for (var s = 0; s < steps; s++) {
        var k0 = s / steps;
        var k1 = (s + 1) / steps;
        var yA = edge - hh * (1 - k0);
        var yB = edge - hh * (1 - k1);
        var kMid = (k0 + k1) / 2;
        var a = alpha * env * ray * kMid;   // 线性向上衰减：光柱要能一直铺到高空，而不是压在底部成一条带
        if (a < 0.006) continue;
        var seg = mix(col, mix(col, [255, 255, 255], 0.4), kMid);
        fill(c, x, yA, 2, Math.max(1, yB - yA), rgba(seg, a));
      }
      // 帘幕底边的一条亮线，是极光最容易被认出来的特征
      fill(c, x, edge, 2, 1, rgba(mix(col, [255, 255, 255], 0.6), alpha * env * (0.3 + 0.5 * ray)));
    }
  }

  function auroraStatic(c, P) {
    var pal = auroraPal(P);

    sky(c, 0, H, pal.sky0, pal.sky1, pal.sky2);
    starfield(c, 91, P.light ? 36 : 92, 104, pal.star, 0, P.light ? 0.09 : 0.14, P.light ? 0.32 : 0.62);
    glow(c, 262, 24, 22, pal.moon, 0.07);
    disc(c, 262, 24, 5, pal.moon);
    fill(c, 260, 23, 2, 1, rgba(pal.moonDark, 0.4));

    // 远处雪丘：给雪地一个起伏的上沿，不是一条灰横杠
    ridge(c, 146, 10, 8, mix(pal.snow, pal.pineFar, 0.3), 57, 0, 0, null);

    // 雪地：方块起伏边缘 + 零星雪光
    var sr = rng(35);
    for (var gx = -4; gx < W + 4; gx += 4) {
      var gy = 149 - Math.round(Math.sin(gx * 0.035) * 2 + sr() * 2);
      fill(c, gx, gy, 5, H - gy, pal.snow);
      fill(c, gx, gy, 5, 1, rgba(pal.snowHi, 0.26));
      if (sr() < 0.2) fill(c, gx + 1, gy + 3, 2, 1, rgba(pal.snowHi, 0.12));
    }

    // 远处树林：成簇分布、高低不齐，不要排成一条等距的树线
    var fr = rng(7);
    var fx = -6;
    while (fx < W + 6) {
      var cl = 1 + Math.floor(fr() * 3);
      for (var j = 0; j < cl; j++) {
        var tx = fx + j * (5 + Math.round(fr() * 5));
        if (tx > W + 8) break;
        spruce(c, tx, 154, 10 + Math.round(fr() * 13), pal.pineFar, null);
      }
      fx += 16 + Math.round(fr() * 28);
    }

    var nr = rng(11);
    var nx = [-16, 40, 148, 246, 318];
    for (var k = 0; k < nx.length; k++) {
      spruce(c, nx[k] + Math.round((nr() - 0.5) * 10), 186, 38 + Math.round(nr() * 24), pal.pineNear, pal.snowHi);
    }
  }

  function auroraDynamic(c, P, t) {
    var pal = auroraPal(P);

    c.save();
    c.globalCompositeOperation = 'lighter';
    glow(c, 150, 70, 100, pal.aurora1, 0.03);
    // 帘幕从高空垂到山脊上方：高度给足，才会读成「光柱」而不是横着的雾带
    auroraCurtain(c, t, 96, 14, 86, pal.aurora2, 0.40, 4.2, -70, 200);
    auroraCurtain(c, t, 112, 16, 104, pal.aurora1, 0.54, 0, 46, 362);
    auroraCurtain(c, t, 88, 10, 62, pal.aurora1, 0.34, 2.4, 168, 312);
    c.restore();

    snowFall(c, 13, P.light ? 40 : 80, t, pal.snowHi, 7, 180);
  }

  /* ---------------- 场景注册：静态层 + 动态层 ---------------- */

  var SCENES = {
    wheat_dusk: {
      static: function (c, P) { c.drawImage(wheatBg(P, 'dusk'), 0, 0); },
      dynamic: function (c, P, t, o) { wheatDynamic(c, P, t, { variant: 'dusk', px: o.px, py: o.py }); },
    },
    wheat_night: {
      static: function (c, P) { c.drawImage(wheatBg(P, 'night'), 0, 0); },
      dynamic: function (c, P, t, o) { wheatDynamic(c, P, t, { variant: 'night', px: o.px, py: o.py }); },
    },
    wheat_dawn: {
      static: function (c, P) { c.drawImage(wheatBg(P, 'dawn'), 0, 0); },
      dynamic: function (c, P, t, o) { wheatDynamic(c, P, t, { variant: 'dawn', px: o.px, py: o.py }); },
    },
    ridge_night: { static: ridgeStatic, dynamic: ridgeDynamic },
    nether: { static: netherStatic, dynamic: netherDynamic },
    end: { static: endStatic, dynamic: endDynamic },
    rain: { static: rainStatic, dynamic: rainDynamic },
    aurora: { static: auroraStatic, dynamic: auroraDynamic },
  };

  var WALLS = [
    { id: 'wheat_dusk', name: '麦田黄昏', tag: '主打', desc: '方块小人坐在泥土块上，金黄麦浪在暖光里缓慢起伏' },
    { id: 'wheat_night', name: '麦田夜色', tag: '时段', desc: '同一片麦田入夜：星空、月光与萤火' },
    { id: 'wheat_dawn', name: '麦田清晨', tag: '时段', desc: '薄雾与冷光，麦穗上还带着露水' },
    { id: 'ridge_night', name: '星空山脊', tag: '场景', desc: '层叠雪山、松林剪影与缓慢落雪' },
    { id: 'nether', name: '下界熔岩', tag: '场景', desc: '暗红岩壁、熔岩微光与上升的火星' },
    { id: 'end', name: '末地虚空', tag: '场景', desc: '漂浮的方块岛与紫色尘埃' },
    { id: 'rain', name: '雨落平原', tag: '场景', desc: '细雨、低云与积水里的微光' },
    { id: 'aurora', name: '极光森林', tag: '场景', desc: '像素极光下的雪松林' },
  ];

  /* ---------------- 静态层缓存（离屏 canvas，按场景 + 主题缓存） ---------------- */

  var MARGIN = 4;                 // 四周留白，供视差平移时不出边
  var CW = W + MARGIN * 2;
  var CH = H + MARGIN * 2;
  var STATIC_MAX = 24;
  var staticCache = Object.create(null);
  var staticTick = 0;

  function staticKey(id, P) {
    return id + '|' + (P.mode || 'dark') + '|' + P.accent.join('.') + '|' + P.accent2.join('.');
  }

  function dropStatic(key) { delete staticCache[key]; }

  /** 取静态层；未命中时只绘制一次。返回 CW×CH 的离屏 canvas */
  function getStatic(id, P) {
    var key = staticKey(id, P);
    var hit = staticCache[key];
    if (hit) { hit.used = ++staticTick; return hit.cv; }

    var cv = document.createElement('canvas');
    cv.width = CW;
    cv.height = CH;
    var c = cv.getContext('2d');
    c.imageSmoothingEnabled = false;
    c.save();
    c.translate(MARGIN, MARGIN);
    (SCENES[id] || SCENES.wheat_dusk).static(c, P);
    c.restore();

    var keys = Object.keys(staticCache);
    if (keys.length >= STATIC_MAX) {
      var oldest = keys[0];
      for (var i = 1; i < keys.length; i++) {
        if (staticCache[keys[i]].used < staticCache[oldest].used) oldest = keys[i];
      }
      dropStatic(oldest);
    }
    staticCache[key] = { cv: cv, used: ++staticTick };
    return cv;
  }

  /** 静态层直绘（不查缓存）——只用于基准测试里的「旧路径」对照 */
  function drawStaticDirect(c, id, P) {
    (SCENES[id] || SCENES.wheat_dusk).static(c, P);
  }

  function clearStaticCache() {
    staticCache = Object.create(null);
  }

  /* ---------------- 单帧渲染 ---------------- */

  function drawDynamic(c, id, P, t, ox, oy) {
    (SCENES[id] || SCENES.wheat_dusk).dynamic(c, P, t, { px: ox, py: oy });
  }

  /**
   * 静态缩略图 / 静帧：静态层走缓存，动态元素只画一帧。
   * 供壁纸选择器缩略图、低性能模式静帧使用。
   */
  function paint(canvas, id, opts) {
    if (!canvas) return;
    opts = opts || {};
    var P = opts.palette || readPalette();
    var ctx = canvas.getContext('2d');
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(getStatic(id, P), -MARGIN, -MARGIN);
    drawDynamic(ctx, id, P, opts.t == null ? 11.3 : opts.t, opts.px || 0, opts.py || 0);
  }

  /**
   * 旧路径对照：每帧把静态层也完整重绘一遍（重构前的做法）。
   * 只在基准测试里调用。
   */
  function paintUncached(canvas, id, opts) {
    if (!canvas) return;
    opts = opts || {};
    var P = opts.palette || readPalette();
    var ctx = canvas.getContext('2d');
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, W, H);
    drawStaticDirect(ctx, id, P);
    drawDynamic(ctx, id, P, opts.t == null ? 11.3 : opts.t, opts.px || 0, opts.py || 0);
  }

  /* ---------------- 播放器：分层合成 + 整数倍放大 + 自适应降级 ---------------- */

  function createPlayer(canvas, options) {
    options = options || {};
    var api = {};
    var id = options.id || 'wheat_dusk';
    var pal = options.palette || null;
    var t = options.t == null ? 11.3 : options.t;
    var px = 0, py = 0;
    var fps = options.fps || 60;
    var mode = options.scale === 'css' ? 'css' : 'backing';
    var manual = !!options.manual;      // 基准测试：尺寸由 setBacking 指定
    var adaptive = options.adaptive !== false;
    var scale = 1;

    var frame = document.createElement('canvas');
    frame.width = W;
    frame.height = H;
    var fctx = frame.getContext('2d', { alpha: false });
    var octx = canvas.getContext('2d', { alpha: false });

    var running = false;
    var raf = 0;
    var visible = true;
    var lastPaint = 0;
    var lastTick = 0;
    var lastRaf = 0;
    var rafGap = 1000 / 60;   // 刷新间隔估计（EMA），用于对齐节拍
    var paintMs = [];
    var gapMs = [];
    var dropped = 0;
    var frames = 0;
    var degrade = 0;
    var fpsCount = 0;
    var fpsStamp = 0;
    var fpsNow = 0;
    var ro = null;

    function paletteNow() { return pal || readPalette(); }

    function applyBacking(w, h) {
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
    }

    function sizeCanvas() {
      if (manual) return;
      var dpr = window.devicePixelRatio || 1;
      var host = canvas.parentElement || canvas;
      var box = host.getBoundingClientRect();
      var cw = box.width || canvas.clientWidth || W;
      var ch = box.height || canvas.clientHeight || H;
      if (mode === 'css') {
        scale = 1;
        applyBacking(W, H);
        canvas.style.position = 'absolute';
        canvas.style.left = '0';
        canvas.style.top = '0';
        canvas.style.width = '100%';
        canvas.style.height = '100%';
        return;
      }
      // 整数倍最近邻：按 devicePixelRatio 反推，保证像素网格均匀
      var s = Math.max(1, Math.round(Math.max(cw * dpr / W, ch * dpr / H)));
      s = Math.min(s, 16);
      scale = s;
      applyBacking(W * s, H * s);
      canvas.style.position = 'absolute';
      canvas.style.left = '50%';
      canvas.style.top = '50%';
      canvas.style.width = (W * s / dpr) + 'px';
      canvas.style.height = (H * s / dpr) + 'px';
      canvas.style.transform = 'translate(-50%, -50%)';
    }

    function render(tv) {
      var P = paletteNow();
      var ox = Math.round(px * 2.5);
      var oy = Math.round(py * 1.5);
      fctx.setTransform(1, 0, 0, 1, 0, 0);
      fctx.globalAlpha = 1;
      fctx.globalCompositeOperation = 'source-over';
      fctx.imageSmoothingEnabled = false;
      // 静态层整块贴上，覆盖上一帧；动态层只画会动的部分
      fctx.drawImage(getStatic(id, P), -MARGIN + ox, -MARGIN + oy);
      drawDynamic(fctx, id, P, tv, px, py);
      // 一次性整数倍放大到显示 canvas
      octx.setTransform(1, 0, 0, 1, 0, 0);
      octx.imageSmoothingEnabled = false;
      octx.globalAlpha = 1;
      octx.globalCompositeOperation = 'source-over';
      octx.drawImage(frame, 0, 0, W, H, 0, 0, canvas.width, canvas.height);
    }

    function adapt(ms) {
      paintMs.push(ms);
      if (paintMs.length > 60) paintMs.shift();
      if (paintMs.length < 24) return;
      var sorted = paintMs.slice().sort(function (a, b) { return a - b; });
      var p95 = sorted[Math.floor((sorted.length - 1) * 0.95)];
      if (degrade === 0 && p95 > 9) {
        // 4K backing 太重：退回 1× backing + CSS 整数最近邻（几乎零 JS 放大成本）
        mode = 'css';
        sizeCanvas();
        degrade = 1;
        paintMs.length = 0;
      } else if (degrade === 1 && p95 > 9) {
        fps = 30;
        degrade = 2;
        paintMs.length = 0;
      } else if (degrade === 2 && p95 > 14) {
        fps = 15;
        degrade = 3;
        paintMs.length = 0;
      } else if (degrade === 3 && p95 > 20) {
        degrade = 4;
        stop();
        render(t);           // 静帧，彻底停止重绘
      }
    }

    function tick(now) {
      raf = 0;
      if (!running) return;
      raf = requestAnimationFrame(tick);
      if (lastRaf) {
        var rg = now - lastRaf;
        if (rg > 0 && rg < 100) rafGap += (rg - rafGap) * 0.1;
      }
      lastRaf = now;
      if (document.hidden || !visible) return;
      var interval = 1000 / fps;
      // 用「提前半个刷新周期」代替固定余量：
      // 75/90/120Hz 显示器上目标 60fps 时不会每隔一帧才画一次（那会掉到 37.5fps 的抖动感）。
      if (lastPaint && now - lastPaint < interval - rafGap * 0.5) return;

      var dt = lastPaint ? Math.min(0.12, (now - lastPaint) / 1000) : 1 / fps;
      t += dt;
      lastPaint = now;

      if (lastTick) {
        var gap = now - lastTick;
        gapMs.push(gap);
        if (gapMs.length > 120) gapMs.shift();
        if (gap > interval * 1.6) dropped++;
      }
      lastTick = now;

      var t0 = performance.now();
      render(t);
      var ms = performance.now() - t0;
      if (adaptive) adapt(ms);

      frames++;
      fpsCount++;
      if (!fpsStamp) fpsStamp = now;
      else if (now - fpsStamp >= 1000) {
        fpsNow = Math.round(fpsCount * 1000 / (now - fpsStamp));
        fpsCount = 0;
        fpsStamp = now;
      }
    }

    function start() {
      if (running) return api;
      running = true;
      lastPaint = 0;
      lastTick = 0;
      raf = requestAnimationFrame(tick);
      return api;
    }

    function stop() {
      running = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      return api;
    }

    function onVisibility() {
      if (document.hidden) { stop(); }
      else if (visible) { start(); }
    }
    function onBlur() { visible = false; stop(); }
    function onFocus() { visible = true; if (!document.hidden) start(); }

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);

    if (!manual && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(function () { sizeCanvas(); render(t); });
      ro.observe(canvas.parentElement || canvas);
    } else if (!manual) {
      window.addEventListener('resize', sizeCanvas);
    }

    sizeCanvas();
    render(t);

    api.setWallpaper = function (next) {
      if (!next || !SCENES[next]) return api;
      id = next;
      render(t);
      return api;
    };
    api.setPalette = function (p) { pal = p || null; render(t); return api; };
    api.setFps = function (v) { fps = Math.max(5, Math.min(60, v)); return api; };
    api.setParallax = function (x, y) {
      px = Math.max(-1, Math.min(1, x || 0));
      py = Math.max(-1, Math.min(1, y || 0));
      if (!running) render(t);
      return api;
    };
    api.setQuality = function (m) {
      mode = m === 'css' ? 'css' : 'backing';
      degrade = 0;
      paintMs.length = 0;
      sizeCanvas();
      render(t);
      return api;
    };
    api.setBacking = function (w, h) {
      manual = true;
      scale = w / W;
      applyBacking(w, h);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      canvas.style.position = 'absolute';
      canvas.style.left = '0';
      canvas.style.top = '0';
      canvas.style.transform = 'none';
      render(t);
      return api;
    };
    api.renderAt = function (tv) { render(tv == null ? t : tv); return api; };
    api.renderCost = function (tv, n) {
      n = n || 1;
      var t0 = performance.now();
      for (var i = 0; i < n; i++) render((tv || t) + i * 0.016);
      return (performance.now() - t0) / n;
    };
    api.start = start;
    api.stop = stop;
    api.destroy = function () {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('resize', sizeCanvas);
      if (ro) { ro.disconnect(); ro = null; }
    };
    api.stats = function () {
      function pct(arr, p) {
        if (!arr.length) return 0;
        var s = arr.slice().sort(function (a, b) { return a - b; });
        return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))];
      }
      function avg(arr) {
        if (!arr.length) return 0;
        var sum = 0;
        for (var i = 0; i < arr.length; i++) sum += arr[i];
        return sum / arr.length;
      }
      return {
        id: id,
        fps: fps,
        fpsNow: fpsNow,
        frames: frames,
        dropped: dropped,
        degrade: degrade,
        scale: scale,
        mode: mode,
        paintAvg: avg(paintMs),
        paintP95: pct(paintMs, 0.95),
        gapAvg: avg(gapMs),
        gapP95: pct(gapMs, 0.95),
        backing: [canvas.width, canvas.height],
      };
    };
    api.resetStats = function () {
      paintMs.length = 0;
      gapMs.length = 0;
      dropped = 0;
      frames = 0;
      fpsCount = 0;
      fpsStamp = 0;
      fpsNow = 0;
      return api;
    };
    api.getState = function () { return { id: id, t: t, running: running, degrade: degrade, fps: fps }; };

    return api;
  }

  window.WallpaperPixel = {
    list: WALLS,
    W: W,
    H: H,
    readPalette: readPalette,
    paint: paint,
    paintUncached: paintUncached,
    createPlayer: createPlayer,
    clearStaticCache: clearStaticCache,
    getStatic: getStatic,
  };
})();
