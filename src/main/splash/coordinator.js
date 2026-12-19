'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { loadTheme, listThemes } = require('./skin-loader');

const MIN_DEFAULT = 1500;
const MAX_DEFAULT = 8000;

function themePayload(theme) {
  if (!theme || !theme.manifest) return { colors: {}, splash: { mode: 'css' }, title: '星云启动器' };
  const m = theme.manifest;
  let baseUrl = '';
  try {
    if (theme.dir) baseUrl = pathToFileURL(theme.dir).href.replace(/\/?$/, '/');
  } catch { /* 路径异常时退回 CSS 动画 */ }
  return {
    id: m.id,
    name: m.name,
    colors: m.colors || {},
    splash: m.splash || { mode: 'css' },
    scene: m.scene || { interactive: [] },
    baseUrl,
    title: '星云启动器',
  };
}

/**
 * 同窗口启动层：主窗口加载业务页，渲染层在页面顶部盖一层 splash。
 * 不新开窗口，不透明；加载失败也照样放行。
 */
function attachSplash(win, options = {}) {
  const minMs = Number(options.minMs) || MIN_DEFAULT;
  const maxMs = Number(options.maxMs) || MAX_DEFAULT;
  const startedAt = Date.now();
  const theme = options.disabled
    ? { manifest: null, dir: null }
    : loadTheme(options.themesDir, options.themeId || 'default');
  const payload = themePayload(theme);
  const stages = [];
  let ready = false;
  let finished = false;
  let doneAt = 0;

  function send(channel, data) {
    try {
      if (!win.isDestroyed()) win.webContents.send(channel, data);
    } catch { /* 窗口已销毁，忽略 */ }
  }

  function pushDone() {
    if (!ready) return;
    send('splash:done', {});
  }

  function flush() {
    if (!ready) return;
    send('splash:init', {
      enabled: !options.disabled,
      theme: payload,
      minMs,
      maxMs,
      startedAt,
    });
    stages.forEach((s) => send('splash:stage', s));
    if (finished) setTimeout(pushDone, Math.max(0, doneAt - Date.now()));
  }

  function setStage(key, label, state) {
    const item = { key, label, state };
    stages.push(item);
    if (ready) send('splash:stage', item);
  }

  function finish() {
    if (finished) return;
    finished = true;
    const wait = Math.max(0, minMs - (Date.now() - startedAt));
    doneAt = Date.now() + wait;
    setTimeout(pushDone, wait);
  }

  win.webContents.on('did-finish-load', () => { ready = true; flush(); });
  win.webContents.on('did-fail-load', () => {
    // 业务页崩了也要让窗口可用，不能一直盖着
    if (!win.isVisible()) win.show();
    finished = true;
  });

  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') finish();
  });

  const timer = setTimeout(finish, maxMs);
  win.once('closed', () => clearTimeout(timer));

  return { setStage, finish, isFinished: () => finished };
}

function listAvailableThemes(themesDir) {
  const list = listThemes(themesDir).map((t) => ({
    id: t.id,
    name: t.name,
    available: t.available,
    reason: t.reason || '',
  }));
  if (!list.some((t) => t.id === 'default')) {
    list.unshift({ id: 'default', name: '默认', available: true, reason: '' });
  }
  return list;
}

module.exports = { attachSplash, listAvailableThemes, themePayload };
