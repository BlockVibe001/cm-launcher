/**
 * 云端备份（WebDAV，默认关闭）。
 *
 * 把实例配置和存档打包上传到 WebDAV 的 nebula-launcher/backups/<id>/ 目录，
 * 能列出、还原、删除云端备份。WebDAV 客户端与凭据直接复用云同步（sync）。
 *
 * 功能锁：config.cloudBackup.enabled。关闭时所有对外操作返回 locked，
 * 界面提示先在设置里开启，不触发任何真实上传/下载。
 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
// 解压包较重，首次用到时再加载（启动路径不需要）
let _extract;
const extract = (...args) => (_extract || (_extract = require('extract-zip')))(...args);
const config = require('./config');
const logger = require('./logger');
const sync = require('./sync');
const instances = require('./minecraft/instances');

const ROOT = 'nebula-launcher';
const BACKUP_ROOT = `${ROOT}/backups`;
const INDEX = `${BACKUP_ROOT}/index.json`;
const SCHEMA = 1;
const SAVE_MAX = 512 * 1024 * 1024;

const INSTANCE_KEYS = ['name', 'versionId', 'modLoader', 'loaderVersion', 'memory', 'jvmArgs', 'icon'];

let hooks = {};

function init(h) {
  hooks = h || {};
}

function getConfig() {
  return config;
}

function isEnabled() {
  const cb = getConfig().get('cloudBackup') || {};
  return cb.enabled === true;
}

function locked() {
  return { ok: false, locked: true, error: '云端备份未启用，请先在设置里开启' };
}

function fail(error, step) {
  return { ok: false, error, step: step || '' };
}

function fmtSize(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function dirStats(dir) {
  let size = 0;
  let files = 0;
  const walk = (d) => {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const ent of list) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        try {
          size += fs.statSync(full).size;
          files += 1;
        } catch {}
      }
    }
  };
  walk(dir);
  return { size, files };
}

function buildClient() {
  if (hooks.buildClient) return hooks.buildClient();
  return sync.buildClient();
}

function assertGameClosed() {
  if (hooks.isGameRunning && hooks.isGameRunning()) {
    throw new Error('游戏正在运行，请先退出游戏再还原存档');
  }
}

function backupId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `backup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function uniqueName(base, all) {
  const names = new Set(Object.values(all || {}).map((x) => x && x.name).filter(Boolean));
  const trimmed = String(base || '实例').slice(0, 72);
  if (!names.has(trimmed)) return trimmed;
  let n = 2;
  let candidate = `${trimmed} (${n})`;
  while (names.has(candidate)) candidate = `${trimmed} (${++n})`;
  return candidate;
}

function uniqueId(all) {
  let id = `inst_${Date.now().toString(36)}`;
  while (all[id]) id += 'x';
  return id;
}

// ---------------- 状态 / 功能锁 ----------------
function status() {
  const cb = getConfig().get('cloudBackup') || {};
  let settings = {};
  try { settings = sync.getSettings() || {}; } catch {}
  return {
    ok: true,
    enabled: cb.enabled === true,
    lastBackupAt: Number(cb.lastBackupAt) || 0,
    webdavConfigured: !!settings.url,
    hasPassword: !!settings.hasPassword,
  };
}

function setEnabled(on) {
  const cur = getConfig().get('cloudBackup') || {};
  getConfig().set('cloudBackup', { ...cur, enabled: !!on });
  return { ok: true, enabled: !!on };
}

// ---------------- 云端索引 ----------------
async function readIndex(client) {
  const text = await client.getText(INDEX);
  if (!text) return [];
  try {
    const obj = JSON.parse(text);
    return Array.isArray(obj.backups) ? obj.backups : [];
  } catch (e) {
    logger.warn(`[cloud-backup] index.json 损坏：${e.message}`);
    return [];
  }
}

async function writeIndex(client, backups) {
  const obj = {
    schema: SCHEMA,
    app: 'nebula-launcher',
    updatedAt: Date.now(),
    backups,
  };
  await client.ensureCollection(BACKUP_ROOT);
  await client.put(INDEX, JSON.stringify(obj, null, 2));
}

/** 索引缺失 / 服务端不返回索引时，退回 PROPFIND 逐个读 manifest */
async function listFromServer(client) {
  let entries = [];
  try {
    entries = await client.list(`${BACKUP_ROOT}/`);
  } catch (e) {
    throw new Error(`服务端不支持列出备份目录：${e.message}`);
  }
  const dirs = entries.filter((e) => e.isDir && /^backup-[0-9A-Za-z-]+$/.test(e.name));
  const out = [];
  for (const d of dirs) {
    // eslint-disable-next-line no-await-in-loop
    const text = await client.getText(`${BACKUP_ROOT}/${d.name}/manifest.json`).catch(() => null);
    if (!text) continue;
    try {
      const man = JSON.parse(text);
      if (man && man.id === d.name) out.push(man);
    } catch {}
  }
  return out;
}

// ---------------- 创建备份 ----------------
async function createBackup(opts = {}) {
  if (!isEnabled()) return locked();
  let tempDir = '';
  try {
    const client = buildClient();
    const all = getConfig().get('instances') || {};
    const wanted = Array.isArray(opts.instanceIds) && opts.instanceIds.length
      ? opts.instanceIds.filter((id) => all[id])
      : Object.keys(all);
    if (!wanted.length) return fail('本机还没有实例，没有可备份的内容', 'instances');

    const includeSaves = opts.includeSaves !== false;
    const id = backupId();
    const remoteDir = `${BACKUP_ROOT}/${id}`;
    tempDir = path.join(app.getPath('userData'), 'cloud-backup-tmp', id);
    fs.mkdirSync(tempDir, { recursive: true });

    const warnings = [];
    const payloadInstances = {};
    for (const iid of wanted) {
      const inst = all[iid] || {};
      const item = {};
      for (const k of INSTANCE_KEYS) {
        if (inst[k] !== undefined) item[k] = inst[k];
      }
      payloadInstances[iid] = item;
    }

    await client.ensureCollection(remoteDir);
    await client.put(`${remoteDir}/instances.json`, JSON.stringify({
      schema: SCHEMA,
      app: 'nebula-launcher',
      createdAt: Date.now(),
      instances: payloadInstances,
    }, null, 2));

    // 存档：按游戏目录去重，多个实例共用同一目录时只压一份
    const saves = [];
    let totalSize = 0;
    if (includeSaves) {
      const dirs = new Map();
      for (const iid of wanted) {
        const inst = all[iid] || {};
        const gameDir = inst.gameDir || getConfig().get('gameDir');
        if (!gameDir) {
          warnings.push(`实例「${inst.name || iid}」没有游戏目录，跳过存档`);
          continue;
        }
        const savesDir = path.join(gameDir, 'saves');
        if (!fs.existsSync(savesDir)) continue;
        const stats = dirStats(savesDir);
        if (!stats.files) continue;
        if (stats.size > SAVE_MAX) {
          warnings.push(`实例「${inst.name || iid}」的存档约 ${fmtSize(stats.size)}，超过 512 MB，已跳过`);
          continue;
        }
        const key = path.resolve(gameDir);
        if (!dirs.has(key)) dirs.set(key, { savesDir, size: stats.size, files: stats.files, names: [] });
        dirs.get(key).names.push(inst.name || iid);
      }

      let n = 0;
      for (const info of dirs.values()) {
        n += 1;
        const file = `saves-${n}.zip`;
        const local = path.join(tempDir, file);
        try {
          // eslint-disable-next-line no-await-in-loop
          await sync.zipDir(info.savesDir, local);
          // eslint-disable-next-line no-await-in-loop
          await client.ensureCollection(`${remoteDir}/saves`);
          // eslint-disable-next-line no-await-in-loop
          const res = await client.putFile(`${remoteDir}/saves/${file}`, local, 'application/zip');
          const size = (res && res.size) || fs.statSync(local).size;
          totalSize += size;
          saves.push({ file, size, files: info.files, originalSize: info.size, instances: info.names });
        } catch (e) {
          warnings.push(`存档「${info.names.join('、')}」打包/上传失败：${e.message}`);
        }
      }
    }

    const manifest = {
      schema: SCHEMA,
      app: 'nebula-launcher',
      id,
      createdAt: Date.now(),
      instanceCount: wanted.length,
      instances: wanted.map((iid) => ({
        name: (all[iid] && all[iid].name) || iid,
        versionId: (all[iid] && all[iid].versionId) || '',
      })),
      includeSaves,
      saves,
      totalSize,
    };
    await client.put(`${remoteDir}/manifest.json`, JSON.stringify(manifest, null, 2));

    let indexWarning = '';
    try {
      const backups = await readIndex(client);
      const next = backups.filter((b) => b && b.id !== id);
      next.push(manifest);
      next.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      await writeIndex(client, next);
    } catch (e) {
      indexWarning = `备份已完成，但云端索引写入失败（下次会回退为目录扫描）：${e.message}`;
    }

    getConfig().set('cloudBackup', { ...(getConfig().get('cloudBackup') || {}), lastBackupAt: manifest.createdAt });
    return {
      ok: true,
      id,
      createdAt: manifest.createdAt,
      instances: wanted.length,
      saves: saves.length,
      totalSize,
      warnings: indexWarning ? [...warnings, indexWarning] : warnings,
    };
  } catch (e) {
    logger.warn(`[cloud-backup] 创建备份失败：${e.message}`);
    return fail('创建云端备份失败：' + e.message, 'create');
  } finally {
    if (tempDir) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    }
  }
}

// ---------------- 列出备份 ----------------
async function listBackups() {
  if (!isEnabled()) return locked();
  try {
    const client = buildClient();
    let backups = [];
    let warnings = [];
    try {
      backups = await readIndex(client);
    } catch (e) {
      warnings.push(`读取云端索引失败：${e.message}`);
    }
    if (!backups.length) {
      backups = await listFromServer(client);
    }
    backups = backups
      .filter((b) => b && /^backup-[0-9A-Za-z-]+$/.test(String(b.id)))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!backups.length && !warnings.length) warnings.push('云端还没有备份');
    return { ok: true, backups, warnings };
  } catch (e) {
    logger.warn(`[cloud-backup] 列出备份失败：${e.message}`);
    return fail('列出云端备份失败：' + e.message, 'list');
  }
}

// ---------------- 还原 ----------------
function restoreLocalBackupDir() {
  const name = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(app.getPath('userData'), 'cloud-backup-restore', name);
  fs.mkdirSync(dir, { recursive: true });
  const cfgPath = path.join(app.getPath('userData'), 'config.json');
  if (fs.existsSync(cfgPath)) {
    try { fs.copyFileSync(cfgPath, path.join(dir, 'config.json')); } catch {}
  }
  return dir;
}

async function restoreBackup(id, opts = {}) {
  if (!isEnabled()) return locked();
  if (!/^backup-[0-9A-Za-z-]+$/.test(String(id || ''))) {
    return fail('备份编号不合法', 'restore');
  }
  let tempDir = '';
  try {
    const withSaves = opts.saves === true;
    if (withSaves) assertGameClosed();
    const client = buildClient();

    const manText = await client.getText(`${BACKUP_ROOT}/${id}/manifest.json`);
    if (!manText) return fail('云端找不到这个备份的记录，可能已被删除', 'restore');
    let man;
    try { man = JSON.parse(manText); } catch { return fail('云端备份记录不是有效 JSON，可能已损坏', 'restore'); }
    if (!man || typeof man !== 'object') return fail('云端备份记录结构不正确', 'restore');
    if (Number(man.schema || 0) > SCHEMA) return fail('这个备份来自更新版本的启动器，请先升级', 'restore');

    const instText = await client.getText(`${BACKUP_ROOT}/${id}/instances.json`);
    if (!instText) return fail('这个备份缺少实例配置（instances.json）', 'restore');
    let instData;
    try { instData = JSON.parse(instText); } catch { return fail('备份里的实例配置不是有效 JSON，无法还原', 'restore'); }
    const remoteInstances = instData && instData.instances;
    if (!remoteInstances || typeof remoteInstances !== 'object') {
      return fail('备份里的实例配置结构不正确', 'restore');
    }

    const localBackup = restoreLocalBackupDir();
    const warnings = [];
    const restored = [];
    for (const [oldId, value] of Object.entries(remoteInstances)) {
      if (!value || typeof value !== 'object') {
        warnings.push(`备份里的实例 ${oldId} 数据不完整，已跳过`);
        continue;
      }
      const name = String(value.name || '').trim();
      if (!name) {
        warnings.push(`备份里的实例 ${oldId} 没有名称，已跳过`);
        continue;
      }
      const all = getConfig().get('instances') || {};
      const newId = uniqueId(all);
      const newName = uniqueName(name, all);
      instances.saveInstance(newId, {
        name: newName,
        versionId: String(value.versionId || ''),
        gameDir: '',
        modLoader: String(value.modLoader || 'vanilla'),
        loaderVersion: String(value.loaderVersion || ''),
        javaPath: '',
        memory: (value.memory === null || value.memory === undefined) ? null : (Number(value.memory) || null),
        jvmArgs: String(value.jvmArgs || ''),
        icon: String(value.icon || '⛏'),
        group: '',
      });
      restored.push({ id: newId, name: newName, versionId: String(value.versionId || '') });
    }
    if (!restored.length) {
      return fail('备份里没有可以还原的实例', 'restore');
    }

    const failures = [];
    const savesRestored = [];
    if (withSaves) {
      const saves = Array.isArray(man.saves) ? man.saves : [];
      if (!saves.length) warnings.push('这个备份没有存档包，只还原了实例配置');
      const gameDir = getConfig().get('gameDir');
      if (saves.length && !gameDir) {
        failures.push({ name: '全部存档', reason: '本机还没有设置游戏目录，无法还原存档' });
      } else if (saves.length) {
        tempDir = path.join(app.getPath('userData'), 'cloud-backup-tmp', `restore-${Date.now()}`);
        fs.mkdirSync(tempDir, { recursive: true });
        const doneDirs = new Set();
        for (const item of saves) {
          const label = (item.instances && item.instances.join('、')) || item.file;
          if (!item || !item.file) {
            failures.push({ name: label, reason: '备份记录里的存档文件名缺失' });
            continue;
          }
          if (doneDirs.has(gameDir)) {
            warnings.push(`「${label}」与已还原的存档共用同一游戏目录，已跳过（避免覆盖）`);
            continue;
          }
          const zip = path.join(tempDir, `${Date.now()}-${path.basename(item.file)}`);
          // 解压目录必须放在游戏目录同盘，rename 才能跨过「存档目录替换」这一步
          const outDir = path.join(gameDir, `.cloud-backup-restore-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
          try {
            // eslint-disable-next-line no-await-in-loop
            const res = await client.getToFile(`${BACKUP_ROOT}/${id}/saves/${item.file}`, zip, SAVE_MAX * 2);
            if (!res) {
              failures.push({ name: label, reason: '云端存档包不存在' });
              continue;
            }
            fs.mkdirSync(outDir, { recursive: true });
            // eslint-disable-next-line no-await-in-loop
            await extract(zip, { dir: outDir });
            const stats = dirStats(outDir);
            if (!stats.files) {
              failures.push({ name: label, reason: '存档包解压后是空的' });
              continue;
            }
            const savesDir = path.join(gameDir, 'saves');
            const bak = path.join(gameDir, `saves.backup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
            let moved = false;
            if (fs.existsSync(savesDir)) {
              fs.renameSync(savesDir, bak);
              moved = true;
            }
            try {
              fs.renameSync(outDir, savesDir);
            } catch (e) {
              if (moved) {
                try { fs.renameSync(bak, savesDir); } catch {}
              }
              throw e;
            }
            doneDirs.add(gameDir);
            savesRestored.push({ name: label, files: stats.files, backup: moved ? bak : '' });
          } catch (e) {
            try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {}
            failures.push({ name: label, reason: e.message });
          }
        }
      }
    }

    const allAfter = getConfig().get('instances') || {};
    const ids = Object.keys(allAfter);
    if (!ids.includes(getConfig().get('selectedInstance'))) {
      getConfig().set('selectedInstance', ids[0] || '');
    }

    return {
      ok: true,
      backupAt: man.createdAt || 0,
      restored,
      savesRestored,
      failures,
      warnings,
      localBackup,
    };
  } catch (e) {
    logger.warn(`[cloud-backup] 还原失败：${e.message}`);
    return fail('还原云端备份失败：' + e.message, 'restore');
  } finally {
    if (tempDir) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    }
  }
}

// ---------------- 删除 ----------------
/** 删除一个备份目录；部分 WebDAV 服务端要求集合路径带结尾斜杠 */
async function deleteRemoteDir(client, id) {
  const first = await client.request('DELETE', `${BACKUP_ROOT}/${id}`);
  if (first.status === 404) return client.request('DELETE', `${BACKUP_ROOT}/${id}/`);
  return first;
}

async function deleteBackup(id) {
  if (!isEnabled()) return locked();
  if (!/^backup-[0-9A-Za-z-]+$/.test(String(id || ''))) {
    return fail('备份编号不合法', 'delete');
  }
  try {
    const client = buildClient();
    const res = await deleteRemoteDir(client, id);
    if (res.status !== 404 && !(res.status >= 200 && res.status < 300)) {
      return fail(`删除云端备份失败：HTTP ${res.status}`, 'delete');
    }
    // 目录删掉后同步索引；索引本身坏了也不影响目录已经删除的事实
    try {
      const backups = await readIndex(client);
      await writeIndex(client, backups.filter((b) => !b || b.id !== id));
    } catch (e) {
      logger.warn(`[cloud-backup] 删除后更新索引失败：${e.message}`);
    }
    return { ok: true, id };
  } catch (e) {
    logger.warn(`[cloud-backup] 删除失败：${e.message}`);
    return fail('删除云端备份失败：' + e.message, 'delete');
  }
}

// ---------------- 清理旧备份 ----------------
async function pruneBackups(keep) {
  if (!isEnabled()) return locked();
  const n = Math.min(50, Math.max(1, Number(keep) || 5));
  try {
    const client = buildClient();
    let backups = [];
    try {
      backups = await readIndex(client);
    } catch {}
    if (!backups.length) backups = await listFromServer(client);
    backups = backups
      .filter((b) => b && /^backup-[0-9A-Za-z-]+$/.test(String(b.id)))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const doomed = backups.slice(n);
    if (!doomed.length) return { ok: true, removed: 0, kept: backups.length };
    const failures = [];
    const failedIds = new Set();
    for (const b of doomed) {
      try {
        const res = await deleteRemoteDir(client, b.id);
        if (res.status !== 404 && !(res.status >= 200 && res.status < 300)) {
          failures.push(`${b.id}：HTTP ${res.status}`);
          failedIds.add(b.id);
        }
      } catch (e) {
        failures.push(`${b.id}：${e.message}`);
        failedIds.add(b.id);
      }
    }
    // 删失败的仍留在索引里，下次还能看到并重试
    const kept = backups.filter((b, i) => i < n || failedIds.has(b.id));
    try { await writeIndex(client, kept); } catch (e) { logger.warn(`[cloud-backup] 清理后更新索引失败：${e.message}`); }
    return { ok: true, removed: doomed.length - failures.length, kept: kept.length, failures };
  } catch (e) {
    logger.warn(`[cloud-backup] 清理失败：${e.message}`);
    return fail('清理云端备份失败：' + e.message, 'prune');
  }
}

module.exports = {
  init,
  status,
  setEnabled,
  createBackup,
  listBackups,
  restoreBackup,
  deleteBackup,
  pruneBackups,
  SAVE_MAX,
};
