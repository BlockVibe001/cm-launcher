/* mirror-health.js — 镜像源健康探活（只探测、只报告，绝不擅自改用户设置）
 *
 * 历史坑（「下载游戏特别慢」的根因之一）：
 * 旧实现用 HEAD 请求探测 BMCL 的一个具体版本 JSON 路径（launchermeta/.../1.20.4.json），
 * BMCL 对该路径返回非 2xx（或 HEAD 不被支持），就被判定为「BMCL 不可用」，
 * 然后直接把 config.mirror 写成 official。而 official（launchermeta.mojang.com）
 * 在国内大多数网络下连 TLS 都建不起来，于是下载变成「每个文件等 25 秒超时再重试三次」，
 * 几千个资源文件把一个版本拖成几十分钟。
 * 现在：探测只用 GET + Range 取一小段，只汇报结果，不写配置；
 * 真正的自动换源交给下载器在单批次内做（不落盘，不影响下次启动）。
 */
let config;
try {
  config = require('./config');
} catch (err) {
  console.error('[mirror-health] 配置加载失败，使用默认值:', err.message);
  config = { get: () => 'bmcl', set: () => {} };
}

// 探测地址：两个源都是同一份版本清单，能取到 1KB 就说明链路可用
const SOURCES = {
  bmcl: 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json',
  official: 'https://launchermeta.mojang.com/mc/game/version_manifest_v2.json',
};

let failCount = 0;
let nextCheckDelay = 10 * 60 * 1000; // 初始 10 分钟
let lastResult = null;

async function pingUrl(url, timeout = 6000) {
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      headers: { Range: 'bytes=0-2047', 'User-Agent': 'CM-Launcher/1.0' },
    });
    if (!res.ok && res.status !== 206) return { ok: false, ms: Date.now() - t0, status: res.status };
    try { await res.arrayBuffer(); } catch { /* 读断也算连通 */ }
    return { ok: true, ms: Date.now() - t0, status: res.status };
  } catch (e) {
    return {
      ok: false,
      ms: Date.now() - t0,
      error: e.name === 'AbortError' ? '连接超时' : String((e && e.message) || e),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function checkSource(name) {
  const url = SOURCES[name];
  if (!url) return { ok: false, error: 'unknown source' };
  return pingUrl(url);
}

/**
 * 检查当前源，并在另一源明显更好时给出建议。
 * 注意：这里永远不写 config.mirror —— 用户选的源由用户自己负责切换。
 */
async function checkAndAutoSwitch() {
  const cur = config.get('mirror') === 'official' ? 'official' : 'bmcl';
  const other = cur === 'bmcl' ? 'official' : 'bmcl';
  const [result, otherResult] = await Promise.all([checkSource(cur), checkSource(other)]);

  if (!result.ok) {
    failCount++;
    nextCheckDelay = Math.min(10 * 60 * 1000 * Math.pow(2, failCount - 1), 60 * 60 * 1000);
  } else {
    failCount = 0;
    nextCheckDelay = 20 * 60 * 1000;
  }

  let recommendation = '';
  if (!result.ok && otherResult.ok) recommendation = other;
  else if (result.ok && otherResult.ok) recommendation = otherResult.ms < result.ms / 2 ? other : '';

  lastResult = {
    current: cur,
    result,
    other: { source: other, ...otherResult },
    recommendation,
    failCount,
    nextCheckDelay: Math.round(nextCheckDelay / 1000 / 60), // 分钟
    at: Date.now(),
  };
  return lastResult;
}

// 启动后延迟探测一次，失败不影响启动
setTimeout(() => { checkAndAutoSwitch().catch(() => {}); }, 6000);

function scheduleNext() {
  setTimeout(() => {
    checkAndAutoSwitch().catch(() => {}).finally(scheduleNext);
  }, nextCheckDelay);
}
scheduleNext();

module.exports = { checkSource, checkAndAutoSwitch, SOURCES, getLast: () => lastResult };
