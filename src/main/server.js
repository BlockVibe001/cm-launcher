// 一键开服（独立服务端）
// 三种核心来源：自动下载（vanilla / Paper / Fabric / Forge / NeoForge 均按 MC 版本探测）、
// 从已有实例导入（存档 + 同加载器 mods）、本地已有 jar。
// 服务端文件统一放 userData/servers/<id>/，清单持久化在 config.json 的 localServers 键。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns');
// 部分服务端元数据站有 IPv6 解析但本机 IPv6 不通，优先 IPv4，避免 fetch 无谓超时。
dns.setDefaultResultOrder('ipv4first');
const { spawn } = require('child_process');
const { app, shell } = require('electron');
const config = require('./config');
const logger = require('./logger');
const downloads = require('./system/downloads');
const { downloadFile } = require('./minecraft/downloader');
const { mirrorUrl } = require('./minecraft/mirror');
const java = require('./minecraft/java');
const { getManifest, getVersionDetail } = require('./minecraft/versions');
const { localIPs } = require('./minecraft/lan');
const modrinth = require('./minecraft/modrinth');
const content = require('./minecraft/content');
const { createZip, collectDir } = require('./util/zip');
const extractZip = require('extract-zip');
const { offlineUuid } = require('./auth/offline');
const serverping = require('./minecraft/serverping');

const UA = { 'User-Agent': 'CM-Launcher/1.0' };
const LOG_KEEP = 300;      // 内存里每台服务器保留的日志行数
const TYPES = ['vanilla', 'fabric', 'paper', 'forge', 'neoforge', 'custom'];
// 服务端类型在界面上的名字和说明；真正是否可选由 serverTypeCatalog() 按 MC 版本探测
const TYPE_META = {
  vanilla: { name: '原版 Vanilla', desc: '官方服务端' },
  paper: { name: 'Paper', desc: '高性能，支持插件' },
  fabric: { name: 'Fabric', desc: '支持 Mod' },
  forge: { name: 'Forge', desc: '支持 Mod，需运行安装器' },
  neoforge: { name: 'NeoForge', desc: '支持 Mod，需运行安装器' },
};
const TYPES_CACHE_TTL = 5 * 60 * 1000;
const typesCache = new Map();

/** 运行中的服务端进程：id → { child, log: [], startedAt, stopping } */
const procs = new Map();

function serversRoot() {
  const dir = path.join(app.getPath('userData'), 'servers');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function records() {
  const list = config.get('localServers');
  return Array.isArray(list) ? list : [];
}

function saveRecords(list) {
  config.set('localServers', list);
}

function getRecord(id) {
  return records().find((s) => s && s.id === id) || null;
}

/** 老记录没有存 dir 字段时按约定路径兜底 */
function serverDir(s) {
  return s.dir || path.join(serversRoot(), s.id);
}

function jarPath(s) {
  return path.join(serverDir(s), 'server.jar');
}

function addresses(port) {
  return localIPs().map((i) => `${i.address}:${port}`);
}

function statusOf(s) {
  return procs.has(s.id) ? 'running' : 'stopped';
}

function decorate(s) {
  const entry = procs.get(s.id);
  return {
    ...s,
    status: statusOf(s),
    phase: entry ? (entry.ready ? 'running' : 'starting') : '',
    startedAt: entry ? entry.startedAt : 0,
    addresses: entry ? addresses(s.port) : [],
    pid: entry ? entry.child.pid : 0,
  };
}

function needRecord(id) {
  const rec = getRecord(id);
  if (!rec) throw new Error('服务器不存在');
  return rec;
}

/* ---------------- 模组 / 插件 ---------------- */

/** 可装内容的加载器：Fabric/Forge/NeoForge 装 Mod、Paper 装插件，原版与自定义核心返回 null */
function loaderOf(rec) {
  if (rec.type === 'fabric') return 'fabric';
  if (rec.type === 'paper') return 'paper';
  if (rec.type === 'forge') return 'forge';
  if (rec.type === 'neoforge') return 'neoforge';
  return null;
}

function modDirOf(rec) {
  const loader = loaderOf(rec);
  return loader === 'paper' ? 'plugins' : loader ? 'mods' : null;
}

/** 只接受纯文件名，挡掉 ../ 之类的路径穿越 */
function safeName(name) {
  const s = String(name || '');
  if (!s || s === '.' || s === '..' || /[\\/]/.test(s) || path.basename(s) !== s) {
    throw new Error('非法的文件名');
  }
  return s;
}

function modItems(rec) {
  const sub = modDirOf(rec);
  if (!sub) return { dir: '', loader: null, items: [] };
  const dir = path.join(serverDir(rec), sub);
  fs.mkdirSync(dir, { recursive: true });
  const items = [];
  for (const name of fs.readdirSync(dir)) {
    const enabled = /\.jar$/i.test(name);
    if (!enabled && !/\.jar\.disabled$/i.test(name)) continue;
    let st;
    try { st = fs.statSync(path.join(dir, name)); } catch { continue; }
    if (!st.isFile()) continue;
    items.push({ name, size: st.size, enabled });
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  return { dir, loader: loaderOf(rec), items };
}

function setModEnabled(rec, name, enabled) {
  const sub = modDirOf(rec);
  if (!sub) throw new Error('原版服务端不支持模组，Paper 支持插件、Fabric 支持模组');
  const dir = path.join(serverDir(rec), sub);
  const file = safeName(name);
  const from = path.join(dir, file);
  if (!fs.existsSync(from)) throw new Error('文件不存在');
  if (enabled && !/\.jar\.disabled$/i.test(file)) return modItems(rec);
  if (!enabled && !/\.jar$/i.test(file)) return modItems(rec);
  const to = path.join(dir, enabled ? file.replace(/\.disabled$/i, '') : `${file}.disabled`);
  if (fs.existsSync(to)) throw new Error(`目标文件已存在：${path.basename(to)}`);
  fs.renameSync(from, to);
  return modItems(rec);
}

function deleteMod(rec, name) {
  const sub = modDirOf(rec);
  if (!sub) throw new Error('原版服务端不支持模组，Paper 支持插件、Fabric 支持模组');
  const full = path.join(serverDir(rec), sub, safeName(name));
  if (!fs.existsSync(full)) throw new Error('文件不存在');
  fs.rmSync(full, { force: true });
  return modItems(rec);
}

function importMod(rec, filePath) {
  const sub = modDirOf(rec);
  if (!sub) throw new Error('原版服务端不支持模组，Paper 支持插件、Fabric 支持模组');
  if (!filePath) throw new Error('请选择 jar 文件');
  const base = path.basename(String(filePath));
  if (!/\.jar$/i.test(base)) throw new Error('只能导入 .jar 文件');
  const dir = path.join(serverDir(rec), sub);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(filePath, path.join(dir, base));
  logger.info(`一键开服：已给「${rec.name}」导入 ${base}`);
  return modItems(rec);
}

async function searchServerMods(rec, query) {
  const loader = loaderOf(rec);
  if (!loader) throw new Error('原版服务端不支持模组，Paper 支持插件、Fabric 支持模组');
  return modrinth.searchMods(query || '', rec.mcVersion || '', loader, 20, loader === 'paper' ? 'plugin' : 'mod');
}

async function installServerMod(rec, file, onProgress) {
  const sub = modDirOf(rec);
  if (!sub) throw new Error('原版服务端不支持模组，Paper 支持插件、Fabric 支持模组');
  const name = path.basename(String((file && file.name) || ''));
  if (!name || !/\.jar$/i.test(name)) throw new Error('只能安装 .jar 文件');
  if (!file.url) throw new Error('下载信息不完整');
  const dir = path.join(serverDir(rec), sub);
  fs.mkdirSync(dir, { recursive: true });
  await downloadFile(mirrorUrl(file.url), path.join(dir, name), null, undefined, onProgress, {
    label: name,
    log: true,
  });
  logger.info(`一键开服：已给「${rec.name}」安装 ${name}`);
  return modItems(rec);
}

/* ---------------- 客户端整合包 ---------------- */

async function exportPack(rec, opts = {}) {
  const dir = serverDir(rec);
  const packDir = path.join(dir, 'client-pack');
  fs.mkdirSync(packDir, { recursive: true });
  const entries = [];

  // 只有 Fabric 服务端的 mods 才是客户端也要装的模组；Paper 的插件不往客户端塞
  if (opts.withMods !== false && rec.type === 'fabric') {
    const modsDir = path.join(dir, 'mods');
    if (fs.existsSync(modsDir)) {
      for (const f of fs.readdirSync(modsDir)) {
        if (!/\.jar$/i.test(f)) continue;   // 跳过 .jar.disabled
        entries.push({ name: `mods/${f}`, path: path.join(modsDir, f) });
      }
    }
  }

  if (opts.shaderInstanceId) {
    const inst = (config.get('instances') || {})[opts.shaderInstanceId];
    if (!inst) throw new Error('所选实例不存在');
    const gameDir = inst.gameDir || config.get('gameDir');
    for (const e of collectDir(path.join(gameDir, 'shaderpacks'))) {
      if (path.basename(e.name).startsWith('.')) continue;
      entries.push({ name: `shaderpacks/${e.name}`, path: e.path });
    }
  }

  const loader = loaderOf(rec);
  const addr = addresses(rec.port)[0] || `127.0.0.1:${rec.port}`;
  const readme = [
    `${rec.name} · 客户端整合包`,
    '',
    `Minecraft 版本：${rec.mcVersion || '未知'}`,
    `服务端类型：${loader === 'fabric' ? 'Fabric' : loader === 'paper' ? 'Paper' : '原版'}`,
    `联机地址：${addr}`,
    '',
    '安装方法：',
    '1. 用对应版本的 Minecraft 启动游戏（Fabric 服需先装同版本 Fabric Loader）',
    '2. 把压缩包里 mods 文件夹的内容放进游戏目录的 mods 文件夹',
    '3. 把 shaderpacks 文件夹的内容放进游戏目录的 shaderpacks 文件夹（需要 Iris 或 OptiFine）',
    '4. 启动游戏 → 多人游戏 → 添加服务器 → 填入上面的联机地址',
    '',
    opts.note ? `房主留言：${opts.note}` : '',
  ].join('\r\n');
  entries.push({ name: 'README.txt', data: Buffer.from(readme, 'utf8') });

  const safe = String(rec.name || '服务器').replace(/[\\/:*?"<>|]/g, '_').replace(/[.\s]+$/, '').trim() || '服务器';
  const out = path.join(packDir, `${safe}-客户端整合包.zip`);
  createZip(out, entries);
  Promise.resolve(shell.openPath(packDir)).catch(() => {});
  logger.info(`一键开服：已导出客户端整合包「${out}」`);
  return { path: out };
}

/* ---------------- 客户端光影 ---------------- */

async function searchShaders(query, mcVersion) {
  return modrinth.searchMods(query || '', mcVersion || '', null, 20, 'shader');
}

async function installShader(file, instanceId, onProgress) {
  const inst = (config.get('instances') || {})[instanceId];
  if (!inst) throw new Error('所选实例不存在');
  const name = path.basename(String((file && file.name) || ''));
  if (!name) throw new Error('文件名无效');
  if (!file.url) throw new Error('下载信息不完整');
  const gameDir = inst.gameDir || config.get('gameDir');
  const dir = path.join(gameDir, 'shaderpacks');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, name);
  await downloadFile(mirrorUrl(file.url), dest, null, undefined, onProgress, {
    label: name,
    log: true,
  });
  content.enableShaderPack(gameDir, name);
  logger.info(`一键开服：已给实例「${inst.name || instanceId}」安装并启用光影「${name}」`);
  return { path: dest, name, gameDir };
}

/* ---------------- 下载地址解析 ---------------- */

async function fetchJson(url) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(mirrorUrl(url), { headers: UA, signal: AbortSignal.timeout(15000) });
      if (res.ok) return res.json();
      last = new Error(`HTTP ${res.status}（${url}）`);
      // 4xx 换源也没用，直接报；5xx / 408 / 429 等重试
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw last;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
  }
  throw last || new Error(`请求失败（${url}）`);
}

/** 下载长文本元数据（Maven metadata.xml 之类），超时/重试避免卡住开服弹窗 */
async function fetchText(url) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(mirrorUrl(url), { headers: UA, signal: AbortSignal.timeout(15000) });
      if (res.ok) return res.text();
      last = new Error(`HTTP ${res.status}（${url}）`);
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw last;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
  }
  throw last || new Error(`请求失败（${url}）`);
}

/** vanilla：官方 version manifest → 版本详情里的 downloads.server（走镜像） */
async function vanillaCore(mcVersion) {
  const manifest = await getManifest();
  const entry = (manifest.versions || []).find((v) => v.id === mcVersion);
  if (!entry) throw new Error(`官方清单里找不到版本 ${mcVersion}`);
  const detail = await getVersionDetail(entry);
  const server = detail.downloads && detail.downloads.server;
  if (!server || !server.url) throw new Error(`${mcVersion} 没有独立服务端核心`);
  return { url: server.url, sha1: server.sha1 || null };
}

/** Fabric：meta 接口直接拼出一个开箱即用的整合服务端 jar */
async function fabricCore(mcVersion, loaderVersion) {
  const loaders = await fetchJson(`https://meta.fabricmc.net/v2/versions/loader/${mcVersion}`);
  const list = Array.isArray(loaders) ? loaders : [];
  const picked = loaderVersion
    ? list.find((l) => l.loader && l.loader.version === loaderVersion)
    : null;
  const loader = picked || list.find((l) => l.loader && l.loader.stable) || list[0];
  if (!loader) throw new Error(`${mcVersion} 暂无 Fabric 服务端，请换一个游戏版本`);
  const installers = await fetchJson('https://meta.fabricmc.net/v2/versions/installer');
  const installer = (installers || []).find((i) => i.stable) || (installers || [])[0];
  if (!installer) throw new Error('获取 Fabric 安装器版本失败');
  const lv = loader.loader.version;
  return {
    url: `https://meta.fabricmc.net/v2/versions/loader/${mcVersion}/${lv}/${installer.version}/server/jar`,
    sha1: null,
    note: `loader ${lv}`,
  };
}

/** Paper：fill v3 接口拿指定 build（不传则最新）的 server:default 下载（旧 v2 接口已于 2024 年底停服） */
async function paperCore(mcVersion, build) {
  const v = await fetchJson(`https://fill.papermc.io/v3/projects/paper/versions/${mcVersion}`);
  const builds = (v.builds || []).map((b) => String(b));
  const wanted = build && builds.includes(String(build)) ? String(build) : builds[0];
  if (!wanted) throw new Error(`${mcVersion} 暂无 Paper 构建，请换一个游戏版本`);
  const b = await fetchJson(`https://fill.papermc.io/v3/projects/paper/versions/${mcVersion}/builds/${wanted}`);
  const dl = b.downloads && (b.downloads['server:default'] || Object.values(b.downloads)[0]);
  if (!dl || !dl.url) throw new Error('Paper 下载信息不完整');
  return { url: dl.url, sha1: null, note: `build ${wanted}` };
}

/** Forge：官方 promotions 里取指定版本，其次 recommended，再 latest，再拼安装器地址 */
async function forgeCore(mcVersion, forgeVersion) {
  const data = await fetchJson('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json');
  const promos = data.promos || {};
  const fv = String(forgeVersion || '').trim()
    || promos[`${mcVersion}-recommended`]
    || promos[`${mcVersion}-latest`];
  if (!fv) throw new Error(`Forge 没有 ${mcVersion} 的可用服务端，请换一个版本`);
  if (!/^[0-9A-Za-z._-]+$/.test(fv)) throw new Error('Forge 版本号不合法');
  return {
    url: `https://mirror4.nyist.edu.cn/bmclapi/net/minecraftforge/forge/${mcVersion}-${fv}/forge-${mcVersion}-${fv}-installer.jar`,
    alt: `https://maven.minecraftforge.net/net/minecraftforge/forge/${mcVersion}-${fv}/forge-${mcVersion}-${fv}-installer.jar`,
    version: fv,
    note: `forge ${fv}`,
  };
}

/**
 * NeoForge：优先用 BMCLAPI 的版本列表（含 26.3 的 26.3.0.x 新命名），
 * 取对应 MC 版本分支的最新正式版；列表不可用时退回官方 Maven 元数据。
 */
async function neoforgeCore(mcVersion, neoVersion) {
  const v = String(mcVersion).trim();
  try {
    const rows = await fetchJson(`https://bmclapi2.bangbang93.com/neoforge/list/${encodeURIComponent(v)}`);
    const entries = (rows || []).filter((x) => x && x.version);
    if (!entries.length) throw new Error(`NeoForge 没有 ${v} 的可用服务端，请换一个版本`);
    entries.sort((a, b) => String(a.version).localeCompare(String(b.version), undefined, { numeric: true }));
    const picked = neoVersion
      ? entries.find((x) => String(x.version) === String(neoVersion))
      : entries[entries.length - 1];
    if (!picked) throw new Error(`NeoForge ${v} 没有版本 ${neoVersion}`);
    const pathPart = picked.installerPath || `/maven/net/neoforged/neoforge/${picked.version}/neoforge-${picked.version}-installer.jar`;
    const url = /^https?:\/\//i.test(pathPart)
      ? pathPart
      : `https://bmclapi2.bangbang93.com${pathPart.startsWith('/') ? '' : '/'}${pathPart}`;
    return { url, version: String(picked.version), note: `neoforge ${picked.version}` };
  } catch (e) {
    // BMCLAPI 列表不可用时退回官方 Maven；26.3 起版本号是 26.3.0.x
    if (!/fetch|network|HTTP|NeoForge 没有|没有版本/i.test(String(e.message || ''))) throw e;
    const xml = await fetchText('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml');
    const modern = /^(\d+)\.(\d+)\./.exec(v);
    const legacy = /^1\.(\d+)(?:\.(\d+))?$/.exec(v);
    const prefix = modern ? `${modern[1]}.${modern[2]}.` : legacy ? `${legacy[1]}.${legacy[2] || '0'}.` : '';
    if (!prefix) throw new Error(`NeoForge 没有 ${v} 的可用服务端`);
    const vers = [...xml.matchAll(/<version>([^<]+)<\/version>/g)]
      .map((x) => x[1])
      .filter((x) => !/beta|alpha/i.test(x) && x.startsWith(prefix));
    if (!vers.length) throw new Error(`NeoForge 没有 ${v} 的可用服务端`);
    vers.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const wanted = String(neoVersion || '').trim();
    if (wanted && !vers.includes(wanted)) throw new Error(`NeoForge ${v} 没有版本 ${wanted}`);
    const nv = wanted || vers[vers.length - 1];
    return {
      url: `https://maven.neoforged.net/releases/net/neoforged/neoforge/${nv}/neoforge-${nv}-installer.jar`,
      version: nv,
      note: `neoforge ${nv}`,
    };
  }
}

/** 一条服务端类型探测结果：ok=false 时 reason 要能直接给玩家看 */
function typeEntry(id, ok, reason, versions, latest, note) {
  const meta = TYPE_META[id];
  return {
    id,
    name: meta.name,
    desc: meta.desc,
    ok: !!ok,
    reason: ok ? '' : (reason || '当前版本不可用'),
    versions: (versions || []).map(String).filter(Boolean),
    latest: latest ? String(latest) : '',
    note: note || '',
  };
}

async function vanillaType(mcVersion) {
  const manifest = await getManifest();
  const entry = (manifest.versions || []).find((v) => v.id === mcVersion);
  if (!entry) return typeEntry('vanilla', false, '官方版本清单里没有这个版本');
  const detail = await getVersionDetail(entry);
  const server = detail.downloads && detail.downloads.server;
  if (!server || !server.url) return typeEntry('vanilla', false, '这个版本没有官方独立服务端');
  return typeEntry('vanilla', true, '', [], '', '官方服务端');
}

async function paperType(mcVersion) {
  const v = await fetchJson(`https://fill.papermc.io/v3/projects/paper/versions/${mcVersion}`);
  const builds = (v.builds || []).map((b) => String(b));
  if (!builds.length) return typeEntry('paper', false, `${mcVersion} 暂无 Paper 构建`);
  const support = v.version && v.version.support && v.version.support.status;
  return typeEntry('paper', true, '', builds.slice(0, 40), builds[0],
    support === 'UNSUPPORTED' ? '旧版本，仍可下载构建' : `最新 build ${builds[0]}`);
}

async function fabricType(mcVersion) {
  const list = await fetchJson(`https://meta.fabricmc.net/v2/versions/loader/${mcVersion}`);
  const rows = Array.isArray(list) ? list : [];
  if (!rows.length) return typeEntry('fabric', false, `${mcVersion} 暂无 Fabric 服务端`);
  const stable = rows.filter((x) => x.loader && x.loader.stable).map((x) => x.loader.version);
  const all = rows.filter((x) => x.loader && x.loader.version).map((x) => x.loader.version);
  const versions = [...new Set([...stable, ...all])].slice(0, 40);
  return typeEntry('fabric', true, '', versions, versions[0] || '',
    versions[0] ? `最新 loader ${versions[0]}` : '');
}

async function forgeType(mcVersion) {
  const data = await fetchJson('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json');
  const promos = data.promos || {};
  const fv = promos[`${mcVersion}-recommended`] || promos[`${mcVersion}-latest`];
  if (!fv) return typeEntry('forge', false, `Forge 没有 ${mcVersion} 的可用服务端`);
  let list = [];
  try {
    const rows = await fetchJson(`https://bmclapi2.bangbang93.com/forge/minecraft/${encodeURIComponent(mcVersion)}`);
    list = (rows || []).map((x) => String(x.version || '')).filter(Boolean);
  } catch { /* BMCL 列表失败时只保留官方推荐版本 */ }
  list = [...new Set(list)];
  list.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  list.reverse();
  if (!list.includes(fv)) list.unshift(fv);
  return typeEntry('forge', true, '', list.slice(0, 40), fv, `forge ${fv}`);
}

async function neoforgeType(mcVersion) {
  try {
    const rows = await fetchJson(`https://bmclapi2.bangbang93.com/neoforge/list/${encodeURIComponent(mcVersion)}`);
    const versions = (rows || [])
      .map((x) => String(x.version || '').trim())
      .filter(Boolean);
    if (versions.length) {
      versions.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      versions.reverse();
      return typeEntry('neoforge', true, '', versions.slice(0, 40), versions[0], `neoforge ${versions[0]}`);
    }
  } catch { /* 官方源不可达时再走下面的 Maven 兜底 */ }
  const xml = await fetchText('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml');
  const modern = /^(\d+)\.(\d+)\./.exec(mcVersion);
  const legacy = /^1\.(\d+)(?:\.(\d+))?$/.exec(mcVersion);
  const prefix = modern ? `${modern[1]}.${modern[2]}.` : legacy ? `${legacy[1]}.${legacy[2] || '0'}.` : '';
  if (!prefix) return typeEntry('neoforge', false, `NeoForge 没有 ${mcVersion} 的可用服务端`);
  const vers = [...xml.matchAll(/<version>([^<]+)<\/version>/g)]
    .map((x) => x[1])
    .filter((v) => !/beta|alpha/i.test(v) && v.startsWith(prefix));
  if (!vers.length) return typeEntry('neoforge', false, `NeoForge 没有 ${mcVersion} 的可用服务端`);
  vers.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const versions = vers.reverse().slice(0, 40);
  return typeEntry('neoforge', true, '', versions, versions[0], `neoforge ${versions[0]}`);
}

/**
 * 某个 MC 版本可用的服务端类型与加载器版本。
 * 前端弹窗用它动态生成下拉，避免再出现「26.3 + NeoForge」这种必然失败组合。
 */
async function serverTypeCatalog(mcVersion) {
  const v = String(mcVersion || '').trim();
  if (!v) return { mcVersion: '', types: [] };
  const cached = typesCache.get(v);
  if (cached && Date.now() - cached.at < TYPES_CACHE_TTL) return cached.value;

  const probes = [
    ['vanilla', vanillaType],
    ['paper', paperType],
    ['fabric', fabricType],
    ['forge', forgeType],
    ['neoforge', neoforgeType],
  ];
  const results = await Promise.allSettled(probes.map(([, fn]) => fn(v)));
  const types = results.map((r, i) => {
    const id = probes[i][0];
    if (r.status === 'fulfilled') return r.value;
    const msg = (r.reason && r.reason.message) || String(r.reason || '探测失败');
    return typeEntry(id, false, msg.length > 120 ? `${msg.slice(0, 120)}…` : msg);
  });
  const value = { mcVersion: v, types };
  typesCache.set(v, { at: Date.now(), value });
  return value;
}


function runInstaller(javaPath, installer, dir) {
  return new Promise((resolve, reject) => {
    const child = spawn(javaPath, ['-jar', installer, '--installServer', dir, '--offline'], {
      cwd: dir,
      windowsHide: true,
    });
    let tail = '';
    const onData = (d) => { tail = (tail + String(d)).slice(-4000); };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(tail);
      else reject(new Error(`安装器退出码 ${code}：${tail.slice(-600)}`));
    });
  });
}

/** 安装完成后找到启动方式：优先 args 文件（1.17+），老版本是单个 jar */
function detectForgeLaunch(type, mcVersion, dir, loaderVersion) {
  const libDir = type === 'forge'
    ? path.join('libraries', 'net', 'minecraftforge', 'forge', `${mcVersion}-${loaderVersion}`)
    : path.join('libraries', 'net', 'neoforged', 'neoforge', loaderVersion);
  for (const name of ['win_args.txt', 'unix_args.txt']) {
    const rel = path.join(libDir, name);
    if (fs.existsSync(path.join(dir, rel))) return { argsFile: rel.split(path.sep).join('/') };
  }
  const jars = fs.readdirSync(dir).filter((n) => /^(forge|neoforge)-.+\.jar$/i.test(n) && !/installer/i.test(n));
  if (jars.length) return { launchJar: jars[0] };
  return null;
}

/**
 * 开服需要指定版本的 Java：先找现成的，找不到就自动下载 Adoptium JRE。
 * Forge/NeoForge 安装器必须用 Java 跑；26.x 服务端需要 Java 25，不能拿 Java 21 凑。
 */
async function ensureJava(mcVersion, onProgress = () => {}) {
  const need = java.requiredJava(mcVersion);
  const required = need.major;
  const configured = config.get('javaPath');
  if (configured && fs.existsSync(configured)) {
    const info = await java.versionInfo(configured).catch(() => null);
    if (info && info.major >= required && (required < 17 || info.bits !== 32)) return configured;
  }
  const javas = await java.listJavas();
  const candidates = javas
    .filter((j) => j && j.major >= required && (required < 17 || j.bits !== 32))
    .sort((a, b) => (a.major - b.major) || ((b.bits || 0) - (a.bits || 0)));
  if (candidates.length) return candidates[0].path;

  onProgress(`未找到 Java ${required}，正在自动下载…`);
  logger.info(`一键开服：未找到 Java ${required}，开始自动下载`);
  try {
    const installed = await java.install(required, (p) => {
      if (!p) return;
      if (p.stage === 'extract') {
        onProgress(`正在安装 Java ${required}（解压 ${p.percent || 0}%）…`, p);
      } else {
        onProgress(`正在下载 Java ${required}（${p.percent || 0}%）…`, p);
      }
    });
    if (!installed || !installed.path || !fs.existsSync(installed.path)) {
      throw new Error('安装完成后没有找到 java 可执行文件');
    }
    return installed.path;
  } catch (e) {
    throw new Error(`自动下载 Java ${required} 失败：${(e && e.message) || e}。也可以在设置页手动下载 Java ${required}`);
  }
}

/** 下载并安装 Forge / NeoForge 服务端，把启动方式写回 rec */

/**
 * NeoForge / Forge 的官方 Maven 在国内经常连不上，安装器跑到一半就 SSL 超时。
 * 安装器本身支持“本地已有库就跳过下载”，所以先按安装器里的 version.json、启动参数和
 * processor classpath 把库全部放到 libraries/，再离线跑安装器。
 * 国内可用的镜像：南阳理工学院开源镜像站（同步了 BMCLAPI 的 maven 目录）。
 */
const FORGE_MIRROR = 'https://mirror4.nyist.edu.cn/bmclapi';

function mavenPathForCoord(coord) {
  const raw = String(coord || '').trim();
  if (!raw) return '';
  const extMatch = raw.match(/@(jar|zip)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'jar';
  const body = extMatch ? raw.slice(0, -extMatch[0].length) : raw;
  const parts = body.split(':');
  if (parts.length < 3) return '';
  const [group, artifact, version, classifier] = parts;
  const dir = group.split('.').join('/');
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.${ext}`;
  return `${dir}/${artifact}/${version}/${file}`;
}

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function sha1File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * 把安装器需要的依赖提前落到 dir/libraries，避免安装器联网下载时卡死。
 * 返回下载失败的相对路径数组，调用方可以提示但继续尝试安装器。
 */
async function prepareForgeRuntime(type, mcVersion, dir, installer, loaderVersion, onProgress = () => {}) {
  const tmp = path.join(dir, `.installer-files-${Date.now()}`);
  fs.mkdirSync(tmp, { recursive: true });
  const rels = new Map(); // 相对 path → 官方 URL（用于镜像也失败时最后兜底）
  try {
    await extractZip(installer, { dir: tmp });

    const versionFile = path.join(tmp, 'version.json');
    const profileFile = path.join(tmp, 'install_profile.json');
    const version = readJsonSafe(versionFile);
    const profile = readJsonSafe(profileFile);

    const addRel = (rel, url) => {
      if (!rel || /^https?:/i.test(rel)) return;
      const clean = String(rel).replace(/\\/g, '/').replace(/^\/+/, '');
      if (!rels.has(clean)) rels.set(clean, url || '');
    };

    if (version) {
      for (const lib of (version.libraries || [])) {
        const art = lib && lib.downloads && lib.downloads.artifact;
        if (art && art.path) addRel(art.path, art.url);
        else if (lib && lib.name) addRel(mavenPathForCoord(lib.name), '');
      }
    }
    if (profile) {
      for (const lib of (profile.libraries || [])) {
        const art = lib && lib.downloads && lib.downloads.artifact;
        if (art && art.path) addRel(art.path, art.url);
        else if (lib && lib.name) addRel(mavenPathForCoord(lib.name), '');
      }
      for (const pr of (profile.processors || [])) {
        for (const cp of (pr.classpath || [])) addRel(mavenPathForCoord(cp), '');
      }
    }

    // 启动参数里的 classpath 是最完整的运行时库清单（含 lwjgl-sdl 等 version.json 没列出的）
    for (const name of ['win_args.txt', 'unix_args.txt']) {
      let text = '';
      try { text = fs.readFileSync(path.join(tmp, 'data', name), 'utf8'); } catch { continue; }
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (String(lines[i]).trim() !== '-classpath') continue;
        const cp = lines[i + 1] || '';
        for (const part of cp.split(name === 'win_args.txt' ? ';' : ':')) {
          const p = part.trim();
          if (!p.startsWith('libraries/')) continue;
          addRel(p.slice('libraries/'.length), '');
        }
      }
    }

    // 安装器会检查这两个包，缺了直接报 “These libraries failed to download”
    if (type === 'neoforge') {
      const ver = String(loaderVersion || '').trim();
      if (ver) addRel(`net/neoforged/neoforge/${ver}/neoforge-${ver}-universal.jar`, '');
    } else {
      const ver = String(loaderVersion || '').trim();
      if (ver) {
        const full = `${mcVersion}-${ver}`;
        addRel(`net/minecraftforge/forge/${full}/forge-${full}-universal.jar`, '');
      }
    }

    // Minecraft 服务端 jar：BMCLAPI 有完整版本文件，安装器用它在本地解出全部原版库
    // Forge 1.13+ 的 install_profile 要的是 *-bundled.jar（官方 server.jar 就是 bundler），
    // 文件名不对安装器会自己去下、然后报 invalid checksum。
    const serverNames = type === 'forge'
      ? [`server-${mcVersion}-bundled.jar`, `server-${mcVersion}.jar`]
      : [`server-${mcVersion}.jar`];
    const serverRel = `net/minecraft/server/${mcVersion}/${serverNames[0]}`;
    const serverDst = path.join(dir, 'libraries', serverRel);
    if (!fs.existsSync(serverDst) || fs.statSync(serverDst).size === 0) {
      fs.mkdirSync(path.dirname(serverDst), { recursive: true });
      onProgress(`正在下载 MC ${mcVersion} 服务端本体…`);
      const serverUrls = [];
      // 官方 piston-data 在国内实测比 BMCL 的 /version/.../server 快很多（后者有时只有几十 KB/s）
      try {
        const man = await getManifest();
        const entry = ((man && man.versions) || []).find((v) => v && v.id === mcVersion);
        if (entry) {
          const detail = await getVersionDetail(entry);
          const srv = detail && detail.downloads && detail.downloads.server;
          if (srv && srv.url) {
            // BMCL 的对象直链（不再经过 /version/.../server 的 302）实测最快，优先用它
            if (srv.sha1) {
              serverUrls.push({
                url: `https://bmclapi2.bangbang93.com/v1/objects/${srv.sha1}/server.jar`,
                sha1: srv.sha1,
                size: srv.size || 0,
              });
            }
            serverUrls.push({ url: srv.url, sha1: srv.sha1 || null, size: srv.size || 0, direct: true });
          }
        }
      } catch (e) {
        logger.warn(`读取 MC ${mcVersion} 官方服务端地址失败：${e && e.message || e}`);
      }
      serverUrls.push({
        url: `https://bmclapi2.bangbang93.com/version/${encodeURIComponent(mcVersion)}/server`,
      });
      serverUrls.push({
        url: `https://bmclapi2.bangbang93.com/version/${encodeURIComponent(mcVersion)}/server.jar`,
      });
      let ok = false;
      for (const item of serverUrls) {
        try {
          if (item.direct) {
            // 官方地址走 family:4 的 https 下载：Electron 的全局 fetch 在部分网络下会卡在
            // IPv6/TLS 握手上，表现为 .part 长时间不动。
            try { fs.rmSync(serverDst, { force: true }); } catch { /* ignore */ }
            await java.httpDownload(item.url, serverDst, 0, null);
            const actual = await sha1File(serverDst);
            if (actual !== item.sha1) throw new Error('SHA1 校验失败');
            ok = true;
          } else {
            // 非官方源没有 sha1：先删掉可能残留的半截文件，否则 downloadFile 会把它当成已完成
            if (fs.existsSync(serverDst)) fs.rmSync(serverDst, { force: true });
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 120000);
            try {
              const downloaded = await downloadFile(item.url, serverDst, item.sha1 || null, ctrl.signal, undefined, { label: `MC ${mcVersion} 服务端`, log: false, raw: true });
              if (downloaded === true && fs.existsSync(serverDst) && fs.statSync(serverDst).size > 0) ok = true;
              else throw new Error('下载完成但文件不完整');
            } finally {
              clearTimeout(timer);
            }
          }
          if (ok) {
            if (item.size) {
              const st = fs.statSync(serverDst);
              if (st.size !== item.size) {
                try { fs.rmSync(serverDst, { force: true }); } catch { /* ignore */ }
                throw new Error(`文件大小不对（${st.size}/${item.size}）`);
              }
            }
            if (item.sha1) {
              const actual = await sha1File(serverDst);
              if (actual !== item.sha1) {
                try { fs.rmSync(serverDst, { force: true }); } catch { /* ignore */ }
                throw new Error('SHA1 校验失败');
              }
            }
            break;
          }
        } catch (e) {
          try { if (fs.existsSync(serverDst) && fs.statSync(serverDst).size > 0) fs.rmSync(serverDst, { force: true }); } catch { /* ignore */ }
          logger.warn(`下载 MC ${mcVersion} 服务端失败：${e && e.message || e}`);
        }
      }
      if (!ok) throw new Error(`无法下载 MC ${mcVersion} 服务端本体，请检查网络或换源`);
    }
    for (const name of serverNames.slice(1)) {
      const alt = path.join(dir, 'libraries', `net/minecraft/server/${mcVersion}/${name}`);
      if (!fs.existsSync(alt) || fs.statSync(alt).size === 0) {
        fs.copyFileSync(serverDst, alt);
      }
    }

    const failed = [];
    const list = [...rels.keys()];
    let done = 0;
    const worker = async () => {
      while (true) {
        const rel = list.shift();
        if (!rel) return;
        const dst = path.join(dir, 'libraries', rel);
        done += 1;
        if (done % 10 === 1 || done === rels.size) {
          onProgress(`正在准备服务端依赖（${done}/${rels.size}）…`);
        }
        if (fs.existsSync(dst)) {
          try {
            const st = fs.statSync(dst);
            if (st.isFile() && st.size > 0) continue;
            fs.rmSync(dst, { recursive: true, force: true });
          } catch { /* 读不到就让下载重试 */ }
        }
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        const urls = [
          `${FORGE_MIRROR}/${rel}`,
          `https://bmclapi2.bangbang93.com/maven/${rel}`,
          rels.get(rel) || '',
          `https://maven.aliyun.com/repository/public/${rel}`,
        ].filter(Boolean);
        let ok = false;
        for (const u of urls) {
          try {
            await downloadFile(u, dst, null, undefined, undefined, { label: path.basename(rel), log: false });
            ok = true;
            break;
          } catch { /* 换下一个源 */ }
        }
        if (!ok) failed.push(rel);
      }
    };
    await Promise.all(Array.from({ length: 4 }, () => worker()));
    if (failed.length) {
      logger.warn(`以下服务端依赖没有下载成功：${failed.slice(0, 6).join('、')}${failed.length > 6 ? '…' : ''}`);
    }
    return failed;
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/**
 * NeoForge 生成的 win_args 把 Linux / macOS 的 netty 原生库也塞进了 classpath。
 * Windows 上加载这些 native 会报 “Could not initialize class …epoll/kqueue.Native”，
 * 日志里一大片红字，虽然不影响开服但很吓人。启动前把这两类跨平台 native 去掉。
 */
function pruneWindowsForgeArgs(dir, argsFile) {
  if (process.platform !== 'win32') return;
  const file = path.join(dir, argsFile);
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (String(lines[i]).trim() !== '-classpath') continue;
    const cp = lines[i + 1] || '';
    const kept = cp.split(';').filter((p) =>
      !/netty-transport-native-(epoll|kqueue)/i.test(p));
    lines[i + 1] = kept.join(';');
    break;
  }
  try { fs.writeFileSync(file, lines.join('\n'), 'utf8'); } catch { /* 写失败不影响启动 */ }
}

async function obtainForgeJar(type, mcVersion, dir, rec, onProgress, loaderVersion) {
  onProgress('正在解析服务端下载地址…');
  const core = type === 'forge' ? await forgeCore(mcVersion, loaderVersion) : await neoforgeCore(mcVersion, loaderVersion);
  const installer = path.join(dir, `${type}-installer.jar`);
  onProgress(`正在下载 ${type} 安装器（${core.note}）…`);
  try {
    await downloadFile(core.url, installer, null, undefined, (p) => {
      onProgress('正在下载安装器…', p);
    }, { label: `${type} 安装器 ${mcVersion}`, log: true });
  } catch (e) {
    if (!core.alt) throw e;
    logger.warn(`${type} 安装器镜像下载失败，改走官方源：${e && e.message || e}`);
    await downloadFile(core.alt, installer, null, undefined, (p) => {
      onProgress('正在下载安装器…', p);
    }, { label: `${type} 安装器 ${mcVersion}`, log: true });
  }
  onProgress('正在准备服务端依赖…');
  await prepareForgeRuntime(type, mcVersion, dir, installer, core.version, onProgress);
  const javaPath = await ensureJava(mcVersion, onProgress);
  onProgress('正在运行安装器（首次需要几分钟）…');
  try {
    await runInstaller(javaPath, installer, dir);
  } finally {
    try { fs.rmSync(installer, { force: true }); } catch { /* 清理失败不影响 */ }
  }
  const launch = detectForgeLaunch(type, mcVersion, dir, core.version);
  if (!launch) throw new Error('安装器已执行完，但没有找到启动文件，请查看服务器目录');
  if (launch.argsFile) pruneWindowsForgeArgs(dir, launch.argsFile);
  Object.assign(rec, launch);
  if (!rec.loaderVersion) rec.loaderVersion = core.version;
  onProgress('服务端核心安装完成');
}

/* ---------------- 配置文件落盘 ---------------- */

function writeEula(dir) {
  fs.writeFileSync(
    path.join(dir, 'eula.txt'),
    '# 由星云启动器一键开服生成（即代表你已同意 https://aka.ms/MinecraftEULA）\neula=true\n',
    'utf8',
  );
}

/** server.properties 按 ISO-8859-1 读取，非 ASCII 要转成 \uXXXX，否则中文 MOTD 乱码 */
function propEscape(text) {
  return String(text).replace(/[^\x20-\x7E]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
}

/** 已存在则只更新关键键，保留玩家手改的其他项 */
function writeProperties(dir, s) {
  const file = path.join(dir, 'server.properties');
  const want = {
    'server-port': String(s.port),
    'online-mode': 'false',   // 离线账号的朋友也能进
    motd: propEscape(s.motd || `§b${s.name} §7- by 星云启动器`),
  };
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/); } catch { /* 首次创建 */ }
  const seen = new Set();
  const out = lines.map((line) => {
    const m = /^([^=\s#][^=]*)=/.exec(line);
    if (!m) return line;
    const key = m[1].trim();
    if (!(key in want)) return line;
    seen.add(key);
    return `${key}=${want[key]}`;
  });
  for (const [k, v] of Object.entries(want)) {
    if (!seen.has(k)) out.push(`${k}=${v}`);
  }
  fs.writeFileSync(file, out.join('\n'), 'utf8');
}

/* ---------------- 白名单 / OP ---------------- */

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonFile(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function setProperty(rec, key, value) {
  const file = path.join(serverDir(rec), 'server.properties');
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/); } catch { /* 文件不存在就新建 */ }
  let found = false;
  const out = lines.map((line) => {
    const m = /^([^=\s#][^=]*)=/.exec(line);
    if (!m || m[1].trim() !== key) return line;
    found = true;
    return `${key}=${value}`;
  });
  if (!found) out.push(`${key}=${value}`);
  fs.writeFileSync(file, out.join('\n'), 'utf8');
}

/** 读取 server.properties（保持原始键值，数字字段交给前端判断） */
function readProperties(rec) {
  const file = path.join(serverDir(rec), 'server.properties');
  const out = {};
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^([^=\s#][^=]*)=(.*)$/.exec(line);
      if (m) out[m[1].trim()] = m[2].trim();
    }
  } catch { /* 还没生成就返回空对象 */ }
  return out;
}

/** 批量写 server.properties；只接受已知键，避免写入任意文件内容 */
const SERVER_PROP_KEYS = new Set([
  'motd', 'server-port', 'online-mode', 'difficulty', 'gamemode', 'max-players',
  'view-distance', 'simulation-distance', 'pvp', 'allow-flight', 'white-list',
  'enforce-whitelist', 'spawn-protection', 'level-name', 'hardcore', 'allow-nether',
]);
function updateProperties(rec, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (!SERVER_PROP_KEYS.has(k)) continue;
    setProperty(rec, k, String(v));
  }
  return readProperties(rec);
}

/** 修改服务器记录（名称 / 内存 / 端口），端口同时写进 server.properties */
function updateRecord(id, patch) {
  const rec = getRecord(id);
  if (!rec) throw new Error('服务器不存在');
  const p = patch || {};
  if (p.name != null && String(p.name).trim()) rec.name = String(p.name).trim();
  if (p.memoryMB != null) rec.memoryMB = Math.max(512, Number(p.memoryMB) || 4096);
  if (p.port != null) {
    const port = Math.min(65535, Math.max(1, Number(p.port) || 25565));
    rec.port = port;
    setProperty(rec, 'server-port', port);
  }
  saveRecords(records().map((x) => (x.id === id ? rec : x)));
  return decorate(rec);
}

function normalizePlayerName(name) {
  const username = String(name || '').trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(username)) {
    throw new Error('玩家名不合法（1-16 位字母、数字或下划线）');
  }
  return username;
}

/** 运行中就把命令发给服务端控制台，改完立即生效；没运行则重启后生效 */
function sendConsole(rec, cmd) {
  const entry = procs.get(rec.id);
  if (!entry) return false;
  try { entry.child.stdin.write(`${cmd}\n`); return true; } catch { return false; }
}

function readWhitelist(rec) {
  return readJsonFile(path.join(serverDir(rec), 'whitelist.json'), []);
}

function whitelistAdd(rec, name) {
  const username = normalizePlayerName(name);
  const list = readWhitelist(rec);
  if (list.some((p) => String(p.name || '').toLowerCase() === username.toLowerCase())) {
    throw new Error('该玩家已在白名单里');
  }
  list.push({ uuid: offlineUuid(username), name: username });
  writeJsonFile(path.join(serverDir(rec), 'whitelist.json'), list);
  // 加人时顺手打开白名单开关，避免加完不生效（服务器启动时读取）
  setProperty(rec, 'white-list', 'true');
  sendConsole(rec, 'whitelist reload');
  sendConsole(rec, 'whitelist on');
  return { list, live: !!procs.get(rec.id) };
}

function whitelistRemove(rec, name) {
  const username = normalizePlayerName(name);
  const list = readWhitelist(rec).filter((p) => String(p.name || '').toLowerCase() !== username.toLowerCase());
  writeJsonFile(path.join(serverDir(rec), 'whitelist.json'), list);
  sendConsole(rec, 'whitelist reload');
  return { list, live: !!procs.get(rec.id) };
}

function readOps(rec) {
  return readJsonFile(path.join(serverDir(rec), 'ops.json'), []);
}

function opsAdd(rec, name) {
  const username = normalizePlayerName(name);
  const list = readOps(rec);
  if (list.some((p) => String(p.name || '').toLowerCase() === username.toLowerCase())) {
    throw new Error('该玩家已经是管理员');
  }
  list.push({ uuid: offlineUuid(username), name: username, level: 4, bypassesPlayerLimit: false });
  writeJsonFile(path.join(serverDir(rec), 'ops.json'), list);
  sendConsole(rec, `op ${username}`);
  return { list, live: !!procs.get(rec.id) };
}

function opsRemove(rec, name) {
  const username = normalizePlayerName(name);
  const list = readOps(rec).filter((p) => String(p.name || '').toLowerCase() !== username.toLowerCase());
  writeJsonFile(path.join(serverDir(rec), 'ops.json'), list);
  sendConsole(rec, `deop ${username}`);
  return { list, live: !!procs.get(rec.id) };
}

/* ---------------- 成员管理：在线玩家 / 封禁 / 游戏模式 / 踢人 ---------------- */

function readBanned(rec) {
  return readJsonFile(path.join(serverDir(rec), 'banned-players.json'), []);
}

function readUsercache(rec) {
  return readJsonFile(path.join(serverDir(rec), 'usercache.json'), []);
}

function readServerProperty(rec, key) {
  const file = path.join(serverDir(rec), 'server.properties');
  try {
    const text = fs.readFileSync(file, 'utf8');
    const line = text.split(/\r?\n/).find((l) => new RegExp(`^\\s*${key}\\s*=`).test(l));
    return line ? line.split('=').slice(1).join('=').trim() : '';
  } catch (_) { return ''; }
}

function setServerProperty(rec, key, value) {
  const file = path.join(serverDir(rec), 'server.properties');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { /* 没有就新建 */ }
  const line = `${key}=${value}`;
  const re = new RegExp(`^\\s*${key}\\s*=.*$`, 'm');
  text = re.test(text) ? text.replace(re, line) : `${text.replace(/\s*$/, '')}\n${line}\n`;
  fs.writeFileSync(file, text, 'utf8');
}

function banAdd(rec, name, reason) {
  const username = normalizePlayerName(name);
  const list = readBanned(rec);
  if (list.some((p) => String(p.name || '').toLowerCase() === username.toLowerCase())) {
    throw new Error('该玩家已在黑名单里');
  }
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} `
    + `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} +0000`;
  list.push({
    uuid: offlineUuid(username), name: username,
    created: stamp,
    source: '星云启动器', expires: 'forever',
    reason: String(reason || '被管理员封禁').slice(0, 80),
  });
  writeJsonFile(path.join(serverDir(rec), 'banned-players.json'), list);
  if (procs.has(rec.id)) sendConsole(rec, `ban ${username} ${String(reason || '').trim()}`.trim());
  return { list, live: !!procs.get(rec.id) };
}

function banRemove(rec, name) {
  const username = normalizePlayerName(name);
  const list = readBanned(rec).filter((p) => String(p.name || '').toLowerCase() !== username.toLowerCase());
  writeJsonFile(path.join(serverDir(rec), 'banned-players.json'), list);
  if (procs.has(rec.id)) sendConsole(rec, `pardon ${username}`);
  return { list, live: !!procs.get(rec.id) };
}

function consoleOnly(rec, cmd) {
  if (!procs.has(rec.id)) throw new Error('服务器未运行，这个操作需要服务器在线');
  if (!sendConsole(rec, cmd)) throw new Error('命令发送失败，服务器可能正在退出');
}

// 服务器状态采样最多只带 12 个名字；用控制台 list 拿全量在线名单
async function consoleOnlineNames(rec) {
  const entry = procs.get(rec.id);
  if (!entry || !entry.ready) return null;
  const start = entry.log.length;
  if (!sendConsole(rec, 'list')) return null;
  for (let i = 0; i < 15; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    const lines = entry.log.slice(start);
    for (let j = lines.length - 1; j >= 0; j -= 1) {
      const m = String(lines[j]).match(/(?:players online|玩家在线|人在线)\s*[::：]\s*(.*)$/i);
      if (!m) continue;
      const tail = m[1].replace(/§./g, '').replace(/\[[^\]]*\]/g, '').trim();
      if (!tail) return [];
      return tail.split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 200);
    }
  }
  return null;
}

async function memberList(rec) {
  const ops = readOps(rec);
  const whites = readWhitelist(rec);
  const bans = readBanned(rec);
  const cache = readUsercache(rec);
  const running = !!procs.get(rec.id);
  let onlineNames = [];
  let onlineCount = 0;
  let maxPlayers = 0;
  let pinged = false;

  if (running) {
    const res = await serverping.ping(`127.0.0.1:${rec.port || 25565}`).catch(() => null);
    if (res && res.online) {
      pinged = true;
      onlineNames = (res.players && res.players.sample) || [];
      onlineCount = (res.players && res.players.online) || onlineNames.length;
      maxPlayers = (res.players && res.players.max) || 0;
    }
    const full = await consoleOnlineNames(rec);
    if (full) {
      onlineNames = full;
      onlineCount = full.length;
    }
  }

  const map = new Map();
  const ensure = (name) => {
    const key = String(name || '').toLowerCase();
    if (!key) return null;
    if (!map.has(key)) {
      map.set(key, { name, online: false, op: false, whitelist: false, banned: false, reason: '' });
    }
    return map.get(key);
  };
  for (const p of cache) ensure(p && p.name);
  for (const p of whites) { const row = ensure(p && p.name); if (row) row.whitelist = true; }
  for (const p of ops) { const row = ensure(p && p.name); if (row) { row.op = true; row.level = p.level; } }
  for (const p of bans) {
    const row = ensure(p && p.name);
    if (row) { row.banned = true; row.reason = p.reason || ''; }
  }
  for (const name of onlineNames) { const row = ensure(name); if (row) row.online = true; }

  return {
    running, pinged, onlineCount, maxPlayers, onlineList: onlineNames,
    whitelistEnabled: readServerProperty(rec, 'white-list') === 'true',
    players: Array.from(map.values()).sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name)),
  };
}

async function memberAction(rec, action, name, value) {
  const actName = String(action || '');
  if (actName === 'whitelist-on' || actName === 'whitelist-off') {
    setServerProperty(rec, 'white-list', actName === 'whitelist-on' ? 'true' : 'false');
    if (procs.has(rec.id)) consoleOnly(rec, actName === 'whitelist-on' ? 'whitelist on' : 'whitelist off');
    return memberList(rec);
  }
  const username = normalizePlayerName(name);
  switch (actName) {
    case 'op': opsAdd(rec, username); break;
    case 'deop': opsRemove(rec, username); break;
    case 'whitelist-add': whitelistAdd(rec, username); break;
    case 'whitelist-remove': whitelistRemove(rec, username); break;
    case 'ban': banAdd(rec, username, value); break;
    case 'unban': banRemove(rec, username); break;
    case 'kick':
      consoleOnly(rec, `kick ${username}`);
      break;
    case 'gamemode': {
      const mode = String(value || '');
      if (!['survival', 'creative', 'adventure', 'spectator'].includes(mode)) throw new Error('游戏模式不合法');
      consoleOnly(rec, `gamemode ${mode} ${username}`);
      break;
    }
    default: throw new Error('未知的成员操作');
  }
  return memberList(rec);
}

/* ---------------- 创建 ---------------- */

async function obtainJar(type, mcVersion, dest, onProgress, loaderVersion) {
  onProgress('正在解析服务端下载地址…');
  const core = type === 'fabric' ? await fabricCore(mcVersion, loaderVersion)
    : type === 'paper' ? await paperCore(mcVersion, loaderVersion)
    : await vanillaCore(mcVersion);
  const text = `正在下载服务端核心${core.note ? `（${core.note}）` : ''}…`;
  onProgress(text);
  await downloadFile(core.url, dest, core.sha1 || undefined, undefined, (p) => {
    onProgress(text, p);
  }, { label: `服务端核心 ${type} ${mcVersion}`, log: true });
}

/** 从实例导入：存档复制为服务端 world；实例是 Fabric 且核心也选 Fabric 时把 mods 一并带上 */
function importInstanceFiles(inst, worldName, dir, type, onProgress) {
  const gameDir = inst.gameDir || config.get('gameDir');
  const savesDir = path.join(gameDir, 'saves');
  // worldName === '' 是界面明确选了「不导入」；undefined 才是「自动取第一个存档」
  const names = [];
  if (worldName) {
    names.push(worldName);
  } else if (worldName === undefined || worldName === null) {
    try {
      const first = fs.readdirSync(savesDir, { withFileTypes: true }).find((d) => d.isDirectory());
      if (first) names.push(first.name);
    } catch { /* 没有 saves 目录 */ }
  }
  for (const name of names) {
    const from = path.join(savesDir, name);
    if (!fs.existsSync(from)) throw new Error(`实例里找不到存档「${name}」`);
    onProgress(`正在复制存档「${name}」…`);
    fs.cpSync(from, path.join(dir, 'world'), { recursive: true });
  }
  // 加载器一致时把实例的 Mod 一并带上（Fabric / Forge / NeoForge 的 jar 通用）
  if (['fabric', 'forge', 'neoforge'].includes(type) && inst.modLoader === type) {
    const modsDir = path.join(gameDir, 'mods');
    let jars = [];
    try { jars = fs.readdirSync(modsDir).filter((f) => f.toLowerCase().endsWith('.jar')); } catch { /* 无 mods */ }
    if (jars.length) {
      onProgress(`正在复制 ${jars.length} 个 ${type} Mod…`);
      const dest = path.join(dir, 'mods');
      fs.mkdirSync(dest, { recursive: true });
      for (const f of jars) fs.copyFileSync(path.join(modsDir, f), path.join(dest, f));
    }
  }
}

async function create(opts, onProgress = () => {}) {
  const source = ['download', 'instance', 'local'].includes(opts.source) ? opts.source : 'download';
  const type = TYPES.includes(opts.type) ? opts.type : 'vanilla';
  const port = Math.min(65535, Math.max(1, parseInt(opts.port, 10) || 25565));
  const memoryMB = Math.max(512, parseInt(opts.memoryMB, 10) || 4096);
  const mcVersion = String(opts.mcVersion || '').trim();
  const loaderVersion = String(opts.loaderVersion || '').trim();
  if (source === 'local' && !opts.jarPath) throw new Error('请先选择本地的服务端 jar');

  let inst = null;
  if (source === 'instance') {
    inst = (config.get('instances') || {})[opts.instanceId];
    if (!inst) throw new Error('所选实例不存在');
    if (!mcVersion) throw new Error('所选实例没有游戏版本');
  } else if (source === 'download' && !mcVersion) {
    throw new Error('请选择游戏版本');
  }

  const id = `${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
  const dir = path.join(serversRoot(), id);
  fs.mkdirSync(dir, { recursive: true });

  const rec = {
    id,
    name: String(opts.name || '').trim() || `${mcVersion || '自定义'} 服务器`,
    type,
    source,
    mcVersion,
    port,
    memoryMB,
    motd: String(opts.motd || '').trim(),
    loaderVersion: type === 'custom' ? '' : loaderVersion,
    instanceId: source === 'instance' ? opts.instanceId : '',
    dir,
    createdAt: Date.now(),
  };

  try {
    if (source === 'local') {
      onProgress('正在复制本地核心…');
      fs.copyFileSync(opts.jarPath, jarPath(rec));
    } else if (type === 'forge' || type === 'neoforge') {
      // Forge/NeoForge 是安装器，装完把 args 文件 / 启动 jar 记到 rec 上
      await obtainForgeJar(type, mcVersion, dir, rec, onProgress, loaderVersion);
    } else {
      await obtainJar(type, mcVersion, jarPath(rec), onProgress, loaderVersion);
    }
    if (source === 'instance') importInstanceFiles(inst, opts.worldName, dir, type, onProgress);
    writeEula(dir);
    writeProperties(dir, rec);
  } catch (e) {
    if (process.env.NEBULA_KEEP_FAILED !== '1') {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清不掉就留着 */ }
    }
    throw e;
  }

  saveRecords([...records(), rec]);
  logger.info(`一键开服：已创建「${rec.name}」（${type} ${mcVersion || ''}，端口 ${port}）`);
  return decorate(rec);
}

/* ---------------- 进程管理 ---------------- */

async function pickJava(mcVersion) {
  const configured = config.get('javaPath');
  if (configured) return configured;
  const javas = await java.listJavas();
  if (!javas.length) {
    throw new Error('未找到 Java，请在设置页一键下载或手动指定 java.exe');
  }
  const picked = java.pickFor(mcVersion, javas);
  if (!picked && java.requiredJava(mcVersion).major >= 17 && javas.every((j) => j.bits !== 64)) {
    throw new Error(`该版本服务端需要 64 位 Java ${java.requiredJava(mcVersion).major}，请先在设置里下载 64 位 Java`);
  }
  const j = picked || javas[0];
  logger.info(`服务端 Java：${j.path}（Java ${j.major}，${mcVersion || '自定义核心'} 需要 Java ${java.requiredJava(mcVersion).major}）`);
  return j.path;
}

function pushLog(entry, line) {
  for (const l of String(line).split(/\r?\n/)) {
    if (!l.trim()) continue;
    entry.log.push(l);
    if (entry.log.length > LOG_KEEP) entry.log.shift();
    // Paper / Vanilla 启动完成标志：出现 Done ( 或 help 提示才算真正可连
    if (!entry.ready && (/Done \(/i.test(l) || /For help, type "help"/i.test(l))) {
      entry.ready = true;
    }
  }
}

async function start(id, emit) {
  const rec = getRecord(id);
  if (!rec) throw new Error('服务器不存在');
  if (procs.has(id)) return decorate(rec);
  // 启动方式：Forge/NeoForge 1.17+ 用 @args 文件，老版本/其他核心用 -jar
  const dir = serverDir(rec);
  const entryFile = rec.argsFile || rec.launchJar || 'server.jar';
  if (!fs.existsSync(path.join(dir, entryFile))) throw new Error('服务端核心不见了，请重新创建');

  const javaPath = await ensureJava(rec.mcVersion, (text) => {
    logger.info(text);
    if (emit) emit('msrv:progress', { text });
  });
  const mem = Math.max(512, rec.memoryMB || 4096);
  const launchArgs = [
    `-Xms${mem}M`, `-Xmx${mem}M`,
    '-Dfile.encoding=UTF-8',
  ];
  if (rec.argsFile) launchArgs.push(`@${rec.argsFile}`);
  else launchArgs.push('-jar', rec.launchJar || 'server.jar');
  launchArgs.push('nogui');

  const child = spawn(javaPath, launchArgs, { cwd: dir, env: { ...process.env }, windowsHide: true });

  const entry = { child, log: [], startedAt: Date.now(), stopping: false, ready: false };
  procs.set(id, entry);
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  // 进程已退出时写 stdin 会异步抛 EPIPE，没有监听会变成未捕获异常
  child.stdin.on('error', () => { /* stdin 已关闭，忽略 */ });
  const onData = (d) => {
    pushLog(entry, d);
    if (emit) emit('msrv:log', { id, line: String(d) });
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', (err) => {
    logger.error(`服务端「${rec.name}」进程错误：${err.message}`);
    procs.delete(id);
    if (emit) emit('msrv:state', { id, status: 'stopped', code: -1 });
  });
  child.on('close', (code) => {
    logger.info(`服务端「${rec.name}」已退出（退出码 ${code}）`);
    procs.delete(id);
    if (emit) emit('msrv:state', { id, status: 'stopped', code });
  });
  logger.info(`服务端「${rec.name}」已启动（pid ${child.pid}，内存 ${mem}M）`);
  if (emit) emit('msrv:state', { id, status: 'running', pid: child.pid });
  return decorate(rec);
}

function stop(id, emit) {
  const entry = procs.get(id);
  if (!entry) return { ok: true, already: true };
  const { child } = entry;
  entry.stopping = true;
  // 先发 stop 命令让它存档优雅退出，8 秒没退再强杀
  try { child.stdin.write('stop\n'); } catch { /* stdin 可能已关闭 */ }
  setTimeout(() => {
    if (procs.get(id) === entry) {
      try { child.kill(); } catch { /* 已经退了 */ }
    }
  }, 8000);
  if (emit) emit('msrv:state', { id, status: 'stopping' });
  return { ok: true };
}

function remove(id, deleteFiles) {
  if (procs.has(id)) throw new Error('服务器正在运行，请先停止');
  const rec = getRecord(id);
  saveRecords(records().filter((s) => s.id !== id));
  if (deleteFiles && rec) {
    const dir = serverDir(rec);
    // 只删托管目录里的，防误伤
    if (dir.startsWith(serversRoot())) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 占用时留待用户手动清理 */ }
    }
  }
  logger.info(`一键开服：已删除「${rec ? rec.name : id}」${deleteFiles ? '（含文件）' : '（保留文件）'}`);
  return { ok: true };
}

/** 日志尾部：运行中取内存环形缓冲，停了读 logs/latest.log */
function tailLogs(id, lines = 50) {
  const entry = procs.get(id);
  if (entry) return { lines: entry.log.slice(-lines), live: true };
  const rec = getRecord(id);
  if (!rec) return { lines: [], live: false };
  const file = path.join(serverDir(rec), 'logs', 'latest.log');
  try {
    const stat = fs.statSync(file);
    const size = Math.min(stat.size, 256 * 1024);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, stat.size - size);
    fs.closeSync(fd);
    const all = buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim());
    return { lines: all.slice(-lines), live: false };
  } catch {
    return { lines: [], live: false };
  }
}

/** 退出启动器时把托管的服务端都收掉，别留孤儿 java 进程 */
function shutdown() {
  for (const [id, entry] of procs) {
    try { entry.child.stdin.write('stop\n'); } catch { /* ignore */ }
    try { entry.child.kill(); } catch { /* ignore */ }
    procs.delete(id);
  }
}

/* ---------------- IPC ---------------- */

function register(ipcMain, send) {
  ipcMain.handle('msrv:list', () => records().map(decorate));
  // 新建服务器弹窗按 MC 版本拿可选加载器与加载器版本；NeoForge 26.3 走 26.3.0.x
  ipcMain.handle('msrv:types', (_e, mcVersion) => serverTypeCatalog(mcVersion));
  ipcMain.handle('msrv:create', (_e, opts) => {
    const o = opts || {};
    const source = ['download', 'instance', 'local'].includes(o.source) ? o.source : 'download';
    // 本地核心只是复制文件，没有下载；其余来源都会拉服务端核心
    if (source === 'local') return create(o, (text) => send('msrv:progress', { text }));
    const label = `下载服务端核心 ${o.type || 'vanilla'} ${String(o.mcVersion || '').trim()}`.trim();
    return downloads.track(label, 'server', (onProgress) => create(o, (text, p) => {
      send('msrv:progress', { text });
      onProgress({
        name: text,
        percent: p && p.percent,
        received: p && p.received,
        total: p && p.total,
      });
    }));
  });
  ipcMain.handle('msrv:start', (_e, id) => start(id, send));
  ipcMain.handle('msrv:stop', (_e, id) => stop(id, send));
  ipcMain.handle('msrv:input', (_e, id, line) => {
    const rec = needRecord(id);
    const cmd = String(line || '').trim();
    if (!cmd) return { ok: false, error: '命令为空' };
    const sent = sendConsole(rec, cmd);
    if (!sent) throw new Error('服务器未运行，无法发送命令');
    return { ok: true };
  });
  ipcMain.handle('msrv:props:get', (_e, id) => readProperties(needRecord(id)));
  ipcMain.handle('msrv:props:set', (_e, id, patch) => updateProperties(needRecord(id), patch || {}));
  ipcMain.handle('msrv:update', (_e, id, patch) => updateRecord(id, patch || {}));
  ipcMain.handle('msrv:delete', (_e, id, deleteFiles) => remove(id, !!deleteFiles));
  ipcMain.handle('msrv:logs', (_e, id, lines) => tailLogs(id, lines));
  ipcMain.handle('msrv:addr', (_e, port) => addresses(port));

  // 白名单 / OP
  ipcMain.handle('msrv:whitelist:list', (_e, id) => readWhitelist(needRecord(id)));
  ipcMain.handle('msrv:whitelist:add', (_e, id, name) => whitelistAdd(needRecord(id), name));
  ipcMain.handle('msrv:whitelist:remove', (_e, id, name) => whitelistRemove(needRecord(id), name));
  ipcMain.handle('msrv:ops:list', (_e, id) => readOps(needRecord(id)));
  ipcMain.handle('msrv:ops:add', (_e, id, name) => opsAdd(needRecord(id), name));
  ipcMain.handle('msrv:ops:remove', (_e, id, name) => opsRemove(needRecord(id), name));
  // 成员管理：在线玩家、OP、白名单、黑名单统一列表；操作后直接返回最新列表
  ipcMain.handle('msrv:members:list', (_e, id) => memberList(needRecord(id)));
  ipcMain.handle('msrv:members:action', (_e, id, action, name, value) => memberAction(needRecord(id), action, name, value));

  // 服务端模组 / 插件
  ipcMain.handle('msrv:mods', (_e, id) => modItems(needRecord(id)));
  ipcMain.handle('msrv:mod:enable', (_e, id, name, enabled) => setModEnabled(needRecord(id), name, !!enabled));
  ipcMain.handle('msrv:mod:delete', (_e, id, name) => deleteMod(needRecord(id), name));
  ipcMain.handle('msrv:mod:import', (_e, id, filePath) => importMod(needRecord(id), filePath));
  ipcMain.handle('msrv:mod:search', (_e, id, query) => searchServerMods(needRecord(id), query));
  ipcMain.handle('msrv:mod:files', (_e, id, projectId) => {
    const rec = needRecord(id);
    return modrinth.getVersions(projectId, rec.mcVersion || '', loaderOf(rec));
  });
  ipcMain.handle('msrv:mod:install', (_e, id, file) => {
    const rec = needRecord(id);
    const name = path.basename(String((file && file.name) || ''));
    return downloads.track(`安装服务端模组 ${name}`, 'server-mod', (onProgress) =>
      installServerMod(rec, file, onProgress));
  });

  // 客户端整合包导出
  ipcMain.handle('msrv:pack:export', (_e, id, opts) => exportPack(needRecord(id), opts || {}));

  // 客户端实例光影
  ipcMain.handle('msrv:shader:search', (_e, query, mcVersion) => searchShaders(query, mcVersion));
  ipcMain.handle('msrv:shader:install', (_e, file, instanceId) => {
    const name = path.basename(String((file && file.name) || ''));
    return downloads.track(`安装光影 ${name}`, 'shader', (onProgress) =>
      installShader(file, instanceId, onProgress));
  });
}

module.exports = { register, shutdown, serverTypeCatalog, TYPES };
