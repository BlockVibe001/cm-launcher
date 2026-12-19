/* ============================================================
   内置动态壁纸引擎（Canvas 程序化实时绘制）
   ------------------------------------------------------------
   · 全部由代码绘制，不打包视频 / GIF，安装包零增量、无素材版权问题
   · 目标 30fps：用 setTimeout 自调度节拍，不用 rAF 跑满 60fps
   · 同一时间只维护一块 #bg-canvas
   · 窗口失焦 / 最小化 / 标签页隐藏时暂停，不打游戏时白烧 CPU
   · 帧耗时（EMA）连续超标时自动降级为静帧（低性能模式）
   · 每一帧的颜色都来自 CSS 令牌 --accent / --accent-2 / --bg-0 与
     body[data-mode]，切主题色 / 明暗 / OLED 时立即重绘，没有写死颜色
   ============================================================ */

(function () {
  'use strict';

  var TARGET_FPS = 30;
  var FRAME_MS = 1000 / TARGET_FPS;
  var RENDER_Q = 0.7;              // 渲染分辨率系数（软渐变不需要 1:1 像素）
  var MAX_DPR = 1.5;
  var DEGRADE_COST_MS = 9;         // 单帧绘制耗时 EMA 上限
  var DEGRADE_INTERVAL_MS = 55;    // 实际帧间隔 EMA 上限（≈ 低于 18fps）
  var DEGRADE_AFTER = 45;          // 连续超标帧数
  var WARMUP_FRAMES = 30;          // 启动后 1 秒内不判定，避开首帧着色器预热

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

  function hex(c) {
    var p = function (n) { return ('0' + Math.max(0, Math.min(255, n)).toString(16)).slice(-2); };
    return '#' + p(c[0]) + p(c[1]) + p(c[2]);
  }

  /* ---------------- 预渲染光斑贴图（避免逐帧 shadowBlur） ---------------- */

  var spriteCache = Object.create(null);

  function glowSprite(c) {
    var key = 'g' + c[0] + '_' + c[1] + '_' + c[2];
    var s = spriteCache[key];
    if (s) return s;
    var size = 128;
    s = document.createElement('canvas');
    s.width = s.height = size;
    var x = s.getContext('2d');
    var g = x.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, rgba(c, 1));
    g.addColorStop(0.26, rgba(c, 0.55));
    g.addColorStop(0.58, rgba(c, 0.16));
    g.addColorStop(1, rgba(c, 0));
    x.fillStyle = g;
    x.fillRect(0, 0, size, size);
    spriteCache[key] = s;
    return s;
  }

  /** 竖向柔光柱（极光用）：上淡、中段实、下淡 */
  function pillarSprite(c) {
    var key = 'p' + c[0] + '_' + c[1] + '_' + c[2];
    var s = spriteCache[key];
    if (s) return s;
    s = document.createElement('canvas');
    s.width = 64;
    s.height = 256;
    var x = s.getContext('2d');
    var g = x.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, rgba(c, 0));
    g.addColorStop(0.22, rgba(c, 0.42));
    g.addColorStop(0.62, rgba(c, 0.55));
    g.addColorStop(1, rgba(c, 0));
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 256);
    // 横向也要淡出，否则光柱会是一条硬边矩形
    x.globalCompositeOperation = 'destination-in';
    var hg = x.createLinearGradient(0, 0, 64, 0);
    hg.addColorStop(0, 'rgba(0,0,0,0)');
    hg.addColorStop(0.30, 'rgba(0,0,0,1)');
    hg.addColorStop(0.70, 'rgba(0,0,0,1)');
    hg.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = hg;
    x.fillRect(0, 0, 64, 256);
    spriteCache[key] = s;
    return s;
  }

  /* ---------------- 调色板：全部从主题令牌取色 ---------------- */

  function readPalette() {
    var cs = getComputedStyle(document.body);
    var accent = parseColor(cs.getPropertyValue('--accent')) || [34, 197, 94];
    var accent2 = parseColor(cs.getPropertyValue('--accent-2')) || accent;
    var bg0 = parseColor(cs.getPropertyValue('--bg-0')) || [11, 15, 23];
    var mode = document.body.getAttribute('data-mode') || 'dark';
    var light = mode === 'light';
    var oled = mode === 'oled';
    var base = oled ? [0, 0, 0] : bg0;
    return {
      accent: accent,
      accent2: accent2,
      base: base,
      // 天空三段底色：深色偏靛蓝、浅色偏冷白、OLED 纯黑起步
      top: light ? mix(base, [255, 255, 255], 0.62) : mix(base, accent, oled ? 0.05 : 0.10),
      mid: light ? base : mix(base, accent, 0.035),
      bottom: light ? mix(base, [196, 206, 226], 0.42) : mix(base, [0, 0, 0], 0.55),
      // 高光色：强调色向白色抬，深色下更亮，浅色下更柔
      tint: light ? mix(accent, [255, 255, 255], 0.4) : mix(accent, [255, 255, 255], 0.62),
      star: light ? mix(base, [23, 32, 51], 0.45) : [255, 255, 255],
      grid: light ? mix(accent, [15, 23, 42], 0.28) : mix(accent, [255, 255, 255], 0.55),
      light: light,
      oled: oled,
      k: light ? 0.85 : (oled ? 1.15 : 1),
      blend: light ? 'source-over' : 'lighter',
    };
  }

  /* ---------------- 公共绘制 ---------------- */

  function skyFill(c, W, H, P) {
    var g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, rgba(P.top, 1));
    g.addColorStop(0.52, rgba(P.mid, 1));
    g.addColorStop(1, rgba(P.bottom, 1));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
  }

  function vignette(c, W, H, P) {
    var g = c.createRadialGradient(W * 0.5, H * 0.42, Math.min(W, H) * 0.22,
      W * 0.5, H * 0.55, Math.max(W, H) * 0.78);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, P.light ? rgba([28, 40, 64], 0.14) : rgba([0, 0, 0], 0.34));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);
  }

  function rnd(a, b) { return a + Math.random() * (b - a); }

  /* ============================================================
     1. 极光 Aurora —— 地平线上的帘幕，带山脊剪影与星空
     ============================================================ */

  function auroraInit(W, H, P, st) {
    st.stars = [];
    for (var i = 0; i < 140; i++) {
      st.stars.push({ x: Math.random(), y: Math.random() * 0.66, r: rnd(0.5, 1.7), a: rnd(0.2, 0.75), ph: rnd(0, 6.28) });
    }
    st.bands = [
      { cy: 0.30, amp: 0.11, th: 0.30, k: 1.1, sp: 0.05, ph: 0, a: 0.30, c: mix(P.accent, P.tint, 0.35) },
      { cy: 0.42, amp: 0.13, th: 0.34, k: 0.75, sp: 0.032, ph: 2.1, a: 0.24, c: P.accent2 },
      { cy: 0.54, amp: 0.085, th: 0.23, k: 1.6, sp: 0.06, ph: 4.2, a: 0.16, c: mix(P.accent, P.accent2, 0.5) },
    ];
    st.pillars = [];
    for (var j = 0; j < 5; j++) {
      st.pillars.push({
        x: 0.12 + j * 0.19 + rnd(-0.02, 0.02),
        y0: 0.10 + rnd(-0.02, 0.03),
        w: rnd(0.09, 0.17),
        h: rnd(0.34, 0.58),
        a: rnd(0.10, 0.20),
        ph: rnd(0, 6.28),
        c: j % 2 ? P.accent2 : mix(P.accent, P.tint, 0.5),
      });
    }
    // 两道山脊：给画面一个稳定的下沿，避免「雾蒙蒙一片」
    st.hills = [];
    for (var layer = 0; layer < 2; layer++) {
      var pts = [];
      var steps = 16;
      var baseY = 0.74 + layer * 0.08;
      for (var s = 0; s <= steps; s++) {
        var u = s / steps;
        pts.push({
          x: u * W,
          y: (baseY
            + Math.sin(u * Math.PI * (1.5 + layer * 0.7) + layer * 2.1) * 0.030
            + Math.sin(u * Math.PI * 5.3 + layer * 1.3) * 0.011) * H,
        });
      }
      st.hills.push({
        pts: pts,
        color: P.light ? mix(P.base, [60, 78, 112], 0.22) : mix(P.base, [0, 0, 0], layer ? 0.62 : 0.34),
      });
    }
  }

  function auroraDraw(c, W, H, t, P, st) {
    skyFill(c, W, H, P);

    // 星点（先画，帘幕压在上面）
    for (var i = 0; i < st.stars.length; i++) {
      var s = st.stars[i];
      var a = s.a * (0.55 + 0.45 * Math.sin(t * 0.9 + s.ph));
      c.fillStyle = rgba(P.star, a * (P.light ? 0.4 : 1));
      c.fillRect(s.x * W, s.y * H, s.r, s.r);
    }

    c.globalCompositeOperation = P.blend;
    // 极光帘幕：上下两条正弦边围成的带，内部用竖向渐变做柔化
    for (var b = 0; b < st.bands.length; b++) {
      var bd = st.bands[b];
      var cy = bd.cy * H;
      var amp = bd.amp * H;
      var th = bd.th * H;
      var grd = c.createLinearGradient(0, cy - th * 0.55, 0, cy + th * 1.15);
      grd.addColorStop(0, rgba(bd.c, 0));
      grd.addColorStop(0.40, rgba(bd.c, bd.a * P.k));
      grd.addColorStop(1, rgba(bd.c, 0));
      c.fillStyle = grd;
      var step = Math.max(10, W / 64);
      var x, u, top;
      c.beginPath();
      for (x = -step; x <= W + step; x += step) {
        u = x / W;
        top = cy + Math.sin(u * Math.PI * 2 * bd.k + t * bd.sp * 6.283 + bd.ph) * amp;
        if (x <= -step + 0.01) c.moveTo(x, top);
        else c.lineTo(x, top);
      }
      for (x = W + step; x >= -step; x -= step) {
        u = x / W;
        top = cy + Math.sin(u * Math.PI * 2 * bd.k + t * bd.sp * 6.283 + bd.ph) * amp;
        c.lineTo(x, top + th * (0.78 + 0.22 * Math.sin(u * Math.PI * 2 * bd.k * 1.7 - t * bd.sp * 5 + bd.ph)));
      }
      c.closePath();
      c.fill();
    }

    // 竖向光柱：极光的「高度感」
    for (var p = 0; p < st.pillars.length; p++) {
      var pl = st.pillars[p];
      var pw = pl.w * W;
      var phh = pl.h * H;
      var px = (pl.x + Math.sin(t * 0.06 + pl.ph) * 0.014) * W - pw / 2;
      var py = (pl.y0 + Math.sin(t * 0.09 + pl.ph * 1.7) * 0.012) * H;
      c.globalAlpha = pl.a * P.k * (0.78 + 0.22 * Math.sin(t * 0.35 + pl.ph));
      c.drawImage(pillarSprite(pl.c), px, py, pw, phh);
    }
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';

    // 山脊剪影
    for (var hi = 0; hi < st.hills.length; hi++) {
      var hl = st.hills[hi];
      c.beginPath();
      c.moveTo(0, H);
      for (var q = 0; q < hl.pts.length; q++) c.lineTo(hl.pts[q].x, hl.pts[q].y);
      c.lineTo(W, H);
      c.closePath();
      c.fillStyle = rgba(hl.color, 1);
      c.fill();
      c.beginPath();
      c.moveTo(hl.pts[0].x, hl.pts[0].y);
      for (var r = 1; r < hl.pts.length; r++) c.lineTo(hl.pts[r].x, hl.pts[r].y);
      c.strokeStyle = rgba(P.light ? P.accent : P.tint, P.light ? 0.20 : 0.28);
      c.lineWidth = 1.1;
      c.stroke();
    }

    vignette(c, W, H, P);
  }

  /* ============================================================
     2. 星云 Nebula —— 斜向星云带 + 视差星场 + 亮核
     ============================================================ */

  function nebulaInit(W, H, P, st) {
    st.stars = [];
    // 大部分星尘沿「左下 → 右上」的斜带聚集，其余散落，形成明确的星云走向
    for (var i = 0; i < 300; i++) {
      var along = Math.random();
      var spread = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
      var onBand = Math.random() < 0.72;
      st.stars.push({
        x: along * 1.10 - 0.05 + (onBand ? spread * 0.05 : rnd(-0.5, 0.5)),
        y: (onBand ? (0.94 - along * 0.64 + spread * 0.15) : Math.random()),
        z: rnd(0.25, 1),
        r: rnd(0.4, 1.8),
        a: rnd(0.15, 0.7),
        ph: rnd(0, 6.28),
        big: Math.random() < 0.05,
      });
    }
    st.clouds = [
      { x: 0.24, y: 0.72, rx: 0.46, ry: 0.21, rot: -0.55, c: mix(P.accent, P.accent2, 0.4), a: 0.20, sp: 0.016, ph: 0 },
      { x: 0.50, y: 0.56, rx: 0.34, ry: 0.15, rot: -0.55, c: P.accent2, a: 0.16, sp: 0.021, ph: 1.7 },
      { x: 0.74, y: 0.38, rx: 0.30, ry: 0.13, rot: -0.55, c: P.tint, a: 0.13, sp: 0.026, ph: 3.2 },
      { x: 0.39, y: 0.60, rx: 0.20, ry: 0.32, rot: 0.55, c: mix(P.accent, P.tint, 0.5), a: 0.09, sp: 0.018, ph: 4.6 },
      { x: 0.64, y: 0.46, rx: 0.17, ry: 0.09, rot: -0.55, c: P.tint, a: 0.10, sp: 0.023, ph: 5.7 },
    ];
    // 暗尘带：把云团切开，才有「星云」而不是「一团光」
    st.lanes = [
      { x: 0.46, y: 0.60, rx: 0.34, ry: 0.055, rot: -0.55, a: 0.26, ph: 0.4 },
      { x: 0.62, y: 0.48, rx: 0.20, ry: 0.035, rot: -0.55, a: 0.20, ph: 2.8 },
    ];
    st.core = { x: 0.72, y: 0.32 };
  }

  function nebulaDraw(c, W, H, t, P, st) {
    var g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, rgba(P.top, 1));
    g.addColorStop(0.55, rgba(P.mid, 1));
    g.addColorStop(1, rgba(P.bottom, 1));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);

    c.globalCompositeOperation = P.blend;
    for (var i = 0; i < st.clouds.length; i++) {
      var cl = st.clouds[i];
      var x = (cl.x + Math.sin(t * cl.sp + cl.ph) * 0.028) * W;
      var y = (cl.y + Math.cos(t * cl.sp * 0.8 + cl.ph) * 0.020) * H;
      var rr = cl.rx * W * (1 + 0.05 * Math.sin(t * cl.sp * 1.3 + cl.ph));
      c.save();
      c.translate(x, y);
      c.rotate(cl.rot + Math.sin(t * cl.sp + cl.ph) * 0.04);
      c.scale(1, cl.ry / cl.rx);
      c.globalAlpha = cl.a * P.k;
      c.drawImage(glowSprite(cl.c), -rr, -rr, rr * 2, rr * 2);
      c.restore();
    }

    // 暗尘带：深色叠在云上，切出层次
    c.globalCompositeOperation = 'source-over';
    var laneColor = P.light ? [255, 255, 255] : [0, 0, 0];
    for (var l = 0; l < st.lanes.length; l++) {
      var ln = st.lanes[l];
      var lx = (ln.x + Math.sin(t * 0.012 + ln.ph) * 0.02) * W;
      var ly = (ln.y + Math.cos(t * 0.010 + ln.ph) * 0.015) * H;
      var lr = ln.rx * W;
      c.save();
      c.translate(lx, ly);
      c.rotate(ln.rot);
      c.scale(1, ln.ry / ln.rx);
      c.globalAlpha = ln.a * (P.light ? 0.55 : 1);
      c.drawImage(glowSprite(laneColor), -lr, -lr, lr * 2, lr * 2);
      c.restore();
    }

    // 云中的亮核
    c.globalCompositeOperation = P.blend;
    var pulse = 0.88 + 0.12 * Math.sin(t * 0.62);
    var cr = Math.min(W, H) * 0.16 * pulse;
    c.globalAlpha = 0.60 * P.k;
    c.drawImage(glowSprite(P.tint), st.core.x * W - cr, st.core.y * H - cr, cr * 2, cr * 2);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';

    // 星场：近处星漂得快一点，形成视差
    for (var s = 0; s < st.stars.length; s++) {
      var star = st.stars[s];
      var sx = ((star.x - t * 0.0045 * star.z) % 1 + 1) % 1;
      var sy = ((star.y - t * 0.0022 * star.z) % 1 + 1) % 1;
      var a = star.a * (0.55 + 0.45 * Math.sin(t * 1.1 * star.z + star.ph));
      c.fillStyle = rgba(P.star, a * (P.light ? 0.45 : 1));
      var px = sx * W;
      var py = sy * H;
      c.fillRect(px, py, star.r, star.r);
      if (star.big) {
        c.fillStyle = rgba(P.star, a * 0.55 * (P.light ? 0.4 : 1));
        c.fillRect(px - 4, py, 9, 0.8);
        c.fillRect(px, py - 4, 0.8, 9);
      }
    }

    vignette(c, W, H, P);
  }

  /* ============================================================
     3. 呼吸光斑 Breathe —— 居中的光核 + 扩散环 + 反射
     ============================================================ */

  function breatheInit(W, H, P, st) {
    st.dust = [];
    for (var i = 0; i < 70; i++) {
      st.dust.push({ x: Math.random(), y: Math.random(), r: rnd(0.5, 1.9), a: rnd(0.12, 0.5), ph: rnd(0, 6.28), sp: rnd(0.004, 0.012) });
    }
    st.rings = [
      { off: 0.00, sp: 0.052, a: 0.20 },
      { off: 0.34, sp: 0.052, a: 0.16 },
      { off: 0.67, sp: 0.052, a: 0.12 },
    ];
    st.cx = 0.5;
    st.cy = 0.44;
  }

  function breatheDraw(c, W, H, t, P, st) {
    var cx = st.cx * W;
    var cy = st.cy * H;
    var base = c.createRadialGradient(cx, cy, 0, cx, cy, Math.max(W, H) * 0.78);
    base.addColorStop(0, rgba(P.light ? P.tint : mix(P.base, P.accent, 0.16), 1));
    base.addColorStop(0.50, rgba(P.mid, 1));
    base.addColorStop(1, rgba(P.bottom, 1));
    c.fillStyle = base;
    c.fillRect(0, 0, W, H);

    var m = Math.min(W, H);
    c.globalCompositeOperation = P.light ? 'source-over' : 'lighter';
    for (var i = 0; i < st.rings.length; i++) {
      var ring = st.rings[i];
      var p = ((t * ring.sp + ring.off) % 1);
      var e = 1 - Math.pow(1 - p, 2.2);
      var rr = (0.06 + e * 0.55) * m;
      var a = Math.pow(1 - p, 1.7) * ring.a * P.k;
      c.strokeStyle = rgba(P.light ? P.grid : P.tint, a);
      c.lineWidth = 1.1;
      c.beginPath();
      c.ellipse(cx, cy, rr, rr * 0.92, 0, 0, 6.2832);
      c.stroke();
    }

    // 光核呼吸：8 秒一个周期
    var breath = Math.sin(t * 0.785);
    var R = m * 0.30 * (1 + 0.055 * breath);
    c.globalAlpha = 0.42 * P.k * (0.88 + 0.12 * breath);
    c.drawImage(glowSprite(P.accent), cx - R, cy - R, R * 2, R * 2);
    var R2 = R * 0.54;
    c.globalAlpha = 0.50 * P.k;
    c.drawImage(glowSprite(P.tint), cx - R2, cy - R2 * 0.92, R2 * 2, R2 * 1.84);

    // 地面反射：压扁的一团光
    var fr = m * 0.34;
    c.globalAlpha = 0.12 * P.k;
    c.drawImage(glowSprite(P.accent), cx - fr, cy + m * 0.34, fr * 2, fr * 0.55);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';

    for (var d = 0; d < st.dust.length; d++) {
      var dust = st.dust[d];
      var dy = ((dust.y - t * dust.sp) % 1 + 1) % 1;
      var da = dust.a * (0.5 + 0.5 * Math.sin(t * 1.4 + dust.ph));
      c.fillStyle = rgba(P.star, da * (P.light ? 0.35 : 0.9));
      c.fillRect(dust.x * W, dy * H, dust.r, dust.r);
    }

    vignette(c, W, H, P);
  }

  /* ============================================================
     4. 网格涟漪 Grid —— 透视网格地面 + 向外扩散的涟漪
     ============================================================ */

  function gridInit(W, H, P, st) {
    st.stars = [];
    for (var i = 0; i < 70; i++) {
      st.stars.push({ x: Math.random(), y: Math.random() * 0.54, r: rnd(0.4, 1.5), a: rnd(0.15, 0.6), ph: rnd(0, 6.28) });
    }
    st.lanes = [];
    for (var j = 0; j < 4; j++) {
      st.lanes.push({ i: [-5, -2, 2, 5][j], ph: j * 0.27 });
    }
  }

  function gridDraw(c, W, H, t, P, st) {
    var hz = H * 0.60;
    var g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, rgba(P.top, 1));
    g.addColorStop(0.56, rgba(mix(P.mid, P.accent, P.light ? 0.02 : 0.07), 1));
    g.addColorStop(0.64, rgba(P.mid, 1));
    g.addColorStop(1, rgba(P.bottom, 1));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);

    for (var i = 0; i < st.stars.length; i++) {
      var s = st.stars[i];
      var a = s.a * (0.55 + 0.45 * Math.sin(t * 0.9 + s.ph));
      c.fillStyle = rgba(P.star, a * (P.light ? 0.35 : 1));
      c.fillRect(s.x * W, s.y * H, s.r, s.r);
    }

    // 地平线辉光
    var hg = c.createLinearGradient(0, hz - H * 0.08, 0, hz + H * 0.03);
    hg.addColorStop(0, rgba(P.accent, 0));
    hg.addColorStop(0.70, rgba(P.accent, 0.24 * P.k));
    hg.addColorStop(1, rgba(P.accent, 0));
    c.fillStyle = hg;
    c.fillRect(0, hz - H * 0.08, W, H * 0.11);

    // 透视网格：竖线汇聚到消失点，横线按指数间距向观察者推进
    var vpx = W * 0.5;
    for (var lane = -12; lane <= 12; lane++) {
      var bx = vpx + lane * (W / 9.5);
      var ga = (0.15 - Math.abs(lane) * 0.0075) * P.k;
      if (ga <= 0.012) continue;
      c.strokeStyle = rgba(P.grid, ga * 0.6);
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(vpx, hz);
      c.lineTo(bx, H);
      c.stroke();
    }
    var scroll = (t * 0.055) % 1;
    for (var k = 0; k <= 11; k++) {
      var p = (k + scroll) / 11;
      var y = hz + (H - hz) * Math.pow(p, 2.6);
      var la = Math.min(0.30, 0.03 + p * 0.26) * P.k;
      c.strokeStyle = rgba(P.grid, la * 0.55);
      c.lineWidth = 1;
      c.beginPath();
      c.moveTo(0, y);
      c.lineTo(W, y);
      c.stroke();
    }

    // 涟漪环（裁到地面区域，别飘到天上）
    c.save();
    c.beginPath();
    c.rect(0, hz, W, H - hz);
    c.clip();
    c.globalCompositeOperation = P.blend;
    for (var r = 0; r < 3; r++) {
      var rp = ((t * 0.075 + r / 3) % 1);
      var rx = Math.max(1, rp * W * 0.95);
      var ry = Math.max(1, rx * 0.30);
      var ra = Math.pow(1 - rp, 1.5) * 0.30 * P.k;
      c.strokeStyle = rgba(P.tint, ra);
      c.lineWidth = 1.2;
      c.beginPath();
      c.ellipse(vpx, hz + (H - hz) * 0.42, rx, ry, 0, 0, 6.2832);
      c.stroke();
    }

    // 顺着某几条经线滑向观察者的脉冲
    for (var l = 0; l < st.lanes.length; l++) {
      var ln = st.lanes[l];
      var lp = ((t * 0.16 + ln.ph) % 1);
      var z = Math.pow(lp, 2.2);
      var px = vpx + ln.i * (W / 9.5) * z;
      var py = hz + (H - hz) * z;
      var sz = 10 + 30 * z;
      c.globalAlpha = Math.min(1, 0.85 - lp * 0.45) * P.k;
      c.drawImage(glowSprite(P.tint), px - sz / 2, py - sz / 2, sz, sz);
    }
    c.globalAlpha = 1;
    c.restore();

    vignette(c, W, H, P);
  }

  /* ============================================================
     5. 液态流体 Liquid —— 慢速聚散的熔岩灯团块 + 玻璃高光
     ============================================================ */

  function liquidInit(W, H, P, st) {
    // 沿对角线排布的一组「液滴」，大小递减，构成明确的主体
    st.drops = [
      { x: 0.38, y: 0.50, r: 0.27, c: mix(P.accent, P.tint, 0.18), ph: 0, sp: 0.09, ax: 0.018, ay: 0.026 },
      { x: 0.58, y: 0.37, r: 0.17, c: P.accent2, ph: 1.9, sp: 0.12, ax: 0.022, ay: 0.018 },
      { x: 0.63, y: 0.64, r: 0.12, c: mix(P.accent2, P.tint, 0.42), ph: 3.4, sp: 0.10, ax: 0.026, ay: 0.018 },
      { x: 0.27, y: 0.69, r: 0.085, c: P.accent, ph: 4.8, sp: 0.13, ax: 0.018, ay: 0.022 },
    ];
    st.bubbles = [];
    for (var i = 0; i < 24; i++) {
      st.bubbles.push({ x: rnd(0.16, 0.80), y: Math.random(), r: rnd(0.8, 2.4), sp: rnd(0.008, 0.020), a: rnd(0.10, 0.35), ph: rnd(0, 6.28) });
    }
    st.ring = { x: 0.46, y: 0.51, rx: 0.40, ry: 0.29, rot: -0.34 };
  }

  function liquidDraw(c, W, H, t, P, st) {
    var m = Math.min(W, H);
    var g = c.createRadialGradient(W * 0.44, H * 0.46, 0, W * 0.5, H * 0.55, Math.max(W, H) * 0.82);
    g.addColorStop(0, rgba(P.light ? P.tint : mix(P.base, P.accent2, 0.11), 1));
    g.addColorStop(0.55, rgba(P.mid, 1));
    g.addColorStop(1, rgba(P.bottom, 1));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);

    // 玻璃容器：整圈淡描边 + 左上更亮的一段弧
    var rg = st.ring;
    c.strokeStyle = rgba(P.light ? P.grid : P.tint, P.light ? 0.10 : 0.06);
    c.lineWidth = 1;
    c.beginPath();
    c.ellipse(rg.x * W, rg.y * H, rg.rx * m, rg.ry * m, rg.rot, 0, 6.2832);
    c.stroke();
    c.strokeStyle = rgba([255, 255, 255], P.light ? 0.45 : 0.16);
    c.lineWidth = 1.3;
    c.beginPath();
    c.ellipse(rg.x * W, rg.y * H, rg.rx * m, rg.ry * m, rg.rot, Math.PI * 0.86, Math.PI * 1.32);
    c.stroke();

    for (var i = 0; i < st.drops.length; i++) {
      var d = st.drops[i];
      var cx = (d.x + Math.sin(t * d.sp + d.ph) * d.ax) * W;
      var cy = (d.y + Math.cos(t * d.sp * 0.85 + d.ph) * d.ay) * H;
      var R = d.r * m * (1 + 0.03 * Math.sin(t * d.sp * 1.6 + d.ph));
      var sq = 1 + 0.05 * Math.sin(t * 0.6 + d.ph);
      var rx = R * sq;
      var ry = R * (2 - sq);

      // 外层柔光
      c.globalCompositeOperation = P.blend;
      c.globalAlpha = 0.20 * P.k;
      c.drawImage(glowSprite(d.c), cx - rx * 1.35, cy - ry * 1.35, rx * 2.7, ry * 2.7);
      c.globalAlpha = 1;

      // 液滴本体：光从左上来，中心亮、边缘透明
      c.globalCompositeOperation = 'source-over';
      var body = c.createRadialGradient(cx - rx * 0.32, cy - ry * 0.32, R * 0.04, cx, cy, R);
      body.addColorStop(0, rgba(mix(d.c, [255, 255, 255], 0.16), (P.light ? 0.46 : 0.52) * P.k));
      body.addColorStop(0.55, rgba(d.c, (P.light ? 0.30 : 0.36) * P.k));
      body.addColorStop(0.92, rgba(d.c, 0.10 * P.k));
      body.addColorStop(1, rgba(d.c, 0));
      c.fillStyle = body;
      c.beginPath();
      c.ellipse(cx, cy, rx, ry, 0, 0, 6.2832);
      c.fill();

      // 边缘反光（rim light）：左上白、右下强调色
      var rim = c.createLinearGradient(cx - rx, cy - ry, cx + rx, cy + ry);
      rim.addColorStop(0, rgba([255, 255, 255], P.light ? 0.60 : 0.24));
      rim.addColorStop(0.45, rgba(d.c, 0.06));
      rim.addColorStop(1, rgba(P.tint, P.light ? 0.45 : 0.26));
      c.strokeStyle = rim;
      c.lineWidth = 1.3;
      c.beginPath();
      c.ellipse(cx, cy, Math.max(1, rx - 0.6), Math.max(1, ry - 0.6), 0, 0, 6.2832);
      c.stroke();

      // 高光点
      var hl = R * 0.30;
      c.globalCompositeOperation = P.blend;
      c.globalAlpha = (P.light ? 0.30 : 0.20) * P.k;
      c.drawImage(glowSprite([255, 255, 255]), cx - rx * 0.34 - hl, cy - ry * 0.36 - hl, hl * 2, hl * 2);
      c.globalAlpha = 1;
    }

    // 上升的小气泡
    c.globalCompositeOperation = P.blend;
    for (var k = 0; k < st.bubbles.length; k++) {
      var bb = st.bubbles[k];
      var y = ((bb.y - t * bb.sp) % 1 + 1) % 1;
      var ba = bb.a * (0.55 + 0.45 * Math.sin(t * 1.2 + bb.ph)) * P.k;
      c.fillStyle = rgba(P.tint, ba);
      c.beginPath();
      c.arc((bb.x + Math.sin(y * 6.28 + bb.ph) * 0.012) * W, y * H, bb.r, 0, 6.2832);
      c.fill();
    }
    c.globalCompositeOperation = 'source-over';

    vignette(c, W, H, P);
  }

  /* ============================================================
     6. 流动渐变 Flow —— 多层大尺度色晕沿对角线缓慢漂移
     ============================================================ */

  function flowInit(W, H, P, st) {
    // 多层大尺度色晕沿对角线缓慢漂移，叠出「流动的渐变」
    // （不用硬边光带：描边会露边，色晕天然无缝）
    st.washes = [];
    for (var i = 0; i < 8; i++) {
      st.washes.push({
        x: rnd(0.04, 0.96),
        y: rnd(0.04, 0.96),
        r: rnd(0.22, 0.46),
        c: [P.accent, P.accent2, P.tint, mix(P.accent, P.accent2, 0.5)][i % 4],
        a: rnd(0.13, 0.22),
        sp: rnd(0.020, 0.055),
        ph: rnd(0, 6.28),
        ax: rnd(0.05, 0.11),
        ay: rnd(0.035, 0.085),
      });
    }
    // 几条很淡的流线，交代方向
    st.lines = [];
    for (var j = 0; j < 3; j++) {
      st.lines.push({
        y: 0.22 + j * 0.28,
        amp: rnd(0.020, 0.040),
        k: rnd(0.9, 1.6),
        sp: rnd(0.05, 0.09),
        ph: rnd(0, 6.28),
        a: rnd(0.05, 0.10),
      });
    }
    st.dust = [];
    for (var d = 0; d < 40; d++) {
      st.dust.push({ x: Math.random(), y: Math.random(), r: rnd(0.5, 1.6), a: rnd(0.10, 0.38), sp: rnd(0.004, 0.010), ph: rnd(0, 6.28) });
    }
  }

  function flowDraw(c, W, H, t, P, st) {
    // 底色也是斜向渐变，色晕叠加后不会出现「中间一块死黑」
    var g = c.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, rgba(mix(P.base, P.accent2, P.light ? 0.04 : 0.16), 1));
    g.addColorStop(0.5, rgba(P.mid, 1));
    g.addColorStop(1, rgba(mix(P.base, P.accent, P.light ? 0.03 : 0.10), 1));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);

    c.globalCompositeOperation = P.blend;
    for (var i = 0; i < st.washes.length; i++) {
      var w = st.washes[i];
      var x = (w.x + Math.sin(t * w.sp + w.ph) * w.ax) * W;
      var y = (w.y + Math.cos(t * w.sp * 0.85 + w.ph) * w.ay) * H;
      var r = w.r * Math.max(W, H) * (1 + 0.07 * Math.sin(t * w.sp * 1.5 + w.ph));
      c.globalAlpha = w.a * P.k;
      c.drawImage(glowSprite(w.c), x - r, y - r, r * 2, r * 2);
    }
    c.globalAlpha = 1;

    // 流线
    c.lineCap = 'round';
    for (var l = 0; l < st.lines.length; l++) {
      var ln = st.lines[l];
      c.strokeStyle = rgba(P.tint, ln.a * P.k);
      c.lineWidth = 1.1;
      c.beginPath();
      var x2;
      for (x2 = 0; x2 <= W; x2 += Math.max(18, W / 50)) {
        var u = x2 / W;
        var y2 = ln.y * H + Math.sin(u * Math.PI * 2 * ln.k + t * ln.sp + ln.ph) * ln.amp * H + (u - 0.5) * 0.12 * H;
        if (x2 === 0) c.moveTo(x2, y2);
        else c.lineTo(x2, y2);
      }
      c.stroke();
    }
    c.globalCompositeOperation = 'source-over';

    for (var d = 0; d < st.dust.length; d++) {
      var dust = st.dust[d];
      var dx = ((dust.x + t * dust.sp) % 1 + 1) % 1;
      var da = dust.a * (0.5 + 0.5 * Math.sin(t * 1.3 + dust.ph));
      c.fillStyle = rgba(P.star, da * (P.light ? 0.3 : 0.9));
      c.fillRect(dx * W, dust.y * H, dust.r, dust.r);
    }

    vignette(c, W, H, P);
  }

  /* ============================================================
     我的世界风格壁纸：全部用方块 / 像素矩形画出来，
     不依赖任何贴图资源，配色跟随界面强调色。
     ============================================================ */

  function pxUnit(W) { return Math.max(2, Math.round(W / 240)); }

  /* ---------- 像素夜空：方块月亮 + 星星 + 山丘 + 树 ---------- */

  function mcSkyInit(W, H, P, st) {
    st.stars = [];
    for (var i = 0; i < 90; i++) {
      st.stars.push({
        x: rnd(0, 1), y: rnd(0, 0.60),
        s: Math.random() < 0.22 ? 2 : 1,
        a: rnd(0.30, 0.95), ph: rnd(0, 6.28), sp: rnd(0.5, 2.0),
      });
    }
    st.clouds = [];
    for (var c0 = 0; c0 < 5; c0++) {
      st.clouds.push({ x: rnd(0, 1), y: rnd(0.08, 0.40), w: rnd(0.14, 0.30), sp: rnd(0.004, 0.011), a: rnd(0.10, 0.22) });
    }
    st.hills = [];
    var hx = -0.04;
    while (hx < 1.05) {
      var hw = rnd(0.05, 0.12);
      st.hills.push({ x: hx, w: hw, h: rnd(0.05, 0.19) });
      hx += hw;
    }
    st.trees = [];
    for (var t0 = 0; t0 < 7; t0++) st.trees.push({ x: rnd(0.03, 0.97), s: rnd(0.55, 1.15) });
  }

  function mcSkyDraw(c, W, H, t, P, st) {
    var px = pxUnit(W);

    var g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, rgba(mix([6, 12, 32], P.accent, P.light ? 0.04 : 0.07), 1));
    g.addColorStop(0.52, rgba(mix([11, 21, 48], P.accent, P.light ? 0.03 : 0.04), 1));
    g.addColorStop(1, rgba(mix([9, 16, 32], P.base, 0.30), 1));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);

    for (var i = 0; i < st.stars.length; i++) {
      var s = st.stars[i];
      var a = s.a * (0.55 + 0.45 * Math.sin(t * s.sp + s.ph));
      c.fillStyle = rgba(mix([255, 255, 255], P.tint, 0.30), a * (P.light ? 0.35 : 0.9));
      c.fillRect(Math.floor(s.x * W / px) * px, Math.floor(s.y * H / px) * px, px * s.s, px * s.s);
    }

    // 方块月亮（正方形 + 两个暗色坑 + 一圈柔光）
    var mw = px * 9;
    var mx = Math.floor((W * 0.84 - mw) / px) * px;
    var my = Math.floor(H * 0.18 / px) * px;
    var glow = c.createRadialGradient(mx + mw / 2, my + mw / 2, 0, mx + mw / 2, my + mw / 2, mw * 3.4);
    glow.addColorStop(0, rgba(mix([255, 248, 214], P.accent, 0.12), P.light ? 0.28 : 0.34));
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = glow;
    c.fillRect(mx - mw * 3.4, my - mw * 3.4, mw * 7.8, mw * 7.8);
    c.fillStyle = rgba([246, 241, 212], 1);
    c.fillRect(mx, my, mw, mw);
    c.fillStyle = rgba([214, 205, 176], 1);
    c.fillRect(mx + px, my + px * 2, px * 2, px * 2);
    c.fillRect(mx + px * 5, my + px * 5, px * 2, px * 2);

    // 像素云（两层矩形，横向漂移后回卷）
    for (var ci = 0; ci < st.clouds.length; ci++) {
      var cd = st.clouds[ci];
      var cx = ((cd.x + t * cd.sp) % 1.2 - 0.1) * W;
      var cy = cd.y * H;
      var cw = cd.w * W;
      c.fillStyle = rgba(mix([196, 208, 234], P.tint, 0.18), cd.a * (P.light ? 1.5 : 1));
      c.fillRect(Math.floor(cx / px) * px, Math.floor(cy / px) * px, Math.floor(cw / px) * px, px * 2);
      c.fillRect(Math.floor((cx + cw * 0.18) / px) * px, Math.floor((cy - px * 2) / px) * px, Math.floor(cw * 0.46 / px) * px, px * 2);
    }

    // 阶梯状方块山丘：两层远近山，全部按像素网格取整，边界才像方块堆的
    var groundY = Math.floor(H * 0.78 / px) * px;
    var layers = [
      { top: 0.10, amp: 0.09, freq: 1.7, off: 0.6, col: mix([15, 24, 46], P.accent, 0.03) },
      { top: 0.045, amp: 0.055, freq: 2.6, off: 2.1, col: mix([9, 15, 30], P.accent, 0.02) },
    ];
    for (var li = 0; li < layers.length; li++) {
      var L = layers[li];
      var stepW = px * 6;
      for (var sx = 0; sx < W; sx += stepW) {
        var u2 = sx / W;
        var hgt = (L.top + L.amp * (0.5 + 0.5 * Math.sin(u2 * Math.PI * 2 * L.freq + L.off))) * H;
        var top2 = groundY - Math.round(hgt / px) * px;
        c.fillStyle = rgba(L.col, 1);
        c.fillRect(sx, top2, stepW, groundY - top2);
        // 每个方块顶上一条更亮的面，做出「看到顶面」的立体感
        c.fillStyle = 'rgba(255,255,255,0.055)';
        c.fillRect(sx, top2, stepW, px);
      }
    }

    // 草地 + 泥土：草地亮一条，泥土压暗
    c.fillStyle = rgba([19, 43, 27], 1);
    c.fillRect(0, groundY, W, H - groundY);
    c.fillStyle = rgba([35, 76, 45], 1);
    c.fillRect(0, groundY, W, px * 2);
    c.fillStyle = 'rgba(0,0,0,0.18)';
    c.fillRect(0, groundY + px * 2, W, px * 4);

    // 树：矮一点、方块树冠，别拉成细长条
    for (var ti = 0; ti < st.trees.length; ti++) {
      var tr = st.trees[ti];
      var tx = Math.floor(tr.x * W / px) * px;
      var trunkH = px * 4 * tr.s;
      c.fillStyle = rgba([52, 36, 22], 1);
      c.fillRect(tx, groundY - trunkH, px * 2, Math.ceil(trunkH / px) * px);
      var leafW = Math.round(px * 6 * tr.s);
      var leafH = Math.round(px * 4 * tr.s);
      c.fillStyle = rgba([34, 84, 44], 1);
      c.fillRect(tx - Math.floor((leafW - px * 2) / 2 / px) * px, groundY - trunkH - leafH, leafW, leafH);
      c.fillStyle = rgba([52, 112, 58], 1);
      c.fillRect(tx - Math.floor((leafW - px * 2) / 2 / px) * px, groundY - trunkH - leafH, leafW, px);
    }

    vignette(c, W, H, P);
  }

  /* ---------- 熔岩下界：流动的熔岩带 + 黑曜石砖 + 上升火星 ---------- */

  function mcLavaInit(W, H, P, st) {
    st.embers = [];
    for (var i = 0; i < 70; i++) {
      st.embers.push({
        x: rnd(0, 1), y: rnd(0, 1),
        s: Math.random() < 0.3 ? 3 : 2,
        a: rnd(0.25, 0.8), sp: rnd(0.010, 0.045), ph: rnd(0, 6.28), ax: rnd(0.002, 0.010),
      });
    }
    st.bands = [
      { y: 0.52, h: 0.13, amp: 0.030, sp: 0.30, ph: 0.0 },
      { y: 0.66, h: 0.10, amp: 0.022, sp: 0.22, ph: 1.7 },
      { y: 0.78, h: 0.16, amp: 0.026, sp: 0.16, ph: 3.4 },
    ];
  }

  function mcLavaDraw(c, W, H, t, P, st) {
    var px = pxUnit(W) * 2;

    var g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, rgba([20, 11, 12], 1));
    g.addColorStop(0.45, rgba([32, 14, 13], 1));
    g.addColorStop(1, rgba([14, 8, 9], 1));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);

    // 黑曜石砖：横向砖缝 + 错位竖缝
    c.fillStyle = 'rgba(255,255,255,0.035)';
    var bh = px * 4;
    for (var y = 0; y < H; y += bh) {
      c.fillRect(0, y, W, 1);
      var bwid = px * 7;
      var off = (Math.floor(y / bh) % 2) * (bwid / 2);
      for (var x = -off; x < W; x += bwid) c.fillRect(x, y, 1, bh);
    }

    // 熔岩带：按像素块逐列算高度，边界才有台阶感
    for (var bi = 0; bi < st.bands.length; bi++) {
      var band = st.bands[bi];
      var yBase = band.y * H;
      var bandH = band.h * H;
      for (var col = 0; col < W; col += px) {
        var u = col / W;
        var wob = Math.sin(u * Math.PI * 3 + t * band.sp + band.ph) * band.amp * H
          + Math.sin(u * Math.PI * 7 - t * band.sp * 1.7 + band.ph * 2) * band.amp * 0.4 * H;
        var top = yBase + wob;
        var hot = 0.5 + 0.5 * Math.sin(u * Math.PI * 5 + t * band.sp * 2.2 + band.ph);
        c.fillStyle = rgba(mix([150, 40, 12], [255, 168, 46], hot), 0.92);
        c.fillRect(col, top, px, Math.ceil(bandH / px) * px);
        c.fillStyle = rgba(mix([255, 208, 90], P.accent, 0.15), 0.55 + 0.35 * hot);
        c.fillRect(col, top, px, px);
      }

      c.globalCompositeOperation = 'lighter';
      var gg = c.createLinearGradient(0, yBase - bandH * 0.8, 0, yBase + bandH);
      gg.addColorStop(0, 'rgba(0,0,0,0)');
      gg.addColorStop(1, rgba([255, 120, 40], 0.16));
      c.fillStyle = gg;
      c.fillRect(0, yBase - bandH * 0.8, W, bandH * 1.8);
      c.globalCompositeOperation = 'source-over';
    }

    // 底部黑岩台阶，压住熔岩
    var gy = H * 0.94;
    for (var sx = 0; sx < W; sx += px * 6) {
      var sh = px * (2 + Math.floor((sx / (px * 6)) % 3));
      c.fillStyle = rgba([18, 10, 10], 1);
      c.fillRect(sx, gy - sh, px * 6, H - gy + sh);
      c.fillStyle = 'rgba(255,255,255,0.03)';
      c.fillRect(sx, gy - sh, px * 6, 1);
    }

    // 上升的火星
    for (var ei = 0; ei < st.embers.length; ei++) {
      var em = st.embers[ei];
      var ex = ((em.x + Math.sin(t * em.sp * 3 + em.ph) * em.ax) % 1 + 1) % 1;
      var ey = ((em.y - t * em.sp) % 1 + 1) % 1;
      var ea = em.a * (0.45 + 0.55 * Math.sin(t * 1.6 + em.ph));
      c.fillStyle = rgba(mix([255, 190, 90], P.accent, 0.2), ea);
      c.fillRect(Math.floor(ex * W / px) * px, Math.floor(ey * H / px) * px, px * (em.s / 2), px * (em.s / 2));
    }

    vignette(c, W, H, P);
  }

  /* ---------- 末地虚空：漂浮末地石方块 + 紫色粒子 ---------- */

  function mcEndInit(W, H, P, st) {
    st.blocks = [];
    for (var i = 0; i < 12; i++) {
      st.blocks.push({
        x: rnd(0.05, 0.95), y: rnd(0.10, 0.90),
        s: rnd(10, 26), ph: rnd(0, 6.28), sp: rnd(0.10, 0.30), ax: rnd(0.004, 0.014),
      });
    }
    st.motes = [];
    for (var m = 0; m < 60; m++) {
      st.motes.push({ x: rnd(0, 1), y: rnd(0, 1), s: Math.random() < 0.3 ? 2 : 1, a: rnd(0.2, 0.7), sp: rnd(0.002, 0.008), ph: rnd(0, 6.28) });
    }
  }

  function mcEndDraw(c, W, H, t, P, st) {
    var px = pxUnit(W);

    var g = c.createRadialGradient(W * 0.5, H * 0.42, 0, W * 0.5, H * 0.5, Math.max(W, H) * 0.72);
    g.addColorStop(0, rgba(mix([26, 16, 44], P.accent, P.light ? 0.10 : 0.20), 1));
    g.addColorStop(0.55, rgba([14, 10, 26], 1));
    g.addColorStop(1, rgba([7, 5, 12], 1));
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);

    c.globalCompositeOperation = 'lighter';
    var core = c.createRadialGradient(W * 0.5, H * 0.55, 0, W * 0.5, H * 0.55, Math.min(W, H) * 0.46);
    core.addColorStop(0, rgba(mix([170, 120, 255], P.accent, 0.25), P.light ? 0.10 : 0.16));
    core.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = core;
    c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'source-over';

    // 漂浮方块：顶面 / 侧面拼出体积
    for (var i = 0; i < st.blocks.length; i++) {
      var b = st.blocks[i];
      var bx = (b.x + Math.sin(t * b.sp + b.ph) * b.ax) * W;
      var by = (b.y + Math.cos(t * b.sp * 0.8 + b.ph) * b.ax * 0.7) * H;
      var s = Math.max(px * 4, Math.round(b.s * (W / 1000) / px) * px);
      var sn = Math.floor(bx / px) * px;
      var sm = Math.floor(by / px) * px;
      c.fillStyle = rgba(mix([86, 76, 104], P.accent, 0.06), 0.85);
      c.fillRect(sn, sm + s * 0.65, s, s * 0.35);
      c.fillStyle = rgba(mix([132, 122, 146], P.accent, 0.10), 0.95);
      c.fillRect(sn, sm, s, s * 0.7);
      c.fillStyle = rgba(mix([176, 168, 192], P.accent, 0.12), 0.95);
      c.fillRect(sn, sm, s, s * 0.22);
      c.fillStyle = 'rgba(255,255,255,0.10)';
      c.fillRect(sn + px, sm + s * 0.30, px * 2, px * 2);
      c.fillRect(sn + s - px * 3, sm + s * 0.44, px, px);
    }

    // 紫色浮尘
    for (var mi = 0; mi < st.motes.length; mi++) {
      var mo = st.motes[mi];
      var mx = ((mo.x + t * mo.sp) % 1 + 1) % 1;
      var my = ((mo.y - t * mo.sp * 0.7) % 1 + 1) % 1;
      var ma = mo.a * (0.4 + 0.6 * Math.sin(t * 1.2 + mo.ph));
      c.fillStyle = rgba(mix([200, 170, 255], P.tint, 0.25), ma * (P.light ? 0.4 : 0.85));
      c.fillRect(Math.floor(mx * W / px) * px, Math.floor(my * H / px) * px, px * mo.s, px * mo.s);
    }

    vignette(c, W, H, P);
  }

  /* ---------------- 壁纸清单 ---------------- */

  var WALLS = [
    { id: 'aurora', name: '极光', desc: '帘幕 · 山脊 · 星空', init: auroraInit, draw: auroraDraw },
    { id: 'nebula', name: '星云粒子', desc: '斜向星云 · 视差星场', init: nebulaInit, draw: nebulaDraw },
    { id: 'breathe', name: '呼吸光斑', desc: '光核 · 扩散环 · 反射', init: breatheInit, draw: breatheDraw },
    { id: 'grid', name: '网格涟漪', desc: '透视地面 · 涟漪脉冲', init: gridInit, draw: gridDraw },
    { id: 'liquid', name: '液态流体', desc: '熔岩灯团块 · 玻璃高光', init: liquidInit, draw: liquidDraw },
    { id: 'flow', name: '流动渐变', desc: '斜向漂移 · 多层色晕', init: flowInit, draw: flowDraw },
    { id: 'mcSky', name: '像素夜空', desc: '我的世界 · 方块月亮 · 方块山丘', init: mcSkyInit, draw: mcSkyDraw },
    { id: 'mcLava', name: '熔岩下界', desc: '我的世界 · 流动熔岩 · 上升火星', init: mcLavaInit, draw: mcLavaDraw },
    { id: 'mcEnd', name: '末地虚空', desc: '我的世界 · 漂浮末地石 · 紫色浮尘', init: mcEndInit, draw: mcEndDraw },
  ];

  function byId(id) {
    for (var i = 0; i < WALLS.length; i++) if (WALLS[i].id === id) return WALLS[i];
    return null;
  }

  /* ---------------- 运行时状态 ---------------- */

  var canvas = null;
  var ctx = null;
  var cur = null;
  var palette = null;
  var W = 0;
  var H = 0;

  var running = false;
  var paused = false;
  var degraded = false;
  var degradeReason = '';
  var autoDegrade = true;
  var timer = null;
  var t0 = 0;
  var offset = 0;
  var nextAt = 0;

  var frames = 0;
  var emaCost = 0;
  var emaInterval = 0;
  var over = 0;
  var lastFrameAt = 0;
  var fps = 0;
  var fpsCount = 0;
  var fpsStart = 0;
  var listenersBound = false;

  function reduceMotion() {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (e) {
      return false;
    }
  }

  function emitState() {
    try {
      window.dispatchEvent(new CustomEvent('wallpaperfx:state', { detail: stats() }));
    } catch (e) { /* 忽略 */ }
  }

  function stats() {
    return {
      id: cur ? cur.def.id : '',
      running: running,
      paused: paused,
      degraded: degraded,
      reason: degradeReason,
      autoDegrade: autoDegrade,
      fps: Math.round(fps),
      frameMs: Math.round(emaCost * 100) / 100,
      intervalMs: Math.round(emaInterval * 100) / 100,
      over: over,
      accent: palette ? hex(palette.accent) : '',
      mode: document.body.getAttribute('data-mode') || 'dark',
    };
  }

  function drawFrame(t) {
    if (!ctx || !cur) return;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    cur.def.draw(ctx, W, H, t, palette, cur.state);
  }

  function renderStatic(t) {
    drawFrame(t);
  }

  function schedule(delay) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(loop, Math.max(0, delay));
  }

  function loop() {
    timer = null;
    if (!running || paused) return;
    var now = performance.now();
    var dt = lastFrameAt ? now - lastFrameAt : FRAME_MS;
    lastFrameAt = now;
    var t = (now - t0) / 1000;
    var c0 = performance.now();
    drawFrame(t);
    var cost = performance.now() - c0;

    frames++;
    fpsCount++;
    if (now - fpsStart >= 1000) {
      fps = fpsCount * 1000 / (now - fpsStart);
      fpsStart = now;
      fpsCount = 0;
    }

    // 低性能模式：绘制耗时或实际帧间隔持续超标 → 降级为静帧
    if (autoDegrade && frames > WARMUP_FRAMES) {
      emaCost = emaCost ? emaCost * 0.88 + cost * 0.12 : cost;
      emaInterval = emaInterval ? emaInterval * 0.88 + dt * 0.12 : dt;
      if (emaCost > DEGRADE_COST_MS || emaInterval > DEGRADE_INTERVAL_MS) over++;
      else if (over > 0) over--;
      if (over >= DEGRADE_AFTER) {
        degrade('perf');
        return;
      }
    }

    // 固定节拍：按绝对时间累加，避免 setTimeout 抖动把 30fps 拖成 25fps
    if (!nextAt) nextAt = now;
    nextAt += FRAME_MS;
    var delay = nextAt - performance.now();
    if (delay < 3) {
      nextAt = performance.now();
      delay = 4;
    }
    timer = setTimeout(loop, delay);
  }

  function degrade(reason) {
    degraded = true;
    degradeReason = reason || 'perf';
    if (timer) { clearTimeout(timer); timer = null; }
    // 降级后只保留一帧静态画面，不再有逐帧重绘
    renderStatic(6.2);
    emitState();
  }

  function recover() {
    if (!degraded) return;
    degraded = false;
    degradeReason = '';
    frames = 0;
    emaCost = 0;
    emaInterval = 0;
    over = 0;
    t0 = performance.now() - offset * 1000;
    lastFrameAt = 0;
    nextAt = 0;
    if (!paused) schedule(0);
    emitState();
  }

  function setPaused(p) {
    if (p === paused) return;
    paused = p;
    if (p) {
      if (timer) { clearTimeout(timer); timer = null; }
      if (running) offset = (performance.now() - t0) / 1000;
    } else if (running) {
      t0 = performance.now() - offset * 1000;
      lastFrameAt = 0;
      nextAt = 0;
      if (!degraded) schedule(0);
    }
    emitState();
  }

  function resizeCanvas() {
    if (!canvas) return;
    var rect = canvas.getBoundingClientRect();
    var cw = Math.max(1, Math.round(rect.width));
    var ch = Math.max(1, Math.round(rect.height));
    var dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    var nw = Math.max(2, Math.round(cw * dpr * RENDER_Q));
    var nh = Math.max(2, Math.round(ch * dpr * RENDER_Q));
    if (nw === W && nh === H) return;
    W = nw;
    H = nh;
    canvas.width = W;
    canvas.height = H;
    ctx = canvas.getContext('2d', { alpha: false });
    if (cur) {
      cur.state = {};
      cur.def.init(W, H, palette, cur.state);
    }
  }

  var resizeTimer = null;

  function bindListeners() {
    if (listenersBound) return;
    listenersBound = true;

    document.addEventListener('visibilitychange', function () {
      if (!running) return;
      if (document.hidden) setPaused(true);
      else setPaused(!document.hasFocus());
    });

    window.addEventListener('blur', function () {
      if (running) setPaused(true);
    });
    window.addEventListener('focus', function () {
      if (running) setPaused(document.hidden);
    });

    window.addEventListener('resize', function () {
      if (!running) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        resizeTimer = null;
        if (!running) return;
        resizeCanvas();
        if (degraded) renderStatic(6.2);
        else if (!paused) drawFrame((performance.now() - t0) / 1000);
      }, 180);
    });
  }

  /* ---------------- 对外接口 ---------------- */

  function start(id, opts) {
    autoDegrade = !opts || opts.auto !== false;
    var def = byId(id) || WALLS[0];
    var same = running && cur && cur.def.id === def.id;
    if (same) {
      if (canvas) canvas.hidden = false;
      refresh();
      if (!autoDegrade && degraded && degradeReason === 'perf') recover();
      return;
    }

    stop();
    canvas = document.getElementById('bg-canvas');
    if (!canvas) return;
    canvas.hidden = false;
    ctx = canvas.getContext('2d', { alpha: false });
    W = 0;
    H = 0;
    resizeCanvas();
    palette = readPalette();
    spriteCache = Object.create(null);
    cur = { def: def, state: {} };
    def.init(W, H, palette, cur.state);

    degraded = false;
    degradeReason = '';
    frames = 0;
    emaCost = 0;
    emaInterval = 0;
    over = 0;
    fps = 0;
    fpsCount = 0;
    fpsStart = performance.now();
    lastFrameAt = 0;
    nextAt = 0;
    offset = 0;
    t0 = performance.now();
    running = true;

    bindListeners();

    // 系统「减少动态效果」直接静帧，尊重无障碍设置
    if (autoDegrade && reduceMotion()) {
      degraded = true;
      degradeReason = 'reduced-motion';
      renderStatic(6.2);
      emitState();
      return;
    }

    paused = document.hidden || !document.hasFocus();
    if (paused) renderStatic(4.0);
    else schedule(0);
    emitState();
  }

  function stop() {
    running = false;
    paused = false;
    if (timer) { clearTimeout(timer); timer = null; }
    if (canvas) canvas.hidden = true;
    cur = null;
    degraded = false;
    degradeReason = '';
    frames = 0;
    emaCost = 0;
    emaInterval = 0;
    over = 0;
    fps = 0;
    nextAt = 0;
  }

  /** 主题 / 明暗 / OLED 切换后立即重取颜色并出一帧，不等下一个节拍 */
  function refresh() {
    if (!running || !cur) return;
    palette = readPalette();
    spriteCache = Object.create(null);
    cur.state = {};
    cur.def.init(W, H, palette, cur.state);
    if (degraded) renderStatic(6.2);
    else drawFrame(paused ? 4.0 : (performance.now() - t0) / 1000);
    emitState();
  }

  function setAutoDegrade(on) {
    autoDegrade = !!on;
    // 改开关后重新开始检测：用户在「静帧」状态下再点开关，期望画面能恢复
    if (degraded && degradeReason === 'perf') recover();
    else emitState();
  }

  /** 静态预览：按给定尺寸画一张 t=7s 的定格，不启动任何动画 */
  function paintPreview(cv, id, cssW, cssH) {
    var def = byId(id);
    if (!cv || !def) return;
    var dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    var w = Math.max(2, Math.round((cssW || 168) * dpr));
    var h = Math.max(2, Math.round((cssH || 94) * dpr));
    cv.width = w;
    cv.height = h;
    var c = cv.getContext('2d', { alpha: false });
    var p = palette || readPalette();
    var st = {};
    def.init(w, h, p, st);
    def.draw(c, w, h, 7.0, p, st);
  }

  window.WallpaperFX = {
    list: function () {
      return WALLS.map(function (w) {
        return { id: w.id, name: w.name, desc: w.desc };
      });
    },
    start: start,
    stop: stop,
    refresh: refresh,
    setAutoDegrade: setAutoDegrade,
    paintPreview: paintPreview,
    isDegraded: function () { return degraded; },
    stats: stats,
  };
})();
