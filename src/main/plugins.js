/**
 * 插件系统（v1，可信代码模型）
 *
 * 设计要点：
 * - 插件放在 <userData>/plugins/<id>/，用一个 plugin.json 描述自己；
 * - 插件入口是普通 Node 模块，运行在主进程，可用能力由 permissions 白名单限定；
 * - 每个插件独立 try/catch，激活有 3 秒超时，出错只标记它自己，不影响启动器和其他插件；
 * - 注册的命令 / 界面入口由渲染层调用，主进程只负责执行并回传结果。
 *
 * v1 不做安全沙箱：插件是本机可信代码，能拿到的 Node 能力不受进程级限制。
 * 这和 VS Code 早期 / 很多桌面启动器一致，先保证可加载、可注册、可回退。
 */
const fs = require('fs');
const path = require('path');
const { app, shell } = require('electron');
const logger = require('./logger');

const API_VERSION = 1;
const ACTIVATE_TIMEOUT = 3000;
const COMMAND_TIMEOUT = 10000;
const ALLOWED_PERMISSIONS = ['command', 'ui.entry', 'notify', 'config', 'fs.pluginDir'];
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

let state = {
  config: null,
  records: [],
  inited: false,
  sender: null,
};

function setSender(fn) {
  state.sender = typeof fn === 'function' ? fn : null;
}

function pluginsDir() {
  return path.join(app.getPath('userData'), 'plugins');
}

function isInside(dir, target) {
  const rel = path.relative(dir, target);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function withTimeout(promise, ms, message) {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise).finally(() => { if (timer) clearTimeout(timer); }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

function fmt(v) {
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

function hasPerm(rec, perm) {
  return Array.isArray(rec.manifest.permissions) && rec.manifest.permissions.includes(perm);
}

// ---------------- 清单 ----------------
function readManifest(pluginDir, dirName) {
  const file = path.join(pluginDir, 'plugin.json');
  if (!fs.existsSync(file)) throw new Error('缺少 plugin.json');
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`plugin.json 解析失败：${e.message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('plugin.json 必须是对象');

  const id = String(raw.id || dirName).trim();
  if (!ID_RE.test(id)) throw new Error('id 只能包含字母、数字、点、下划线、短横线，且不超过 64 个字符');

  const version = String(raw.version || '0.0.0').trim().slice(0, 32);
  const apiVersion = Number(raw.apiVersion || 1);
  if (!Number.isFinite(apiVersion) || apiVersion < 1) throw new Error('apiVersion 无效');
  if (apiVersion > API_VERSION) {
    throw new Error(`需要 apiVersion ${apiVersion}，当前启动器只支持 ${API_VERSION}`);
  }

  const mainRel = String(raw.main || 'index.js').replace(/\\/g, '/');
  const entry = path.resolve(pluginDir, mainRel);
  if (!isInside(pluginDir, entry)) throw new Error('main 不能指向插件目录之外');
  if (!fs.existsSync(entry)) throw new Error(`入口文件不存在：${mainRel}`);

  const permissions = Array.isArray(raw.permissions)
    ? raw.permissions.map((p) => String(p)).filter((p) => ALLOWED_PERMISSIONS.includes(p))
    : [];
  const unknown = Array.isArray(raw.permissions)
    ? raw.permissions.map((p) => String(p)).filter((p) => !ALLOWED_PERMISSIONS.includes(p))
    : [];

  return {
    manifest: {
      id,
      name: String(raw.name || id).trim().slice(0, 60),
      version,
      description: String(raw.description || '').trim().slice(0, 300),
      author: String(raw.author || '').trim().slice(0, 60),
      apiVersion,
      permissions,
    },
    entry,
    unknown,
  };
}

function makeRecord(dirName, pluginDir) {
  const rec = {
    dirName,
    dir: pluginDir,
    manifest: {
      id: dirName,
      name: dirName,
      version: '—',
      description: '',
      author: '',
      apiVersion: 0,
      permissions: [],
    },
    entry: '',
    enabled: false,
    loaded: false,
    disposed: false,
    error: '',
    warnings: [],
    commands: [],
    entries: [],
    api: null,
  };
  try {
    const { manifest, entry, unknown } = readManifest(pluginDir, dirName);
    rec.manifest = manifest;
    rec.entry = entry;
    if (unknown.length) rec.warnings.push(`已忽略未知权限：${unknown.join(', ')}`);
  } catch (e) {
    rec.error = e.message;
    return rec;
  }
  const disabled = state.config && state.config.get('plugins');
  const list = disabled && Array.isArray(disabled.disabled) ? disabled.disabled : [];
  rec.enabled = !list.includes(rec.manifest.id);
  return rec;
}

// ---------------- 上下文 ----------------
function pluginConfigPath(rec) {
  return path.join(rec.dir, 'config.json');
}

function readPluginConfig(rec) {
  try {
    return JSON.parse(fs.readFileSync(pluginConfigPath(rec), 'utf8')) || {};
  } catch {
    return {};
  }
}

function writePluginConfig(rec, data) {
  fs.mkdirSync(rec.dir, { recursive: true });
  fs.writeFileSync(pluginConfigPath(rec), JSON.stringify(data, null, 2));
}

function pluginFilePath(rec, name) {
  const target = path.resolve(rec.dir, String(name));
  if (!isInside(rec.dir, target)) throw new Error('只能访问插件自己的目录');
  return target;
}

function makeContext(rec) {
  const guard = (perm) => {
    if (rec.disposed) throw new Error('插件已停用');
    if (!hasPerm(rec, perm)) throw new Error(`缺少权限：${perm}`);
  };
  return {
    id: rec.manifest.id,
    version: rec.manifest.version,
    apiVersion: API_VERSION,
    dir: rec.dir,
    log: (...args) => logger.info(`[plugin:${rec.manifest.id}] ${args.map(fmt).join(' ')}`),
    notify(title, body) {
      guard('notify');
      if (state.sender) {
        state.sender('plugin:notify', {
          plugin: rec.manifest.id,
          name: rec.manifest.name,
          title: String(title || '').slice(0, 120),
          body: String(body || '').slice(0, 300),
        });
      }
    },
    registerCommand(cmd) {
      guard('command');
      if (!cmd || typeof cmd !== 'object') throw new Error('registerCommand 需要对象');
      const id = String(cmd.id || '').trim();
      if (!ID_RE.test(id)) throw new Error('命令 id 不合法');
      if (typeof cmd.run !== 'function') throw new Error('命令需要 run 函数');
      if (rec.commands.some((c) => c.id === id)) throw new Error(`命令 id 重复：${id}`);
      rec.commands.push({ id, title: String(cmd.title || id).slice(0, 60), run: cmd.run });
    },
    registerUiEntry(entry) {
      guard('ui.entry');
      if (!entry || typeof entry !== 'object') throw new Error('registerUiEntry 需要对象');
      const id = String(entry.id || '').trim();
      if (!ID_RE.test(id)) throw new Error('入口 id 不合法');
      if (typeof entry.render !== 'function') throw new Error('入口需要 render 函数');
      if (rec.entries.some((x) => x.id === id)) throw new Error(`入口 id 重复：${id}`);
      rec.entries.push({ id, title: String(entry.title || id).slice(0, 60), render: entry.render });
    },
    getConfig() {
      guard('config');
      return readPluginConfig(rec);
    },
    setConfig(patch) {
      guard('config');
      const cur = readPluginConfig(rec);
      const next = { ...cur, ...(patch && typeof patch === 'object' ? patch : {}) };
      writePluginConfig(rec, next);
      return next;
    },
    readFile(name) {
      guard('fs.pluginDir');
      return fs.readFileSync(pluginFilePath(rec, name), 'utf8');
    },
    writeFile(name, content) {
      guard('fs.pluginDir');
      const target = pluginFilePath(rec, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(content));
      return target;
    },
  };
}

// ---------------- 加载 / 卸载 ----------------
function clearCache(rec) {
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(rec.dir + path.sep)) delete require.cache[key];
  }
}

async function activate(rec) {
  rec.disposed = false;
  rec.error = '';
  rec.commands = [];
  rec.entries = [];
  rec.api = null;

  if (!rec.entry) {
    rec.loaded = false;
    return;
  }

  const ctx = makeContext(rec);
  try {
    clearCache(rec);
    const mod = require(rec.entry);
    const activateFn = typeof mod === 'function' ? mod : mod && mod.activate;
    if (typeof activateFn !== 'function') throw new Error('入口文件需要导出 activate(ctx) 或直接导出函数');
    await withTimeout(
      Promise.resolve().then(() => activateFn(ctx)),
      ACTIVATE_TIMEOUT,
      '激活超时（3 秒）',
    );
    rec.api = mod;
    rec.loaded = true;
    logger.info(`[plugin:${rec.manifest.id}] 已激活 v${rec.manifest.version}`);
  } catch (e) {
    // 失败时把半注册的东西全部收回，避免界面上留一个点不动的按钮
    rec.disposed = true;
    rec.loaded = false;
    rec.error = e && e.message ? e.message : String(e);
    rec.commands = [];
    rec.entries = [];
    clearCache(rec);
    logger.warn(`[plugin:${rec.manifest.id}] 激活失败：${rec.error}`);
  }
}

function deactivate(rec) {
  try {
    if (rec.api && typeof rec.api.deactivate === 'function') rec.api.deactivate();
  } catch (e) {
    logger.warn(`[plugin:${rec.manifest.id}] deactivate 出错：${e.message}`);
  }
  rec.disposed = true;
  rec.loaded = false;
  rec.commands = [];
  rec.entries = [];
  rec.api = null;
  clearCache(rec);
}

function listDirs() {
  const root = pluginsDir();
  fs.mkdirSync(root, { recursive: true });
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ name: d.name, dir: path.join(root, d.name) }));
}

async function loadAll() {
  const old = new Map(state.records.map((r) => [r.manifest.id, r]));
  state.records = [];
  const dirs = listDirs();
  for (const { name, dir } of dirs) {
    const rec = makeRecord(name, dir);
    if (state.records.some((r) => r.manifest.id === rec.manifest.id)) {
      logger.warn(`[plugins] 插件 id 重复，已跳过：${name}`);
      continue;
    }
    const prev = old.get(rec.manifest.id);
    if (prev) deactivate(prev);
    state.records.push(rec);
  }

  for (const rec of state.records) {
    if (rec.error || !rec.enabled) continue;
    // 逐个激活，任何一个陷入异常都只污染它自己
    // eslint-disable-next-line no-await-in-loop
    await activate(rec);
  }
  state.inited = true;
}

async function init(config) {
  state.config = config;
  try {
    await loadAll();
  } catch (e) {
    logger.warn(`[plugins] 扫描插件目录失败：${e.message}`);
  }
  return list();
}

async function reload() {
  await loadAll();
  return list();
}

function getRecord(id) {
  return state.records.find((r) => r.manifest.id === id) || null;
}

function publicRecord(rec) {
  return {
    id: rec.manifest.id,
    dirName: rec.dirName,
    name: rec.manifest.name,
    version: rec.manifest.version,
    description: rec.manifest.description,
    author: rec.manifest.author,
    apiVersion: rec.manifest.apiVersion,
    permissions: rec.manifest.permissions,
    enabled: rec.enabled,
    loaded: rec.loaded,
    error: rec.error,
    warnings: rec.warnings,
    commands: rec.commands.map((c) => ({ id: c.id, title: c.title })),
    entries: rec.entries.map((e) => ({ id: e.id, title: e.title })),
  };
}

function list() {
  return state.records.map(publicRecord);
}

function setDisabled(id, off) {
  if (!state.config) return;
  const cur = state.config.get('plugins') || {};
  const set = new Set(Array.isArray(cur.disabled) ? cur.disabled : []);
  if (off) set.add(id);
  else set.delete(id);
  state.config.set('plugins', { ...cur, disabled: [...set] });
}

async function toggle(id, on) {
  const rec = getRecord(id);
  if (!rec) return { ok: false, error: '插件不存在' };
  if (!rec.entry) return { ok: false, error: rec.error || '插件清单无效' };

  rec.enabled = !!on;
  setDisabled(id, !on);
  if (on) {
    await activate(rec);
  } else {
    deactivate(rec);
  }
  return { ok: true, plugin: publicRecord(rec) };
}

function coerceMessage(out) {
  if (out == null) return '';
  if (typeof out === 'string') return out;
  try { return JSON.stringify(out); } catch { return String(out); }
}

async function runCommand(id, cmdId) {
  const rec = getRecord(id);
  if (!rec) return { ok: false, error: '插件不存在' };
  if (!rec.loaded) return { ok: false, error: rec.error || '插件未加载' };
  const cmd = rec.commands.find((c) => c.id === cmdId);
  if (!cmd) return { ok: false, error: '命令不存在' };
  try {
    const out = await withTimeout(
      Promise.resolve().then(() => cmd.run(makeContext(rec))),
      COMMAND_TIMEOUT,
      '命令执行超时（10 秒）',
    );
    return { ok: true, message: coerceMessage(out) };
  } catch (e) {
    logger.warn(`[plugin:${id}] 命令 ${cmdId} 出错：${e.message}`);
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

async function runEntry(id, entryId) {
  const rec = getRecord(id);
  if (!rec) return { ok: false, error: '插件不存在' };
  if (!rec.loaded) return { ok: false, error: rec.error || '插件未加载' };
  const entry = rec.entries.find((e) => e.id === entryId);
  if (!entry) return { ok: false, error: '界面入口不存在' };
  try {
    const out = await withTimeout(
      Promise.resolve().then(() => entry.render(makeContext(rec))),
      COMMAND_TIMEOUT,
      '界面入口渲染超时（10 秒）',
    );
    if (typeof out === 'string') return { ok: true, title: entry.title, html: out };
    if (out && typeof out === 'object') {
      return { ok: true, title: String(out.title || entry.title), html: String(out.html || '') };
    }
    return { ok: true, title: entry.title, html: '' };
  } catch (e) {
    logger.warn(`[plugin:${id}] 入口 ${entryId} 出错：${e.message}`);
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

// ---------------- 示例插件 ----------------
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) copyDir(s, d);
    else fs.writeFileSync(d, fs.readFileSync(s));
  }
}

async function installSample() {
  const src = path.join(__dirname, 'plugins-sample', 'example-hello');
  const dest = path.join(pluginsDir(), 'example-hello');
  let installed = false;
  try {
    if (!fs.existsSync(src)) throw new Error('安装包内缺少示例插件');
    if (!fs.existsSync(path.join(dest, 'plugin.json'))) {
      copyDir(src, dest);
      installed = true;
    }
    await reload();
    return { ok: true, installed, path: dest };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

async function openDir() {
  const dir = pluginsDir();
  fs.mkdirSync(dir, { recursive: true });
  const err = await shell.openPath(dir);
  return err ? { ok: false, error: err } : { ok: true, path: dir };
}

module.exports = {
  init,
  setSender,
  list,
  toggle,
  reload,
  runCommand,
  runEntry,
  installSample,
  openDir,
  pluginsDir,
  API_VERSION,
  ALLOWED_PERMISSIONS,
};
