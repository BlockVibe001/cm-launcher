/**
 * 好友分享：把实例配置 + 模组清单打包成「分享码 / 分享文件」，对方导入时
 * 新建一个实例（绝不覆盖同名），并把 Modrinth 来源的模组按版本自动补上。
 *
 * 不依赖服务器：
 * - 短码 NEB1-XXXX-XXXX-XXXX 只是内容的 sha256 前 12 位，用于核对内容是否完整；
 * - 可粘贴码 NEB1-P-... 是完整内容的 deflate 压缩 + base64url，短到能直接发聊天框；
 * - 内容太长时引导对方导出文件，文件里同样带短码。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const config = require('./config');
const instances = require('./minecraft/instances');

const SCHEMA = 1;
const KIND = 'nebula-share';
const APP = 'nebula-launcher';
const MAX_TEXT = 256 * 1024;      // 分享文本上限 256 KB
const MAX_MODS = 500;             // 单个分享包最多 500 个模组
const MAX_NAME = 80;              // 实例名上限
const PASTE_MAX = 2000;           // 超过这个长度就不再提供可粘贴码
const PASTE_PREFIX = 'NEB1-P-';

const MR_OFFICIAL = 'https://api.modrinth.com/v2';
const MR_MCIM = 'https://mod.mcimirror.top/modrinth/v2';
const UA = 'Nebula-Launcher (https://github.com/cm)';

const LOADERS = ['vanilla', 'fabric', 'quilt', 'forge', 'neoforge'];

let hooks = {};

function init(h) {
  hooks = h || {};
}

// ---------------- 通用 ----------------
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function shortCode(canonical) {
  const h = sha256Text(canonical).slice(0, 12).toUpperCase();
  return `NEB1-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}`;
}

function b64urlEncode(buf) {
  return Buffer.from(buf).toString('base64url');
}

function b64urlDecode(text) {
  return Buffer.from(text, 'base64url');
}

function fmtSize(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function fail(error, step) {
  return { ok: false, error, step: step || '' };
}

function sanitizeFileName(name) {
  return String(name || '实例').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '实例';
}

/** 分享内容规范化：只保留约定字段，字段顺序固定，短码才稳定 */
function normalize(share) {
  const inst = share.instance || {};
  return {
    schema: SCHEMA,
    kind: KIND,
    app: APP,
    createdAt: Number(share.createdAt) || Date.now(),
    instance: {
      name: inst.name,
      versionId: inst.versionId,
      modLoader: inst.modLoader,
      loaderVersion: inst.loaderVersion,
      memory: inst.memory === null || inst.memory === undefined ? null : Number(inst.memory),
      jvmArgs: inst.jvmArgs,
      icon: inst.icon,
    },
    mods: (share.mods || []).map((m) => ({
      name: m.name,
      size: Number(m.size) || 0,
      sha256: m.sha256 || '',
      enabled: m.enabled !== false,
      source: m.source && m.source.platform === 'modrinth'
        ? {
          platform: 'modrinth',
          projectId: String(m.source.projectId || ''),
          versionId: String(m.source.versionId || ''),
        }
        : null,
    })),
  };
}

function canonicalOf(share) {
  return stableStringify(normalize(share));
}

// ---------------- 校验 ----------------
function isSafeFileName(name) {
  return !!name && name.length <= 200
    && name !== '.' && name !== '..'
    && !/[\\/]/.test(name)
    && !name.includes('\0');
}

/**
 * 校验反序列化后的分享对象。
 * 所有失败都带明确原因，避免界面上出现「导入失败」这种没信息量的提示。
 */
function validate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('分享内容不是一个对象，可能复制到了错误的内容', 'format');
  }
  if (raw.app && raw.app !== APP) {
    return fail('这不是星云启动器的好友分享包', 'format');
  }
  if (raw.kind !== KIND) {
    return fail('分享包类型不正确（缺少 nebula-share 标记），可能不是实例分享内容', 'format');
  }
  if (Number(raw.schema) > SCHEMA) {
    return fail('分享包来自更新版本的启动器，请先升级后再导入', 'schema');
  }
  if (Number(raw.schema) !== SCHEMA) {
    return fail(`分享包格式版本 ${raw.schema || '未知'} 不受支持`, 'schema');
  }

  const inst = raw.instance;
  if (!inst || typeof inst !== 'object' || Array.isArray(inst)) {
    return fail('分享包里没有实例信息', 'instance');
  }
  const name = String(inst.name || '').trim();
  if (!name) return fail('分享包里的实例名称为空', 'instance');
  if (name.length > MAX_NAME) {
    return fail(`实例名称超过 ${MAX_NAME} 个字符，无法导入`, 'instance');
  }
  const versionId = String(inst.versionId || '').trim();
  if (!versionId) return fail('分享包里的实例没有指定游戏版本', 'instance');
  if (versionId.length > 64 || !/^[0-9A-Za-z._-]+$/.test(versionId)) {
    return fail(`游戏版本号「${versionId.slice(0, 40)}」不合法`, 'instance');
  }
  const modLoader = String(inst.modLoader || 'vanilla');
  if (!LOADERS.includes(modLoader)) {
    return fail(`分享包里的 Mod 加载器「${modLoader.slice(0, 20)}」无法识别`, 'instance');
  }
  const loaderVersion = String(inst.loaderVersion || '').trim();
  if (loaderVersion.length > 64) return fail('加载器版本号过长，分享包可能已损坏', 'instance');

  let memory = inst.memory;
  if (memory === null || memory === undefined) memory = null;
  else {
    memory = Number(memory);
    if (!Number.isFinite(memory) || memory < 256 || memory > 131072) {
      return fail('分享包里的内存设置不在合理范围（256–131072 MB）', 'instance');
    }
  }
  const jvmArgs = String(inst.jvmArgs || '');
  if (jvmArgs.length > 4096) return fail('JVM 参数过长（上限 4096 字符）', 'instance');
  const icon = String(inst.icon || '⛏').slice(0, 8);

  const mods = raw.mods;
  if (mods !== undefined && !Array.isArray(mods)) {
    return fail('分享包里的模组清单格式不正确', 'mods');
  }
  const list = mods || [];
  if (list.length > MAX_MODS) {
    return fail(`模组数量 ${list.length} 个，超过上限 ${MAX_MODS} 个`, 'mods');
  }
  const used = new Set();
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    const label = `第 ${i + 1} 个模组`;
    if (!m || typeof m !== 'object') return fail(`${label}的数据格式不正确`, 'mods');
    const fileName = String(m.name || '');
    if (!fileName) return fail(`${label}没有文件名`, 'mods');
    if (!isSafeFileName(fileName)) {
      return fail(`${label}的文件名「${fileName.slice(0, 40)}」不合法`, 'mods');
    }
    if (!/\.jar$/i.test(fileName)) {
      return fail(`${label}「${fileName.slice(0, 60)}」不是 .jar 模组文件`, 'mods');
    }
    if (!Number.isFinite(Number(m.size)) || Number(m.size) < 0) {
      return fail(`${label}「${fileName}」的文件大小不合法`, 'mods');
    }
    const sha = String(m.sha256 || '');
    if (sha && !/^[0-9a-f]{64}$/i.test(sha)) {
      return fail(`${label}「${fileName}」的校验值格式不正确`, 'mods');
    }
    const source = m.source;
    if (source && (typeof source !== 'object' || source.platform !== 'modrinth')) {
      // 未知来源按「需要手动安装」处理，而不是直接拒绝整个分享包
      m.source = null;
    } else if (source) {
      if (!source.projectId || !source.versionId) {
        m.source = null;
      }
    }
    const key = fileName.toLowerCase();
    if (used.has(key)) return fail(`模组清单里有重复文件「${fileName}」`, 'mods');
    used.add(key);
  }

  const share = normalize({
    ...raw,
    instance: {
      name,
      versionId,
      modLoader,
      loaderVersion,
      memory,
      jvmArgs,
      icon,
    },
    mods: list.map((m) => ({
      name: String(m.name),
      size: Number(m.size) || 0,
      sha256: String(m.sha256 || ''),
      enabled: m.enabled !== false,
      source: m.source && m.source.platform === 'modrinth' ? m.source : null,
    })),
  });

  // 文件里带短码时核对一次，能发现复制不完整 / 被改过的内容
  if (raw.code) {
    const expect = shortCode(canonicalOf(share));
    if (String(raw.code).toUpperCase() !== expect) {
      return fail('短码校验不一致：分享内容不完整或已被修改，请让对方重新生成', 'checksum');
    }
  }

  return { ok: true, share };
}

// ---------------- Modrinth 来源识别 ----------------
function mrBases() {
  return config.get('mirror') === 'bmcl' ? [MR_MCIM, MR_OFFICIAL] : [MR_OFFICIAL, MR_MCIM];
}

async function lookupHashes(hashes) {
  if (hooks.lookupHashes) return hooks.lookupHashes(hashes);
  if (!hashes.length) return {};
  let lastErr;
  for (const base of mrBases()) {
    try {
      const opts = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Accept: 'application/json' },
        body: JSON.stringify({ hashes, algorithm: 'sha512' }),
      };
      if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
        opts.signal = AbortSignal.timeout(15000);
      }
      const res = await fetch(`${base}/version_files`, opts);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return data && typeof data === 'object' ? data : {};
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`Modrinth 来源识别失败：${lastErr && lastErr.message}`);
}

function hashFile(file, algo) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(algo);
    const rs = fs.createReadStream(file);
    rs.on('data', (d) => h.update(d));
    rs.on('error', reject);
    rs.on('end', () => resolve(h.digest('hex')));
  });
}

// ---------------- 导出 ----------------
async function buildShare(instanceId) {
  try {
    const inst = instances.getInstance(instanceId);
    if (!inst) return fail('找不到要分享的实例，可能已经被删除', 'instance');
    if (!inst.versionId) {
      return fail('这个实例还没有选择游戏版本，无法生成分享包。请先在实例设置里选好版本', 'instance');
    }

    const gameDir = inst.gameDir || config.get('gameDir');
    const modsDir = path.join(gameDir || '', 'mods');
    let names = [];
    if (gameDir && fs.existsSync(modsDir)) {
      try {
        names = fs.readdirSync(modsDir).filter((n) => /\.jar(\.disabled)?$/i.test(n));
      } catch (e) {
        return fail('读取模组目录失败：' + e.message, 'mods');
      }
    }
    names.sort((a, b) => a.localeCompare(b));

    // 用 sha512 批量问 Modrinth 这些文件来自哪个项目，能识别就记下来源
    const files = [];
    const byHash = {};
    for (const fileName of names) {
      const full = path.join(modsDir, fileName);
      try {
        const stat = fs.statSync(full);
        if (!stat.isFile()) continue;
        // eslint-disable-next-line no-await-in-loop
        const hash512 = await hashFile(full, 'sha512');
        // eslint-disable-next-line no-await-in-loop
        const hash256 = await hashFile(full, 'sha256');
        files.push({ fileName, size: stat.size, sha256: hash256 });
        byHash[hash512] = { fileName, sha256: hash256 };
      } catch {
        // 单个文件读不了就跳过，不阻断整个分享包
      }
    }

    let resolved = {};
    let lookupError = '';
    if (files.length) {
      try {
        resolved = await lookupHashes(Object.keys(byHash));
      } catch (e) {
        lookupError = e.message;
      }
    }

    const mods = files.map((f) => {
      const sha512 = Object.keys(byHash).find((h) => byHash[h].fileName === f.fileName);
      const v = sha512 ? resolved[sha512] : null;
      const enabled = !/\.disabled$/i.test(f.fileName);
      return {
        name: f.fileName.replace(/\.disabled$/i, ''),
        size: f.size,
        sha256: f.sha256,
        enabled,
        source: v && v.id
          ? { platform: 'modrinth', projectId: v.project_id || '', versionId: v.id }
          : null,
      };
    });

    const share = normalize({
      schema: SCHEMA,
      kind: KIND,
      app: APP,
      createdAt: Date.now(),
      instance: {
        name: inst.name || '未命名实例',
        versionId: inst.versionId,
        modLoader: inst.modLoader || 'vanilla',
        loaderVersion: inst.loaderVersion || '',
        memory: inst.memory === undefined ? null : inst.memory,
        jvmArgs: inst.jvmArgs || '',
        icon: inst.icon || '⛏',
      },
      mods,
    });

    const canonical = canonicalOf(share);
    const code = shortCode(canonical);
    const text = JSON.stringify({ ...share, code }, null, 2);
    let pasteCode = '';
    try {
      const packed = b64urlEncode(zlib.deflateRawSync(Buffer.from(canonical, 'utf8'), { level: 9 }));
      const candidate = PASTE_PREFIX + packed;
      if (candidate.length <= PASTE_MAX) pasteCode = candidate;
    } catch {
      pasteCode = '';
    }

    return {
      ok: true,
      code,
      text,
      pasteCode,
      filename: `${sanitizeFileName(share.instance.name)}.nebula-share.json`,
      mods: mods.length,
      auto: mods.filter((m) => m.source).length,
      manual: mods.filter((m) => !m.source).length,
      totalSize: mods.reduce((n, m) => n + m.size, 0),
      lookupWarning: lookupError
        ? `无法连接 Modrinth 识别模组来源（${lookupError}）。本次导出的模组都会标记为需要手动安装。`
        : '',
    };
  } catch (e) {
    return fail('生成分享包失败：' + e.message, 'export');
  }
}

// ---------------- 解析 ----------------
function decode(textInput) {
  try {
    let text = String(textInput || '').replace(/^\uFEFF/, '').trim();
    if (!text) return fail('请先粘贴分享内容，或选择一个分享文件', 'input');
    if (text.length > MAX_TEXT) {
      return fail(`分享内容约 ${fmtSize(text.length)}，超过 ${fmtSize(MAX_TEXT)} 上限`, 'size');
    }

    if (/^NEB1-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/i.test(text)) {
      return fail('短码只用于校验内容是否一致，不能单独导入。请同时提供分享文件或 NEB1-P- 开头的可粘贴码', 'shortcode');
    }

    let jsonText = text;
    if (text.startsWith(PASTE_PREFIX)) {
      const body = text.slice(PASTE_PREFIX.length).replace(/\s+/g, '');
      if (!body) return fail('可粘贴码缺少内容，可能没有复制完整', 'decode');
      try {
        jsonText = zlib.inflateRawSync(b64urlDecode(body), { maxOutputLength: MAX_TEXT }).toString('utf8');
      } catch {
        return fail('可粘贴码无法解压，可能没有复制完整或内容已被改动', 'decode');
      }
    }

    let raw;
    try {
      raw = JSON.parse(jsonText);
    } catch (e) {
      return fail(`分享内容不是有效的 JSON（${e.message}）。请确认复制了完整内容，或改选分享文件`, 'decode');
    }

    const checked = validate(raw);
    if (!checked.ok) return checked;
    const { share } = checked;

    const all = config.get('instances') || {};
    const sameName = Object.values(all).some((x) => x && x.name === share.instance.name);
    const suggestedName = uniqueName(share.instance.name, all);
    const gameDir = config.get('gameDir');
    const installed = !!gameDir
      && fs.existsSync(path.join(gameDir, 'versions', share.instance.versionId, `${share.instance.versionId}.jar`));

    const manual = share.mods.filter((m) => !m.source);
    return {
      ok: true,
      share,
      preview: {
        name: share.instance.name,
        suggestedName,
        nameConflict: sameName,
        versionId: share.instance.versionId,
        modLoader: share.instance.modLoader,
        loaderVersion: share.instance.loaderVersion,
        memory: share.instance.memory,
        jvmArgs: share.instance.jvmArgs,
        icon: share.instance.icon,
        mods: share.mods.map((m) => ({
          name: m.name,
          size: m.size,
          enabled: m.enabled,
          auto: !!m.source,
        })),
        modCount: share.mods.length,
        autoCount: share.mods.length - manual.length,
        manualCount: manual.length,
        totalSize: share.mods.reduce((n, m) => n + m.size, 0),
        installed,
        code: shortCode(canonicalOf(share)),
      },
    };
  } catch (e) {
    return fail('解析分享内容失败：' + e.message, 'decode');
  }
}

// ---------------- 导入 ----------------
function uniqueName(base, all) {
  const names = new Set(Object.values(all || {}).map((x) => x && x.name).filter(Boolean));
  const trimmed = String(base || '实例').slice(0, MAX_NAME - 8);
  if (!names.has(trimmed)) return trimmed;
  let n = 2;
  let candidate = `${trimmed} (2)`;
  while (names.has(candidate)) candidate = `${trimmed} (${++n})`;
  return candidate;
}

function uniqueId(all) {
  let id = `inst_${Date.now().toString(36)}`;
  while (all[id]) id += 'x';
  return id;
}

function isCompatible(version, mcVersion, modLoader) {
  const games = Array.isArray(version.gameVersions) ? version.gameVersions : [];
  if (mcVersion && games.length && !games.includes(mcVersion)) return false;
  if (modLoader && modLoader !== 'vanilla') {
    const loaders = Array.isArray(version.loaders) ? version.loaders : [];
    if (loaders.length && !loaders.includes(modLoader)) return false;
    if (loaders.length && loaders.includes('forge') && modLoader === 'neoforge') return false;
  }
  return true;
}

async function importShare(shareInput) {
  try {
    let share = shareInput;
    if (typeof share === 'string') {
      const decoded = decode(share);
      if (!decoded.ok) return decoded;
      share = decoded.share;
    }
    const checked = validate(share);
    if (!checked.ok) return checked;
    share = checked.share;

    const all = config.get('instances') || {};
    const id = uniqueId(all);
    const name = uniqueName(share.instance.name, all);

    // 先落实例：即使后面模组下载失败，玩家也能看到实例和「需要手动处理」的清单
    instances.saveInstance(id, {
      name,
      versionId: share.instance.versionId,
      gameDir: '',
      modLoader: share.instance.modLoader,
      loaderVersion: share.instance.loaderVersion,
      javaPath: '',
      memory: share.instance.memory,
      jvmArgs: share.instance.jvmArgs,
      icon: share.instance.icon || '⛏',
      group: '',
    });
    config.set('selectedInstance', id);

    const gameDir = config.get('gameDir');
    if (!gameDir) {
      return {
        ok: true,
        instanceId: id,
        name,
        downloaded: 0,
        skipped: 0,
        manual: share.mods.map((m) => ({ name: m.name, reason: '启动器还没有设置游戏目录，暂时无法下载模组' })),
        warnings: ['实例已创建，但游戏目录为空，请先在设置里选择游戏目录后手动安装模组'],
      };
    }
    const modsDir = path.join(gameDir, 'mods');
    fs.mkdirSync(modsDir, { recursive: true });

    const downloadedList = [];
    const skipped = [];
    const manual = [];
    const warnings = [];

    for (const m of share.mods) {
      const target = path.join(modsDir, m.name);
      const disabledTarget = `${target}.disabled`;
      if (fs.existsSync(target) || fs.existsSync(disabledTarget)) {
        skipped.push({ name: m.name, reason: '本机 mods 目录已有同名文件，保留现有文件' });
        continue;
      }
      if (!m.source) {
        manual.push({ name: m.name, reason: '不是从 Modrinth 安装的模组，启动器拿不到下载地址' });
        continue;
      }

      // eslint-disable-next-line no-await-in-loop
      let versions;
      try {
        if (!hooks.getVersions) throw new Error('启动器未接入 Modrinth 查询');
        // eslint-disable-next-line no-await-in-loop
        versions = await hooks.getVersions(m.source.projectId, share.instance.versionId, share.instance.modLoader);
      } catch (e) {
        manual.push({ name: m.name, reason: `查询 Modrinth 失败：${e.message}` });
        continue;
      }
      if (!Array.isArray(versions) || !versions.length) {
        manual.push({
          name: m.name,
          reason: `Modrinth 上没有找到与 ${share.instance.versionId} / ${share.instance.modLoader} 兼容的文件`,
        });
        continue;
      }

      const capable = versions.filter((v) => Array.isArray(v.files) && v.files.length);
      const exact = capable.find((v) => v.id === m.source.versionId);
      const fallback = exact || capable.find((v) => isCompatible(v, share.instance.versionId, share.instance.modLoader));
      if (!fallback) {
        manual.push({
          name: m.name,
          reason: `Modrinth 上该模组没有 ${share.instance.versionId} / ${share.instance.modLoader} 的兼容版本`,
        });
        continue;
      }
      if (!exact) {
        warnings.push(`「${m.name}」的原版本已不可用，已改用兼容的最新版本 ${fallback.versionNumber || fallback.name || fallback.id}`);
      }
      const file = (fallback.files || []).find((f) => f.primary) || (fallback.files || [])[0];

      try {
        // eslint-disable-next-line no-await-in-loop
        if (!hooks.downloadMod) throw new Error('启动器未接入模组下载');
        // eslint-disable-next-line no-await-in-loop
        const saved = await hooks.downloadMod(file, gameDir, 'mod');
        const savedPath = typeof saved === 'string' ? saved : path.join(modsDir, file.name || m.name);
        if (!m.enabled) {
          try {
            fs.renameSync(savedPath, `${savedPath}.disabled`);
          } catch (e) {
            warnings.push(`「${m.name}」已下载，但没能按分享包里的设置禁用：${e.message}`);
          }
        }
        if (exact && m.sha256) {
          try {
            // eslint-disable-next-line no-await-in-loop
            const got = await hashFile(savedPath, 'sha256');
            if (got !== m.sha256.toLowerCase()) {
              warnings.push(`「${m.name}」下载完成，但文件校验值与分享包不一致（可能是同版本文件被作者替换过）`);
            }
          } catch {}
        }
        downloadedList.push({ name: m.name, file: path.basename(savedPath) });
      } catch (e) {
        manual.push({ name: m.name, reason: `下载失败：${e.message}` });
      }
    }

    return {
      ok: true,
      instanceId: id,
      name,
      downloaded: downloadedList.length,
      skipped: skipped.length,
      manual,
      warnings,
      modsDir,
    };
  } catch (e) {
    return fail('导入实例失败：' + e.message, 'import');
  }
}

module.exports = {
  init,
  buildShare,
  decode,
  importShare,
  SCHEMA,
  MAX_TEXT,
  MAX_MODS,
};
