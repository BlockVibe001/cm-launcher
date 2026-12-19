'use strict';

const { app, BrowserWindow } = require('electron');
const path = require('path');

/**
 * 启动动画（同窗口 splash 层）。
 *
 * 用法（在 main.js 里，创建主窗口之后、加载业务页之前）：
 *
 *   const { attachSplash } = require('./splash/splash');
 *   const splash = attachSplash(mainWindow, { themeDir, manifest });
 *   splash.setStage('engine', '本地引擎', 'done');
 *   ...
 *   await mainWindow.loadFile('renderer/index.html');   // 正常加载业务页
 *   splash.finish();
 *
 * 设计要点：
 * - 不新开窗口、不用透明窗口，避免闪烁与透明区域无法点击的问题
 * - 最短 1.5s、最长 8s，超时强制放行
 * - ESC / 点击可跳过（由 splash.html 通过 preload 发 'splash:skip'）
 */

const MIN_DEFAULT = 1500;
const MAX_DEFAULT = 8000;

function attachSplash(win, options = {}) {
  const minMs = options.minMs || MIN_DEFAULT;
  const maxMs = options.maxMs || MAX_DEFAULT;
  const startedAt = Date.now();
  let finished = false;
  let timer = null;

  const splashFile = options.splashFile || path.join(__dirname, 'splash.html');

  // 先加载 splash 层（此时主窗口还未 show）
  win.loadFile(splashFile, { query: { theme: encodeURIComponent(JSON.stringify(options.theme || {})) } })
    .then(() => {
      if (!win.isVisible()) win.show();
    })
    .catch(() => {
      // splash 加载失败不能拦住启动
      if (!win.isVisible()) win.show();
    });

  win.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') finish();
  });

  function send(channel, payload) {
    if (finished) return;
    try {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    } catch { /* ignore */ }
  }

  function setStage(key, label, state) {
    send('splash:stage', { key, label, state });
  }

  function finish() {
    if (finished) return;
    finished = true;
    if (timer) clearTimeout(timer);

    const elapsed = Date.now() - startedAt;
    const wait = Math.max(0, minMs - elapsed);

    setTimeout(() => {
      try {
        if (!win.isDestroyed()) {
          win.webContents.send('splash:done', {});
          if (!win.isVisible()) win.show();
        }
      } catch { /* ignore */ }
    }, wait);
  }

  timer = setTimeout(() => finish(), maxMs);

  return { setStage, finish, isFinished: () => finished };
}

module.exports = { attachSplash };
