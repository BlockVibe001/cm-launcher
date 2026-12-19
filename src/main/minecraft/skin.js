// 皮肤系统：正版 ID 扒皮肤、皮肤上传（微软官方 / 皮肤站 / 本地库）、皮肤库浏览
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const config = require('../config');
const secrets = require('../secrets');
const logger = require('../logger');
const skinstore = require('./skinstore');
const pngTool = require('./png-tool');

const UA = 'BlockVibeLauncher/1.0.0 (minecraft launcher)';

/** 旧配置里的记录迁移到 skin-store.json（只需一次，懒执行） */
function ensureStore() {
  skinstore.migrateLegacy(config);
}

/* ---------- 工具 ---------- */

function skinDir() {
  const dir = path.join(app.getPath('userData'), 'skins');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function capeDir() {
  const dir = path.join(app.getPath('userData'), 'capes');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function fetchWithTimeout(url, opts = {}, timeout = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** 读取 PNG 尺寸（用于校验皮肤文件） */
function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function validatePng(buf) {
  const size = pngSize(buf);
  if (!size) throw new Error('不是有效的 PNG 图片');
  // 允许 64x32/64x64 原版皮肤与 64 倍数的 HD 皮肤
  if (size.w % 64 !== 0 || (size.h !== size.w / 2 && size.h !== size.w)) {
    throw new Error(`皮肤尺寸异常（${size.w}×${size.h}），应为 64×32 / 64×64 或其整数倍`);
  }
  return size;
}

function toDataUrl(buf) {
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function safeName(s) {
  return String(s || 'skin').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || 'skin';
}

/* ---------- ① 玩家 ID → UUID ---------- */

async function resolveUuid(name) {
  const q = String(name || '').trim();
  if (!q) throw new Error('请输入玩家 ID');
  const clean = q.replace(/-/g, '');
  if (/^[0-9a-fA-F]{32}$/.test(clean)) return { uuid: clean.toLowerCase(), name: '' };

  try {
    const res = await fetchWithTimeout(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(q)}`);
    if (res.ok) {
      const d = await res.json();
      if (d && d.id) return { uuid: d.id, name: d.name || q };
    }
  } catch { /* 尝试备用源 */ }

  try {
    const res = await fetchWithTimeout(`https://playerdb.co/api/player/minecraft/${encodeURIComponent(q)}`);
    if (res.ok) {
      const d = await res.json();
      const p = d && d.data && d.data.player;
      if (p && p.id) return { uuid: String(p.id).replace(/-/g, ''), name: p.username || q };
    }
  } catch { /* 全部失败 */ }

  throw new Error(`找不到玩家「${q}」（可能拼写有误或网络不可达）`);
}

/* ---------- ② 抓取正版皮肤 ---------- */

function decodeTextures(propValue) {
  try {
    const json = JSON.parse(Buffer.from(propValue, 'base64').toString('utf8'));
    const t = json.textures || {};
    return {
      skin: t.SKIN ? t.SKIN.url : '',
      cape: t.CAPE ? t.CAPE.url : '',
      model: t.SKIN && t.SKIN.metadata && t.SKIN.metadata.model === 'slim' ? 'slim' : 'classic',
    };
  } catch {
    return { skin: '', cape: '', model: 'classic' };
  }
}

/** 按玩家 ID 或 UUID 查询正版皮肤 */
async function fetchOfficialSkin(nameOrUuid, timeout = 15000) {
  let uuid = String(nameOrUuid || '').trim();
  let name = '';
  if (!/^[0-9a-fA-F]{32}$/.test(uuid.replace(/-/g, ''))) {
    const r = await resolveUuid(uuid);
    uuid = r.uuid;
    name = r.name;
  }
  const id = uuid.replace(/-/g, '').toLowerCase();

  let skinUrl = '';
  let capeUrl = '';
  let model = 'classic';
  try {
    const res = await fetchWithTimeout(`https://sessionserver.mojang.com/session/minecraft/profile/${id}`, {}, timeout);
    if (res.ok) {
      const d = await res.json();
      name = d.name || name;
      const tex = (d.properties || []).find((p) => p.name === 'textures');
      if (tex) {
        const t = decodeTextures(tex.value);
        skinUrl = t.skin; capeUrl = t.cape; model = t.model;
      }
    }
  } catch { /* 退回第三方渲染源 */ }

  if (!skinUrl) skinUrl = `https://crafatar.com/skins/${id}`;
  return { uuid: id, name, skinUrl, capeUrl, model };
}

/* ---------- ③ 下载 / 本地皮肤库 ---------- */

async function downloadSkin(url, label) {
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': UA } }, 30000);
  if (!res.ok) throw new Error(`下载皮肤失败（HTTP ${res.status}）`);
  const buf = Buffer.from(await res.arrayBuffer());
  const size = validatePng(buf);
  const file = path.join(skinDir(), `${safeName(label)}-${Date.now()}.png`);
  fs.writeFileSync(file, buf);
  logger.info(`皮肤已保存：${file}`);
  ensureStore();
  // 记入「最近使用」：从皮肤库 / 扒皮肤 / 在线库拿到的都算用过的资源
  skinstore.record('skin', file, { source: 'download', label: label || path.basename(file) });
  return { path: file, name: path.basename(file), size: buf.length, dim: size, dataUrl: toDataUrl(buf) };
}

/** 读取本地皮肤文件（校验 PNG 尺寸并返回预览用 dataURL） */
function readLocal(filePath) {
  if (!fs.existsSync(filePath)) throw new Error('文件不存在');
  const buf = fs.readFileSync(filePath);
  const dim = validatePng(buf);
  const name = path.basename(filePath);
  return { path: filePath, name, size: buf.length, dim, dataUrl: toDataUrl(buf) };
}

function listLocal() {
  const dir = skinDir();
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (!/\.png$/i.test(f)) continue;
    const full = path.join(dir, f);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    let dataUrl = '';
    if (st.size <= 512 * 1024) {
      try { dataUrl = toDataUrl(fs.readFileSync(full)); } catch { /* ignore */ }
    }
    out.push({ name: f, path: full, size: st.size, mtime: st.mtimeMs, dataUrl });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function deleteLocal(name) {
  const full = path.resolve(path.join(skinDir(), name));
  if (!full.startsWith(path.resolve(skinDir()))) throw new Error('非法路径');
  if (!fs.existsSync(full)) throw new Error('文件不存在');
  ensureStore();
  // 正在被账号使用（或还在最近使用记录里）的文件不能从库里直接删，否则外观会失效
  const account = config.get('account');
  if (skinstore.selected('skin', account) && skinstore.selected('skin', account).path === full) {
    throw new Error('这张皮肤正在使用中，先换一张再删');
  }
  const listed = skinstore.list('skin', account);
  if (listed.some((x) => x.path === full)) {
    throw new Error('这张皮肤还在「最近使用」里，请先在最近使用列表中删除');
  }
  fs.unlinkSync(full);
  return true;
}

/* ---------- ④ 上传皮肤 ---------- */

/** 微软正版：POST /minecraft/profile/skins（multipart） */
async function uploadOfficial(filePath, variant) {
  const account = config.get('account');
  if (!account || account.type !== 'microsoft') {
    throw new Error('只有已登录的微软正版账号才能上传到官方服务器');
  }
  const buf = fs.readFileSync(filePath);
  validatePng(buf);

  const form = new FormData();
  form.append('variant', variant === 'slim' ? 'slim' : 'classic');
  form.append('file', new Blob([buf], { type: 'image/png' }), 'skin.png');

  const res = await fetchWithTimeout('https://api.minecraftservices.com/minecraft/profile/skins', {
    method: 'POST',
    headers: { Authorization: `Bearer ${secrets.decrypt(account.accessToken)}` },
    body: form,
  }, 40000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.errorMessage || data.message || `上传失败（HTTP ${res.status}）`);
  }
  // 上传成功的皮肤留一份本地副本并记为「用过」，避免只存在远端 URL
  ensureStore();
  const account2 = config.get('account') || {};
  skinstore.select('skin', account2, filePath, {
    source: 'upload',
    label: `上传-${variant === 'slim' ? '纤细' : '经典'}`,
    model: variant === 'slim' ? 'slim' : 'classic',
  });
  return { ok: true, variant: variant === 'slim' ? 'slim' : 'classic', profile: data };
}

/** 皮肤站根地址（兼容直接传 /api/yggdrasil 地址） */
function stationRoot(base, fallback = 'https://littleskin.cn') {
  const root = String(base || fallback)
    .replace(/\/api\/yggdrasil\/?$/i, '')
    .replace(/\/+$/, '');
  return root || fallback;
}

/** 当前登录的皮肤站账号（披风上传只认这种账号：微软正版没有公开的披风接口） */
function stationAccount() {
  const account = config.get('account');
  if (!account || account.type !== 'yggdrasil') {
    throw new Error('请先用皮肤站账号登录（LittleSkin 这类外置登录账号）');
  }
  const base = stationRoot(account.stationUrl);
  if (!base) throw new Error('皮肤站地址缺失，请重新登录一次皮肤站账号');
  return { account, base };
}

/** 上传材质到皮肤站：skin 走 /skin，cape 走 /cape */
async function putStationTexture(base, account, buf, kind, variant = 'classic') {
  const form = new FormData();
  if (kind === 'skin') form.append('model', variant === 'slim' ? 'alex' : 'steve');
  form.append('file', new Blob([buf], { type: 'image/png' }), `${kind}.png`);

  const res = await fetchWithTimeout(`${base}/api/v1/user/profile/${account.uuid}/${kind}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${secrets.decrypt(account.accessToken)}`, Accept: 'application/json' },
    body: form,
  }, 45000);

  if (!res.ok) {
    let msg = `上传失败（HTTP ${res.status}）`;
    try {
      const d = await res.json();
      msg = d.message || d.error || (d.errors ? JSON.stringify(d.errors) : '') || msg;
    } catch { /* 无 JSON */ }
    if (res.status === 401 || res.status === 403) msg = '皮肤站登录已过期，请重新登录皮肤站账号';
    if (res.status === 404) msg = '该皮肤站不支持这个上传接口（需要 Blessing Skin 5）';
    throw new Error(msg);
  }
  return true;
}

/** 皮肤站（Blessing Skin）：PUT /api/v1/user/profile/{uuid}/skin */
async function uploadYggdrasil(filePath, variant) {
  const { account, base } = stationAccount();
  const buf = fs.readFileSync(filePath);
  validatePng(buf);

  await putStationTexture(base, account, buf, 'skin', variant);
  // 皮肤站同理：本地留档 + 记录为当前使用
  ensureStore();
  skinstore.select('skin', account, filePath, {
    source: 'upload',
    label: `上传-${variant === 'slim' ? '纤细' : '经典'}`,
    model: variant === 'slim' ? 'slim' : 'classic',
  });
  return { ok: true, variant: variant === 'slim' ? 'slim' : 'classic', station: base };
}

/* 说明：Blessing Skin 新版已关闭「用 token 直接上传材质文件」的旧接口，
   自己画的皮肤/披风仍需到皮肤站网页的衣柜上传；启动器这边负责把库里已有的材质换上身
   （见 applyStationItem），不再保留假的文件上传通道。 */

/* ---------- ⑤ 斗篷（Cape） ---------- */

/** 校验斗篷 PNG（64×32 / 64×64，或它们的整数倍 HD 材质） */
function validateCapePng(buf) {
  const size = pngTool.readSize(buf);
  if (!size) throw new Error('不是有效的 PNG 图片');
  const { w, h } = size;
  const std = (w === 64 && h === 32) || (w === 64 && h === 64);
  const hd = w % 64 === 0 && (w / h === 2 || w / h === 1);
  if (!std && !hd) {
    throw new Error(`斗篷尺寸异常（${w}×${h}），应为 64×32 / 64×64 或其整数倍`);
  }
  return size;
}

/** 规整披风：HD 自动缩回 64×32（游戏内和皮肤站都只认原版尺寸最稳） */
function normalizeCape(buf) {
  return pngTool.normalize(buf, 'cape');
}

/** 下载斗篷到本地库 */
async function downloadCape(url, label) {
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': UA } }, 30000);
  if (!res.ok) throw new Error(`下载斗篷失败（HTTP ${res.status}）`);
  const buf = Buffer.from(await res.arrayBuffer());
  const norm = normalizeCape(buf);
  const file = path.join(capeDir(), `${safeName(label)}-${Date.now()}.png`);
  fs.writeFileSync(file, norm.buf);
  logger.info(`斗篷已保存：${file}${norm.resized ? '（HD 已缩到 64×32）' : ''}`);
  ensureStore();
  skinstore.record('cape', file, { source: 'download', label: label || path.basename(file) });
  return { path: file, name: path.basename(file), size: norm.buf.length, dim: norm.size, dataUrl: toDataUrl(norm.buf) };
}

/** 列出本地斗篷库 */
function listCapes() {
  const dir = capeDir();
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (!/\.png$/i.test(f)) continue;
    const full = path.join(dir, f);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    let dataUrl = '';
    if (st.size <= 512 * 1024) {
      try { dataUrl = toDataUrl(fs.readFileSync(full)); } catch { /* ignore */ }
    }
    out.push({ name: f, path: full, size: st.size, mtime: st.mtimeMs, dataUrl });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** 删除本地斗篷 */
function deleteCape(name) {
  const full = path.resolve(path.join(capeDir(), name));
  if (!full.startsWith(path.resolve(capeDir()))) throw new Error('非法路径');
  if (!fs.existsSync(full)) throw new Error('文件不存在');
  ensureStore();
  const account = config.get('account');
  const sel = skinstore.selected('cape', account);
  if (sel && sel.path === full) throw new Error('这件斗篷正在使用中，先换一件再删');
  if (skinstore.list('cape', account).some((x) => x.path === full)) {
    throw new Error('这件斗篷还在「最近使用」里，请先在最近使用列表中删除');
  }
  fs.unlinkSync(full);
  return true;
}

/** 使用斗篷：绑定到当前账号（按账号分别记住） */
function useCape(filePath) {
  const full = path.resolve(String(filePath || ''));
  if (!fs.existsSync(full)) throw new Error('斗篷文件不存在');
  const buf = fs.readFileSync(full);
  const norm = normalizeCape(buf);
  ensureStore();

  // HD 披风先落一份原版尺寸的副本，游戏内和上传都不会因尺寸被拒
  let target = full;
  if (norm.resized) {
    target = path.join(capeDir(), `norm-${Date.now()}.png`);
    fs.writeFileSync(target, norm.buf);
  }

  const account = config.get('account');
  const rec = skinstore.select('cape', account, target, { source: 'use' });
  if (account) config.setAccount({ ...account, capePath: rec.path });

  logger.info(`使用斗篷：${rec.path}`);
  return { path: rec.path, name: rec.name, dataUrl: toDataUrl(norm.buf) };
}

/** 读取最近使用的斗篷列表 */
function capeHistory() {
  ensureStore();
  return skinstore.list('cape', config.get('account'));
}

/** 删除单条斗篷记录 / 清空斗篷列表 */
function removeCapeHistory(name) {
  ensureStore();
  return skinstore.remove('cape', config.get('account'), name);
}
function clearCapeHistory() {
  ensureStore();
  return skinstore.clear('cape', config.get('account'));
}

/* ---------- ⑥ 皮肤库浏览（Blessing Skin 5 的 /skinlib/list JSON 接口） ---------- */

/**
 * 浏览皮肤站公开材质库。
 * Blessing Skin 5 的接口：GET {root}/skinlib/list?page=1&sort=time&filter[type]=cape|steve|alex&keyword=xxx
 * 老站点没有这个接口时，退回抓 /skinlib 页面里的 /raw 哈希（能看能存，但拿不到名字和作者）。
 *
 * @param {string} stationBase 皮肤站根地址或 /api/yggdrasil 地址
 * @param {string} query 关键词
 * @param {number} page 页码
 * @param {{kind?:'all'|'skin'|'cape', sort?:'time'|'likes'}} opts 分类与排序
 */
async function browseLibrary(stationBase, query, page, opts = {}) {
  const root = stationRoot(stationBase);
  const p = Math.max(1, Number(page) || 1);
  const kind = opts.kind === 'cape' ? 'cape' : opts.kind === 'skin' ? 'skin' : 'all';
  const sort = opts.sort === 'likes' ? 'likes' : 'time';
  const keyword = String(query || '').trim();

  const listUrl = (type) => {
    const qs = new URLSearchParams({ page: String(p), sort });
    if (type) qs.set('filter[type]', type);
    if (keyword) qs.set('keyword', keyword);
    return `${root}/skinlib/list?${qs.toString()}`;
  };

  const fetchList = async (type) => {
    const res = await fetchWithTimeout(listUrl(type), {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
    }, 20000);
    if (!res.ok) throw new Error(`皮肤库打开失败（HTTP ${res.status}）`);
    const data = await res.json().catch(() => null);
    if (!data || !Array.isArray(data.data)) throw new Error('该皮肤站不支持库浏览接口（需要 Blessing Skin 5）');
    return data.data;
  };

  let raw;
  try {
    if (kind === 'cape') raw = await fetchList('cape');
    // 皮肤库把经典/纤细拆成两种类型，「只要皮肤」要并两次
    else if (kind === 'skin') raw = [...(await fetchList('steve')), ...(await fetchList('alex'))];
    else raw = await fetchList(null);
  } catch (e) {
    logger.warn(`皮肤库 JSON 接口不可用，退回页面抓取：${e.message}`);
    return browseLibraryHtml(root, keyword, p);
  }

  const items = raw.filter((it) => it && it.tid).map((it) => ({
    tid: it.tid,
    name: it.name || `材质 #${it.tid}`,
    type: it.type || '',
    kind: it.type === 'cape' ? 'cape' : 'skin',
    model: it.type === 'alex' ? 'slim' : 'classic',
    author: it.nickname || '',
    likes: Number(it.likes) || 0,
    hd: !!it.hd,
    isPublic: it.public !== false,
    thumbUrl: `${root}/preview/${it.tid}`,
    rawUrl: `${root}/raw/${it.tid}`,
    detailUrl: `${root}/skinlib/show/${it.tid}`,
  }));

  return { root, page: p, kind, sort, keyword, hasMore: raw.length >= 20, items };
}

/** 兜底：抓 /skinlib 页面里的 /raw/{hash}（老站点 / 接口异常时用） */
async function browseLibraryHtml(root, keyword, p) {
  const url = `${root}/skinlib?filter=${encodeURIComponent(keyword || '')}&sort=time&page=${p}`;
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': UA, Accept: 'text/html' } }, 20000);
  if (!res.ok) throw new Error(`皮肤库打开失败（HTTP ${res.status}）`);
  const html = await res.text();
  const hashes = [...new Set((html.match(/\/raw\/[0-9a-f]{64}/gi) || []).map((s) => s.slice(-64)))];
  return {
    root,
    page: p,
    kind: 'all',
    sort: 'time',
    keyword,
    legacy: true,
    hasMore: hashes.length > 0,
    items: hashes.map((h) => ({
      tid: 0,
      name: h.slice(0, 10),
      type: '',
      kind: 'skin',
      model: 'classic',
      author: '',
      likes: 0,
      hd: false,
      thumbUrl: `${root}/raw/${h}`,
      rawUrl: `${root}/raw/${h}`,
      detailUrl: '',
    })),
  };
}

/**
 * 皮肤站账号下的角色列表：GET {root}/api/players
 * Yggdrasil 登录拿到的 accessToken 同时能过 Blessing Skin 的 /api 鉴权（PCL2 等启动器就是这么换装的）。
 */
async function stationPlayers(base, account) {
  const res = await fetchWithTimeout(`${base}/api/players`, {
    headers: {
      Authorization: `Bearer ${secrets.decrypt(account.accessToken)}`,
      Accept: 'application/json',
      'User-Agent': UA,
    },
  }, 20000);
  if (res.status === 401) throw new Error('皮肤站登录已过期，请重新登录皮肤站账号');
  if (!res.ok) throw new Error(`读取皮肤站角色失败（HTTP ${res.status}）`);
  const data = await res.json().catch(() => null);
  if (!Array.isArray(data)) throw new Error('该皮肤站不支持角色接口（需要 Blessing Skin 5）');
  return data;
}

/**
 * 把皮肤库里的某件材质「换到角色上」——启动器内一键换皮肤/换披风的主通道。
 * 1) GET /api/players 找到角色 pid
 * 2) PUT /api/players/{pid}/textures { skin | cape: tid } 让皮肤站把材质挂到角色
 * 3) 顺带把原图存进本地库，界面预览和「使用记录」都跟得上
 *
 * 注意：Blessing Skin 新版已关闭「用 Yggdrasil token 直接上传文件」的旧接口
 * （/api/v1/user/profile/{uuid}/skin 现在返回 404），所以自己画的材质要上传，
 * 仍得走皮肤站网页的衣柜；本函数负责的是「库里已有的材质直接换上身」。
 */
async function applyStationItem(stationBase, tid, kindHint) {
  const { account, base } = stationAccount();
  const id = Number(tid);
  if (!id) throw new Error('缺少材质编号');

  // 详情接口顺便拿到真实类型（cape / alex / steve）
  let type = '';
  try {
    const info = await fetchWithTimeout(`${base}/texture/${id}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
    }, 15000);
    if (info.ok) {
      const d = await info.json();
      type = String(d.type || '');
    }
  } catch { /* 详情挂了就按列表里给的分类走 */ }

  const kind = type === 'cape' ? 'cape' : (kindHint === 'cape' ? 'cape' : 'skin');
  const variant = type === 'alex' ? 'slim' : 'classic';

  // ① 找 pid：优先同名角色，找不到就用第一个
  const players = await stationPlayers(base, account);
  if (!players.length) throw new Error('这个皮肤站账号下还没有角色，先去皮肤站网页建一个角色');
  const wanted = String(account.username || '').trim();
  const player = players.find((p) => p.name === wanted) || players[0];

  // ② 让皮肤站把材质换到角色上
  const res = await fetchWithTimeout(`${base}/api/players/${player.pid}/textures`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${secrets.decrypt(account.accessToken)}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': UA,
    },
    body: JSON.stringify(kind === 'cape' ? { cape: id } : { skin: id }),
  }, 25000);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) throw new Error('皮肤站登录已过期，请重新登录皮肤站账号');
    throw new Error(body.message || body.error || `皮肤站拒绝了这次换装（HTTP ${res.status}）`);
  }

  // ③ 本地留档：原图规整后存进皮肤/斗篷库，并记为当前使用
  try {
    const rawRes = await fetchWithTimeout(`${base}/raw/${id}`, { headers: { 'User-Agent': UA } }, 25000);
    if (rawRes.ok) {
      const norm = pngTool.normalize(Buffer.from(await rawRes.arrayBuffer()), kind);
      const dir = kind === 'cape' ? capeDir() : skinDir();
      const file = path.join(dir, `station-${id}-${Date.now()}.png`);
      fs.writeFileSync(file, norm.buf);
      ensureStore();
      const label = `皮肤站 #${id}`;
      if (kind === 'cape') {
        skinstore.select('cape', account, file, { source: 'station', label });
        config.setAccount({ ...account, capePath: file });
      } else {
        skinstore.select('skin', account, file, { source: 'station', label, model: variant });
        config.setAccount({ ...account, skinPath: file, skinModel: variant });
      }
    }
  } catch (e) {
    logger.warn(`换装成功但本地留档失败：${e.message}`);
  }

  logger.info(`已把皮肤站材质换到角色：${player.name}(${player.pid}) ← #${id} ${kind}`);
  return { ok: true, kind, variant, pid: player.pid, player: player.name, station: base, tid: id };
}

/* ---------- ⑥ 读取「我的皮肤」 ---------- */

/** 把纹理地址抓成 dataURL（不落盘，专供界面本地渲染头像/全身用） */
async function fetchTexture(url, timeout = 8000) {
  if (!url) throw new Error('缺少纹理地址');
  const res = await fetchWithTimeout(url, { headers: { 'User-Agent': UA } }, timeout);
  if (!res.ok) throw new Error(`纹理下载失败（HTTP ${res.status}）`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!pngSize(buf)) throw new Error('纹理不是 PNG');
  return toDataUrl(buf);
}

/**
 * 读取当前登录账号在服务器上的实时皮肤纹理，不落盘。
 * 正版走 Mojang profile textures，皮肤站走 Blessing Skin 的 Yggdrasil profile。
 * 拿不到就返回 null，界面自行退回备用源。
 */
async function currentSkin() {
  const account = config.get('account');
  // 没有 uuid 的账号（比如还没登录、或离线号没填）也要能显示本地选中的皮肤，
  // 否则玩家一选皮肤就被判成 null，界面回落在线纹理，看起来就是「换完就没了」。
  const fallbackName = (account && account.username) || '';

  // 任何账号类型（含未登录的游客）都先认「最近选中」的本地皮肤：玩家在皮肤中心
  // 主动点过「使用」，这个选择就应该一直显示，直到他换掉或重新拉服务器皮肤。
  {
    const sel = skinstore.selected('skin', account || null);
    const localPath = sel ? sel.path : ((account && account.skinPath) || '');
    if (localPath && fs.existsSync(localPath)) {
      try {
        const buf = fs.readFileSync(localPath);
        validatePng(buf);
        return {
          dataUrl: toDataUrl(buf),
          model: (sel && sel.model) || (account && account.skinModel) || 'classic',
          name: fallbackName,
          source: 'local',
        };
      } catch (e) {
        logger.warn(`绑定皮肤读取失败：${e.message}`);
      }
    }
  }
  if (!account || !account.uuid) return null;
  try {
    if (account.type === 'microsoft') {
      const info = await fetchOfficialSkin(account.uuid, 6000);
      if (info.skinUrl) {
        return {
          dataUrl: await fetchTexture(info.skinUrl),
          model: info.model,
          name: info.name || fallbackName,
          source: 'mojang',
        };
      }
    } else if (account.type === 'yggdrasil') {
      const root = String(account.stationUrl || '').replace(/\/+$/, '');
      const id = String(account.uuid).replace(/-/g, '').toLowerCase();
      if (root) {
        const res = await fetchWithTimeout(
          `${root}/sessionserver/session/minecraft/profile/${id}`,
          { headers: { 'User-Agent': UA } },
          6000,
        );
        if (res.ok) {
          const d = await res.json();
          const tex = (d.properties || []).find((p) => p.name === 'textures');
          if (tex) {
            const t = decodeTextures(tex.value);
            if (t.skin) {
              return {
                dataUrl: await fetchTexture(t.skin),
                model: t.model,
                name: d.name || fallbackName,
                source: 'yggdrasil',
              };
            }
          }
        }
      }
    }
  } catch (e) {
    logger.warn(`读取当前皮肤失败：${e.message}`);
  }
  return null;
}

/* ---------- ⑦ 最近使用 ---------- */

/**
 * 使用一张皮肤：校验后写入「最近使用」（去重置顶、保留 12 条），
 * 并绑定到当前账号。离线账号的皮肤中心预览 / 顶栏头像随后就显示它；
 * 正版账号虽然也记了绑定，但 currentSkin 只认服务器皮肤，切回来自动恢复正版外观。
 */
function useSkin(filePath, opts = {}) {
  const full = path.resolve(String(filePath || ''));
  if (!fs.existsSync(full)) throw new Error('皮肤文件不存在');
  const buf = fs.readFileSync(full);
  validatePng(buf);
  ensureStore();

  const account = config.get('account');
  const rec = skinstore.select('skin', account, full, {
    source: opts.source || 'use',
    model: opts.model,
  });

  if (account) {
    const patch = { ...account, skinPath: rec.path };
    if (opts.model) patch.skinModel = opts.model;
    config.setAccount(patch);
  }

  logger.info(`使用皮肤：${rec.path}`);
  return { path: rec.path, name: rec.name, dataUrl: toDataUrl(buf) };
}

/** 读取最近使用列表：顺手剔除已经被删掉的文件，预览图直接读本地 PNG */
function history() {
  ensureStore();
  return skinstore.list('skin', config.get('account'));
}

/** 删除单条皮肤记录 / 清空：正在使用的条目会被拒绝或跳过 */
function removeHistory(name) {
  ensureStore();
  return skinstore.remove('skin', config.get('account'), name);
}
function clearHistory() {
  ensureStore();
  return skinstore.clear('skin', config.get('account'));
}

/** 给账号对象补上按账号记住的皮肤 / 披风（切换账号时调用） */
function applySelection(account) {
  ensureStore();
  return skinstore.applySelection(account);
}

module.exports = {
  resolveUuid,
  fetchOfficialSkin,
  fetchTexture,
  currentSkin,
  downloadSkin,
  readLocal,
  listLocal,
  deleteLocal,
  uploadOfficial,
  uploadYggdrasil,
  browseLibrary,
  applyStationItem,
  useSkin,
  history,
  removeHistory,
  clearHistory,
  applySelection,
  downloadCape,
  listCapes,
  deleteCape,
  useCape,
  capeHistory,
  removeCapeHistory,
  clearCapeHistory,
};