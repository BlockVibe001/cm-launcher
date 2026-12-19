/* ============================================================
 * ai-popout.js — 星云 AI 独立小窗
 * ------------------------------------------------------------
 * 两种身份（同一个页面，靠 ?popout=ai 区分）：
 *  1) 主窗口：在 AI 标题栏注入「弹出为独立小窗」按钮，点击由主进程
 *     开一个 440×720 的系统窗口，可拖到任意位置 / 第二屏、可拉大。
 *  2) 小窗本身：隐藏启动器外壳，自动打开 AI 聊天，并注入「置顶」图钉。
 * 只做窗口与按钮接线，不碰聊天、语音、会话存储等业务逻辑。
 * ============================================================ */
(function () {
  'use strict';

  var isPopout = new URLSearchParams(location.search).get('popout') === 'ai';
  var PIN_KEY = 'nebula-ai-popout-pinned';

  function svg(inner) {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" ' +
      'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" ' +
      'stroke-linejoin="round">' + inner + '</svg>';
  }

  var POP_ICON = svg(
    '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/>' +
    '<path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'
  );
  var PIN_ICON = svg(
    '<path d="M12 17v5"/><path d="M9 3h6l1 7 3 3v2H5v-2l3-3z"/>'
  );
  var MENU_ICON = svg(
    '<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/>'
  );
  var MIN_ICON = svg('<path d="M5 12h14"/>');
  var MAX_ICON = svg('<rect x="5" y="5" width="14" height="14" rx="2"/>');
  var RESTORE_ICON = svg(
    '<path d="M8 8h11v11H8z"/><path d="M16 8V5H5v11h3"/>'
  );

  function makeBtn(id, title, html) {
    var b = document.createElement('button');
    b.type = 'button';
    b.id = id;
    b.className = 'ai-icon-btn';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = html;
    return b;
  }

  /* 窄窗抽屉：汉堡按钮 + 遮罩。AI 面板重建后由 Observer 幂等补回 */
  function setupDrawer() {
    var shell = document.querySelector('#ai-modal-overlay .ai-shell');
    var topLeft = document.querySelector('#ai-modal-overlay .ai-top-left');
    if (!shell || !topLeft) return;

    if (!document.getElementById('ai-drawer-btn')) {
      var burger = makeBtn('ai-drawer-btn', '会话列表', MENU_ICON);
      burger.addEventListener('click', function (e) {
        e.stopPropagation();
        shell.classList.toggle('ai-drawer-open');
      });
      topLeft.insertBefore(burger, topLeft.firstChild);
    }

    if (!shell.querySelector('.ai-drawer-scrim')) {
      var scrim = document.createElement('div');
      scrim.className = 'ai-drawer-scrim';
      scrim.addEventListener('click', function () {
        shell.classList.remove('ai-drawer-open');
      });
      shell.appendChild(scrim);
    }
  }

  /* 无边框窗口控制：最小化 / 最大化（关闭复用原 X，但由全局监听接管为关窗） */
  function setupWindowControls() {
    var closeBtn = document.getElementById('ai-modal-close');
    if (!closeBtn || !closeBtn.parentNode) return;
    var actions = closeBtn.parentNode;

    if (!document.getElementById('ai-win-max')) {
      var maxBtn = makeBtn('ai-win-max', '最大化', MAX_ICON);
      maxBtn.addEventListener('click', function () {
        if (window.api && window.api.aiPopoutMax) window.api.aiPopoutMax();
      });
      actions.insertBefore(maxBtn, closeBtn);

      var minBtn = makeBtn('ai-win-min', '最小化', MIN_ICON);
      minBtn.addEventListener('click', function () {
        if (window.api && window.api.aiPopoutMin) window.api.aiPopoutMin();
      });
      actions.insertBefore(minBtn, maxBtn);
    }
  }

  function setMaxIcon(maximized) {
    var btn = document.getElementById('ai-win-max');
    if (!btn) return;
    btn.innerHTML = maximized ? RESTORE_ICON : MAX_ICON;
    btn.title = maximized ? '还原' : '最大化';
    btn.setAttribute('aria-label', btn.title);
  }

  /* 顶栏中间的弹性空白：专门作为无边框窗口的拖拽热区。
     窄屏下 CSS 会隐藏它（.ai-top-left 自身已占满并可拖）。 */
  function setupDragSpacer() {
    var top = document.querySelector('#ai-modal-overlay .ai-top');
    if (!top) return;
    var actions = top.querySelector('.ai-top-actions');
    if (!actions) return;
    if (top.querySelector('.ai-drag-spacer')) return;
    var spacer = document.createElement('span');
    spacer.className = 'ai-drag-spacer';
    spacer.setAttribute('aria-hidden', 'true');
    top.insertBefore(spacer, actions);
  }

  /* AI 面板每次打开都会重建标题栏，所以用幂等注入 + Observer 补按钮 */
  function attach() {
    if (isPopout) {
      setupDrawer();
      setupWindowControls();
      setupDragSpacer();
    }

    var min = document.getElementById('ai-minimize');
    if (!min || !min.parentNode) return;

    if (isPopout) {
      if (document.getElementById('ai-pop-pin')) return;
      var pin = makeBtn('ai-pop-pin', '窗口置顶', PIN_ICON);

      var applyPin = function (on) {
        pin.classList.toggle('is-on', !!on);
        pin.title = on ? '取消置顶' : '窗口置顶';
        pin.setAttribute('aria-pressed', on ? 'true' : 'false');
      };

      var saved = false;
      try { saved = localStorage.getItem(PIN_KEY) === '1'; } catch (e) { /* 隐私模式忽略 */ }
      applyPin(saved);

      pin.onclick = function () {
        var next = !pin.classList.contains('is-on');
        applyPin(next);
        try { localStorage.setItem(PIN_KEY, next ? '1' : '0'); } catch (e) { /* ignore */ }
        if (window.api && window.api.aiPopoutPin) window.api.aiPopoutPin(next);
      };

      min.parentNode.insertBefore(pin, min);
      if (saved && window.api && window.api.aiPopoutPin) window.api.aiPopoutPin(true);
    } else {
      if (document.getElementById('ai-popout-open')) return;
      var open = makeBtn('ai-popout-open', '弹出为独立小窗', POP_ICON);
      open.onclick = function () {
        if (window.api && window.api.aiPopoutOpen) {
          window.api.aiPopoutOpen();
        }
      };
      min.parentNode.insertBefore(open, min);
    }
  }

  function startObserver() {
    try {
      var mo = new MutationObserver(function () { attach(); });
      mo.observe(document.body, { childList: true, subtree: true });
    } catch (e) { /* 老内核没有 Observer 时退化为定时注入 */ }
    attach();
    setInterval(attach, 1500);
  }

  if (isPopout) {
    document.documentElement.classList.add('ai-popout-root');
    document.title = '星云 AI';

    // 选中会话 / 新建对话 / 打开设置后自动收起抽屉（不拦截原点击逻辑）
    document.addEventListener('click', function (e) {
      var shell = document.querySelector('#ai-modal-overlay .ai-shell.ai-drawer-open');
      if (!shell) return;
      if (e.target.closest('.ai-drawer-scrim')) {
        shell.classList.remove('ai-drawer-open');
        return;
      }
      if (e.target.closest('.ai-side')) {
        var act = e.target.closest(
          '.ai-history-item, #ai-new-chat, #ai-side-settings, .ai-side button'
        );
        if (act) {
          setTimeout(function () { shell.classList.remove('ai-drawer-open'); }, 160);
        }
      }
    }, true);

    // 接管原 AI 关闭按钮：独立窗里直接关窗，而不是最小化到灵动岛
    document.addEventListener('click', function (e) {
      var closeEl = e.target.closest && e.target.closest('#ai-modal-close');
      if (!closeEl) return;
      e.preventDefault();
      e.stopPropagation();
      if (window.api && window.api.aiPopoutClose) window.api.aiPopoutClose();
      else window.close();
    }, true);

    // 主进程回报最大化/还原，切换图标
    if (window.api && window.api.onAiMaxState) {
      window.api.onAiMaxState(function (maximized) { setMaxIcon(maximized); });
    }

    // 等 app.js 初始化出 openAIChat 后自动打开聊天；面板出现即停止
    var tries = 0;
    var boot = setInterval(function () {
      tries++;
      try {
        if (typeof window.openAIChat === 'function' && !document.getElementById('ai-modal-overlay')) {
          window.openAIChat();
        }
      } catch (e) { /* 配置尚未就绪，下一轮再试 */ }
      attach();
      if (document.querySelector('#ai-modal-overlay .ai-shell') || tries > 120) {
        clearInterval(boot);
      }
    }, 500);
  }

  if (document.body) startObserver();
  else window.addEventListener('DOMContentLoaded', startObserver);
})();
