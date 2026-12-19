// 数据包管理：按存档列出 datapacks、启停（改名 .disabled）、删除、导入
const fs = require('fs');
const path = require('path');
const { openZip } = require('../util/zipread');

function savesDir(gameDir) {
  return path.join(gameDir, 'saves');
}

/** 列出存档（只给名字、时间、大小，够界面选世界用） */
function listWorlds(gameDir) {
  const root = savesDir(gameDir);
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const name of fs.readdirSync(root)) {
    const full = path.join(root, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isDirectory()) continue;
    // 存档一定有 level.dat，没有的多是临时目录
    if (!fs.existsSync(path.join(full, 'level.dat'))) continue;
    out.push({ name, mtime: st.mtimeMs });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function dpDir(gameDir, worldName) {
  const world = path.basename(String(worldName || ''));
  if (!world) throw new Error('未选择存档');
  const dir = path.join(savesDir(gameDir), world, 'datapacks');
  return { world, dir };
}

function listDatapacks(gameDir, worldName) {
  const { world, dir } = dpDir(gameDir, worldName);
  if (!fs.existsSync(dir)) return { world, items: [] };
  const items = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.isDirectory()) continue;
    if (!/\.(zip|jar)(\.disabled)?$/i.test(name)) continue;
    const disabled = /\.disabled$/i.test(name);
    let meta = { name: '', description: '' };
    try {
      const zip = openZip(full);
      if (zip.names.includes('pack.mcmeta')) {
        const j = JSON.parse(Buffer.from(zip.read('pack.mcmeta')).toString('utf8'));
        const pack = (j && j.pack) || {};
        meta.description = typeof pack.description === 'string'
          ? pack.description
          : (pack.description && JSON.stringify(pack.description)) || '';
        meta.packFormat = pack.pack_format || 0;
      } else {
        meta.description = '（没有 pack.mcmeta，游戏可能不会加载它）';
      }
    } catch {
      meta.description = '（读不出 pack.mcmeta）';
    }
    items.push({
      name,
      disabled,
      size: st.size,
      mtime: st.mtimeMs,
      description: meta.description || '',
      packFormat: meta.packFormat || 0,
      path: full,
    });
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  return { world, items };
}

function setEnabled(gameDir, worldName, fileName, enabled) {
  const { dir } = dpDir(gameDir, worldName);
  const name = path.basename(String(fileName || ''));
  const cur = path.join(dir, name);
  if (!name || !fs.existsSync(cur)) throw new Error('数据包不存在');
  const target = enabled
    ? path.join(dir, name.replace(/\.disabled$/i, ''))
    : (/\.disabled$/i.test(name) ? cur : path.join(dir, `${name}.disabled`));
  if (cur !== target) fs.renameSync(cur, target);
  return { ok: true, name: path.basename(target) };
}

function remove(gameDir, worldName, fileName) {
  const { dir } = dpDir(gameDir, worldName);
  const name = path.basename(String(fileName || ''));
  const full = path.join(dir, name);
  if (!name || !fs.existsSync(full)) throw new Error('数据包不存在');
  fs.rmSync(full, { force: true });
  return { ok: true };
}

/** 导入一个 zip 数据包到指定存档 */
function importPack(gameDir, worldName, zipPath) {
  const { dir } = dpDir(gameDir, worldName);
  const src = String(zipPath || '');
  if (!src || !fs.existsSync(src)) throw new Error('文件不存在');
  const base = path.basename(src);
  if (!/\.zip$/i.test(base)) throw new Error('数据包必须是 .zip');
  fs.mkdirSync(dir, { recursive: true });
  // 同名时加序号，别覆盖用户已有的包
  let name = base;
  let n = 2;
  while (fs.existsSync(path.join(dir, name))) {
    name = base.replace(/\.zip$/i, ` (${n++}).zip`);
  }
  fs.copyFileSync(src, path.join(dir, name));
  return { ok: true, name };
}

module.exports = { listWorlds, listDatapacks, setEnabled, remove, importPack };
