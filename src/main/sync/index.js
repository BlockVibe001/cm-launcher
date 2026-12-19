/**
 * 云同步（WebDAV）核心逻辑。
 *
 * 三个同步单元：设置白名单、实例逻辑配置、模组清单（只清单，不上传 jar）。
 * 存档是独立可选操作，手动上传/下载，要求游戏已退出，默认上限 512 MB。
 *
 * 冲突原则：只要可能覆盖对方改动就停下，交给用户三选一，绝不静默覆盖。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app } = require('electron');
// 解压包较重，首次用到时再加载（启动路径不需要）
let _extract;
const extract = (...args) => (_extract || (_extract = require('extract-zip')))(...args);
const configMod = require('../config');
const secrets = require('../secrets');
const logger = require('../logger');
const webdav = require('./webdav');

const ROOT = 'nebula-launcher';
const MANIFEST = `${ROOT}/manifest.json`;
const BUNDLE = `${ROOT}/bundle.json`;
const SAVES_DIR = `${ROOT}/saves`;
const SCHEMA = 1;
const SAVE_MAX = 512 * 1024 * 1024;

const UNIT_KEYS = ['settings', 'instances', 'mods'];
const UNIT_LABELS = { settings: '启动器设置', instances: '实例配置', mods: '模组清单' };

// 只同步这些设置，避免把账号、路径、本机缓存带到别的设备
const SETTINGS_KEYS = [
  'accent', 'theme', 'ui', 'islandEnabled', 'notifyTypes',
  'homeMode', 'homeWidgets', 'browserDownloadMode', 'browserBookmarks',
  'mirror', 'showSnapshots', 'speedBoost', 'aiCrash',
  'recipeNamespace', 'recipePackFormat',
];

const INSTANCE_KEYS = ['name', 'versionId', 'modLoader', 'loaderVersion', 'memory', 'jvmArgs', 'icon'];

let cfg = null;
let hooks = {};
let sessionPassword = '';

function init(config, h) {
  cfg = config;
  hooks = h || {};
}

function getConfig() {
  return cfg || configMod;
}

// ---------------- 通用 ----------------
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function hashText(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function unit(data) {
  return { data, hash: hashText(stableStringify(data)) };
}

function fmtSize(n) {
  if (n > 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (n > 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n > 1024) return `${(n / 1024).toFixed(0)} KB`;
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

// ---------------- 凭据 ----------------
function credentialsPath() {
  return path.join(app.getPath('userData'), 'sync-credentials.json');
}

function storedPassword() {
  try {
    const obj = JSON.parse(fs.readFileSync(credentialsPath(), 'utf8'));
    return secrets.decrypt(obj.password || '') || '';
  } catch {
    return '';
  }
}

function password() {
  return sessionPassword || storedPassword();
}

// ---------------- 本地状态 ----------------
function statePath() {
  return path.join(app.getPath('userData'), 'sync-state.json');
}

function readState() {
  try {
    const st = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
    if (!st || typeof st !== 'object') throw new Error('bad');
    if (!st.deviceId) st.deviceId = crypto.randomUUID();
    if (!st.base || typeof st.base !== 'object') st.base = {};
    if (!st.remoteBase || typeof st.remoteBase !== 'object') st.remoteBase = {};
    return st;
  } catch {
    return { deviceId: crypto.randomUUID(), base: {}, remoteBase: {}, lastSyncAt: 0 };
  }
}

function writeState(st) {
  fs.mkdirSync(path.dirname(statePath()), { recursive: true });
  fs.writeFileSync(statePath(), JSON.stringify(st, null, 2));
}

// ---------------- 本地数据 ----------------
function collectSettings() {
  const all = getConfig().getAll();
  const out = {};
  for (const k of SETTINGS_KEYS) {
    if (all[k] !== undefined) out[k] = all[k];
  }
  return out;
}

function collectInstances() {
  const all = getConfig().getAll();
  const out = {};
  for (const [id, inst] of Object.entries(all.instances || {})) {
    if (!inst || typeof inst !== 'object') continue;
    const item = {};
    for (const k of INSTANCE_KEYS) {
      if (inst[k] !== undefined) item[k] = inst[k];
    }
    out[id] = item;
  }
  return out;
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const rs = fs.createReadStream(file);
    rs.on('data', (d) => h.update(d));
    rs.on('error', reject);
    rs.on('end', () => resolve(h.digest('hex')));
  });
}

async function listMods(gameDir) {
  const dir = path.join(gameDir || '', 'mods');
  if (!gameDir || !fs.existsSync(dir)) return [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  names = names.filter((n) => /\.jar(\.disabled)?$/i.test(n)).sort();
  const out = [];
  for (const name of names) {
    const full = path.join(dir, name);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      // eslint-disable-next-line no-await-in-loop
      out.push({
        name,
        size: st.size,
        sha256: await hashFile(full),
        enabled: !/\.disabled$/i.test(name),
      });
    } catch {}
  }
  return out;
}

async function collectLocalUnits() {
  const all = getConfig().getAll();
  const mods = {};
  const instances = all.instances || {};
  for (const [id, inst] of Object.entries(instances)) {
    if (!inst || typeof inst !== 'object') continue;
    const gameDir = inst.gameDir || all.gameDir;
    // eslint-disable-next-line no-await-in-loop
    mods[id] = await listMods(gameDir);
  }
  return {
    settings: unit(collectSettings()),
    instances: unit(collectInstances()),
    mods: unit(mods),
  };
}

// ---------------- 远端读写 ----------------
function buildClient() {
  const s = getConfig().get('sync') || {};
  if (!s.url) throw new Error('请先配置 WebDAV 地址');
  return webdav.createClient({ url: s.url, username: s.username || '', password: password() });
}

async function readManifest(client) {
  const text = await client.getText(MANIFEST);
  if (!text) return null;
  let obj;
  try { obj = JSON.parse(text); } catch { throw new Error('云端 manifest.json 不是有效 JSON'); }
  if (!obj || typeof obj !== 'object') throw new Error('云端 manifest.json 结构不正确');
  if (Number(obj.schema || 0) > SCHEMA) throw new Error('云端数据来自更新版本的启动器，请先升级');
  return obj;
}

function backupDir() {
  const name = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(app.getPath('userData'), 'sync-backup', name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function backupLocal() {
  const dir = backupDir();
  const cfgPath = path.join(app.getPath('userData'), 'config.json');
  if (fs.existsSync(cfgPath)) fs.copyFileSync(cfgPath, path.join(dir, 'config.json'));
  if (fs.existsSync(statePath())) fs.copyFileSync(statePath(), path.join(dir, 'sync-state.json'));
  return dir;
}

async function backupRemote(client) {
  try {
    const dir = backupDir();
    const man = await client.getText(MANIFEST);
    if (man) fs.writeFileSync(path.join(dir, 'manifest.json'), man);
    const bundle = await client.getText(BUNDLE);
    if (bundle) fs.writeFileSync(path.join(dir, 'bundle.json'), bundle);
    return dir;
  } catch (e) {
    logger.warn(`[sync] 备份云端数据失败：${e.message}`);
    return '';
  }
}

// ---------------- 冲突 ----------------
function compare(local, manifest, state) {
  const remoteUnits = (manifest && manifest.units) || {};
  const changedLocal = new Set();
  const changedRemote = new Set();
  for (const k of UNIT_KEYS) {
    if (local[k].hash !== state.base[k]) changedLocal.add(k);
    const rh = remoteUnits[k] && remoteUnits[k].hash;
    if (rh && rh !== state.remoteBase[k]) changedRemote.add(k);
  }
  return { changedLocal, changedRemote };
}

function conflictUnits(keys, local, manifest) {
  const remoteUnits = (manifest && manifest.units) || {};
  return keys.map((k) => ({
    key: k,
    label: UNIT_LABELS[k],
    localHash: local[k].hash.slice(0, 12),
    remoteHash: String((remoteUnits[k] && remoteUnits[k].hash) || '').slice(0, 12),
    remoteUpdatedAt: (remoteUnits[k] && remoteUnits[k].updatedAt) || (manifest && manifest.updatedAt) || 0,
    remoteDevice: (manifest && manifest.deviceId) || '',
  }));
}

// ---------------- 上传 / 下载 ----------------
async function uploadAll(client, local, state, manifest) {
  const ts = Date.now();
  const deviceId = state.deviceId;
  const bundle = { schema: SCHEMA, app: 'nebula-launcher', deviceId, updatedAt: ts, units: {} };
  const man = { schema: SCHEMA, app: 'nebula-launcher', deviceId, updatedAt: ts, units: {} };
  for (const k of UNIT_KEYS) {
    bundle.units[k] = { data: local[k].data, hash: local[k].hash, updatedAt: ts };
    man.units[k] = { hash: local[k].hash, updatedAt: ts };
  }

  const remoteBackup = await backupRemote(client);
  await client.ensureCollection(ROOT);
  await client.put(BUNDLE, JSON.stringify(bundle));
  await client.put(MANIFEST, JSON.stringify(man));

  for (const k of UNIT_KEYS) {
    state.base[k] = local[k].hash;
    state.remoteBase[k] = local[k].hash;
  }
  state.lastSyncAt = ts;
  writeState(state);
  getConfig().set('sync', { ...(getConfig().get('sync') || {}), lastSyncAt: ts });

  return {
    ok: true,
    uploaded: true,
    direction: 'upload',
    updatedAt: ts,
    units: UNIT_KEYS.map((k) => UNIT_LABELS[k]),
    backup: remoteBackup,
  };
}

function buildApplyPatch(units) {
  const patch = {};
  const st = units.settings;
  if (st && st.data && typeof st.data === 'object') {
    for (const k of SETTINGS_KEYS) {
      if (st.data[k] !== undefined) patch[k] = st.data[k];
    }
  }
  const inst = units.instances;
  if (inst && inst.data && typeof inst.data === 'object') {
    const cur = getConfig().get('instances') || {};
    const merged = { ...cur };
    for (const [id, v] of Object.entries(inst.data)) {
      if (!v || typeof v !== 'object') continue;
      const prev = cur[id] || {};
      merged[id] = {
        ...prev,
        name: String(v.name || prev.name || id),
        versionId: String(v.versionId || ''),
        modLoader: String(v.modLoader || 'vanilla'),
        loaderVersion: String(v.loaderVersion || ''),
        memory: (v.memory === null || v.memory === undefined) ? null : (Number(v.memory) || null),
        jvmArgs: String(v.jvmArgs || ''),
        icon: String(v.icon || '⛏'),
        gameDir: prev.gameDir || '',
        javaPath: prev.javaPath || '',
      };
    }
    patch.instances = merged;
  }
  return patch;
}

function diffMods(remoteUnit, localUnit) {
  const remote = (remoteUnit && remoteUnit.data) || {};
  const local = (localUnit && localUnit.data) || {};
  const out = [];
  for (const [id, list] of Object.entries(remote)) {
    const have = new Set(((local[id] || [])).map((m) => `${m.name}|${m.sha256}`));
    for (const m of Array.isArray(list) ? list : []) {
      if (!have.has(`${m.name}|${m.sha256}`)) out.push({ instanceId: id, name: m.name });
      if (out.length >= 50) return out;
    }
  }
  return out;
}

async function downloadAll(client, manifest, state, local) {
  const text = await client.getText(BUNDLE);
  if (!text) throw new Error('云端缺少 bundle.json，无法下载');
  let bundle;
  try { bundle = JSON.parse(text); } catch { throw new Error('云端 bundle.json 不是有效 JSON'); }
  if (!bundle || typeof bundle !== 'object' || !bundle.units) throw new Error('云端 bundle.json 结构不正确');
  if (Number(bundle.schema || 0) > SCHEMA) throw new Error('云端数据来自更新版本的启动器，请先升级');

  const backup = backupLocal();
  const patch = buildApplyPatch(bundle.units);
  if (Object.keys(patch).length) getConfig().update(patch);

  const ids = Object.keys(getConfig().get('instances') || {});
  if (!ids.includes(getConfig().get('selectedInstance'))) {
    getConfig().set('selectedInstance', ids[0] || '');
  }

  const after = {
    settings: unit(collectSettings()),
    instances: unit(collectInstances()),
    mods: local.mods,
  };
  for (const k of UNIT_KEYS) {
    state.base[k] = after[k].hash;
    state.remoteBase[k] = (manifest.units[k] && manifest.units[k].hash) || after[k].hash;
  }
  state.lastSyncAt = Date.now();
  writeState(state);
  getConfig().set('sync', { ...(getConfig().get('sync') || {}), lastSyncAt: state.lastSyncAt });

  return {
    ok: true,
    downloaded: true,
    direction: 'download',
    updatedAt: bundle.updatedAt || Date.now(),
    backup,
    missingMods: diffMods(bundle.units.mods, local.mods),
  };
}

// ---------------- 对外：设置 / 测试 ----------------
function getSettings() {
  const s = getConfig().get('sync') || {};
  return {
    url: s.url || '',
    username: s.username || '',
    includeSaves: s.includeSaves === true,
    lastSyncAt: Number(s.lastSyncAt) || 0,
    hasPassword: !!password(),
  };
}

async function saveSettings(p = {}) {
  try {
    const url = String(p.url || '').trim();
    if (url) webdav.normalizeBase(url);
    const cur = getConfig().get('sync') || {};
    getConfig().set('sync', {
      ...cur,
      url,
      username: String(p.username || ''),
      includeSaves: p.includeSaves === true,
    });

    let warning = '';
    const pw = String(p.password || '');
    if (pw) {
      if (secrets.available()) {
        fs.mkdirSync(path.dirname(credentialsPath()), { recursive: true });
        fs.writeFileSync(credentialsPath(), JSON.stringify({ password: secrets.encrypt(pw) }, null, 2));
        sessionPassword = '';
      } else {
        sessionPassword = pw;
        warning = '系统加密不可用，密码只保存在本次会话，重启后需要重新输入';
      }
    }
    return { ok: true, hasPassword: !!password(), warning };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function test(p = {}) {
  try {
    const s = getConfig().get('sync') || {};
    const url = String(p.url !== undefined ? p.url : (s.url || '')).trim();
    const username = String(p.username !== undefined ? p.username : (s.username || ''));
    const pw = String(p.password || '') || password();
    const client = webdav.createClient({ url, username, password: pw });
    const res = await client.probe();
    return { ...res, url: client.base };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ---------------- 对外：同步 ----------------
async function run(direction) {
  if (!['upload', 'download'].includes(direction)) return { ok: false, error: '未知操作' };
  try {
    const client = buildClient();
    const state = readState();
    const manifest = await readManifest(client);
    const local = await collectLocalUnits();
    const cmp = compare(local, manifest, state);
    const remoteUnits = (manifest && manifest.units) || {};

    if (direction === 'upload') {
      const conflicts = [...cmp.changedRemote].filter((k) => remoteUnits[k] && remoteUnits[k].hash !== local[k].hash);
      if (conflicts.length) {
        return {
          ok: false,
          conflict: true,
          direction,
          units: conflictUnits(conflicts, local, manifest),
          remoteUpdatedAt: manifest && manifest.updatedAt,
        };
      }
      if (manifest && !cmp.changedLocal.size) return { ok: true, upToDate: true };
      return uploadAll(client, local, state, manifest);
    }

    if (!manifest) return { ok: false, error: '云端还没有同步数据，请先在一台设备上上传' };
    const conflicts = [...cmp.changedLocal].filter((k) => remoteUnits[k] && remoteUnits[k].hash !== local[k].hash);
    if (conflicts.length) {
      return {
        ok: false,
        conflict: true,
        direction,
        units: conflictUnits(conflicts, local, manifest),
        remoteUpdatedAt: manifest.updatedAt,
      };
    }
    return downloadAll(client, manifest, state, local);
  } catch (e) {
    logger.warn(`[sync] ${direction} 失败：${e.message}`);
    return { ok: false, error: e.message };
  }
}

async function forceUpload() {
  const client = buildClient();
  const state = readState();
  const manifest = await readManifest(client);
  const local = await collectLocalUnits();
  return uploadAll(client, local, state, manifest);
}

async function forceDownload() {
  const client = buildClient();
  const state = readState();
  const manifest = await readManifest(client);
  if (!manifest) throw new Error('云端还没有同步数据');
  const local = await collectLocalUnits();
  return downloadAll(client, manifest, state, local);
}

async function resolve(choice) {
  try {
    if (choice === 'local') return await forceUpload();
    if (choice === 'remote') return await forceDownload();
    return { ok: false, cancelled: true };
  } catch (e) {
    logger.warn(`[sync] 冲突处理失败：${e.message}`);
    return { ok: false, error: e.message };
  }
}

// ---------------- 存档 ----------------
function assertGameClosed() {
  if (hooks.isGameRunning && hooks.isGameRunning()) {
    throw new Error('游戏正在运行，请先退出游戏再同步存档');
  }
}

function resolveGameDir(instanceId) {
  const inst = (getConfig().get('instances') || {})[instanceId];
  if (!inst) throw new Error('实例不存在');
  const dir = inst.gameDir || getConfig().get('gameDir');
  if (!dir) throw new Error('这个实例没有可用的游戏目录');
  return dir;
}

function zipDir(src, dest) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      reject(new Error('存档同步暂只支持 Windows（依赖系统自带压缩）'));
      return;
    }
    const esc = (s) => String(s).replace(/'/g, "''");
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$items = Get-ChildItem -LiteralPath '${esc(src)}' -Force`,
      "if (-not $items) { throw '目录为空' }",
      `Compress-Archive -LiteralPath $items.FullName -DestinationPath '${esc(dest)}' -Force`,
    ].join('; ');
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
    ], { windowsHide: true });
    let err = '';
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(err.trim() || `压缩失败（退出码 ${code}）`));
    });
  });
}

async function uploadSaves(instanceId) {
  try {
    const s = getConfig().get('sync') || {};
    if (!s.includeSaves) return { ok: false, error: '请先在同步设置里开启「同步存档」' };
    assertGameClosed();
    const gameDir = resolveGameDir(instanceId);
    const saves = path.join(gameDir, 'saves');
    if (!fs.existsSync(saves)) return { ok: false, error: '这个实例还没有存档目录' };
    const stats = dirStats(saves);
    if (!stats.files) return { ok: false, error: '存档目录是空的' };
    if (stats.size > SAVE_MAX) {
      return { ok: false, error: `存档约 ${fmtSize(stats.size)}，超过 512 MB 上限` };
    }

    const tmpDir = path.join(app.getPath('userData'), 'sync-tmp');
    fs.mkdirSync(tmpDir, { recursive: true });
    const zip = path.join(tmpDir, `saves-${Date.now()}.zip`);
    await zipDir(saves, zip);

    const client = buildClient();
    await client.ensureCollection(SAVES_DIR);
    await client.putFile(`${SAVES_DIR}/${encodeURIComponent(instanceId)}.zip`, zip, 'application/zip');
    try { fs.unlinkSync(zip); } catch {}

    return { ok: true, size: stats.size, files: stats.files };
  } catch (e) {
    logger.warn(`[sync] 上传存档失败：${e.message}`);
    return { ok: false, error: e.message };
  }
}

async function downloadSaves(instanceId) {
  let tempDir = '';
  try {
    const s = getConfig().get('sync') || {};
    if (!s.includeSaves) return { ok: false, error: '请先在同步设置里开启「同步存档」' };
    assertGameClosed();
    const gameDir = resolveGameDir(instanceId);
    fs.mkdirSync(gameDir, { recursive: true });

    const tmpDir = path.join(app.getPath('userData'), 'sync-tmp');
    fs.mkdirSync(tmpDir, { recursive: true });
    const zip = path.join(tmpDir, `dl-${Date.now()}.zip`);

    const client = buildClient();
    const res = await client.getToFile(`${SAVES_DIR}/${encodeURIComponent(instanceId)}.zip`, zip, SAVE_MAX);
    if (!res) return { ok: false, error: '云端没有这个实例的存档' };

    tempDir = path.join(gameDir, `.sync-saves-${Date.now()}`);
    fs.mkdirSync(tempDir, { recursive: true });
    await extract(zip, { dir: tempDir });
    const stats = dirStats(tempDir);
    if (!stats.files) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      return { ok: false, error: '云端存档包是空的' };
    }

    const saves = path.join(gameDir, 'saves');
    const bak = path.join(gameDir, `saves.sync-bak-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    let moved = false;
    if (fs.existsSync(saves)) {
      fs.renameSync(saves, bak);
      moved = true;
    }
    try {
      fs.renameSync(tempDir, saves);
      tempDir = '';
    } catch (e) {
      if (moved) {
        try { fs.renameSync(bak, saves); } catch {}
      }
      throw e;
    } finally {
      try { fs.unlinkSync(zip); } catch {}
    }

    return { ok: true, files: stats.files, size: stats.size, backup: bak };
  } catch (e) {
    if (tempDir) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    }
    logger.warn(`[sync] 下载存档失败：${e.message}`);
    return { ok: false, error: e.message };
  }
}

module.exports = {
  init,
  getSettings,
  saveSettings,
  test,
  run,
  resolve,
  uploadSaves,
  downloadSaves,
  buildClient,
  zipDir,
  SAVE_MAX,
};
