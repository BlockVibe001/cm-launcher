const config = require('../config');

// 每一类文件都可以单独选源：versions 版本清单、libraries 依赖库、assets 资源文件。
// 每组三种取值：bmcl / official / auto（按最近一次测速结果自动挑）。
// 老配置只有一个 mirror 开关（bmcl / official），这里做兼容：没单独设过就跟随它。
const GROUPS = {
  versions: [
    ['https://launchermeta.mojang.com', 'https://bmclapi2.bangbang93.com'],
    ['https://piston-meta.mojang.com', 'https://bmclapi2.bangbang93.com'],
    ['https://piston-data.mojang.com', 'https://bmclapi2.bangbang93.com'],
    ['https://launcher.mojang.com', 'https://bmclapi2.bangbang93.com'],
  ],
  libraries: [
    ['https://libraries.minecraft.net', 'https://bmclapi2.bangbang93.com/maven'],
  ],
  assets: [
    ['https://resources.download.minecraft.net', 'https://bmclapi2.bangbang93.com/assets'],
  ],
};

// 「自动」模式下每组的实际选择：默认全走 BMCLAPI。
// 国内多数网络直连官方源连 TLS 都建不起来，默认值不需要赌。
const autoPick = { versions: 'bmcl', libraries: 'bmcl', assets: 'bmcl' };
let autoAt = 0;

function groupOf(url) {
  for (const [g, rules] of Object.entries(GROUPS)) {
    if (rules.some(([from]) => url.startsWith(from))) return g;
  }
  return '';
}

/*
 * 官方源健康度（只在当前进程内记，不改用户设置）。
 * 国内网络下官方 resources/libraries 经常单文件能连、批量下载却接连超时；
 * 同一分类累计 2 个网络失败后，后续文件直接走 BMCL。
 */
const sourceFailures = { versions: 0, libraries: 0, assets: 0 };
const SWITCH_AFTER_FAILURES = 2;

function isOfficialUrl(group, url) {
  return GROUPS[group].some(([from]) => url.startsWith(from));
}

/** 记录一次官方源网络失败；达到阈值后该分类本进程内自动改走 BMCL。 */
function recordSourceFailure(url) {
  const group = groupOf(url);
  if (!group || !isOfficialUrl(group, url)) return false;
  sourceFailures[group] += 1;
  return sourceFailures[group] >= SWITCH_AFTER_FAILURES;
}

function resetSourceHealth(group) {
  if (group && sourceFailures[group] != null) sourceFailures[group] = 0;
  else Object.keys(sourceFailures).forEach((g) => { sourceFailures[g] = 0; });
}

/** 用户为某一组设置的值（bmcl / official / auto） */
function configuredSource(group) {
  const mirrors = config.get('mirrors');
  const v = mirrors && typeof mirrors === 'object' ? mirrors[group] : '';
  if (v === 'bmcl' || v === 'official' || v === 'auto') return v;
  return config.get('mirror') === 'official' ? 'official' : 'bmcl';
}

/** 该分类实际走哪个源：official / bmcl；auto 用最近一次测速结论 */
function sourceOf(group) {
  const v = configuredSource(group);
  if (v === 'auto') return autoPick[group] || 'bmcl';
  return v;
}

function mirrorUrl(url) {
  const group = groupOf(url);
  if (!group) return url;
  // 本批次官方源连续失败后自动降级，别让每个文件都再等一次超时
  if (sourceFailures[group] >= SWITCH_AFTER_FAILURES) {
    for (const [from, to] of GROUPS[group]) {
      if (url.startsWith(from)) return to + url.slice(from.length);
    }
  }
  if (sourceOf(group) !== 'bmcl') return url;
  for (const [from, to] of GROUPS[group]) {
    if (url.startsWith(from)) return to + url.slice(from.length);
  }
  return url;
}

/**
 * 官方源失败时的备用地址（总是转 BMCLAPI，不受用户当前选源影响）。
 * 只对已知官方前缀生效；已经是 BMCL 的地址返回空串，避免来回打转。
 */
function fallbackUrl(url) {
  const group = groupOf(url);
  if (!group) return '';
  for (const [from, to] of GROUPS[group]) {
    if (url.startsWith(from) && url !== to) return to + url.slice(from.length);
  }
  return '';
}

/* ---------------- 源测速 ----------------
 * 只看「清单能不能打开」会误判：官方清单在国内经常 600ms 就回，但真正的
 * 资源/库下载被墙（实测 TLS 直接重置）。所以两项都测：
 *   1) meta   版本清单（小 JSON）
 *   2) sample 真实文件下载（固定路径的 Gson，取前 384KB 算速度）
 * 推荐依据是 sample 的结果，而不是清单的延迟。
 */
const PROBES = {
  official: {
    meta: 'https://launchermeta.mojang.com/mc/game/version_manifest_v2.json',
    sample: 'https://libraries.minecraft.net/com/google/code/gson/gson/2.10.1/gson-2.10.1.jar',
  },
  bmcl: {
    meta: 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json',
    sample: 'https://bmclapi2.bangbang93.com/maven/com/google/code/gson/gson/2.10.1/gson-2.10.1.jar',
  },
};

async function timeOne(url, timeoutMs = 8000) {
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { Range: 'bytes=0-1023', 'User-Agent': 'CM-Launcher/1.0' } });
    try { await res.arrayBuffer(); } catch { /* 读断也算连通 */ }
    return { ok: res.ok || res.status === 206, ms: Date.now() - t0, status: res.status };
  } catch (e) {
    return { ok: false, ms: -1, error: e.name === 'AbortError' ? '超时' : (e.message || '连接失败') };
  } finally {
    clearTimeout(timer);
  }
}

/** 真实下载一小段，返回 KB/s（0 = 失败） */
async function speedOne(url, timeoutMs = 9000) {
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      headers: { Range: 'bytes=0-393215', 'User-Agent': 'CM-Launcher/1.0' },
    });
    if (!res.ok && res.status !== 206) return { ok: false, ms: -1, kbps: 0, error: `HTTP ${res.status}` };
    let bytes = 0;
    for await (const chunk of res.body) bytes += chunk.length;
    const ms = Math.max(1, Date.now() - t0);
    return { ok: bytes > 0, ms, kbps: Math.round(bytes / 1024 / (ms / 1000)), bytes };
  } catch (e) {
    return { ok: false, ms: -1, kbps: 0, error: e.name === 'AbortError' ? '超时' : (e.message || '连接失败') };
  } finally {
    clearTimeout(timer);
  }
}

/** 同时测两个源的清单与真实下载，返回每项结果与推荐 */
async function probe() {
  const keys = ['official', 'bmcl'];
  const [metas, samples] = await Promise.all([
    Promise.all(keys.map((k) => timeOne(PROBES[k].meta))),
    Promise.all(keys.map((k) => speedOne(PROBES[k].sample))),
  ]);
  const out = { at: Date.now() };
  keys.forEach((k, i) => {
    out[k] = { ...metas[i], sample: samples[i], speed: samples[i].kbps };
  });

  const off = out.official;
  const bm = out.bmcl;
  let recommend = '';
  if (bm.sample.ok && !off.sample.ok) recommend = 'bmcl';
  else if (off.sample.ok && !bm.sample.ok) recommend = 'official';
  else if (bm.sample.ok && off.sample.ok) {
    recommend = off.sample.kbps > bm.sample.kbps * 1.5 ? 'official' : 'bmcl';
  }
  out.recommend = recommend;

  // 「自动」按真实下载速度落定：某边下载不通就选另一边
  for (const g of Object.keys(autoPick)) {
    if (recommend === 'official' || recommend === 'bmcl') autoPick[g] = recommend;
  }
  autoAt = out.at;
  out.auto = { ...autoPick, at: autoAt };
  return out;
}

/** 当前每组的「设置值」（含 auto），设置页回显用 */
function configuredSources() {
  return {
    versions: configuredSource('versions'),
    libraries: configuredSource('libraries'),
    assets: configuredSource('assets'),
  };
}

/** 当前每组「实际在用」哪个源 */
function currentSources() {
  return { versions: sourceOf('versions'), libraries: sourceOf('libraries'), assets: sourceOf('assets') };
}

function setSource(group, source) {
  if (!GROUPS[group]) throw new Error('未知的文件分类');
  const src = source === 'auto' ? 'auto' : (source === 'official' ? 'official' : 'bmcl');
  const mirrors = Object.assign({}, config.get('mirrors') || {});
  mirrors[group] = src;
  config.set('mirrors', mirrors);
  // 顺手把旧的总开关对齐，避免两套配置打架
  config.set('mirror', src === 'official' ? 'official' : 'bmcl');
  resetSourceHealth(group);
  // 选「自动」时立刻测一次，让下一次下载就有结论
  if (src === 'auto') probe().catch(() => {});
  return configuredSources();
}

module.exports = {
  mirrorUrl, fallbackUrl, probe, currentSources, configuredSources, setSource, GROUPS,
  recordSourceFailure, resetSourceHealth,
};
