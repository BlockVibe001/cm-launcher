/* ============================================================
 * lg-nav.js — 侧栏液态玻璃导航指示器
 * ------------------------------------------------------------
 * 苹果手机底部 Tab Bar 的那种效果，但用在左侧竖排菜单上：
 *  · 点哪个菜单，玻璃块滑到哪个（带一点"液面被吸住"的拉伸回弹）
 *  · 按住菜单往下拖，玻璃块跟着手指走，速度越快拉得越长
 *  · 松手自动吸附到最近的一项，若换了项就直接切到那一页
 * 菜单本身的位置、图标、文字都不动，只是把原来的蓝色实心高亮
 * 换成了一块会流动的玻璃。纯视觉层，不接管 app.js 的导航逻辑。
 * ============================================================ */
(function () {
  'use strict';

  const NAV = document.querySelector('.sidenav');
  if (!NAV) return;

  // 固定 id：供 nav-liquid.css 以最高优先级锁定「只有滑动玻璃块有底色」，
  // 避免各主题用长选择器 + !important 反复给 .nav-item 画静态卡片底。
  if (!NAV.id) NAV.id = 'nebula-rail';

  // 手机上才显示的底部栏不动，避免两套指示器打架
  const blob = document.createElement('div');
  blob.className = 'lg-nav-blob';
  blob.setAttribute('aria-hidden', 'true');
  NAV.insertBefore(blob, NAV.firstChild);
  document.body.dataset.lgNav = '1';

  const items = () => Array.prototype.slice.call(NAV.querySelectorAll('.nav-item'));
  const padLeft = () => parseFloat(getComputedStyle(NAV).paddingLeft) || 0;
  const padRight = () => parseFloat(getComputedStyle(NAV).paddingRight) || 0;
  const padTop = () => parseFloat(getComputedStyle(NAV).paddingTop) || 0;
  const padBottom = () => parseFloat(getComputedStyle(NAV).paddingBottom) || 0;

  let curTop = 0;
  let curH = 0;
  let placed = false;

  function setBox(top, h, instant) {
    if (instant) {
      blob.classList.add('is-instant');
      blob.style.top = top + 'px';
      blob.style.height = h + 'px';
      void blob.offsetHeight;
      requestAnimationFrame(() => blob.classList.remove('is-instant'));
    } else {
      blob.style.top = top + 'px';
      blob.style.height = h + 'px';
    }
    blob.style.left = padLeft() + 'px';
    blob.style.right = padRight() + 'px';
    blob.style.opacity = '1';
    curTop = top;
    curH = h;
    placed = true;
  }

  function place(el, instant) {
    if (!el) return;
    setBox(el.offsetTop, el.offsetHeight, instant || !placed);
  }

  function placeActive(instant) {
    const act = NAV.querySelector('.nav-item.active');
    if (act) place(act, instant);
    else {
      const first = items()[0];
      if (first) place(first, instant);
    }
  }

  /* ---------- 点击：先跟随，再对齐真正的 active ---------- */
  NAV.addEventListener('click', (e) => {
    const it = e.target && e.target.closest ? e.target.closest('.nav-item') : null;
    if (!it) return;
    place(it, false);
    blob.classList.remove('is-jump');
    void blob.offsetWidth;
    blob.classList.add('is-jump');
    setTimeout(() => blob.classList.remove('is-jump'), 480);
    // 业务逻辑可能在点击后异步切页 / 改 active，再对齐一次
    setTimeout(() => placeActive(false), 120);
  }, true);

  /* ---------- 按住拖动：玻璃跟着走，松手吸附 ---------- */
  let drag = null;

  NAV.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const it = e.target && e.target.closest ? e.target.closest('.nav-item') : null;
    if (!it) return;
    // 按下的那一项如果不是玻璃块当前所在项，先让它瞬间贴过去，
    // 这样从任意一项开始拖都不会突然跳一下（跟 iPhone 底部栏一致）
    const top = it.offsetTop;
    const h = it.offsetHeight;
    if (top !== curTop || h !== curH) setBox(top, h, true);
    drag = {
      startY: e.clientY,
      startItem: it,
      moved: false,
      lastY: e.clientY,
      lastT: performance.now(),
      vel: 0,
      y: curTop,
      h: curH,
    };
    blob.classList.add('is-drag');
  }, true);

  NAV.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.abs(dy) > 4) drag.moved = true;
    if (!drag.moved) return;

    const rect = NAV.getBoundingClientRect();
    let top = drag.y + dy;
    const minTop = padTop();
    const maxTop = Math.max(minTop, rect.height - padBottom() - drag.h);
    top = Math.max(minTop, Math.min(maxTop, top));
    blob.style.top = top + 'px';
    drag.curTop = top;

    // 速度 → 液面拉伸（往上/往下越快，拉得越长，横向略微收窄）
    const now = performance.now();
    const dt = Math.max(1, now - drag.lastT);
    const v = (e.clientY - drag.lastY) / dt;
    drag.lastY = e.clientY;
    drag.lastT = now;
    drag.vel = drag.vel * 0.68 + v * 0.32;
    const mag = Math.min(0.24, Math.abs(drag.vel) * 0.42);
    blob.style.transform =
      'scaleY(' + (1 + mag).toFixed(3) + ') scaleX(' + (1 - mag * 0.55).toFixed(3) + ')';
  }, true);

  function endDrag() {
    if (!drag) return;
    const d = drag;
    drag = null;
    blob.classList.remove('is-drag');
    blob.style.transform = '';
    if (!d.moved) return; // 没拖动，交给原生点击处理

    // 找到离玻璃中心最近的一项
    const center = d.curTop + d.h / 2;
    let best = null;
    let bestDist = Infinity;
    items().forEach((it) => {
      const c = it.offsetTop + it.offsetHeight / 2;
      const dist = Math.abs(c - center);
      if (dist < bestDist) {
        bestDist = dist;
        best = it;
      }
    });
    if (!best) return;
    place(best, false);
    if (best !== d.startItem) {
      // 拖动换项：直接切页（触发原生的导航处理）
      try { best.click(); } catch (err) { /* 忽略 */ }
    }
  }

  NAV.addEventListener('pointerup', endDrag, true);
  NAV.addEventListener('pointercancel', endDrag, true);
  // 鼠标拖出侧栏后松手也要吸附
  window.addEventListener('pointerup', endDrag, true);

  /* ---------- active 变化 / 尺寸变化时重新对齐 ---------- */
  let pending = false;
  const sync = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      placeActive(false);
    });
  };

  try {
    const mo = new MutationObserver(sync);
    items().forEach((it) => mo.observe(it, { attributes: true, attributeFilter: ['class'] }));
  } catch (err) { /* 老内核没有 MutationObserver 也不影响点击 */ }

  window.addEventListener('resize', () => placeActive(true));
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => placeActive(true)).catch(() => {});
  }

  // 首帧：等导航项布局稳定后再出现
  const boot = () => {
    placeActive(true);
    setTimeout(() => placeActive(true), 240);
  };
  if (document.readyState === 'complete') boot();
  else window.addEventListener('load', boot, { once: true });
})();
