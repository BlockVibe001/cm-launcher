'use strict';

const { spawn } = require('child_process');
const readline = require('readline');
const { EventEmitter } = require('events');

/**
 * MCP stdio 客户端（最小实现）。
 *
 * 说明：生产环境建议改用官方 SDK（Apache-2.0），本文件只保留一条可自测的最小链路，
 * 便于早期验证「装一个 server、AI 能调到它的工具」。
 * 协议细节（initialize 的字段、能力协商、notifications/initialized）以官方规范为准，
 * 上线前必须对照规范核对，不要以本文件为准。
 */
class McpStdioClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.proc = null;
    this.pending = new Map();
    this.nextId = 1;
    this.tools = [];
    this.serverInfo = null;
    this.timeoutMs = options.timeoutMs || 20000;
    this.connected = false;
  }

  connect({ command, args = [], env = process.env, cwd }) {
    if (!command) throw new Error('command required');

    this.proc = spawn(command, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => this._onLine(line));

    const erl = readline.createInterface({ input: this.proc.stderr });
    erl.on('line', (line) => this.emit('log', line));

    this.proc.on('error', (err) => this.emit('error', err));
    this.proc.on('exit', (code) => {
      this.connected = false;
      for (const [, p] of this.pending) p.reject(new Error(`server exited with ${code}`));
      this.pending.clear();
      this.emit('exit', code);
    });

    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('connect timeout')), this.timeoutMs);
      this.proc.once('spawn', () => { clearTimeout(t); resolve(); });
      this.proc.once('error', (err) => { clearTimeout(t); reject(err); });
    });
  }

  _onLine(line) {
    const text = String(line).trim();
    if (!text) return;
    if (!text.startsWith('{')) return; // 部分 server 会打印非 JSON 日志

    let msg;
    try { msg = JSON.parse(text); } catch { return; }

    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || 'rpc error'));
      else p.resolve(msg.result);
      return;
    }

    this.emit('notification', msg);
  }

  request(method, params = {}) {
    if (!this.proc) return Promise.reject(new Error('not connected'));
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`rpc timeout: ${method}`));
      }, this.timeoutMs);

      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });

      try { this.proc.stdin.write(payload); } catch (err) { clearTimeout(timer); reject(err); }
    });
  }

  notify(method, params = {}) {
    if (!this.proc) return;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async initialize(clientName = 'nebula-launcher') {
    const result = await this.request('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: clientName, version: '1.0.0' }
    });
    this.serverInfo = result && result.serverInfo ? result.serverInfo : null;
    this.notify('notifications/initialized');
    this.connected = true;
    return result;
  }

  async listTools() {
    const result = await this.request('tools/list', {});
    this.tools = Array.isArray(result && result.tools) ? result.tools : [];
    return this.tools;
  }

  async callTool(name, args = {}) {
    const result = await this.request('tools/call', { name, arguments: args });
    return result;
  }

  /** 转成多数模型可用的 function calling schema；加前缀防重名。 */
  toFunctionSchemas(prefix) {
    return this.tools.map((t) => ({
      type: 'function',
      function: {
        name: prefix ? `${prefix}__${t.name}` : t.name,
        description: t.description || '',
        parameters: t.inputSchema || { type: 'object', properties: {} }
      }
    }));
  }

  stop() {
    if (!this.proc) return;
    const proc = this.proc;
    this.proc = null;
    this.connected = false;
    try { proc.stdin.end(); } catch { /* ignore */ }
    try {
      if (process.platform === 'win32' && proc.pid && proc.exitCode === null) {
        // Windows 上 npx / node 往往会再起子进程，必须按进程树结束
        spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        proc.kill();
      }
    } catch { /* ignore */ }
  }
}

function normalizeHeaders(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const [k, v] of Object.entries(input)) {
    if (typeof k !== 'string' || !k.trim()) continue;
    if (typeof v !== 'string' && typeof v !== 'number') continue;
    out[k.trim()] = String(v);
  }
  return out;
}

/** 逐块解析 SSE，直到 handler 返回 true（用于一次性响应）或被取消。 */
async function readSse(body, handler) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let stopped = false;
  try {
    while (!stopped) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      for (;;) {
        const m = /\r?\n\r?\n/.exec(buf);
        if (!m) break;
        const block = buf.slice(0, m.index);
        buf = buf.slice(m.index + m[0].length);
        const ev = { event: 'message', data: '', id: '' };
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith(':')) continue;
          const idx = line.indexOf(':');
          const field = idx < 0 ? line : line.slice(0, idx);
          const val = idx < 0 ? '' : line.slice(idx + 1).replace(/^ /, '');
          if (field === 'event') ev.event = val;
          else if (field === 'data') ev.data += (ev.data ? '\n' : '') + val;
          else if (field === 'id') ev.id = val;
        }
        if (await handler(ev)) { stopped = true; break; }
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* ignore */ }
  }
}

/**
 * MCP Streamable HTTP / 旧版 SSE 客户端。
 *
 * 只依赖 Node 20+ 自带的 fetch，不引第三方 SDK；两种模式共用一套 JSON-RPC 逻辑：
 * - streamable：POST 到同一个 URL，响应既可能是 application/json，也可能是 SSE。
 * - sse：GET 建长连接拿 endpoint，之后 POST 到 endpoint，结果从 SSE 流里取。
 */
class McpHttpClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.pending = new Map();
    this.nextId = 1;
    this.tools = [];
    this.serverInfo = null;
    this.timeoutMs = options.timeoutMs || 20000;
    this.connected = false;
    this.protocol = 'streamable';
    this.url = '';
    this.messageUrl = '';
    this.headers = {};
    this.sessionId = '';
    this.streamAbort = null;
    this.protocolVersion = '2025-11-25';
  }

  async connect({ url, headers = {}, protocol = 'streamable', sessionId = '' } = {}) {
    if (!url) throw new Error('url required');
    this.url = url;
    this.headers = normalizeHeaders(headers);
    this.protocol = protocol === 'sse' ? 'sse' : 'streamable';
    this.sessionId = sessionId || '';
    if (this.protocol === 'sse') await this._openLegacySse();
    this.connected = true;
  }

  _baseHeaders(extra = {}) {
    const h = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...this.headers,
      ...extra,
    };
    if (this.sessionId) h['Mcp-Session-Id'] = this.sessionId;
    if (this.protocolVersion && this.started) h['MCP-Protocol-Version'] = this.protocolVersion;
    return h;
  }

  _captureSession(res) {
    try {
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;
    } catch { /* ignore */ }
  }

  async _openLegacySse() {
    const ctrl = new AbortController();
    this.streamAbort = ctrl;
    const res = await fetch(this.url, {
      method: 'GET',
      headers: { ...this.headers, Accept: 'text/event-stream' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`SSE 连接失败：HTTP ${res.status}`);
    if (!res.body) throw new Error('SSE 连接没有响应体');

    let endpointResolve;
    let endpointReject;
    const endpointReady = new Promise((resolve, reject) => { endpointResolve = resolve; endpointReject = reject; });
    const timer = setTimeout(() => endpointReject(new Error('等待 SSE endpoint 超时')), this.timeoutMs);

    // 长连接在后台一直读；错误只记录，不打断已经建立的请求
    readSse(res.body, async (ev) => {
      if (ev.event === 'endpoint' && !this.messageUrl) {
        const raw = ev.data.trim();
        if (!raw) return false;
        this.messageUrl = new URL(raw, this.url).toString();
        clearTimeout(timer);
        endpointResolve();
        return false;
      }
      this._handleMessage(ev.data);
      return false;
    }).catch((err) => {
      if (!this.connected) return;
      if (err && err.name === 'AbortError') return;
      this.emit('error', err);
    });

    await endpointReady;
  }

  _handleMessage(text) {
    const raw = String(text || '').trim();
    if (!raw) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const key = msg.id !== undefined && msg.id !== null ? String(msg.id) : '';
    if (key && this.pending.has(key)) {
      const p = this.pending.get(key);
      this.pending.delete(key);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || 'rpc error'));
      else p.resolve(msg.result);
      return;
    }
    this.emit('notification', msg);
  }

  async request(method, params = {}) {
    if (this.protocol === 'sse' && !this.messageUrl) throw new Error('SSE endpoint 尚未就绪');
    const id = this.nextId++;
    const key = String(id);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(`rpc timeout: ${method}`));
      }, this.timeoutMs);

      this.pending.set(key, {
        timer,
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });

      this._post({ jsonrpc: '2.0', id, method, params }).catch((err) => {
        const p = this.pending.get(key);
        if (!p) return;
        this.pending.delete(key);
        p.reject(err);
      });
    });
  }

  async _post(payload) {
    if (this.protocol === 'sse') {
      const res = await fetch(this.messageUrl, {
        method: 'POST',
        headers: this._baseHeaders(),
        body: JSON.stringify(payload),
      });
      this._captureSession(res);
      if (!res.ok) throw new Error(`MCP 请求失败：HTTP ${res.status}`);
      // 旧版 SSE 的响应走长连接，这里只等 202
      try { await res.text(); } catch { /* ignore */ }
      return;
    }

    const res = await fetch(this.url, {
      method: 'POST',
      headers: this._baseHeaders(),
      body: JSON.stringify(payload),
    });
    this._captureSession(res);
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 200); } catch { /* ignore */ }
      throw new Error(`MCP 请求失败：HTTP ${res.status}${detail ? ' ' + detail : ''}`);
    }
    if (res.status === 202 || !res.body) return;
    const ctype = (res.headers.get('content-type') || '').toLowerCase();

    if (ctype.includes('text/event-stream')) {
      await readSse(res.body, async (ev) => {
        this._handleMessage(ev.data);
        if (payload.id === undefined) return false;
        return !this.pending.has(String(payload.id));
      });
      return;
    }

    if (ctype.includes('application/json')) {
      const text = await res.text();
      this._handleMessage(text);
      return;
    }

    // 有些实现只返回空体，说明是通知；有 id 的请求交由超时兜底
    try { await res.text(); } catch { /* ignore */ }
  }

  async notify(method, params = {}) {
    try {
      await this._post({ jsonrpc: '2.0', method, params });
    } catch (e) {
      this.emit('error', e);
    }
  }

  async initialize(clientName = 'nebula-launcher') {
    const result = await this.request('initialize', {
      protocolVersion: this.protocolVersion,
      capabilities: {},
      clientInfo: { name: clientName, version: '1.0.0' },
    });
    this.serverInfo = result && result.serverInfo ? result.serverInfo : null;
    if (result && result.protocolVersion) this.protocolVersion = result.protocolVersion;
    this.started = true;
    await this.notify('notifications/initialized');
    this.connected = true;
    return result;
  }

  async listTools() {
    const result = await this.request('tools/list', {});
    this.tools = Array.isArray(result && result.tools) ? result.tools : [];
    return this.tools;
  }

  async callTool(name, args = {}) {
    return this.request('tools/call', { name, arguments: args });
  }

  toFunctionSchemas(prefix) {
    return this.tools.map((t) => ({
      type: 'function',
      function: {
        name: prefix ? `${prefix}__${t.name}` : t.name,
        description: t.description || '',
        parameters: t.inputSchema || { type: 'object', properties: {} },
      },
    }));
  }

  stop() {
    this.connected = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('MCP HTTP client stopped'));
    }
    this.pending.clear();
    if (this.streamAbort) {
      try { this.streamAbort.abort(); } catch { /* ignore */ }
      this.streamAbort = null;
    }
  }
}

module.exports = { McpStdioClient, McpHttpClient };
