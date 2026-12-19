/**
 * 基岩版（Windows）检测与启动。
 *
 * 只使用官方能力：
 * - 通过 Windows 自带的 Get-AppxPackage 检测安装状态、读取包版本与包身份；
 * - 启动优先 minecraft:// 协议，失败回退 shell:appsFolder 的 AUMID 入口；
 * - 安装 / 更新一律跳转 Microsoft Store，不下载、不分发、不接第三方镜像。
 *
 * 包身份（PackageFamilyName / AppId）全部从系统动态读取，不写死。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const extract = require('extract-zip');
const { spawn } = require('child_process');
const { shell } = require('electron');
const logger = require('./logger');

// 只有在线安装 Add-On 才需要下载器，放懒加载避免拖慢启动
let _downloadFile;
const downloadFile = (...args) => (_downloadFile || (_downloadFile = require('./minecraft/downloader').downloadFile))(...args);

const STORE_ID = {
  stable: '9NBLGGH2JHXJ',   // Minecraft for Windows
  preview: '9P5X4QVLC2XR',  // Minecraft Preview for Windows
};
const CACHE_MS = 20000;

let cache = null;
let cacheAt = 0;

function supported() {
  return process.platform === 'win32';
}

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-Command', script,
    ], { windowsHide: true });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('检测超时'));
    }, 20000);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !out.trim()) reject(new Error(err.trim() || `PowerShell 退出码 ${code}`));
      else resolve(out.trim());
    });
  });
}

function classify(name) {
  const n = String(name || '').toLowerCase();
  return (n.includes('beta') || n.includes('preview')) ? 'preview' : 'stable';
}

const QUERY = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$items = @()
$pkgs = Get-AppxPackage | Where-Object {
  $_.Name -like 'Microsoft.Minecraft*' -and
  $_.Name -notlike '*Education*' -and
  $_.Name -notlike '*JavaEdition*'
}
foreach ($p in $pkgs) {
  $appId = ''
  try {
    $m = Get-AppxPackageManifest $p
    if ($m -and $m.Package -and $m.Package.Applications -and $m.Package.Applications.Application) {
      $app = @($m.Package.Applications.Application)[0]
      if ($app) { $appId = [string]$app.Id }
    }
  } catch {}
  $items += [pscustomobject]@{
    name = [string]$p.Name
    version = [string]$p.Version
    family = [string]$p.PackageFamilyName
    appId = $appId
  }
}
if ($items.Count -eq 0) { '[]' } else { $items | ConvertTo-Json -Compress -Depth 3 }
`;

function normalizePackages(raw) {
  let arr = [];
  try {
    const parsed = JSON.parse(String(raw || '[]').replace(/^\uFEFF/, ''));
    arr = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
  return arr
    .filter((p) => p && p.family)
    .map((p) => {
      const kind = classify(p.name);
      const aumid = p.appId ? `${p.family}!${p.appId}` : '';
      return {
        kind,
        name: String(p.name || ''),
        version: String(p.version || ''),
        packageFamilyName: String(p.family),
        appId: String(p.appId || ''),
        aumid,
      };
    });
}

async function status(force) {
  if (!force && cache && Date.now() - cacheAt < CACHE_MS) return cache;
  if (!supported()) {
    cache = { supported: false, installed: false, stable: null, preview: null, packages: [] };
    cacheAt = Date.now();
    return cache;
  }
  let packages = [];
  let error = '';
  try {
    packages = normalizePackages(await runPowerShell(QUERY));
  } catch (e) {
    error = e && e.message ? e.message : String(e);
    logger.warn(`[bedrock] 检测失败：${error}`);
  }
  const stable = packages.find((p) => p.kind === 'stable') || null;
  const preview = packages.find((p) => p.kind === 'preview') || null;
  cache = {
    supported: true,
    installed: packages.length > 0,
    stable,
    preview,
    packages,
    error,
  };
  cacheAt = Date.now();
  return cache;
}

function resolveTarget(st, opts) {
  const kind = opts && opts.kind;
  if (kind === 'preview') return st.preview;
  if (kind === 'stable') return st.stable;
  return st.stable || (st.packages && st.packages[0]) || null;
}

/** 通过 shell:appsFolder 启动指定包的 AUMID 入口 */
function launchAumid(p) {
  if (!p.aumid) return { ok: false, error: '没有读取到应用标识，无法启动' };
  try {
    const child = spawn('explorer.exe', [`shell:appsFolder\\${p.aumid}`], {
      windowsHide: true,
      detached: true,
    });
    child.unref();
    return { ok: true, via: 'aumid', package: p };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function launch(opts = {}) {
  const st = await status(false);
  if (!st.supported) return { ok: false, error: '当前系统不支持基岩版（仅 Windows 10/11）' };
  const p = resolveTarget(st, opts);
  if (!p) return { ok: false, error: '未检测到已安装的基岩版', needInstall: true };

  // 优先用系统读到的应用入口（AUMID）启动：
  // minecraft:// 在部分系统上未注册或指向空实现，openExternal 不会报错但游戏不会启动。
  const byAumid = launchAumid(p);
  if (byAumid.ok) return byAumid;
  logger.warn(`[bedrock] AUMID 启动失败，回退 minecraft://：${byAumid.error}`);
  try {
    await shell.openExternal('minecraft://');
    return { ok: true, via: 'minecraft://', package: p };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function openStore(kind) {
  const id = kind === 'preview' ? STORE_ID.preview : STORE_ID.stable;
  try {
    await shell.openExternal(`ms-windows-store://pdp/?productid=${id}`);
    return { ok: true, productId: id };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function openSaves(kind) {
  const st = await status(false);
  if (!st.supported) return { ok: false, error: '当前系统不支持基岩版' };
  const p = resolveTarget(st, { kind });
  if (!p) return { ok: false, error: '未检测到已安装的基岩版' };
  const base = process.env.LOCALAPPDATA;
  if (!base) return { ok: false, error: '找不到本地应用数据目录' };
  const dir = path.join(base, 'Packages', p.packageFamilyName, 'LocalState', 'games', 'com.mojang', 'minecraftWorlds');
  if (!fs.existsSync(dir)) return { ok: false, error: '存档目录尚未生成，先进游戏创建一个世界' };
  const err = await shell.openPath(dir);
  return err ? { ok: false, error: err } : { ok: true, path: dir };
}

/**
 * 从本地安装包安装：只调用系统 Add-AppxPackage。
 * 不下载、不内置来源；签名/依赖/旁加载策略等失败原因原样回传。
 */
async function installPackage(filePath) {
  if (!supported()) return { ok: false, error: '当前系统不支持基岩版（仅 Windows 10/11）' };
  const file = String(filePath || '').trim();
  if (!file) return { ok: false, error: '没有选择安装包' };
  if (!/\.(appx|msix|appxbundle|msixbundle)$/i.test(file)) {
    return { ok: false, error: '只支持 .appx / .msix / .appxbundle / .msixbundle 安装包' };
  }
  if (!fs.existsSync(file)) return { ok: false, error: '安装包不存在或无法读取' };
  const escaped = file.replace(/'/g, "''");
  try {
    await runPowerShell(`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-AppxPackage -Path '${escaped}'
Write-Output 'INSTALL_OK'
`);
    cache = null;
    cacheAt = 0;
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

/* ------------------------------------------------------------------ *
 * 第三方基岩版版本清单（只读）
 * 来源：MCAPKS（mcapks.com）免鉴权接口。给的是安卓 APK 的网盘分享链接，
 * 不是 Windows .appx/.msix，也不是启动器可静默安装的游戏文件——只在
 * 版本管理页做「清单 + 打开下载页」的只读展示，不下载、不分发、不内置。
 * ------------------------------------------------------------------ */
const MCAPKS_BASE = 'https://mcapks.com/api';
const MCAPKS_LIST_MS = 10 * 60 * 1000;
let mcapksList = null;
let mcapksListAt = 0;

async function mcapksFetch(url, timeout = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'NebulaLauncher/1.0.1' },
    });
    const text = await res.text();
    if (!text || !text.trim()) throw new Error('接口返回空内容');
    let json;
    try {
      json = JSON.parse(String(text).replace(/^\uFEFF/, ''));
    } catch {
      // 该接口在「版本不存在」等情况下会返回纯文本，解析前做容错
      throw new Error(String(text).trim().slice(0, 120) || '返回内容无法解析');
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function listVersions(force) {
  if (!force && mcapksList && Date.now() - mcapksListAt < MCAPKS_LIST_MS) return mcapksList;
  const j = await mcapksFetch(`${MCAPKS_BASE}/get-vslist.php`);
  if (!j || j.success !== true) {
    throw new Error((j && j.error && j.error.message) || (j && j.message) || '版本清单请求失败');
  }
  const data = j.data || {};
  const versions = (Array.isArray(data.versions) ? data.versions : [])
    .map((v) => ({
      version: String(v && v.version || '').trim(),
      beta: !!(v && v.beta),
      date: String(v && v.date || '').trim(),
      size: String(v && v.size || '').trim(),
    }))
    .filter((v) => v.version);
  mcapksList = { total: versions.length, versions };
  mcapksListAt = Date.now();
  return mcapksList;
}

async function versionDownloads(version, type) {
  const v = String(version || '').trim();
  if (!v) throw new Error('版本号不能为空');
  const t = type === 'v7a' ? 'v7a' : 'v8a';
  const j = await mcapksFetch(
    `${MCAPKS_BASE}/get-download.php?version=${encodeURIComponent(v)}&type=${t}`,
  );
  if (!j || j.success !== true) {
    throw new Error((j && j.error && j.error.message) || (j && j.message) || '下载链接请求失败');
  }
  const d = j.data || {};
  const downloads = (Array.isArray(d.downloads) ? d.downloads : [])
    .map((x) => ({
      name: String(x && x.name || '').trim(),
      url: String(x && x.url || '').trim(),
      password: x && x.password ? String(x.password).trim() : '',
    }))
    .filter((x) => x.name || x.url);
  return { version: String(d.version || v), type: String(d.type || t), downloads };
}

/* ------------------------------------------------------------------ *
 * 第三方基岩版版本清单（只读）—— 电脑 Windows 版
 * 来源：mcappx.com 官方 JSON 数据源（data.mcappx.com/v2/bedrock.json）。
 * 给的是 Minecraft for Windows 官方原版 .appx / GDK .exe 的版本清单；
 * GDK 构建在 MetaData 里直接给 .msixvc 原始包直链，UWP 构建给 UpdateID
 * （需微软 SOAP 解析且多数已失效）。只做「清单 + 打开下载」的只读展示。
 * 说明：该数据源要求公开项目标注来源于 mcappx.com，本启动器闭源阶段也会
 * 在界面标注来源。
 * ------------------------------------------------------------------ */
const MCAPPX_URL = 'https://data.mcappx.com/v2/bedrock.json';
const MCAPPX_LIST_MS = 10 * 60 * 1000;
let mcappxList = null;
let mcappxListAt = 0;

async function listWindowsVersions(force) {
  if (!force && mcappxList && Date.now() - mcappxListAt < MCAPPX_LIST_MS) return mcappxList;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  let json;
  try {
    const res = await fetch(MCAPPX_URL, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'NebulaLauncher/1.0.1 (Minecraft Bedrock version list; credit mcappx.com)' },
    });
    const text = await res.text();
    if (!text || !text.trim()) throw new Error('mcappx 数据源返回空内容');
    json = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } finally {
    clearTimeout(timer);
  }
  const o = json && json['From_mcappx.com'];
  if (!o || typeof o !== 'object') throw new Error('mcappx 数据源格式异常');
  const versions = Object.keys(o).map((version) => {
    const v = o[version] || {};
    const vars = Array.isArray(v.Variations) ? v.Variations : [];
    const pick = vars.find((x) => x && x.Arch === 'x64' && x.ArchivalStatus === 3)
      || vars.find((x) => x && x.ArchivalStatus === 3)
      || vars[0] || {};
    const md = Array.isArray(pick.MetaData) ? pick.MetaData : [];
    const directUrl = v.BuildType === 'GDK'
      ? (md.find((x) => /^https?:\/\//i.test(String(x))) || '')
      : '';
    return {
      version,
      type: String(v.Type || ''),
      buildType: String(v.BuildType || ''),
      date: String(v.Date || ''),
      arch: String(pick.Arch || ''),
      osbuild: String(pick.OSbuild || ''),
      md5: String(pick.MD5 || ''),
      directUrl: String(directUrl),
    };
  }).filter((x) => x.version);
  versions.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  mcappxList = { total: versions.length, versions };
  mcappxListAt = Date.now();
  return mcappxList;
}

/* ------------------------------------------------------------------ *
 * 基岩版 Add-On 本地导入
 * 只处理用户自己选择的 .mcaddon / .mcpack：解压、读 manifest，
 * 复制到当前基岩版 com.mojang 的 behavior_packs / resource_packs。
 * 不下载、不内置任何资源，也不改动世界存档。
 * ------------------------------------------------------------------ */
const MAX_ADDON_BYTES = 256 * 1024 * 1024;
const MAX_EXTRACT_BYTES = 512 * 1024 * 1024;

function comMojangDir(p) {
  if (!process.env.LOCALAPPDATA) return '';
  return path.join(process.env.LOCALAPPDATA, 'Packages', p.packageFamilyName, 'LocalState', 'games', 'com.mojang');
}

function walkFiles(dir, visit, depth = 0) {
  if (depth > 10) return;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, visit, depth + 1);
    else if (entry.isFile()) visit(full);
  }
}

function dirSize(dir, limit = MAX_EXTRACT_BYTES) {
  let total = 0;
  walkFiles(dir, (f) => {
    total += fs.statSync(f).size;
    if (total > limit) throw new Error(`解压后超过 ${Math.round(limit / 1024 / 1024)} MB，已停止导入`);
  });
  return total;
}

function safeFolderName(name, uuid) {
  let s = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.slice(0, 60);
  return s || `pack-${String(uuid || '').replace(/-/g, '').slice(0, 8) || 'addon'}`;
}

function uniqueDest(baseDir, name) {
  let dest = path.join(baseDir, name);
  let i = 2;
  while (fs.existsSync(dest)) dest = path.join(baseDir, `${name}-${i++}`);
  return dest;
}

/** 递归复制目录。Node 的 fs.cpSync 在本机遇到中文目标名会静默失败，这里逐文件复制 */
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  walkFiles(src, (f) => {
    const rel = path.relative(src, f);
    const to = path.join(dst, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(f, to);
  });
}

/** 读一个 pack 目录里的 manifest.json；manifest 可能在子目录 */
function readPackManifest(packRoot) {
  const direct = path.join(packRoot, 'manifest.json');
  let manifestPath = fs.existsSync(direct) ? direct : '';
  if (!manifestPath) {
    walkFiles(packRoot, (f) => {
      if (!manifestPath && path.basename(f).toLowerCase() === 'manifest.json') manifestPath = f;
    });
  }
  if (!manifestPath) return null;
  let json;
  try {
    json = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
  const header = json && json.header;
  if (!header || !header.uuid) return null;
  return {
    dir: path.dirname(manifestPath),
    name: String(header.name || path.basename(path.dirname(manifestPath)) || '未命名 Add-On'),
    uuid: String(header.uuid),
    modules: Array.isArray(json.modules) ? json.modules : [],
  };
}

/** 已安装同 UUID 的包就跳过，避免重复；不同 UUID 同名则自动加 -2 */
function findInstalledByUuid(baseDir, uuid) {
  if (!fs.existsSync(baseDir)) return '';
  let found = '';
  walkFiles(baseDir, (f) => {
    if (found || path.basename(f).toLowerCase() !== 'manifest.json') return;
    try {
      const m = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
      if (m && m.header && String(m.header.uuid) === uuid) found = path.dirname(f);
    } catch { /* 忽略坏 manifest */ }
  });
  return found;
}

function packTypes(pack) {
  const types = new Set();
  for (const m of pack.modules) {
    const t = String((m && m.type) || '').toLowerCase();
    if (t === 'data') types.add('behavior');
    else if (t === 'resources') types.add('resource');
  }
  if (!types.size) {
    const hint = `${pack.name} ${path.basename(pack.dir)}`.toLowerCase();
    if (hint.includes('behavior') || hint.includes('行为')) types.add('behavior');
    if (hint.includes('resource') || hint.includes('资源')) types.add('resource');
  }
  return [...types];
}

async function importAddon(filePath, kind) {
  if (!supported()) return { ok: false, error: '当前系统不支持基岩版（仅 Windows 10/11）' };
  const file = String(filePath || '').trim();
  if (!file) return { ok: false, error: '没有选择文件' };
  if (!/\.(mcaddon|mcpack)$/i.test(file)) {
    return { ok: false, error: '只支持 .mcaddon / .mcpack 文件' };
  }
  if (!fs.existsSync(file)) return { ok: false, error: '文件不存在或无法读取' };
  const stat = fs.statSync(file);
  if (!stat.isFile()) return { ok: false, error: '请选择文件，不要选文件夹' };
  if (stat.size > MAX_ADDON_BYTES) {
    return { ok: false, error: `文件约 ${Math.round(stat.size / 1024 / 1024)} MB，超过 ${Math.round(MAX_ADDON_BYTES / 1024 / 1024)} MB 上限` };
  }

  const st = await status(false);
  const p = resolveTarget(st, { kind }) || resolveTarget(st, {});
  if (!p) return { ok: false, error: '未检测到已安装的基岩版', needInstall: true };
  const comMojang = comMojangDir(p);
  if (!comMojang) return { ok: false, error: '找不到本地应用数据目录' };
  if (!fs.existsSync(comMojang)) {
    return { ok: false, error: '基岩版数据目录尚未生成，先进游戏创建一个世界再导入' };
  }

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-addon-'));
  const installed = [];
  const skipped = [];
  try {
    const packDirs = [];
    if (/\.mcpack$/i.test(file)) {
      packDirs.push(file);
    } else {
      const raw = path.join(temp, 'raw');
      fs.mkdirSync(raw, { recursive: true });
      await extract(file, { dir: raw });
      dirSize(raw);
      walkFiles(raw, (f) => { if (/\.mcpack$/i.test(f)) packDirs.push(f); });
      // 少数 .mcaddon 直接把 manifest 放在包里，没有 .mcpack
      if (!packDirs.length) {
        let firstManifest = '';
        walkFiles(raw, (f) => {
          if (!firstManifest && path.basename(f).toLowerCase() === 'manifest.json') firstManifest = f;
        });
        if (firstManifest) packDirs.push(path.dirname(firstManifest));
      }
    }
    if (!packDirs.length) return { ok: false, error: '包里没有找到 .mcpack 或 manifest.json' };

    for (let i = 0; i < packDirs.length; i++) {
      const src = packDirs[i];
      let packRoot = src;
      if (/\.mcpack$/i.test(src)) {
        packRoot = path.join(temp, `pack-${i}`);
        fs.mkdirSync(packRoot, { recursive: true });
        await extract(src, { dir: packRoot });
      }
      dirSize(packRoot);
      const pack = readPackManifest(packRoot);
      if (!pack) { skipped.push(`${path.basename(packRoot)}：manifest.json 缺失或无效`); continue; }
      const types = packTypes(pack);
      if (!types.length) { skipped.push(`${pack.name}：manifest 里没有 data / resources 模块`); continue; }

      for (const type of types) {
        const baseDir = path.join(comMojang, type === 'behavior' ? 'behavior_packs' : 'resource_packs');
        fs.mkdirSync(baseDir, { recursive: true });
        const existing = findInstalledByUuid(baseDir, pack.uuid);
        if (existing) { skipped.push(`${pack.name}：已安装过同 UUID 的${type === 'behavior' ? '行为包' : '资源包'}，跳过`); continue; }
        const dest = uniqueDest(baseDir, safeFolderName(pack.name, pack.uuid));
        copyDir(pack.dir, dest);
        installed.push({ name: pack.name, uuid: pack.uuid, type, path: dest });
      }
    }

    if (!installed.length && skipped.length) {
      return { ok: true, installed: [], skipped, baseDir: comMojang };
    }
    return { ok: true, installed, skipped, baseDir: comMojang, package: p };
  } catch (e) {
    return { ok: false, error: `导入失败：${(e && e.message) || String(e)}` };
  } finally {
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响导入 */ }
  }
}

/**
 * 从 CurseForge 文件信息下载 Add-On，再交给 importAddon 安装。
 * 下载到临时文件后必须保留原扩展名，importAddon 用扩展名区分 mcpack / mcaddon。
 */
async function downloadAndImportAddon(file, kind, onProgress) {
  const url = file && file.downloadUrl;
  if (!url) return { ok: false, error: '该文件没有直接下载链接，请打开网页手动下载' };
  const rawName = String(file.name || 'addon.mcaddon').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  const ext = path.extname(rawName).toLowerCase() || '.mcaddon';
  const tmp = path.join(os.tmpdir(), `nebula-cf-${Date.now()}${ext}`);
  try {
    await downloadFile(url, tmp, null, null, onProgress, {
      label: file.displayName || rawName,
      log: true,
    });
    const r = await importAddon(tmp, kind);
    return { ...r, downloadedFrom: 'curseforge', fileName: rawName };
  } catch (e) {
    return { ok: false, error: `下载失败：${(e && e.message) || String(e)}` };
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 临时文件清理失败不影响导入 */ }
  }
}

module.exports = {
  status, launch, openStore, openSaves, installPackage, supported,
  listVersions, versionDownloads, listWindowsVersions, importAddon, downloadAndImportAddon,
};
