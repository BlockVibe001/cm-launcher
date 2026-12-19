/* ============================================================
 * diskusage.js — 实例磁盘占用统计（自研，纯 fs 遍历）
 * 只统计实例自己的目录，versions / libraries / assets 是共享的，不重复计入。
 * ============================================================ */
const fs = require('fs');
const path = require('path');

const PARTS = [
  { key: 'mods', label: '模组', dirs: ['mods'] },
  { key: 'saves', label: '存档', dirs: ['saves'] },
  { key: 'resourcepacks', label: '资源包', dirs: ['resourcepacks'] },
  { key: 'shaderpacks', label: '光影', dirs: ['shaderpacks'] },
  { key: 'datapacks', label: '数据包', dirs: ['datapacks'] },
  { key: 'screenshots', label: '截图', dirs: ['screenshots'] },
  { key: 'config', label: '配置', dirs: ['config'] },
  { key: 'logs', label: '日志', dirs: ['logs', 'crash-reports'] },
  { key: 'backups', label: '本地备份', dirs: ['backups'] },
];

/** 递归统计目录大小；跳过联接/无权限/被占用的项，宁少算也不抛 */
function sizeOf(dir, budget = { files: 0, stopped: false }) {
  let bytes = 0;
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    if (budget.files > 400000) { budget.stopped = true; break; }
    const full = path.join(dir, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.isDirectory()) bytes += sizeOf(full, budget);
    else { bytes += st.size; budget.files += 1; }
  }
  return bytes;
}

function partSize(gameDir, dirs) {
  let total = 0;
  for (const d of dirs) {
    const full = path.join(gameDir, d);
    try { if (fs.statSync(full).isDirectory()) total += sizeOf(full); } catch { /* 不存在就跳过 */ }
  }
  return total;
}

/**
 * 统计某个游戏目录的占用。
 * @param {string} gameDir
 * @param {string} [backupDir] 自定义备份目录；不传则统计游戏目录下的 backups
 * @returns {{gameDir:string, exists:boolean, total:number, parts:Array<{key,label,size}>}}
 */
function usage(gameDir, backupDir) {
  const dir = String(gameDir || '');
  let exists = false;
  try { exists = !!dir && fs.statSync(dir).isDirectory(); } catch { exists = false; }
  if (!exists) return { gameDir: dir, exists: false, total: 0, parts: [] };
  const parts = PARTS.map((p) => {
    if (p.key === 'backups' && String(backupDir || '').trim()) {
      let size = 0;
      try { if (fs.statSync(backupDir).isDirectory()) size = sizeOf(backupDir); } catch { /* 不存在就 0 */ }
      return { key: p.key, label: p.label, size };
    }
    return { key: p.key, label: p.label, size: partSize(dir, p.dirs) };
  });
  const total = parts.reduce((a, b) => a + b.size, 0);
  return { gameDir: dir, exists: true, total, parts };
}

module.exports = { usage, PARTS };
