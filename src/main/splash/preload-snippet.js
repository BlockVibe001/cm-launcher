'use strict';

/**
 * 把下面两段追加到你现有的 preload（src/main/preload.js 或等价文件）里。
 * splash.html 依赖 window.splashAPI 接收进度与完成信号。
 * 注意：文件里已存在 contextBridge.exposeInMainWorld 时，不要重复 expose 同一个 key。
 */

const snippet = `
const { ipcRenderer } = require('electron');

// splash 进度（只在启动阶段有效，不影响业务逻辑）
contextBridge.exposeInMainWorld('splashAPI', {
  onStage: (cb) => ipcRenderer.on('splash:stage', (_e, payload) => cb(payload)),
  onDone: (cb) => ipcRenderer.on('splash:done', () => cb())
});
`;

module.exports = { snippet };
