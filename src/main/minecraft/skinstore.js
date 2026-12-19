/**
 * 皮肤 / 披风的使用记录与「按账号选中」持久化。
 *
 * 为什么要独立于 config.json：
 *  - config 会被频繁整体读写，把几十条纹理元数据塞进去会让它越来越臃肿；
 *  - 记录里只存文件名，纹理本体统一落在 userData/skins、userData/capes，
 *    避免把绝对路径写进配置（换机器 / 改目录后全失效）。
 *
 * 结构：
 *   skins:  { [accountKey]: { file, model, t } }
 *   capes:  { [accountKey]: { file, t } }
 *   skinHistory / capeHistory: [{ file, label, source, t }]（数组头部最新）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

const MAX_HISTORY = 24;
let cache = null;
let cachePath = null;

function dataDir() {
  return app.getPath('userData');
}

function storePath() {
  return path.join(dataDir(), 'skin-store.json');
}

function load() {
  if (cache) return cache;
  cachePath = storePath();
  try {
    cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  } catch {
    cache = {};
  }
  if (!cache || typeof cache !== 'object') cache = {};
  cache.version = 1;
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  cache.skins = obj(cache.skins);
  cache.capes = obj(cache.capes);
  cache.skinHistory = Array.isArray(cache.skinHistory) ? cache.skinHistory : [];
  cache.capeHistory = Array.isArray(cache.capeHistory) ? cache.capeHistory : [];
  return cache;
}

function save() {
  try {
    fs.mkdirSync(path.dirname(storePath()), { recursive: true });
    fs.writeFileSync(storePath(), JSON.stringify(load(), null, 2));
  } catch { /* 写盘失败不影响当前会话 */ }
}

function kindDir(kind) {
  const dir = path.join(dataDir(), kind === 'cape' ? 'capes' : 'skins');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function absOf(kind, file) {
  if (!file) return '';
  return path.join(kindDir(kind), path.basename(file));
}

function toDataUrl(buf) {
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function readDataUrl(kind, file) {
  try {
    const full = absOf(kind, file);
    const st = fs.statSync(full);
    if (!st.isFile() || st.size > 512 * 1024) return '';
    return toDataUrl(fs.readFileSync(full));
  } catch {
    return '';
  }
}

/** 账号标识：uuid 优先；离线账号单独命名空间，避免和同 uuid 的在线号互相覆盖 */
function accountKey(acc) {
  // 没登录也要有独立的命名空间，否则游客换了皮肤记不住选中项，页面一刷新就回到默认外观
  if (!acc) return 'guest';
  if (acc.uuid) {
    const id = String(acc.uuid).replace(/-/g, '').toLowerCase();
    return acc.type === 'offline' ? `offline:${id}` : id;
  }
  return acc.username ? `${acc.type || 'unknown'}:${acc.username}` : '';
}

/**
 * 把文件纳入本地缓存目录：已在目标目录则复用，否则按内容哈希复制一份。
 * 这样从任意位置选中的皮肤（包括临时文件）都会留下本地副本，记录不会失效。
 */
function ensureLocal(kind, filePath) {
  const dir = kindDir(kind);
  const src = path.resolve(String(filePath || ''));
  if (!fs.existsSync(src)) throw new Error(kind === 'cape' ? '斗篷文件不存在' : '皮肤文件不存在');
  const inside = path.dirname(src).toLowerCase() === dir.toLowerCase();
  if (inside) return path.basename(src);
  const buf = fs.readFileSync(src);
  const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 12);
  const name = `imported-${hash}.png`;
  const dest = path.join(dir, name);
  if (!fs.existsSync(dest)) fs.writeFileSync(dest, buf);
  return name;
}

function historyOf(kind) {
  return kind === 'cape' ? load().capeHistory : load().skinHistory;
}

/**
 * 记录一次「使用 / 上传 / 保存」。
 * opts: { source, label, model, t }
 */
function record(kind, filePath, opts = {}) {
  const file = ensureLocal(kind, filePath);
  const hist = historyOf(kind);
  const idx = hist.findIndex((h) => h && h.file === file);
  const prev = idx >= 0 ? hist[idx] : null;
  if (idx >= 0) hist.splice(idx, 1);
  const entry = {
    file,
    label: opts.label || (prev && prev.label) || file,
    source: opts.source || (prev && prev.source) || 'local',
    t: Number(opts.t) || (prev && prev.t) || Date.now(),
  };
  if (opts.model) entry.model = opts.model;
  else if (prev && prev.model) entry.model = prev.model;
  hist.unshift(entry);
  if (hist.length > MAX_HISTORY) hist.splice(MAX_HISTORY);
  save();
  return { file, path: absOf(kind, file), name: file, entry };
}

/** 当前账号选中的皮肤 / 披风 */
function selected(kind, account) {
  const key = accountKey(account);
  const store = kind === 'cape' ? load().capes : load().skins;
  let sel = key ? store[key] : null;
  // 登录态丢失（账号变成 null）后，也要认「最后一次主动使用的」皮肤：
  // 否则玩家换完皮肤重开启动器，按 uuid 找不到选中项，就回落成默认外观。
  if (!sel || !sel.file || !fs.existsSync(absOf(kind, sel.file))) {
    const active = kind === 'cape' ? load().activeCape : load().activeSkin;
    if (active && active.file && fs.existsSync(absOf(kind, active.file))) sel = active;
    else return null;
  }
  return { ...sel, path: absOf(kind, sel.file) };
}

function select(kind, account, filePath, opts = {}) {
  const rec = record(kind, filePath, opts);
  if (kind === 'cape') load().activeCape = { file: rec.file, t: Date.now() };
  else load().activeSkin = { file: rec.file, t: Date.now() };
  const key = accountKey(account);
  if (key) {
    const sel = { file: rec.file, t: Date.now() };
    if (opts.model) sel.model = opts.model;
    (kind === 'cape' ? load().capes : load().skins)[key] = sel;
  }
  save();
  return rec;
}

/** 给账号对象补上选中的皮肤/披风路径（切换账号、启动恢复时用） */
function applySelection(account) {
  if (!account) return account;
  const out = { ...account };
  const s = selected('skin', account);
  if (s) {
    out.skinPath = s.path;
    if (s.model) out.skinModel = s.model;
  }
  const c = selected('cape', account);
  if (c) out.capePath = c.path;
  return out;
}

function list(kind, account) {
  const sel = selected(kind, account);
  const out = [];
  for (const h of historyOf(kind)) {
    if (!h || !h.file) continue;
    const full = absOf(kind, h.file);
    if (!fs.existsSync(full)) continue;
    out.push({
      path: full,
      name: h.file,
      label: h.label || h.file,
      source: h.source || 'local',
      t: h.t || 0,
      selected: !!(sel && sel.file === h.file),
      dataUrl: readDataUrl(kind, h.file),
    });
  }
  return out;
}

/** 删除单条记录：被任何账号选中时拒绝，避免当前外观突然失效 */
function remove(kind, account, file) {
  const name = path.basename(String(file || ''));
  const store = load();
  const all = kind === 'cape' ? store.capes : store.skins;
  for (const [key, sel] of Object.entries(all)) {
    if (sel && sel.file === name) {
      if (accountKey(account) === key) throw new Error('这张正在使用中，先换一张再删除');
      throw new Error('该文件正被其他账号使用，不能删除');
    }
  }
  const hist = historyOf(kind);
  const idx = hist.findIndex((h) => h && h.file === name);
  if (idx < 0) throw new Error('记录不存在');
  hist.splice(idx, 1);
  save();
  return true;
}

/** 清空列表：跳过所有账号正在使用的条目 */
function clear(kind, account) {
  const store = load();
  const all = kind === 'cape' ? store.capes : store.skins;
  const inUse = new Set(Object.values(all).map((s) => s && s.file).filter(Boolean));
  const hist = historyOf(kind);
  const kept = hist.filter((h) => h && inUse.has(h.file));
  load()[kind === 'cape' ? 'capeHistory' : 'skinHistory'] = kept;
  save();
  return { removed: hist.length - kept.length, kept: kept.length };
}

/**
 * 旧版把记录放在 config.skinHistory / capeHistory（绝对路径）。
 * 首次访问时迁移进新存储，迁移后清空旧数组。
 */
function migrateLegacy(config) {
  if (!config || load().migrated) return;
  const migrate = (kind, key) => {
    const old = config.get(key);
    if (!Array.isArray(old) || !old.length) return;
    for (const h of old.slice().reverse()) {
      if (!h || !h.path) continue;
      try {
        record(kind, h.path, { source: 'legacy', label: h.name, t: h.t });
      } catch { /* 文件已不存在则跳过 */ }
    }
    config.set(key, []);
  };
  migrate('skin', 'skinHistory');
  migrate('cape', 'capeHistory');

  const acc = config.get('account');
  if (acc) {
    if (acc.skinPath) {
      try { select('skin', acc, acc.skinPath, { model: acc.skinModel || undefined, source: 'legacy' }); } catch { /* 忽略 */ }
    }
    if (acc.capePath) {
      try { select('cape', acc, acc.capePath, { source: 'legacy' }); } catch { /* 忽略 */ }
    }
  }
  load().migrated = true;
  save();
}

module.exports = {
  accountKey,
  record,
  select,
  selected,
  applySelection,
  list,
  remove,
  clear,
  migrateLegacy,
  absOf,
};
