// 下载任务队列：统一管理下载任务、进度、限速与历史
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { app } = require('electron');
const logger = require('../logger');
const { runTask, acquireSlot, releaseSlot } = require('../minecraft/downloader');

const UA = 'BlockVibeLauncher/1.0.0 (minecraft launcher)';
const MAX_CONCURRENT = 3;
const MAX_HISTORY = 120;

let seq = 0;
const tasks = new Map();     // id -> task
let pending = [];            // 排队中的任务 id
let running = 0;
let notify = () => {};
let storePath = null;

/* ---------- 持久化 ---------- */

function file() {
  if (!storePath) storePath = path.join(app.getPath('userData'), 'downloads.json');
  return storePath;
}

// 延迟到首次使用时再读盘，避免 app ready 前访问用户目录
let loaded = false;
function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  load();
}

function pruneTasks() {
  // 完成/失败/取消的任务只保留最近 MAX_HISTORY 条；以前只裁剪落盘数据，
  // 内存里的 tasks Map 会无限增长，下载几百个资源后列表和进度广播越来越重。
  const done = [...tasks.values()].filter((t) => t.finishedAt);
  if (done.length > MAX_HISTORY) {
    done.sort((a, b) => (a.finishedAt || 0) - (b.finishedAt || 0));
    for (const t of done.slice(0, done.length - MAX_HISTORY)) tasks.delete(t.id);
  }
  if (pending.length) pending = pending.filter((id) => tasks.has(id));
}

function persist() {
  pruneTasks();
  try {
    const all = [...tasks.values()];
    // 未完成但可续传的任务也要落盘：否则「暂停 → 重启 → 继续」直接丢任务
    const active = all.filter((t) => !t.finishedAt && t.resumable);
    const done = all.filter((t) => t.finishedAt).slice(-MAX_HISTORY);
    fs.writeFileSync(file(), JSON.stringify([...active, ...done].map(clean), null, 2));
  } catch { /* 持久化失败不影响下载 */ }
}

function clean(t) {
  const out = {};
  for (const [k, v] of Object.entries(t)) {
    if (k.startsWith('_')) continue;   // 内部字段（_opts / _cancel / _onCancel）不落盘
    out[k] = v;
  }
  return out;
}

/** 任务结束后释放内部引用，避免已完成任务继续持有请求参数 / 流 / 闭包 */
function compactTask(t) {
  if (!t) return;
  try { t._opts = null; } catch { /* ignore */ }
  try { t._pauseHandlers = null; } catch { /* ignore */ }
  try { t._src = null; } catch { /* ignore */ }
  try { t._onCancel = null; } catch { /* ignore */ }
}

function load() {
  try {
    const arr = JSON.parse(fs.readFileSync(file(), 'utf8'));
    for (const t of arr || []) {
      if (!t.finishedAt) {
        // 可续传的直链任务恢复成「已暂停」，点继续时用 Range 从 .part 接着下
        if (t.resumable && t.url) {
          const dest = t.dest || path.join(defaultDir(), t.name);
          let have = 0;
          try { have = fs.statSync(`${dest}.part`).size; } catch { /* 还没下到字节 */ }
          t.dest = dest;
          t.status = 'paused';
          t.speed = 0;
          t._opts = { url: t.url, dest, headers: t.headers || null };
          if (have > 0) {
            t.received = have;
            t.percent = t.total ? Math.min(99, Math.round((have / t.total) * 100)) : 0;
          }
        } else {
          // 其它任务无法重建下载过程，维持「应用已退出」
          t.status = 'failed'; t.error = '应用已退出'; t.finishedAt = Date.now();
        }
      }
      tasks.set(t.id, t);
    }
    pruneTasks();
  } catch { /* 首次运行 */ }
}

/* ---------- 对外 ---------- */

function setNotifier(fn) { notify = fn; }

/* 统一进度广播：内容下载（模组/资源包/光影/整合包/世界）也走这条，供灵动岛长条消费 */
let progressNotify = null;
function setProgressNotifier(fn) { progressNotify = fn; }
function emitProgress(p) { if (progressNotify) { try { progressNotify(p); } catch { /* 渲染层不在也不影响下载 */ } } }

function emit() { notify(list()); }

function list() {
  ensureLoaded();
  pruneTasks();
  return [...tasks.values()]
    .map(clean)
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}

function defaultDir() {
  const dir = path.join(app.getPath('userData'), 'downloads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function create(name, kind, opts = {}) {
  const id = `dl-${Date.now().toString(36)}-${++seq}`;
  const t = {
    id,
    name: String(name || '未命名文件'),
    kind: kind || 'file',
    url: opts.url || '',
    dest: opts.dest || '',
    status: 'queued',
    percent: 0,
    received: 0,
    total: opts.size || 0,
    speed: 0,
    error: '',
    addedAt: Date.now(),
    finishedAt: 0,
    // 只有队列自带下载（enqueue）能断点续传；track 出来的任务无法重建请求
    resumable: false,
    headers: opts.headers || null,
    _opts: opts,
    _cancel: false,
  };
  tasks.set(id, t);
  emit();
  return t;
}

function update(id, patch) {
  const t = tasks.get(id);
  if (!t) return null;
  Object.assign(t, patch);
  emit();
  return t;
}

/**
 * 外部接管下载（如内置浏览器窗口）时的收尾：写入终态并把历史落盘。
 * 这类下载的流程不归本模块跑，所以不走 track()，改用它。
 */
function settle(id, patch) {
  const t = update(id, patch);
  compactTask(t);
  persist();
  return t;
}

/**
 * 追踪一个已有的下载动作（不负责落盘，只做进度登记）
 * @param {string} name 显示名
 * @param {string} kind 分类 mod/modpack/shader/...
 * @param {(onProgress:Function)=>Promise<any>} fn 实际执行函数
 */
async function track(name, kind, fn, opts = {}) {
  const t = create(name, kind, opts);
  const pauseHandlers = new Set();
  t._pauseHandlers = pauseHandlers;
  t.status = 'running';
  t.startedAt = Date.now();
  emit();
  logger.info(`开始下载：${name}`);
  try {
    const res = await runTask({
      id: t.id,
      isPaused: () => t.status === 'paused',
      isCancelled: () => !!t._cancel,
      registerPause: (handler) => {
        pauseHandlers.add(handler);
        return () => pauseHandlers.delete(handler);
      },
    }, () => fn((p) => {
      if (typeof p === 'number') update(t.id, { percent: Math.max(0, Math.min(100, p)) });
      else if (p && typeof p === 'object') {
        update(t.id, {
          percent: p.percent != null ? p.percent : t.percent,
          received: p.received != null ? p.received : t.received,
          total: p.total || t.total,
          name: p.name || t.name,
        });
      }
      emitProgress({
        id: t.id,
        kind,
        name: t.name,
        percent: t.percent,
        received: t.received,
        total: t.total,
      });
    }));
    t.status = 'done';
    t.percent = 100;
    t.finishedAt = Date.now();
    compactTask(t);
    emit();
    persist();
    logger.info(`下载完成：${name}`);
    return res;
  } catch (e) {
    if (t._cancel) {
      t.status = 'cancelled';
      t.error = '';
    } else {
      t.status = 'failed';
      t.error = e.message || String(e);
    }
    t.finishedAt = Date.now();
    compactTask(t);
    emit();
    persist();
    logger.warn(`下载${t._cancel ? '已取消' : '失败'}：${name}（${e.message || e}）`);
    throw e;
  }
}

/** 加入下载队列（自己负责真正的 HTTP 下载） */
function enqueue(opts) {
  const t = create(opts.name || guessName(opts.url), opts.kind, opts);
  // 直链下载可断点续传：入队即落盘，重启后才能恢复成「已暂停」
  t.resumable = true;
  persist();
  pending.push(t.id);
  pump();
  return t.id;
}

function guessName(url) {
  try {
    const base = decodeURIComponent(String(url).split('?')[0].split('/').pop() || '');
    return base || '未命名文件';
  } catch { return '未命名文件'; }
}

function pump() {
  while (running < MAX_CONCURRENT && pending.length) {
    const id = pending.shift();
    const t = tasks.get(id);
    if (!t || t._cancel) continue;
    running++;
    runJob(t).finally(() => { running--; pump(); });
  }
}

async function runJob(t) {
  t.status = 'running';
  t._pauseRequested = false;
  t.startedAt = Date.now();
  emit();
  try {
    await download(t, t._opts);
    t.status = 'done';
    t.percent = 100;
    t.finishedAt = Date.now();
    t.speed = 0;
    logger.info(`下载完成：${t.name}`);
  } catch (e) {
    if (t._cancel) {
      t.status = 'cancelled';
      t.error = '';
    } else {
      t.status = 'failed';
      t.error = e.message || String(e);
    }
    t.finishedAt = Date.now();
    t.speed = 0;
  }
  compactTask(t);
  emit();
  persist();
}

/** 队列任务也走全局并发槽位，保证「下载并发线程数」约束的是整个应用的连接数 */
async function download(t, opts) {
  await acquireSlot();
  try {
    return await downloadUnlocked(t, opts);
  } finally {
    releaseSlot();
  }
}

async function downloadUnlocked(t, opts) {
  const dest = opts.dest || path.join(defaultDir(), t.name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;

  // 断点续传：先看上次留下的 .part 有多少字节，再决定要不要带 Range
  let start = 0;
  try { start = fs.statSync(tmp).size; } catch { start = 0; }

  const headers = { 'User-Agent': UA, ...(opts.headers || {}) };
  if (start > 0) headers.Range = `bytes=${start}-`;

  // 队列直链下载也要有超时和可取消能力：否则 CDN 半死不活时，任务能静默挂几十分钟。
  const ac = new AbortController();
  let abortReason = '';
  const abortDownload = (reason) => {
    if (ac.signal.aborted) return;
    abortReason = reason;
    try { ac.abort(); } catch { /* ignore */ }
  };
  t._onCancel = () => {
    abortDownload('cancel');
    if (t._src) {
      try { t._src.destroy(new Error('已取消')); } catch { /* ignore */ }
    }
  };
  t._watchAt = Date.now();
  const headerTimer = setTimeout(() => abortDownload('服务器 25 秒没有返回响应头'), 25000);
  let res;
  try {
    res = await fetch(opts.url, { headers, signal: ac.signal });
  } catch (e) {
    clearTimeout(headerTimer);
    if (t._cancel) throw new Error('已取消');
    if (abortReason && abortReason !== 'cancel') throw new Error(`下载超时：${abortReason}`);
    throw e;
  }
  clearTimeout(headerTimer);

  if (res.status === 416) {
    // .part 已等于服务端完整长度：直接收尾；否则残片不可用，清掉重来
    if (t.total && start === t.total) {
      fs.renameSync(tmp, dest);
      t.received = start;
      t.dest = dest;
      return dest;
    }
    try { if (res.body) await res.body.cancel(); } catch { /* ignore */ }
    try { fs.truncateSync(tmp, 0); } catch { /* ignore */ }
    throw new Error('断点已失效，请重新下载');
  }
  if (!res.ok) {
    try { if (res.body) await res.body.cancel(); } catch { /* ignore */ }
    throw new Error(`下载失败（HTTP ${res.status}）`);
  }
  if (!res.body) throw new Error('下载失败：服务器没有返回内容');

  let append = false;
  let total = 0;
  if (res.status === 206) {
    const cr = res.headers.get('content-range') || '';
    const srvStart = Number((/bytes\s+(\d+)-/.exec(cr) || [])[1]);
    const srvTotal = Number((/\/(\d+)\s*$/.exec(cr) || [])[1]);
    total = srvTotal || t.total || 0;
    if (srvStart === start) append = true;
    else {
      // 服务端返回的起点对不上，残片不可信，从头写
      start = 0;
      try { fs.truncateSync(tmp, 0); } catch { /* ignore */ }
    }
  } else {
    // 200：服务端不支持 Range（或本来就是全量下载），只能从头写
    total = Number(res.headers.get('content-length')) || t.total || 0;
    start = 0;
    try { fs.truncateSync(tmp, 0); } catch { /* ignore */ }
  }
  t.total = total;

  const out = fs.createWriteStream(tmp, { flags: append ? 'a' : 'w' });
  const src = Readable.fromWeb(res.body);
  t._src = src;

  let received = 0;
  let lastEmit = 0;
  let lastBytes = 0;
  let lastTime = Date.now();
  let settled = false;
  let stallTimer = null;

  // 响应头到了但正文不来的情况：30 秒没有新字节就主动断开，交给上层重试。
  const armStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(function check() {
      if (t.status === 'paused') {
        stallTimer = setTimeout(check, 5000);
        return;
      }
      if (Date.now() - (t._watchAt || Date.now()) >= 30000) {
        abortDownload('连接 30 秒没有收到数据');
        return;
      }
      stallTimer = setTimeout(check, 5000);
    }, 5000);
  };
  armStall();

  await new Promise((resolve, reject) => {
    const fail = (err) => {
      if (settled) return;
      settled = true;
      t._src = null;
      try { src.destroy(); } catch { /* ignore */ }
      try { out.destroy(); } catch { /* ignore */ }
      if (t._cancel) reject(new Error('已取消'));
      else if (abortReason && abortReason !== 'cancel') reject(new Error(`下载超时：${abortReason}`));
      else reject(err);
    };
    src.on('data', (chunk) => {
      if (t.status === 'paused') {
        try { src.pause(); } catch { /* ignore */ }
        return;
      }
      t._watchAt = Date.now();
      received += chunk.length;
      if (t._cancel) { fail(new Error('已取消')); return; }
      const now = Date.now();
      if (now - lastEmit >= 300) {
        const dt = (now - lastTime) / 1000;
        t.speed = dt > 0 ? (received - lastBytes) / dt : 0;
        t.received = start + received;
        t.percent = total ? Math.min(99, Math.round(((start + received) / total) * 100)) : 0;
        lastEmit = now;
        lastBytes = received;
        lastTime = now;
        emit();
      }
    });
    src.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    src.pipe(out);
  }).finally(() => {
    clearTimeout(stallTimer);
  });

  if (t._cancel) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw new Error('已取消');
  }
  t._src = null;
  fs.renameSync(tmp, dest);
  t.received = start + received;
  t.total = total || t.received;
  t.dest = dest;
  return dest;
}

function cancel(id) {
  const t = tasks.get(id);
  if (!t) throw new Error('任务不存在');
  t._cancel = true;
  // 外部接管的下载（浏览器窗口）需要自己去把底层任务停掉
  if (typeof t._onCancel === 'function') {
    try { t._onCancel(); } catch { /* 任务已经结束了 */ }
  }
  // 正在跑的 downloadFile 也要立刻断开，否则暂停/取消后还会继续读网络
  if (t._pauseHandlers && typeof t._pauseHandlers.forEach === 'function') {
    for (const fn of [...t._pauseHandlers]) {
      try { fn(); } catch { /* ignore */ }
    }
  }
  if (t.status === 'queued') {
    pending = pending.filter((x) => x !== id);
    t.status = 'cancelled';
    t.finishedAt = Date.now();
    compactTask(t);
    emit();
    persist();
  }
  return true;
}

/**
 * 暂停：downloadFile 的管道会在写盘前挂起（网络背压让服务端停发），
 * 已下载的 .part 保留，点「继续」后原地接着读，不会重下已完成的字节。
 */
function pause(id) {
  const t = tasks.get(id);
  if (!t) throw new Error('任务不存在');
  if (t.status !== 'running') return false;
  t.status = 'paused';
  t.speed = 0;
  t._pauseRequested = true;
  // 队列自带的直链下载（enqueue）：直接暂停底层读取流
  if (t._src && typeof t._src.pause === 'function') {
    try { t._src.pause(); } catch { /* ignore */ }
  }
  // track 任务（版本安装等）：断开当前在飞的请求，等继续时再用 .part 续传，
  // 否则暂停后已经启动的并发文件还会把网络读干，看起来像“暂停没用”
  if (t._pauseHandlers && typeof t._pauseHandlers.forEach === 'function') {
    for (const fn of [...t._pauseHandlers]) {
      try { fn(); } catch { /* ignore */ }
    }
  }
  emit();
  // 落盘：否则「暂停 → 关启动器」后任务直接消失
  persist();
  return true;
}

function resume(id) {
  const t = tasks.get(id);
  if (!t) throw new Error('任务不存在');
  if (t.status !== 'paused') return false;
  if (t._src && typeof t._src.resume === 'function') {
    // 进程没重启过：底层读取流还挂着，直接放开背压
    t.status = 'running';
    t._pauseRequested = false;
    t._watchAt = Date.now();
    try { t._src.resume(); } catch { /* ignore */ }
    emit();
    return true;
  }
  // track 任务（版本安装）没有底层流可 resume：它的 downloadFile 只是被
  // 暂停在等待里，改回 running 即可，绝不能再塞进队列重新开始一次
  if (!t.resumable) {
    t.status = 'running';
    t._pauseRequested = false;
    emit();
    return true;
  }
  // 重启后恢复的任务没有底层连接，重新入队走一次带 Range 的请求
  t.status = 'queued';
  pending.push(id);
  emit();
  pump();
  return true;
}

function retry(id) {
  const t = tasks.get(id);
  if (!t) throw new Error('任务不存在');
  t._cancel = false;
  t.error = '';
  t.percent = 0;
  t.received = 0;
  t.speed = 0;
  t.status = 'queued';
  t.finishedAt = 0;
  t.addedAt = Date.now();
  pending.push(id);
  emit();
  pump();
  return true;
}

function remove(id) {
  const t = tasks.get(id);
  if (!t) return false;
  if (t.status === 'running' || t.status === 'queued' || t.status === 'paused') cancel(id);
  pending = pending.filter((x) => x !== id);
  tasks.delete(id);
  emit();
  persist();
  return true;
}

function clearFinished() {
  for (const [id, t] of [...tasks.entries()]) {
    if (t.finishedAt) tasks.delete(id);
  }
  emit();
  persist();
  return true;
}

function openDir() {
  return defaultDir();
}

module.exports = {
  setNotifier,
  setProgressNotifier,
  list,
  create,
  update,
  settle,
  track,
  enqueue,
  cancel,
  pause,
  resume,
  retry,
  remove,
  clearFinished,
  defaultDir,
  openDir,
  MAX_CONCURRENT,
};