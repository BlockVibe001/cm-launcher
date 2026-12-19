'use strict';

const fs = require('fs');
const path = require('path');

/**
 * 主题包加载器（纯资源，不含可执行内容）。
 *
 * 目录约定：
 *   <themesDir>/<id>/manifest.json
 *   <themesDir>/<id>/splash.webm | splash.png | ...
 *
 * 规则：
 * - manifest 缺失/损坏 → 该主题不可用，绝不抛异常给调用方
 * - 引用的文件必须存在且在主题目录内（防路径穿越）
 * - 任何字段缺失 → 用默认值补齐
 */

const ALLOWED_SPLASH_EXT = new Set(['.webm', '.mp4', '.png', '.webp', '.apng']);
const ALLOWED_WALLPAPER_EXT = new Set(['.webp', '.png', '.jpg', '.jpeg']);
const ID_RE = /^[a-zA-Z0-9_-]{1,48}$/;

const DEFAULT_MANIFEST = Object.freeze({
  id: 'default',
  name: '默认',
  version: '1.0.0',
  author: '',
  type: 'theme',
  splash: {
    mode: 'css',
    file: null,
    durationMs: 2200,
    width: 1280,
    height: 720,
    skippable: true
  },
  colors: { bg: '#0d1117', fg: '#e6edf3', accent: '#58a6ff' },
  wallpaper: null,
  iconSet: null,
  scene: { interactive: [] }
});

const ALLOWED_EVENTS = [
  /^mousemove$/, /^click$/, /^click@\d{1,3}$/, /^drag$/, /^key:[\w-]{1,24}$/,
  /^stage:[\w-]{1,32}$/, /^audio:level$/, /^hover$/, /^idle:\d{1,3}$/,
];
const ALLOWED_EFFECTS = new Set([
  'parallax', 'burst', 'shake', 'glow', 'ripple', 'reveal', 'blurIn', 'slideIn',
  'fadeIn', 'breath', 'rgbSplit', 'typewriter', 'countUp', 'particles',
  'progress', 'easteregg',
]);
const ALLOWED_PARTICLES = new Set(['starfield', 'snow', 'rain', 'nebula']);
const ALLOWED_EASTEREGG = new Set(['none', 'hyperspace', 'matrix', 'rainbow']);
const ALLOWED_SOUND_EXT = new Set(['.ogg', '.mp3', '.wav']);
const ALLOWED_LAYER_IMAGE_RE = /^assets\/[A-Za-z0-9._-]{1,80}\.(png|jpe?g|webp|gif)$/i;
const LAYER_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;

function validEvent(on) {
  return typeof on === 'string' && ALLOWED_EVENTS.some((re) => re.test(on));
}

/**
 * 只保留白名单事件 + 白名单效果。任何多余字段、未知效果、脚本字段全部丢弃。
 * 返回 { scene, dropped, warnings }，绝不执行其中的内容。
 */
function normalizeScene(raw, themeDir) {
  const warnings = [];
  let dropped = 0;
  const out = [];
  const timeline = [];
  const layers = [];
  const list = raw && Array.isArray(raw.interactive) ? raw.interactive.slice(0, 20) : [];
  const tlList = raw && Array.isArray(raw.timeline) ? raw.timeline.slice(0, 24) : [];
  const lyList = raw && Array.isArray(raw.layers) ? raw.layers.slice(0, 12) : [];
  // 时间轴：启动动画开始时按 at 毫秒依次触发，效果仍走同一份白名单
  for (const item of tlList) {
    if (!item || typeof item !== 'object') { dropped += 1; continue; }
    const effect = String(item.effect || '');
    if (!ALLOWED_EFFECTS.has(effect)) {
      dropped += 1;
      warnings.push(`丢弃未知时间轴效果 ${effect || '?'}`);
      continue;
    }
    const at = Number(item.at);
    if (!Number.isFinite(at) || at < 0 || at > 8000) {
      dropped += 1;
      warnings.push(`丢弃非法时间点 ${item.at}`);
      continue;
    }
    const entry = { at: Math.round(at), effect };
    if (typeof item.target === 'string' && /^[\w-]{1,32}$/.test(item.target)) entry.target = item.target;
    if (Number.isFinite(Number(item.strength))) entry.strength = Math.max(0, Math.min(1, Number(item.strength)));
    if (Number.isFinite(Number(item.durationMs))) entry.durationMs = Math.max(100, Math.min(4000, Math.round(Number(item.durationMs))));
    if (typeof item.preset === 'string') {
      if (effect === 'particles' && ALLOWED_PARTICLES.has(item.preset)) entry.preset = item.preset;
      else if (effect === 'easteregg' && ALLOWED_EASTEREGG.has(item.preset)) entry.preset = item.preset;
    }
    timeline.push(entry);
  }
  // 自定义图层：文字 / 图片，位置与透明度由 2–8 个关键帧描述；不执行脚本
  for (const item of lyList) {
    if (!item || typeof item !== 'object') { dropped += 1; continue; }
    const type = String(item.type || '');
    if (type !== 'text' && type !== 'image') {
      dropped += 1;
      warnings.push(`丢弃未知图层类型 ${type || '?'}`);
      continue;
    }
    const entry = {
      id: LAYER_ID_RE.test(String(item.id || '')) ? String(item.id) : `layer-${layers.length + 1}`,
      type,
      z: Number.isFinite(Number(item.z)) ? Math.max(1, Math.min(12, Math.round(Number(item.z)))) : 2,
    };
    if (type === 'text') {
      const text = String(item.text || '').trim().slice(0, 80);
      if (!text) { dropped += 1; warnings.push('丢弃空文字图层'); continue; }
      entry.text = text;
      entry.size = Number.isFinite(Number(item.size)) ? Math.max(10, Math.min(96, Math.round(Number(item.size)))) : 24;
      entry.color = /^#[0-9a-fA-F]{6}$/.test(String(item.color || '')) ? String(item.color) : '#e6edf3';
    } else {
      const src = String(item.src || '');
      if (!ALLOWED_LAYER_IMAGE_RE.test(src) || (themeDir && !fs.existsSync(path.join(themeDir, src)))) {
        dropped += 1;
        warnings.push(`丢弃无效图片图层 ${src || '?'}`);
        continue;
      }
      entry.src = src;
      entry.w = Number.isFinite(Number(item.w)) ? Math.max(5, Math.min(100, Math.round(Number(item.w)))) : 28;
    }
    const rawKeys = Array.isArray(item.keys) ? item.keys.slice(0, 8) : [];
    const keys = [];
    for (const k of rawKeys) {
      if (!k || typeof k !== 'object') continue;
      const at = Number(k.at);
      if (!Number.isFinite(at) || at < 0 || at > 8000) continue;
      keys.push({
        at: Math.round(at),
        x: Number.isFinite(Number(k.x)) ? Math.max(0, Math.min(100, Number(k.x))) : 50,
        y: Number.isFinite(Number(k.y)) ? Math.max(0, Math.min(100, Number(k.y))) : 50,
        scale: Number.isFinite(Number(k.scale)) ? Math.max(0.2, Math.min(3, Number(k.scale))) : 1,
        opacity: Number.isFinite(Number(k.opacity)) ? Math.max(0, Math.min(1, Number(k.opacity))) : 1,
      });
    }
    if (keys.length < 2) { dropped += 1; warnings.push(`图层 ${entry.id} 关键帧不足 2 个`); continue; }
    keys.sort((a, b) => a.at - b.at);
    entry.keys = keys;
    layers.push(entry);
  }
  for (const item of list) {
    if (!item || typeof item !== 'object') { dropped += 1; continue; }
    const on = String(item.on || '');
    const effect = String(item.effect || '');
    if (!validEvent(on) || !ALLOWED_EFFECTS.has(effect)) {
      dropped += 1;
      warnings.push(`丢弃未知互动 ${on || '?'} → ${effect || '?'}`);
      continue;
    }
    const entry = { on, effect };
    if (typeof item.target === 'string' && /^[\w-]{1,32}$/.test(item.target)) entry.target = item.target;
    if (Number.isFinite(Number(item.strength))) entry.strength = Math.max(0, Math.min(1, Number(item.strength)));
    if (typeof item.preset === 'string') {
      if (effect === 'particles') {
        if (ALLOWED_PARTICLES.has(item.preset)) entry.preset = item.preset;
        else { dropped += 1; warnings.push(`丢弃未知粒子 ${item.preset}`); continue; }
      } else if (effect === 'easteregg') {
        if (ALLOWED_EASTEREGG.has(item.preset)) entry.preset = item.preset;
        else { dropped += 1; warnings.push(`丢弃未知彩蛋 ${item.preset}`); continue; }
      }
    }
    if (typeof item.sound === 'string') {
      const s = item.sound;
      if (!isSafeRelative(s) || !ALLOWED_SOUND_EXT.has(path.extname(s).toLowerCase()) || !themeDir || !fs.existsSync(path.join(themeDir, s))) {
        dropped += 1;
        warnings.push(`丢弃无效音效 ${s}`);
      } else {
        entry.sound = s;
      }
    }
    // 只复制白名单字段；item.code / command / script 等一律不进结果
    out.push(entry);
  }
  return { scene: { version: 3, timeline, layers, interactive: out }, dropped, warnings };
}

function isSafeRelative(p) {
  if (typeof p !== 'string' || p.length === 0) return false;
  if (p.includes('..')) return false;
  if (path.isAbsolute(p)) return false;
  return true;
}

function readManifest(themeDir) {
  const file = path.join(themeDir, 'manifest.json');
  if (!fs.existsSync(file)) return { ok: false, reason: 'manifest 缺失' };
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const json = JSON.parse(raw);
    if (!json || typeof json !== 'object') return { ok: false, reason: 'manifest 不是对象' };
    return { ok: true, manifest: json };
  } catch (err) {
    return { ok: false, reason: `manifest 解析失败: ${err.message}` };
  }
}

function normalize(manifest, id) {
  const m = Object.assign({}, DEFAULT_MANIFEST, manifest || {});
  m.id = ID_RE.test(String(m.id || '')) ? m.id : id;
  m.name = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : id;
  m.splash = Object.assign({}, DEFAULT_MANIFEST.splash, m.splash || {});
  m.colors = Object.assign({}, DEFAULT_MANIFEST.colors, m.colors || {});
  m.scene = { interactive: [] };
  const d = Number(m.splash.durationMs);
  m.splash.durationMs = Number.isFinite(d) && d > 0 ? Math.min(d, 6000) : 2200;
  m.splash.skippable = m.splash.skippable !== false;
  return m;
}

/**
 * 扫描主题目录，返回条目列表。不可用的条目也会返回（UI 可显示但禁用）。
 * @returns {Array<{id:string, name:string, dir:string, available:boolean, reason?:string, manifest?:object}>}
 */
function listThemes(themesDir) {
  const result = [];
  if (!themesDir || !fs.existsSync(themesDir)) return result;

  let entries = [];
  try {
    entries = fs.readdirSync(themesDir, { withFileTypes: true });
  } catch {
    return result;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    if (!ID_RE.test(id)) continue;

    const dir = path.join(themesDir, id);
    const read = readManifest(dir);
    if (!read.ok) {
      result.push({ id, name: id, dir, available: false, reason: read.reason });
      continue;
    }

    const manifest = normalize(read.manifest, id);

    if (manifest.splash.mode === 'video' || manifest.splash.mode === 'image') {
      const file = manifest.splash.file;
      if (!isSafeRelative(file)) {
        result.push({ id, name: manifest.name, dir, available: false, reason: 'splash.file 非法路径' });
        continue;
      }
      const ext = path.extname(file).toLowerCase();
      if (!ALLOWED_SPLASH_EXT.has(ext)) {
        result.push({ id, name: manifest.name, dir, available: false, reason: `不支持的动画格式 ${ext}` });
        continue;
      }
      if (!fs.existsSync(path.join(dir, file))) {
        result.push({ id, name: manifest.name, dir, available: false, reason: `动画文件缺失 ${file}` });
        continue;
      }
    }

    if (manifest.wallpaper) {
      if (!isSafeRelative(manifest.wallpaper) || !ALLOWED_WALLPAPER_EXT.has(path.extname(manifest.wallpaper).toLowerCase())) {
        manifest.wallpaper = null;
      } else if (!fs.existsSync(path.join(dir, manifest.wallpaper))) {
        manifest.wallpaper = null;
      }
    }

    // 动画工作室把时间轴/图层保存在独立的 scene.json；优先读它，
    // 旧主题或导入包才回退到 manifest 内嵌的 scene 字段。
    let sceneRaw = read.manifest.scene;
    try {
      const sceneFile = path.join(dir, 'scene.json');
      if (fs.existsSync(sceneFile)) {
        sceneRaw = JSON.parse(fs.readFileSync(sceneFile, 'utf8'));
      }
    } catch {
      // scene.json 损坏时回退 manifest 内场景，绝不让整个主题不可用
    }
    const scene = normalizeScene(sceneRaw, dir);
    manifest.scene = scene.scene;

    result.push({
      id,
      name: manifest.name,
      dir,
      available: true,
      manifest,
      partial: scene.dropped > 0,
      warnings: scene.warnings,
    });
  }

  return result;
}

/**
 * 取指定主题；不存在或不可用则回落默认。
 * @returns {{manifest:object, dir:string|null, fallback:boolean, reason?:string}}
 */
function loadTheme(themesDir, id) {
  const themes = listThemes(themesDir);
  const hit = themes.find((t) => t.id === id);

  if (hit && hit.available) {
    return { manifest: hit.manifest, dir: hit.dir, fallback: false };
  }

  // 可选：存在 default 主题就用它
  const fallbackHit = themes.find((t) => t.available && t.manifest.id === 'default');
  if (fallbackHit) {
    return { manifest: fallbackHit.manifest, dir: fallbackHit.dir, fallback: true, reason: hit ? hit.reason : '主题不存在' };
  }

  return { manifest: DEFAULT_MANIFEST, dir: null, fallback: true, reason: hit ? hit.reason : '主题不存在' };
}

module.exports = { listThemes, loadTheme, normalize, normalizeScene, DEFAULT_MANIFEST, ALLOWED_SPLASH_EXT, ALLOWED_EFFECTS, ALLOWED_PARTICLES, ALLOWED_EASTEREGG };
