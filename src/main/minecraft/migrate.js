// 从其他启动器搬家：探测 PCL2 / HMCL 的安装目录、实例、存档与设置，导入本启动器
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');
const config = require('../config');
const logger = require('../logger');
const instances = require('./instances');

const LAUNCHERS = [
  {
    id: 'pcl2',
    name: 'PCL2',
    fullName: 'Plain Craft Launcher 2',
    icon: '🟦',
    dirNames: ['PCL', 'Plain Craft Launcher 2', 'PCL2'],
    exeNames: ['PCL.exe', 'Plain Craft Launcher 2.exe'],
  },
  {
    id: 'hmcl',
    name: 'HMCL',
    fullName: 'Hello Minecraft! Launcher',
    icon: '🟩',
    dirNames: ['HMCL', '.hmcl'],
    exeNames: ['HMCL.exe'],
  },
  {
    id: 'baka',
    name: 'BakaXL',
    fullName: 'BakaXL Network',
    icon: '🟨',
    dirNames: ['BakaXL'],
    exeNames: ['BakaXL.exe'],
  },
  {
    id: 'xmcl',
    name: 'XMCL',
    fullName: 'XMCL / 星芒启动器',
    icon: '🟦',
    dirNames: ['XMCL', 'xmcl'],
  },
  {
    id: 'atl',
    name: 'ATLauncher',
    fullName: 'ATLauncher',
    icon: '🟩',
    dirNames: ['ATLauncher'],
  },
  {
    id: 'axolotl',
    name: 'Axolotl',
    fullName: '美西螈启动器',
    icon: '🩷',
    dirNames: ['Axolotl', 'axolotl', '美西螈启动器', '启动器'],
    exeNames: ['Axolotl Launcher.exe'],
  },
  {
    id: 'prism',
    name: 'Prism',
    fullName: 'Prism Launcher',
    icon: '🟪',
    dirNames: ['PrismLauncher'],
    instanceSubdir: 'instances',
  },
  {
    id: 'multimc',
    name: 'MultiMC',
    fullName: 'MultiMC',
    icon: '🟫',
    dirNames: ['MultiMC'],
    instanceSubdir: 'instances',
  },
  {
    id: 'curseforge',
    name: 'CurseForge',
    fullName: 'CurseForge Launcher',
    icon: '🟠',
    dirNames: [],
    // CurseForge 没有固定“启动器目录”，实例固定放在这两个位置
    instanceRoots: () => [
      path.join(app.getPath('home'), 'curseforge', 'minecraft', 'Instances'),
      path.join(app.getPath('home'), 'Documents', 'curseforge', 'minecraft', 'Instances'),
    ],
  },
];

/* ---------- 工具 ---------- */

function exists(p) {
  try { fs.accessSync(p); return true; } catch { return false; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function subdirs(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch { return []; }
}

function countFiles(dir, exts) {
  try {
    return fs.readdirSync(dir).filter((f) => !exts || exts.includes(path.extname(f).toLowerCase())).length;
  } catch { return 0; }
}

function readText(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
}

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function safeName(s) {
  return String(s || '实例').replace(/[\\/:*?"<>|]/g, '_').trim() || '实例';
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const destAbs = path.resolve(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    // 复制目标如果正好位于源目录内部（例如我们的游戏目录就是对方的目录），
    // 跳过包含目标的那一层，否则会把刚创建的副本再拷进自己，无限递归。
    const rel = path.relative(path.resolve(s), destAbs);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) continue;
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function uniqueDir(root, name) {
  let dir = path.join(root, name);
  let n = 1;
  while (exists(dir)) dir = path.join(root, `${name}-${++n}`);
  return dir;
}

/* ---------- 探测启动器数据目录 ---------- */

/** 枚举本机存在的盘符（Windows 下 C:\ 到 Z:\ 逐个试，Linux/mac 返回空） */
function driveRoots() {
  if (process.platform !== 'win32') return [];
  const out = [];
  for (let i = 67; i <= 90; i++) {          // C..Z
    const d = String.fromCharCode(i) + ':\\';
    if (exists(d)) out.push(d);
  }
  return out;
}

function launcherDataDirs(spec) {
  const appData = app.getPath('appData');
  const home = app.getPath('home');
  // PCL2 / HMCL 既可能把配置放 %APPDATA%，也可能整个启动器丢在桌面、文档、下载，
  // 甚至直接放在 D:/E: 这类非系统盘的根目录 —— 只认 C 盘默认位置会把它们全漏掉。
  const bases = process.platform === 'win32'
    ? [
      appData,
      process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
      home,
      path.join(home, 'Desktop'),
      path.join(home, 'Documents'),
      path.join(home, 'Downloads'),
      path.join(home, 'OneDrive', 'Desktop'),
      path.join(home, 'OneDrive', 'Documents'),
      path.join(home, 'AppData', 'Roaming'),
      ...driveRoots(),
      ...driveRoots().flatMap((d) => [
        path.join(d, 'AppData', 'Roaming'),
        path.join(d, 'AppData', 'Local'),
        path.join(d, 'Games'),
        path.join(d, 'Minecraft'),
        path.join(d, 'MC'),
        path.join(d, '启动器'),
      ]),
    ]
    : [path.join(home, '.config'), path.join(home, 'Library', 'Application Support'), home];
  const out = [];
  for (const base of bases) {
    for (const name of spec.dirNames) {
      const dir = path.join(base, name);
      if (isDir(dir) && exists(dir) && !out.includes(dir)) out.push(dir);
    }
  }
  // 目录名不完全一样也要认：PCL2(1)、PCL2 备份、启动器、xxx-launcher 这类同样算
  for (const base of bases) {
    if (!isDir(base)) continue;
    for (const name of subdirs(base)) {
      const dir = path.join(base, name);
      if (out.includes(dir)) continue;
      const low = name.toLowerCase();
      const hitName = spec.dirNames.some((k) => {
        const kk = k.toLowerCase();
        return kk.length >= 3 && (low === kk || low.startsWith(kk) || low.includes(kk));
      }) || low.includes('launcher') || low.includes('启动器');
      let hitExe = false;
      if (!hitName && Array.isArray(spec.exeNames) && spec.exeNames.length) {
        try {
          hitExe = fs.readdirSync(dir).some((f) => spec.exeNames.some((e) => f.toLowerCase() === e.toLowerCase()));
        } catch (e) { hitExe = false; }
      }
      if (hitName || hitExe) out.push(dir);
    }
  }
  return out;
}

/** 除了启动器数据目录，官方 / PCL2 默认的游戏目录也要算进来（含非系统盘的 .minecraft） */
function defaultGameDirs() {
  const home = app.getPath('home');
  const appData = app.getPath('appData');
  const out = [
    path.join(appData, '.minecraft'),
    path.join(home, '.minecraft'),
    path.join(home, 'AppData', 'Roaming', '.minecraft'),
    path.join(home, 'Desktop', '.minecraft'),
    path.join(home, 'Documents', '.minecraft'),
    // 常见「把 .minecraft 放在别的盘」的布局：E:\AppData\Roaming\.minecraft、E:\Minecraft\.minecraft 等
    ...driveRoots().flatMap((d) => [
      path.join(d, '.minecraft'),
      path.join(d, 'AppData', 'Roaming', '.minecraft'),
      path.join(d, 'AppData', 'Local', '.minecraft'),
      path.join(d, 'Minecraft', '.minecraft'),
      path.join(d, 'MC', '.minecraft'),
      path.join(d, 'Games', 'Minecraft', '.minecraft'),
      path.join(d, 'Games', '.minecraft'),
    ]),
  ];
  return [...new Set(out)].filter((d) => looksLikeGameDir(d));
}

/** 从 PCL2 的 ini 中提取可能是 .minecraft 的路径 */
function gameDirsFromPclIni(dataDir) {
  const out = [];
  const files = ['Setup.ini', 'PCL.ini', 'pcl.ini'];
  for (const f of files) {
    const text = readText(path.join(dataDir, f));
    if (!text) continue;
    for (const m of text.matchAll(/([A-Za-z]:\\[^\r\n"']+)/g)) {
      const p = m[1].trim().replace(/\\+$/, '');
      if (!p || out.includes(p)) continue;
      if (/(^|\\)(versions|saves|mods)(\\)?$/.test(p) || /\.minecraft$/i.test(p) || /\.minecraft\\/i.test(p)) {
        out.push(p);
      }
    }
  }
  return out;
}

/** 定位 HMCL 的游戏目录 */
function gameDirsFromHmcl(dataDir) {
  const out = [];
  const cfgFiles = [
    path.join(dataDir, 'hmcl.json'),
    path.join(dataDir, '.hmcl.json'),
    path.join(app.getPath('home'), '.hmcl.json'),
  ];
  for (const f of cfgFiles) {
    const j = readJson(f);
    if (!j) continue;
    for (const key of ['gameDir', 'selectedGameDir', 'gameDirectory']) {
      if (typeof j[key] === 'string' && exists(j[key])) out.push(j[key]);
    }
  }
  return out;
}

/** 判断一个目录是否像游戏根目录 */
function looksLikeGameDir(dir) {
  if (!isDir(dir)) return false;
  return exists(path.join(dir, 'versions')) || exists(path.join(dir, 'saves'))
    || exists(path.join(dir, 'mods')) || exists(path.join(dir, 'libraries'));
}

/** Prism/MultiMC 的实例目录里真正的游戏目录是 .minecraft 子目录 */
function normalizeInstanceDir(inst) {
  const inner = path.join(inst, '.minecraft');
  if (looksLikeGameDir(inner)) return inner;
  if (looksLikeGameDir(inst)) return inst;
  return '';
}

/** 读取一个版本目录的信息 */
function readVersion(gameDir, id) {
  const dir = path.join(gameDir, 'versions', id);
  const jsonPath = path.join(dir, `${id}.json`);
  const jarPath = path.join(dir, `${id}.jar`);
  if (!exists(jsonPath)) return null;

  const j = readJson(jsonPath) || {};
  const inherits = j.inheritsFrom || '';
  let modLoader = 'vanilla';
  let loaderVersion = '';
  const src = String(inherits || j.id || id);
  const m = /(forge|neoforge|fabric|quilt|optifine)-?([\d.]*)/i.exec(src);
  if (m) {
    modLoader = m[1].toLowerCase();
    loaderVersion = m[2] || '';
  }

  // PCL2 版本隔离：版本目录下的 .minecraft 才是真正的游戏目录
  const isolated = path.join(dir, '.minecraft');
  const isolatedDir = isDir(isolated) ? isolated : '';
  const gameRoot = isolatedDir || gameDir;

  return {
    id,
    dir,
    jar: exists(jarPath),
    inherits,
    modLoader,
    loaderVersion,
    isolated: !!isolatedDir,
    gameRoot,
    mods: countFiles(path.join(gameRoot, 'mods'), ['.jar', '.disabled']),
    saves: subdirs(path.join(gameRoot, 'saves')).length,
    size: 0,
  };
}

/** 扫描一个游戏目录 */
function scanGameDir(dir) {
  const versionsRoot = path.join(dir, 'versions');
  const versions = [];
  for (const id of subdirs(versionsRoot)) {
    const v = readVersion(dir, id);
    if (v) versions.push(v);
  }
  const saves = subdirs(path.join(dir, 'saves'))
    .filter((n) => exists(path.join(dir, 'saves', n, 'level.dat')));

  return {
    dir,
    name: path.basename(dir) || dir,
    versions,
    saves,
    mods: countFiles(path.join(dir, 'mods'), ['.jar', '.disabled']),
    resourcepacks: countFiles(path.join(dir, 'resourcepacks')),
    shaderpacks: countFiles(path.join(dir, 'shaderpacks')),
  };
}

/** 读取启动器中的内存设置（尽力而为） */
function readSettings(spec, dataDir) {
  const out = { maxMemory: 0, source: '' };
  if (spec.id === 'hmcl') {
    for (const f of [path.join(dataDir, 'hmcl.json'), path.join(app.getPath('home'), '.hmcl.json')]) {
      const j = readJson(f);
      if (j && typeof j.maxMemory === 'number' && j.maxMemory > 0) {
        out.maxMemory = j.maxMemory;
        out.source = path.basename(f);
        break;
      }
    }
  } else if (spec.id === 'pcl2') {
    const text = readText(path.join(dataDir, 'Setup.ini'));
    // PCL2 使用 RamSet（单位 MB）
    const m = /RamSet\s*=\s*(\d+)/i.exec(text);
    if (m && Number(m[1]) > 0) {
      out.maxMemory = Number(m[1]);
      out.source = 'Setup.ini';
    }
  }
  return out;
}

/** 探测单个启动器数据目录下的可搬家内容 */
function collectFor(spec, dataDir, guessedDirs) {
  // 兜底：数据目录旁 / 内部的 .minecraft
  const fallbacks = [
    path.join(dataDir, '.minecraft'),
    path.join(dataDir, 'minecraft'),
  ];
  const dirs = [...new Set([...guessedDirs, ...fallbacks])]
    .filter((d) => looksLikeGameDir(d));

  const gameDirs = dirs.map(scanGameDir).filter((g) => g.versions.length || g.saves.length);
  if (!gameDirs.length) return null;

  return {
    id: spec.id,
    name: spec.name,
    fullName: spec.fullName,
    icon: spec.icon,
    dataDir,
    settings: readSettings(spec, dataDir),
    gameDirs,
  };
}

/** 探测全部可搬家的内容 */
function detect() {
  const found = [];
  const claimed = new Set();

  for (const spec of LAUNCHERS) {
    // Prism / MultiMC / CurseForge：游戏目录是“实例”子目录，逐实例扫
    if (spec.instanceSubdir || spec.instanceRoots) {
      const roots = typeof spec.instanceRoots === 'function'
        ? spec.instanceRoots()
        : launcherDataDirs(spec).map((d) => path.join(d, spec.instanceSubdir));
      const dirs = [];
      for (const root of roots) {
        if (!isDir(root)) continue;
        for (const name of subdirs(root)) {
          const g = normalizeInstanceDir(path.join(root, name));
          // 同一个实例目录会被 Prism / MultiMC 同时扫到，前面已经认过的就别重复列
          if (g && !dirs.includes(g) && !claimed.has(path.resolve(g))) dirs.push(g);
        }
      }
      if (!dirs.length) continue;
      const item = collectFor(spec, roots.find((r) => isDir(r)) || path.dirname(dirs[0]), dirs);
      if (!item) continue;
      found.push(item);
      for (const g of item.gameDirs) claimed.add(path.resolve(g.dir));
      continue;
    }
    const dataDirs = launcherDataDirs(spec);
    for (const dataDir of dataDirs) {
      const item = collectFor(spec, dataDir,
        spec.id === 'pcl2' ? gameDirsFromPclIni(dataDir) : gameDirsFromHmcl(dataDir));
      if (!item) continue;
      found.push(item);
      for (const g of item.gameDirs) claimed.add(path.resolve(g.dir));
    }
  }

  // 启动器数据目录一个都没探到，但本机确实存在 .minecraft 时也要能搬。
  // PCL2 绝大多数情况下管的正是这个目录，把它挂到 PCL2 名下比直接报「未检测到」有用得多。
  const leftovers = defaultGameDirs().filter((d) => !claimed.has(path.resolve(d)));
  const gameDirs = leftovers.map(scanGameDir).filter((g) => g.versions.length || g.saves.length);
  if (gameDirs.length) {
    found.push({
      id: 'pcl2',
      name: '本机 .minecraft',
      fullName: '本机已有的游戏目录（可直接搬进来）',
      icon: '🟩',
      dataDir: leftovers[0],
      settings: { maxMemory: 0, source: '' },
      gameDirs,
    });
  }

  return found;
}

/** 把一个目录解析成游戏根目录：既接受游戏目录本身，也接受装着 .minecraft 的启动器目录 */
function resolveGameDir(dir) {
  if (!isDir(dir)) return '';
  if (looksLikeGameDir(dir)) return dir;
  for (const c of ['.minecraft', 'minecraft']) {
    const p = path.join(dir, c);
    if (looksLikeGameDir(p)) return p;
  }
  for (const name of subdirs(dir)) {
    const p = path.join(dir, name);
    if (looksLikeGameDir(p)) return p;
  }
  return '';
}

/** 手动指定目录：扫描它（以及它里面的 .minecraft），当成一个搬家来源 */
function detectIn(dir) {
  if (!dir || !isDir(dir)) throw new Error('目录不存在或不可读');
  const root = String(dir);
  const candidates = [];
  const resolved = resolveGameDir(root);
  if (resolved) candidates.push(resolved);
  // 指定的是启动器目录时，配置里还可能写着别的游戏目录
  for (const d of gameDirsFromPclIni(root)) {
    if (looksLikeGameDir(d) && !candidates.includes(d)) candidates.push(d);
  }

  const gameDirs = candidates.map(scanGameDir).filter((g) => g.versions.length || g.saves.length);
  if (!gameDirs.length) {
    throw new Error('这个目录里没找到 versions / saves，请选游戏根目录（含 .minecraft 的那一层）');
  }
  return [{
    id: 'manual',
    name: '手动指定',
    fullName: '手动指定的目录',
    icon: '📁',
    dataDir: root,
    settings: { maxMemory: 0, source: '' },
    gameDirs,
  }];
}

/* ---------- 执行导入 ---------- */

/**
 * @param {object} payload
 * @param {'link'|'copy'} payload.mode 引用（不复制文件）或复制
 * @param {string} payload.gameDir 源游戏目录
 * @param {string[]} payload.versions 要导入的版本 id 列表
 * @param {string[]} payload.saves 要导入的存档名列表
 * @param {boolean} payload.applySettings 是否套用对方的内存设置
 */
async function run(payload, onProgress) {
  const mode = payload.mode === 'copy' ? 'copy' : 'link';
  const srcGameDir = payload.gameDir;
  if (!looksLikeGameDir(srcGameDir)) throw new Error('源游戏目录无效');

  const ourGameDir = config.get('gameDir');
  fs.mkdirSync(ourGameDir, { recursive: true });

  const result = { instances: [], saves: [], skipped: [], failed: [], settings: null };
  const versionIds = payload.versions || [];
  const total = versionIds.length + (payload.saves || []).length;
  let done = 0;
  const tick = (label) => {
    done++;
    if (onProgress) onProgress({ done, total, label });
  };

  for (const id of versionIds) {
    try {
      const v = readVersion(srcGameDir, id);
      if (!v) { result.failed.push({ name: id, message: '版本文件已丢失' }); tick(id); continue; }

      const instName = safeName(id);
      const exist = Object.values(instances.listInstances())
        .find((x) => x.versionId === id && path.resolve(x.gameDir || '') === path.resolve(v.gameRoot));
      if (exist) { result.skipped.push({ name: id, message: '已导入过，跳过' }); tick(id); continue; }

      let targetGameDir = v.gameRoot;
      if (mode === 'copy') {
        // 复制版本核心文件
        const destVer = path.join(ourGameDir, 'versions', id);
        if (!exists(destVer)) copyDirRecursive(v.dir, destVer);
        // 游戏目录（隔离版是 .minecraft，非隔离版是游戏根）整体复制到实例自己名下，
        // 副本才真正独立，不会和源启动器共用 libraries / assets / mods。
        targetGameDir = uniqueDir(path.join(ourGameDir, 'instances'), instName);
        copyDirRecursive(v.gameRoot, targetGameDir);
      }

      const instId = `mg-${Date.now().toString(36)}-${result.instances.length}`;
      instances.saveInstance(instId, {
        name: instName,
        versionId: id,
        gameDir: targetGameDir,
        modLoader: v.modLoader,
        loaderVersion: v.loaderVersion,
        icon: v.modLoader === 'fabric' ? '🧵' : v.modLoader === 'forge' ? '🔥' : '⛏',
      });
      result.instances.push({
        id: instId, name: instName, versionId: id,
        mods: v.mods, isolated: v.isolated, mode,
      });
      logger.info(`搬家导入实例「${instName}」（${mode === 'copy' ? '复制' : '引用'}）`);
    } catch (e) {
      result.failed.push({ name: id, message: e.message });
    }
    tick(id);
  }

  // 存档导入到目标实例（或默认实例）的 saves 目录
  const instCfg = instances.getInstance(config.get('selectedInstance')) || {};
  const destGameDir = payload.targetGameDir || instCfg.gameDir || ourGameDir;
  for (const name of payload.saves || []) {
    try {
      const src = path.join(srcGameDir, 'saves', name);
      if (!exists(path.join(src, 'level.dat'))) {
        result.failed.push({ name, message: '不是有效的世界存档' });
        tick(name);
        continue;
      }
      const savesDir = path.join(destGameDir, 'saves');
      fs.mkdirSync(savesDir, { recursive: true });
      const target = uniqueDir(savesDir, safeName(name));
      copyDirRecursive(src, target);
      result.saves.push({ name: path.basename(target), from: name });
    } catch (e) {
      result.failed.push({ name, message: e.message });
    }
    tick(name);
  }

  if (payload.applySettings && payload.settings && payload.settings.maxMemory > 0) {
    config.set('maxMemory', payload.settings.maxMemory);
    result.settings = { maxMemory: payload.settings.maxMemory };
  }

  logger.info(`搬家完成：实例 ${result.instances.length} · 存档 ${result.saves.length} · 失败 ${result.failed.length}`);
  return result;
}

module.exports = { detect, detectIn, run, changeGameDir, rewriteInstanceDirs };

/* ============================================================================
 * 全局游戏目录变更（设置页「游戏目录」）
 *
 * 早先设置里把目录改到别的盘后游戏文件照样进 C 盘：
 *  - 默认实例把旧路径快照在自己的 gameDir 里（现已改为空串跟随全局）
 *  - 版本隔离实例的 gameDir 是「旧全局目录/instances/xxx」绝对路径
 * 这里在切换目录时把仍位于旧目录之下的实例路径整体改写，并可选移动全部文件。
 * ========================================================================== */

/**
 * 纯函数：把「位于 oldDir 之下」的实例目录前缀替换为 newDir。
 *  - gameDir 为空（跟随全局，如默认实例）→ 不动
 *  - 恰好等于旧目录（rel 为 ''）→ 映射到新目录本身
 *  - 在旧目录之外（rel 以 '..' 开头或跨盘符）→ 不动，尊重单独指定
 * 返回 { instances: 新映射, changed: {id: 新路径} }
 */
function rewriteInstanceDirs(list, oldDir, newDir) {
  const o = path.resolve(oldDir);
  const n = path.resolve(newDir);
  const out = {};
  const changed = {};
  for (const [id, inst] of Object.entries(list || {})) {
    const nd = (inst && inst.gameDir) || '';
    if (!nd) { out[id] = inst; continue; }
    const rel = path.relative(o, path.resolve(nd));
    const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    if (inside) {
      const np = rel === '' ? n : path.join(n, rel);
      out[id] = { ...inst, gameDir: np };
      changed[id] = np;
    } else {
      out[id] = inst;
    }
  }
  return { instances: out, changed };
}

/**
 * 用系统自带 robocopy 把旧目录整体移动到新目录（跨盘也可）。
 *   /E 含空子目录   /MOVE 复制后删除源（源根也会删除，C 盘清得干净）
 *   /IS 相同文件也重拷，保证源文件都经过「复制→删除」   /R:1 /W:1 占用文件只重试一次
 * robocopy 退出码 0~7 为成功，≥8 为失败。
 */
function robocopyMove(from, to) {
  return new Promise((resolve) => {
    const args = ['/E', '/MOVE', '/IS', '/NFL', '/NDL', '/NP', '/R:1', '/W:1', from, to];
    let log = '';
    let child;
    try {
      child = spawn('robocopy', args, { windowsHide: true });
    } catch (e) { return resolve({ code: -1, log: String(e) }); }
    child.stdout.on('data', (c) => { log += c; });
    child.stderr.on('data', (c) => { log += c; });
    child.on('error', (e) => resolve({ code: -1, log: String(e) }));
    child.on('close', (code) => resolve({ code, log }));
  });
}

/**
 * 变更全局游戏目录。
 * @param {string} newDir 新目录
 * @param {boolean} move 是否把旧目录文件一起移动过去
 * @param {(step:string)=>void} [onStep] 过程回调（仅日志用）
 */
async function changeGameDir(newDir, move, onStep) {
  const oldDir = path.resolve(config.get('gameDir'));
  const target = path.resolve(String(newDir || '').trim());
  if (!target) throw new Error('请选择有效的游戏目录');
  if (target === oldDir) throw new Error('新目录与当前目录相同');
  // 不允许把游戏目录设到启动器自己的数据目录里（配置会和游戏文件互相嵌套）
  try {
    const userData = path.resolve(app.getPath('userData'));
    const relUser = path.relative(userData, target);
    if (!relUser || (!relUser.startsWith('..') && !path.isAbsolute(relUser))) {
      throw new Error('游戏目录不能设置为启动器的数据目录');
    }
  } catch (e) { if (e.message.startsWith('游戏目录不能')) throw e; }
  // 目标落在当前游戏目录内部时，移动会把旧目录套进自己的子目录
  const relOld = path.relative(oldDir, target);
  if (relOld && !relOld.startsWith('..') && !path.isAbsolute(relOld)) {
    throw new Error('新目录不能位于当前游戏目录内部');
  }

  fs.mkdirSync(target, { recursive: true });

  let robocopyCode = null;
  const oldExists = exists(oldDir);
  if (move && oldExists) {
    if (onStep) onStep('move');
    const r = await robocopyMove(oldDir, target);
    robocopyCode = r.code;
    if (robocopyCode >= 8) {
      logger.warn(`robocopy move ${oldDir} -> ${target} failed (${robocopyCode}): ${r.log.slice(-400)}`);
      throw new Error(`文件移动失败（robocopy 退出码 ${robocopyCode}），目录设置未更改。通常是文件被占用，请先关闭游戏后重试。`);
    }
    logger.info(`robocopy move -> ${target}, code ${robocopyCode}`);
  }

  const list = config.get('instances') || {};
  const { instances: rewritten, changed } = rewriteInstanceDirs(list, oldDir, target);
  config.update({ gameDir: target, instances: rewritten });

  return { oldDir, newDir: target, moved: !!move && oldExists, changed, robocopyCode };
}