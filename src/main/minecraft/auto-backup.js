// 定时自动备份：按间隔把当前实例的存档打包到自定义备份目录（默认 <gameDir>/backups），并按保留份数轮转
// 复用 world.createBackup / listBackups / deleteBackup，不另做压缩格式
const config = require('../config');
const world = require('./world');
const path = require('path');

let timer = null;
let notifyFn = null;
let isGameRunning = () => false;
let busy = false;

const DEFAULTS = {
  enabled: false,
  intervalHours: 6,     // 每隔几小时
  keep: 5,              // 每个存档保留几份
  onExit: true,         // 退出启动器时补一份
  backupDir: '',        // 自定义备份根目录；空 = 游戏目录/backups
  lastRunAt: 0,
};

/** 选到盘符根目录时自动建一个专用文件夹，避免备份散落在 D:\ 根目录 */
function normalizeBackupDir(raw) {
  const p = String(raw || '').trim();
  if (!p) return '';
  const r = path.resolve(p);
  return path.dirname(r) === r ? path.join(r, '星云启动器备份') : r;
}

function opts() {
  const raw = config.get('autoBackup');
  const o = Object.assign({}, DEFAULTS, raw && typeof raw === 'object' ? raw : {});
  o.backupDir = normalizeBackupDir(o.backupDir);
  return o;
}

function currentGameDir() {
  const sel = config.get('selectedInstance');
  const insts = config.get('instances') || {};
  const inst = insts[sel];
  return (inst && inst.gameDir) || config.get('gameDir');
}

/** 按存档分组，超出的旧备份删掉 */
function prune(gameDir, keep, backupDir) {
  const { items } = world.listBackups(gameDir, backupDir);
  const groups = new Map();
  for (const it of items) {
    if (!groups.has(it.saveName)) groups.set(it.saveName, []);
    groups.get(it.saveName).push(it);
  }
  let removed = 0;
  groups.forEach((list) => {
    list.sort((a, b) => b.mtime - a.mtime);
    list.slice(Math.max(1, keep)).forEach((it) => {
      try { world.deleteBackup(gameDir, it.file, backupDir); removed++; } catch { /* 单个删失败不影响其它 */ }
    });
  });
  return removed;
}

/**
 * 立刻备份一轮
 * @param {{reason?:string, silent?:boolean}} [o]
 */
function runOnce(o) {
  const o2 = o || {};
  if (busy) return { ok: false, busy: true };
  if (isGameRunning()) return { ok: false, running: true };
  const gameDir = currentGameDir();
  if (!gameDir) return { ok: false, error: '没有游戏目录' };
  const currentOpts = opts();
  const backupDir = currentOpts.backupDir;
  const savesRoot = path.join(gameDir, 'saves');
  let saves = [];
  try {
    const fs = require('fs');
    if (fs.existsSync(savesRoot)) {
      saves = fs.readdirSync(savesRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.join(savesRoot, d.name, 'level.dat')))
        .map((d) => d.name);
    }
  } catch { saves = []; }

  if (!saves.length) return { ok: false, error: '没有可备份的存档' };

  busy = true;
  const made = [];
  try {
    for (const s of saves) {
      try {
        const r = world.createBackup(gameDir, s, backupDir);
        if (r && r.ok) made.push(r.file);
      } catch { /* 单个存档失败继续 */ }
    }
    const keep = Math.max(1, Number(currentOpts.keep) || 5);
    const removed = prune(gameDir, keep, backupDir);
    config.set('autoBackup', Object.assign({}, currentOpts, { lastRunAt: Date.now() }));
    if (notifyFn && !o2.silent) {
      notifyFn(made.length
        ? `已自动备份 ${made.length} 个存档${removed ? `（清理 ${removed} 份旧备份）` : ''}`
        : '自动备份：没有成功备份的存档');
    }
    return { ok: true, count: made.length, removed, files: made };
  } finally {
    busy = false;
  }
}

/** 距离上次是否已到期 */
function due() {
  const o = opts();
  if (!o.enabled) return false;
  const interval = Math.max(1, Number(o.intervalHours) || 6) * 3600 * 1000;
  return Date.now() - (Number(o.lastRunAt) || 0) >= interval;
}

function tick() {
  if (!due()) return;
  const r = runOnce({ reason: 'schedule' });
  // 游戏正在运行就顺延到下一轮，不强行拷贝半写状态的存档
  if (!r.ok && r.running && notifyFn) {
    // 静默跳过，避免每分钟弹一次
  }
}

function start(notifier, runningFn) {
  if (notifier) notifyFn = notifier;
  if (runningFn) isGameRunning = runningFn;
  stop();
  timer = setInterval(tick, 60 * 1000);
  if (timer.unref) timer.unref();
  // 启动 90 秒后先看一次：距上次备份超过间隔就补一份
  setTimeout(tick, 90 * 1000);
}

function stop() {
  if (timer) { clearInterval(timer); timer = null; }
}

/** 退出前的一轮（onExit 开启且距上次超过 1 小时才做，避免频繁开关软件时反复拷） */
function runOnExit() {
  const o = opts();
  if (!o.enabled) return { ok: false, skipped: true };
  if (!o.onExit) return { ok: false, skipped: true };
  if (Date.now() - (Number(o.lastRunAt) || 0) < 60 * 60 * 1000) return { ok: false, skipped: true };
  return runOnce({ reason: 'exit', silent: true });
}

module.exports = { start, stop, runOnce, runOnExit, opts, due, currentGameDir };
