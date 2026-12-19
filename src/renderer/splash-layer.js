'use strict';

// 启动动画层：只负责显示主进程推来的真实阶段，播完自己移除。
// 互动只执行 scene.json 白名单效果，永远不 eval、不执行任何字符串代码。
(() => {
  const layer = document.getElementById('nebula-splash');
  if (!layer) return;

  const stagesEl = document.getElementById('ns-stages');
  const titleEl = document.getElementById('ns-title');
  const artEl = document.getElementById('ns-art');
  const hintEl = layer.querySelector('.ns-hint');
  const rows = new Map();
  const cleanupFns = [];
  let removed = false;
  let theme = null;
  let scene = { interactive: [] };
  let baseUrl = '';
  let clickCount = 0;
  let keyBuffer = '';
  let keyTimer = null;
  let idleTimer = null;
  let burstTimer = null;
  let particleTimer = null;
  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    cleanupFns.push(() => {
      try { target.removeEventListener(type, fn, opts); } catch { /* ignore */ }
    });
  }

  function cleanup() {
    cleanupFns.splice(0).forEach((fn) => { try { fn(); } catch { /* ignore */ } });
    clearTimeout(keyTimer);
    clearTimeout(idleTimer);
    clearTimeout(burstTimer);
    clearInterval(particleTimer);
    artEl.style.transform = '';
  }

  function remove() {
    if (removed) return;
    removed = true;
    cleanup();
    layer.classList.add('ns-leave');
    setTimeout(() => { try { layer.remove(); } catch { /* ignore */ } }, 320);
  }

  function renderRow(key, label, state) {
    let row = rows.get(key);
    if (!row) {
      row = document.createElement('div');
      row.className = 'ns-row';
      row.innerHTML = '<span class="ns-dot">·</span><span class="ns-label"></span>';
      stagesEl.appendChild(row);
      rows.set(key, row);
    }
    row.querySelector('.ns-label').textContent = label || key;
    row.className = 'ns-row' + (state ? ` ns-${state}` : '');
    row.querySelector('.ns-dot').textContent = state === 'done' ? '✓' : (state === 'active' ? '›' : '·');
    if (state === 'active' || state === 'done') fireStage(key);
  }

  function targetOf(name) {
    if (name === 'title') return titleEl;
    if (name === 'progress' || name === 'stages') return stagesEl;
    if (name === 'layer' || name === 'stage') return layer;
    return artEl;
  }

  function addClassOnce(el, cls, ms) {
    if (!el) return;
    el.classList.remove(cls);
    // 强制重排，保证连续触发也能看到动画
    void el.offsetWidth;
    el.classList.add(cls);
    setTimeout(() => { try { el.classList.remove(cls); } catch { /* ignore */ } }, ms);
  }

  function burstAt(ev) {
    const r = layer.getBoundingClientRect();
    const x = (ev && ev.clientX ? ev.clientX - r.left : r.width / 2);
    const y = (ev && ev.clientY ? ev.clientY - r.top : r.height / 2);
    const spark = document.createElement('div');
    spark.className = 'ns-burst';
    spark.style.left = x + 'px';
    spark.style.top = y + 'px';
    layer.appendChild(spark);
    setTimeout(() => { try { spark.remove(); } catch { /* ignore */ } }, 720);
  }

  function rippleAt(ev) {
    const r = layer.getBoundingClientRect();
    const ring = document.createElement('div');
    ring.className = 'ns-ripple';
    ring.style.left = ((ev && ev.clientX ? ev.clientX - r.left : r.width / 2) - 10) + 'px';
    ring.style.top = ((ev && ev.clientY ? ev.clientY - r.top : r.height / 2) - 10) + 'px';
    layer.appendChild(ring);
    setTimeout(() => { try { ring.remove(); } catch { /* ignore */ } }, 700);
  }

  function spawnParticles(preset) {
    if (reduceMotion) return;
    const old = layer.querySelector('.ns-particles');
    if (old) old.remove();
    const box = document.createElement('div');
    box.className = `ns-particles ns-p-${preset || 'starfield'}`;
    const n = preset === 'rain' ? 40 : (preset === 'snow' ? 34 : 26);
    for (let i = 0; i < n; i += 1) {
      const d = document.createElement('i');
      d.style.left = Math.random() * 100 + '%';
      d.style.animationDelay = (-Math.random() * 6).toFixed(2) + 's';
      d.style.animationDuration = (3.5 + Math.random() * 4).toFixed(2) + 's';
      d.style.opacity = (0.35 + Math.random() * 0.6).toFixed(2);
      box.appendChild(d);
    }
    layer.appendChild(box);
  }

  function matrixEgg() {
    const box = document.createElement('div');
    box.className = 'ns-matrix';
    for (let i = 0; i < 18; i += 1) {
      const col = document.createElement('span');
      col.textContent = Array.from({ length: 12 }, () => String.fromCharCode(0x30A0 + Math.floor(Math.random() * 90))).join('');
      col.style.left = (i * 5.6 + Math.random() * 2) + '%';
      col.style.animationDelay = (-Math.random() * 2).toFixed(2) + 's';
      box.appendChild(col);
    }
    layer.appendChild(box);
    setTimeout(() => { try { box.remove(); } catch { /* ignore */ } }, 2200);
  }

  function setupLayers() {
    const old = layer.querySelector('.ns-layers');
    if (old) old.remove();
    const list = Array.isArray(scene.layers) ? scene.layers : [];
    if (!list.length) return;
    const box = document.createElement('div');
    box.className = 'ns-layers';
    list.forEach((ly) => {
      if (!ly || !Array.isArray(ly.keys) || ly.keys.length < 2) return;
      let el;
      if (ly.type === 'image') {
        el = document.createElement('img');
        el.alt = '';
        el.draggable = false;
        el.src = baseUrl ? `${baseUrl.replace(/\/$/, '')}/${ly.src}` : '';
        el.style.width = `${Math.max(5, Math.min(100, Number(ly.w) || 28))}%`;
        el.onerror = () => { try { el.remove(); } catch { /* ignore */ } };
      } else {
        el = document.createElement('div');
        el.textContent = String(ly.text || '');
        el.style.fontSize = `${Math.max(10, Math.min(96, Number(ly.size) || 24))}px`;
        el.style.color = ly.color || '#e6edf3';
        el.style.fontWeight = '600';
        el.style.letterSpacing = '2px';
        el.style.textAlign = 'center';
        el.style.whiteSpace = 'pre-wrap';
        el.style.textShadow = '0 2px 18px rgba(0,0,0,.55)';
        el.style.maxWidth = '90%';
      }
      el.className = 'ns-layer';
      el.style.position = 'absolute';
      el.style.left = '0';
      el.style.top = '0';
      el.style.opacity = '0';
      el.style.transform = 'translate(-50%,-50%)';
      el.style.zIndex = String(Math.max(1, Math.min(12, Number(ly.z) || 2)));
      el.style.pointerEvents = 'none';
      box.appendChild(el);
      const keys = ly.keys.slice().sort((a, b) => a.at - b.at);
      const start = Number(keys[0].at) || 0;
      const end = Number(keys[keys.length - 1].at) || 0;
      const final = keys[keys.length - 1];
      if (end <= start || reduceMotion) {
        el.style.left = `${final.x}%`;
        el.style.top = `${final.y}%`;
        el.style.opacity = String(final.opacity);
        el.style.transform = `translate(-50%,-50%) scale(${final.scale})`;
        return;
      }
      const frames = keys.map((k) => ({
        left: `${k.x}%`,
        top: `${k.y}%`,
        opacity: k.opacity,
        transform: `translate(-50%,-50%) scale(${k.scale})`,
        offset: Math.max(0, Math.min(1, (k.at - start) / (end - start))),
      }));
      const anim = el.animate(frames, { duration: Math.max(100, end - start), delay: start, fill: 'forwards', easing: 'ease-out' });
      cleanupFns.push(() => { try { anim.cancel(); } catch { /* ignore */ } });
    });
    if (box.children.length) layer.appendChild(box);
  }
  function durOf(entry, fallback) {
    const ms = Number(entry && entry.durationMs);
    return Number.isFinite(ms) ? Math.max(100, Math.min(4000, ms)) : fallback;
  }

  function runEffect(entry, ev) {
    if (!entry || reduceMotion) return;
    const effect = entry.effect;
    const strength = Number.isFinite(entry.strength) ? entry.strength : 0.1;
    const el = targetOf(entry.target);
    switch (effect) {
      case 'parallax':
        // mousemove 时由专门的监听处理，这里不重复
        break;
      case 'burst':
        burstAt(ev);
        break;
      case 'ripple':
        rippleAt(ev);
        break;
      case 'shake':
        addClassOnce(layer, 'ns-shake', durOf(entry, 520));
        break;
      case 'glow':
        addClassOnce(artEl, 'ns-glow', durOf(entry, 1100));
        break;
      case 'reveal':
        el.style.opacity = '1';
        addClassOnce(el, 'ns-reveal', durOf(entry, 700));
        break;
      case 'blurIn':
        addClassOnce(el, 'ns-blur-in', durOf(entry, 620));
        break;
      case 'fadeIn':
        addClassOnce(el, 'ns-fade-in', durOf(entry, 620));
        break;
      case 'slideIn':
        addClassOnce(el, 'ns-slide-in', durOf(entry, 620));
        break;
      case 'breath':
        addClassOnce(el, 'ns-breath', durOf(entry, 1400));
        break;
      case 'rgbSplit':
        addClassOnce(layer, 'ns-rgb', durOf(entry, 720));
        break;
      case 'typewriter': {
        const text = titleEl.textContent || '星云启动器';
        titleEl.textContent = '';
        let i = 0;
        const timer = setInterval(() => {
          if (removed) { clearInterval(timer); return; }
          titleEl.textContent = text.slice(0, i += 1);
          if (i >= text.length) clearInterval(timer);
        }, 70);
        cleanupFns.push(() => clearInterval(timer));
        break;
      }
      case 'particles':
        spawnParticles(entry.preset);
        break;
      case 'easteregg':
        if (entry.preset === 'hyperspace') addClassOnce(layer, 'ns-hyperspace', 1100);
        else if (entry.preset === 'rainbow') addClassOnce(layer, 'ns-rainbow', 1600);
        else if (entry.preset === 'matrix') matrixEgg();
        break;
      case 'progress':
        addClassOnce(stagesEl, 'ns-progress-pulse', 900);
        break;
      case 'countUp':
      case 'audio:level':
        break;
      default:
        break;
    }
  }

  function fireStage(key) {
    scene.interactive.forEach((entry) => {
      if (entry.on === `stage:${key}`) runEffect(entry, null);
    });
  }

  function handleClick(ev) {
    clickCount += 1;
    scene.interactive.forEach((entry) => {
      if (entry.on === 'click') runEffect(entry, ev);
      const m = /^click@(\d+)$/.exec(entry.on);
      if (m && Number(m[1]) === clickCount) runEffect(entry, ev);
    });
  }

  function handleMove(ev) {
    const r = layer.getBoundingClientRect();
    const nx = (ev.clientX - r.left) / r.width - 0.5;
    const ny = (ev.clientY - r.top) / r.height - 0.5;
    let handled = false;
    scene.interactive.forEach((entry) => {
      if (entry.on !== 'mousemove' || entry.effect !== 'parallax') return;
      const s = Number.isFinite(entry.strength) ? entry.strength : 0.04;
      const el = targetOf(entry.target);
      el.style.transform = `translate(${(nx * s * 120).toFixed(2)}px, ${(ny * s * 120).toFixed(2)}px)`;
      handled = true;
    });
    if (!handled) artEl.style.transform = '';
  }

  function resetIdle() {
    clearTimeout(idleTimer);
    const idle = scene.interactive.find((e) => /^idle:\d+$/.test(e.on));
    if (!idle) return;
    const sec = Number(idle.on.split(':')[1]) || 5;
    idleTimer = setTimeout(() => runEffect(idle, null), Math.min(sec, 8) * 1000);
  }

  function handleKey(ev) {
    if (!ev.key || ev.key.length > 1) return;
    keyBuffer = (keyBuffer + ev.key.toLowerCase()).slice(-24);
    clearTimeout(keyTimer);
    keyTimer = setTimeout(() => { keyBuffer = ''; }, 1500);
    scene.interactive.forEach((entry) => {
      if (!entry.on.startsWith('key:')) return;
      const word = entry.on.slice(4).toLowerCase();
      if (word && keyBuffer.endsWith(word)) runEffect(entry, ev);
    });
  }

  function setupScene(nextTheme) {
    theme = nextTheme || {};
    baseUrl = theme.baseUrl || '';
    scene = (theme.scene && typeof theme.scene === 'object') ? theme.scene : { interactive: [] };
    if (!Array.isArray(scene.interactive)) scene.interactive = [];
    if (!Array.isArray(scene.timeline)) scene.timeline = [];
    setupLayers();
    const hasClick = scene.interactive.some((e) => e.on === 'click' || /^click@\d+$/.test(e.on));
    if (hintEl) hintEl.textContent = hasClick ? '点 logo 互动 · 点其他地方或按 ESC 跳过' : '按 ESC 或点击任意位置跳过';

    // 时间轴：按 at 毫秒依次触发，最多 8 秒
    scene.timeline.forEach((entry) => {
      const delay = Math.max(0, Math.min(8000, Number(entry.at) || 0));
      if (delay === 0) runEffect(entry, null);
      else {
        const t = setTimeout(() => { if (!removed) runEffect(entry, null); }, delay);
        cleanupFns.push(() => clearTimeout(t));
      }
    });

    // 进入时效果
    scene.interactive.forEach((entry) => {
      if (entry.on === 'stage:ready') return;
      if (/^(fadeIn|blurIn|slideIn|breath|reveal)$/.test(entry.effect)) runEffect(entry, null);
    });
    scene.interactive.forEach((entry) => {
      if (entry.effect === 'particles' && entry.on === 'stage:ready') return;
    });

    on(layer, 'mousemove', (ev) => { handleMove(ev); resetIdle(); });
    on(artEl, 'mouseenter', (ev) => {
      scene.interactive.forEach((entry) => { if (entry.on === 'hover') runEffect(entry, ev); });
    });
    on(layer, 'click', (ev) => {
      handleClick(ev);
      if (hasClick && artEl.contains(ev.target)) return;
      try { window.splashAPI.skip(); } catch { /* ignore */ }
    });
    on(window, 'keydown', (ev) => { handleKey(ev); resetIdle(); });
    on(layer, 'pointerdown', () => { resetIdle(); });
    on(layer, 'pointerup', () => { resetIdle(); });

    let dragging = false;
    on(artEl, 'pointerdown', () => { dragging = true; artEl.classList.add('ns-grabbing'); });
    on(window, 'pointerup', () => {
      if (!dragging) return;
      dragging = false;
      artEl.classList.remove('ns-grabbing');
      scene.interactive.forEach((entry) => { if (entry.on === 'drag') runEffect(entry, null); });
    });

    resetIdle();
  }

  function applyTheme(payloadTheme) {
    if (!payloadTheme) return;
    const t = payloadTheme;
    if (t.colors) {
      const s = layer.style;
      if (t.colors.bg) s.setProperty('--ns-bg', t.colors.bg);
      if (t.colors.fg) s.setProperty('--ns-fg', t.colors.fg);
      if (t.colors.accent) s.setProperty('--ns-accent', t.colors.accent);
    }
    if (t.title) titleEl.textContent = t.title;
    const sp = t.splash || {};
    if ((sp.mode === 'video' || sp.mode === 'image') && t.baseUrl && sp.file) {
      const url = t.baseUrl.replace(/\/$/, '') + '/' + sp.file;
      artEl.innerHTML = '';
      const media = document.createElement(sp.mode === 'video' ? 'video' : 'img');
      media.src = url;
      if (sp.mode === 'video') {
        media.autoplay = true;
        media.muted = true;
        media.playsInline = true;
        media.loop = true;
      }
      media.onerror = () => {
        artEl.innerHTML = '<div class="ns-orb"></div>';
      };
      artEl.appendChild(media);
      // 视频/图片也不要让窗口变成纯色块：加一点背景光
      artEl.classList.add('ns-art-media');
    }
    setupScene(t);
  }

  if (!window.splashAPI) {
    // 非 Electron 外壳没有启动层桥，直接撤掉，避免挡住界面
    setTimeout(remove, 350);
    return;
  }

  window.splashAPI.onInit((payload) => {
    if (!payload || payload.enabled === false) {
      remove();
      return;
    }
    applyTheme(payload.theme);
  });
  window.splashAPI.onStage((p) => {
    if (p && p.key) renderRow(p.key, p.label, p.state);
  });
  window.splashAPI.onDone(remove);
})();
