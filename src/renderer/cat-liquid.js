/* ============================================================
 * cat-liquid.js
 * 资源中心分类栏（#cat-bar）的滑动玻璃内胆定位。
 * 纯展示增强：不接管点击、不改分类逻辑，只根据当前
 * .cat-tab.active 的位置/宽度移动 .cat-thumb。
 * 资源页是动态 innerHTML 渲染的，所以用事件委托 +
 * MutationObserver + resize/字体就绪多重兜底，元素重建后自动恢复。
 * ============================================================ */
(function () {
  'use strict';

  var BAR_ID = 'cat-bar';
  var THUMB_CLS = 'cat-thumb';
  var READY_CLS = 'cat-thumb-ready';
  var raf = 0;

  function getBar() {
    return document.getElementById(BAR_ID);
  }

  function ensureThumb(bar) {
    var thumb = bar.querySelector(':scope > .' + THUMB_CLS);
    if (!thumb) {
      thumb = document.createElement('span');
      thumb.className = THUMB_CLS;
      thumb.setAttribute('aria-hidden', 'true');
      // 必须放在最前面，按钮靠 z-index 浮在它上面
      bar.insertBefore(thumb, bar.firstChild);
      bar.classList.remove(READY_CLS);
    }
    return thumb;
  }

  function sync() {
    raf = 0;
    var bar = getBar();
    if (!bar) return;

    // 基岩/远古版本切换时分类栏会被 display:none，隐藏时量不到尺寸，跳过；
    // 重新显示后点击/Observer 会再次触发 sync。
    if (bar.offsetParent === null || bar.clientWidth === 0) return;

    var active = bar.querySelector('.cat-tab.active');
    var thumb = ensureThumb(bar);

    if (!active) {
      thumb.style.opacity = '0';
      return;
    }

    var x = active.offsetLeft;
    var w = active.offsetWidth;
    if (!w) return;

    thumb.style.width = w + 'px';
    thumb.style.transform = 'translate3d(' + x + 'px,0,0)';
    thumb.style.opacity = '1';

    // 首帧直接就位，下一帧再开滑动过渡，避免从 0 滑入
    if (!bar.classList.contains(READY_CLS)) {
      void bar.offsetWidth; // 强制应用一次无过渡的位置
      requestAnimationFrame(function () {
        bar.classList.add(READY_CLS);
      });
    }
  }

  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(sync);
  }

  // 分类切换、Java/基岩/远古版本切换都发生在点击之后
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t && t.closest && (t.closest('#cat-bar .cat-tab') || t.closest('#center-edition .tab'))) {
      requestAnimationFrame(schedule);
      setTimeout(schedule, 60); // 等版本切换导致的显隐/重排完成
    }
  }, true);

  window.addEventListener('resize', schedule);

  // 资源页整体重建、active 类被代码改写时自动重定位
  function startObserver() {
    var root = document.getElementById('content') || document.body;
    if (!root) return;
    var mo = new MutationObserver(function () { schedule(); });
    mo.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class']
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver);
  } else {
    startObserver();
  }

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(schedule);
  }
  // 进页面后的延迟兜底（图片/字体/侧栏动画改变宽度）
  setTimeout(schedule, 300);
  setTimeout(schedule, 1000);

  // 供外部在特殊重排后手动调用
  window.syncCatBarThumb = schedule;
})();
