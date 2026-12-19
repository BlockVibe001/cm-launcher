const fs = require('fs');
const path = require('path');
const dns = require('dns');
// 部分网络给 Adoptium / 元数据站解析了 IPv6 但实际不通，优先 IPv4，避免自动装 Java 时无谓超时
try { dns.setDefaultResultOrder('ipv4first'); } catch { /* 老版本 Node 不支持就算了 */ }
const https = require('https');
const http = require('http');
const { execFile, execFileSync } = require('child_process');
const { app } = require('electron');
const config = require('../config');
const logger = require('../logger');
const { extractZip } = require('../util/zipread');

const exeName = process.platform === 'win32' ? 'java.exe' : 'java';
const UA = 'BlockVibeLauncher/1.0.0 (minecraft launcher)';

/** 本启动器托管的 Java 安装目录 */
function javaHome() {
  const dir = path.join(app.getPath('userData'), 'java');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function versionInfo(javaPath) {
  return new Promise((resolve) => {
    execFile(javaPath, ['-version'], { windowsHide: true, timeout: 10000 }, (err, stdout, stderr) => {
      if (err) return resolve(null);
      const text = `${stderr || ''}${stdout || ''}`;
      const line = text.split(/\r?\n/).find((l) => l.includes('version')) || '';
      const m = line.match(/version "(\d+)(?:\.(\d+))?/);
      if (!m) return resolve({ major: 0, text: line.trim(), bits: 0 });
      let major = parseInt(m[1], 10);
      if (major === 1) major = parseInt(m[2] || '0', 10); // 1.8 -> 8
      // 32/64 位：标准 java -version 的第二行会写「64-Bit Server VM」
      const bits = /64-Bit/i.test(text) ? 64 : /32-Bit/i.test(text) ? 32 : 0;
      resolve({ major, text: line.trim(), bits });
    });
  });
}

function accessible(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

function listSubdirs(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

async function findCandidates(gameDir) {
  const found = new Set();
  const add = (p) => {
    if (p && accessible(p)) found.add(path.resolve(p));
  };

  // 已配置
  add(config.get('javaPath'));
  // JAVA_HOME
  if (process.env.JAVA_HOME) add(path.join(process.env.JAVA_HOME, 'bin', exeName));

  // 本启动器下载的 Java（userData/java/jre-<major>）
  for (const dir of listSubdirs(javaHome())) {
    add(path.join(javaHome(), dir, 'bin', exeName));
    add(path.join(javaHome(), dir, 'Contents', 'Home', 'bin', exeName));
  }

  if (process.platform === 'win32') {
    const winRoot = process.env.SystemRoot || 'C:\\Windows';
    const whereExe = path.join(winRoot, 'System32', 'where.exe');
    const regExe = path.join(winRoot, 'System32', 'reg.exe');
    // PATH
    try {
      const out = execFileSync(whereExe, ['java'], { windowsHide: true, timeout: 5000, encoding: 'utf8' }).toString();
      out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).forEach(add);
    } catch {
      // PATH 中没有 java（或系统容器里没有 where.exe）
    }

    // 注册表
    const regRoots = [
      'HKLM\\SOFTWARE\\JavaSoft\\Java Runtime Environment',
      'HKLM\\SOFTWARE\\JavaSoft\\JRE',
      'HKLM\\SOFTWARE\\JavaSoft\\Java Development Kit',
      'HKLM\\SOFTWARE\\JavaSoft\\JDK',
      'HKLM\\SOFTWARE\\WOW6432Node\\JavaSoft\\Java Runtime Environment',
      'HKLM\\SOFTWARE\\WOW6432Node\\JavaSoft\\Java Development Kit',
    ];
    for (const root of regRoots) {
      try {
        const out = execFileSync(regExe, ['query', root, '/s', '/v', 'JavaHome'], {
          windowsHide: true,
          timeout: 5000,
          encoding: 'utf8',
        }).toString();
        for (const m of out.matchAll(/JavaHome\s+REG_SZ\s+(.+)/g)) {
          add(path.join(m[1].trim(), 'bin', exeName));
        }
      } catch {
        // 该注册表路径不存在
      }
    }

    // 常见安装目录（深度 1）
    const roots = [
      'C:\\Program Files\\Java',
      'C:\\Program Files (x86)\\Java',
      'C:\\Program Files\\Eclipse Adoptium',
      'C:\\Program Files (x86)\\Eclipse Adoptium',
      'C:\\Program Files\\Microsoft',
      'C:\\Program Files\\Zulu',
      'C:\\Program Files\\Amazon Corretto',
      'C:\\Program Files\\BellSoft',
      'C:\\Program Files\\IBM',
      'C:\\Program Files\\Semeru',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Eclipse Adoptium') : null,
    ].filter(Boolean);
    for (const root of roots) {
      for (const dir of listSubdirs(root)) {
        add(path.join(root, dir, 'bin', exeName));
      }
    }

    // 官方启动器自带的运行时：runtime\<组件>\windows-x64\<组件>\bin\java.exe
    const rtRoots = [
      path.join(gameDir, 'runtime'),
      path.join(app.getPath('appData'), '.minecraft', 'runtime'),
    ];
    for (const rt of rtRoots) {
      for (const comp of listSubdirs(rt)) {
        const archDir = path.join(rt, comp, `windows-${process.arch === 'arm64' ? 'arm64' : 'x64'}`);
        for (const inner of listSubdirs(archDir)) {
          add(path.join(archDir, inner, 'bin', exeName));
        }
      }
    }
  } else {
    const roots = process.platform === 'darwin'
      ? ['/Library/Java/JavaVirtualMachines', '/System/Library/Java/JavaVirtualMachines']
      : ['/usr/lib/jvm', '/opt/java'];
    for (const root of roots) {
      for (const dir of listSubdirs(root)) {
        add(path.join(root, dir, 'bin', exeName));
        add(path.join(root, dir, 'Contents', 'Home', 'bin', exeName));
      }
    }
  }

  return [...found];
}

let javaListCache = null;
let javaListCacheAt = 0;
let javaListPending = null;

async function listJavas(force = false) {
  // Java 扫描要读注册表 + 遍历多个目录，还给每个候选跑一次 `java -version`。
  // 启动器每次进游戏都扫一遍会明显拖慢进入游戏；5 分钟内复用结果，
  // 设置页「重新扫描」传 force=true 可以立刻刷新。
  if (!force && javaListCache && Date.now() - javaListCacheAt < 5 * 60 * 1000) {
    return javaListCache;
  }
  if (!force && javaListPending) return javaListPending;
  javaListPending = (async () => {
    const gameDir = config.get('gameDir');
    const candidates = await findCandidates(gameDir);
    const results = [];
    for (const p of candidates) {
      const info = await versionInfo(p);
      if (info) results.push({ path: p, major: info.major, text: info.text, bits: info.bits });
    }
    const uniq = new Map();
    for (const r of results) {
      if (!uniq.has(r.path)) uniq.set(r.path, r);
    }
    const list = [...uniq.values()].sort((a, b) => b.major - a.major);
    javaListCache = list;
    javaListCacheAt = Date.now();
    return list;
  })();
  try {
    return await javaListPending;
  } finally {
    javaListPending = null;
  }
}

/* ========== 版本匹配 ========== */

/**
 * 根据 MC 版本推断所需 Java 大版本
 * 1.20.5+ → 21 · 1.17~1.20.4 → 17 · 1.16 及更早 → 8
 */
function requiredJava(mcVersion) {
  const v = String(mcVersion || '');
  // 2026 起 MC 改用 26.x 新版本号（26.3 的 Paper 明确要求 Java 25）
  const modern = /^(\d{2,})\.\d+/.exec(v);
  if (modern) {
    const majorVer = parseInt(modern[1], 10);
    if (majorVer >= 26) {
      return { major: 25, text: 'Java 25', tip: `${v} 需要 Java 25` };
    }
  }
  const m = /^1\.(\d+)(?:\.(\d+))?/.exec(v);
  if (!m) return { major: 21, text: 'Java 21', tip: '相对较新的版本 / 快照，建议 Java 21' };
  const minor = parseInt(m[1], 10);
  const patch = parseInt(m[2] || '0', 10);
  let major = 8;
  if (minor >= 21) major = 21;
  else if (minor === 20) major = patch >= 5 ? 21 : 17;
  else if (minor >= 17) major = 17;
  else major = 8;
  return { major, text: `Java ${major}`, tip: `${v} 需要 Java ${major}` };
}

/** 从已安装列表中挑出最合适的 Java */
function pickFor(mcVersion, javas) {
  const need = requiredJava(mcVersion).major;
  let list = [...(javas || [])].filter((j) => j && j.major > 0);
  if (!list.length) return null;
  // 1.17+ 必须 64 位 Java；32 位 JVM 装不下现代版本，直接排除避免启动即崩
  if (need >= 17) list = list.filter((j) => j.bits !== 32);
  if (!list.length) return null;
  const exact = list.find((j) => j.major === need);
  if (exact) return exact;
  // 向后兼容：高于所需版本通常可用，取最接近的
  const higher = list.filter((j) => j.major > need).sort((a, b) => a.major - b.major);
  if (higher.length) return higher[0];
  // 低版本：Java 8~11 之间可互相兼容（旧版本游戏）
  const lower = list.filter((j) => j.major < need).sort((a, b) => b.major - a.major);
  return lower[0] || null;
}

/* ========== 已安装（启动器托管） ========== */

function listInstalled() {
  const home = javaHome();
  const out = [];
  for (const dir of listSubdirs(home)) {
    if (dir.startsWith('.')) continue;
    const exe = path.join(home, dir, 'bin', exeName);
    if (accessible(exe)) out.push({ major: parseInt((dir.match(/(\d+)$/) || [])[1], 10) || 0, dir, path: exe });
  }
  return out.sort((a, b) => b.major - a.major);
}

function uninstall(major) {
  javaListCache = null;
  javaListCacheAt = 0;
  const home = javaHome();
  let removed = 0;
  for (const dir of listSubdirs(home)) {
    if (!dir.startsWith('jre-')) continue;
    const m = parseInt((dir.match(/(\d+)$/) || [])[1], 10) || 0;
    if (major && m !== major) continue;
    fs.rmSync(path.join(home, dir), { recursive: true, force: true });
    removed++;
  }
  return removed;
}

/* ========== Adoptium 自动下载 ========== */

/**
 * Electron 的全局 fetch 在某些网络下会走 IPv6 并卡到超时，
 * 自动装 Java 的查询 / 下载统一改用 https.request 并强制 family=4。
 */
function requestModule(u) {
  return u.protocol === 'http:' ? http : https;
}

function httpGetBuffer(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject(new Error('Java 下载地址不合法')); }
    if (redirects > 6) return reject(new Error('Java 下载地址重定向次数过多'));
    const req = requestModule(u).get(u, {
      family: 4,
      headers: { 'User-Agent': UA },
      timeout: 15000,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, u).toString();
        return httpGetBuffer(next, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error(`Adoptium 查询失败（HTTP ${res.statusCode}）`));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve(body));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('连接 Adoptium 超时')));
    req.on('error', reject);
  });
}

function httpDownload(url, dest, totalSize, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject(new Error('Java 下载地址不合法')); }
    if (redirects > 6) return reject(new Error('Java 下载地址重定向次数过多'));
    let existing = 0;
    try { existing = fs.existsSync(dest) ? fs.statSync(dest).size : 0; } catch { existing = 0; }
    const headers = { 'User-Agent': UA };
    if (existing > 0) headers.Range = `bytes=${existing}-`;
    const req = requestModule(u).get(u, {
      family: 4,
      headers,
      timeout: 30000,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, u).toString();
        return httpDownload(next, dest, totalSize, onProgress, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode === 416) {
        // 续传位置已超过文件长度：丢掉旧的临时包，从头再来一次
        res.resume();
        try { fs.rmSync(dest, { force: true }); } catch { /* ignore */ }
        return httpDownload(url, dest, totalSize, onProgress, redirects + 1).then(resolve, reject);
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new Error(`下载失败（HTTP ${res.statusCode}）`));
      }
      const resuming = res.statusCode === 206 && existing > 0;
      if (!resuming) existing = 0;
      let total = Number(res.headers['content-length']) || totalSize || 0;
      if (resuming) {
        const cr = String(res.headers['content-range'] || '');
        const m = cr.match(/\/\s*(\d+)/);
        if (m) total = Number(m[1]);
        else if (total) total += existing;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const out = fs.createWriteStream(dest, { flags: resuming ? 'a' : 'w' });
      let received = existing;
      let last = 0;
      res.on('data', (chunk) => {
        received += chunk.length;
        const now = Date.now();
        if (onProgress && now - last > 300) {
          last = now;
          onProgress({ received, total, percent: total ? Math.round((received / total) * 100) : 0 });
        }
      });
      res.on('error', (e) => { out.destroy(); reject(e); });
      out.on('error', reject);
      out.on('finish', () => {
        if (onProgress) onProgress({ received, total: total || received, percent: 100 });
        resolve(dest);
      });
      res.pipe(out);
    });
    req.on('timeout', () => req.destroy(new Error('下载 Java 超时')));
    req.on('error', reject);
  });
}

function adoptiumUrl(major) {
  const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
  const params = new URLSearchParams({
    architecture: arch,
    image_type: 'jre',
    os,
    vendor: 'eclipse',
    page_size: '1',
  });
  return `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?${params.toString()}`;
}

/** 查询某个大版本可下载的 JRE（返回下载地址与体积） */
async function adoptiumRelease(major) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const body = await httpGetBuffer(adoptiumUrl(major));
      const arr = JSON.parse(body);
      const first = Array.isArray(arr) ? arr[0] : null;
      const pkg = first && first.binary && first.binary.package;
      if (!pkg || !pkg.link) throw new Error(`Adoptium 未提供 Java ${major} 的安装包`);
      return {
        major,
        name: pkg.name,
        link: pkg.link,
        size: pkg.size || 0,
        version: (first.version && first.version.semver) || String(major),
      };
    } catch (e) {
      lastErr = e;
      logger.warn(`Adoptium 查询 Java ${major} 失败（第 ${attempt} 次）：${e && e.message || e}`);
    }
  }
  throw lastErr || new Error(`Adoptium 查询 Java ${major} 失败`);
}

/** Microsoft OpenJDK 兜底（Windows 只有 JDK zip，体积比 Adoptium JRE 大，但国内可达） */
function microsoftRelease(major) {
  if (process.platform !== 'win32' || ![17, 21, 25].includes(Number(major))) return null;
  const name = `microsoft-jdk-${major}-windows-x64.zip`;
  return {
    major,
    name,
    link: `https://aka.ms/download-jdk/${name}`,
    size: 0,
    version: String(major),
    fallback: true,
  };
}

/**
 * 自动装 Java 时的下载源：先 Adoptium JRE（体积小），
 * 查询不通再用 Microsoft 官方 JDK zip 兜底。两者都带 java.exe，解压逻辑一致。
 */
async function javaRelease(major) {
  try {
    return await adoptiumRelease(major);
  } catch (e) {
    const fallback = microsoftRelease(major);
    if (!fallback) throw e;
    logger.warn(`Adoptium 不可用，改用 Microsoft OpenJDK ${major}：${e && e.message || e}`);
    return fallback;
  }
}

/** 在解压目录中查找 java 可执行文件 */
function findJavaExe(root) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const it of items) {
      const full = path.join(dir, it.name);
      if (it.isDirectory()) {
        if (it.name === 'bin') {
          const exe = path.join(full, exeName);
          if (accessible(exe)) return exe;
        }
        stack.push(full);
      }
    }
  }
  return null;
}

/** 下载并解压 Java 到 userData/java/jre-<major> */
async function installRelease(info, major, onProgress) {
  const home = javaHome();
  const zipPath = path.join(home, `.tmp-jre-${major}.zip`);
  const tmpDir = path.join(home, `.tmp-extract-${major}-${Date.now()}`);

  logger.info(`开始下载 Java ${major}（${info.name}）`);
  try {
    await httpDownload(info.link, zipPath, info.size, (p) => {
      if (onProgress) onProgress({ stage: 'download', ...p });
    });
    if (onProgress) onProgress({ stage: 'extract', percent: 0 });
    fs.mkdirSync(tmpDir, { recursive: true });
    extractZip(zipPath, tmpDir, (done, total) => {
      if (onProgress) onProgress({ stage: 'extract', percent: Math.round((done / total) * 100) });
    });

    const exe = findJavaExe(tmpDir);
    if (!exe) throw new Error('安装包中未找到 java 可执行文件');

    // 顶层目录即 JAVA_HOME，移动为 jre-<major>
    const rootDir = path.dirname(path.dirname(exe));
    const dest = path.join(home, `jre-${major}`);
    fs.rmSync(dest, { recursive: true, force: true });
    if (path.resolve(rootDir) === path.resolve(tmpDir)) {
      // 压缩包没有顶层目录：直接把临时目录搬过去
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(tmpDir, dest);
    } else {
      fs.renameSync(rootDir, dest);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const finalExe = path.join(dest, 'bin', exeName);
    const ver = await versionInfo(finalExe);
    logger.info(`Java ${major} 安装完成：${finalExe}`);
    return {
      major,
      home: dest,
      path: finalExe,
      version: (ver && ver.text) || info.version,
      detected: ver ? ver.major : major,
      name: info.name,
    };
  } finally {
    try { fs.rmSync(zipPath, { force: true }); } catch { /* ignore */ }
    try { if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/**
 * 装 Java 的总入口：Adoptium 查询不到或下载链路超时，都自动换 Microsoft JDK 再试一次。
 * 只对 17/21/25 做兜底；Java 8 等老版本仍交给 Adoptium，避免拿不兼容的包硬装。
 */
async function install(major, onProgress) {
  javaListCache = null;
  javaListCacheAt = 0;
  let primary;
  try {
    primary = await javaRelease(major);
  } catch (e) {
    throw new Error(`自动下载 Java ${major} 失败：${(e && e.message) || e}`);
  }
  try {
    return await installRelease(primary, major, onProgress);
  } catch (e) {
    const fallback = microsoftRelease(major);
    if (!fallback || primary.fallback) throw e;
    logger.warn(`Adoptium 下载 Java ${major} 失败，改用 Microsoft OpenJDK：${(e && e.message) || e}`);
    if (onProgress) onProgress({ stage: 'download', percent: 0 });
    return installRelease(fallback, major, onProgress);
  }
}

module.exports = {
  listJavas,
  versionInfo,
  javaHome,
  requiredJava,
  pickFor,
  listInstalled,
  uninstall,
  adoptiumRelease,
  javaRelease,
  install,
  httpDownload,
};
