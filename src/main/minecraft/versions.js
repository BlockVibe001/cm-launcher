const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { mirrorUrl, fallbackUrl } = require('./mirror');

let manifestCache = null;

/**
 * 官方清单里愚人节版本混在 snapshot 里，只能按 id 认。
 * 名单来自 Mojang 历年的 4 月 1 日玩笑版本，新增年份时补在这里。
 */
const APRIL_FOOLS = new Set([
  '15w14a',
  '1.RV-Pre1',
  '3D Shareware v1.34',
  '20w14infinite',
  '22w13oneblockatatime',   // 官方清单里是全小写
  '23w13a_or_b',
  '24w14potato',
  '25w14craftmine',
]);

/** 归一化成界面上用的四类：正式版 / 快照 / 远古 / 愚人节 */
function kindOf(v) {
  if (!v) return '';
  if (APRIL_FOOLS.has(v.id)) return 'april';
  if (v.type === 'old_alpha' || v.type === 'old_beta') return 'old';
  return v.type;
}

function manifestFile() {
  return path.join(app.getPath('userData'), 'version-manifest.json');
}

function normalizeManifest(data) {
  if (!data || !Array.isArray(data.versions) || !data.versions.length) return null;
  for (const v of data.versions) v.kind = kindOf(v);
  return data;
}

function readDiskManifest() {
  try { return normalizeManifest(JSON.parse(fs.readFileSync(manifestFile(), 'utf8'))); }
  catch { return null; }
}

function readBundledManifest() {
  try {
    return normalizeManifest(JSON.parse(fs.readFileSync(path.join(process.resourcesPath, 'version-manifest.json'), 'utf8')));
  } catch { return null; }
}

function writeDiskManifest(data) {
  try { fs.writeFileSync(manifestFile(), JSON.stringify(data)); } catch { /* 缓存写不进去不影响使用 */ }
}

async function fetchManifest(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 7000);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      headers: { 'User-Agent': 'CM-Launcher/1.0' },
    });
    if (!res.ok) throw new Error(`版本清单获取失败 (HTTP ${res.status})`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function getManifest(force = false) {
  if (!force && manifestCache) return manifestCache;
  const cached = readDiskManifest() || readBundledManifest();
  if (!force && cached) { manifestCache = cached; return manifestCache; }
  // 官方 launchermeta 在部分网络下会 TLS 重置；piston-meta 与 BMCL 是同一份清单，
  // 只要有一个能通就先让页面有版本可选，不再直接变成空列表。
  const urls = [
    'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
    'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json',
    'https://launchermeta.mojang.com/mc/game/version_manifest_v2.json',
  ];
  let lastErr = null;
  for (const url of urls) {
    try {
      const data = normalizeManifest(await fetchManifest(url));
      if (!data) throw new Error('版本清单为空');
      manifestCache = data;
      writeDiskManifest(data);
      return manifestCache;
    } catch (e) {
      lastErr = e;
    }
  }
  if (cached) { manifestCache = cached; return manifestCache; }
  throw lastErr || new Error('版本清单获取失败，请检查网络后重试');
}

async function fetchDetail(url, outerSignal) {
  const ctl = new AbortController();
  let outerAbort = null;
  if (outerSignal) {
    if (outerSignal.aborted) ctl.abort();
    else {
      outerAbort = () => ctl.abort();
      outerSignal.addEventListener('abort', outerAbort, { once: true });
    }
  }
  const timer = setTimeout(() => ctl.abort(), 10000);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      headers: { 'User-Agent': 'CM-Launcher/1.0' },
    });
    if (!res.ok) throw new Error(`版本详情获取失败 (HTTP ${res.status})`);
    return await res.json();
  } finally {
    clearTimeout(timer);
    if (outerAbort) outerSignal.removeEventListener('abort', outerAbort);
  }
}

/**
 * 版本详情：官方源和 BMCL 同时请求，谁先返回完整 JSON 就用谁。
 * 以前是官方先等 10 秒超时才切 BMCL，玩家在版本管理页点下载会干等很久；
 * 两个源都是同一份小 JSON，竞速不会明显增加流量，却能把最坏等待砍掉一大截。
 */
async function getVersionDetail(entry) {
  const primary = mirrorUrl(entry.url);
  const fb = fallbackUrl(primary);
  if (!fb || fb === primary) return fetchDetail(primary);

  const ctl = new AbortController();
  const tasks = [primary, fb].map((url) => fetchDetail(url, ctl.signal).then((data) => {
    ctl.abort();
    return data;
  }));
  try {
    return await Promise.any(tasks);
  } catch (e) {
    const errors = (e && Array.isArray(e.errors)) ? e.errors : [];
    throw errors[0] || e || new Error('版本详情获取失败');
  }
}

/* ---------- 版本体积 ----------
 * 清单里没有体积，只能读每个版本自己的 json（downloads.client.size）。
 * 900 多个版本全拉一遍太浪费，所以按需拉、落盘缓存，之后直接命中。
 */
let sizeCache = null;
let sizeDirty = false;
let sizeTimer = null;

function sizeFile() {
  return path.join(app.getPath('userData'), 'version-sizes.json');
}

function loadSizeCache() {
  if (sizeCache) return sizeCache;
  try { sizeCache = JSON.parse(fs.readFileSync(sizeFile(), 'utf8')) || {}; }
  catch { sizeCache = {}; }
  return sizeCache;
}

function saveSizeCache() {
  sizeDirty = true;
  clearTimeout(sizeTimer);
  sizeTimer = setTimeout(() => {
    if (!sizeDirty) return;
    sizeDirty = false;
    try { fs.writeFileSync(sizeFile(), JSON.stringify(sizeCache)); } catch { /* 缓存写不进去不影响使用 */ }
  }, 800);
}

/** 给一批版本号补体积（字节）；0 表示这个版本没有可下载的 client */
async function sizesFor(ids) {
  const list = Array.isArray(ids) ? [...new Set(ids.map(String))] : [];
  const cache = loadSizeCache();
  const manifest = await getManifest();
  const byId = new Map((manifest.versions || []).map((v) => [v.id, v]));
  const todo = list.filter((id) => !(id in cache) && byId.has(id));
  const out = {};
  for (const id of list) if (id in cache) out[id] = cache[id];

  let cursor = 0;
  const worker = async () => {
    while (cursor < todo.length) {
      const id = todo[cursor++];
      try {
        const detail = await getVersionDetail(byId.get(id));
        const size = (detail.downloads && detail.downloads.client && detail.downloads.client.size) || 0;
        cache[id] = size;
        out[id] = size;
      } catch {
        // 单个版本取不到就先留空，下次再试；不写缓存，避免把失败结果永久记住
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, todo.length) }, worker));
  if (todo.length) saveSizeCache();
  return out;
}

/** 读本地 versions/<id>/<id>.json（Forge / Fabric / Quilt 装完会落在这里） */
function readLocalVersion(gameDir, id) {
  if (!gameDir || !id) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(gameDir, 'versions', id, `${id}.json`), 'utf8'));
  } catch {
    return null;
  }
}

/** 库列表按 name 去重：后出现的（子版本本体/覆盖）盖掉先出现的（父版本） */
function mergeLibraries(parent, child) {
  const out = [];
  const idx = new Map();
  for (const lib of [...(parent || []), ...(child || [])]) {
    const key = lib && lib.name ? lib.name : `__anon_${out.length}`;
    if (idx.has(key)) out[idx.get(key)] = lib;
    else { idx.set(key, out.length); out.push(lib); }
  }
  return out;
}

/**
 * 把带 inheritsFrom 的子版本清单（Forge / Fabric / Quilt 装出来的）
 * 与父版本合并成一份可直接启动的完整清单。
 * 子版本只写自己那部分（mainClass / 自己的库 / 自己的参数），其余全从父版本继承。
 */
function mergeInherited(child, parent) {
  const merged = { ...parent, ...child };
  merged.id = child.id || parent.id;
  merged.mainClass = child.mainClass || parent.mainClass;
  merged.libraries = mergeLibraries(parent.libraries, child.libraries);

  const pa = parent.arguments || {};
  const ca = child.arguments || {};
  if (parent.arguments || child.arguments) {
    merged.arguments = {
      game: [...(pa.game || []), ...(ca.game || [])],
      jvm: [...(pa.jvm || []), ...(ca.jvm || [])],
    };
  }
  if (!child.minecraftArguments && parent.minecraftArguments) {
    merged.minecraftArguments = parent.minecraftArguments;
  }
  merged.assetIndex = child.assetIndex || parent.assetIndex;
  merged.assets = child.assets || parent.assets;
  merged.downloads = child.downloads || parent.downloads;
  merged.type = child.type || parent.type || 'release';
  return merged;
}

/**
 * 解析版本清单：优先读本地 —— 带 Mod 加载器的版本只存在于本地（官方清单里没有），
 * 以前只能查官方清单，导致装了 Fabric/Forge 的实例启动时用的还是原版（模组一个不加载）。
 * 本地没有再去官方清单取原版。
 */
async function resolveVersionDetail(versionId, gameDir) {
  const local = readLocalVersion(gameDir, versionId);
  if (local) {
    if (local.inheritsFrom && local.inheritsFrom !== versionId) {
      const parent = await resolveVersionDetail(local.inheritsFrom, gameDir);
      return mergeInherited(local, parent);
    }
    return local;
  }
  const manifest = await getManifest();
  const entry = manifest.versions.find((v) => v.id === versionId);
  if (!entry) throw new Error(`版本清单中找不到版本：${versionId}`);
  return getVersionDetail(entry);
}

module.exports = {
  getManifest,
  getVersionDetail,
  resolveVersionDetail,
  mergeInherited,
  readLocalVersion,
  kindOf,
  sizesFor,
  APRIL_FOOLS,
};