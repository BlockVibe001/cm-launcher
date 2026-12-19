'use strict';

/**
 * 主题包导入：只解压到临时目录、校验后再放进 themes。
 * 拒绝符号链接、路径穿越、超大包；已存在同名主题时不动旧主题。
 */

const fs = require('fs');
const path = require('path');
const extractZip = require('extract-zip');

function walkCheck(dir) {
  let files = 0;
  let total = 0;
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isSymbolicLink()) throw new Error(`主题包里有符号链接，已拒绝：${ent.name}`);
      if (ent.isDirectory()) { walk(p); continue; }
      if (!ent.isFile()) continue;
      files += 1;
      total += fs.statSync(p).size;
      if (files > 500) throw new Error('主题包文件超过 500 个，已拒绝');
      if (total > 300 * 1024 * 1024) throw new Error('解压后超过 300 MB，已拒绝');
    }
  };
  walk(dir);
}

function pickCandidate(staging) {
  if (fs.existsSync(path.join(staging, 'manifest.json'))) return staging;
  const dirs = fs.readdirSync(staging, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('__MACOSX'))
    .map((d) => path.join(staging, d.name))
    .filter((d) => fs.existsSync(path.join(d, 'manifest.json')));
  if (dirs.length === 1) return dirs[0];
  if (dirs.length > 1) throw new Error('主题包里有多个 manifest.json，无法判断用哪一个');
  return null;
}

async function importThemeZip({ zipPath, themesDir, listThemes }) {
  let stat;
  try { stat = fs.statSync(zipPath); } catch (e) { return { ok: false, error: e.message }; }
  if (stat.size > 200 * 1024 * 1024) return { ok: false, error: '主题包超过 200 MB，先压小一点再导入' };

  const staging = path.join(themesDir, `.import-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
  try {
    await extractZip(zipPath, { dir: staging });
  } catch (e) {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
    return { ok: false, error: `解压失败：${e.message}` };
  }

  try {
    walkCheck(staging);
    const candidate = pickCandidate(staging);
    if (!candidate) throw new Error('主题包里没有找到 manifest.json');

    let manifest = {};
    try { manifest = JSON.parse(fs.readFileSync(path.join(candidate, 'manifest.json'), 'utf8')); } catch { /* 下面统一报错 */ }
    const rawId = String((manifest && manifest.id) || (candidate === staging ? '' : path.basename(candidate)) || '');
    const id = rawId.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    if (!id) throw new Error('主题 id 为空，manifest 里需要写 id');

    const target = path.join(themesDir, id);
    if (fs.existsSync(target)) throw new Error(`已存在同名主题「${id}」，先删除旧主题再导入`);

    fs.renameSync(candidate, target);
    const info = listThemes(themesDir).find((t) => t.id === id);
    if (!info || !info.available) {
      try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* ignore */ }
      throw new Error((info && info.reason) || '主题校验未通过');
    }
    return { ok: true, id, name: info.name, partial: !!info.partial, warnings: info.warnings || [] };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

module.exports = { importThemeZip };
