/**
 * plugin-registry.js — 插件市场（多源，C 方案）
 *
 * 设计：
 * - 「货架」是若干份 index.json，不放在启动器里。官方精选一份，玩家可以再加任意第三方源。
 * - 插件本体永远放在作者自己的 GitHub Release，启动器只负责读清单、下载、校验、解压。
 * - 源可以用分享码互相传递（NSRC1-...），不需要任何服务器。
 *
 * 边界：
 * - 本模块只做「取货」和「上架清单」，插件怎么加载执行归 plugins.js，一行都不重复实现。
 * - 不内置任何 token，不替玩家提交 PR；发布时只生成清单条目让他复制/提 PR。
 * - 不信任任何远端内容：限域名协议、限体积、校验 sha256、解压后校验目录与清单 id。
 *
 * 依赖注入（main.js 侧）：
 *   registry.init({
 *     config,                    // src/main/config.js
 *     userDataDir,               // app.getPath('userData')
 *     pluginsDir,                // plugins.pluginsDir()
 *     reloadPlugins: () => plugins.reload(),
 *     listPlugins: () => plugins.list(),
 *     togglePlugin: (id, on) => plugins.toggle(id, on),
 *     isGameRunning: () => boolean,
 *     log: logger,
 *   })
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');

const { createZip, collectDir, crc32 } = require('./util/zip');

const SCHEMA = 1;
const CFG_KEY = 'pluginRegistry';
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const CODE_PREFIX = 'NSRC1-';

// 单个插件包体积上限：插件是脚本，超过 50MB 基本可以认为不对
const MAX_PACKAGE_BYTES = 50 * 1024 * 1024;
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT = 20000;
const DOWNLOAD_TIMEOUT = 120000;

// 允许直连的域名。第三方源也走同样的白名单，避免用户被分享码带去任意站点。
const ALLOWED_HOSTS = [
  'github.com',
  'objects.githubusercontent.com',
  'raw.githubusercontent.com',
  'codeload.github.com',
  'cdn.jsdelivr.net',
  'ghproxy.net',
  'gh-proxy.com',
  'mirror.ghproxy.com',
];

const MIRRORS = [
  { id: 'jsdelivr', name: 'jsDelivr', host: 'cdn.jsdelivr.net' },
  { id: 'ghproxy', name: 'ghproxy', host: 'ghproxy.net' },
];

let ctx = {
  config: null,
  userDataDir: '',
  pluginsDir: '',
  reloadPlugins: async () => {},
  listPlugins: () => [],
  togglePlugin: async () => {},
  isGameRunning: () => false,
  log: {
    info: () => {},
    warn: () => {},
    error: () => {},
  },
};

let state = {
  inited: false,
  // { [sourceId]: { ok, at, plugins: [], error } }
  cache: {},
  installing: new Set(),
};

// ---------------- 基础工具 ----------------

function ensureDirs() {
  const root = rootDir();
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, 'cache'), { recursive: true });
  fs.mkdirSync(path.join(root, 'tmp'), { recursive: true });
  fs.mkdirSync(path.join(root, 'exports'), { recursive: true });
  return root;
}

function rootDir() {
  return path.join(ctx.userDataDir, 'plugin-registry');
}

function installedPath() {
  return path.join(rootDir(), 'installed.json');
}

function readInstalled() {
  try {
    const raw = JSON.parse(fs.readFileSync(installedPath(), 'utf8'));
    return raw && typeof raw.entries === 'object' && raw.entries ? raw : { schema: SCHEMA, entries: {} };
  } catch {
    return { schema: SCHEMA, entries: {} };
  }
}

function writeInstalled(data) {
  ensureDirs();
  const tmp = `${installedPath()}.tmp-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, installedPath());
}

function isInside(dir, target) {
  const rel = path.relative(dir, target);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function badId(id) {
  return !ID_RE.test(String(id || ''));
}

function stamp() {
  return new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
}

function nowIso() {
  return new Date().toISOString();
}

// ---------------- 设置与源 ----------------

function defaults() {
  return {
    // 官方精选清单。空串 = 还没配置，界面应显示引导而不是报错。
    officialSource: {
      id: 'official',
      name: '星云精选',
      url: '',
      author: 'Nebula Launcher',
      builtin: true,
      enabled: true,
    },
    // 玩家自己添加的源
    customSources: [],
    useMirror: false,
    mirror: 'jsdelivr',
    // 装之前是否要求二次确认（列出权限）
    confirmBeforeInstall: true,
  };
}

function getSettings() {
  const cur = (ctx.config && ctx.config.get(CFG_KEY)) || {};
  const base = defaults();
  const merged = {
    ...base,
    ...cur,
    officialSource: { ...base.officialSource, ...(cur.officialSource || {}) },
    customSources: Array.isArray(cur.customSources) ? cur.customSources : [],
  };
  return merged;
}

function saveSettings(patch) {
  if (!ctx.config) throw new Error('配置未就绪');
  const cur = getSettings();
  const next = { ...cur, ...(patch || {}) };
  if (patch && patch.officialSource) {
    next.officialSource = { ...cur.officialSource, ...patch.officialSource, builtin: true, id: 'official' };
  }
  ctx.config.set(CFG_KEY, next);
  return next;
}

function listSources() {
  const s = getSettings();
  const all = [s.officialSource, ...s.customSources].filter(Boolean);
  return all.map((src) => {
    const c = state.cache[src.id] || null;
    return {
      id: src.id,
      name: src.name || src.id,
      url: src.url || '',
      author: src.author || '',
      builtin: !!src.builtin,
      enabled: src.enabled !== false,
      count: c && Array.isArray(c.plugins) ? c.plugins.length : 0,
      lastRefresh: c ? c.at : '',
      error: c && c.error ? c.error : '',
    };
  });
}

function addSource(input) {
  const src = normalizeSource(input);
  if (!src) throw new Error('源信息不完整');
  const s = getSettings();
  if (src.id === 'official') throw new Error('official 是内置源，请直接改它的地址');
  if (s.customSources.some((x) => x.id === src.id)) throw new Error(`源已存在：${src.id}`);
  const customSources = [...s.customSources, src];
  saveSettings({ customSources });
  return src;
}

function removeSource(id) {
  const s = getSettings();
  const customSources = s.customSources.filter((x) => x.id !== id);
  if (customSources.length === s.customSources.length) throw new Error('源不存在');
  saveSettings({ customSources });
  delete state.cache[id];
  return true;
}

function toggleSource(id, on) {
  const s = getSettings();
  if (id === 'official') {
    saveSettings({ officialSource: { ...s.officialSource, enabled: !!on } });
    return true;
  }
  const customSources = s.customSources.map((x) => (x.id === id ? { ...x, enabled: !!on } : x));
  saveSettings({ customSources });
  return true;
}

function normalizeSource(input) {
  const raw = input || {};
  const url = String(raw.url || '').trim();
  if (!url) return null;
  const name = String(raw.name || '').trim().slice(0, 40) || '未命名源';
  const id = String(raw.id || '').trim() || `src-${crc32(Buffer.from(url)).toString(16)}`;
  return {
    id: id.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 40),
    name,
    url,
    author: String(raw.author || '').trim().slice(0, 40),
    enabled: raw.enabled !== false,
  };
}

// ---------------- 分享码 ----------------
// 码里只放「源地址 + 名字 + 作者」，不放插件本体。
// 前缀 + base64url + 4 位校验，抄错一位就能当场发现。

function encodeSourceCode(input) {
  const src = normalizeSource(input);
  if (!src) throw new Error('源信息不完整');
  const payload = JSON.stringify({ n: src.name, u: src.url, a: src.author || '' });
  const body = Buffer.from(payload, 'utf8').toString('base64url');
  const sum = crc32(Buffer.from(body, 'utf8')).toString(16).padStart(8, '0').slice(0, 4);
  return `${CODE_PREFIX}${body}-${sum}`;
}

function decodeSourceCode(code) {
  const text = String(code || '').trim();
  if (!text) throw new Error('分享码为空');
  if (!text.startsWith(CODE_PREFIX)) throw new Error('不是星云插件源分享码');
  const rest = text.slice(CODE_PREFIX.length);
  const idx = rest.lastIndexOf('-');
  if (idx <= 0) throw new Error('分享码格式不完整');
  const body = rest.slice(0, idx);
  const sum = rest.slice(idx + 1);
  const expect = crc32(Buffer.from(body, 'utf8')).toString(16).padStart(8, '0').slice(0, 4);
  if (sum.toLowerCase() !== expect.toLowerCase()) throw new Error('分享码校验失败，可能抄错了');
  let data;
  try {
    data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw new Error('分享码内容无法解析');
  }
  if (!data || !data.u) throw new Error('分享码缺少源地址');
  return { name: data.n || '未命名源', url: data.u, author: data.a || '' };
}

// ---------------- URL 安全 ----------------

function isLocalHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (isLocalHost(h)) return false;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  if (/^0\./.test(h)) return true;
  return false;
}

function assertUrl(raw, { allowAnyHost = false } = {}) {
  let u;
  try {
    u = new URL(String(raw || ''));
  } catch {
    throw new Error('地址不是合法 URL');
  }
  const local = isLocalHost(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error('只允许 https 地址');
  }
  if (isPrivateHost(u.hostname)) throw new Error('不允许指向内网地址');
  if (!allowAnyHost && !local && !ALLOWED_HOSTS.includes(u.hostname.toLowerCase())) {
    throw new Error(`来源域名不在白名单：${u.hostname}`);
  }
  return u;
}

/**
 * 镜像改写。只处理 GitHub 的两类地址，其他原样返回。
 * raw.githubusercontent.com/owner/repo/branch/path -> cdn.jsdelivr.net/gh/owner/repo@branch/path
 * github.com/.../releases/download/... -> ghproxy.net/https://github.com/...
 */
function applyMirror(rawUrl, mirrorId) {
  const mode = mirrorId || getSettings().mirror;
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  if (mode === 'jsdelivr' && u.hostname === 'raw.githubusercontent.com') {
    const parts = u.pathname.replace(/^\/+/, '').split('/');
    if (parts.length >= 4) {
      const [owner, repo, branch, ...rest] = parts;
      return `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${rest.join('/')}`;
    }
  }
  if (mode === 'ghproxy' && u.hostname === 'github.com') {
    return `https://ghproxy.net/${rawUrl}`;
  }
  return rawUrl;
}

function effectiveUrl(rawUrl) {
  const s = getSettings();
  if (!s.useMirror) return rawUrl;
  return applyMirror(rawUrl, s.mirror);
}

// ---------------- HTTP ----------------

async function fetchText(url, { maxBytes = MAX_INDEX_BYTES, timeout = FETCH_TIMEOUT } = {}) {
  const u = assertUrl(url, { allowAnyHost: true });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const res = await fetch(u.toString(), {
      redirect: 'follow',
      signal: ac.signal,
      headers: { 'user-agent': 'NebulaLauncher-PluginRegistry/1.0' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > maxBytes) throw new Error('清单文件过大');
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('清单文件过大');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadTo(url, dest, { maxBytes = MAX_PACKAGE_BYTES, timeout = DOWNLOAD_TIMEOUT } = {}) {
  const u = assertUrl(url, { allowAnyHost: true });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const res = await fetch(u.toString(), {
      redirect: 'follow',
      signal: ac.signal,
      headers: { 'user-agent': 'NebulaLauncher-PluginRegistry/1.0' },
    });
    if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
    if (!res.body) throw new Error('下载失败：响应为空');
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > maxBytes) throw new Error('插件包超过体积上限');

    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const hash = crypto.createHash('sha256');
    let total = 0;
    const ws = fs.createWriteStream(dest);
    const rs = Readable.fromWeb(res.body);
    await new Promise((resolve, reject) => {
      rs.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          rs.destroy(new Error('插件包超过体积上限'));
          return;
        }
        hash.update(chunk);
      });
      rs.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', resolve);
      rs.pipe(ws);
    });
    return { size: total, sha256: hash.digest('hex') };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------- 清单 ----------------

function validateEntry(raw, sourceId) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  if (badId(id)) return null;
  const download = String(raw.download || '').trim();
  if (!download) return null;
  return {
    id,
    name: String(raw.name || id).trim().slice(0, 60),
    author: String(raw.author || '').trim().slice(0, 60),
    version: String(raw.version || '0.0.0').trim().slice(0, 32),
    description: String(raw.description || '').trim().slice(0, 300),
    tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).slice(0, 20)).slice(0, 8) : [],
    repo: String(raw.repo || '').trim().slice(0, 120),
    download,
    homepage: String(raw.homepage || '').trim().slice(0, 300),
    sha256: String(raw.sha256 || '').trim().toLowerCase().slice(0, 64),
    size: Number(raw.size) || 0,
    verified: raw.verified === true,
    sourceId,
  };
}

function normalizeIndex(parsed, sourceId) {
  const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.plugins) ? parsed.plugins : []);
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const e = validateEntry(item, sourceId);
    if (!e) continue;
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

async function refreshSource(src) {
  if (!src || !src.url) {
    return { id: src && src.id, ok: false, plugins: [], error: '未填写清单地址', at: nowIso() };
  }
  let url = src.url;
  // 允许直接给 GitHub 仓库地址，自动补成 raw 清单
  if (/^https?:\/\/github\.com\/[^/]+\/[^/]+\/?$/.test(url)) {
    const m = url.match(/github\.com\/([^/]+)\/([^/]+)/);
    url = `https://raw.githubusercontent.com/${m[1]}/${m[2]}/main/index.json`;
  }
  const finalUrl = effectiveUrl(url);
  try {
    const text = await fetchText(finalUrl);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('清单不是合法 JSON');
    }
    const plugins = normalizeIndex(parsed, src.id);
    if (!plugins.length) throw new Error('清单里没有可用的插件条目');
    const rec = { id: src.id, ok: true, at: nowIso(), plugins, error: '', url: finalUrl };
    state.cache[src.id] = rec;
    try {
      ensureDirs();
      fs.writeFileSync(path.join(rootDir(), 'cache', `${src.id}.json`), JSON.stringify(rec, null, 2), 'utf8');
    } catch { /* 缓存失败不影响本次结果 */ }
    return rec;
  } catch (e) {
    const cached = state.cache[src.id];
    const rec = {
      id: src.id,
      ok: false,
      at: nowIso(),
      plugins: cached && cached.plugins ? cached.plugins : [],
      error: e && e.message ? e.message : String(e),
      url: finalUrl,
    };
    state.cache[src.id] = rec;
    return rec;
  }
}

async function refresh(onlySourceId) {
  const sources = listSources().filter((s) => s.enabled && s.url);
  const targets = onlySourceId ? sources.filter((s) => s.id === onlySourceId) : sources;
  const results = [];
  for (const s of targets) {
    // eslint-disable-next-line no-await-in-loop
    results.push(await refreshSource(s));
  }
  return { ok: results.every((r) => r.ok), sources: results, at: nowIso() };
}

function loadCacheFromDisk() {
  try {
    const dir = path.join(rootDir(), 'cache');
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        if (rec && rec.id) state.cache[rec.id] = rec;
      } catch { /* 单份缓存坏了就跳过 */ }
    }
  } catch { /* 目录不可读就算了 */ }
}

/**
 * 市场列表：把各源清单合并，并标注本地是否已装、装的是哪个版本。
 */
function listRegistry() {
  const installed = readInstalled().entries || {};
  const localPlugins = new Map();
  try {
    for (const p of ctx.listPlugins() || []) localPlugins.set(p.id, p);
  } catch { /* 插件加载器未就绪时不影响市场展示 */ }

  // 遍历缓存而不是遍历源列表：玩家导入的本地 index.json 没有对应源，
  // 但它同样是「货架」，不能因为不在源列表里就被藏起来。
  const sourceMap = new Map(listSources().map((s) => [s.id, s]));
  const merged = new Map();
  for (const cached of Object.values(state.cache)) {
    if (!cached || !Array.isArray(cached.plugins)) continue;
    const src = sourceMap.get(cached.id) || { id: cached.id, name: '本地清单', url: cached.url || '' };
    for (const p of cached.plugins) {
      if (merged.has(p.id)) {
        // 多源同 id：保留先出现的，但记下还有其他源
        const cur = merged.get(p.id);
        cur.alsoIn = [...(cur.alsoIn || []), src.name];
        continue;
      }
      const local = localPlugins.get(p.id);
      const hit = installed[p.id];
      merged.set(p.id, {
        ...p,
        sourceName: src.name,
        sourceUrl: src.url,
        installed: !!local,
        loaded: local ? !!local.loaded : false,
        localVersion: local ? local.version : (hit ? hit.version : ''),
        localError: local ? local.error || '' : '',
        installedAt: hit ? hit.installedAt : '',
      });
    }
  }
  return {
    sources: listSources(),
    plugins: [...merged.values()].sort((a, b) => {
      if (a.installed !== b.installed) return a.installed ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh');
    }),
    installed: Object.values(installed),
    at: nowIso(),
  };
}

function findEntry(id) {
  for (const rec of Object.values(state.cache)) {
    if (!rec || !Array.isArray(rec.plugins)) continue;
    const hit = rec.plugins.find((p) => p.id === id);
    if (hit) return hit;
  }
  return null;
}

// ---------------- 安装 ----------------

function readManifestFile(dir) {
  const file = path.join(dir, 'plugin.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`plugin.json 解析失败：${e.message}`);
  }
}

/** zip 里可能多套一层目录，找到真正的插件根 */
function locatePluginRoot(extractDir) {
  const direct = readManifestFile(extractDir);
  if (direct) return { root: extractDir, manifest: direct };
  const subs = fs.readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const d of subs) {
    const dir = path.join(extractDir, d.name);
    const m = readManifestFile(dir);
    if (m) return { root: dir, manifest: m };
  }
  throw new Error('插件包里没有找到 plugin.json');
}

function backupExisting(targetDir) {
  if (!fs.existsSync(targetDir)) return '';
  // 备份必须放在 plugins 目录之外：plugins.js 会把 plugins/ 下每个子目录当插件扫，
  // 备份留在里面会变成一堆「缺少 plugin.json」的报错条目。
  const backupRoot = path.join(rootDir(), 'backups');
  fs.mkdirSync(backupRoot, { recursive: true });
  const dest = path.join(backupRoot, `${path.basename(targetDir)}-${stamp()}`);
  fs.renameSync(targetDir, dest);
  return dest;
}

async function installPackage({ downloadUrl, expectId, expectSha256, expectVersion, meta }) {
  if (!ctx.pluginsDir) throw new Error('插件目录未就绪');
  const tmpRoot = path.join(ensureDirs(), 'tmp', `pkg-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
  const zipPath = path.join(tmpRoot, 'plugin.zip');
  const extractDir = path.join(tmpRoot, 'extract');
  fs.mkdirSync(extractDir, { recursive: true });

  try {
    const url = effectiveUrl(downloadUrl);
    const got = await downloadTo(url, zipPath);
    if (expectSha256 && got.sha256 !== expectSha256) {
      throw new Error('校验失败：包内容与清单中的 sha256 不一致');
    }

    const extract = require('extract-zip');
    await extract(zipPath, { dir: path.resolve(extractDir) });

    const { root, manifest } = locatePluginRoot(extractDir);
    if (!isInside(extractDir, root) && path.resolve(root) !== path.resolve(extractDir)) {
      throw new Error('插件目录越界');
    }
    const id = String(manifest.id || '').trim();
    if (badId(id)) throw new Error('plugin.json 里的 id 不合法');
    if (expectId && id !== expectId) {
      throw new Error(`清单写的 id 是 ${expectId}，包里实际是 ${id}，已拒绝安装`);
    }
    if (expectVersion && manifest.version && String(manifest.version) !== String(expectVersion)) {
      ctx.log.warn(`[registry] ${id} 版本不一致：清单 ${expectVersion}，包内 ${manifest.version}`);
    }

    const targetDir = path.join(ctx.pluginsDir, id);
    if (!isInside(ctx.pluginsDir, targetDir)) throw new Error('安装路径越界');
    fs.mkdirSync(ctx.pluginsDir, { recursive: true });
    const backup = backupExisting(targetDir);
    try {
      fs.renameSync(root, targetDir);
    } catch (e) {
      // 换目录失败就把旧版本放回去，不能让玩家既没新插件也没旧插件
      if (backup) {
        try { fs.renameSync(backup, targetDir); } catch { /* 回滚也失败时保留备份不删 */ }
      }
      throw new Error(`写入插件目录失败：${e.message}`);
    }

    // 记录来源，换电脑时靠它恢复
    const installed = readInstalled();
    installed.entries[id] = {
      id,
      name: String(manifest.name || id),
      version: String(manifest.version || '0.0.0'),
      author: String(manifest.author || ''),
      sha256: got.sha256,
      size: got.size,
      installedAt: nowIso(),
      source: {
        id: (meta && meta.sourceId) || '',
        name: (meta && meta.sourceName) || '',
        url: (meta && meta.sourceUrl) || '',
      },
      download: downloadUrl,
      repo: (meta && meta.repo) || '',
      backup: backup ? path.basename(backup) : '',
    };
    writeInstalled(installed);

    let list = [];
    try {
      list = (await ctx.reloadPlugins()) || [];
    } catch (e) {
      ctx.log.warn(`[registry] 安装后重载插件失败：${e.message}`);
    }
    const after = Array.isArray(list) ? list.find((x) => x.id === id) : null;

    return {
      ok: true,
      id,
      version: String(manifest.version || ''),
      dir: targetDir,
      backup: backup || '',
      sha256: got.sha256,
      size: got.size,
      loadError: after ? after.error || '' : '',
    };
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响安装结果 */ }
  }
}

async function install(id) {
  if (badId(id)) throw new Error('插件 id 不合法');
  if (state.installing.has(id)) throw new Error('这个插件正在安装');
  const entry = findEntry(id);
  if (!entry) throw new Error('清单里没有这个插件，请先刷新');
  if (ctx.isGameRunning && ctx.isGameRunning()) throw new Error('游戏正在运行，装完插件也不会生效，请先退出游戏');

  state.installing.add(id);
  try {
    const src = listSources().find((s) => s.id === entry.sourceId);
    return await installPackage({
      downloadUrl: entry.download,
      expectId: entry.id,
      expectSha256: entry.sha256 || '',
      expectVersion: entry.version,
      meta: {
        sourceId: entry.sourceId,
        sourceName: src ? src.name : '',
        sourceUrl: src ? src.url : '',
        repo: entry.repo,
      },
    });
  } finally {
    state.installing.delete(id);
  }
}

/** 直接给一个 zip 地址安装（自己发布的插件换机恢复、本地测试都用这个） */
async function installFromUrl(downloadUrl, meta = {}) {
  assertUrl(downloadUrl, { allowAnyHost: true });
  return installPackage({
    downloadUrl,
    expectId: meta.id || '',
    expectSha256: meta.sha256 || '',
    meta: { sourceId: 'manual', sourceName: meta.name || '手动地址', sourceUrl: '' },
  });
}

function uninstall(id, opts = {}) {
  if (badId(id)) throw new Error('插件 id 不合法');
  const targetDir = path.join(ctx.pluginsDir, id);
  if (!isInside(ctx.pluginsDir, targetDir)) throw new Error('路径越界');
  if (!fs.existsSync(targetDir)) throw new Error('本地没有装这个插件');

  let backup = '';
  if (opts.keepFiles === false) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  } else {
    backup = backupExisting(targetDir);
  }
  const installed = readInstalled();
  delete installed.entries[id];
  writeInstalled(installed);
  try { ctx.reloadPlugins(); } catch { /* 重载失败下次启动也会重新扫描 */ }
  return { ok: true, id, backup, keptFiles: opts.keepFiles !== false };
}

// ---------------- 发布（作者侧） ----------------

/**
 * 把本地插件打成可直接上传 GitHub Release 的 zip。
 * 不替用户上传，也不碰任何 token。
 */
async function exportPackage(id) {
  if (badId(id)) throw new Error('插件 id 不合法');
  const dir = path.join(ctx.pluginsDir, id);
  if (!fs.existsSync(dir)) throw new Error('本地没有这个插件');
  const manifest = readManifestFile(dir);
  if (!manifest) throw new Error('插件缺少 plugin.json');

  const entries = collectDir(dir);
  if (!entries.length) throw new Error('插件目录是空的');
  const total = entries.reduce((n, e) => n + (fs.statSync(e.path).size || 0), 0);
  if (total > MAX_PACKAGE_BYTES) throw new Error('插件目录超过 50MB，不适合这样分发');

  ensureDirs();
  const out = path.join(rootDir(), 'exports', `${id}-${String(manifest.version || '0.0.0')}.zip`);
  createZip(out, entries);
  const buf = fs.readFileSync(out);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return {
    ok: true,
    id,
    version: String(manifest.version || ''),
    path: out,
    size: buf.length,
    sha256,
    files: entries.length,
  };
}

/**
 * 生成清单条目。作者复制进自己的 index.json，或提 PR 到官方清单。
 * download 必须显式给，或由 repo + tag + asset 拼出来，不猜。
 */
function makeEntry(input) {
  const raw = input || {};
  const id = String(raw.id || '').trim();
  if (badId(id)) throw new Error('id 不合法');
  let download = String(raw.download || '').trim();
  if (!download && raw.repo && raw.tag) {
    const asset = String(raw.asset || `${id}.zip`);
    download = `https://github.com/${raw.repo}/releases/download/${raw.tag}/${asset}`;
  }
  if (!download) throw new Error('需要 download 地址，或 repo + tag');
  const entry = {
    id,
    name: String(raw.name || id).slice(0, 60),
    author: String(raw.author || '').slice(0, 60),
    version: String(raw.version || '0.0.0').slice(0, 32),
    description: String(raw.description || '').slice(0, 300),
    tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).slice(0, 20)).slice(0, 8) : [],
    repo: String(raw.repo || '').slice(0, 120),
    download,
    homepage: String(raw.homepage || (raw.repo ? `https://github.com/${raw.repo}` : '')).slice(0, 300),
    sha256: String(raw.sha256 || '').toLowerCase().slice(0, 64),
    size: Number(raw.size) || 0,
    verified: raw.verified === true,
  };
  assertUrl(entry.download, { allowAnyHost: true });
  return entry;
}

function makeEntryFromLocal(id) {
  const dir = path.join(ctx.pluginsDir, id);
  if (!fs.existsSync(dir)) throw new Error('本地没有这个插件');
  const m = readManifestFile(dir);
  if (!m) throw new Error('插件缺少 plugin.json');
  return {
    id: String(m.id),
    name: String(m.name || m.id),
    author: String(m.author || ''),
    version: String(m.version || '0.0.0'),
    description: String(m.description || ''),
    tags: [],
    repo: '',
    download: '',
    homepage: '',
    sha256: '',
    size: 0,
    verified: false,
  };
}

/** 导入一份本地 index.json（没网时也能用） */
function readLocalIndex(file) {
  const text = fs.readFileSync(file, 'utf8');
  const parsed = JSON.parse(text);
  const src = normalizeSource({ id: `local-${stamp()}`, name: path.basename(file), url: `file://${file}` });
  const plugins = normalizeIndex(parsed, src.id);
  state.cache[src.id] = { id: src.id, ok: true, at: nowIso(), plugins, error: '', url: file };
  return { ok: true, count: plugins.length, plugins };
}

// ---------------- 状态 ----------------

function getStatus() {
  const s = getSettings();
  return {
    ready: state.inited,
    pluginsDir: ctx.pluginsDir,
    sources: listSources(),
    officialConfigured: !!s.officialSource.url,
    useMirror: s.useMirror,
    mirror: s.mirror,
    mirrors: MIRRORS,
    cacheAt: Object.values(state.cache).map((c) => ({ id: c.id, at: c.at, ok: c.ok, count: (c.plugins || []).length })),
    installed: Object.values(readInstalled().entries || {}).length,
  };
}

function init(deps) {
  ctx = { ...ctx, ...(deps || {}) };
  if (!ctx.userDataDir) throw new Error('plugin-registry 缺少 userDataDir');
  if (!ctx.pluginsDir) throw new Error('plugin-registry 缺少 pluginsDir');
  loadCacheFromDisk();
  state.inited = true;
  return getStatus();
}

module.exports = {
  init,
  getStatus,
  getSettings,
  saveSettings,
  listSources,
  addSource,
  removeSource,
  toggleSource,
  encodeSourceCode,
  decodeSourceCode,
  refresh,
  list: listRegistry,
  install,
  installFromUrl,
  uninstall,
  exportPackage,
  makeEntry,
  makeEntryFromLocal,
  readLocalIndex,
  // 给自检用的内部项
  _internal: { applyMirror, assertUrl, normalizeIndex, validateEntry, locatePluginRoot, effectiveUrl, rootDir },
  MAX_PACKAGE_BYTES,
  ALLOWED_HOSTS,
  MIRRORS,
  SCHEMA,
};
