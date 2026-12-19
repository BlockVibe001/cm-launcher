// 实例目录隔离：给实例单独一个游戏目录（存档 / 模组 / 配置互不影响），
// 版本、依赖库、资源文件用目录联接（junction）指回原目录，不重复占磁盘。
// 不删任何文件：原目录保持原样，随时可以切回去。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('../config');

// 需要「各存一份」的目录 / 文件
const COPY_DIRS = ['mods', 'saves', 'resourcepacks', 'shaderpacks', 'config', 'datapacks', 'screenshots'];
const COPY_FILES = ['options.txt', 'servers.dat', 'servers.dat_old', 'usercache.json'];
// 共享的目录（联接过去）
const LINK_DIRS = ['versions', 'libraries', 'assets', 'runtime'];

function globalDir() {
  return config.get('gameDir');
}

function instanceDir(id) {
  return path.join(globalDir(), 'instances', String(id || 'inst'));
}

function dirHasFiles(dir) {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

function makeJunction(link, target) {
  try {
    if (fs.existsSync(link)) return 'exists';
    fs.mkdirSync(path.dirname(link), { recursive: true });
    // Node 自带 junction 支持，不需要管理员权限，也不依赖 cmd 在 PATH 里
    fs.symlinkSync(target, link, 'junction');
    return 'junction';
  } catch (e) {
    try {
      execFileSync(process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe',
        ['/c', `mklink /J "${link}" "${target}"`], { stdio: 'ignore' });
      return 'junction';
    } catch {
      // 兜底：真拷贝一份，宁可多占空间，也不让实例拿到一个空目录
      try {
        fs.cpSync(target, link, { recursive: true, force: false, errorOnExist: false });
        return 'copy';
      } catch { return 'fail'; }
    }
  }
}

/**
 * 把实例切到独立目录
 * @param {string} id 实例 id
 * @returns {{ok:boolean, gameDir?:string, copied?:string[], linked?:string[], error?:string}}
 */
function isolate(id) {
  const all = config.get('instances') || {};
  const inst = all[id];
  if (!inst) return { ok: false, error: '实例不存在' };
  const src = inst.gameDir || globalDir();
  const target = instanceDir(id);
  if (path.resolve(src) === path.resolve(target)) return { ok: false, error: '这个实例已经是独立目录了' };
  if (!fs.existsSync(src)) return { ok: false, error: '原游戏目录不存在：' + src };

  fs.mkdirSync(target, { recursive: true });

  const copied = [];
  const linked = [];
  // 1) 复制真正需要隔离的内容（目标已存在同名就不动，避免覆盖用户后来放的东西）
  for (const d of COPY_DIRS) {
    const from = path.join(src, d);
    const to = path.join(target, d);
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    try {
      fs.cpSync(from, to, { recursive: true, force: false, errorOnExist: false });
      copied.push(d);
    } catch { /* 单个目录复制失败不影响其它 */ }
  }
  for (const f of COPY_FILES) {
    const from = path.join(src, f);
    const to = path.join(target, f);
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    try { fs.copyFileSync(from, to); copied.push(f); } catch { /* 忽略 */ }
  }

  // 2) 共享目录做成目录联接
  for (const d of LINK_DIRS) {
    const from = path.join(src, d);
    if (!fs.existsSync(from)) continue;
    const to = path.join(target, d);
    const how = makeJunction(to, from);
    if (how === 'junction' || how === 'exists' || how === 'copy') linked.push(d);
  }

  // 3) 实例指向新目录（记住原来那个，方便切回）
  all[id] = { ...inst, gameDir: target, isolatedFrom: inst.isolatedFrom || src };
  config.set('instances', all);
  return { ok: true, gameDir: target, copied, linked };
}

/** 切回共用目录：只改配置，独立目录里的文件保留着，想删可以自己删 */
function unisolate(id) {
  const all = config.get('instances') || {};
  const inst = all[id];
  if (!inst) return { ok: false, error: '实例不存在' };
  const back = inst.isolatedFrom || '';
  if (!back) return { ok: false, error: '这个实例本来就没有隔离' };
  all[id] = { ...inst, gameDir: back, isolatedFrom: '' };
  config.set('instances', all);
  return { ok: true, gameDir: back };
}

/** 隔离状态（界面回显用） */
function status(id) {
  const all = config.get('instances') || {};
  const inst = all[id];
  if (!inst) return { isolated: false };
  const gd = inst.gameDir || '';
  const target = instanceDir(id);
  const isolated = !!gd && path.resolve(gd) === path.resolve(target);
  return {
    isolated,
    gameDir: gd || globalDir(),
    target,
    exists: fs.existsSync(target) && dirHasFiles(target),
    from: inst.isolatedFrom || '',
  };
}

module.exports = { isolate, unisolate, status, instanceDir };
