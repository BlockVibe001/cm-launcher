/**
 * history-store.js — 对话历史持久化（MIT）
 *
 * 优先用 electron-store（MIT）写入 <userData>/ai-history.json；
 * 如果依赖没装/加载失败，自动退化为同目录的原子 JSON 文件，保证刷新不丢。
 *
 * 只存结构化会话，不存 API Key、不带 HTML，避免把密钥写进聊天记录。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

let ElectronStore = null;
try { ElectronStore = require('electron-store'); } catch { ElectronStore = null; }

const DEFAULTS = { sessions: [], currentId: '', updatedAt: 0 };

function fallbackFile() {
  return path.join(app.getPath('userData'), 'ai-history.json');
}

function readFallback() {
  try {
    const raw = fs.readFileSync(fallbackFile(), 'utf8');
    const j = JSON.parse(raw);
    return j && typeof j === 'object' ? { ...DEFAULTS, ...j } : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

function writeFallback(data) {
  const file = fallbackFile();
  const tmp = `${file}.tmp-${Date.now()}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

let store = null;
function getStore() {
  if (!ElectronStore) return null;
  if (store) return store;
  try {
    store = new ElectronStore({ name: 'ai-history', defaults: DEFAULTS });
    return store;
  } catch {
    store = null;
    return null;
  }
}

function sanitize(data) {
  const sessions = Array.isArray(data && data.sessions) ? data.sessions : [];
  return {
    sessions: sessions
      .filter((s) => s && typeof s.id === 'string' && s.id)
      .map((s) => ({
        id: String(s.id),
        title: String(s.title || '新对话').slice(0, 80),
        messages: (Array.isArray(s.messages) ? s.messages : [])
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
          .map((m) => ({
            id: String(m.id || ''),
            role: m.role,
            text: m.text.slice(0, 120000),
            feedback: (m.feedback === 'like' || m.feedback === 'dislike') ? m.feedback : '',
            at: Number(m.at) || 0,
          }))
          .slice(-300),
        createdAt: Number(s.createdAt) || Date.now(),
        updatedAt: Number(s.updatedAt) || Date.now(),
      }))
      .slice(-100),
    currentId: String((data && data.currentId) || ''),
    updatedAt: Date.now(),
  };
}

function getHistory() {
  const s = getStore();
  if (s) {
    try { return sanitize(s.store); } catch { /* fall through */ }
  }
  return sanitize(readFallback());
}

function saveHistory(data) {
  const clean = sanitize(data);
  const s = getStore();
  if (s) {
    try {
      s.set(clean);
      return { ok: true, storage: 'electron-store', path: s.path };
    } catch (e) {
      // 写失败再走 JSON，别让聊天记录直接丢
    }
  }
  try {
    writeFallback(clean);
    return { ok: true, storage: 'json', path: fallbackFile() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function clearHistory() {
  return saveHistory({ sessions: [], currentId: '' });
}

module.exports = { getHistory, saveHistory, clearHistory, historyPath: () => (getStore() ? getStore().path : fallbackFile()) };
