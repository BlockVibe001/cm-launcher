const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { AsyncLocalStorage } = require('async_hooks');
// extract-zip 依赖链较重（yauzl/pump/get-stream，约 45ms），启动路径上并不需要，
// 首次解压时再加载
let _extract;
const extract = (...args) => (_extract || (_extract = require('extract-zip')))(...args);
const { mirrorUrl, fallbackUrl, recordSourceFailure } = require('./mirror');
const { matchesRules, osName } = require('./rules');
const config = require('../config');
const logger = require('../logger');

const MAX_THREADS = 256;
const DEFAULT_THREADS = 64;

/** 用户设置的并发线程数（1–256），配置缺失或非法时回落默认值 */
function configuredThreads() {
  const n = parseInt(config.get('downloadThreads'), 10);
  if (!Number.isFinite(n)) return DEFAULT_THREADS;
  return Math.max(1, Math.min(MAX_THREADS, n));
}

/* ---------- 并发槽位 ----------
 * 全应用共用一个信号量：版本安装的多线程下载、下载队列的直链任务都从这里取槽位。
 * 这样「下载并发线程数」约束的是真正的并发连接总数，而不是每个模块各算一份。
 */
const slots = { active: 0, waiters: [] };
// 自动降级后的实际并发；null = 跟用户设置保持一致
let softLimit = null;
let concurrencyNotifier = null;

function currentLimit() {
  const base = configuredThreads();
  const wanted = softLimit == null ? base : Math.max(1, Math.min(base, softLimit));
  // 内存保守上限：系统可用内存很低时（比如游戏在跑），几十条并发连接
  // 的流缓冲和 TLS 状态会明显抬高占用。只降连接数，不改用户设置。
  // 实测一个资源文件只有几 KB，128 条并发也吃不到 200MB；阈值放得很松，
  // 免得「开着浏览器就掉到 24 线程」把下载拖慢。
  let free = 0;
  try { free = os.freemem(); } catch { free = 0; }
  if (free > 0 && free < 320 * 1024 * 1024) return Math.min(wanted, 16);
  if (free > 0 && free < 900 * 1024 * 1024) return Math.min(wanted, 64);
  return wanted;
}

function drainSlots() {
  while (slots.waiters.length && slots.active < currentLimit()) {
    slots.active += 1;
    slots.waiters.shift()();
  }
}

function acquireSlot() {
  if (slots.active < currentLimit()) {
    slots.active += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => slots.waiters.push(resolve));
}

function releaseSlot() {
  slots.active = Math.max(0, slots.active - 1);
  drainSlots();
}

/* ---------- 失败自适应 ----------
 * 高并发下如果错误率明显升高，先把实际并发减半并提示一次，而不是让每个文件各重试三次。
 * 只统计「连接类」错误：404 / 校验失败说明是资源本身的问题，降并发没有意义。
 */
const WINDOW = 24;
const FAIL_RATIO = 0.25;
const recentResults = [];
// 刚降级的一小段时间内不再统计：降低并发前已经发出的请求会陆续报错，
// 它们代表的是旧并发下的失败，拿来触发再次降级会一路降到最低。
let cooldownUntil = 0;
let lastNotifyAt = 0;

function isNetworkError(e) {
  const msg = String((e && e.message) || e);
  if (/HTTP 404/.test(msg)) return false;
  return /HTTP (408|425|429|5\d\d)|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|network|fetch failed|aborted|timeout|reset/i.test(msg);
}

function noteDownloadResult(ok, error) {
  if (Date.now() < cooldownUntil) return;
  if (!ok && !isNetworkError(error)) return;
  recentResults.push(ok);
  if (recentResults.length > WINDOW) recentResults.shift();
  if (recentResults.length < 16) return;
  const fails = recentResults.filter((x) => !x).length;
  const limit = currentLimit();
  if (fails / recentResults.length < FAIL_RATIO || limit <= 4) return;
  // 最近 12 个里至少 5 个失败才降级，避免零星抖动把并发打下去
  if (recentResults.slice(-12).filter((x) => !x).length < 5) return;

  const next = Math.max(4, Math.floor(limit / 2));
  const pct = Math.round((fails / recentResults.length) * 100);
  softLimit = next;
  recentResults.length = 0;
  cooldownUntil = Date.now() + 1500;
  logger.warn(`并发下载失败率偏高（约 ${pct}%），实际并发 ${limit} → ${next}`);
  // 提示节流：连续降级只弹一次，其余静默更新页面上的实际值
  const loud = Date.now() - lastNotifyAt >= 8000;
  if (loud) lastNotifyAt = Date.now();
  if (concurrencyNotifier) {
    try {
      concurrencyNotifier({
        configured: configuredThreads(),
        actual: next,
        reduced: true,
        silent: !loud,
        reason: `近期失败率约 ${pct}%`,
      });
    } catch { /* 通知失败不影响下载 */ }
  }
}

/** 配置变更后重新对齐软上限并唤醒等待的下载 */
function refreshConcurrency() {
  softLimit = null;
  recentResults.length = 0;
  cooldownUntil = 0;
  lastNotifyAt = 0;
  drainSlots();
}

function setConcurrencyNotifier(fn) { concurrencyNotifier = fn; }

function concurrencyState() {
  return { configured: configuredThreads(), actual: currentLimit(), reduced: softLimit != null };
}


/* ---------- 下载任务上下文 ----------
 * 下载队列用 AsyncLocalStorage 把「当前任务」透传到 downloadFile，
 * 这样暂停 / 限速不需要改每个下载函数的签名。
 */
const taskStore = new AsyncLocalStorage();
function runTask(ctx, fn) { return taskStore.run(ctx, fn); }

/**
 * 下载队列暂停/取消的统一闸门：暂停时卡在这里，不再新开文件、不再读网络；
 * 继续后自动放行；取消则抛 CanceledError。
 */
async function waitTaskGate(signal) {
  const task = taskStore.getStore();
  while (task && typeof task.isPaused === 'function' && task.isPaused()) {
    if ((signal && signal.aborted) || (typeof task.isCancelled === 'function' && task.isCancelled())) {
      throw new CanceledError();
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  if ((signal && signal.aborted) || (task && typeof task.isCancelled === 'function' && task.isCancelled())) {
    throw new CanceledError();
  }
}

/* ---------- 全局限速 ----------
 * bandwidthLimit 单位为 KB/s，0 = 不限速。所有并发下载共用一个令牌桶，
 * 否则 8 个 worker 各限一份，实际总带宽会变成 8 倍。
 * 令牌扣减串行执行：并发 256 时多个流同时扣令牌会互相插队，合并成队列后
 * 「限速优先于并发」才真正成立（限速开着时并发再高也不会超速）。
 */
const bucket = { tokens: 0, last: Date.now() };
let bwChain = Promise.resolve();

async function takeBandwidthNow(bytes, bps) {
  if (!(bps > 0)) return;
  const now = Date.now();
  bucket.tokens = Math.min(bps, bucket.tokens + ((now - bucket.last) / 1000) * bps);
  bucket.last = now;
  if (bucket.tokens >= bytes) {
    bucket.tokens -= bytes;
    return;
  }
  const need = bytes - bucket.tokens;
  bucket.tokens = 0;
  await new Promise((r) => setTimeout(r, Math.ceil((need / bps) * 1000)));
  bucket.last = Date.now();
}

function takeBandwidth(bytes, bps) {
  if (!(bps > 0)) return Promise.resolve();
  const run = bwChain.then(() => takeBandwidthNow(bytes, bps));
  bwChain = run.catch(() => {});
  return run;
}

/** 把已有文件内容喂进 hash（断点续传时校验整份文件用） */
function hashInto(h, file) {
  return new Promise((resolve, reject) => {
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', resolve);
  });
}

class CanceledError extends Error {
  constructor() {
    super('已取消下载');
    this.code = 'CANCELED';
  }
}

function mkdirp(p) {
  fs.mkdirSync(p, { recursive: true });
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/* ---------- 文件校验缓存 ----------
 * 每次启动都对上万个小资源文件重新算 SHA1，是「进入游戏很慢」的大头。
 * 记录 (路径, 大小, 修改时间) → 已验证 SHA1：文件没被改过就直接跳过读盘。
 * 缓存只保存在本机游戏目录，不联网、不上传；文件一变就重新校验。
 *
 * 早期版本把 ctime 也写进命中条件。Windows 上复制 / 备份 / 改属性都会刷新
 * ctime，导致同一份文件明明没改也一直不命中，1.4GB 资源每次重算。现在只认
 * size + mtime，命中率稳定；内容被替换时 mtime 会变，仍会重新校验。
 */
// 每个游戏目录各一份缓存：多实例可能指向不同 gameDir，不能把路径混着存。
const verifyCaches = new Map();
const verifySaveTimers = new Map();

function currentVerifyPath() {
  try {
    const gd = config.get('gameDir');
    return gd ? path.join(gd, '.cm-verify-cache.json') : '';
  } catch { return ''; }
}

/** 优先用本次 prepareGame 的 gameDir，下载队列等外部调用回落到全局目录。 */
function cachePathFor(root) {
  if (root) return path.join(path.resolve(root), '.cm-verify-cache.json');
  return currentVerifyPath();
}

function loadVerifyCache(cachePath) {
  if (!cachePath) return null;
  if (verifyCaches.has(cachePath)) return verifyCaches.get(cachePath);
  const cache = new Map();
  verifyCaches.set(cachePath, cache);
  try {
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    for (const [key, rec] of Object.entries(raw || {})) {
      if (rec && typeof rec.sha1 === 'string' && Number.isFinite(rec.size) && Number.isFinite(rec.mtimeMs)) {
        cache.set(key, rec);
      }
    }
  } catch { /* 首次运行或缓存损坏：重新建立 */ }
  return cache;
}

function verifyKey(dest) {
  const p = path.resolve(dest);
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function verifyHit(dest, expectedSha1, st, cachePath) {
  const cache = loadVerifyCache(cachePath);
  if (!cache || !expectedSha1) return false;
  const rec = cache.get(verifyKey(dest));
  return !!rec && rec.sha1 === expectedSha1 && rec.size === st.size
    && rec.mtimeMs === st.mtimeMs;
}

function rememberVerified(dest, expectedSha1, cachePath) {
  if (!expectedSha1) return;
  const cache = loadVerifyCache(cachePath);
  if (!cache) return;
  try {
    const st = fs.statSync(dest);
    if (!st.isFile()) return;
    cache.set(verifyKey(dest), {
      sha1: expectedSha1, size: st.size, mtimeMs: st.mtimeMs,
    });
    if (cache.size > 50000) {
      // 极端多版本目录也不会让缓存无限膨胀：丢掉最早的一半
      const drop = Math.floor(cache.size / 2);
      let i = 0;
      for (const key of cache.keys()) { if (i++ >= drop) break; cache.delete(key); }
    }
    if (!verifySaveTimers.has(cachePath)) {
      const timer = setTimeout(() => {
        verifySaveTimers.delete(cachePath);
        flushVerifyCache(cachePath);
      }, 1500);
      if (timer.unref) timer.unref();
      verifySaveTimers.set(cachePath, timer);
    }
  } catch { /* 文件刚被删 / 读不到，跳过 */ }
}

function flushVerifyCache(cachePath) {
  const cache = verifyCaches.get(cachePath);
  if (!cache) return;
  try {
    const obj = {};
    for (const [key, rec] of cache) obj[key] = rec;
    fs.writeFileSync(cachePath, JSON.stringify(obj), 'utf8');
  } catch { /* 缓存写失败不影响启动 */ }
}

process.once('exit', () => {
  for (const cachePath of verifyCaches.keys()) flushVerifyCache(cachePath);
});

/* ---------- 大文件分片下载 ----------
 * BMCLAPI 会把每个请求 302 到不同的镜像节点，单连接经常卡在 100KB/s，甚至一直
 * 等不到响应头（实测同一个 5MB 片段，有的节点 1.5 秒下完，有的 60 秒没动静）。
 * 把大文件切成几片、每片单独请求，就会落到不同节点上，快慢互相抵消；
 * 哪一片失败只重试那一片，不会把整个文件从头再来。
 * 只用于 8MB 以上、带 sha1 的文件（客户端 jar、大库），资源文件不参与。
 */
const SHARD_MIN = 8 * 1024 * 1024;
const SHARD_SIZE = 6 * 1024 * 1024;
const MAX_SHARD_FILES = 3; // 同时最多 3 个文件在分片，避免把并发连接数推得太高
let shardActive = 0;
const shardWaiters = [];

async function acquireShardFile() {
  if (shardActive < MAX_SHARD_FILES) {
    shardActive += 1;
    return;
  }
  await new Promise((resolve) => shardWaiters.push(resolve));
}

function releaseShardFile() {
  shardActive = Math.max(0, shardActive - 1);
  const next = shardWaiters.shift();
  if (next) {
    shardActive += 1;
    next();
  }
}

/** 下载一个分片，失败重试（每次重发都会重新 302，有机会落到更快的节点） */
async function fetchShard(target, start, end, file, signal, onBytes) {
  const ctl = new AbortController();
  let abortOuter = null;
  if (signal) {
    if (signal.aborted) throw new CanceledError();
    abortOuter = () => { try { ctl.abort(); } catch { /* ignore */ } };
    signal.addEventListener('abort', abortOuter, { once: true });
  }
  const timer = setTimeout(() => { try { ctl.abort(); } catch { /* ignore */ } }, 45000);
  if (timer.unref) timer.unref();
  try {
    const res = await fetch(target, {
      signal: ctl.signal,
      headers: {
        Range: `bytes=${start}-${end}`,
        'User-Agent': 'CM-Launcher/1.0',
      },
    });
    if (res.status !== 206 && !res.ok) throw new Error(`HTTP ${res.status}`);
    if (!res.body) throw new Error('响应没有内容');
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        onBytes(chunk.length);
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(file, { flags: 'w' }));
  } finally {
    clearTimeout(timer);
    if (abortOuter) {
      try { signal.removeEventListener('abort', abortOuter); } catch { /* ignore */ }
    }
  }
}

/**
 * 分片下载到 tmp 前面的临时文件，全部到齐后合并再校验。
 * @returns {Promise<boolean>} true = 已完成并校验通过
 */
async function downloadSharded(target, tmp, size, expectedSha1, signal, onProgress) {
  const shards = [];
  for (let s = 0; s < size; s += SHARD_SIZE) {
    shards.push({ start: s, end: Math.min(size, s + SHARD_SIZE) - 1 });
  }
  const parts = shards.map((_, i) => `${tmp}.s${i}`);
  const got = new Array(shards.length).fill(0);
  let lastTick = 0;
  const report = () => {
    const now = Date.now();
    if (!onProgress || now - lastTick < 300) return;
    lastTick = now;
    const received = got.reduce((a, b) => a + b, 0);
    onProgress({ received, total: size, percent: Math.min(99, Math.round((received / size) * 100)) });
  };

  try {
    await Promise.all(shards.map(async (sh, i) => {
      let lastErr = null;
      for (let attempt = 1; attempt <= 6; attempt++) {
        if (signal && signal.aborted) throw new CanceledError();
        try {
          await fetchShard(target, sh.start, sh.end, parts[i], signal, (n) => { got[i] += n; report(); });
          const st = fs.statSync(parts[i]);
          if (st.size !== sh.end - sh.start + 1) throw new Error('分片长度不符');
          return;
        } catch (e) {
          if (e.code === 'CANCELED' || (signal && signal.aborted)) throw new CanceledError();
          lastErr = e;
          got[i] = 0;
          // 429 = 镜像站限流：必须等一会再发，连环重试只会继续被拒
          if (/HTTP 429/.test(String(e && e.message))) {
            await new Promise((r) => setTimeout(r, 1200 * attempt));
          }
        }
      }
      throw lastErr || new Error('分片下载失败');
    }));

    // 按顺序拼回一个完整文件（一边读一边写，避免把几片同时读进内存）
    const hash = crypto.createHash('sha1');
    const ws = fs.createWriteStream(tmp, { flags: 'w' });
    try {
      for (const p of parts) {
        for await (const chunk of fs.createReadStream(p)) {
          hash.update(chunk);
          if (!ws.write(chunk)) await new Promise((r) => ws.once('drain', r));
        }
      }
    } catch (e) {
      ws.destroy();
      throw e;
    }
    await new Promise((resolve, reject) => {
      ws.on('error', reject);
      ws.end(resolve);
    });
    const actual = hash.digest('hex');
    if (expectedSha1 && actual !== expectedSha1) throw new Error('SHA1 校验失败');
    return true;
  } finally {
    for (const p of parts) {
      try { fs.rmSync(p, { force: true }); } catch { /* ignore */ }
    }
  }
}

/**
 * 下载单个文件（已存在且 sha1 匹配则跳过），流式写盘并上报进度，最多重试 3 次。
 * @param {Function} [onProgress] ({received,total,percent}) => void，约 300ms 节流一次
 * @param {{label?:string, log?:boolean}} [opts] label 用于日志/重试提示；log=true 时开始下载记一行
 * @returns {Promise<boolean>} 是否实际发生了网络下载
 */
async function downloadFile(url, dest, expectedSha1, signal, onProgress, opts = {}) {
  if (signal && signal.aborted) throw new CanceledError();

  const expectedSize = Number(opts.size);
  const verifyPath = cachePathFor(opts.verifyRoot);
  // 目录扫描已确认这些资源确实不存在时，直接进入下载，省掉 5 千次无意义的 stat。
  if (!opts.skipCheck && fs.existsSync(dest)) {
    try {
      const st = fs.statSync(dest);
      if (!st.isFile()) { fs.rmSync(dest, { recursive: true, force: true }); }
      else if (st.size === 0) { fs.rmSync(dest, { force: true }); }
      else if (!expectedSha1) return false;
      else if (verifyHit(dest, expectedSha1, st, verifyPath)) return false;
      else if (opts.trustSize && Number.isFinite(expectedSize) && expectedSize > 0 && st.size === expectedSize) {
        // 资源文件数量多、总字节大（实测一个整合包的上万个小文件有 1.4GB）。
        // 首次建立校验缓存时全部重算 SHA1 会让第一次进游戏卡很久。
        // 这些文件由启动器自己按官方清单写入，大小与清单完全一致就视为就绪，
        // 只把结果记进缓存；后续启动直接命中，不再读盘。真正被改坏时
        // 大小几乎一定变化，仍会重新下载；客户端 jar 和库文件不启用此捷径。
        rememberVerified(dest, expectedSha1, verifyPath);
        return false;
      } else {
        const actual = await hashFile(dest);
        if (actual === expectedSha1) {
          rememberVerified(dest, expectedSha1, verifyPath);
          return false;
        }
      }
    } catch { /* 目录 / 读失败：继续按缺文件下载 */ }
  }

  let target = opts.raw ? url : mirrorUrl(url);
  let usedFallback = false;
  const label = opts.label || path.basename(dest);
  const tmp = `${dest}.part`;
  mkdirp(path.dirname(dest));

  // 大文件先走分片：单连接落在慢节点上会一直等到超时，切成几片能绕开长尾。
  // 分片失败（比如服务端不认 Range）就安静地回退到普通单流下载。
  if (!opts.raw && expectedSha1 && Number.isFinite(expectedSize) && expectedSize >= SHARD_MIN) {
    await acquireShardFile();
    try {
      logger.info(`分片下载 ${label}（${(expectedSize / 1048576).toFixed(1)}MB）`);
      const ok = await downloadSharded(target, tmp, expectedSize, expectedSha1, signal, onProgress);
      if (ok) {
        fs.renameSync(tmp, dest);
        rememberVerified(dest, expectedSha1, verifyPath);
        if (onProgress) onProgress({ received: expectedSize, total: expectedSize, percent: 100 });
        noteDownloadResult(true);
        return true;
      }
    } catch (e) {
      if (e.code === 'CANCELED' || (signal && signal.aborted)) throw new CanceledError();
      logger.warn(`分片下载未成功，改用单连接：${label}（${e.message}）`);
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    } finally {
      releaseShardFile();
    }
  }

  let lastErr;
  let attempt = 0;
  // 小文件多试几次：BMCLAPI 会把请求 302 到不同的镜像节点，质量参差，
  // 重试一次就可能落到快节点上（实测同一文件有的节点 1.5 秒 5MB，有的 60 秒没动静）。
  // 大文件重试成本高，少试两次。
  const maxAttempts = expectedSize > 8 * 1024 * 1024 ? 4 : 6;
  while (attempt < maxAttempts) {
    attempt++;
    const task = taskStore.getStore();
    let controller = null;
    let removeOuterAbort = null;
    let unregisterPause = null;
    let pauseAborted = false;
    let headerTimer = null;
    let stallTimer = null;
    let lastDataAt = 0;
    let timedOut = false;
    try {
      // 暂停中不新开文件：否则 256 个并发会继续把剩下的文件全开出来
      await waitTaskGate(signal);
      if (opts.log && attempt === 1) logger.info(`下载 ${label} ← ${target}`);

      // 断点续传：上次中断留下的 .part 直接接着下（服务端支持 Range 时）
      let resumeFrom = 0;
      let hash = expectedSha1 ? crypto.createHash('sha1') : null;
      if (fs.existsSync(tmp)) {
        const size = fs.statSync(tmp).size;
        if (size > 0) {
          resumeFrom = size;
          if (hash) await hashInto(hash, tmp);
        }
      }

      const headers = { 'User-Agent': 'CM-Launcher/1.0', ...(opts.headers || {}) };
      if (resumeFrom > 0) headers.Range = `bytes=${resumeFrom}-`;

      await waitTaskGate(signal);
      // 取一个并发槽位：全应用共享，真正的并发连接数由「下载并发线程数」控制
      await acquireSlot();
      try {
        controller = new AbortController();
        const abort = () => { try { controller.abort(); } catch { /* ignore */ } };
        // 连不上 / TLS 握手无响应时不能一直等系统超时：25 秒还没拿到响应头
        // 就直接切备用源，玩家不会看到一个永远停在「准备中」的下载。
        // 官方源在国内多数网络直接 TLS 重置，快速失败立刻换源即可；
        // BMCLAPI 会先 302 跳到一个镜像节点，握手 + 回源较慢，给足 20 秒，
        // 否则会把「正在下」误判成超时，反复重试反而更慢。
        const isOfficialSrc = /(^|\.)mojang\.com|(^|\.)minecraft\.net/i.test(target);
        const headerWait = isOfficialSrc
          ? (expectedSize > 8 * 1024 * 1024 ? 15000 : 8000)
          : 20000;
        headerTimer = setTimeout(() => { timedOut = true; abort(); }, headerWait);
        if (headerTimer.unref) headerTimer.unref();
        if (signal) {
          if (signal.aborted) throw new CanceledError();
          signal.addEventListener('abort', abort, { once: true });
          removeOuterAbort = () => signal.removeEventListener('abort', abort);
        }
        // 让 downloads.pause() 能立刻断掉这条在飞的请求；继续后会走 Range 续传
        if (task && typeof task.registerPause === 'function') {
          unregisterPause = task.registerPause(() => {
            pauseAborted = true;
            abort();
          });
        }

        const res = await fetch(target, { signal: controller.signal, headers });
        if (headerTimer) { clearTimeout(headerTimer); headerTimer = null; }
        // 响应头到了但正文卡住（TLS 半死 / 镜像节点挂起）也会让下载停住：
        // 连续 30 秒一个字节都没收到就断开，下次 Range 续传或换源。
        lastDataAt = Date.now();
        stallTimer = setInterval(() => {
          if (task && typeof task.isPaused === 'function' && task.isPaused()) return;
          if (Date.now() - lastDataAt > 30000) {
            timedOut = true;
            try { controller.abort(); } catch { /* ignore */ }
          }
        }, 10000);
        if (stallTimer.unref) stallTimer.unref();
        if (res.status === 416) {
          // 续传位置越界（.part 比服务端文件还大 / 文件已变更），丢掉重下
          try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
          throw new Error('续传位置无效，重新下载');
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (!res.body) throw new Error('响应没有内容');

        let append = resumeFrom > 0;
        let received = resumeFrom;
        let total = 0;
        if (res.status === 206) {
          const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(res.headers.get('content-range') || '');
          total = m ? Number(m[1]) : resumeFrom + (Number(res.headers.get('content-length')) || 0);
        } else {
          // 服务端不认 Range：只能从头来，丢掉旧的 .part
          if (resumeFrom > 0) {
            append = false;
            received = 0;
            if (expectedSha1) hash = crypto.createHash('sha1');
          }
          total = Number(res.headers.get('content-length')) || 0;
        }

        let lastTick = 0;
        const bps = Math.max(0, Number(config.get('bandwidthLimit')) || 0) * 1024;

        // 进度和 sha1 在同一根管道里算，保证「校验过的字节就是写下去的字节」
        const meter = new Transform({
          async transform(chunk, _enc, cb) {
            // 下载队列点了「暂停」：在这里挂起，不再读网络流（背压会让服务端停发）
            await waitTaskGate(signal);
            await takeBandwidth(chunk.length, bps);
            lastDataAt = Date.now();
            received += chunk.length;
            if (hash) hash.update(chunk);
            const now = Date.now();
            if (onProgress && (now - lastTick >= 300 || (total && received >= total))) {
              lastTick = now;
              onProgress({
                received,
                total: total || received,
                percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0,
              });
            }
            cb(null, chunk);
          },
        });

        await pipeline(
          Readable.fromWeb(res.body),
          meter,
          fs.createWriteStream(tmp, { flags: append ? 'a' : 'w' }),
          { signal: controller.signal },
        );

        await waitTaskGate(signal);
        if (expectedSha1 && hash.digest('hex') !== expectedSha1) {
          // 校验失败说明 .part 已损坏，留着也没有续传价值
          try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
          throw new Error('SHA1 校验失败');
        }
        fs.renameSync(tmp, dest);
        rememberVerified(dest, expectedSha1, verifyPath);
        if (onProgress) onProgress({ received, total: total || received, percent: 100 });
        noteDownloadResult(true);
        return true;
      } finally {
        if (headerTimer) { clearTimeout(headerTimer); headerTimer = null; }
        if (stallTimer) { clearInterval(stallTimer); stallTimer = null; }
        if (unregisterPause) {
          try { unregisterPause(); } catch { /* ignore */ }
        }
        if (removeOuterAbort) {
          try { removeOuterAbort(); } catch { /* ignore */ }
        }
        releaseSlot();
      }
    } catch (e) {
      if ((signal && signal.aborted) || (task && typeof task.isCancelled === 'function' && task.isCancelled())) {
        throw new CanceledError();
      }
      // 请求头超时不是玩家取消：当作普通网络失败，走备用源 / 重试
      if (timedOut) {
        lastErr = new Error('连接超时');
      // 暂停主动断开的请求不算失败：等继续后从 .part 重新发 Range，不消耗重试次数
      } else if (pauseAborted || (e.name === 'AbortError' && task && typeof task.isPaused === 'function' && task.isPaused())) {
        try { await waitTaskGate(signal); } catch (gateErr) { throw gateErr; }
        attempt--;
        continue;
      // 网络中断时保留 .part，下一次（含重启启动器后）可以续传；
      // 只有校验失败 / 已取消才清理。
      } else if (e.name === 'AbortError' || e.code === 'CANCELED') {
        throw new CanceledError();
      }
      if (!timedOut && /SHA1/.test(e.message)) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      }
      // 官方源连续网络失败：整组后续文件直接走 BMCL，避免几千个资源逐个超时。
      // 必须放在下面的“单文件切备用源”之前，否则第一次失败马上把 target 改成
      // BMCL，整组健康度就永远统计不到官方源。
      if (isNetworkError(timedOut ? new Error('连接超时') : e) && recordSourceFailure(target)) {
        logger.warn(`下载源连续失败，本批改用 BMCLAPI：${label}`);
      }
      // 官方源在部分网络下会 TLS 断连（fetch failed）。第一次失败时立刻切到
      // BMCLAPI 备用源重试，不把一次网络问题直接报成“下载失败”。
      if (!opts.raw && !usedFallback) {
        const fb = fallbackUrl(target);
        if (fb && fb !== target) {
          usedFallback = true;
          logger.warn(`下载源切换：${label} → BMCLAPI`);
          target = fb;
          attempt--;
          continue;
        }
      }
      noteDownloadResult(false, timedOut ? lastErr : e);
      lastErr = timedOut ? new Error('连接超时') : e;
      // 429 是镜像站限流：按 1s / 3s / 7s 退避，同时把实际并发压下去，
      // 否则几十个请求一起被拒，整批下载都会原地打转。
      if (/HTTP 429/.test(String(lastErr.message))) {
        const cool = 1000 * Math.pow(2, attempt - 1);
        softLimit = Math.max(8, Math.floor(currentLimit() / 2));
        logger.warn(`下载源限流（429），暂停 ${cool}ms 后重试：${label}`);
        await new Promise((r) => setTimeout(r, cool));
      } else if (attempt < maxAttempts) {
        logger.warn(`下载重试 ${attempt}/${maxAttempts}：${label}（${lastErr.message}）`);
        // 只做很短的退避：BMCLAPI 的重定向落到哪个节点是随机的，
        // 立刻重发更容易换到快节点；等太久反而拖住整批下载。
        await new Promise((r) => setTimeout(r, 120 * attempt));
      }
    }
  }
  throw new Error(`下载失败：${path.basename(dest)}（${lastErr ? lastErr.message : '未知错误'}）`);
}

function parseMavenName(name) {
  const p = name.split(':');
  return { group: p[0], artifact: p[1], version: p[2], classifier: p[3] || null };
}

/**
 * maven 坐标 → libraries 目录下的相对路径。
 * net.fabricmc:fabric-loader:0.19.5 → net/fabricmc/fabric-loader/0.19.5/fabric-loader-0.19.5.jar
 * 带 classifier 时文件名追加 -classifier。坐标不完整（少于三段）返回 ''。
 */
function mavenLibPath(name) {
  const m = parseMavenName(String(name || ''));
  if (!m.group || !m.artifact || !m.version) return '';
  const file = `${m.artifact}-${m.version}${m.classifier ? '-' + m.classifier : ''}.jar`;
  return path.posix.join(m.group.split('.').join('/'), m.artifact, m.version, file);
}

function isCurrentOsClassifier(classifier) {
  if (!classifier) return false;
  if (osName === 'windows') return classifier.includes('windows');
  if (osName === 'osx') return classifier.includes('osx') || classifier.includes('macos');
  return classifier.includes('linux');
}

async function extractNatives(zipFile, destDir, excludes, signal) {
  mkdirp(destDir);
  const files = [];
  const isExcluded = (name) => {
    const n = String(name || '').replace(/\\/g, '/');
    return (excludes || []).some((ex) => {
      const e = String(ex || '').replace(/\\/g, '/').replace(/\/$/, '');
      return e && (n === e || n.startsWith(e + '/'));
    });
  };
  await extract(zipFile, {
    dir: destDir,
    defaultDirMode: 0o755,
    onEntry: (entry) => {
      if (signal && signal.aborted) throw new CanceledError();
      // 记录真正写进去的文件，下次启动可以只查这些文件是否存在，
      // 不必每回都把整包 natives 重新解压一遍。
      if (entry && entry.fileName && !isExcluded(entry.fileName)) files.push(entry.fileName);
    },
  });
  // 清理不需要的条目（如 META-INF/）
  for (const ex of excludes || []) {
    const target = path.join(destDir, ex.replace(/[\\/]$/, ''));
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      // 忽略删除失败
    }
  }
  return files;
}

/**
 * natives 解压记录：zip 的大小 / 修改时间 + 已写出的文件列表。
 * 只要 zip 没变、文件都还在，就跳过重复解压。旧版本每次启动都解压一遍，
 * 首次进入游戏会白等好几秒。
 */
const NATIVES_STAMP = '.cm-natives-stamp.json';

function loadNativesStamp(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, NATIVES_STAMP), 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function saveNativesStamp(dir, stamp) {
  try {
    mkdirp(dir);
    fs.writeFileSync(path.join(dir, NATIVES_STAMP), JSON.stringify(stamp), 'utf8');
  } catch { /* 记录写失败只是下次多解压一次，不影响启动 */ }
}

function nativesZipSignature(file) {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${Math.round(st.mtimeMs)}`;
  } catch {
    return '';
  }
}

function nativesStillReady(destDir, record, sig) {
  if (!record || record.sig !== sig || !Array.isArray(record.files)) return false;
  for (const f of record.files) {
    if (!fs.existsSync(path.join(destDir, f))) return false;
  }
  return true;
}

/** 旧版本 virtual / resources 复制：目标文件大小一致就不再重复拷几千个文件。 */
function copyAssetIfNeeded(from, to) {
  try {
    const dst = fs.statSync(to);
    const src = fs.statSync(from);
    if (dst.isFile() && src.isFile() && dst.size === src.size) return false;
  } catch { /* 目标不存在，正常复制 */ }
  mkdirp(path.dirname(to));
  fs.copyFileSync(from, to);
  return true;
}

/**
 * 把资源任务分成「目录里已经有」和「确实缺」两组。
 * assets/objects 是所有版本共用的内容寻址目录，文件名就是 SHA1；
 * 这里只读 256 个前缀目录的文件名，不逐个 stat。
 * 比 5 千次 existsSync/statSync 快得多，缺文件时仍会正常下载。
 */
function splitReadyAssets(assetsDir, tasks) {
  const prefixes = new Set();
  for (const t of tasks) prefixes.add(path.basename(path.dirname(t.dest)));
  const actualByPrefix = new Map();
  for (const prefix of prefixes) {
    try {
      const entries = fs.readdirSync(path.join(assetsDir, 'objects', prefix), { withFileTypes: true });
      const names = new Set();
      for (const e of entries) if (e.isFile()) names.add(e.name);
      actualByPrefix.set(prefix, names);
    } catch (e) {
      // 目录不存在说明确实是首次安装，可以放心跳过逐个 stat；
      // 其它读目录错误（权限、磁盘）保持逐文件检查，避免误覆盖已有文件。
      actualByPrefix.set(prefix, e && e.code === 'ENOENT' ? new Set() : undefined);
    }
  }
  const ready = [];
  const missing = [];
  for (const t of tasks) {
    const prefix = path.basename(path.dirname(t.dest));
    const names = actualByPrefix.get(prefix);
    if (names && names.has(path.basename(t.dest))) ready.push(t);
    else {
      if (names) t.skipCheck = true; // 目录已成功列出且文件确实不在
      missing.push(t);
    }
  }
  return { ready, missing };
}

/**
 * 确保指定版本的所有文件就绪：client、libraries、natives、assets。
 */
async function prepareGame(vj, gameDir, options = {}) {
  const { signal, onProgress } = options;
  const prepareStartedAt = Date.now();

  const versionsDir = path.join(gameDir, 'versions', vj.id);
  const nativesDir = path.join(versionsDir, 'natives');
  const librariesDir = path.join(gameDir, 'libraries');
  const assetsDir = path.join(gameDir, 'assets');

  mkdirp(versionsDir);
  // 只在本地还没有版本清单时才写：带 Mod 加载器的版本（Forge/Fabric/Quilt）清单是安装器
  // 写好的、里面带 inheritsFrom，用合并后的结果覆盖它会让下次解析重复叠一遍父版本参数。
  const versionJson = path.join(versionsDir, `${vj.id}.json`);
  if (!fs.existsSync(versionJson)) {
    fs.writeFileSync(versionJson, JSON.stringify(vj, null, 2));
  }

  let downloads = [];
  const extractions = [];
  const copies = [];

  // 1) 客户端主 jar
  downloads.push({
    url: vj.downloads.client.url,
    dest: path.join(versionsDir, `${vj.id}.jar`),
    sha1: vj.downloads.client.sha1,
    size: vj.downloads.client.size,
    label: `${vj.id}.jar`,
  });

  // 2) 库文件与本地原生库
  for (const lib of vj.libraries || []) {
    if (lib.rules && !matchesRules(lib.rules)) continue;

    const artifact = lib.downloads && lib.downloads.artifact;
    if (artifact) {
      downloads.push({
        url: artifact.url,
        dest: path.join(librariesDir, artifact.path),
        sha1: artifact.sha1,
        size: artifact.size,
        label: artifact.path,
      });
    } else if (!lib.natives) {
      // Fabric/Quilt profile：库只给 name + maven url（无 downloads.artifact）。
      // 不补这步会导致 fabric-loader 等从不下载 / 已被删目录后无法自愈。
      const rel = mavenLibPath(lib.name || '');
      const m = parseMavenName(lib.name || '');
      if (rel && !m.classifier) {
        const base = (lib.url || 'https://libraries.minecraft.net/').replace(/\/?$/, '/');
        downloads.push({
          url: base + rel,
          dest: path.join(librariesDir, rel),
          label: rel,
        });
      }
    }

    // 新格式：natives 作为带 classifier 的普通库出现，需要解压
    const maven = parseMavenName(lib.name || '');
    if (maven.classifier && maven.classifier.startsWith('natives-') && isCurrentOsClassifier(maven.classifier) && artifact) {
      extractions.push({
        zip: path.join(librariesDir, artifact.path),
        destDir: nativesDir,
        excludes: ['META-INF/'],
      });
    }

    // 旧格式：natives + classifiers
    if (lib.natives && lib.downloads && lib.downloads.classifiers) {
      let key = lib.natives[osName];
      if (key) {
        key = key.replace('${arch}', process.arch === 'x64' ? '64' : '32');
        const cls = lib.downloads.classifiers[key];
        if (cls) {
          const zipDest = path.join(librariesDir, cls.path);
          downloads.push({
            url: cls.url,
            dest: zipDest,
            sha1: cls.sha1,
            size: cls.size,
            label: cls.path,
          });
          extractions.push({
            zip: zipDest,
            destDir: nativesDir,
            excludes: (lib.extract && lib.extract.exclude) || ['META-INF/'],
          });
        }
      }
    }
  }

  // 3) 资源索引与资源文件
  if (vj.assetIndex) {
    const indexDest = path.join(assetsDir, 'indexes', `${vj.assetIndex.id}.json`);
    await downloadFile(vj.assetIndex.url, indexDest, vj.assetIndex.sha1, signal, undefined, {
      verifyRoot: gameDir,
    });
    const index = JSON.parse(fs.readFileSync(indexDest, 'utf8'));

    for (const [name, obj] of Object.entries(index.objects)) {
      const sub = obj.hash.slice(0, 2);
      const dest = path.join(assetsDir, 'objects', sub, obj.hash);
      downloads.push({
        url: `https://resources.download.minecraft.net/${sub}/${obj.hash}`,
        dest,
        sha1: obj.hash,
        size: obj.size,
        // 资源文件数量最多、首次建缓存最耗时；按清单大小命中即可跳过读盘校验
        trustSize: true,
        asset: true,
        label: name,
      });
      if (index.virtual) {
        copies.push({ from: dest, to: path.join(assetsDir, 'virtual', vj.assetIndex.id, name) });
      } else if (index.map_to_resources) {
        copies.push({ from: dest, to: path.join(gameDir, 'resources', name) });
      }
    }
  }

  // 同一资源可能被多个条目引用（asset 里同 hash 不同文件名很常见）。
  // 去重后再并发，避免多个 worker 同时写同一个 .part 导致文件交错损坏。
  const seenDest = new Set();
  let keep = 0;
  for (const d of downloads) {
    if (seenDest.has(d.dest)) continue;
    seenDest.add(d.dest);
    downloads[keep++] = d;
  }
  downloads.length = keep;

  // 4a) 资源文件快速就绪检查
  // 每次启动逐个 stat 5 千个资源文件，在本机实测要 13–40 秒（机械盘/杀软更慢）。
  // 资源目录是内容寻址的：已存在的 hash 直接从任务里剔除，只下载真正缺的；
  // 目录读不到时保持原流程，不会误判为「全部就绪」。
  let assetSkipped = 0;
  const assetTasks = downloads.filter((d) => d.asset);
  if (assetTasks.length) {
    const { ready, missing } = splitReadyAssets(assetsDir, assetTasks);
    if (ready.length) {
      assetSkipped = ready.length;
      const missingSet = new Set(missing);
      downloads = downloads.filter((d) => !d.asset || missingSet.has(d));
      logger.info(`资源已就绪：跳过 ${assetSkipped} 个资源文件的逐个校验`);
    }
  }

  // 5) 并发执行下载并上报进度
  // 已就绪的 5 千个资源不再计入进度，否则进度条会一开局就 98%，看起来像卡住。
  const total = downloads.length + extractions.length + copies.length;
  let completed = 0;
  let bytesDone = 0;
  const bytesTotal = downloads.reduce((a, d) => a + (d.size || 0), 0);

  // 进度上报节流：并发 256 时每个文件完成都上报会造成每秒几百次 IPC + 重绘，
  // 界面反而更卡。这里合并成最多约 6–7 次/秒。
  let lastReport = 0;
  let pendingTimer = null;
  let latestCurrent = '';
  // 实时速度：按约 1 秒的窗口算，界面显示 MB/s，也能一眼看出是不是卡住了
  let speedAt = Date.now();
  let speedMark = 0;
  let speed = 0;
  const emitReport = (current) => {
    lastReport = Date.now();
    if (!onProgress) return;
    const now = Date.now();
    if (now - speedAt >= 800) {
      speed = Math.max(0, Math.round((bytesDone - speedMark) / ((now - speedAt) / 1000)));
      speedAt = now;
      speedMark = bytesDone;
    }
    onProgress({
      completed,
      total,
      bytesDone,
      bytesTotal,
      received: bytesDone,
      speed,
      current: current || '',
      percent: total ? Math.round((completed / total) * 100) : 100,
    });
  };
  const report = (current) => {
    if (current) latestCurrent = current;
    const wait = 150 - (Date.now() - lastReport);
    if (wait <= 0) {
      if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
      emitReport(latestCurrent);
    } else if (!pendingTimer) {
      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        emitReport(latestCurrent);
      }, wait);
    }
  };
  const flushReport = (current) => {
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
    emitReport(current || latestCurrent);
  };
  report('');

  // 关键：个别文件失败不能拖垮整批。以前任一文件重试 3 次失败就会让
  // Promise.all 直接 reject，玩家看到的是「启动失败」，实际只是几千个文件里
  // 掉了一个。现在先把失败收集起来，跑完这一轮再逐个补一次，仍然失败的才报错。
  const failed = [];
  let cursor = 0;
  let processed = 0;
  const worker = async () => {
    while (cursor < downloads.length) {
      if (signal && signal.aborted) throw new CanceledError();
      const task = downloads[cursor++];
      try {
        await downloadFile(task.url, task.dest, task.sha1, signal, undefined, {
          size: task.size,
          trustSize: task.trustSize,
          skipCheck: task.skipCheck,
          verifyRoot: gameDir,
        });
      } catch (e) {
        if (e.code === 'CANCELED') throw e;
        failed.push({ task, error: e });
      } finally {
        bytesDone += task.size || 0;
        completed += 1;
        processed += 1;
        report(task.label);
        // 几千个资源文件逐条写日志会刷屏，每 50 个汇总一行
        if (processed % 50 === 0) {
          logger.info(`安装 ${vj.id}：已下载 ${processed}/${downloads.length} 个文件`);
        }
      }
    }
  };

  try {
    await Promise.all(Array.from(
      { length: Math.min(currentLimit(), downloads.length) },
      worker,
    ));
  } catch (e) {
    // 取消 / 中断时别让节流定时器在函数退出后还往界面推一次进度
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
    throw e;
  }

  if (failed.length) {
    logger.warn(`${failed.length} 个文件本轮下载失败，正在逐个补下载…`);
    const still = [];
    for (const item of failed) {
      if (signal && signal.aborted) throw new CanceledError();
      try {
        await downloadFile(item.task.url, item.task.dest, item.task.sha1, signal, undefined, {
          size: item.task.size,
          trustSize: item.task.trustSize,
          verifyRoot: gameDir,
        });
        logger.info(`补下载成功：${item.task.label}`);
      } catch (e) {
        if (e.code === 'CANCELED') throw e;
        still.push(item);
      }
    }
    if (still.length) {
      const names = still.slice(0, 5).map((i) => i.task.label).join('、');
      throw new Error(
        `有 ${still.length} 个文件下载失败：${names}${still.length > 5 ? ' 等' : ''}。请检查网络后重试。`,
      );
    }
  }

  // 5) 解压 natives
  const nativesStamp = loadNativesStamp(nativesDir);
  let nativesStampDirty = false;
  for (const ex of extractions) {
    await waitTaskGate(signal);
    if (signal && signal.aborted) throw new CanceledError();
    const sig = nativesZipSignature(ex.zip);
    if (sig && nativesStillReady(ex.destDir, nativesStamp[ex.zip], sig)) {
      // 上次已经解压过，且每个原生库文件都还在：直接跳过
      completed += 1;
      report(path.basename(ex.zip));
      continue;
    }
    const files = await extractNatives(ex.zip, ex.destDir, ex.excludes, signal);
    nativesStamp[ex.zip] = { sig, files };
    nativesStampDirty = true;
    completed += 1;
    report(path.basename(ex.zip));
  }
  if (nativesStampDirty) saveNativesStamp(nativesDir, nativesStamp);

  // 6) 旧版本资源复制（virtual / map_to_resources）
  for (const cp of copies) {
    await waitTaskGate(signal);
    if (signal && signal.aborted) throw new CanceledError();
    copyAssetIfNeeded(cp.from, cp.to);
    completed += 1;
    report(path.basename(cp.to));
  }

  flushReport('完成');
  logger.info(`准备 ${vj.id} 完成：${assetSkipped + downloads.length + extractions.length + copies.length} 项，耗时 ${Date.now() - prepareStartedAt}ms`);
}

module.exports = {
  prepareGame,
  CanceledError,
  hashFile,
  downloadFile,
  mavenLibPath,
  runTask,
  acquireSlot,
  releaseSlot,
  configuredThreads,
  concurrencyState,
  refreshConcurrency,
  setConcurrencyNotifier,
  MAX_THREADS,
  DEFAULT_THREADS,
};
