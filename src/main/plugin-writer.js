/**
 * plugin-writer.js — Agent 写插件的落盘 + 语法/激活自检（MIT）
 *
 * 只做两件事：
 * 1. 把模型给出的代码安全地写进 <userData>/plugins/<id>/；
 * 2. 立即用 Node 语法检查 + 启动器插件加载器试激活，把真实错误原样返回给模型，
 *    让 Agent 在下一轮 tool 结果里看到错误并自行修正。
 *
 * 不执行模型代码里的任意命令；真正的插件运行仍受 plugins.js 的权限白名单约束。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function pluginsModule() {
  // 延迟加载，避免 main.js 启动顺序里 plugins 还没 init
  return require('./plugins');
}

function safeId(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 48) || 'agent-plugin';
}

function ensureInside(root, target) {
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('插件路径越界');
  return target;
}

function validateSyntax(code) {
  // 只编译、不执行；能抓出括号、非法 return、语法级错误
  new vm.Script(String(code), { filename: 'agent-plugin.js' });
}

function manifestFor(id, displayName) {
  return {
    id,
    name: String(displayName || id).slice(0, 60),
    version: '1.0.0',
    description: '由星云 AI 创建的插件',
    author: 'Xingyun AI',
    apiVersion: 1,
    main: 'index.js',
    permissions: ['command', 'notify', 'ui.entry'],
  };
}

/**
 * 写入并自检一个插件。
 * @returns {Promise<{ok:boolean, id:string, dir:string, error?:string, stage?:string}>}
 */
async function writePluginCode({ plugin_name, code } = {}) {
  const name = String(plugin_name || '').trim();
  const src = String(code || '').trim();
  if (!name) throw new Error('plugin_name 不能为空');
  if (!src) throw new Error('code 不能为空');
  if (src.length > 200000) throw new Error('插件代码过长（上限 200KB）');

  const id = safeId(name);
  const root = pluginsModule().pluginsDir();
  const dir = ensureInside(root, path.join(root, id));
  fs.mkdirSync(dir, { recursive: true });

  // 先写临时文件再替换，避免写到一半留下坏入口
  const entry = path.join(dir, 'index.js');
  const tmp = `${entry}.tmp-${Date.now()}`;
  const manifestPath = path.join(dir, 'plugin.json');
  const manifestTmp = `${manifestPath}.tmp-${Date.now()}`;

  try {
    fs.writeFileSync(tmp, src, 'utf8');
    validateSyntax(src);
    fs.renameSync(tmp, entry);
    fs.writeFileSync(manifestTmp, JSON.stringify(manifestFor(id, name), null, 2), 'utf8');
    fs.renameSync(manifestTmp, manifestPath);
  } catch (e) {
    for (const p of [tmp, manifestTmp]) {
      try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch { /* ignore */ }
    }
    return { ok: false, id, dir, stage: 'syntax', error: `语法检查失败：${e.message}` };
  }

  // 交给现有插件加载器真正 require + activate 一次；失败信息就是最好的自修正输入
  try {
    await pluginsModule().reload();
    const record = (pluginsModule().list() || []).find((r) => r.id === id || r.dir === dir);
    if (record && record.error) {
      return { ok: false, id, dir, stage: 'activate', error: `插件激活失败：${record.error}` };
    }
  } catch (e) {
    return { ok: false, id, dir, stage: 'activate', error: `插件加载失败：${e.message}` };
  }

  return { ok: true, id, dir, error: '' };
}

module.exports = { writePluginCode, safeId };
