// 液态玻璃的指针高光 + 按压回弹 + 灵动岛拖动。纯视觉，不碰业务逻辑。
(function () {
  'use strict';

  // 鼠标跟随的镜面高光已按需求去掉：不再往面板写 --lg-x / --lg-y，
  // 也就没有那块跟着指针跑的光斑。按压回弹保留。

  const PRESS = '.ai-mode-switch button, .ai-send-btn, .ai-icon-btn, .ai-chip, .ai-suggest,' +
    '.ai-util-btn, .ai-skill-item, .ai-attach-chip button,' +
    '.aimod-install, .aimod-searchbtn, .aimod-send, .aimod-mic, .aimod-chip,' +
    '.island-btn, .island-x, .ai-new-btn, .ai-history-item';

  document.addEventListener('pointerdown', (e) => {
    const b = e.target && e.target.closest ? e.target.closest(PRESS) : null;
    if (!b || typeof b.animate !== 'function') return;
    if (b.disabled) return;
    try {
      b.animate(
        [{ transform: 'scale(.94)' }, { transform: 'scale(1)' }],
        { duration: 300, easing: 'cubic-bezier(.32,1.5,.46,1)' },
      );
    } catch (err) { /* 动画不可用就算了 */ }
  }, { passive: true });

  // ---- 灵动岛：按住能拖，松手弹回，甩过头就飞走 ----
  let drag = null;
  let justDragged = 0;

  document.addEventListener('pointerdown', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('#ai-mini-pill') : null;
    if (!el || e.button !== 0) return;
    if (e.target.closest('button')) return;
    drag = { el, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, moved: false };
    el.classList.add('is-drag');
    el.classList.remove('is-flick');
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }, true);

  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x0;
    const dy = e.clientY - drag.y0;
    drag.dx = dx;
    drag.dy = dy;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) drag.moved = true;
    const scale = Math.max(.9, 1 - Math.hypot(dx, dy) / 2400);
    drag.el.style.transform = 'translate(' + dx + 'px,' + (dy * .35).toFixed(1) + 'px) scale(' + scale.toFixed(3) + ')';
    drag.el.style.opacity = String(Math.max(.35, 1 - Math.abs(dx) / 270));
  }, { passive: true });

  const endDrag = () => {
    if (!drag) return;
    const { el, dx, dy, moved } = drag;
    el.classList.remove('is-drag');
    if (moved) justDragged = Date.now();
    const fling = Math.abs(dx) > 92 || dy < -70;
    el.classList.add('is-flick');
    if (fling) {
      const dir = dx >= 0 ? 1 : -1;
      el.style.transform = 'translate(' + dir * 320 + 'px,' + (dy * .3).toFixed(1) + 'px) scale(.88)';
      el.style.opacity = '0';
      setTimeout(() => {
        el.hidden = true;
        el.classList.remove('is-flick');
        el.style.transform = '';
        el.style.opacity = '';
      }, 300);
    } else {
      el.style.transform = '';
      el.style.opacity = '';
      setTimeout(() => el.classList.remove('is-flick'), 340);
    }
    drag = null;
  };

  document.addEventListener('pointerup', endDrag, true);
  document.addEventListener('pointercancel', endDrag, true);

  // 拖完那一下不要误触「展开」
  document.addEventListener('click', (e) => {
    if (Date.now() - justDragged < 280 && e.target.closest && e.target.closest('#ai-mini-pill')) {
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);
})();
