// 启动器自更新
// 四件事：读用户填的更新地址拿清单 → 比对版本 → 流式下载安装包 → 静默安装并退出。
// 不依赖 electron-updater：那套要把更新源写死在构建配置里，且不支持免安装的 portable 版。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL, pathToFileURL, fileURLToPath } = require('url');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const { Readable, Transform } = require('stream');
const { app } = require('electron');
const logger = require('../logger');

const UA = 'BlockVibeLauncher/1.0.0 (minecraft launcher)';
const PROGRESS_STEP_MS = 200;

/* GitHub 是唯一更新源：不再依赖 releases/latest/download/update.json。
 * 最新版清单直接读 GitHub API 的 release 对象，版本号优先取安装包文件名，
 * 因为仓库里的 tag（v1.3.3）和启动器版本（1.0.3）并不是同一套编号。 */
const GITHUB_OWNER = 'BlockVibe001';
const GITHUB_REPO = 'cm-launcher';
const GITHUB_API_LATEST = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const GITHUB_API_RELEASES = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=100`;
const GITHUB_RELEASES_TTL = 5 * 60 * 1000;
let releasesCache = null;
let releasesCacheAt = 0;

// 仓库里的 CHANGELOG.md 是“全量更新日志”的唯一权威副本。
// 玩家那边即使 Releases 被限流、或安装包里只带了当前版本，也能从这里补齐历史。
const GITHUB_RAW_CHANGELOG = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/master/CHANGELOG.md`;
const GITHUB_RAW_CHANGELOG_ANDROID = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/master/CHANGELOG-ANDROID.md`;
let changelogCache = null;
let changelogCacheAt = 0;
let changelogAndroidCache = null;
let changelogAndroidCacheAt = 0;

function currentVersion() {
  return app.getVersion();
}

/**
 * 免安装版（portable）每次运行都解压到临时目录，自己那个 exe 是只读的临时副本，
 * 没法自我替换 —— 界面上要据此把「立即更新」降级成「打开下载页」。
 */
function isPortable() {
  return !!process.env.PORTABLE_EXECUTABLE_DIR;
}

function versionParts(v) {
  return String(v || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[.\-+_]/)
    .map((s) => parseInt(s, 10))
    .filter((n) => Number.isFinite(n));
}

/** 按数字段逐位比较：字符串比较会把 1.10.0 判成小于 1.9.0 */
function compareVersion(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  const n = Math.max(x.length, y.length, 1);
  for (let i = 0; i < n; i++) {
    const p = x[i] || 0;
    const q = y[i] || 0;
    if (p !== q) return p > q ? 1 : -1;
  }
  return 0;
}

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/** 更新通道：stable 只收 Windows 正式版，beta 收 Windows 测试版，android 只收安卓 APK */
function normalizeChannel(channel) {
  const ch = String(channel || '').toLowerCase();
  if (ch === 'beta') return 'beta';
  if (ch === 'android') return 'android';
  return 'stable';
}

/**
 * GitHub release 属于哪个通道。
 * 先认 Android，再认 prerelease / beta 字样；不扫 body，
 * 因为正式版日志里也可能提到“测试版合并”，扫正文会把正式版误判成测试版。
 */
function releaseChannel(rel) {
  const text = `${str(rel && rel.tag_name)} ${str(rel && rel.name)}`;
  if (/(android|安卓|\.apk\b)/i.test(text)) return 'android';
  if (rel && rel.prerelease) return 'beta';
  return /\b(beta|alpha|rc|preview|canary|测试版?|内测)\b/i.test(text) ? 'beta' : 'stable';
}

function githubHeaders() {
  return {
    'User-Agent': UA,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Cache-Control': 'no-cache',
  };
}

/**
 * Node fetch 在系统代理 / 国内网络下会直接 fetch failed；改用 Electron 的
 * Chromium 网络栈重试，这样 GitHub API 能跟着系统代理走。
 */
async function doFetch(url, options) {
  try {
    return await fetch(url, options);
  } catch (e) {
    if (e && e.name === 'TypeError' && String(e.message || '').includes('fetch failed')) {
      const { net } = require('electron');
      if (net && typeof net.fetch === 'function') return net.fetch(url, options);
    }
    throw e;
  }
}

/** 从文件名 / release 名里提取 1.0.59 或 1.0.68-android.1 */
function versionFromText(text) {
  const m = /(\d+)\.(\d+)\.(\d+)(?:-(android(?:[.\-]\d+)?))?/i.exec(String(text || ''));
  return m ? `${m[1]}.${m[2]}.${m[3]}${m[4] ? `-${m[4]}` : ''}` : '';
}

/** 安装包版本优先于 tag：tag 可能是 v1.3.3，而实际启动器版本是 1.0.3 */
function releaseVersion(rel) {
  const assets = Array.isArray(rel && rel.assets) ? rel.assets : [];
  const relevant = releaseChannel(rel) === 'android'
    ? assets.filter((a) => /\.apk$/i.test(str(a && a.name)))
    : assets;
  const assetVersion = relevant
    .map((a) => versionFromText(a && a.name))
    .find(Boolean);
  return assetVersion || versionFromText(rel && rel.name) || str(rel && rel.tag_name).replace(/^v/i, '');
}

function pickInstaller(rel, channel) {
  const assets = Array.isArray(rel && rel.assets) ? rel.assets : [];
  if (channel === 'android') {
    const apk = assets.filter((a) => /\.apk$/i.test(str(a && a.name)));
    const setup = apk.find((a) => /android|安卓/i.test(str(a.name)))
      || apk.find((a) => /nebula|星云|launcher/i.test(str(a.name)))
      || apk[0];
    if (!setup) return { url: '', name: '', sha256: '' };
    const digest = str(setup.digest).toLowerCase();
    return {
      url: str(setup.browser_download_url),
      name: str(setup.name),
      sha256: digest.startsWith('sha256:') ? digest.slice(7) : '',
    };
  }
  const exes = assets.filter((a) => /\.exe$/i.test(str(a && a.name)));
  const setup = exes.find((a) => /setup|安装/i.test(str(a.name)))
    || exes.find((a) => /nebula|星云|launcher/i.test(str(a.name)))
    || exes[0];
  if (!setup) return { url: '', name: '', sha256: '' };
  const digest = str(setup.digest).toLowerCase();
  return {
    url: str(setup.browser_download_url),
    name: str(setup.name),
    sha256: digest.startsWith('sha256:') ? digest.slice(7) : '',
  };
}

function githubReleaseToInfo(rel) {
  const latest = releaseVersion(rel);
  const channel = releaseChannel(rel);
  const installer = pickInstaller(rel, channel);
  return {
    version: latest,
    channel,
    platform: channel === 'android' ? 'android' : 'windows',
    notes: str(rel && rel.body),
    publishedAt: str(rel && rel.published_at),
    installer: installer.url,
    installerName: installer.name,
    sha256: installer.sha256,
    page: str(rel && rel.html_url),
    tag: str(rel && rel.tag_name),
    name: str(rel && rel.name),
    prerelease: channel === 'beta',
  };
}

async function fetchGitHubJson(url) {
  let res;
  try {
    res = await doFetch(url, { headers: githubHeaders(), redirect: 'follow' });
  } catch (e) {
    throw new Error(`连不上 GitHub：${e.message}`);
  }
  if (!res.ok) throw new Error(`GitHub 返回 HTTP ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new Error('GitHub 返回的不是合法 JSON');
  }
}

/**
 * 完整更新日志：GitHub Releases 的 name / body / 发布时间 / 页面。
 * 只读公开 API，不写仓库；接口限流时返回空列表并带错误，界面回落本地 APP_CHANGELOG。
 */
async function releases(force) {
  if (!force && releasesCache && Date.now() - releasesCacheAt < GITHUB_RELEASES_TTL) return releasesCache;
  let list;
  try {
    list = await fetchGitHubJson(GITHUB_API_RELEASES);
  } catch (e) {
    return { items: [], errors: [e.message], fetchedAt: Date.now() };
  }
  if (!Array.isArray(list)) return { items: [], errors: ['GitHub Releases 格式异常'], fetchedAt: Date.now() };
  const items = list
    .filter((r) => r && !r.draft)
    .map((r) => {
      const channel = releaseChannel(r);
      const installer = pickInstaller(r, channel);
      return {
        id: 'gh-' + (r.id || r.tag_name || ''),
        source: 'github',
        tag: str(r.tag_name),
        version: releaseVersion(r),
        name: str(r.name) || str(r.tag_name),
        body: str(r.body),
        publishedAt: str(r.published_at),
        url: str(r.html_url),
        prerelease: channel === 'beta',
        channel,
        platform: channel === 'android' ? 'android' : 'windows',
        sha256: installer.sha256,
        installerName: installer.name,
        installer: installer.url,
      };
    })
    .filter((x) => x.version || x.body || x.name);
  releasesCache = { items, errors: [], fetchedAt: Date.now() };
  releasesCacheAt = Date.now();
  return releasesCache;
}

/** 读取 GitHub 仓库里的全量 CHANGELOG.md；安卓专用日志读 CHANGELOG-ANDROID.md。 */
async function changelogFile(force, platform) {
  const android = String(platform || '').toLowerCase() === 'android';
  const cache = android ? changelogAndroidCache : changelogCache;
  const cacheAt = android ? changelogAndroidCacheAt : changelogCacheAt;
  if (!force && cache && Date.now() - cacheAt < GITHUB_RELEASES_TTL) return cache;
  const target = android ? GITHUB_RAW_CHANGELOG_ANDROID : GITHUB_RAW_CHANGELOG;
  try {
    const res = await doFetch(target, {
      headers: { 'User-Agent': UA, Accept: 'text/plain,text/markdown,*/*' },
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`GitHub ${android ? 'CHANGELOG-ANDROID' : 'CHANGELOG'} 返回 HTTP ${res.status}`);
    const text = await res.text();
    if (!text || !/^#\s*星云启动器(?:\s*(?:Android|安卓))?\s*更新日志/m.test(text)) {
      throw new Error(`GitHub ${android ? 'CHANGELOG-ANDROID' : 'CHANGELOG'} 内容为空或格式不对`);
    }
    const result = { ok: true, platform: android ? 'android' : 'windows', text, fetchedAt: Date.now(), errors: [] };
    if (android) { changelogAndroidCache = result; changelogAndroidCacheAt = Date.now(); }
    else { changelogCache = result; changelogCacheAt = Date.now(); }
    return result;
  } catch (e) {
    return { ok: false, platform: android ? 'android' : 'windows', text: '', errors: [e.message], fetchedAt: Date.now() };
  }
}

/** 把 GitHub release 列表里的一条转成更新清单；正式版/测试版/安卓版只差 channel 标记 */
function releaseInfoToManifest(info, current, channel) {
  return {
    current,
    latest: info.version,
    hasUpdate: compareVersion(info.version, current) > 0,
    notes: info.notes,
    publishedAt: info.publishedAt,
    installer: info.installer,
    installerName: info.installerName,
    sha256: info.sha256,
    page: info.page,
    tag: info.tag,
    name: info.name,
    source: 'github',
    channel: info.channel || channel,
    requestChannel: channel,
    platform: info.platform || (channel === 'android' ? 'android' : 'windows'),
    portable: isPortable(),
  };
}

/** 同一版本同时有正式版和测试版时，测试版通道优先给测试版包；安卓通道只取 APK */
function pickChannelRelease(list, channel) {
  const pool = (list || []).filter((x) => x && x.version
    && (channel === 'android' ? (/\.apk$/i.test(x.installerName || '') && x.channel === 'android')
      : (x.installer && x.channel !== 'android'))
    // 仓库里还留着早期 Tauri 版的安装包（CM.Minecraft.Launcher_1.3.0），
    // tag 版本号比现在的 1.0.x 大，不排掉会被误判成“有新版”。
    && !/CM\.Minecraft\.Launcher/i.test(x.installerName || ''));
  const eligible = channel === 'beta' ? pool : pool.filter((x) => x.channel !== 'beta');
  if (!eligible.length) return null;
  return eligible.slice().sort((a, b) => {
    const byVersion = compareVersion(b.version, a.version);
    if (byVersion) return byVersion;
    const rank = channel === 'beta'
      ? Number(b.channel === 'beta') - Number(a.channel === 'beta')
      : 0;
    if (rank) return rank;
    return String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''));
  })[0];
}

/** 读取指定仓库的 release 列表；自定义 GitHub 地址也支持通道筛选 */
async function fetchGithubReleaseList(target) {
  const m = /api\.github\.com\/repos\/([^/]+)\/([^/]+)\/releases/i.exec(String(target || ''));
  if (!m) return null;
  const url = `https://api.github.com/repos/${m[1]}/${m[2]}/releases?per_page=100`;
  const list = await fetchGitHubJson(url);
  if (!Array.isArray(list)) throw new Error('GitHub Releases 格式异常');
  return list.filter((r) => r && !r.draft).map((r) => githubReleaseToInfo(r));
}

/** 读清单。默认地址是 GitHub releases/latest API；也兼容旧的 update.json 清单。 */
/**
 * 本机更新源：<目录>/update.json。安装包写成同目录的相对文件名即可，
 * 这样正式版、测试版各放一个文件夹，互不干扰。
 */
function readLocalSource(dir, channel) {
  const file = dir ? path.join(dir, 'update.json') : '';
  if (!file || !fs.existsSync(file)) return null;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`本机更新清单不是合法 JSON：${e.message}`);
  }
  const version = str(data && data.version);
  if (!version) throw new Error('本机更新清单缺少 version 字段');
  let installer = str(data && data.installer);
  if (installer && !/^https?:\/\//i.test(installer)) {
    const abs = path.isAbsolute(installer) ? installer : path.resolve(dir, installer);
    installer = fs.existsSync(abs) ? pathToFileURL(abs).href : '';
  }
  const manifestChannel = data.channel ? normalizeChannel(data.channel) : '';
  return {
    version,
    channel: manifestChannel || channel,
    notes: str(data && data.notes),
    publishedAt: str(data && data.publishedAt),
    installer,
    installerName: installer ? decodeURIComponent(path.basename(installer)) : '',
    sha256: str(data && data.sha256).toLowerCase(),
    page: str(data && data.page),
    source: 'local',
  };
}

async function check(url, channel, localDir) {
  const wantChannel = normalizeChannel(channel);
  const current = currentVersion();

  // 本机更新源优先：玩家在「更新源 / 正式」「更新源 / 测试」里放了 update.json 就直接用它。
  let local = null;
  try { local = readLocalSource(localDir, wantChannel); } catch (e) { throw e; }
  if (local) {
    const allowed = !local.channel || local.channel === wantChannel;
    return {
      current,
      latest: local.version,
      hasUpdate: allowed && compareVersion(local.version, current) > 0,
      notes: local.notes,
      publishedAt: local.publishedAt,
      installer: local.installer,
      installerName: local.installerName,
      sha256: local.sha256,
      page: local.page,
      tag: '',
      name: '',
      source: 'local',
      channel: local.channel || wantChannel,
      requestChannel: wantChannel,
      platform: wantChannel === 'android' ? 'android' : 'windows',
      portable: isPortable(),
    };
  }

  let target = str(url) || GITHUB_API_LATEST;
  if (!/^https?:\/\//i.test(target)) {
    throw new Error('更新地址无效，需要以 http:// 或 https:// 开头');
  }
  // 旧版默认地址是 releases/latest/download/update.json；仓库没有这个资产时永远 404，
  // 直接换成同一仓库的 GitHub API，老用户配置也能自动修好。
  if (/github\.com\/[^/]+\/[^/]+\/releases\/latest\/download\/update\.json/i.test(target)) {
    target = GITHUB_API_LATEST;
  }

  // GitHub API 地址需要列表才能区分正式版/测试版；/releases/latest 只给正式版。
  if (/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases/i.test(target)) {
    let list;
    try {
      list = /repos\/BlockVibe001\/cm-launcher\/releases/i.test(target)
        ? (await releases(false)).items
        : await fetchGithubReleaseList(target);
    } catch (e) {
      throw new Error(`读取 GitHub Releases 失败：${e.message}`);
    }
    const picked = pickChannelRelease(list, wantChannel);
    if (!picked) throw new Error('GitHub Releases 里没有找到可用的安装包');
    return releaseInfoToManifest(picked, current, wantChannel);
  }

  let res;
  try {
    res = await doFetch(target, {
      headers: target.includes('api.github.com') ? githubHeaders() : { 'User-Agent': UA, 'Cache-Control': 'no-cache' },
      redirect: 'follow',
    });
  } catch (e) {
    throw new Error(`连不上更新地址：${e.message}`);
  }
  if (!res.ok) throw new Error(`读取更新清单失败：HTTP ${res.status}`);

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error('更新清单不是合法的 JSON');
  }

  // 单个 GitHub release 对象：直接取安装包资产，不再要求仓库里另有 update.json
  if (data && data.tag_name && Array.isArray(data.assets)) {
    const info = githubReleaseToInfo(data);
    if (!info.version) throw new Error('GitHub 最新 release 里没有可识别的版本号');
    return releaseInfoToManifest(info, current, wantChannel);
  }

  // 兼容手动填写的 update.json 清单：清单可自带 channel，不匹配时不允许跨通道升级
  const latest = str(data && data.version);
  if (!latest) throw new Error('更新清单缺少 version 字段');
  const manifestChannel = data && data.channel ? normalizeChannel(data.channel) : '';
  const channelAllowed = !manifestChannel || manifestChannel === wantChannel;
  return {
    current,
    latest,
    hasUpdate: channelAllowed && compareVersion(latest, current) > 0,
    notes: str(data && data.notes),
    publishedAt: str(data && data.publishedAt),
    installer: str(data && data.installer),
    installerName: '',
    sha256: str(data && data.sha256).toLowerCase(),
    page: str(data && data.page),
    tag: '',
    name: '',
    source: 'manifest',
    channel: manifestChannel || wantChannel,
    requestChannel: wantChannel,
    platform: wantChannel === 'android' ? 'android' : 'windows',
    portable: isPortable(),
  };
}

function updateDir() {
  return path.join(app.getPath('userData'), 'update');
}

function prevDir() {
  return path.join(updateDir(), 'prev');
}

/**
 * 保留上一版安装包：新版校验通过、落盘前，把 update/ 里已有的 exe 挪到 update/prev。
 * 只保留一份；版本号取自上次下载时记下的 installed.json，回退界面据此显示。
 */
function keepPreviousInstaller(excludeName) {
  try {
    const dir = updateDir();
    if (!fs.existsSync(dir)) return null;
    const exes = fs.readdirSync(dir).filter((f) => /\.exe$/i.test(f) && f !== excludeName);
    if (!exes.length) return null;
    exes.sort((a, b) => {
      try { return fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs; }
      catch { return 0; }
    });
    let version = '';
    try {
      const prevInfo = JSON.parse(fs.readFileSync(path.join(dir, 'installed.json'), 'utf8'));
      version = str(prevInfo && prevInfo.version);
    } catch { /* 没有上次记录就留空 */ }

    const target = prevDir();
    fs.mkdirSync(target, { recursive: true });
    for (const f of fs.readdirSync(target)) {
      try { fs.rmSync(path.join(target, f), { recursive: true, force: true }); } catch { /* 忽略 */ }
    }
    const name = exes[0];
    fs.renameSync(path.join(dir, name), path.join(target, name));
    const info = { file: name, version, keptAt: Date.now() };
    fs.writeFileSync(path.join(target, 'info.json'), JSON.stringify(info, null, 2));
    logger.info(`已保留上一版安装包：${name}${version ? `（v${version}）` : ''}`);
    return info;
  } catch (e) {
    logger.info(`保留上一版安装包失败：${e.message}`);
    return null;
  }
}

/** 有没有可回退的安装包 */
function rollbackInfo() {
  try {
    const dir = prevDir();
    const info = JSON.parse(fs.readFileSync(path.join(dir, 'info.json'), 'utf8'));
    if (!info || !info.file) return null;
    const file = path.join(dir, String(info.file));
    if (!fs.existsSync(file)) return null;
    return { version: str(info.version), path: file, keptAt: info.keptAt || 0 };
  } catch { return null; }
}

/** 回退：直接运行保留的上一版安装包（与正常更新同一套静默安装参数） */
function rollback() {
  const info = rollbackInfo();
  if (!info) throw new Error('没有可回退的安装包');
  return install(info.path);
}

/**
 * 流式下载安装包到 <userData>/update。
 * 不用 downloader.downloadFile：那个是一次性 arrayBuffer()，98MB 的包会整块进内存且没有进度。
 */
async function download(manifest, onProgress) {
  const url = str(manifest && manifest.installer);
  if (!/^https?:\/\/|^file:\/\//i.test(url)) throw new Error('清单里没有可用的安装包地址');

  const dir = updateDir();
  fs.mkdirSync(dir, { recursive: true });
  let base = 'setup.exe';
  try {
    base = path.basename(/^file:\/\//i.test(url) ? fileURLToPath(url) : new URL(url).pathname) || base;
  } catch { /* 地址异常就用默认名 */ }
  const android = manifest && manifest.platform === 'android';
  if (android) { if (!/\.apk$/i.test(base)) base = `${base}.apk`; }
  else if (!/\.exe$/i.test(base)) base = `${base}.exe`;
  const dest = path.join(dir, base);
  const tmp = `${dest}.part`;

  // 本机更新源：直接把安装包复制进来，不走网络
  if (/^file:\/\//i.test(url)) {
    const src = fileURLToPath(url);
    if (!fs.existsSync(src)) throw new Error('本机更新源里的安装包不存在');
    try {
      fs.copyFileSync(src, tmp);
      const size = fs.statSync(tmp).size;
      const wanted = str(manifest && manifest.sha256).toLowerCase();
      if (wanted) {
        const got = crypto.createHash('sha256').update(fs.readFileSync(tmp)).digest('hex');
        if (got !== wanted) throw new Error('安装包校验失败（sha256 不匹配）');
      }
      keepPreviousInstaller();
      fs.renameSync(tmp, dest);
      if (typeof onProgress === 'function') onProgress({ percent: 100, received: size, total: size, speed: 0 });
      logger.info(`已从本机更新源复制安装包：${dest}（${size} 字节）`);
      return { path: dest, size };
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* 清不掉就算了 */ }
      throw new Error(`复制本机安装包失败：${e.message}`);
    }
  }

  const res = await doFetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  if (!res.ok) throw new Error(`下载安装包失败：HTTP ${res.status}`);
  if (!res.body) throw new Error('下载安装包失败：响应没有内容');

  const total = Number(res.headers.get('content-length')) || 0;
  const wanted = str(manifest && manifest.sha256).toLowerCase();
  const hash = wanted ? crypto.createHash('sha256') : null;

  let received = 0;
  let lastTick = 0;
  const started = Date.now();

  // 进度和 sha256 必须在同一根管道里算。之前在 pipe 之外另挂一个 'data' 监听，
  // 会让 Readable.fromWeb 的流同时被两个消费者读：data 事件看到的字节是对的，
  // 但写进文件的那份是另一套顺序，结果就是「sha256 校验通过、落盘文件却是坏的」。
  // 用 Transform 串进管道，保证「算过的字节就是写下去的字节」。
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      received += chunk.length;
      if (hash) hash.update(chunk);
      const now = Date.now();
      if (typeof onProgress === 'function' && (now - lastTick >= PROGRESS_STEP_MS || received === total)) {
        lastTick = now;
        const secs = (now - started) / 1000;
        onProgress({
          percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0,
          received,
          total,
          speed: secs > 0 ? Math.round(received / secs) : 0,
        });
      }
      cb(null, chunk);
    },
  });

  try {
    await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(tmp));
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 清不掉就算了 */ }
    throw new Error(`下载安装包失败：${e.message}`);
  }

  if (hash && hash.digest('hex') !== wanted) {
    try { fs.unlinkSync(tmp); } catch { /* 同上 */ }
    throw new Error('安装包校验失败（sha256 不匹配），已丢弃，请重试');
  }

  // 落盘前先把 update/ 里现有的安装包挪到 prev（同名旧包也在这里被保留）
  keepPreviousInstaller();
  fs.renameSync(tmp, dest);
  try {
    fs.writeFileSync(path.join(dir, 'installed.json'), JSON.stringify({
      version: str(manifest && manifest.version),
      file: base,
      at: Date.now(),
    }, null, 2));
  } catch { /* 记录失败不影响安装 */ }
  if (typeof onProgress === 'function') {
    onProgress({ percent: 100, received, total: total || received, speed: 0 });
  }
  logger.info(`更新包已下载：${dest}（${received} 字节）`);
  return { path: dest, size: received };
}

/**
 * 静默安装。装完由安装包自己拉起新版，所以这里起完进程就让调用方退出。
 * /S 无界面安装；--updated 让旧版卸载时保留用户数据而不是清库；
 * --force-run 是辅助式安装器在静默模式下唯一的重启开关（见 NSIS 模板 installSection.nsh），少了它装完就没人拉起启动器。
 */
function install(setupPath) {
  if (isPortable()) throw new Error('免安装版无法自更新，请点「打开下载页」获取新版');
  const file = str(setupPath);
  if (!file || !fs.existsSync(file)) throw new Error('安装包不存在，请重新下载');

  const child = spawn(file, ['/S', '--updated', '--force-run'], {
    cwd: path.dirname(file),
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  logger.info(`启动静默安装：${file}`);
  return { pid: child.pid, path: file };
}

module.exports = {
  currentVersion,
  isPortable,
  compareVersion,
  normalizeChannel,
  releaseChannel,
  check,
  releases,
  changelogFile,
  download,
  install,
  rollback,
  rollbackInfo,
  updateDir,
};