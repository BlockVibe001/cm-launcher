// Mod 体检：扫描 mods 目录，读 jar 内的元数据，找出重复模组、缺失前置、加载器不匹配、损坏文件
// 只用内置 zipread（不引入第三方依赖）
const fs = require('fs');
const path = require('path');
const { openZip } = require('../util/zipread');

// 不属于「Mod」的内置 id：这些依赖由游戏/加载器自己提供
const BUILTIN = new Set([
  'minecraft', 'java', 'fabricloader', 'fabric-loader', 'fabric', 'forge', 'neoforge',
  'quilt_loader', 'quilt_base', 'quilted', 'quilt_standard', 'liteloader', 'rift',
  'minecraftforge', 'neooforge',
]);

function decode(buf) {
  return Buffer.from(buf).toString('utf8');
}

/** 从 jar 里读第一个存在的文本文件 */
function readText(zip, names) {
  for (const n of names) {
    if (zip.names.includes(n)) {
      try { return decode(zip.read(n)); } catch { /* 换下一个候选 */ }
    }
  }
  return null;
}

/** 极简 TOML 取值：够读 mods.toml 的 modId / version / displayName / 依赖块 */
function parseToml(text) {
  const mods = [];
  const deps = [];
  let cur = null;         // 当前 [[mods]] 项
  let curDep = null;      // 当前 [[dependencies.x]] 项
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const header = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (header) {
      const name = header[1].trim();
      if (name === 'mods') { cur = {}; mods.push(cur); curDep = null; }
      else if (name.startsWith('dependencies.')) { curDep = {}; deps.push(curDep); cur = null; }
      else { cur = null; curDep = null; }
      continue;
    }
    const kv = /^(\w+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    let val = kv[2].trim().replace(/^"(.*)"$/, '$1');
    if (cur) cur[key] = val;
    if (curDep) curDep[key] = val;
  }
  return { mods, deps };
}

/** 从 jar 提取模组身份与依赖 */
function readModMeta(jarPath) {
  const zip = openZip(jarPath);
  const out = { ids: [], deps: {}, loader: '', names: [] };

  const fabric = readText(zip, ['fabric.mod.json']);
  if (fabric) {
    try {
      const j = JSON.parse(fabric);
      if (j.id) out.ids.push(String(j.id));
      if (j.name) out.names.push(String(j.name));
      out.loader = 'fabric';
      const d = j.depends || {};
      for (const k of Object.keys(d)) out.deps[k] = String(d[k] || '*');
    } catch { /* 元数据坏了按损坏处理 */ }
  }

  const quilt = readText(zip, ['quilt.mod.json']);
  if (quilt) {
    try {
      const j = JSON.parse(quilt);
      const qid = (j.quilt_loader && j.quilt_loader.id) || j.id;
      if (qid) out.ids.push(String(qid));
      if (j.quilt_loader && j.quilt_loader.metadata && j.quilt_loader.metadata.name) {
        out.names.push(String(j.quilt_loader.metadata.name));
      }
      out.loader = out.loader || 'quilt';
      const d = (j.quilt_loader && j.quilt_loader.depends) || [];
      (Array.isArray(d) ? d : []).forEach((it) => {
        if (it && it.id) out.deps[String(it.id)] = String(it.version || '*');
      });
    } catch { /* 同上 */ }
  }

  const toml = readText(zip, ['META-INF/mods.toml', 'META-INF/neoforge.mods.toml']);
  if (toml) {
    try {
      const t = parseToml(toml);
      t.mods.forEach((m) => {
        if (m.modId) out.ids.push(String(m.modId));
        if (m.displayName) out.names.push(String(m.displayName));
      });
      out.loader = out.loader || 'forge';
      t.deps.forEach((d) => {
        if (d.modId && d.mandatory !== 'false') out.deps[String(d.modId)] = String(d.versionRange || '*');
      });
    } catch { /* 同上 */ }
  }

  // 老式 Forge（1.12 及以前）：mcmod.info 里是数组
  const info = readText(zip, ['mcmod.info']);
  if (info && !out.ids.length) {
    try {
      const j = JSON.parse(info);
      const arr = Array.isArray(j) ? j : (j.modList || []);
      arr.forEach((m) => {
        if (m && m.modid) out.ids.push(String(m.modid));
        if (m && m.name) out.names.push(String(m.name));
      });
      out.loader = out.loader || 'forge';
    } catch { /* 同上 */ }
  }

  // 只有 jar 才可能带元数据；非 jar 的 .zip 资源包不参与体检
  return out;
}

/** 判断实例加载器与 jar 声明的加载器是否打架 */
function loaderConflict(instanceLoader, jarLoader) {
  const inst = String(instanceLoader || 'vanilla');
  if (inst === 'vanilla' || inst === '') return '';
  if (!jarLoader) return '';
  if (inst === 'fabric' && jarLoader === 'forge') return '这个 jar 是 Forge 模组，当前实例是 Fabric';
  if (inst === 'quilt' && jarLoader === 'forge') return '这个 jar 是 Forge 模组，当前实例是 Quilt';
  if ((inst === 'forge' || inst === 'neoforge') && (jarLoader === 'fabric' || jarLoader === 'quilt')) {
    return '这个 jar 是 Fabric/Quilt 模组，当前实例是 Forge 系';
  }
  return '';
}

/**
 * @param {string} gameDir 游戏目录
 * @param {string} [instanceLoader] 实例加载器（vanilla / fabric / forge / neoforge / quilt）
 */
function scan(gameDir, instanceLoader) {
  const modsDir = path.join(gameDir, 'mods');
  if (!fs.existsSync(modsDir)) {
    return { ok: true, empty: true, total: 0, enabled: 0, issues: [], summary: { duplicate: 0, missingDep: 0, loaderMismatch: 0, broken: 0 } };
  }

  const files = fs.readdirSync(modsDir, { withFileTypes: true })
    .filter((d) => d.isFile() && /\.(jar|zip)(\.disabled)?$/i.test(d.name))
    .map((d) => d.name)
    .sort();

  const mods = [];
  for (const fileName of files) {
    const full = path.join(modsDir, fileName);
    const enabled = !/\.disabled$/i.test(fileName);
    // .zip 一般是资源包误放进 mods，不当模组解析，只提示
    const isJar = /\.jar(\.disabled)?$/i.test(fileName);
    const item = {
      fileName, enabled, ids: [], names: [], loader: '', deps: {}, size: 0, broken: false, note: '',
    };
    try {
      item.size = fs.statSync(full).size;
    } catch { /* 文件被占用时忽略大小 */ }
    if (!isJar) {
      item.note = '这是 .zip，不是 Mod（可能是资源包放错目录）';
      mods.push(item);
      continue;
    }
    try {
      const meta = readModMeta(full);
      item.ids = meta.ids;
      item.names = meta.names;
      item.loader = meta.loader;
      item.deps = meta.deps;
      if (!meta.ids.length) {
        item.broken = true;
        item.note = '读不到模组信息（可能不是 Mod，或 jar 已损坏）';
      }
    } catch (e) {
      item.broken = true;
      item.note = '无法打开 jar：' + (e.message || '未知错误');
    }
    mods.push(item);
  }

  // 已启用的模组 id 集合
  const installedIds = new Set();
  mods.forEach((m) => {
    if (m.enabled) m.ids.forEach((id) => installedIds.add(String(id).toLowerCase()));
  });

  const issues = [];
  const byId = new Map();
  mods.forEach((m) => {
    m.ids.forEach((id) => {
      const key = String(id).toLowerCase();
      if (!byId.has(key)) byId.set(key, []);
      byId.get(key).push(m);
    });
  });

  // 1) 重复模组：同一个 id 有多份（含 .disabled 的重复副本也算隐患）
  byId.forEach((list, id) => {
    if (list.length < 2) return;
    const actives = list.filter((m) => m.enabled);
    const level = actives.length > 1 ? 'error' : 'warn';
    issues.push({
      kind: 'duplicate',
      level,
      title: `重复模组：${id}`,
      detail: actives.length > 1
        ? `有 ${actives.length} 个启用的 jar 都是同一个模组，游戏会只加载其中一个，另一个可能引发崩溃`
        : '有两份同名模组，其中一份已禁用',
      files: list.map((m) => m.fileName),
      activeFiles: actives.map((m) => m.fileName),
    });
  });

  // 2) 缺失前置
  const reported = new Set();
  mods.forEach((m) => {
    if (!m.enabled) return;
    Object.keys(m.deps || {}).forEach((dep) => {
      const id = String(dep).toLowerCase();
      if (BUILTIN.has(id)) return;
      if (installedIds.has(id)) return;
      const key = `${m.fileName}::${id}`;
      if (reported.has(key)) return;
      reported.add(key);
      issues.push({
        kind: 'missingDep',
        level: 'error',
        title: `缺少前置：${dep}`,
        detail: `「${m.names[0] || m.fileName}」需要 ${dep}，但 mods 里没有对应的 jar`,
        files: [m.fileName],
      });
    });
  });

  // 3) 加载器不匹配
  mods.forEach((m) => {
    if (!m.enabled) return;
    const why = loaderConflict(instanceLoader, m.loader);
    if (why) {
      issues.push({ kind: 'loaderMismatch', level: 'warn', title: '加载器不匹配', detail: `${m.fileName}：${why}`, files: [m.fileName] });
    }
  });

  // 4) 损坏 / 不是 Mod
  mods.forEach((m) => {
    if (!m.broken && !m.note) return;
    issues.push({
      kind: m.broken ? 'broken' : 'strayZip',
      level: m.broken ? 'warn' : 'info',
      title: m.broken ? '无法识别的 jar' : '放错目录的压缩包',
      detail: `${m.fileName}：${m.note}`,
      files: [m.fileName],
    });
  });

  const summary = {
    duplicate: issues.filter((i) => i.kind === 'duplicate').length,
    missingDep: issues.filter((i) => i.kind === 'missingDep').length,
    loaderMismatch: issues.filter((i) => i.kind === 'loaderMismatch').length,
    broken: issues.filter((i) => i.kind === 'broken').length,
  };

  return {
    ok: true,
    total: mods.length,
    enabled: mods.filter((m) => m.enabled).length,
    loader: instanceLoader || 'vanilla',
    issues,
    summary,
    mods: mods.map((m) => ({
      fileName: m.fileName, enabled: m.enabled, ids: m.ids,
      name: m.names[0] || '', loader: m.loader, size: m.size, note: m.note || '',
    })),
  };
}

module.exports = { scan };
