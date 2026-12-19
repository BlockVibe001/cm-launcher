'use strict';

const fs = require('fs');
const path = require('path');

/**
 * MCP server 安装记录（本地 JSON，无服务器依赖）。
 *
 * 文件格式：
 *   { "servers": [ { id, name, desc, source, verified, enabled, transport:{...}, permissions:[] } ] }
 */

const ID_RE = /^[a-z0-9][a-z0-9-_]{1,39}$/;

function isValidTransport(t) {
  if (!t || typeof t !== 'object') return false;
  if (t.type === 'stdio') {
    return typeof t.command === 'string' && t.command.trim().length > 0
      && (t.args === undefined || Array.isArray(t.args));
  }
  if (t.type === 'http') {
    const okUrl = typeof t.url === 'string' && /^https?:\/\//i.test(t.url);
    const okProto = t.protocol === undefined || t.protocol === 'streamable' || t.protocol === 'sse';
    const okHeaders = t.headers === undefined || (t.headers && typeof t.headers === 'object' && !Array.isArray(t.headers));
    return okUrl && okProto && okHeaders;
  }
  return false;
}

class McpStore {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'servers.json');
    this.data = { servers: [] };
    this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const json = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (json && Array.isArray(json.servers)) {
        this.data.servers = json.servers.filter((s) => s && ID_RE.test(String(s.id || '')) && isValidTransport(s.transport));
      }
    } catch {
      // 文件损坏不影响启动：退回空表
      this.data = { servers: [] };
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  list() {
    return this.data.servers.map((s) => ({ ...s }));
  }

  get(id) {
    const hit = this.data.servers.find((s) => s.id === id);
    return hit ? { ...hit } : null;
  }

  add(entry) {
    if (!entry || !ID_RE.test(String(entry.id || ''))) {
      throw new Error('非法 id：只允许小写字母数字与短横线，2-40 位');
    }
    if (!isValidTransport(entry.transport)) {
      throw new Error('非法 transport：stdio 需要 command，http 需要 url');
    }
    if (this.data.servers.some((s) => s.id === entry.id)) {
      throw new Error(`已存在同 id 的 server: ${entry.id}`);
    }

    const item = {
      id: entry.id,
      name: entry.name || entry.id,
      desc: entry.desc || '',
      source: entry.source || 'local',
      verified: entry.verified === true,
      enabled: entry.enabled !== false,
      transport: entry.transport,
      permissions: Array.isArray(entry.permissions) ? entry.permissions : []
    };

    this.data.servers.push(item);
    this._save();
    return { ...item };
  }

  remove(id) {
    const before = this.data.servers.length;
    this.data.servers = this.data.servers.filter((s) => s.id !== id);
    if (this.data.servers.length === before) return false;
    this._save();
    return true;
  }

  toggle(id, enabled) {
    const hit = this.data.servers.find((s) => s.id === id);
    if (!hit) return false;
    hit.enabled = enabled !== false;
    this._save();
    return true;
  }

  /** 给 UI 用的安装预览：把要执行的命令拼成人能看懂的一行。 */
  previewCommand(id) {
    const s = this.get(id);
    if (!s) return null;
    if (s.transport.type === 'stdio') {
      return [s.transport.command].concat(s.transport.args || []).join(' ');
    }
    return s.transport.url;
  }
}

module.exports = { McpStore, isValidTransport, ID_RE };
