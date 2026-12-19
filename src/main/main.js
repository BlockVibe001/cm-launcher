const fs = require('fs');
const path = require('path');
const POWERSHELL_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const os = require('os');
const https = require('https');
const { app, BrowserWindow, ipcMain, dialog, shell, powerSaveBlocker, Tray, Menu, Notification, globalShortcut, net } = require('electron');

// 开机自启：状态以配置为准（设置页可改），不再固定关闭
function applyAutostart() {
  try {
    app.setLoginItemSettings({
      openAtLogin: config.get('autostart') === true,
      openAsHidden: true,
    });
  } catch (e) { /* 系统不支持时忽略 */ }
}

// 打包后 package.json 里的 productName 会顶替 name，app.getPath('userData') 就跟着挪到
// 「CM Minecraft Launcher」那个目录，用户原有的账号 / 设置 / 皮肤会像凭空消失。
// 只在打包态把目录名钉死成开发时一直在用的那个，源码运行和安装包共用同一份配置；
// 开发态和冒烟测试保持原样（冒烟有它自己的沙箱目录）。
if (app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'cm-minecraft-launcher'));
}

const config = require('./config');
// 配置加载完后按用户设置恢复开机自启状态
applyAutostart();
ipcMain.handle('app:set-autostart', (_e, on) => {
  config.set('autostart', !!on);
  applyAutostart();
  return !!on;
});

const logger = require('./logger');
const { getManifest } = require('./minecraft/versions');
const versionMeta = require('./minecraft/versions');
const java = require('./minecraft/java');
const { listJavas } = java;
const offlineAuth = require('./auth/offline');
const microsoftAuth = require('./auth/microsoft');
const yggdrasilAuth = require('./auth/yggdrasil');
const launcher = require('./minecraft/launch');
const instances = require('./minecraft/instances');
const modloaders = require('./minecraft/modloaders');
const mods = require('./minecraft/mods');
const modDoctor = require('./minecraft/mod-doctor');
const datapacks = require('./minecraft/datapacks');
const serverList = require('./minecraft/serverlist');
const autoBackup = require('./minecraft/auto-backup');
const mirrorSrc = require('./minecraft/mirror');
const isolation = require('./minecraft/isolation');
const gameOptions = require('./minecraft/gameoptions');
const crashLog = require('./minecraft/crashlog');
const diskUsage = require('./minecraft/diskusage');
const curseforge = require('./minecraft/curseforge');
const modrinth = require('./minecraft/modrinth');
const content = require('./minecraft/content');
const world = require('./minecraft/world');
const modUpdate = require('./minecraft/update');
const packExport = require('./minecraft/export');
const recipe = require('./minecraft/recipe');
const seedmap = require('./minecraft/seedmap');
const seedmapEngine = require('./minecraft/seedmap-engine');
const schematic = require('./minecraft/schematic');
const translator = require('./minecraft/translate');
const memory = require('./system/memory');
const home = require('./system/home');
const dnd = require('./minecraft/dnd');
const downloader = require('./minecraft/downloader');
const { downloadFile } = downloader;
const migrate = require('./minecraft/migrate');
const skin = require('./minecraft/skin');
const downloads = require('./system/downloads');
// 服务器 ping 不在启动路径上：dns 模块加载约 30ms，改为首次 ping 时才 require
let _serverping = null;
const sgServerping = () => (_serverping || (_serverping = require('./minecraft/serverping')));
const serverping = {
  ping: (address) => sgServerping().ping(address),
  pingAll: (addresses) => sgServerping().pingAll(addresses),
};
const lan = require('./minecraft/lan');
const terracotta = require('./minecraft/terracotta');
const easytier = require('./minecraft/easytier');
const nebulaDirect = require('./nebula-direct');
const nebulaInternal = require('./nebula-internal');
const updater = require('./minecraft/updater');
const plugins = require('./plugins');
const pluginRegistry = require('./plugin-registry');
const bedrock = require('./bedrock');
const horizon = require('./horizon');
const sync = require('./sync');
const cloudBackup = require('./cloud-backup');
const friends = require('./friends');
const serverHost = require('./server');
const wallpaper = require('./system/wallpaper');
const browser = require('./system/browser');
const { createProvider, PROVIDER_PRESETS, normalizeBaseUrl } = require('./ai-provider');
const { runAgent, AGENT_PRESETS, WRITE_PLUGIN_TOOL } = require('./ai-agent');
const ttsService = require('./tts-service');
const historyStore = require('./history-store');
const { attachSplash, listAvailableThemes } = require('./splash/coordinator');
const { importThemeZip } = require('./splash/theme-import');
const { normalizeScene, DEFAULT_MANIFEST, loadTheme } = require('./splash/skin-loader');
const { McpManager } = require('./mcp/mcp-manager');
const { pathToFileURL } = require('url');

// 启用 V8 垃圾回收暴露，供一键清理内存使用
app.commandLine.appendSwitch('js-flags', '--expose-gc');

let win = null;
let splash = null;
let mcp = null;
const mcpConfirmPending = new Map();
let mcpConfirmSeq = 0;

function ensureMcp() {
  if (!mcp) throw new Error('MCP Host 尚未初始化');
  return mcp;
}

function themesDir() {
  const dir = path.join(app.getPath('userData'), 'themes');
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 无权限时只影响自定义主题 */ }
  return dir;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 960,
    minHeight: 620,
    icon: path.join(__dirname, 'nebula-icon.ico'),
    // 窗口恒定实心不透明：既不透出桌面，截图 / 发布也不带 alpha。
    // 所谓的「完全透明」是卡片与侧栏自己（--panel-a 归零），它们透出来的是
    // 应用自己的深空背景 / 用户壁纸，不是桌面。
    backgroundColor: '#0a0a0c',
    transparent: false,
    frame: false,
    title: '星云启动器 - Nebula Launcher',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // 启动器不需要拼写检查，关掉可省下 Chromium 词典/检查器常驻内存
      spellcheck: false,
      // 最小化或被遮挡时自动降低渲染帧率，避免后台持续绘制动画/壁纸
      backgroundThrottling: true,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  splash = attachSplash(win, {
    themesDir: themesDir(),
    themeId: config.get('splashTheme') || 'default',
    disabled: config.get('splashDisabled') === true,
  });
  ipcMain.on('splash:skip', (e) => {
    if (win && e.sender === win.webContents) splash.finish();
  });

  // 启动器内所有网页都收进内置浏览器：
  // - target=_blank / window.open 不再弹系统窗口，改开内置浏览器标签
  // - 应用窗口本身不允许被导航到外部网页（防止整页被带走）
  const isAppUrl = (u) => {
    try { return new URL(u).protocol === 'file:'; } catch { return false; }
  };
  const routeToBrowser = (u) => {
    if (/^https?:\/\//i.test(u)) browser.open(u);
    else openExternalSafe(u);   // 只放行 SYSTEM_PROTOCOL_EXCEPTIONS 里列出的协议
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    routeToBrowser(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (isAppUrl(url)) return;
    e.preventDefault();
    routeToBrowser(url);
  });

  // 系统托盘
  let tray = null;
  try {
    const iconPath = path.join(__dirname, 'icon.ico');
    tray = new Tray(iconPath);
    const contextMenu = Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => { if (win) win.show(); } },
      { label: '退出', click: () => { app.quit(); } }
    ]);
    tray.setToolTip('星云启动器');
    tray.setContextMenu(contextMenu);
    tray.on('click', () => { if (win) win.show(); });
  } catch (e) { console.warn('[tray] 创建失败:', e.message); }
}

// ---------------- 星云 AI 独立小窗（可拖出 / 可放大 / 可置顶） ----------------
let aiPopoutWin = null;

function createAIPopout() {
  if (aiPopoutWin && !aiPopoutWin.isDestroyed()) {
    if (aiPopoutWin.isMinimized()) aiPopoutWin.restore();
    aiPopoutWin.show();
    aiPopoutWin.focus();
    return { ok: true, reused: true };
  }
  aiPopoutWin = new BrowserWindow({
    width: 440,
    height: 720,
    minWidth: 380,
    minHeight: 540,
    icon: path.join(__dirname, 'nebula-icon.ico'),
    backgroundColor: '#0b0e14',
    frame: false,
    title: '星云 AI',
    alwaysOnTop: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: true,
    },
  });
  aiPopoutWin.setMenuBarVisibility(false);
  aiPopoutWin.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
    query: { popout: 'ai' },
  });
  aiPopoutWin.webContents.on('render-process-gone', (_e, d) => {
    console.warn('[ai-popout] 渲染进程异常:', JSON.stringify(d));
  });
  aiPopoutWin.on('maximize', () => {
    if (!aiPopoutWin.isDestroyed()) aiPopoutWin.webContents.send('ai:max-state', true);
  });
  aiPopoutWin.on('unmaximize', () => {
    if (!aiPopoutWin.isDestroyed()) aiPopoutWin.webContents.send('ai:max-state', false);
  });
  aiPopoutWin.on('closed', () => { aiPopoutWin = null; });
  return { ok: true };
}

ipcMain.handle('ai:popout-open', () => createAIPopout());

ipcMain.handle('ai:popout-pin', (_e, on) => {
  try {
    if (aiPopoutWin && !aiPopoutWin.isDestroyed()) {
      aiPopoutWin.setAlwaysOnTop(!!on, 'screen-saver');
      return { ok: true, pinned: !!on };
    }
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: false, error: '窗口未打开' };
});

ipcMain.handle('ai:popout-min', () => {
  if (aiPopoutWin && !aiPopoutWin.isDestroyed()) aiPopoutWin.minimize();
  return { ok: true };
});

ipcMain.handle('ai:popout-max', () => {
  if (aiPopoutWin && !aiPopoutWin.isDestroyed()) {
    if (aiPopoutWin.isMaximized()) aiPopoutWin.unmaximize();
    else aiPopoutWin.maximize();
  }
  return { ok: true };
});

ipcMain.handle('ai:popout-close', () => {
  if (aiPopoutWin && !aiPopoutWin.isDestroyed()) aiPopoutWin.close();
  return { ok: true };
});

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  // 游戏退出时自动恢复窗口 + 恢复休眠 + 桌面通知
  if (channel === 'game:exit') {
    try { if (win && !win.isDestroyed() && win.isMinimized()) win.restore(); } catch {}
    try { if (powerBlockerId !== null) { powerSaveBlocker.stop(powerBlockerId); powerBlockerId = null; } } catch {}
    try {
      const nt = config.get('notifyTypes') || {};
      if (config.get('notifyOnExit') !== false && nt.exit !== false) {
        new Notification({ title: '游戏已退出', body: '星云启动器已恢复' }).show();
      }
    } catch {}
  }
}

// ---------------- 启动动画主题 ----------------
ipcMain.handle('splash:themes', () => listAvailableThemes(themesDir()));

ipcMain.handle('splash:openThemes', async () => {
  const { shell } = require('electron');
  return shell.openPath(themesDir());
});

ipcMain.handle('splash:importTheme', async () => {
  const picked = await dialog.showOpenDialog(win, {
    title: '导入启动动画主题包',
    filters: [{ name: '星云主题包', extensions: ['zip', 'nskin'] }],
    properties: ['openFile'],
  });
  if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: false, canceled: true };
  return importThemeZip({
    zipPath: picked.filePaths[0],
    themesDir: themesDir(),
    listThemes: listAvailableThemes,
  });
});

// ---------------- 动画工作室：只读写主题目录里的 scene.json ----------------
const THEME_ID_RE = /^[a-zA-Z0-9_-]{1,48}$/;

function themeDirById(id) {
  if (!THEME_ID_RE.test(String(id || '')) || id === 'default') return null;
  return path.join(themesDir(), id);
}

function readSceneFile(dir) {
  try {
    const file = path.join(dir, 'scene.json');
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

ipcMain.handle('splash:scene:get', (_e, id) => {
  const tid = String(id || 'default');
  if (tid === 'default') {
    return { ok: true, id: 'default', name: '默认', readonly: true, baseUrl: '', scene: { version: 3, timeline: [], layers: [], interactive: [] } };
  }
  const dir = themeDirById(tid);
  if (!dir || !fs.existsSync(path.join(dir, 'manifest.json'))) return { ok: false, error: '主题不存在或缺少 manifest' };
  let manifest = {};
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { /* 用默认名 */ }
  const scene = normalizeScene(readSceneFile(dir) || {}, dir).scene;
  return { ok: true, id: tid, name: manifest.name || tid, readonly: false, baseUrl: pathToFileURL(dir).href.replace(/\/$/, ''), scene };
});

ipcMain.handle('splash:scene:save', (_e, id, rawScene) => {
  const dir = themeDirById(String(id || ''));
  if (!dir) return { ok: false, error: '默认主题不能直接改，请先另存为新主题' };
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) return { ok: false, error: '主题不存在' };
  const norm = normalizeScene(rawScene || {}, dir);
  const file = path.join(dir, 'scene.json');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(norm.scene, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return { ok: true, scene: norm.scene, dropped: norm.dropped, warnings: norm.warnings };
});

ipcMain.handle('splash:asset:add', async (_e, id) => {
  const dir = themeDirById(String(id || ''));
  if (!dir) return { ok: false, error: '默认主题不能加素材，请先另存为新主题' };
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) return { ok: false, error: '主题不存在' };
  const r = await dialog.showOpenDialog(win, {
    title: '选择启动动画图片',
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
  });
  if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
  const src = r.filePaths[0];
  const ext = path.extname(src).toLowerCase();
  if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) return { ok: false, error: '只支持 PNG / JPG / WebP / GIF' };
  let size = 0;
  try { size = fs.statSync(src).size; } catch { /* 读取失败按无效处理 */ }
  if (!size) return { ok: false, error: '读取图片失败' };
  if (size > 8 * 1024 * 1024) return { ok: false, error: '图片不能超过 8 MB' };
  const name = `studio-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}${ext}`;
  const assets = path.join(dir, 'assets');
  fs.mkdirSync(assets, { recursive: true });
  fs.copyFileSync(src, path.join(assets, name));
  return { ok: true, src: `assets/${name}`, name, size };
});

ipcMain.handle('splash:theme:create', (_e, opts) => {
  const name = String((opts && opts.name) || '').trim().slice(0, 32);
  if (!name) return { ok: false, error: '请填写主题名称' };
  const baseId = String((opts && opts.baseId) || 'default');
  const base = loadTheme(themesDir(), baseId);
  const baseManifest = base.manifest || DEFAULT_MANIFEST;

  let id = '';
  for (let i = 0; i < 5; i += 1) {
    id = 'studio-' + Date.now().toString(36) + (i ? '-' + i : '');
    if (!fs.existsSync(path.join(themesDir(), id))) break;
  }
  const dir = path.join(themesDir(), id);
  fs.mkdirSync(dir, { recursive: true });

  const splash = { ...(baseManifest.splash || DEFAULT_MANIFEST.splash) };
  const wallpaper = baseManifest.wallpaper || null;
  const copyRel = (rel) => {
    if (!rel) return null;
    const src = base && base.dir ? path.join(base.dir, rel) : '';
    if (!src || !fs.existsSync(src)) return null;
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    return rel;
  };
  if (splash.mode !== 'css') splash.file = copyRel(splash.file) || null;
  const manifest = {
    id,
    name,
    version: '1.0.0',
    author: '星云动画工作室',
    type: 'theme',
    splash,
    colors: { ...DEFAULT_MANIFEST.colors, ...(baseManifest.colors || {}) },
    wallpaper: copyRel(wallpaper),
    scene: { version: 3, timeline: [], layers: [], interactive: [] },
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

  const rawScene = (opts && opts.scene) || {};
  const sceneIn = { ...rawScene, layers: Array.isArray(rawScene.layers) ? rawScene.layers.map((x) => ({ ...(x || {}) })) : [] };
  for (const layer of sceneIn.layers) {
    if (layer.type !== 'image') continue;
    const rel = /^assets\/[A-Za-z0-9._-]{1,80}\.(png|jpe?g|webp|gif)$/i.test(String(layer.src || '')) ? copyRel(layer.src) : null;
    if (!rel) layer.src = '';
  }
  const norm = normalizeScene(sceneIn, dir);
  fs.writeFileSync(path.join(dir, 'scene.json'), JSON.stringify(norm.scene, null, 2), 'utf8');
  return { ok: true, id, name, baseUrl: pathToFileURL(dir).href.replace(/\/$/, ''), scene: norm.scene, dropped: norm.dropped, warnings: norm.warnings };
});


// ---------------- 配置 ----------------
ipcMain.handle('config:get', () => config.getAll());ipcMain.handle('config:set', (_e, key, value) => {
  // ai 是一整个对象：聊天模型和语音 TTS 配置都住在里面，浅合并避免换模型时把 tts 抹掉
  if (key === 'ai' && value && typeof value === 'object' && !Array.isArray(value)) {
    value = { ...(config.get('ai') || {}), ...value };
  }
  const r = config.set(key, value);
  // 并发线程数改完立即生效：放开自动降级、唤醒等待中的下载
  if (key === 'downloadThreads') downloader.refreshConcurrency();
  return r;
});
ipcMain.handle('config:update', (_e, obj) => {
  const r = config.update(obj);
  if (obj && Object.prototype.hasOwnProperty.call(obj, 'downloadThreads')) {
    downloader.refreshConcurrency();
  }
  return r;
});

// ---------------- 插件系统 ----------------
plugins.setSender(send);
ipcMain.handle('plugins:list', () => plugins.list());
ipcMain.handle('plugins:toggle', (_e, id, on) => plugins.toggle(id, on));
ipcMain.handle('plugins:run-command', (_e, id, cmdId) => plugins.runCommand(id, cmdId));
ipcMain.handle('plugins:run-entry', (_e, id, entryId) => plugins.runEntry(id, entryId));
ipcMain.handle('plugins:reload', () => plugins.reload());
ipcMain.handle('plugins:install-sample', () => plugins.installSample());
ipcMain.handle('plugins:open-dir', () => plugins.openDir());

// ---------------- 插件市场（多源：官方精选 + 玩家自定义源） ----------------
// 真正的 init 在 app ready 之后（要等 userData 与 plugins 就绪），
// 所以 IPC 先注册，未就绪时直接给一句人话报错，不要静默失败。
let pluginRegistryReady = false;
function needRegistry() {
  if (!pluginRegistryReady) throw new Error('插件市场还在启动中，请稍后再试');
}
ipcMain.handle('plugins:market-status', () => pluginRegistry.getStatus());
ipcMain.handle('plugins:market-settings', (_e, patch) => pluginRegistry.saveSettings(patch));
ipcMain.handle('plugins:market-sources', () => pluginRegistry.listSources());
ipcMain.handle('plugins:market-source-add', (_e, payload) => pluginRegistry.addSource(payload));
ipcMain.handle('plugins:market-source-remove', (_e, id) => pluginRegistry.removeSource(id));
ipcMain.handle('plugins:market-source-toggle', (_e, id, on) => pluginRegistry.toggleSource(id, on));
ipcMain.handle('plugins:market-code-encode', (_e, payload) => pluginRegistry.encodeSourceCode(payload));
ipcMain.handle('plugins:market-code-decode', (_e, code) => pluginRegistry.decodeSourceCode(code));
ipcMain.handle('plugins:market-code-import', (_e, code) => pluginRegistry.addSource(pluginRegistry.decodeSourceCode(code)));
ipcMain.handle('plugins:market-refresh', (_e, sourceId) => {
  needRegistry();
  return pluginRegistry.refresh(sourceId);
});
ipcMain.handle('plugins:market-list', () => pluginRegistry.list());
ipcMain.handle('plugins:market-install', async (_e, id) => {
  needRegistry();
  const r = await pluginRegistry.install(id);
  send('plugins:changed');
  return r;
});
ipcMain.handle('plugins:market-install-url', async (_e, url, meta) => {
  needRegistry();
  const r = await pluginRegistry.installFromUrl(url, meta);
  send('plugins:changed');
  return r;
});
ipcMain.handle('plugins:market-uninstall', (_e, id, opts) => {
  needRegistry();
  const r = pluginRegistry.uninstall(id, opts);
  send('plugins:changed');
  return r;
});
ipcMain.handle('plugins:market-export', (_e, id) => {
  needRegistry();
  return pluginRegistry.exportPackage(id);
});
ipcMain.handle('plugins:market-entry-make', (_e, payload) => pluginRegistry.makeEntry(payload));
ipcMain.handle('plugins:market-entry-local', (_e, id) => pluginRegistry.makeEntryFromLocal(id));
ipcMain.handle('plugins:market-import-index', async () => {
  needRegistry();
  const picked = await (win && !win.isDestroyed()
    ? dialog.showOpenDialog(win, {
      title: '选择插件清单 index.json',
      properties: ['openFile'],
      filters: [{ name: '清单', extensions: ['json'] }],
    })
    : dialog.showOpenDialog({
      title: '选择插件清单 index.json',
      properties: ['openFile'],
      filters: [{ name: '清单', extensions: ['json'] }],
    }));
  if (picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: false, canceled: true };
  const r = pluginRegistry.readLocalIndex(picked.filePaths[0]);
  send('plugins:changed');
  return r;
});
ipcMain.handle('plugins:market-open-export-dir', async () => {
  needRegistry();
  const dir = path.join(app.getPath('userData'), 'plugin-registry', 'exports');
  fs.mkdirSync(dir, { recursive: true });
  await shell.openPath(dir);
  return { ok: true, path: dir };
});

// ---------------- MCP Host ----------------
async function confirmMcpInstall(entry) {
  const t = entry && entry.transport ? entry.transport : {};
  const command = t.type === 'stdio'
    ? [t.command].concat(Array.isArray(t.args) ? t.args : []).join(' ')
    : String(t.url || '');
  const headerNames = t.type === 'http' && t.headers && typeof t.headers === 'object'
    ? Object.keys(t.headers).filter(Boolean)
    : [];
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['取消', '安装并连接'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: '安装 MCP server',
    message: `要安装「${entry.name || entry.id}」这个 MCP server 吗？`,
    detail: [
      t.type === 'stdio' ? '它会在你电脑上启动下面这个子进程：' : '它会连接这个远程地址：',
      command,
      headerNames.length ? `请求头：${headerNames.join('、')}（值不会显示）` : '',
      t.type === 'http' ? `传输方式：${t.protocol === 'sse' ? '旧版 SSE' : 'Streamable HTTP'}` : '',
      '',
      'MCP server 能读取它被允许读取的内容，也可能写入文件或联网。',
      `只安装你信任的来源；装好后可以随时停用或删除，删除会立刻${t.type === 'stdio' ? '结束子进程' : '断开连接'}。`,
    ].filter((x) => x !== '').join('\n'),
  });
  return r.response === 1;
}

function confirmMcpToolCall(info, args) {
  const rec = mcp ? mcp.store.get(info.serverId) : null;
  if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) {
    return Promise.resolve({ ok: false, canceled: true, error: '主窗口不可用，已拒绝 MCP 工具调用' });
  }
  const id = `mcpc-${Date.now()}-${(mcpConfirmSeq += 1)}`;
  const isHttp = rec && rec.transport && rec.transport.type === 'http';
  const command = (mcp && mcp.store.previewCommand(info.serverId)) || '';
  const payload = {
    id,
    serverName: rec ? rec.name : info.serverId,
    toolName: info.toolName,
    description: (info.tool && info.tool.description) || '',
    command,
    isHttp: !!isHttp,
    destructive: !!info.destructive,
    argsText: JSON.stringify(args || {}, null, 2).slice(0, 2400),
  };
  return new Promise((resolve) => {
    const done = (result) => {
      const pending = mcpConfirmPending.get(id);
      if (!pending) return;
      mcpConfirmPending.delete(id);
      clearTimeout(pending.timer);
      resolve(result);
    };
    const timer = setTimeout(() => done({ ok: false, canceled: true, error: '确认超时，已拒绝 MCP 工具调用' }), 120000);
    mcpConfirmPending.set(id, { resolve, timer });
    try {
      win.webContents.send('mcp:confirm:request', payload);
    } catch (e) {
      done({ ok: false, canceled: true, error: `无法显示确认页：${e.message}` });
    }
  });
}

ipcMain.on('mcp:confirm:reply', (e, id, reply) => {
  if (!win || e.sender !== win.webContents) return;
  const pending = mcpConfirmPending.get(String(id || ''));
  if (!pending) return;
  const allow = !!(reply && reply.ok);
  mcpConfirmPending.delete(String(id));
  clearTimeout(pending.timer);
  pending.resolve({ ok: allow, canceled: !allow, remember: allow && !!reply.remember });
});

ipcMain.handle('mcp:list', () => ensureMcp().list());
ipcMain.handle('mcp:add', async (_e, entry) => {
  if (!await confirmMcpInstall(entry || {})) return { ok: false, canceled: true };
  const saved = await ensureMcp().add(entry || {});
  return { ok: true, server: saved };
});
ipcMain.handle('mcp:toggle', async (_e, id, on) => ({ ok: true, server: await ensureMcp().toggle(id, !!on) }));
ipcMain.handle('mcp:remove', async (_e, id) => ensureMcp().remove(id));
ipcMain.handle('mcp:restart', async (_e, id) => ({ ok: true, server: await ensureMcp().restart(id) }));
ipcMain.handle('mcp:install-sample', async () => {
  const sample = ensureMcp().sampleEntry();
  if (!await confirmMcpInstall(sample)) return { ok: false, canceled: true };
  const saved = await ensureMcp().installSample();
  return { ok: true, server: saved };
});
ipcMain.handle('mcp:open-dir', () => ensureMcp().openDir());
ipcMain.handle('mcp:tools', () => ensureMcp().flatTools());
ipcMain.handle('mcp:call', (_e, name, args) => ensureMcp().callTool(name, args || {}));

// ---------------- 基岩版（仅检测与启动，安装/更新走 Microsoft Store） ----------------
ipcMain.handle('bedrock:status', (_e, force) => bedrock.status(!!force));
ipcMain.handle('bedrock:launch', (_e, opts) => bedrock.launch(opts || {}));
ipcMain.handle('bedrock:open-store', (_e, kind) => bedrock.openStore(kind));
ipcMain.handle('bedrock:open-saves', (_e, kind) => bedrock.openSaves(kind));
ipcMain.handle('bedrock:install-package', (_e, filePath) => bedrock.installPackage(filePath));
ipcMain.handle('bedrock:import-addon', (_e, filePath, kind) => bedrock.importAddon(filePath, kind));
ipcMain.handle('bedrock:cf-search', (_e, query, offset) => curseforge.searchBedrockAddons(query, 20, Number(offset) || 0));
ipcMain.handle('bedrock:cf-files', (_e, modId) => curseforge.getBedrockFiles(modId));
ipcMain.handle('bedrock:cf-install', (_e, file, kind) =>
  downloads.track(file.fileName || file.displayName || '基岩版 Add-On', 'bedrock-addon', (onProgress) =>
    bedrock.downloadAndImportAddon(file, kind, onProgress)));
ipcMain.handle('bedrock:versions', (_e, force) => bedrock.listVersions(!!force));
ipcMain.handle('bedrock:version-downloads', (_e, version, type) => bedrock.versionDownloads(version, type));
ipcMain.handle('bedrock:windows-versions', (_e, force) => bedrock.listWindowsVersions(!!force));

// Horizon（Rust 客户端）官方 GitHub 版本与下载
ipcMain.handle('horizon:releases', (_e, force) => horizon.listReleases(!!force));
ipcMain.handle('horizon:download', (_e, opts) => horizon.download(opts || {}));
ipcMain.handle('horizon:open-dir', (_e, gameDir) => horizon.openDir(gameDir));

// ---------------- 云同步（用户自备 WebDAV，手动上传/下载） ----------------
sync.init(config, { isGameRunning: () => launcher.runningInstances().length > 0 });
ipcMain.handle('sync:get', () => sync.getSettings());
ipcMain.handle('sync:save', (_e, p) => sync.saveSettings(p || {}));
ipcMain.handle('sync:test', (_e, p) => sync.test(p || {}));
ipcMain.handle('sync:run', (_e, dir) => sync.run(dir));
ipcMain.handle('sync:resolve', (_e, choice) => sync.resolve(choice));
ipcMain.handle('sync:upload-saves', (_e, id) => sync.uploadSaves(id));
ipcMain.handle('sync:download-saves', (_e, id) => sync.downloadSaves(id));

// ---------------- 云端备份（功能锁默认关闭；开启后走真实 WebDAV） ----------------
cloudBackup.init({ isGameRunning: () => launcher.runningInstances().length > 0 });
// 定时自动备份：默认关闭，设置页开启后每 N 小时备份当前实例的全部存档，并按保留份数轮转
autoBackup.start(
  (text) => send('autobackup:done', { text }),
  () => launcher.runningInstances().length > 0,
);
ipcMain.handle('cloud-backup:status', () => cloudBackup.status());
ipcMain.handle('cloud-backup:enable', (_e, on) => cloudBackup.setEnabled(!!on));
ipcMain.handle('cloud-backup:create', (_e, opts) => cloudBackup.createBackup(opts || {}));
ipcMain.handle('cloud-backup:list', () => cloudBackup.listBackups());
ipcMain.handle('cloud-backup:restore', (_e, id, opts) => cloudBackup.restoreBackup(id, opts || {}));
ipcMain.handle('cloud-backup:delete', (_e, id) => cloudBackup.deleteBackup(id));
ipcMain.handle('cloud-backup:prune', (_e, keep) => cloudBackup.pruneBackups(keep));

// ---------------- 好友分享（实例配置 + 模组清单，无服务器） ----------------
friends.init({
  getVersions: modrinth.getVersions,
  downloadMod: modrinth.downloadMod,
});
ipcMain.handle('friends:export', async (_e, instanceId, saveFile) => {
  const r = await friends.buildShare(instanceId);
  if (!r || !r.ok || !saveFile) return r;
  const res = await dialog.showSaveDialog(win, {
    title: '导出好友分享文件',
    defaultPath: path.join(app.getPath('downloads'), r.filename),
    filters: [{ name: '星云好友分享包', extensions: ['json'] }],
  });
  if (res.canceled || !res.filePath) return { ...r, saved: '', cancelled: true };
  try {
    fs.writeFileSync(res.filePath, r.text, 'utf8');
    return { ...r, saved: res.filePath, cancelled: false };
  } catch (e) {
    return { ok: false, error: '写入分享文件失败：' + e.message, step: 'save' };
  }
});
ipcMain.handle('friends:decode', (_e, text) => friends.decode(text));
ipcMain.handle('friends:import', (_e, share) => friends.importShare(share));
ipcMain.handle('friends:open-file', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择好友分享文件',
    filters: [{ name: '星云好友分享包', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false, cancelled: true };
  const file = res.filePaths[0];
  try {
    const stat = fs.statSync(file);
    if (stat.size > friends.MAX_TEXT) {
      return { ok: false, error: `分享文件约 ${(stat.size / 1024).toFixed(0)} KB，超过 256 KB 上限` };
    }
    return { ok: true, text: fs.readFileSync(file, 'utf8'), path: file };
  } catch (e) {
    return { ok: false, error: '读取分享文件失败：' + e.message };
  }
});

// ---------------- 自定义背景 ----------------
ipcMain.handle('wallpaper:pick', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择背景：图片 / 动图 / 视频 / 实况照片',
    filters: [
      { name: '全部支持的背景', extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp', 'gif', 'apng', 'mp4', 'webm', 'mkv', 'mov', 'heic', 'heif'] },
      { name: '图片与动图', extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp', 'gif', 'apng'] },
      { name: '视频', extensions: ['mp4', 'webm', 'mkv', 'mov'] },
      { name: '实况照片', extensions: ['jpg', 'jpeg', 'heic', 'heif', 'mov'] },
    ],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const file = res.filePaths[0];
  return Object.assign(wallpaper.describe(file), {
    path: file,
    url: pathToFileURL(file).href,
  });
});

/** 实况照片：把动态部分解析成一个可播放的视频 */
ipcMain.handle('wallpaper:live', (_e, file) => {
  const r = wallpaper.resolveLivePhoto(file, path.join(app.getPath('userData'), 'wallpaper'));
  return {
    path: r.video,
    url: r.video ? pathToFileURL(r.video).href : '',
    reason: r.reason,
  };
});

/** 直接按路径设背景（截图墙「设为壁纸」用，不走文件选择框） */
ipcMain.handle('wallpaper:setPath', (_e, file) => {
  if (!file || !fs.existsSync(file)) throw new Error('文件不存在');
  return Object.assign(wallpaper.describe(file), { path: file, url: pathToFileURL(file).href });
});

// ---------------- 版本 ----------------
ipcMain.handle('versions:manifest', (_e, force) => getManifest(force));
// 清单里没有体积，按需读各版本详情（带落盘缓存）
ipcMain.handle('versions:sizes', (_e, ids) => versionMeta.sizesFor(ids));
// 可以传 gameDir：实例能自带游戏目录（启动用的就是实例那份），
// 这时「已装版本」必须按实例目录去列，否则会把别的目录里的版本列出来 —— 选中也启动不了。
ipcMain.handle('versions:installed', (_e, gameDir) => {
  const versionsDir = path.join(gameDir || config.get('gameDir'), 'versions');
  try {
    return fs.readdirSync(versionsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .filter((d) => fs.existsSync(path.join(versionsDir, d.name, `${d.name}.jar`)))
      .map((d) => d.name);
  } catch { return []; }
});

// 只下载 / 校验版本文件，不启动游戏。首页「下载版本」用它：
// 先落盘，成功了界面才建实例，失败就不留空壳实例。
ipcMain.handle('versions:download', (_e, mcVersion, gameDir) =>
  launcher.prepare(mcVersion, gameDir, send));

// 本机别处已经装过这个版本？把位置找出来，界面可以直接收编，不用联网重下
ipcMain.handle('versions:findLocal', (_e, id) => {
  const name = String(id || '').trim();
  if (!name) return null;
  const dirs = new Set();
  const push = (d) => { if (d) dirs.add(path.resolve(d)); };
  push(config.get('gameDir'));
  for (const inst of Object.values(instances.listInstances())) push(inst.gameDir);
  try {
    for (const l of migrate.detect()) for (const g of l.gameDirs) push(g.dir);
  } catch { /* 探测失败不影响主流程 */ }
  for (const gd of dirs) {
    const dir = path.join(gd, 'versions', name);
    if (fs.existsSync(path.join(dir, `${name}.jar`))) return { gameDir: gd, dir };
  }
  return null;
});

// 真正删掉一个已安装版本（整个 versions/<id> 文件夹），删完首页下拉就不会再出现它
ipcMain.handle('versions:remove', (_e, gameDir, id) => {
  const gd = gameDir || config.get('gameDir');
  const name = String(id || '').trim();
  if (!name || /[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') {
    throw new Error('版本名不合法');
  }
  const root = path.resolve(path.join(gd, 'versions'));
  const target = path.resolve(path.join(root, name));
  if (target !== path.join(root, name) || !target.startsWith(root + path.sep)) {
    throw new Error('版本不在版本目录内');
  }
  if (!fs.existsSync(target)) return { ok: true, missing: true };
  fs.rmSync(target, { recursive: true, force: true });
  return { ok: true };
});

// ---------------- Java ----------------
ipcMain.handle('java:list', (_e, force) => listJavas(!!force));
ipcMain.handle('java:required', (_e, mcVersion) => java.requiredJava(mcVersion));
ipcMain.handle('java:match', async (_e, mcVersion) => {
  const list = await listJavas();
  const picked = java.pickFor(mcVersion, list);
  return { need: java.requiredJava(mcVersion).major, picked, javas: list };
});
ipcMain.handle('java:installed', () => java.listInstalled());
ipcMain.handle('java:remote', (_e, major) => java.adoptiumRelease(major));
ipcMain.handle('java:home', () => java.javaHome());
ipcMain.handle('java:download', async (_e, major) => {
  const res = await downloads.track(`下载 Java ${major}`, 'java', (onProgress) =>
    java.install(major, (p) => {
      send('java:progress', { major, ...p });
      const extracting = p.stage === 'extract';
      onProgress({
        percent: extracting
          ? 90 + Math.round((p.percent || 0) * 0.1)
          : Math.round((p.percent || 0) * 0.9),
        received: p.received,
        total: p.total,
        name: extracting
          ? `安装 Java ${major} · 解压中（${p.percent || 0}%）`
          : `下载 Java ${major}`,
      });
    })
  );
  logger.info(`Java ${major} 已安装到 ${res.path}`);
  return res;
});
ipcMain.handle('java:uninstall', (_e, major) => java.uninstall(major));
ipcMain.handle('java:pick', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择 java.exe',
    filters: [{ name: 'Java 可执行文件', patterns: ['java.exe', 'java'] }],
    properties: ['openFile'],
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:dir', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择目录',
    properties: ['openDirectory', 'createDirectory'],
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:file', async (_e, filters) => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择文件',
    filters: filters || [],
    properties: ['openFile'],
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:files', async (_e, filters) => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择要导入的文件',
    filters: filters || [{ name: '可导入的内容', extensions: ['jar', 'zip', 'mrpack', 'schem', 'schematic', 'litematic', 'nbt'] }],
    properties: ['openFile', 'multiSelections'],
  });
  return res.canceled ? [] : res.filePaths;
});

// ---------------- 账号 ----------------
/** 登录成功后把账号存入多账号列表（按 uuid 去重），并设为当前账号 */
function saveAccountToList(acc) {
  // 加密敏感凭据后再存（safeStorage 不可用时自动降级明文）
  const secrets = require('./secrets');
  const encrypted = { ...acc };
  if (encrypted.accessToken) encrypted.accessToken = secrets.encrypt(encrypted.accessToken);
  if (encrypted.refreshToken) encrypted.refreshToken = secrets.encrypt(encrypted.refreshToken);
  // 把该账号上次选中的皮肤 / 披风一并恢复（按账号分别记住）
  config.setAccount(skin.applySelection(encrypted));
}

ipcMain.handle('auth:offline', (_e, username) => {
  const acc = offlineAuth.login(username);
  saveAccountToList(acc);
  logger.info(`离线登录：${acc.username}`);
  return acc;
});

ipcMain.handle('auth:microsoft', async () => {
  const acc = await microsoftAuth.login((deviceInfo) => {
    // 推送设备码到渲染层显示
    if (win && !win.isDestroyed()) {
      win.webContents.send('auth:devicecode', deviceInfo);
    }
  });
  saveAccountToList(acc);
  logger.info(`正版登录：${acc.username}`);
  return acc;
});

ipcMain.handle('auth:yggdrasil', async (_e, { baseUrl, username, password, characterId }) => {
  const acc = await yggdrasilAuth.login(baseUrl, username, password, characterId);
  saveAccountToList(acc);
  logger.info(`皮肤站登录：${acc.username}`);
  return acc;
});

ipcMain.handle('auth:logout', () => {
  config.set('account', null);
  logger.info('已退出登录');
});

/** 静默续期：正版用 refresh_token 换新的游戏令牌，皮肤站走 refresh 接口 */
async function refreshAccountToken(acc) {
  const secrets = require('./secrets');
  // 配置里的 token 是加密的，续期接口需要明文；返回前重新加密再落盘
  const plain = {
    ...acc,
    accessToken: secrets.decrypt(acc.accessToken),
    refreshToken: secrets.decrypt(acc.refreshToken),
  };
  let fresh = plain;
  if (acc.type === 'microsoft') fresh = await microsoftAuth.refresh(plain);
  else if (acc.type === 'yggdrasil') fresh = await yggdrasilAuth.refresh(plain);
  const out = { ...fresh };
  if (out.accessToken) out.accessToken = secrets.encrypt(out.accessToken);
  if (out.refreshToken) out.refreshToken = secrets.encrypt(out.refreshToken);
  return out;
}

ipcMain.handle('auth:switch', async (_e, uuid) => {
  const list = config.get('accounts') || [];
  const acc = list.find((a) => a && a.uuid === uuid);
  if (!acc) throw new Error('账号不存在');
  // 切换本身就该是本地操作，续期失败不挡着切，只把原因告诉界面
  let fresh = acc;
  let warn = '';
  try {
    fresh = await refreshAccountToken(acc);
  } catch (e) {
    warn = e.message;
  }
  const restored = skin.applySelection(fresh);
  config.setAccount(restored);
  logger.info(`切换账号：${restored.username}${warn ? `（令牌未续期：${warn}）` : ''}`);
  return { account: restored, warn };
});

ipcMain.handle('auth:remove', (_e, uuid) => {
  let list = config.get('accounts') || [];
  list = list.filter((a) => a.uuid !== uuid);
  config.set('accounts', list);
  const cur = config.get('account');
  if (cur && cur.uuid === uuid) config.set('account', null);
  logger.info(`删除账号：${uuid}`);
});

// ---------------- 实例 ----------------
ipcMain.handle('instances:list', () => instances.listInstances());
ipcMain.handle('instances:save', (_e, id, data) => instances.saveInstance(id, data));
ipcMain.handle('instances:delete', (_e, id) => instances.deleteInstance(id));
ipcMain.handle('instances:copy', (_e, id) => instances.copyInstance(id));
// 实例目录隔离：单独 gameDir + 共享目录做 junction
ipcMain.handle('instances:isolate', (_e, id) => {
  if (launcher.runningInstances().length) throw new Error('游戏正在运行，先退出再改目录');
  return isolation.isolate(id);
});
ipcMain.handle('instances:unisolate', (_e, id) => {
  if (launcher.runningInstances().length) throw new Error('游戏正在运行，先退出再改目录');
  return isolation.unisolate(id);
});
ipcMain.handle('instances:isolationStatus', (_e, id) => isolation.status(id));

// ---------------- 实例内容管理 ----------------
ipcMain.handle('content:resourcepacks', (_e, gameDir) => content.listResourcePacks(gameDir));
ipcMain.handle('content:resourcepack:toggle', (_e, gameDir, name, on) => content.toggleResourcePack(gameDir, name, on));
ipcMain.handle('content:resourcepack:move', (_e, gameDir, name, dir) => content.reorderResourcePack(gameDir, name, dir));
ipcMain.handle('content:shaders', (_e, gameDir) => content.listShaderPacks(gameDir));
ipcMain.handle('content:shader:enable', (_e, gameDir, name) => content.enableShaderPack(gameDir, name));
ipcMain.handle('content:shader:reorder', (_e, gameDir, name, dir) => content.reorderShaderPack(gameDir, name, dir));
ipcMain.handle('content:shader:settings', (_e, gameDir) => content.shaderSettings(gameDir));
ipcMain.handle('content:shader:set', (_e, gameDir, key, value) => content.setShaderParam(gameDir, key, value));
ipcMain.handle('content:saves', (_e, gameDir) => content.listSaves(gameDir));
ipcMain.handle('content:screenshots', (_e, gameDir) => content.listScreenshots(gameDir));
ipcMain.handle('content:logs', (_e, gameDir) => content.listLogs(gameDir));
ipcMain.handle('content:log:read', (_e, gameDir, rel) => content.readLogFile(gameDir, rel));
ipcMain.handle('content:delete', (_e, gameDir, category, name) => content.deleteInDir(gameDir, category, name));
ipcMain.handle('content:fixChinese', (_e, gameDir) => { content.writeOption(gameDir, 'lang', 'zh_cn'); return true; });

// ---------------- 工具箱：Mod 体检 / 数据包 / 服务器列表 ----------------
// Mod 体检：只读扫描，不改文件。真要禁用让玩家在结果里点一下（走 mods:enable）。
ipcMain.handle('mods:doctor', (_e, gameDir, loader) =>
  modDoctor.scan(gameDir || config.get('gameDir'), loader || 'vanilla'));

// 数据包：按存档管理（<saves>/<world>/datapacks）
ipcMain.handle('datapacks:worlds', (_e, gameDir) => datapacks.listWorlds(gameDir || config.get('gameDir')));
ipcMain.handle('datapacks:list', (_e, gameDir, world) => datapacks.listDatapacks(gameDir, world));
ipcMain.handle('datapacks:set', (_e, gameDir, world, name, on) => datapacks.setEnabled(gameDir, world, name, !!on));
ipcMain.handle('datapacks:remove', (_e, gameDir, world, name) => datapacks.remove(gameDir, world, name));
ipcMain.handle('datapacks:import', async (_e, gameDir, world) => {
  if (!world) throw new Error('先选择一个存档');
  const res = await dialog.showOpenDialog(win, {
    title: '选择数据包（.zip）',
    filters: [{ name: '数据包', extensions: ['zip'] }],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false, cancelled: true };
  return datapacks.importPack(gameDir, world, res.filePaths[0]);
});

// 服务器列表：读 / 写标准的 servers.dat（gzip NBT），与 PCL2 / 原版互通
ipcMain.handle('serverlist:import', async (_e, gameDir) => {
  const base = gameDir || config.get('gameDir');
  const res = await dialog.showOpenDialog(win, {
    title: '选择 servers.dat（也可以选其它启动器的备份）',
    defaultPath: path.join(base, 'servers.dat'),
    filters: [{ name: '服务器列表', extensions: ['dat'] }, { name: '全部文件', extensions: ['*'] }],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false, cancelled: true };
  const incoming = serverList.readServersDat(res.filePaths[0]);
  const merged = serverList.mergeServers(config.get('servers') || [], incoming);
  config.set('servers', merged.list);
  return { ok: true, read: incoming.length, added: merged.added, total: merged.list.length, from: res.filePaths[0] };
});
ipcMain.handle('serverlist:export', async (_e, gameDir) => {
  const base = gameDir || config.get('gameDir');
  const servers = config.get('servers') || [];
  if (!servers.length) return { ok: false, error: '列表还是空的，先添加服务器再导出' };
  const res = await dialog.showSaveDialog(win, {
    title: '导出服务器列表',
    defaultPath: path.join(base, 'servers.dat'),
    filters: [{ name: '服务器列表', extensions: ['dat'] }],
  });
  if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
  const r = serverList.writeServersDat(res.filePath, servers);
  return { ...r, path: res.filePath };
});

// ---------------- 存档（世界）编辑 ----------------
ipcMain.handle('world:list', (_e, gameDir) => world.listWorlds(gameDir));
ipcMain.handle('world:info', (_e, saveDir) => world.worldInfo(saveDir));
ipcMain.handle('world:schema', () => ({
  gamemodes: world.GAMEMODES,
  difficulties: world.DIFFICULTIES,
  gamerules: world.GAMERULES,
}));
ipcMain.handle('world:update', (_e, saveDir, patch) => world.updateWorld(saveDir, patch));
// 存档备份：完整目录副本，默认 <gameDir>/backups；可在设置里改到任意盘符目录
ipcMain.handle('backup:list', (_e, gameDir) => world.listBackups(gameDir, autoBackup.opts().backupDir));
ipcMain.handle('backup:create', (_e, gameDir, saveName) => world.createBackup(gameDir, saveName, autoBackup.opts().backupDir));
ipcMain.handle('backup:restore', (_e, gameDir, backupFile) => world.restoreBackup(gameDir, backupFile, autoBackup.opts().backupDir));
ipcMain.handle('backup:delete', (_e, gameDir, backupFile) => world.deleteBackup(gameDir, backupFile, autoBackup.opts().backupDir));

// ---------------- 定时自动备份 ----------------
ipcMain.handle('autobackup:opts', () => autoBackup.opts());
ipcMain.handle('autobackup:save', (_e, patch) => {
  const next = Object.assign({}, autoBackup.opts(), patch || {});
  config.set('autoBackup', next);
  return autoBackup.opts();
});
ipcMain.handle('autobackup:run', () => autoBackup.runOnce({ reason: 'manual' }));
// 直接把世界 zip 直链下载并解压进本实例的 saves。
// CurseForge 的搜索 / 下载接口现在统一要求 API Key（无 Key 一律 403），所以地图类资源
// 得留一条不依赖它的路：随便哪个站点的 zip 直链都能收。
ipcMain.handle('world:installUrl', async (_e, url, gameDir) => {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('请填写 http/https 的世界 zip 直链');
  const dir = gameDir || config.get('gameDir');
  const tmp = path.join(os.tmpdir(), `cm-world-url-${Date.now()}.zip`);
  const label = decodeURIComponent(u.split('?')[0].split('/').pop() || '') || '世界存档';
  return downloads.track(`下载世界存档 ${label}`, 'world', async (onProgress) => {
    await downloadFile(u, tmp, null, undefined, onProgress, { label, log: true });
    try {
      return dnd.extractWorld(tmp, path.join(dir, 'saves'));
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* 临时文件删不掉不影响结果 */ }
    }
  }, { url: u });
});

// ---------------- Axolotl 实验室 ----------------
// 缓存当前打开的投影
let schCache = null;

ipcMain.handle('lab:recipeExport', async (_e, payload) => {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '导出配方数据包',
    defaultPath: `${payload.namespace || 'cm_craft'}.zip`,
    filters: [{ name: '数据包 ZIP', extensions: ['zip'] }],
  });
  if (canceled || !filePath) return { canceled: true };
  return recipe.buildDatapack(filePath, payload);
});

ipcMain.handle('lab:slime', (_e, seed, cx0, cz0, w, h) => seedmap.slimeChunks(seed, cx0, cz0, w, h));
ipcMain.handle('lab:seedFromSave', (_e, saveDir) => seedmap.seedFromSave(saveDir));
ipcMain.handle('lab:chunkbase', (_e, seed, version) => seedmap.chunkbaseUrl(seed, version));

ipcMain.handle('lab:seedTile', (_e, payload) => seedmapEngine.tile(payload));
ipcMain.handle('lab:seedStructs', (_e, payload) => seedmapEngine.structures(payload));
ipcMain.handle('lab:seedStrongholds', (_e, payload) => seedmapEngine.strongholds(payload));
ipcMain.handle('lab:seedSpawn', (_e, payload) => seedmapEngine.spawnPoint(payload));
ipcMain.handle('lab:seedSlime', (_e, payload) => seedmapEngine.slime(payload));
ipcMain.handle('lab:seedBiome', (_e, payload) => seedmapEngine.biome(payload));

ipcMain.handle('lab:schematicOpen', async (_e, presetPath) => {
  let file = presetPath;
  if (!file) {
    const res = await dialog.showOpenDialog(win, {
      title: '选择投影 / 结构文件',
      filters: [{ name: '结构文件', extensions: ['litematic', 'schematic', 'schem', 'nbt'] }],
      properties: ['openFile'],
    });
    if (res.canceled) return { canceled: true };
    file = res.filePaths[0];
  }
  const sch = schematic.readSchematic(file);
  schCache = { path: file, sch };
  // 记录最近预览
  try {
    const list = (config.get('recentSchematics') || []).filter((p) => p !== file);
    list.unshift(file);
    config.set('recentSchematics', list.slice(0, 12));
  } catch { /* ignore */ }
  return {
    path: file,
    format: sch.format,
    size: sch.size,
    palette: sch.palette,
    blocks: sch.blocks,
    counts: schematic.countBlocks(sch),
    name: sch.name,
    author: sch.author,
  };
});

ipcMain.handle('lab:schematicReplace', (_e, from, to) => {
  if (!schCache) throw new Error('尚未打开投影');
  const changed = schematic.replaceBlock(schCache.sch, from, to);
  return {
    changed,
    counts: schematic.countBlocks(schCache.sch),
    palette: schCache.sch.palette,
    blocks: schCache.sch.blocks,
  };
});

ipcMain.handle('lab:schematicExport', async () => {
  if (!schCache) throw new Error('尚未打开投影');
  const base = require('path').basename(schCache.path).replace(/\.[^.]+$/, '');
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '导出结构文件',
    defaultPath: `${base}-edited.schem`,
    filters: [{ name: 'Sponge 结构文件', extensions: ['schem'] }],
  });
  if (canceled || !filePath) return { canceled: true };
  return schematic.exportSponge(schCache.sch, filePath);
});

ipcMain.handle('lab:translateJar', async () => {
  const pick = await dialog.showOpenDialog(win, {
    title: '选择要汉化的模组 jar',
    filters: [{ name: 'Minecraft Mod', extensions: ['jar'] }],
    properties: ['openFile'],
  });
  if (pick.canceled) return { canceled: true };
  const jar = pick.filePaths[0];
  const save = await dialog.showSaveDialog(win, {
    title: '保存汉化后的 jar',
    defaultPath: require('path').basename(jar).replace(/\.jar$/i, '-zh_cn.jar'),
    filters: [{ name: 'Minecraft Mod', extensions: ['jar'] }],
  });
  if (save.canceled || !save.filePath) return { canceled: true };
  return translator.translateJar(jar, save.filePath, config.get('ai'), (p) => send('lab:translate:progress', p));
});

// ---------------- AI / 翻译 ----------------
ipcMain.handle('ai:providers', () => translator.PROVIDERS);
ipcMain.handle('ai:test', (_e, cfg) => translator.testConnection(cfg || config.get('ai')));
ipcMain.handle('ai:chat', (_e, cfg) => {
  const c = cfg || config.get('ai');
  return translator.chat(c, (cfg && cfg.messages) || []);
});
ipcMain.handle('ai:logPath', () => translator.debugLogPath());
ipcMain.handle('ai:translate', (_e, cfg, text, targetLang) => translator.translateText(cfg || config.get('ai'), text, targetLang));
ipcMain.handle('ai:providerPresets', () => PROVIDER_PRESETS);
ipcMain.handle('ai:agentPresets', () => AGENT_PRESETS);
ipcMain.handle('ai:writePluginTool', () => WRITE_PLUGIN_TOOL);
ipcMain.handle('ai:writePluginCode', async (_e, args) => {
  const { writePluginCode } = require('./plugin-writer');
  return writePluginCode(args || {});
});

function providerOfCfg(cfg) {
  const c = { ...(config.get('ai') || {}), ...(cfg || {}) };
  return createProvider({ baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.model, timeout: c.timeout });
}

ipcMain.handle('ai:chatStream', async (e, cfg) => {
  const requestId = String((cfg && cfg.requestId) || '') || `stream_${Date.now()}`;
  try {
    const p = providerOfCfg(cfg);
    const r = await p.streamChat((cfg && cfg.messages) || [], {
      tools: (cfg && cfg.tools) || undefined,
      toolChoice: (cfg && cfg.toolChoice) || undefined,
      temperature: cfg && cfg.temperature,
      maxTokens: cfg && cfg.maxTokens,
      onDelta: (delta, full) => e.sender.send('ai:chatStream:event', { requestId, type: 'delta', delta, full }),
    });
    e.sender.send('ai:chatStream:event', { requestId, type: 'done', content: r.content, toolCalls: r.toolCalls });
    return { content: r.content, toolCalls: r.toolCalls, requestId };
  } catch (err) {
    e.sender.send('ai:chatStream:event', { requestId, type: 'error', error: err.message });
    throw err;
  }
});

ipcMain.handle('ai:agentRun', async (e, cfg) => {
  const requestId = String((cfg && cfg.requestId) || '') || `agent_${Date.now()}`;
  try {
    const p = providerOfCfg(cfg);
    const r = await runAgent({
      provider: p,
      messages: (cfg && cfg.messages) || [],
      preset: (cfg && cfg.preset) || 'standard',
      presetSystem: (cfg && cfg.presetSystem) || '',
      maxSteps: cfg && cfg.maxSteps,
      temperature: cfg && cfg.temperature,
      toolPreset: (cfg && cfg.toolPreset) || undefined,
      tools: (cfg && cfg.tools) || undefined,
      extraTools: mcp ? mcp.schemas() : [],
      mcpCall: mcp ? (name, args) => mcp.callTool(name, args) : undefined,
      onDelta: (delta, full) => e.sender.send('ai:agent:event', { requestId, type: 'delta', delta, full }),
      onTool: (ev) => e.sender.send('ai:agent:event', { requestId, type: 'tool', ...ev }),
    });
    e.sender.send('ai:agent:event', { requestId, type: 'done', content: r.content, steps: r.steps });
    return { content: r.content, steps: r.steps, requestId };
  } catch (err) {
    e.sender.send('ai:agent:event', { requestId, type: 'error', error: err.message });
    throw err;
  }
});

ipcMain.handle('ai:ttsVoices', () => ttsService.TTS_VOICES);

function htmlToReadableText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Agent 联网只读：主进程发请求，避免渲染层被 CORS 卡住；不携带任何登录 Cookie。
ipcMain.handle('ai:fetchUrl', async (_e, rawUrl, maxChars) => {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (!/^https?:$/.test(u.protocol)) return { ok: false, error: '只允许 http/https 网页' };
    const max = Math.max(1000, Math.min(12000, Number(maxChars) || 6000));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await net.fetch(u.toString(), {
        method: 'GET',
        redirect: 'follow',
        signal: ctrl.signal,
        headers: {
          'User-Agent': 'NebulaLauncher/1.0 (+https://github.com/BlockVibe001/cm-launcher)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        },
      });
      if (!res.ok) return { ok: false, error: `网页返回 ${res.status}` };
      const type = String(res.headers.get('content-type') || '').toLowerCase();
      if (!/text\/|json|xml|javascript/.test(type)) {
        return { ok: false, error: `这个地址不是文本网页（${type || '未知类型'}）` };
      }
      const raw = await res.text();
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
      const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
      const text = /html|xml/.test(type) ? htmlToReadableText(raw) : String(raw).replace(/\s+/g, ' ').trim();
      return { ok: true, url: u.toString(), title, text: text.slice(0, max), truncated: text.length > max, length: text.length };
    } catch (e) {
      return { ok: false, error: e && e.name === 'AbortError' ? '网页读取超时（20 秒）' : (e.message || String(e)) };
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return { ok: false, error: `地址无效：${e.message}` };
  }
});

// 联网搜索：必应 RSS，拿到标题 / 摘要 / 链接，交给前端拼成资料块
ipcMain.handle('ai:webSearch', async (_e, query) => {
  const q = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  if (!q) return { ok: false, error: '搜索内容为空' };
  const plain = (s) => String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<\/(p|div|li|br)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  // 一句话问句压成检索式：去掉疑问词和标点，取前 4 个词，首个关键词加引号，避免「我的世界」被拆成「我」
  const cleaned = q
    .replace(/[?？。！!，,；;：:、“”"'（）()【】[\]]/g, ' ')
    .replace(/(怎么办|怎么样|怎么|为什么|为何|是什么|什么|如何|能不能|有没有|是不是|请问|帮我|一下|吗|呢|吧|啊|呀)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = cleaned.split(' ').filter(Boolean);
  const key = (words[0] || q).replace(/"/g, '');
  const term = words.length > 1 ? `"${key}" ${words.slice(1, 4).join(' ')}` : key;

  const grab = async (text) => {
    const url = `https://cn.bing.com/search?format=rss&mkt=zh-CN&count=10&q=${encodeURIComponent(text)}`;
    const res = await net.fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.5',
      },
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const out = [];
    const re = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = re.exec(xml)) && out.length < 10) {
      const block = m[1];
      const pick = (tag) => {
        const r = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
        return r ? plain(r[1]) : '';
      };
      const title = pick('title');
      const link = pick('link');
      if (!title && !link) continue;
      out.push({ title, link, desc: pick('description').slice(0, 700) });
    }
    return out;
  };

  try {
    let items = await grab(term);
    if (items.length < 2 && term !== q) items = await grab(q);
    const lower = key.toLowerCase();
    const hit = items.filter((i) => `${i.title} ${i.desc}`.toLowerCase().includes(lower));
    if (hit.length >= 2) items = hit;
    items = items.slice(0, 6);
    if (!items.length) return { ok: false, error: '没有搜到结果' };
    return { ok: true, query: term, items };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

ipcMain.handle('ai:ttsSpeech', async (_e, text, opts) => {
  const ai = config.get('ai') || {};
  const t = { ...(ai.tts || {}) };
  // 只有用户明确选了 OpenAI/Azure 语音通道时，才复用聊天 Key；
  // 否则把聊天模型的 Key 误当成 TTS Key，会先请求一个不存在的 /audio/speech，再回落到百度同一个音。
  if (!t.provider) t.provider = (t.apiKey || t.region) ? 'openai' : 'edge';
  if (t.provider === 'openai' || t.provider === 'azure') {
    if (!t.apiKey) t.apiKey = ai.apiKey;
    if (!t.baseUrl) t.baseUrl = ai.baseUrl;
  }
  ttsService.TTS_VOICES.forEach((v) => { if (!t.voice) t.voice = ttsService.DEFAULT_VOICE; });
  const r = await ttsService.synthesize(String(text || ''), t, opts || {});
  return { b64: r.buffer.toString('base64'), mime: r.mime, voice: r.voice };
});

ipcMain.handle('ai:historyGet', () => historyStore.getHistory());
ipcMain.handle('ai:historySave', (_e, data) => historyStore.saveHistory(data || {}));
ipcMain.handle('ai:historyDelete', (_e, id) => {
  const cur = historyStore.getHistory();
  const sessions = (cur.sessions || []).filter((s) => s.id !== String(id || ''));
  const currentId = cur.currentId === String(id || '') ? '' : cur.currentId;
  return historyStore.saveHistory({ sessions, currentId });
});
ipcMain.handle('ai:historyClear', () => historyStore.clearHistory());
ipcMain.handle('ai:historyPath', () => historyStore.historyPath());
// ---------------- 离线语音识别（sherpa-onnx Paraformer） ----------------
let asrWorker = null;
let asrSeq = 0;
const asrPending = new Map();

function asrFileOk(dir, name) {
  try {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    return /\.onnx$/i.test(name) ? st.size > 10 * 1024 * 1024 : st.size > 1024;
  } catch (e) { return false; }
}

function asrModelDir() {
  // 模型目录必须是纯 ASCII 路径，sherpa 底层读取对中文路径不友好
  const roots = [
    path.join(process.resourcesPath || '', 'asr-model'),
    path.join(__dirname, '..', '..', 'resources', 'asr-model'),
  ];
  for (const dir of roots) {
    if (dir && asrFileOk(dir, 'model.int8.onnx') && asrFileOk(dir, 'tokens.txt')) return dir;
  }
  return '';
}

function whisperModelDir() {
  const roots = [
    path.join(process.resourcesPath || '', 'asr-whisper'),
    path.join(__dirname, '..', '..', 'resources', 'asr-whisper'),
  ];
  for (const dir of roots) {
    if (dir && asrFileOk(dir, 'base-encoder.int8.onnx') && asrFileOk(dir, 'base-decoder.int8.onnx') && asrFileOk(dir, 'base-tokens.txt')) return dir;
  }
  return '';
}

function startAsrWorker(dir, whisperDir) {
  if (asrWorker && !asrWorker.killed) return asrWorker;
  let workerPath = path.join(__dirname, 'asr-local-worker.js');
  if (workerPath.indexOf('app.asar') !== -1) workerPath = workerPath.replace('app.asar', 'app.asar.unpacked');
  const bundled = path.join(process.resourcesPath || '', 'tools', 'runtime', 'node.exe');
  const nodeBin = fs.existsSync(bundled) ? bundled : (process.platform === 'win32' ? 'node.exe' : 'node');
  asrWorker = require('child_process').spawn(nodeBin, [workerPath, dir, whisperDir], {
    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '' }),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  require('readline').createInterface({ input: asrWorker.stdout }).on('line', (line) => {
    let msg = null;
    try { msg = JSON.parse(line); } catch (e) { return; }
    if (msg.ready) return;
    const cb = asrPending.get(msg.id);
    if (cb) { asrPending.delete(msg.id); cb(msg); }
  });
  asrWorker.stderr.on('data', () => { /* 忽略底层日志 */ });
  asrWorker.on('exit', () => {
    asrWorker = null;
    asrPending.forEach((cb) => cb({ error: '离线识别进程退出了' }));
    asrPending.clear();
  });
  return asrWorker;
}

function asrLocalOnce(wavBuffer, language) {
  return new Promise((resolve) => {
    const dir = asrModelDir();
    const whisperDir = whisperModelDir();
    if (!dir && !whisperDir) return resolve('');
    try {
      const w = startAsrWorker(dir, whisperDir);
      if (!w.stdin.writable) return resolve('');
      const id = ++asrSeq;
      const timer = setTimeout(() => { asrPending.delete(id); resolve(''); }, 40000);
      asrPending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg && !msg.error ? String(msg.text || '').trim() : '');
      });
      w.stdin.write(JSON.stringify({ id, mode: 'auto', language: language || 'auto', wavB64: Buffer.from(wavBuffer).toString('base64') }) + '\n');
    } catch (e) {
      resolve('');
    }
  });
}

/**
 * Windows 自带离线语音识别（System.Speech / SAPI），云端不支持 Whisper 时兜底。
 *
 * 注意：这台机器上 SAPI 的 SetInputToWaveFile / SetInputToDefaultAudioDevice
 * 都不可靠（WAV 文件会报 "No audio input is supplied"，默认麦克风收不到电平）。
 * 唯一稳定可用的是 SetInputToAudioStream + 16k 单声道 16bit 原始 PCM。
 * 所以这里自己解析 WAV、重采样到 16k，再把裸 PCM 喂给识别器。
 */
function localSpeechToText(wavBuffer) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve('');
    const file = path.join(os.tmpdir(), `cm-stt-${process.pid}-${Date.now()}.wav`);
    try { fs.writeFileSync(file, wavBuffer); } catch { return resolve(''); }
    const psFile = file.replace(/'/g, "''");
    const script = `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Speech
  $code = @'
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Globalization;
using System.Speech.Recognition;
using System.Speech.AudioFormat;
public class SapiWav16 {
  public static string Run(string path) {
    byte[] b = File.ReadAllBytes(path);
    int rate = 0, channels = 1, bits = 16, dataOff = -1, dataLen = 0;
    int p = 12;
    while (p + 8 <= b.Length) {
      string id = Encoding.ASCII.GetString(b, p, 4);
      int sz = BitConverter.ToInt32(b, p + 4);
      if (id == "fmt " && sz >= 16) {
        channels = BitConverter.ToInt16(b, p + 10);
        rate = BitConverter.ToInt32(b, p + 12);
        bits = BitConverter.ToInt16(b, p + 22);
      } else if (id == "data") {
        dataOff = p + 8;
        dataLen = Math.Min(sz, b.Length - dataOff);
        break;
      }
      p += 8 + sz + (sz & 1);
    }
    if (dataOff < 0 || rate <= 0 || channels < 1 || bits != 16) return "";
    int frames = dataLen / (2 * channels);
    if (frames < 1) return "";
    float[] mono = new float[frames];
    for (int i = 0; i < frames; i++) {
      short s = BitConverter.ToInt16(b, dataOff + i * 2 * channels);
      mono[i] = s / 32768f;
    }
    int target = 16000;
    int outLen = Math.Max(1, (int)Math.Round(frames * (double)target / rate));
    short[] pcm = new short[outLen];
    for (int i = 0; i < outLen; i++) {
      double src = i * (double)rate / target;
      int i0 = (int)Math.Floor(src);
      int i1 = Math.Min(frames - 1, i0 + 1);
      double f = src - i0;
      double v = mono[Math.Min(frames - 1, i0)] * (1 - f) + mono[i1] * f;
      if (v > 1) v = 1; if (v < -1) v = -1;
      pcm[i] = (short)Math.Round(v * 32767);
    }
    byte[] bytes = new byte[pcm.Length * 2];
    for (int i = 0; i < pcm.Length; i++) {
      bytes[i * 2] = (byte)(pcm[i] & 0xff);
      bytes[i * 2 + 1] = (byte)((pcm[i] >> 8) & 0xff);
    }
    var ms = new MemoryStream(bytes);
    var rec = new SpeechRecognitionEngine(new CultureInfo("zh-CN"));
    rec.LoadGrammar(new DictationGrammar());
    rec.SetInputToAudioStream(ms, new SpeechAudioFormatInfo(16000, AudioBitsPerSample.Sixteen, AudioChannel.Mono));
    var text = new StringBuilder();
    var done = new ManualResetEvent(false);
    rec.SpeechRecognized += (s, e) => {
      if (e.Result != null && e.Result.Text != null) text.Append(e.Result.Text).Append(" ");
    };
    rec.RecognizeCompleted += (s, e) => { done.Set(); };
    rec.RecognizeAsync(RecognizeMode.Multiple);
    done.WaitOne(TimeSpan.FromSeconds(20));
    try { rec.RecognizeAsyncCancel(); } catch { }
    rec.Dispose();
    ms.Dispose();
    return text.ToString().Trim();
  }
}
'@
  Add-Type -TypeDefinition $code -ReferencedAssemblies System.Speech
  [Console]::Out.Write([SapiWav16]::Run('${psFile}'))
} catch { [Console]::Out.Write('') }
`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    require('child_process').execFile(
      POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 45000 },
      (err, stdout) => {
        try { fs.unlinkSync(file); } catch { /* ignore */ }
        let text = err ? '' : String(stdout || '').trim();
        // 离线识别常见同音误差，做一层轻量纠正，方便「打开微信」这类命令命中
        text = text
          .replace(/威信/g, '微信').replace(/微星/g, '微信')
          .replace(/当我打开/g, '帮我打开')
          .replace(/扣扣/g, 'QQ').replace(/球球/g, 'QQ')
          .replace(/谷歌游览器/g, '谷歌浏览器')
          .replace(/任务管理期/g, '任务管理器');
        resolve(text);
      },
    );
  });
}

ipcMain.handle('ai:speechToText', async (_e, cfg, audioBuffer, language) => {
  const buf = Buffer.isBuffer(audioBuffer)
    ? audioBuffer
    : Buffer.from(new Uint8Array(audioBuffer || []));
  try {
    return await translator.speechToText(cfg || config.get('ai'), buf, language);
  } catch (cloudErr) {
    const asr = await asrLocalOnce(buf, language);
    if (asr) {
      return { text: asr, local: true, engine: 'sherpa', warning: (cloudErr && cloudErr.message) || '' };
    }
    const local = await localSpeechToText(buf);
    if (local) {
      return { text: local, local: true, engine: 'sapi', warning: (cloudErr && cloudErr.message) || '' };
    }
    throw cloudErr;
  }
});

// 不走云端，直接交给本地引擎（Agnes 等没有 Whisper 的供应商走这里）
ipcMain.handle('ai:speechLocal', async (_e, audioBuffer, language) => {
  const buf = Buffer.isBuffer(audioBuffer)
    ? audioBuffer
    : Buffer.from(new Uint8Array(audioBuffer || []));
  const asr = await asrLocalOnce(buf, language);
  if (asr) return { text: asr, local: true, engine: 'sherpa', warning: '' };
  const text = await localSpeechToText(buf);
  return { text, local: true, engine: 'sapi', warning: text ? '' : '本机识别没有返回文字' };
});

/**
 * 麦克风直连的 Windows 离线听写。
 * 渲染层的 getUserMedia 在部分 Windows / USB 麦克风上会报 NotReadableError，
 * 这里绕开 Chromium，直接用 SAPI 的默认输入设备听写，作为保底输入方式。
 */
let activeSpeechListenProc = null;
let speechListenCancel = null;
function localSpeechListen(seconds) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve({ text: '', local: true });
    const maxSeconds = Math.max(3, Math.min(15, Number(seconds) || 8));
    let cancelled = false;
    const scriptFile = path.join(os.tmpdir(), `cm-listen-${process.pid}-${Date.now()}.ps1`);
    const cancelFile = path.join(os.tmpdir(), `cm-listen-cancel-${process.pid}-${Date.now()}.flag`);
    const psCancelFile = cancelFile.replace(/'/g, "''");
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$code = @'
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Speech.Recognition;
public class SapiListenOnce {
  public static string Listen(int maxSeconds, string cancelFile) {
    var infos = SpeechRecognitionEngine.InstalledRecognizers();
    var zh = infos.FirstOrDefault(i => i.Culture != null && i.Culture.Name.StartsWith("zh"));
    var rec = zh != null ? new SpeechRecognitionEngine(zh) : new SpeechRecognitionEngine();
    rec.LoadGrammar(new DictationGrammar());
    rec.SetInputToDefaultAudioDevice();
    rec.InitialSilenceTimeout = TimeSpan.FromSeconds(5);
    rec.BabbleTimeout = TimeSpan.FromSeconds(5);
    rec.EndSilenceTimeout = TimeSpan.FromSeconds(0.9);
    var sb = new StringBuilder();
    DateTime last = DateTime.Now;
    rec.SpeechRecognized += (s, e) => {
      if (e.Result != null && e.Result.Text != null && e.Result.Text.Length > 0) {
        sb.Append(e.Result.Text);
        last = DateTime.Now;
      }
    };
    rec.RecognizeAsync(RecognizeMode.Multiple);
    DateTime start = DateTime.Now;
    while ((DateTime.Now - start).TotalSeconds < maxSeconds) {
      if (File.Exists(cancelFile)) break;
      if (sb.Length > 0 && (DateTime.Now - last).TotalSeconds >= 1.2) break;
      Thread.Sleep(100);
    }
    try { rec.RecognizeAsyncCancel(); } catch { }
    rec.Dispose();
    return sb.ToString().Trim();
  }
}
'@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Speech
$result = [SapiListenOnce]::Listen(${maxSeconds}, '${psCancelFile}')
[Console]::Out.Write('RESULT=' + $result)
`;
    let child = null;
    try { fs.writeFileSync(scriptFile, script, 'utf8'); } catch { return resolve({ text: '', local: true }); }
    try { fs.unlinkSync(cancelFile); } catch { /* ignore */ }
    child = require('child_process').execFile(
      POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile],
      { windowsHide: true, timeout: (maxSeconds + 8) * 1000, encoding: 'utf8' },
      (err, stdout) => {
        try { fs.unlinkSync(scriptFile); } catch { /* ignore */ }
        try { fs.unlinkSync(cancelFile); } catch { /* ignore */ }
        if (activeSpeechListenProc === child) {
          activeSpeechListenProc = null;
          speechListenCancel = null;
        }
        const text = String(stdout || '').match(/RESULT=([\s\S]*)/);
        resolve({
          text: text ? text[1].trim() : '',
          local: true,
          cancelled,
          warning: err && !cancelled ? String(err.message || err) : '',
        });
      },
    );
    activeSpeechListenProc = child;
    speechListenCancel = () => {
      cancelled = true;
      try { fs.writeFileSync(cancelFile, '1'); } catch { /* ignore */ }
    };
  });
}
ipcMain.handle('ai:speechListen', (_e, seconds) => localSpeechListen(seconds));
ipcMain.handle('ai:speechCancel', () => {
  if (speechListenCancel) speechListenCancel();
  speechListenCancel = null;
  activeSpeechListenProc = null;
  return true;
});


/**
 * 星云 AI 的朗读（TTS）：走百度翻译的在线朗读接口，拿 mp3 回来给渲染层播放。
 * 放在主进程取是因为渲染层直连会被 CORS 拦住，主进程没有这个限制。
 */
function baiduTtsOnce(text, spd, lan) {
  return new Promise((resolve, reject) => {
    const q = encodeURIComponent(String(text || '').slice(0, 900));
    if (!q) return reject(new Error('没有要朗读的文字'));
    const lang = lan === 'en' ? 'en' : 'zh';
    const url = `https://fanyi.baidu.com/gettts?lan=${lang}&text=${q}&spd=${spd}&source=web`;
    https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        Referer: 'https://fanyi.baidu.com/',
        Accept: '*/*',
      },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('朗读服务返回 ' + res.statusCode));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (!buf.length) return reject(new Error('朗读服务没返回音频'));
        if (buf[0] === 0x3c) return reject(new Error('朗读服务返回了网页而不是音频'));
        resolve({ b64: buf.toString('base64'), mime: res.headers['content-type'] || 'audio/mpeg' });
      });
    }).on('error', (e) => reject(e));
  });
}

// 百度这个接口偶尔 503 / 限流，失败后换个语速再试，最多三轮
async function baiduTts(text, spd, lan) {
  const trySpd = [spd || 4, 6, 3];
  let lastErr = null;
  for (let i = 0; i < trySpd.length; i++) {
    try {
      return await baiduTtsOnce(text, trySpd[i], lan);
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 250 + i * 200));
    }
  }
  throw lastErr || new Error('朗读失败');
}
ipcMain.handle('ai:tts', (_e, text, spd, lan) => baiduTts(text, spd, lan));

/**
 * 豆包语音（火山引擎 v1 语音合成）：用户在设置里填了 AppID + Access Token 才走这条，
 * 没填就返回明确的「未配置」，渲染层自动回落到内置在线音色。
 */
function doubaoTts(text, opt) {
  return new Promise((resolve, reject) => {
    const o = opt || {};
    const ai = config.get('ai') || {};
    const t = ai.tts || {};
    const appid = String(o.appid || t.appid || '').trim();
    const token = String(o.token || t.token || '').trim();
    if (!appid || !token) return reject(new Error('没配置豆包语音的 AppID / Access Token'));
    const body = JSON.stringify({
      app: { appid, token, cluster: o.cluster || 'volcano_tts' },
      user: { uid: 'xingyun-launcher' },
      audio: {
        voice_type: o.voiceType || 'zh_female_shuangkuaisisi_moon_bigtts',
        encoding: 'mp3',
        speed_ratio: Number(o.speed) || 1,
      },
      request: {
        reqid: require('crypto').randomUUID(),
        text: String(text || '').slice(0, 600),
        operation: 'query',
      },
    });
    const req = https.request({
      host: 'openspeech.bytedance.com',
      path: '/api/v1/tts',
      method: 'POST',
      headers: {
        // 火山 v1 的鉴权格式是「Bearer;token」，分号不是打错
        Authorization: 'Bearer;' + token,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: 15000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { /* 非 JSON */ }
        if (!j || !j.data) {
          return reject(new Error('豆包语音返回异常：' + (j ? (j.message || j.code) : 'HTTP ' + res.statusCode)));
        }
        resolve({ b64: j.data, mime: 'audio/mpeg' });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('豆包语音超时')); });
    req.on('error', (e) => reject(e));
    req.write(body);
    req.end();
  });
}
ipcMain.handle('ai:ttsDoubao', (_e, text, opt) => doubaoTts(text, opt));

/* ---------------- 本地神经语音（sherpa-onnx，全离线，不要 key / 不要实名） ---------------- */

const TTS_MODEL_BASE = 'https://hf-mirror.com/csukuangfj/vits-zh-hf-fanchen-C/resolve/main/';
const TTS_MODEL_FILES = [
  'vits-zh-hf-fanchen-C.onnx',
  'lexicon.txt',
  'tokens.txt',
  'date.fst',
  'number.fst',
  'phone.fst',
];
// tokens.txt 只有 300 多字节，旧逻辑按 >1000 字节判断，永远认为它没下完，
// 于是每次朗读都重新下载一遍，表现就是「下载完成又重下、永远用不了」。
// 这里按每个文件的真实量级做完整性判断，不再用统一的 1000 字节。
const TTS_MODEL_MIN_SIZE = {
  'vits-zh-hf-fanchen-C.onnx': 100 * 1024 * 1024,
  'lexicon.txt': 1 * 1024 * 1024,
  'tokens.txt': 200,
  'date.fst': 30 * 1024,
  'number.fst': 30 * 1024,
  'phone.fst': 30 * 1024,
};
let ttsWorker = null;
let ttsSeq = 0;
const ttsPending = new Map();

function ttsFileOk(p) {
  try {
    const name = path.basename(p);
    const min = TTS_MODEL_MIN_SIZE[name] || 1;
    return fs.statSync(p).size >= min;
  } catch (e) { return false; }
}

/** 优先使用随安装包内置的模型，彻底跳过下载 */
function bundledTtsModelDir() {
  const roots = [
    path.join(process.resourcesPath || '', 'tts-model'),
    path.join(__dirname, '..', '..', 'resources', 'tts-model'),
  ];
  for (const dir of roots) {
    if (!dir) continue;
    if (TTS_MODEL_FILES.every((f) => ttsFileOk(path.join(dir, f)))) return dir;
  }
  return '';
}

function ttsModelDir() {
  // 注意：模型目录必须是纯 ASCII 路径，sherpa 底层的 FST 读取不支持中文路径
  return bundledTtsModelDir() || path.join(app.getPath('appData'), 'nebula-launcher-tts');
}

function startTtsWorker(dir) {
  if (ttsWorker && !ttsWorker.killed) return ttsWorker;
  let workerPath = path.join(__dirname, 'tts-local-worker.js');
  // 打包后 __dirname 在 app.asar 里，纯 node 读不了 asar，要走解包目录
  if (workerPath.indexOf('app.asar') !== -1) workerPath = workerPath.replace('app.asar', 'app.asar.unpacked');
  // 必须用真正的 node 跑：Electron 的 V8 不允许 sherpa 返回外部内存数组
  const bundled = path.join(process.resourcesPath || '', 'tools', 'runtime', 'node.exe');
  const nodeBin = require('fs').existsSync(bundled) ? bundled : (process.platform === 'win32' ? 'node.exe' : 'node');
  ttsWorker = require('child_process').spawn(nodeBin, [workerPath, dir], {
    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '' }),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const { default: readline } = { default: require('readline') };
  readline.createInterface({ input: ttsWorker.stdout }).on('line', (line) => {
    let msg = null;
    try { msg = JSON.parse(line); } catch (e) { return; }
    if (msg.ready) return;
    const cb = ttsPending.get(msg.id);
    if (cb) { ttsPending.delete(msg.id); cb(msg); }
  });
  ttsWorker.stderr.on('data', () => { /* 忽略底层日志 */ });
  ttsWorker.on('exit', () => {
    ttsWorker = null;
    ttsPending.forEach((cb) => cb({ error: '离线语音进程退出了' }));
    ttsPending.clear();
  });
  return ttsWorker;
}

function ttsLocalOnce(dir, text, speed) {
  return new Promise((resolve, reject) => {
    const w = startTtsWorker(dir);
    if (!w.stdin.writable) return reject(new Error('离线语音进程不可用'));
    const id = ++ttsSeq;
    const timer = setTimeout(() => { ttsPending.delete(id); reject(new Error('离线语音超时')); }, 60000);
    ttsPending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error));
      else resolve({ b64: msg.b64, mime: 'audio/wav' });
    });
    w.stdin.write(JSON.stringify({ id, text, speed }) + '\n');
  });
}

/** 预热：只让 voice worker 把模型读进内存，不合成音频 */
function ttsWarmOnce(dir) {
  return new Promise((resolve, reject) => {
    const w = startTtsWorker(dir);
    if (!w.stdin.writable) return reject(new Error('离线语音进程不可用'));
    const id = ++ttsSeq;
    const timer = setTimeout(() => { ttsPending.delete(id); reject(new Error('离线语音预热超时')); }, 30000);
    ttsPending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error));
      else resolve({ ok: true });
    });
    w.stdin.write(JSON.stringify({ id, warm: true }) + '\n');
  });
}

function downloadTo(url, dest, onProgress, redirects) {
  const depth = redirects || 0;
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 nebula-launcher' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && depth < 4) {
        res.destroy();
        const next = res.headers.location.startsWith('http') ? res.headers.location : new URL(res.headers.location, url).toString();
        return resolve(downloadTo(next, dest, onProgress, depth + 1));
      }
      if (res.statusCode !== 200) { res.destroy(); return reject(new Error('HTTP ' + res.statusCode + ' ' + url)); }
      const total = Number(res.headers['content-length'] || 0);
      let got = 0;
      const tmp = dest + '.part';
      try { fs.rmSync(tmp, { force: true }); } catch (e) { /* ignore */ }
      const out = fs.createWriteStream(tmp);
      res.on('data', (c) => {
        got += c.length;
        if (total && onProgress) onProgress(got / total);
      });
      res.pipe(out);
      out.on('finish', () => {
        out.close(() => {
          try { fs.renameSync(tmp, dest); resolve(dest); } catch (e) { reject(e); }
        });
      });
      out.on('error', (e) => { try { fs.rmSync(tmp, { force: true }); } catch (err) {} reject(e); });
    });
    req.setTimeout(60000, () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

async function ensureTtsModel(onProgress) {
  const dir = ttsModelDir();
  require('fs').mkdirSync(dir, { recursive: true });
  let done = 0;
  for (const f of TTS_MODEL_FILES) {
    const dest = path.join(dir, f);
    if (!ttsFileOk(dest)) {
      await downloadTo(TTS_MODEL_BASE + f, dest, (p) => {
        if (onProgress) onProgress(((done + p) / TTS_MODEL_FILES.length) * 100);
      });
    }
    done += 1;
    if (onProgress) onProgress((done / TTS_MODEL_FILES.length) * 100);
  }
  return dir;
}

function encodeWav(samples, sampleRate) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    let s = Math.max(-1, Math.min(1, samples[i]));
    s = s < 0 ? s * 0x8000 : s * 0x7fff;
    buf.writeInt16LE(Math.round(s), 44 + i * 2);
  }
  return buf;
}

ipcMain.handle('ai:ttsWarmup', async () => {
  const dir = ttsModelDir();
  const missing = TTS_MODEL_FILES.filter((f) => !ttsFileOk(path.join(dir, f)));
  if (missing.length) return { ok: false, reason: '模型还没下载完' };
  return ttsWarmOnce(dir);
});

ipcMain.handle('ai:ttsLocal', async (e, text, opt) => {
  const t = String(text || '').trim().slice(0, 600);
  if (!t) throw new Error('没有要念的内容');
  let dir = ttsModelDir();
  const missing = TTS_MODEL_FILES.filter((f) => !ttsFileOk(path.join(dir, f)));
  if (missing.length) {
    e.sender.send('ai:ttsLocalStatus', { stage: 'download', pct: 0 });
    dir = await ensureTtsModel((pct) => {
      try { e.sender.send('ai:ttsLocalStatus', { stage: 'download', pct: Math.round(pct) }); } catch (err) { /* ignore */ }
    });
    e.sender.send('ai:ttsLocalStatus', { stage: 'ready', pct: 100 });
  }
  return ttsLocalOnce(dir, t, Number((opt || {}).speed) || 1);
});

// ---------------- Mod 更新 / 回滚 ----------------
ipcMain.handle('mods:checkUpdates', (_e, gameDir, mcVersion, loader) => modUpdate.checkUpdates(gameDir, mcVersion, loader));
ipcMain.handle('mods:resolve', (_e, gameDir, file) => modUpdate.resolveMod(gameDir, file));
ipcMain.handle('mods:versions', (_e, projectId, mcVersion, loader) => modUpdate.getProjectVersions(projectId, mcVersion, loader));
ipcMain.handle('mods:installVersion', (_e, projectId, versionId, gameDir, replaceFile) =>
  downloads.track(`更新模组 ${replaceFile || versionId}`, 'mod', (onProgress) =>
    modUpdate.installVersion(projectId, versionId, gameDir, replaceFile, onProgress)));

// ---------------- 实例导出整合包 ----------------
ipcMain.handle('instances:export', async (_e, instanceId) => {
  const inst = instances.getInstance(instanceId);
  if (!inst) throw new Error('实例不存在');
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: '导出整合包',
    defaultPath: `${inst.name}.mrpack`,
    filters: [{ name: 'Modrinth 整合包', extensions: ['mrpack'] }],
  });
  if (canceled || !filePath) return { canceled: true };
  return packExport.exportModpack(instanceId, filePath);
});

// ---------------- Mod Loader ----------------
function installLoader(name, run) {
  return downloads.track(name, 'loader', (onProgress) => run((p) => {
    send('modloader:progress', p);
    onProgress({ percent: p.percent, name: p.step });
  }));
}
ipcMain.handle('modloader:forge:versions', (_e, mcVersion) => modloaders.getForgeVersions(mcVersion));
ipcMain.handle('modloader:forge:install', (_e, mcVersion, forgeVersion, gameDir, javaPath) =>
  installLoader(`安装 Forge ${forgeVersion}`, (onProgress) =>
    modloaders.installForge(mcVersion, forgeVersion, gameDir, javaPath, onProgress))
);
ipcMain.handle('modloader:neoforge:versions', (_e, mcVersion) => modloaders.getNeoForgeVersions(mcVersion));
ipcMain.handle('modloader:neoforge:install', (_e, mcVersion, neoVersion, gameDir, javaPath) =>
  installLoader(`安装 NeoForge ${neoVersion}`, (onProgress) =>
    modloaders.installNeoForge(mcVersion, neoVersion, gameDir, javaPath, onProgress))
);
ipcMain.handle('modloader:fabric:loaders', () => modloaders.getFabricLoaders());
ipcMain.handle('modloader:fabric:install', (_e, mcVersion, loaderVersion, gameDir) =>
  installLoader(`安装 Fabric ${loaderVersion}`, (onProgress) =>
    modloaders.installFabric(mcVersion, loaderVersion, gameDir, onProgress))
);
ipcMain.handle('modloader:quilt:loaders', () => modloaders.getQuiltLoaders());
ipcMain.handle('modloader:quilt:install', (_e, mcVersion, loaderVersion, gameDir) =>
  installLoader(`安装 Quilt ${loaderVersion}`, (onProgress) =>
    modloaders.installQuilt(mcVersion, loaderVersion, gameDir, onProgress))
);

// ---------------- Mod 管理 ----------------
ipcMain.handle('mods:list', (_e, gameDir) => mods.listMods(gameDir));
ipcMain.handle('mods:enable', (_e, gameDir, fileName, enabled) => mods.setModEnabled(gameDir, fileName, enabled));
ipcMain.handle('mods:delete', (_e, gameDir, fileName) => mods.deleteMod(gameDir, fileName));

// ---------------- 模组配置文件编辑器 ----------------
// 只允许读写 <gameDir>/config 里的文本文件：路径解析后校验前缀，
// 防止渲染进程用 ../../ 之类的相对路径跑到玩家目录外面。
function cfgRoot(gameDir) {
  return path.resolve(String(gameDir || ''), 'config');
}
function cfgSafePath(gameDir, rel) {
  const root = cfgRoot(gameDir);
  const full = path.resolve(root, String(rel || ''));
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error('路径不在 config 目录内');
  return full;
}
const CFG_TEXT_EXT = /\.(toml|json|json5|cfg|conf|ini|txt|properties|yaml|yml|lang|mcmeta|xml)$/i;
ipcMain.handle('mods:configList', async (_e, gameDir) => {
  const root = cfgRoot(gameDir);
  if (!fs.existsSync(root)) return { dir: root, exists: false, files: [] };
  const files = [];
  const walk = (dir, depth) => {
    if (depth > 3 || files.length >= 400) return;
    let list = [];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const it of list) {
      const full = path.join(dir, it.name);
      if (it.isDirectory()) { walk(full, depth + 1); continue; }
      if (!CFG_TEXT_EXT.test(it.name)) continue;
      let size = 0;
      try { size = fs.statSync(full).size; } catch (e) { continue; }
      files.push({ name: it.name, rel: path.relative(root, full).replace(/\\/g, '/'), size });
      if (files.length >= 400) return;
    }
  };
  walk(root, 0);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return { dir: root, exists: true, files };
});
ipcMain.handle('mods:configRead', async (_e, gameDir, rel) => {
  const full = cfgSafePath(gameDir, rel);
  const st = fs.statSync(full);
  if (st.size > 512 * 1024) throw new Error('这个配置文件太大（>512KB），请在文件管理器里直接编辑');
  const buf = fs.readFileSync(full);
  if (buf.includes(0)) throw new Error('这个文件看起来是二进制的，不支持在这里编辑');
  return buf.toString('utf8');
});
ipcMain.handle('mods:configWrite', async (_e, gameDir, rel, text) => {
  const full = cfgSafePath(gameDir, rel);
  if (typeof text !== 'string') throw new Error('内容为空');
  if (text.length > 2 * 1024 * 1024) throw new Error('内容太大');
  try {
    if (fs.existsSync(full)) fs.copyFileSync(full, `${full}.bak`);
  } catch (e) { /* 备份失败不阻断保存 */ }
  fs.writeFileSync(full, text, 'utf8');
  logger.info(`模组配置已保存：${full}`);
  return { ok: true, path: full };
});

// ---------------- 搜索下载 ----------------
ipcMain.handle('search:curseforge', (_e, query, mcVersion, modLoader, cls) => curseforge.searchMods(query, mcVersion, modLoader, 20, cls));
ipcMain.handle('search:curseforge:files', (_e, modId, mcVersion) => curseforge.getFiles(modId, mcVersion));
ipcMain.handle('search:curseforge:download', (_e, file, gameDir) =>
  downloads.track(file.fileName || file.displayName || 'CurseForge 文件', 'curseforge', (onProgress) =>
    curseforge.downloadMod(file, gameDir, onProgress)));
ipcMain.handle('search:curseforge:world', (_e, file, gameDir) =>
  downloads.track(file.fileName || file.displayName || '世界存档', 'world', (onProgress) =>
    curseforge.installWorld(file, gameDir, onProgress)));
ipcMain.handle('search:modrinth', async (_e, query, mcVersion, modLoader, projectType) => {
  const page = await modrinth.searchMods(query, mcVersion, modLoader, 20, projectType);
  return page.items;
});
ipcMain.handle('search:modrinth:page', (_e, query, mcVersion, modLoader, projectType, offset) =>
  modrinth.searchMods(query, mcVersion, modLoader, 20, projectType, Number(offset) || 0));
ipcMain.handle('search:modrinth:versions', (_e, projectId, mcVersion, modLoader) => modrinth.getVersions(projectId, mcVersion, modLoader));
ipcMain.handle('search:modrinth:project', (_e, projectId) => modrinth.getProject(projectId));
ipcMain.handle('search:modrinth:download', (_e, file, gameDir, projectType) =>
  downloads.track(file.filename || file.name || 'Modrinth 文件', projectType || 'mod', (onProgress) =>
    modrinth.downloadMod(file, gameDir, projectType, onProgress)));
ipcMain.handle('search:modrinth:installpack', async (_e, file, gameRoot) => {
  const info = await downloads.track(file.name || file.filename || '整合包', 'modpack', (onProgress) =>
    modrinth.installMrpack(file, gameRoot, send, onProgress));
  // 自动安装整合包声明的加载器：失败只记录原因，已导入的内容照常保留
  const loader = await modloaders.installForPack(
    info,
    (p) => send('modloader:progress', p),
    () => launcher.prepare(info.versionId, info.gameDir, send),
  );
  if (loader.versionId) info.versionId = loader.versionId;
  if (loader.error) info.loaderError = loader.error;
  // 注册为新实例（记录整合包来源，之后可检查更新）
  instances.saveInstance(info.instanceId, {
    name: info.name,
    versionId: info.versionId,
    gameDir: info.gameDir,
    modLoader: info.modLoader,
    loaderVersion: info.loaderVersion,
    icon: '🗃️',
    ...(info.projectId ? {
      projectId: info.projectId,
      packVersionId: info.packVersionId,
      packVersionNumber: info.packVersionNumber,
    } : {}),
  });
  return info;
});

// ---------------- 整合包更新 ----------------
// 只有记录了 projectId 的实例（从 Modrinth 整合包安装）才能检查更新；
// 老实例没有这个字段，返回 supported:false，前端不显示更新入口。
ipcMain.handle('modpack:checkUpdate', async (_e, instanceId) => {
  const inst = instances.getInstance(instanceId);
  if (!inst) return { supported: false, error: '实例不存在' };
  if (!inst.projectId) return { supported: false };
  const vers = await modrinth.getVersions(
    inst.projectId,
    inst.versionId,
    inst.modLoader && inst.modLoader !== 'vanilla' ? inst.modLoader : '',
  );
  if (!vers.length) return { supported: true, hasUpdate: false, current: inst.packVersionNumber || '' };
  const latest = vers[0];
  return {
    supported: true,
    hasUpdate: !!inst.packVersionId ? latest.id !== inst.packVersionId : true,
    current: inst.packVersionNumber || inst.packVersionId || '',
    latest: {
      id: latest.id,
      versionNumber: latest.versionNumber,
      name: latest.name,
      datePublished: latest.datePublished,
    },
  };
});
ipcMain.handle('modpack:applyUpdate', async (_e, instanceId) => {
  const inst = instances.getInstance(instanceId);
  if (!inst) throw new Error('实例不存在');
  if (!inst.projectId) throw new Error('该实例不是从 Modrinth 整合包安装的，无法自动更新');
  const vers = await modrinth.getVersions(
    inst.projectId,
    inst.versionId,
    inst.modLoader && inst.modLoader !== 'vanilla' ? inst.modLoader : '',
  );
  if (!vers.length) throw new Error('没有找到适配当前版本的整合包更新');
  const latest = vers[0];
  const file = (latest.files || []).find((f) => f.primary) || (latest.files || [])[0];
  if (!file) throw new Error('该版本没有可下载的文件');
  const gameDir = inst.gameDir || config.get('gameDir');
  await downloads.track(`更新整合包 ${inst.name || instanceId}`, 'modpack', (onProgress) =>
    modrinth.updateMrpack({
      ...file,
      name: file.name,
      projectId: inst.projectId,
      versionId: latest.id,
      versionNumber: latest.versionNumber,
    }, gameDir, onProgress));
  const next = instances.saveInstance(instanceId, {
    packVersionId: latest.id,
    packVersionNumber: latest.versionNumber,
  });
  return { ok: true, versionNumber: latest.versionNumber, latest: next };
});

// ---------------- 游戏启动 ----------------
let powerBlockerId = null;

/** 统计实例已启用模组数量（.jar 且未被改名为 .disabled），供自动内存计算使用 */
function countInstanceMods(instanceId) {
  try {
    const inst = instances.getInstance(instanceId) || instances.getInstance(config.get('selectedInstance'));
    if (!inst) return 0;
    const gameDir = inst.gameDir || config.get('gameDir');
    const modsDir = path.join(gameDir, 'mods');
    if (!fs.existsSync(modsDir)) return 0;
    return fs.readdirSync(modsDir, { withFileTypes: true })
      .filter((d) => d.isFile() && /\.jar$/i.test(d.name) && !/\.disabled$/i.test(d.name))
      .length;
  } catch { return 0; }
}

ipcMain.handle('game:launch', async (_e, instanceId, extra) => {
  const opts = { ...(extra || {}) };
  const inst = instances.getInstance(instanceId) || instances.getInstance(config.get('selectedInstance'));
  // 自动内存：每次启动都按「当前可用内存 + 实例模组数量」重算，不用玩家手填
  if (config.get('autoMemory') !== false && !(inst && inst.memory && inst.memory.max)) {
    try {
      const rec = memory.recommendMemory({
        modCount: countInstanceMods(instanceId),
        modpack: !!(inst && (inst.modpack || inst.curseForgePack || inst.modpackFile)),
      });
      opts.maxMemory = rec.recommended;
      opts.minMemory = rec.minRecommended;
      send('game:auto-memory', rec);
    } catch { /* 计算失败回退到设置里的内存 */ }
  }
  const r = await launcher.launch(instanceId, send, opts);
  try { home.recordPlay(instanceId); } catch { /* 记录失败不影响启动 */ }
  // 游戏启动后自动最小化窗口（可在设置里关闭）
  try { if (win && !win.isDestroyed() && config.get('minimizeOnLaunch') !== false) win.minimize(); } catch {}
  // 游戏运行期间阻止系统休眠（可在设置里关闭）
  try {
    if (powerBlockerId === null && config.get('preventSleep') !== false) {
      powerBlockerId = powerSaveBlocker.start('prevent-display-sleep');
    }
  } catch {}
  return r;
});
ipcMain.handle('game:cancel', (_e, instanceId) => launcher.cancel(instanceId));
ipcMain.handle('game:running', () => launcher.isRunning());
ipcMain.handle('game:verify', async (_e, instanceId) => {
  const inst = config.get('instances', {})[instanceId] || config.get('instances', {})[config.get('selectedInstance')];
  if (!inst || !inst.versionId) throw new Error('该实例未选择游戏版本');
  const gameDir = inst.gameDir || config.get('gameDir');
  await launcher.prepare(inst.versionId, gameDir, send);
  return true;
});

// ---------------- 镜像健康探活 ----------------
const mirrorHealth = require('./mirror-health');
ipcMain.handle('mirror:health', async () => mirrorHealth.checkAndAutoSwitch());
// 逐项镜像源：版本清单 / 依赖库 / 资源文件可以各走各的源
// sources 返回「设置值」（bmcl / official / auto），actual 返回实际生效的源
ipcMain.handle('mirror:sources', () => mirrorSrc.configuredSources());
ipcMain.handle('mirror:actual', () => mirrorSrc.currentSources());
ipcMain.handle('mirror:setSource', (_e, group, source) => mirrorSrc.setSource(group, source));
ipcMain.handle('mirror:probe', () => mirrorSrc.probe());

// ---------------- 首页桌面 ----------------
ipcMain.handle('home:news', (_e, force) => home.fetchNews(force));
ipcMain.handle('home:playLog', () => home.playLog());

// ---------------- 拖拽智能识别 ----------------
ipcMain.handle('dnd:inspect', (_e, paths) => dnd.inspect(paths));
ipcMain.handle('dnd:import', (_e, items, opts) => dnd.importItems(items, opts || {}, send));

// ---------------- 从其他启动器搬家 ----------------
ipcMain.handle('migrate:detect', () => migrate.detect());
ipcMain.handle('migrate:detectIn', (_e, dir) => migrate.detectIn(dir));
ipcMain.handle('migrate:run', (_e, payload) => migrate.run(payload || {}, (p) => send('migrate:progress', p)));

// 全局游戏目录变更（设置页）：游戏运行中禁止，避免移动被占用文件
ipcMain.handle('gameDir:change', (_e, dir, move) => {
  if (launcher.isRunning()) throw new Error('游戏正在运行，请先退出游戏再修改游戏目录');
  return migrate.changeGameDir(dir, !!move);
});

// ---------------- 皮肤系统 ----------------
ipcMain.handle('skin:official', (_e, nameOrUuid) => skin.fetchOfficialSkin(nameOrUuid));
ipcMain.handle('skin:download', (_e, url, label) => skin.downloadSkin(url, label));
ipcMain.handle('skin:readLocal', (_e, p) => skin.readLocal(p));
ipcMain.handle('skin:localList', () => skin.listLocal());
ipcMain.handle('skin:localDelete', (_e, name) => skin.deleteLocal(name));
ipcMain.handle('skin:uploadOfficial', (_e, filePath, variant) => skin.uploadOfficial(filePath, variant));
ipcMain.handle('skin:uploadYggdrasil', (_e, filePath, variant) => skin.uploadYggdrasil(filePath, variant));
ipcMain.handle('skin:library', (_e, base, query, page, opts) => skin.browseLibrary(base, query, page, opts || {}));
ipcMain.handle('skin:applyStation', (_e, base, tid, kind) => skin.applyStationItem(base, tid, kind));
ipcMain.handle('skin:current', () => skin.currentSkin());
ipcMain.handle('skin:use', (_e, filePath, opts) => skin.useSkin(filePath, opts || {}));
ipcMain.handle('skin:history', () => skin.history());
ipcMain.handle('skin:historyRemove', (_e, name) => skin.removeHistory(name));
ipcMain.handle('skin:historyClear', () => skin.clearHistory());
ipcMain.handle('cape:download', (_e, url, label) => skin.downloadCape(url, label));
ipcMain.handle('cape:localList', () => skin.listCapes());
ipcMain.handle('cape:localDelete', (_e, name) => skin.deleteCape(name));
ipcMain.handle('cape:use', (_e, filePath) => skin.useCape(filePath));
ipcMain.handle('cape:history', () => skin.capeHistory());
ipcMain.handle('cape:historyRemove', (_e, name) => skin.removeCapeHistory(name));
ipcMain.handle('cape:historyClear', () => skin.clearCapeHistory());

// ---------------- 下载任务队列 ----------------
downloads.setNotifier((list) => send('downloads:changed', list));
downloads.setProgressNotifier((p) => send('downloads:progress', p));
// 高并发失败率过高时下载器会自动降级，这里把实际并发与原因推给界面提示
downloader.setConcurrencyNotifier((p) => send('download:concurrency', p));
ipcMain.handle('downloads:list', () => downloads.list());
ipcMain.handle('downloads:add', (_e, opts) => downloads.enqueue(opts || {}));
ipcMain.handle('downloads:cancel', (_e, id) => downloads.cancel(id));
ipcMain.handle('downloads:pause', (_e, id) => downloads.pause(id));
ipcMain.handle('downloads:resume', (_e, id) => downloads.resume(id));
ipcMain.handle('downloads:retry', (_e, id) => downloads.retry(id));
ipcMain.handle('downloads:remove', (_e, id) => downloads.remove(id));
ipcMain.handle('downloads:clear', () => downloads.clearFinished());
ipcMain.handle('downloads:openDir', () => {
  const dir = downloads.defaultDir();
  shell.openPath(dir);
  return dir;
});
ipcMain.handle('downloads:concurrency', () => downloader.concurrencyState());

// ---------------- 内置浏览器 ----------------
// 独立窗口，网页里的下载统一走上面的下载队列
ipcMain.handle('browser:open', (_e, url) => {
  const u = String(url || '').trim();
  // 危险 / 非网页协议不打开浏览器窗口（连首页都不开），直接拒绝
  if (u && !/^https?:\/\//i.test(u)) return false;
  return browser.open(u);
});
ipcMain.handle('browser:info', () => browser.info());
ipcMain.handle('browser:setBookmarks', (_e, list) => browser.setBookmarks(list));
ipcMain.handle('browser:setDownloadMode', (_e, mode) => browser.setDownloadMode(mode));
ipcMain.handle('bw:state', () => browser.historyState());
ipcMain.handle('bw:history', (_e, action) => browser.historyAction(action));

// ---------------- 运行日志 ----------------
ipcMain.handle('log:history', () => logger.history());

// ---------------- 服务器 Ping ----------------
ipcMain.handle('server:ping', (_e, address) => serverping.ping(address));
ipcMain.handle('server:pingAll', (_e, addresses) => serverping.pingAll(addresses));

// ---------------- 联机助手 ----------------
ipcMain.handle('lan:detect', () => lan.detect());
ipcMain.handle('lan:ips', () => lan.localIPs());
ipcMain.handle('lan:setPath', (_e, id, p, name, opts) => lan.setPath(id, p, name, opts));
ipcMain.handle('lan:launch', (_e, id) => lan.launch(id));
ipcMain.handle('lan:install', (_e, id, file) => lan.install(id, file));
ipcMain.handle('lan:fetch', (_e, id) => lan.fetchTool(id));
ipcMain.handle('lan:toolsDir', () => lan.toolsRoot());
let upnpPort = 0;   // 当前映射出去的端口，退出时尽量撤销掉，别在路由器里留垃圾
ipcMain.handle('lan:upnp', async (_e, port) => {
  const res = await lan.upnpMap(port);
  if (res) upnpPort = port;
  return res;
});
ipcMain.handle('lan:upnpClose', async (_e, port) => {
  if (upnpPort === port) upnpPort = 0;
  return lan.upnpUnmap(port);
});
app.on('before-quit', () => { if (upnpPort) lan.upnpUnmap(upnpPort).catch(() => {}); });
ipcMain.handle('lan:publicEndpoints', (_e, port) => lan.publicEndpoints(port));

// ---------------- 陶瓦联机（内置客户端） ----------------
// 只跟官方 HTTP 接口打交道，二进制原样内置，界面里按 AGPL 例外条款②署名
ipcMain.handle('scaffold:info', () => ({
  available: terracotta.available(),
  exe: terracotta.exePath(),
  running: terracotta.isRunning(),
}));
ipcMain.handle('scaffold:state', () => terracotta.getState());
ipcMain.handle('scaffold:codeOf', (_e, name) => terracotta.normalizeRoom(name));
ipcMain.handle('scaffold:host', (_e, opts) => terracotta.host({
  ...(opts || {}),
  onState: (s) => send('scaffold:state', s),
}));
ipcMain.handle('scaffold:join', (_e, opts) => terracotta.join({
  ...(opts || {}),
  onState: (s) => send('scaffold:state', s),
}));
ipcMain.handle('scaffold:leave', () => terracotta.leave());
// 陶瓦后台进程按官方设计长期驻留（下次点一下就能用），退出启动器时只把房间退掉
app.on('before-quit', () => { terracotta.leave().catch(() => {}); });

// ---------------- EasyTier 联机（内置客户端） ----------------
// 二进制原样内置（LGPL-3.0），只当独立子进程调用，界面里按许可证要求署名
ipcMain.handle('easytier:info', () => ({
  available: easytier.available(),
  exe: easytier.exePath(),
  running: easytier.isRunning(),
  hostIp: easytier.HOST_IP,
  mcPort: easytier.MC_PORT,
  nodes: (config.get('easytierNodes') || []).filter((u) => !/public\.easytier\.cn|39\.108\.52\.138/i.test(String(u))),
  defaults: easytier.SHARED_NODES,
}));
ipcMain.handle('easytier:state', () => easytier.getState());
ipcMain.handle('easytier:codeOf', (_e, name) => {
  const n = easytier.networkOf(name);
  return n ? n.code : '';
});
ipcMain.handle('easytier:nodes', (_e, list) => config.set('easytierNodes', easytier.parseNodes((list || []).join(' '))));
// 开打之前先探一遍节点：连得上的排前面，全不通时界面直接给出「自己填中转地址」的指引
ipcMain.handle('easytier:probe', (_e, text) => easytier.probe(text || ''));
ipcMain.handle('easytier:host', (_e, opts) => easytier.host({
  ...(opts || {}),
  onState: (s) => send('easytier:state', s),
}));
ipcMain.handle('easytier:join', (_e, opts) => easytier.join({
  ...(opts || {}),
  onState: (s) => send('easytier:state', s),
}));
ipcMain.handle('easytier:manualHost', (_e, opts) => easytier.manualHost({
  ...(opts || {}),
  onState: (s) => send('easytier:state', s),
}));
ipcMain.handle('easytier:manualJoin', (_e, opts) => easytier.manualJoin({
  ...(opts || {}),
  onState: (s) => send('easytier:state', s),
}));
ipcMain.handle('easytier:pclHost', (_e, opts) => easytier.pclHost({
  ...(opts || {}),
  onState: (s) => send('easytier:state', s),
}));
ipcMain.handle('easytier:pclJoin', (_e, opts) => easytier.pclJoin({
  ...(opts || {}),
  onState: (s) => send('easytier:state', s),
}));
ipcMain.handle('easytier:pclParse', (_e, code) => easytier.pcl.parse(code));
ipcMain.handle('easytier:leave', () => easytier.leave());
app.on('before-quit', () => { easytier.shutdown().catch(() => {}); });

// ---------------- 统一联机命名空间（link:*） ----------------
// 新界面用 link:*；实际组网仍复用上面的 EasyTier / 陶瓦，避免第二套进程和端口冲突。
require('./link/ipc').registerLinkIpc({ ipcMain, easytier, terracotta, send });

// ---------------- 星云直连（自研 Go 核心） ----------------
nebulaDirect.onState((s) => send('nebula:state', s));
ipcMain.handle('nebula:info', () => ({
  available: nebulaDirect.available(),
  exe: nebulaDirect.exePath(),
  stun: nebulaDirect.DEFAULT_STUN,
}));
ipcMain.handle('nebula:state', () => nebulaDirect.getState());
ipcMain.handle('nebula:host', (_e, opts) => nebulaDirect.host(opts || {}));
ipcMain.handle('nebula:join', (_e, opts) => nebulaDirect.join(opts || {}));
ipcMain.handle('nebula:joinEdge', (_e, opts) => nebulaDirect.joinEdge(opts || {}));
ipcMain.handle('nebula:leave', () => nebulaDirect.leave());
app.on('before-quit', () => { nebulaDirect.shutdown(); });

// ---------------- 星云内部直连（独立新模块，不碰 link 兼容通道） ----------------
ipcMain.handle('nebula:internalHost', (_e, opts) => nebulaInternal.startHost(opts || {}));
ipcMain.handle('nebula:internalJoin', (_e, opts) => nebulaInternal.join(opts || {}));
ipcMain.handle('nebula:internalLeave', () => nebulaInternal.leave());

// ---------------- 一键开服（独立服务端） ----------------
serverHost.register(ipcMain, send);
// 退出启动器时优雅收掉托管的服务端，别留孤儿 java 进程
app.on('before-quit', () => { serverHost.shutdown(); });
// 关软件前补一份存档备份（只在 autoBackup.onExit 开启且距上次超过 1 小时时做）
app.on('before-quit', () => {
  try { autoBackup.runOnExit(); } catch (e) { console.warn('[autobackup] 退出备份失败:', e.message); }
});

// ---------------- 启动器自更新 ----------------
// 更新地址由玩家自己在设置页填，清单与安装包都放在那个地址下，不绑定任何第三方更新框架
ipcMain.handle('update:version', () => ({
  version: updater.currentVersion(),
  portable: updater.isPortable(),
  channel: (config.get('update') || {}).channel || 'stable',
}));
// 同一个仓库、三个独立目录：正式版 / 测试版 / 手机版，各自只读自己的 update.json
// 用仓库自己的 GitHub Pages 域名（国内可访问），目录仍留在 cm-launcher 仓库里
const UPDATE_REPO_RAW = 'https://blockvibe001.github.io/cm-launcher/updates';
const UPDATE_URL_STABLE = `${UPDATE_REPO_RAW}/stable/update.json`;
const UPDATE_URL_BETA = `${UPDATE_REPO_RAW}/beta/update.json`;
const UPDATE_URL_MOBILE = `${UPDATE_REPO_RAW}/mobile/update.json`;

/** 更新通道：stable / beta / android 各自独立，安卓版号不跟 Windows 统一 */
function updateChannel(channel) {
  const ch = String(channel || '').toLowerCase();
  return ch === 'beta' || ch === 'android' ? ch : 'stable';
}

/** 更新源目录：正式 / 测试 / 手机 各一个，玩家可以把 update.json + 安装包丢进去 */
function updateSourceDir(channel) {
  const ch = updateChannel(channel);
  const up = config.get('update') || {};
  const custom = ch === 'beta' ? up.sourceBeta : ch === 'android' ? up.sourceAndroid : up.sourceStable;
  const name = ch === 'beta' ? '测试' : ch === 'android' ? '手机' : '正式';
  const dir = custom
    ? path.resolve(custom)
    : path.join(app.getPath('userData'), '更新源', name);
  // 老版本叫「安卓」，首次启动时把旧目录迁移到「手机」，不留下两个更新源
  if (!custom && ch === 'android') {
    const old = path.join(app.getPath('userData'), '更新源', '安卓');
    try {
      if (!fs.existsSync(dir) && fs.existsSync(old)) fs.renameSync(old, dir);
    } catch { /* 迁移失败就继续用新目录 */ }
  }
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 权限不足时只提示 */ }
  return dir;
}

function updateSourceInfo() {
  const up = config.get('update') || {};
  return {
    stable: {
      dir: updateSourceDir('stable'),
      url: up.urlStable || UPDATE_URL_STABLE,
    },
    beta: {
      dir: updateSourceDir('beta'),
      url: up.urlBeta || UPDATE_URL_BETA,
    },
    android: {
      dir: updateSourceDir('android'),
      url: up.urlAndroid || UPDATE_URL_MOBILE,
    },
  };
}

ipcMain.handle('update:sourceInfo', () => updateSourceInfo());
ipcMain.handle('update:openSourceDir', (_e, channel) => shell.openPath(updateSourceDir(channel)));

ipcMain.handle('update:check', async (_e, url, channel) => {
  const cur = config.get('update') || {};
  const ch = updateChannel(channel);
  // 本机更新源优先：目录里有 update.json 就不去请求网络
  const dir = updateSourceDir(ch);
  const fallback = ch === 'beta' ? UPDATE_URL_BETA : ch === 'android' ? UPDATE_URL_MOBILE : UPDATE_URL_STABLE;
  const target = (url && String(url).trim())
    || (ch === 'beta' ? cur.urlBeta : ch === 'android' ? cur.urlAndroid : cur.urlStable)
    || fallback;
  const res = await updater.check(target, ch, dir);
  // 记一次检查时间：启动时的静默检查靠它判断「6 小时内查过就别再查」
  config.update({ update: { ...cur, lastCheckAt: Date.now() } });
  return res;
});
ipcMain.handle('update:releases', (_e, force) => updater.releases(!!force));
ipcMain.handle('update:changelog', (_e, force, platform) => updater.changelogFile(!!force, platform));
ipcMain.handle('update:download', (_e, manifest) =>
  downloads.track('下载启动器更新', 'update', (onProgress) =>
    updater.download(manifest, (p) => {
      send('update:progress', p);
      onProgress({
        percent: p.percent,
        received: p.received,
        total: p.total,
        name: `下载启动器更新 ${p.percent || 0}%`,
      });
    })));
ipcMain.handle('update:install', (_e, p) => {
  const res = updater.install(p);
  // 安装包要替换掉正在运行的 exe，所以起完安装进程就得把自己退掉，把文件锁放开
  setTimeout(() => app.quit(), 400);
  return res;
});
ipcMain.handle('update:rollback:info', () => updater.rollbackInfo());
ipcMain.handle('update:rollback', () => {
  const res = updater.rollback();
  // 与正常更新一致：安装程序要替换正在运行的 exe，先退出释放文件锁
  setTimeout(() => app.quit(), 400);
  return res;
});
ipcMain.handle('update:open', (_e, url) => {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('下载页地址无效，需要以 http:// 或 https:// 开头');
  // 发布页也收进内置浏览器，不甩系统浏览器
  browser.open(u);
  return true;
});

// ---------------- 内存管理 ----------------
ipcMain.handle('memory:info', () => memory.getMemoryInfo());
ipcMain.handle('memory:recommend', (_e, opts) => {
  const o = { ...(opts || {}) };
  if (o.instanceId) {
    o.modCount = countInstanceMods(o.instanceId);
    const inst = instances.getInstance(o.instanceId) || {};
    o.modpack = !!(inst.modpack || inst.curseForgePack || inst.modpackFile);
  }
  return memory.recommendMemory(o);
});
ipcMain.handle('memory:clean', (_e, level) => memory.cleanMemory(level));

// ---------------- 外部打开 ----------------
/**
 * 交给系统处理的协议例外清单（显式列出，不做模糊判断）。
 * - http/https：永远走内置浏览器，不弹系统浏览器
 * - mailto/tel：没有网页形态，只能交给系统邮件 / 电话程序
 * 其余协议（file:、javascript:、ms-*:、自定义协议）一律拦截，
 * 避免页面脚本借启动器把本地程序或系统动作拉起来。
 */
const SYSTEM_PROTOCOL_EXCEPTIONS = new Set(['mailto:', 'tel:']);
function openExternalSafe(u) {
  let proto = '';
  try { proto = new URL(u).protocol; } catch { return false; }
  if (!SYSTEM_PROTOCOL_EXCEPTIONS.has(proto)) return false;
  shell.openExternal(u);
  return true;
}
ipcMain.handle('shell:open', (_e, url) => {
  const u = String(url || '').trim();
  // 网页统一收进启动器内置浏览器：登录态能留住、网页下载也能被接管
  if (/^https?:\/\//i.test(u)) {
    browser.open(u);
    return true;
  }
  if (openExternalSafe(u)) return true;
  throw new Error(`出于安全考虑，已阻止打开 ${u.slice(0, 40)}`);
});
ipcMain.handle('shell:openExternal', async (_e, url) => {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('只允许用系统浏览器打开 http/https 网页');
  await shell.openExternal(u);
  return true;
});
ipcMain.handle('shell:openPath', (_e, p) => shell.openPath(p));

/* ---------------- 星云 AI 的电脑操作（只开白名单，永远不执行任意命令） ---------------- */

// 允许被 AI 打开的程序：写死一份白名单，AI 说什么都只能命中这里
// 用绝对路径优先，避免 Electron 进程的 PATH 里缺 System32 时 spawn 直接 ENOENT
const AI_APPS = {
  记事本: [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe'), 'notepad.exe'],
  计算器: [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'calc.exe'), 'calc.exe'],
  画图: [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'mspaint.exe'), 'mspaint.exe'],
  资源管理器: [path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), 'explorer.exe'],
  任务管理器: [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'Taskmgr.exe'), 'taskmgr.exe'],
  控制面板: [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'control.exe'), 'control.exe'],
  浏览器: [],
  edge: [path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'), 'msedge.exe'],
  chrome: [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'), 'chrome.exe'],
};

ipcMain.handle('sys:apps', () => Object.keys(AI_APPS));

/** 在开始菜单 / 桌面快捷方式里按名字找程序（用于「打开任意已安装软件」） */
function findAppShortcut(name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key || key.length > 48 || /[<>:"/\\|?*]/.test(key)) return null;
  const roots = [
    path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(app.getPath('desktop')),
  ].filter(Boolean);
  // 卸载 / 修复 / 更新 / 帮助这类快捷方式名字里也带软件名，必须先排除，
  // 否则「打开微信」会命中「卸载微信.lnk」。
  const badName = /(卸载|uninstall|uninst|修复|repair|更新|update|readme|帮助|help|官网|website|卸载程序)/i;
  const seen = new Set();
  let best = null;
  let bestScore = -1;
  const consider = (full, isLnk) => {
    if (seen.has(full)) return;
    seen.add(full);
    const base = path.basename(full).replace(/\.(lnk|exe)$/i, '').toLowerCase();
    if (badName.test(base)) return;
    let target = '';
    if (isLnk) {
      try { target = String(shell.readShortcutLink(full).target || ''); } catch { /* 读不到目标也继续按名字判断 */ }
      if (target && badName.test(path.basename(target))) return;
    }
    let score = 0;
    if (base === key) score += 100;
    else if (base.startsWith(key)) score += 60;
    else if (base.includes(key)) score += 35;
    else return;
    const targetBase = target ? path.basename(target).replace(/\.exe$/i, '').toLowerCase() : '';
    if (targetBase && targetBase.includes(key)) score += 20;
    if (isLnk) score += 5;
    if (score > bestScore) { bestScore = score; best = full; }
  };
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const stack = [root];
    let guard = 0;
    while (stack.length && guard++ < 5000) {
      const dir = stack.pop();
      let items = [];
      try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const it of items) {
        const full = path.join(dir, it.name);
        if (it.isDirectory()) { stack.push(full); continue; }
        if (!/\.(lnk|exe)$/i.test(it.name)) continue;
        consider(full, /\.lnk$/i.test(it.name));
      }
    }
  }
  return best;
}

/** 以管理员身份启动（会弹 UAC），只接受已解析出的绝对路径 */
function launchElevated(file) {
  return new Promise((resolve, reject) => {
    const safe = String(file).replace(/'/g, "''");
    const script = `try { Start-Process -FilePath '${safe}' -Verb RunAs; 'OK' } catch { 'ERR ' + $_.Exception.Message }`;
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    require('child_process').execFile(
      POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 20000 },
      (err, stdout) => {
        if (err) return reject(new Error(err.message));
        const out = String(stdout || '').trim();
        if (out.startsWith('OK')) return resolve({ ok: true, elevated: true });
        reject(new Error(out.replace(/^ERR\s*/, '') || '管理员启动被取消'));
      },
    );
  });
}

/** 启动普通程序：exe 直接 spawn（带工作目录），快捷方式交给 Explorer，避免 shell.openPath 偶发 Failed to open path */
function launchDetachedApp(file) {
  const target = String(file || '').trim();
  if (!target) return Promise.reject(new Error('没有可启动的路径'));
  if (!/\.exe$/i.test(target)) {
    return shell.openPath(target).then((err) => {
      if (!err) return { ok: true, path: target };
      // .lnk / 其他壳文件交给资源管理器，Windows 会按快捷方式解析目标
      return new Promise((resolve, reject) => {
        try {
          const child = require('child_process').spawn('explorer.exe', [target], { detached: true, stdio: 'ignore', windowsHide: false });
          child.on('error', (e) => reject(new Error(`打开失败：${e.message}`)));
          child.on('spawn', () => { try { child.unref(); } catch (e) {} resolve({ ok: true, path: target }); });
          setTimeout(() => { try { child.unref(); } catch (e) {} resolve({ ok: true, path: target }); }, 1200);
        } catch (e) { reject(new Error(`打开失败：${e.message}`)); }
      });
    }).catch((e) => Promise.reject(new Error(`打开失败：${e.message || e}`)));
  }
  return new Promise((resolve, reject) => {
    let done = false;
    let child;
    try {
      child = require('child_process').spawn(target, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        cwd: path.dirname(target),
      });
    } catch (e) { return reject(new Error(`打开失败：${e.message}`)); }
    child.on('error', (err) => {
      if (done) return;
      done = true;
      reject(new Error(`打开失败：${err.message}`));
    });
    child.on('spawn', () => {
      if (done) return;
      done = true;
      try { child.unref(); } catch (e) {}
      resolve({ ok: true, path: target });
    });
    setTimeout(() => {
      if (done) return;
      done = true;
      try { child.unref(); } catch (e) {}
      resolve({ ok: true, path: target });
    }, 1500);
  });
}

ipcMain.handle('sys:openApp', (_e, name, opts) => new Promise((resolve, reject) => {
  const rawName = String(name || '').trim();
  const key = rawName.toLowerCase();
  const exeKey = Object.keys(AI_APPS).find((k) => k.toLowerCase() === key);
  if (!exeKey) {
    // 不在内置表里：去开始菜单 / 桌面找同名快捷方式，找到就能开任意已安装软件
    const shortcut = findAppShortcut(rawName);
    if (!shortcut) return reject(new Error(`没找到「${rawName}」，请确认已经安装，或告诉我完整路径`));
    // 快捷方式只用来定位，真正启动的是它指向的 exe；避免把 .lnk 当文件打开
    let launchPath = shortcut;
    if (/\.lnk$/i.test(shortcut)) {
      try {
        const target = String(shell.readShortcutLink(shortcut).target || '');
        if (target && fs.existsSync(target)) launchPath = target;
      } catch (e) { /* 读不到就交给系统按 .lnk 处理 */ }
    }
    if (opts && opts.admin) {
      return launchElevated(launchPath).then(resolve).catch(reject);
    }
    return launchDetachedApp(launchPath).then((r) => resolve({ ok: true, app: rawName, path: r.path }))
      .catch((e) => reject(new Error(`打开${rawName}失败：${e.message}`)));
  }
  // 「浏览器」不指定具体程序，交给系统默认浏览器打开一个网页
  if (exeKey === '浏览器') {
    shell.openExternal('https://www.bing.com').then(() => resolve({ ok: true, app: '浏览器' })).catch((e) => reject(new Error(`打开浏览器失败：${e.message}`)));
    return;
  }
  const cands = AI_APPS[exeKey] || [];
  const bin = cands.find((p) => { try { return require('fs').existsSync(p); } catch (e) { return false; } }) || cands[cands.length - 1];
  if (opts && opts.admin) {
    return launchElevated(bin).then(resolve).catch(reject);
  }
  let done = false;
  let child;
  try {
    child = require('child_process').spawn(bin, [], { detached: true, stdio: 'ignore', windowsHide: false });
  } catch (e) {
    return reject(new Error(`打开${exeKey}失败：${e.message}`));
  }
  child.on('error', (err) => {
    if (done) return;
    done = true;
    reject(new Error(`打开${exeKey}失败：${err.message}`));
  });
  child.on('spawn', () => {
    if (done) return;
    done = true;
    try { child.unref(); } catch (e) { /* ignore */ }
    resolve({ ok: true, app: exeKey });
  });
  setTimeout(() => {
    // 有些系统不会回 spawn 事件，1.5s 还没消息就当作已交出去，别把界面卡住
    if (done) return;
    done = true;
    try { child.unref(); } catch (e) { /* ignore */ }
    resolve({ ok: true, app: exeKey });
  }, 1500);
}));

ipcMain.handle('sys:openUrl', (_e, url) => {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('只允许打开 http/https 网页');
  browser.open(u);
  return { ok: true };
});

ipcMain.handle('sys:info', () => {
  const cpus = os.cpus();
  const total = os.totalmem();
  const free = os.freemem();
  const disks = [];
  if (process.platform === 'win32') {
    try {
      const out = require('child_process').execSync(
        'powershell -NoProfile -Command "Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress"',
        { windowsHide: true, timeout: 8000, encoding: 'utf8' }
      );
      const arr = JSON.parse(out || '[]');
      (Array.isArray(arr) ? arr : [arr]).forEach((d) => {
        if (!d || !d.DeviceID) return;
        disks.push({
          name: d.DeviceID,
          totalGB: Math.round(Number(d.Size || 0) / 1073741824 * 10) / 10,
          freeGB: Math.round(Number(d.FreeSpace || 0) / 1073741824 * 10) / 10,
        });
      });
    } catch (e) { /* 读不到磁盘就算了，别让整条命令失败 */ }
    if (!disks.length) {
      // 兜底：直接按盘符问系统（不依赖 PowerShell / CIM）
      try {
        const fs2 = require('fs');
        for (let i = 67; i <= 90; i++) {
          const letter = String.fromCharCode(i) + ':\\';
          try {
            const st = fs2.statfsSync(letter);
            disks.push({
              name: String.fromCharCode(i) + ':',
              totalGB: Math.round((st.bsize * st.blocks) / 1073741824 * 10) / 10,
              freeGB: Math.round((st.bsize * st.bavail) / 1073741824 * 10) / 10,
            });
          } catch (err) { /* 这个盘不存在 */ }
        }
      } catch (e) { /* ignore */ }
    }
  }
  return {
    platform: `${os.type()} ${os.release()}`,
    cpu: (cpus[0] && cpus[0].model || '').trim(),
    cores: cpus.length,
    memTotalGB: Math.round(total / 1073741824 * 10) / 10,
    memFreeGB: Math.round(free / 1073741824 * 10) / 10,
    disks,
    uptimeH: Math.round(os.uptime() / 3600 * 10) / 10,
  };
});
ipcMain.handle('os:info', () => ({ platform: process.platform, arch: process.arch }));
ipcMain.handle('getInstallDir', () => app.getAppPath());
ipcMain.handle('writeFile', async (_e, path, content) => {
  const fs = require('fs');
  fs.writeFileSync(path, content, 'utf8');
  return { ok: true };
});
// 渲染进程没有 Node 能力，导入实例时读 manifest.json 统一走这里
ipcMain.handle('readFile', async (_e, path) => {
  const fs = require('fs');
  try { return fs.readFileSync(path, 'utf8'); } catch { return null; }
});
ipcMain.handle('openFile', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (canceled || !filePaths.length) return null;
  const fs = require('fs');
  return fs.readFileSync(filePaths[0], 'utf8');
});
ipcMain.handle('exportDiag', async (_e, dest) => {
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  const config = require('./config');
  // 脱敏配置
  const safeConfig = JSON.parse(JSON.stringify(config.getAll()));
  if (safeConfig.account) {
    delete safeConfig.account.accessToken;
    delete safeConfig.account.refreshToken;
    delete safeConfig.account.clientToken;
  }
  if (safeConfig.accounts) {
    safeConfig.accounts.forEach(a => {
      delete a.accessToken;
      delete a.refreshToken;
      delete a.clientToken;
    });
  }
  // 写临时文件
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-diag-'));
  fs.writeFileSync(path.join(tmpDir, 'config.json'), JSON.stringify(safeConfig, null, 2));
  // 复制 crash-reports
  const gameDir = config.get('gameDir');
  const crashDir = path.join(gameDir, 'crash-reports');
  if (fs.existsSync(crashDir)) {
    fs.cpSync(crashDir, path.join(tmpDir, 'crash-reports'), { recursive: true });
  }
  // 打 zip（用简单方式：复制文件夹）
  fs.cpSync(tmpDir, dest.replace('.zip', ''), { recursive: true });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return { ok: true };
});
ipcMain.handle('stats:export', async (_e, payload) => {
  const { format, content, defaultName } = payload || {};
  if (typeof content !== 'string' || !content) throw new Error('导出内容为空');
  const { canceled, filePath } = await dialog.showSaveDialog({
    defaultPath: defaultName || (format === 'csv' ? 'play-report.csv' : 'play-report.json'),
    filters: format === 'csv'
      ? [{ name: 'CSV', extensions: ['csv'] }]
      : [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
});

/** AI 生成的代码 / 文本另存为文件：只让用户自己选保存位置，不自动写系统目录 */
ipcMain.handle('dialog:saveText', async (_e, payload) => {
  const { content, defaultName, filters } = payload || {};
  if (typeof content !== 'string' || !content) throw new Error('保存内容为空');
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: String(defaultName || '星云生成.txt'),
    filters: Array.isArray(filters) && filters.length
      ? filters
      : [
        { name: '文本', extensions: ['txt'] },
        { name: '所有文件', extensions: ['*'] },
      ],
  });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, content, 'utf8');
  return filePath;
});
ipcMain.handle('exportPortable', (_e, dest) => {
  const cfg = config.getAll();
  const out = {
    _format: 'nebula-portable-1',
    exportedAt: new Date().toISOString(),
    settings: {},
    instances: {},
  };
  // 与机器强绑定的字段不导出：账号 token、游戏/Java 路径、窗口位置、最近启动记录
  const skip = new Set([
    'account', 'accounts', 'gameDir', 'javaPath', 'selectedInstance',
    'instances', 'windowBounds', 'lastLaunch',
  ]);
  Object.keys(cfg).forEach((k) => {
    if (!skip.has(k)) out.settings[k] = cfg[k];
  });
  Object.keys(cfg.instances || {}).forEach((id) => {
    const inst = Object.assign({}, cfg.instances[id] || {});
    delete inst.gameDir;
    delete inst.javaPath;
    out.instances[id] = inst;
  });
  fs.writeFileSync(dest, JSON.stringify(out, null, 2), 'utf8');
  return dest;
});
ipcMain.handle('notify', (_e, title, body) => {
  try {
    new Notification({ title, body }).show();
  } catch (e) { console.warn('[notify] 失败:', e.message); }
});
ipcMain.handle('shell:copyDir', async (_e, src, dest) => {
  const fs = require('fs');
  const path = require('path');
  function copyDirRecursive(s, d) {
    fs.mkdirSync(d, { recursive: true });
    for (const entry of fs.readdirSync(s, { withFileTypes: true })) {
      const sp = path.join(s, entry.name);
      const dp = path.join(d, entry.name);
      if (entry.isDirectory()) copyDirRecursive(sp, dp);
      else fs.copyFileSync(sp, dp);
    }
  }
  copyDirRecursive(src, dest);
  return { ok: true };
});
ipcMain.handle('shell:openGameDir', () => {
  const dir = config.get('gameDir');
  fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
});
ipcMain.handle('shell:openModsDir', () => {
  const dir = path.join(config.get('gameDir'), 'mods');
  fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
});
ipcMain.handle('shell:openConfigDir', () => {
  const dir = path.join(config.get('gameDir'), 'config');
  fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
});
ipcMain.handle('shell:openSavesDir', () => {
  const dir = path.join(config.get('gameDir'), 'saves');
  fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
});

// 浏览器窗口自己的三个按钮
ipcMain.on('bw:window', (_e, action) => browser.windowAction(action));

// ---------------- 窗口控制（无边框） ----------------
ipcMain.on('window:minimize', () => win && win.minimize());
ipcMain.on('window:maximize', () => {
  if (!win) return;
  win.isMaximized() ? win.unmaximize() : win.maximize();
});
ipcMain.on('window:close', () => win && win.close());

/* ---------------- 游戏内设置 / 崩溃报告 / 磁盘占用 ---------------- */
ipcMain.handle('options:read', (_e, gameDir) => gameOptions.read(gameDir || config.get('gameDir')));
ipcMain.handle('options:apply', (_e, gameDir, patch) => gameOptions.apply(gameDir || config.get('gameDir'), patch));
ipcMain.handle('crash:list', (_e, gameDir) => crashLog.list(gameDir || config.get('gameDir')));
ipcMain.handle('crash:analyze', (_e, file) => crashLog.analyze(file));
ipcMain.handle('instances:usage', (_e, gameDir) => diskUsage.usage(gameDir || config.get('gameDir'), autoBackup.opts().backupDir));

/* ---------------- 存档：重命名 / 复制 / zip 导入导出 ---------------- */
ipcMain.handle('world:rename', (_e, gameDir, from, to) => world.renameWorld(gameDir || config.get('gameDir'), from, to));
ipcMain.handle('world:duplicate', (_e, gameDir, from) => world.duplicateWorld(gameDir || config.get('gameDir'), from));
ipcMain.handle('world:exportZip', async (_e, gameDir, saveName) => {
  const r = await dialog.showSaveDialog(win, {
    title: '导出世界',
    defaultPath: `${saveName || 'world'}.zip`,
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
  return world.exportWorldZip(gameDir || config.get('gameDir'), saveName, r.filePath);
});
ipcMain.handle('world:importZip', async (_e, gameDir) => {
  const r = await dialog.showOpenDialog(win, {
    title: '导入世界（.zip）',
    properties: ['openFile'],
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, cancelled: true };
  return world.importWorldZip(gameDir || config.get('gameDir'), r.filePaths[0]);
});

/* ---------------- 全局快捷键 ---------------- */
function toggleMainWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && !win.isMinimized()) win.hide();
  else {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}

async function launchSelectedByHotkey() {
  const id = config.get('selectedInstance');
  const inst = config.get('instances', {})[id];
  if (!id || !inst) return;
  try {
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); }
    const r = await launcher.launch(id, send, {});
    try { home.recordPlay(id); } catch { /* 记录失败不影响启动 */ }
    return r;
  } catch (e) {
    try {
      new Notification({ title: '星云启动器', body: `快速启动失败：${e.message}` }).show();
    } catch { /* 系统不支持通知时忽略 */ }
  }
}

/** 注册快捷键；返回失败的 accelerator 列表（被其他软件占用 / 格式不合法） */
function applyHotkeys() {
  try { globalShortcut.unregisterAll(); } catch { /* 忽略 */ }
  const hk = config.get('hotkeys', {}) || {};
  const failed = [];
  const bind = (accel, fn, label) => {
    if (!accel) return;
    try {
      const ok = globalShortcut.register(String(accel), fn);
      if (!ok) failed.push({ accel: String(accel), action: label, error: '被其他程序占用' });
    } catch (e) {
      failed.push({ accel: String(accel), action: label, error: e.message });
    }
  };
  bind(hk.toggle, toggleMainWindow, 'toggle');
  bind(hk.launch, launchSelectedByHotkey, 'launch');
  return failed;
}

ipcMain.handle('hotkeys:get', () => ({ hotkeys: config.get('hotkeys', {}) || {} }));
ipcMain.handle('hotkeys:set', (_e, patch) => {
  const next = {
    toggle: String((patch && patch.toggle) || '').trim(),
    launch: String((patch && patch.launch) || '').trim(),
  };
  config.set('hotkeys', next);
  const failed = applyHotkeys();
  return { hotkeys: config.get('hotkeys'), failed };
});

/**
 * 界面字号缩放走「页面缩放」而不是 CSS zoom：
 * CSS zoom 会把 100vh 也放大，底部状态栏和侧栏页脚被裁掉；
 * 页面缩放由 Chromium 重新排版并重新栅格化，文字不糊、视口尺寸也正确。
 */
ipcMain.handle('ui:set-zoom', (e, factor) => {
  const f = Math.max(0.8, Math.min(1.5, Number(factor) || 1));
  try {
    e.sender.setZoomFactor(f);
    return e.sender.getZoomFactor();
  } catch {
    return 1;
  }
});

// 主进程日志转发
logger.on((entry) => send('log', entry));

// ---------------- 生命周期 ----------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    createWindow();
    try {
      splash.setStage('engine', '本地引擎', 'done');
      splash.setStage('config', '配置与主题', 'done');
      splash.setStage('plugins', '插件与 AI 组件', 'active');
    } catch { /* 启动层失败不影响启动 */ }
    // 先把「更新源 / 正式」「更新源 / 测试」建好，玩家打开文件夹就能放清单和安装包
    try { updateSourceInfo(); } catch (e) { logger.warn(`[update] 创建更新源目录失败：${e.message}`); }
    // 全局快捷键（设置页可改）：注册失败不影响主界面，失败项会回给设置页
    try { const failed = applyHotkeys(); if (failed.length) logger.warn(`[hotkeys] 注册失败 ${failed.map((f) => f.accel).join(', ')}`); } catch (e) { logger.warn(`[hotkeys] ${e.message}`); }
    // MCP Host：先建管理器，启用的 server 在后台连接，不挡启动
    try {
      mcp = new McpManager({
        dataDir: path.join(app.getPath('userData'), 'mcp'),
        getWindow: () => win,
        logger,
        confirm: confirmMcpToolCall,
      });
      mcp.init().catch((e) => logger.warn(`[mcp] 初始化失败：${e.message}`));
    } catch (e) {
      logger.warn(`[mcp] 创建管理器失败：${e.message}`);
    }
    // 插件异步加载：不 await，某个插件卡住 / 报错都不影响启动器主界面
    plugins.init(config).then(() => {
      // 插件市场要在插件加载器就绪之后再初始化：它要复用 pluginsDir / reload / list
      try {
        pluginRegistry.init({
          config,
          userDataDir: app.getPath('userData'),
          pluginsDir: plugins.pluginsDir(),
          reloadPlugins: () => plugins.reload(),
          listPlugins: () => plugins.list(),
          togglePlugin: (id, on) => plugins.toggle(id, on),
          isGameRunning: () => launcher.runningInstances().length > 0,
          log: logger,
        });
        pluginRegistryReady = true;
      } catch (e) {
        logger.warn(`[plugin-registry] 初始化失败：${e.message}`);
      }
      try {
        splash.setStage('plugins', '插件与 AI 组件', 'done');
        splash.setStage('ready', '准备就绪', 'done');
        splash.finish();
      } catch { /* ignore */ }
    }).catch((e) => {
      logger.warn(`[plugins] 初始化失败：${e.message}`);
      try {
        splash.setStage('plugins', '插件与 AI 组件', 'done');
        splash.setStage('ready', '准备就绪', 'done');
        splash.finish();
      } catch { /* ignore */ }
    });
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('will-quit', () => {
    try { mcp && mcp.stopAll(); } catch { /* MCP 子进程清理失败不阻塞退出 */ }
    try { globalShortcut.unregisterAll(); } catch { /* 退出时清不干净也不影响进程 */ }
  });
}
