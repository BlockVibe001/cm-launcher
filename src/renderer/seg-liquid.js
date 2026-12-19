/* ============================================================
 * seg-liquid.js — 通用分段控件滑动玻璃拇指
 * ------------------------------------------------------------
 * 自动接管 .seg-group / .tabs 这类「多选一」横排分段条：
 *   - 不拦截点击、不改业务状态，只根据当前 active/.on/aria-selected
 *     的按钮位置移动一块 .liq-thumb；
 *   - 页面是动态 innerHTML 渲染的，用 MutationObserver +
 *     ResizeObserver + 点击捕获 + resize/字体/延时多重兜底，
 *     容器重建、版本切换显隐、窗口缩放后都能自动恢复；
 *   - 已有专用滑块的控件（资源分类 #cat-bar、音乐 .mu-seg、
 *     天气 .wx-seg、侧栏、手机底栏）直接跳过，避免双拇指。
 * ============================================================ */
(function () {
  'use strict';

  var BOX_SEL = '.seg-group, .tabs';
  var ITEM_SEL = ':scope > button, :scope > a, :scope > [role="tab"], :scope > .seg, :scope > .tab';
  var THUMB_CLS = 'liq-thumb';
  var BOX_CLS = 'liq-seg';
  var ITEM_CLS = 'liq-item';
  var READY_CLS = 'liq-ready';
  var MULTI_CLS = 'liq-multi';

  // 这些容器有自己的滑块/交互，绝不接管
  var EXCLUDE_SEL = [
    '#cat-bar', '.mu-seg', '.wx-seg', '.mobile-tabs', '.sidenav',
    '.ui-opts', '[data-no-liquid]'
  ].join(',');

  var raf = 0;
  var resizeObs = null;
  var observed = new WeakSet();

  function isVisible(el) {
    return !!el && el.clientWidth > 0 && el.clientHeight > 0;
  }

  function isHorizontal(box) {
    // 纵向排列（如侧边设置页签）不做横向滑块
    var cs = getComputedStyle(box);
    if (cs.display === 'flex' && /column/.test(cs.flexDirection)) return false;
    if (cs.display === 'grid' && /column/.test(cs.gridAutoFlow || '') === false &&
        cs.gridTemplateColumns && cs.gridTemplateColumns.split(' ').length === 1 &&
        /rows/.test(cs.gridAutoFlow)) {
      return false;
    }
    return true;
  }

  function itemsOf(box) {
    var nodes = box.querySelectorAll(ITEM_SEL);
    var out = [];
    var seen = new Set();
    Array.prototype.forEach.call(nodes, function (n) {
      if (seen.has(n)) return;
      if (n.classList && n.classList.contains(THUMB_CLS)) return;
      if (n.hasAttribute && n.hasAttribute('hidden')) return;
      if (n.disabled) return;
      seen.add(n);
      out.push(n);
    });
    return out;
  }

  function activeOf(items) {
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.classList.contains('active') ||
          it.classList.contains('on') ||
          it.getAttribute('aria-selected') === 'true' ||
          it.getAttribute('aria-pressed') === 'true') {
        return it;
      }
    }
    return null;
  }

  function ensureThumb(box) {
    var thumb = box.querySelector(':scope > .' + THUMB_CLS);
    if (!thumb) {
      thumb = document.createElement('span');
      thumb.className = THUMB_CLS;
      thumb.setAttribute('aria-hidden', 'true');
      // 放在最前面，按钮靠 z-index 浮在上面
      box.insertBefore(thumb, box.firstChild);
      box.classList.remove(READY_CLS);
    }
    return thumb;
  }

  function observeBox(box) {
    if (!resizeObs || observed.has(box)) return;
    observed.add(box);
    try { resizeObs.observe(box); } catch (e) { /* 忽略 */ }
  }

  function syncBox(box) {
    if (!box || box.nodeType !== 1) return;
    if (box.matches(EXCLUDE_SEL) || box.closest(EXCLUDE_SEL)) return;

    var items = itemsOf(box);
    if (items.length < 2 || items.length > 8) return;
    if (!isHorizontal(box)) return;

    var active = activeOf(items);

    // 没有任何选中态的纯操作按钮组先不接管；等 active 出现（Observer 会再进来）
    if (!active) return;

    box.classList.add(BOX_CLS);
    items.forEach(function (it) { it.classList.add(ITEM_CLS); });
    observeBox(box);

    var thumb = ensureThumb(box);

    // 隐藏容器（版本切换 / 折叠面板 / 未打开的弹窗）量不到尺寸，
    // 等 ResizeObserver 或下一次点击/扫描再定位。
    if (!isVisible(box) || !isVisible(active)) {
      thumb.style.opacity = '0';
      return;
    }

    // 多行换行：比较各项 offsetTop
    var tops = {};
    var multi = false;
    for (var i = 0; i < items.length; i++) {
      var t = items[i].offsetTop;
      if (items[i].offsetWidth === 0) continue;
      if (tops[t] === undefined) tops[t] = 1;
      else tops[t]++;
    }
    var topKeys = Object.keys(tops);
    multi = topKeys.length > 1;
    box.classList.toggle(MULTI_CLS, multi);

    var x = active.offsetLeft;
    var y = active.offsetTop;
    var w = active.offsetWidth;
    var h = active.offsetHeight;
    if (!w || !h) return;

    var key = [x, y, w, h, multi ? 1 : 0].join(',');
    if (box._liqKey === key && box.classList.contains(READY_CLS)) {
      thumb.style.opacity = '1';
      return;
    }
    box._liqKey = key;

    thumb.style.width = w + 'px';
    thumb.style.height = h + 'px';
    thumb.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    thumb.style.opacity = '1';

    // 首帧无过渡直接就位，下一帧再开滑动，避免从 (0,0) 滑入
    if (!box.classList.contains(READY_CLS)) {
      void box.offsetWidth;
      requestAnimationFrame(function () {
        if (document.body.contains(box)) box.classList.add(READY_CLS);
      });
    }
  }

  function scan() {
    raf = 0;
    var boxes = document.querySelectorAll(BOX_SEL);
    Array.prototype.forEach.call(boxes, syncBox);
  }

  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(scan);
  }

  function init() {
    if (window.ResizeObserver) {
      resizeObs = new ResizeObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          var b = entries[i].target;
          if (b.classList && b.classList.contains(BOX_CLS)) syncBox(b);
        }
      });
    }

    // active 切换、版本/分类切换后的显隐与异步重排
    document.addEventListener('click', function () {
      schedule();
      setTimeout(schedule, 70);
      setTimeout(schedule, 240);
    }, true);

    window.addEventListener('resize', schedule);

    // 动态页面渲染、active 类被代码改写、容器重建
    var mo = new MutationObserver(function (muts) {
      // 我们自己移动 thumb / 加类也会触发回调；sync 幂等且位置不变时不写样式，
      // rAF 合并后不会形成可见循环。
      schedule();
    });
    mo.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'hidden', 'style', 'aria-selected', 'aria-pressed']
    });

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { schedule(); setTimeout(schedule, 300); });
    }
    setTimeout(schedule, 300);
    setTimeout(schedule, 1000);
    schedule();
  }

  window.syncLiquidSegs = schedule;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
