const fs = require('fs');
const path = require('path');
const os = require('os');
// 解压包较重，首次用到时再加载（启动路径不需要）
let _extractZip;
const extractZip = (...args) => (_extractZip || (_extractZip = require('extract-zip')))(...args);
const config = require('../config');
const { downloadFile } = require('./downloader');
const { mirrorUrl } = require('./mirror');
const { buildSearchQueries } = require('./search-query');

/* Modrinth API：官方在国内直连不稳，配 MCIM 镜像（PCL2 同款）做兜底。
   开了 BMCL 镜像的用户优先走 MCIM；官方优先时失败也会回落到 MCIM。 */
const MR_OFFICIAL = 'https://api.modrinth.com/v2';
const MR_MCIM = 'https://mod.mcimirror.top/modrinth/v2';

const HEADERS = {
  'User-Agent': 'CM-Launcher (https://github.com/cm)',
  'Accept': 'application/json',
};

function mrBases() {
  return config.get('mirror') === 'bmcl' ? [MR_MCIM, MR_OFFICIAL] : [MR_OFFICIAL, MR_MCIM];
}

/** 依次尝试各 API 源，全部失败才抛错。 */
async function mrFetch(path) {
  let lastErr;
  for (const base of mrBases()) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      let res;
      try {
        res = await fetch(base + path, { headers: HEADERS, signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`Modrinth 请求失败：${lastErr && lastErr.message}`);
}

/* 各类型资源的落地目录（相对游戏目录） */
const TYPE_DIRS = {
  mod: 'mods',
  shader: 'shaderpacks',
  resourcepack: 'resourcepacks',
  datapack: 'datapacks',
  modpack: '.modpacks',
};

/**
 * Modrinth 搜索（分页）。
 * @param projectType mod | modpack | shader | resourcepack | datapack
 * @param offset 从第几条开始；配合 limit 做「加载更多」
 * @returns {{ items: Array, total: number, offset: number, hasMore: boolean }}
 */
async function searchMods(query, mcVersion, modLoader, limit = 20, projectType = 'mod', offset = 0) {
  const buildFacets = (withVersion) => {
    const facets = [`["project_type:${projectType}"]`];
    if (withVersion && mcVersion) facets.push(`["versions:${mcVersion}"]`);
    // loader 分类仅对模组有意义（光影走 iris/optifine 分类时同样可用）
    if (modLoader && modLoader !== 'vanilla') facets.push(`["categories:${modLoader}"]`);
    return `[${facets.join(',')}]`;
  };

  const queries = buildSearchQueries(query, projectType);

  const search = (facets, q) => mrFetch(`/search?${new URLSearchParams({
    query: q || '',
    limit: String(limit),
    offset: String(offset || 0),
    facets,
  })}`);

  // 中文 / 繁体 / 英文都可能输入：先试翻译后的英文，0 结果再退回简体原文、原文。
  const searchAny = async (facets) => {
    let last = null;
    for (const q of queries) {
      last = await search(facets, q);
      if ((Number(last.total_hits) || 0) > 0) return last;
    }
    return last || { hits: [], total_hits: 0 };
  };

  let data = await searchAny(buildFacets(true));
  // Modrinth 的 versions 面片对裸 1.X（如 1.20）匹配不到任何项目，0 结果时去掉版本过滤重搜
  // 只在第一页回退，翻页时 0 条就是真的到底了
  if (mcVersion && offset === 0 && !(data.total_hits > 0)) {
    data = await searchAny(buildFacets(false));
  }
  const items = (data.hits || []).map((h) => ({
    id: h.project_id || h.slug,
    name: h.title,
    slug: h.slug,
    summary: h.description,
    author: h.author,
    downloadCount: h.downloads,
    icon: h.icon_url || '',
    categories: h.categories || [],
    versions: h.versions || [],
    follows: h.follows,
  }));
  const total = Number(data.total_hits) || 0;
  return {
    items,
    total,
    offset: Number(offset) || 0,
    hasMore: (Number(offset) || 0) + items.length < total,
  };
}

async function getVersions(projectId, mcVersion, modLoader) {
  const fetchVersions = (withVersion) => {
    const params = new URLSearchParams();
    if (withVersion && mcVersion) params.set('game_versions', JSON.stringify([mcVersion]));
    if (modLoader && modLoader !== 'vanilla') params.set('loaders', JSON.stringify([modLoader]));
    return mrFetch(`/project/${projectId}/version?${params}`);
  };
  let data = await fetchVersions(true);
  // 同搜索：裸 1.X 匹配不到时去掉版本过滤重试
  if (mcVersion && (!Array.isArray(data) || data.length === 0)) {
    data = await fetchVersions(false);
  }
  return (data || []).map((v) => ({
    id: v.id,
    projectId: v.project_id || projectId,
    name: v.name,
    versionNumber: v.version_number,
    files: (v.files || []).map((f) => ({
      name: f.filename,
      size: f.size,
      url: f.url,
      primary: f.primary,
    })),
    gameVersions: v.game_versions || [],
    loaders: v.loaders || [],
    datePublished: v.date_published,
    dependencies: v.dependencies || [],
  })).sort((a, b) => new Date(b.datePublished) - new Date(a.datePublished));
}

/**
 * 下载单个资源文件到对应类型目录。
 */
async function downloadMod(file, gameDir, projectType = 'mod', onProgress) {
  const sub = TYPE_DIRS[projectType] || 'downloads';
  const dir = path.join(gameDir, sub);
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, file.name);
  await downloadFile(mirrorUrl(file.url), dest, null, undefined, onProgress, {
    label: file.name,
    log: true,
  });
  return dest;
}

/**
 * 安装 .mrpack 整合包：在 gameRoot/instances/<name> 下建立独立游戏目录，
 * 下载所有客户端文件并套用 overrides。
 * file 额外带 projectId / versionId（来自整合包版本对象）时会写进返回值，
 * 供实例记录来源，之后可检查更新。
 * @returns {{instanceId:string,name:string,gameDir:string,versionId:string,modLoader:string,loaderVersion:string,projectId?:string,packVersionId?:string,packVersionNumber?:string}}
 */
async function installMrpack(file, gameRoot, send, onProgress) {
  // 1. 准备 mrpack（本地文件直接复制，网络来源则下载）
  const tmpZip = path.join(os.tmpdir(), `cm-mrpack-${Date.now()}.mrpack`);
  if (file.localPath) {
    fs.copyFileSync(file.localPath, tmpZip);
  } else {
    if (send) send('modloader:progress', { pct: 2, label: '下载整合包文件…' });
    if (onProgress) onProgress({ percent: 2, name: '下载整合包文件…' });
    await downloadFile(mirrorUrl(file.url), tmpZip, null, undefined, (p) => {
      if (onProgress) {
        onProgress({
          percent: 2 + Math.round((p.percent || 0) * 0.06),
          received: p.received,
          total: p.total,
          name: '下载整合包文件…',
        });
      }
    }, { label: file.name || '整合包', log: true });
  }

  // 2. 解压
  if (send) send('modloader:progress', { pct: 8, label: '解压整合包…' });
  if (onProgress) onProgress({ percent: 8, name: '解压整合包…' });
  const tmpDir = path.join(os.tmpdir(), `cm-mrpack-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  await extractZip(tmpZip, { dir: tmpDir });

  const indexRaw = fs.readFileSync(path.join(tmpDir, 'modrinth.index.json'), 'utf8');
  const index = JSON.parse(indexRaw);

  // 3. 创建实例目录
  const safeName = (index.name || 'modpack').replace(/[\\/:*?"<>|]/g, '_');
  let gameDir = path.join(gameRoot, 'instances', safeName);
  let n = 1;
  while (fs.existsSync(gameDir)) gameDir = path.join(gameRoot, 'instances', `${safeName}-${++n}`);
  fs.mkdirSync(gameDir, { recursive: true });

  const info = await applyPackToDir(index, tmpDir, gameDir, onProgress);

  // 清理临时文件
  try { fs.rmSync(tmpZip, { force: true }); fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}

  if (send) send('modloader:progress', { pct: 100, label: '整合包安装完成' });
  if (onProgress) onProgress({ percent: 100, name: '整合包安装完成' });
  return {
    instanceId: 'mp-' + Date.now(),
    name: index.name,
    gameDir,
    versionId: info.versionId,
    modLoader: info.modLoader,
    loaderVersion: info.loaderVersion,
    projectId: file.projectId || '',
    packVersionId: file.versionId || '',
    packVersionNumber: file.versionNumber || '',
  };
}

/**
 * 把已解压的整合包内容落到指定游戏目录（安装 / 原地更新共用）。
 * 已存在的文件跳过下载，overrides 覆盖写入，不删除目录里原有的额外文件。
 */
async function applyPackToDir(index, tmpDir, gameDir, onProgress) {
  const progress = (pct, label) => {
    if (onProgress) onProgress({ percent: pct, name: label });
  };

  // 下载客户端文件
  const files = (index.files || []).filter((f) => !f.env || f.env.client !== 'false');
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const start = 10 + Math.round((i / files.length) * 75);
    const end = 10 + Math.round(((i + 1) / files.length) * 75);
    const label = `下载 Mod 文件 ${i + 1}/${files.length}：${path.basename(f.path)}`;
    progress(start, label);
    const dest = path.join(gameDir, f.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest)) continue;
    const dl = f.downloads.find((u) => u.includes('cdn.modrinth.com')) || f.downloads[0];
    await downloadFile(mirrorUrl(dl), dest, f.hashes && f.hashes.sha1, undefined, (p) => {
      if (onProgress) {
        onProgress({
          percent: start + Math.round(((p.percent || 0) / 100) * (end - start)),
          received: p.received,
          total: p.total,
          name: label,
        });
      }
    });
  }

  // 覆盖文件（overrides + client-overrides）
  progress(90, '应用整合包配置…');
  for (const ov of ['overrides', 'client-overrides']) {
    const src = path.join(tmpDir, ov);
    if (fs.existsSync(src)) copyDirRecursive(src, gameDir);
  }

  // 解析依赖
  const deps = index.dependencies || {};
  let modLoader = 'vanilla';
  let loaderVersion = '';
  if (deps.forge) { modLoader = 'forge'; loaderVersion = deps.forge; }
  else if (deps['neoforge']) { modLoader = 'neoforge'; loaderVersion = deps['neoforge']; }
  else if (deps['fabric-loader']) { modLoader = 'fabric'; loaderVersion = deps['fabric-loader']; }
  else if (deps['quilt-loader']) { modLoader = 'quilt'; loaderVersion = deps['quilt-loader']; }

  return { versionId: deps.minecraft || '', modLoader, loaderVersion };
}

/**
 * 整合包原地更新：下载指定版本 → 解压 → 落盘到已有实例目录。
 * 不会删除新版整合包里已移除的旧文件（避免误删玩家自己加的内容）。
 */
async function updateMrpack(file, gameDir, onProgress) {
  const tmpZip = path.join(os.tmpdir(), `cm-mrpack-${Date.now()}.mrpack`);
  const tmpDir = path.join(os.tmpdir(), `cm-mrpack-${Date.now()}-u`);
  if (file.localPath) fs.copyFileSync(file.localPath, tmpZip);
  else {
    await downloadFile(mirrorUrl(file.url), tmpZip, null, undefined, (p) => {
      if (onProgress) {
        onProgress({
          percent: Math.round((p.percent || 0) * 0.08),
          received: p.received,
          total: p.total,
          name: '下载整合包新版本…',
        });
      }
    }, { label: file.name || '整合包', log: true });
  }
  fs.mkdirSync(tmpDir, { recursive: true });
  await extractZip(tmpZip, { dir: tmpDir });
  let index;
  try {
    index = JSON.parse(fs.readFileSync(path.join(tmpDir, 'modrinth.index.json'), 'utf8'));
  } catch (e) {
    try { fs.rmSync(tmpZip, { force: true }); fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    throw new Error('整合包内容无效：' + e.message);
  }
  try {
    const info = await applyPackToDir(index, tmpDir, gameDir, onProgress);
    return info;
  } finally {
    try { fs.rmSync(tmpZip, { force: true }); fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

/** 取项目基本信息（前置模组解析名字用） */
async function getProject(projectId) {
  const p = await mrFetch(`/project/${projectId}`);
  return { id: p.id || p.slug, title: p.title, slug: p.slug, icon: p.icon_url || '' };
}

module.exports = { searchMods, getVersions, getProject, downloadMod, installMrpack, updateMrpack };
