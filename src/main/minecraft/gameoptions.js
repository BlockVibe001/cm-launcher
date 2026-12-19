/* ============================================================
 * gameoptions.js — options.txt 图形化读写（自研，无第三方依赖）
 * 只碰白名单里的键，其余行（语言、按键绑定、其他 mod 加的键）原样保留。
 * ============================================================ */
const fs = require('fs');
const path = require('path');

/* 旧版 options.txt 用数字表示枚举（1.20.1 就是 0/1/2），这里双向翻译 */
const NUM_ENUMS = {
  graphicsMode: { 0: 'fast', 1: 'fancy', 2: 'fabulous' },
  particles: { 0: 'all', 1: 'decreased', 2: 'minimal' },
  renderClouds: { 0: 'false', 1: 'fast', 2: 'true' },
};
const QUOTED = new Set(['renderClouds']);

/** 字段表：前端按 kind 直接渲染控件，后端按同一张表做范围收敛 */
const FIELDS = [
  { key: 'graphicsMode', label: '图像品质', kind: 'seg', def: 'fancy',
    options: [['fast', '流畅'], ['fancy', '高品质'], ['fabulous', '极佳']],
    hint: '「极佳」需要较好的显卡，低配建议流畅' },
  { key: 'renderDistance', label: '渲染距离', kind: 'range', min: 2, max: 32, step: 1, def: 12, unit: ' 区块' },
  { key: 'simulationDistance', label: '模拟距离', kind: 'range', min: 5, max: 32, step: 1, def: 12, unit: ' 区块',
    hint: '影响红石与生物活动范围，调低能明显减卡' },
  { key: 'maxFps', label: '最大帧率', kind: 'range', min: 10, max: 260, step: 1, def: 120, unit: ' FPS' },
  { key: 'enableVsync', label: '垂直同步', kind: 'switch', def: true, hint: '画面撕裂时打开，竞技向可关' },
  { key: 'ao', label: '平滑光照', kind: 'switch', def: true, hint: '关掉能省一点性能' },
  { key: 'entityShadows', label: '实体阴影', kind: 'switch', def: true },
  { key: 'renderClouds', label: '云', kind: 'seg', def: 'true',
    options: [['false', '关'], ['fast', '流畅'], ['true', '精细']] },
  { key: 'particles', label: '粒子效果', kind: 'seg', def: 'all',
    options: [['minimal', '最少'], ['decreased', '减少'], ['all', '全部']] },
  { key: 'mouseSensitivity', label: '鼠标灵敏度', kind: 'range', min: 0, max: 1, step: 0.05, def: 0.5 },
  { key: 'gamma', label: '亮度', kind: 'range', min: 0, max: 1, step: 0.05, def: 0.5,
    hint: '0 最暗、1 最亮，挖矿时别调太高' },
  { key: 'guiScale', label: '界面缩放', kind: 'seg', def: '0',
    options: [['0', '自动'], ['1', '小'], ['2', '中'], ['3', '大'], ['4', '特大']] },
  { key: 'soundCategory_master', label: '主音量', kind: 'range', min: 0, max: 1, step: 0.05, def: 1 },
  { key: 'mipmapLevels', label: 'mipmap 等级', kind: 'seg', def: '4',
    options: [['0', '0'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']],
    hint: '调低可减轻远处方块的模糊' },
  { key: 'pauseOnLostFocus', label: '失焦暂停', kind: 'switch', def: true,
    hint: '双屏 / 多开时建议关掉' },
  { key: 'autoJump', label: '自动跳跃', kind: 'switch', def: false },
  { key: 'fullscreen', label: '全屏', kind: 'switch', def: false,
    hint: '和实例设置里的「全屏启动」二选一即可' },
];

const BOOL_TRUE = new Set(['true', '1']);
const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));

function optionsPath(gameDir) {
  return path.join(String(gameDir || ''), 'options.txt');
}

/** 解析成 [{key, value}] 保留原顺序与重复行；同时给出键值表 */
function parse(text) {
  const lines = text.split(/\r?\n/);
  const map = new Map();
  for (const line of lines) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    map.set(line.slice(0, i), line.slice(i + 1));
  }
  return { lines, map };
}

function unquote(raw) {
  const s = String(raw);
  return /^".*"$/.test(s) ? s.slice(1, -1) : s;
}

function typedValue(field, raw) {
  if (raw === undefined) return field.def;
  const clean = unquote(raw);
  if (field.kind === 'switch') {
    // 有的版本写 "true"，有的写 true，统一按布尔读
    return BOOL_TRUE.has(clean.toLowerCase());
  }
  if (field.kind === 'range') {
    const n = Number(clean);
    return Number.isFinite(n) ? n : field.def;
  }
  const map = NUM_ENUMS[field.key];
  if (map && /^\d+$/.test(clean) && map[clean]) return map[clean];
  return clean;
}

function clampField(field, value) {
  if (field.kind === 'switch') return value === true || value === 'true' || value === 1;
  if (field.kind === 'range') {
    let n = Number(value);
    if (!Number.isFinite(n)) n = Number(field.def);
    n = Math.min(field.max, Math.max(field.min, n));
    // 按步长吸附，避免 0.30000000004 这种值写回游戏
    if (field.step) {
      const base = Number(field.min) || 0;
      n = base + Math.round((n - base) / field.step) * field.step;
      n = Math.round(n * 1000) / 1000;
    }
    return n;
  }
  if (field.kind === 'seg') {
    const ok = (field.options || []).some(([v]) => v === String(value));
    return ok ? String(value) : String(field.def);
  }
  return String(value);
}

function serialize(field, value, numeric) {
  if (field.kind === 'switch') return value ? 'true' : 'false';
  if (field.kind === 'range') return String(Number(value));
  const map = NUM_ENUMS[field.key];
  let out = String(value);
  if (map && numeric) {
    // 老版本只认数字（1.20.1 的 graphicsMode:1），按原文件已有的写法写回去
    const code = Object.keys(map).find((k) => map[k] === out);
    if (code !== undefined) out = code;
  }
  return QUOTED.has(field.key) ? `"${out}"` : out;
}

/**
 * 读当前实例的 options.txt。
 * 文件不存在时不报错，返回 exists:false 与字段默认值，方便用户先调再让游戏生成。
 */
function read(gameDir) {
  const p = optionsPath(gameDir);
  let text = '';
  let exists = false;
  try {
    text = fs.readFileSync(p, 'utf8');
    exists = true;
  } catch { /* 没进过游戏就没有这个文件 */ }
  const { map } = parse(text);
  const values = {};
  for (const f of FIELDS) values[f.key] = typedValue(f, map.get(f.key));
  return {
    exists,
    path: p,
    fields: FIELDS,
    values,
    extraKeys: Math.max(0, map.size - FIELDS.filter((f) => map.has(f.key)).length),
  };
}

/**
 * 批量写回：只改白名单键，顺序、换行符（CRLF/LF）、未知键全部保留。
 * 返回实际写入的值，以及是否有键因此前不存在而被追加。
 */
function apply(gameDir, patch) {
  if (!gameDir) throw new Error('没有可用的游戏目录');
  const p = optionsPath(gameDir);
  let text = '';
  try { text = fs.readFileSync(p, 'utf8'); } catch { /* 首次写入 */ }

  // 沿用原文件的换行风格；新文件用 CRLF，和 Windows 版游戏一致
  const nl = /\r\n/.test(text) ? '\r\n' : (text.includes('\n') ? '\n' : '\r\n');
  let lines = text ? text.split(/\r?\n/) : [];
  const hadTrailing = lines.length && lines[lines.length - 1] === '';
  if (hadTrailing) lines.pop();

  const wanted = new Map();
  for (const [key, value] of Object.entries(patch || {})) {
    const f = BY_KEY.get(key);
    if (!f) continue;                       // 不认识/不在白名单的键一律忽略
    wanted.set(key, { field: f, value: clampField(f, value) });
  }
  if (!wanted.size) throw new Error('没有需要写入的设置项');

  const applied = {};
  const seen = new Set();
  lines = lines.map((line) => {
    const i = line.indexOf(':');
    if (i <= 0) return line;
    const key = line.slice(0, i);
    if (!wanted.has(key)) return line;
    const { field, value } = wanted.get(key);
    seen.add(key);
    applied[key] = value;
    // 原文件里这个枚举是数字（老版本）就继续写数字，否则写字符串
    const raw = unquote(line.slice(i + 1));
    const numeric = !!NUM_ENUMS[key] && /^\d+$/.test(raw);
    return `${key}:${serialize(field, value, numeric)}`;
  });
  for (const [key, { field, value }] of wanted) {
    if (seen.has(key)) continue;
    lines.push(`${key}:${serialize(field, value, false)}`);
    applied[key] = value;
  }

  // 先留一份 options.txt.bak（只在第一次改时留，避免每次覆盖成最新状态）
  if (text) {
    try {
      const bak = `${p}.bak`;
      if (!fs.existsSync(bak)) fs.writeFileSync(bak, text);
    } catch { /* 备份失败不阻断写入 */ }
  }
  fs.writeFileSync(p, lines.join(nl) + (hadTrailing || !text ? nl : ''), 'utf8');
  return { ok: true, path: p, applied, count: Object.keys(applied).length };
}

module.exports = { FIELDS, read, apply, optionsPath };
