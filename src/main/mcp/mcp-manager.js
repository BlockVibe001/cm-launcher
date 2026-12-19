'use strict';

/**
 * MCP Host：主进程内管理多个 stdio / HTTP server。
 *
 * 约束（来自 v1.2 方案 §5 / §11.4）：
 * - 渲染层永远不碰子进程或网络连接，只通过 IPC 拿状态和调用结果
 * - 安装前展示完整命令或连接地址；删除 / 停用立即 stop()
 * - 工具名加 serverId 前缀，description 原文透传
 * - 首次调用确认；破坏性工具每次调用都确认
 */

const fs = require('fs');
const path = require('path');
const { dialog } = require('electron');
const { McpStore } = require('./mcp-store');
const { McpStdioClient, McpHttpClient } = require('./mcp-client');

function safeName(s) {
  return String(s || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
}

function contentToText(result) {
  const parts = Array.isArray(result && result.content) ? result.content : [];
  const texts = parts.map((p) => {
    if (!p || typeof p !== 'object') return '';
    if (p.type === 'text') return String(p.text || '');
    if (p.type === 'image') return `[图片 ${p.mimeType || ''}]`;
    if (p.type === 'resource') return `[资源 ${(p.resource && p.resource.uri) || ''}]`;
    try { return JSON.stringify(p); } catch { return ''; }
  }).filter(Boolean);
  if (texts.length) return texts.join('\n');
  try { return JSON.stringify(result || {}); } catch { return String(result || ''); }
}

class McpManager {
  constructor(opts = {}) {
    this.dataDir = opts.dataDir;
    this.getWindow = typeof opts.getWindow === 'function' ? opts.getWindow : () => null;
    this.confirmFn = typeof opts.confirm === 'function' ? opts.confirm : null;
    this.logger = opts.logger || console;
    this.store = new McpStore(this.dataDir);
    this.runtime = new Map();       // id -> { client, status, error, tools, serverInfo }
    this.toolMap = new Map();       // 暴露名 -> { serverId, toolName, schema, destructive, readOnly }
    this.sessionAllowed = new Set(); // 只读工具本会话已确认
    this.stopping = false;
  }

  _log(msg) {
    try { this.logger.warn(`[mcp] ${msg}`); } catch { /* ignore */ }
  }

  _runtimeOf(id) {
    return this.runtime.get(id) || null;
  }

  _status(id) {
    const r = this._runtimeOf(id);
    return r ? r.status : 'stopped';
  }

  _installSamplePath() {
    try {
      const packed = path.join(process.resourcesPath, 'mcp', 'mock-mcp-server.js');
      if (fs.existsSync(packed)) return packed;
    } catch { /* dev 环境没有 resourcesPath 布局 */ }
    return path.join(__dirname, 'mock-mcp-server.js');
  }

  list() {
    return this.store.list().map((s) => {
      const r = this._runtimeOf(s.id);
      return {
        ...s,
        status: r ? r.status : 'stopped',
        error: r ? r.error : '',
        toolCount: r && Array.isArray(r.tools) ? r.tools.length : 0,
        toolNames: r && Array.isArray(r.tools) ? r.tools.map((t) => t.name) : [],
        serverInfo: r ? r.serverInfo : null,
        preview: this.store.previewCommand(s.id),
      };
    });
  }

  async init() {
    const servers = this.store.list().filter((s) => s.enabled);
    for (const s of servers) {
      // 不阻塞主界面：每个 server 自己连接，失败只影响它自己
      this.start(s.id).catch((e) => this._log(`启动 ${s.id} 失败：${e.message}`));
    }
  }

  async start(id) {
    if (this.stopping) throw new Error('正在退出');
    const rec = this.store.get(id);
    if (!rec) throw new Error('没有这个 MCP server');
    if (!rec.enabled) throw new Error('这个 server 已被停用');

    const existing = this.runtime.get(id);
    if (existing && existing.status === 'online') return this._public(id);
    if (existing && existing.status === 'connecting') return this._public(id);

    const transport = rec.transport || {};
    if (transport.type !== 'stdio' && transport.type !== 'http') {
      throw new Error('不支持的 MCP 传输类型');
    }

    let client;
    const rt = { client: null, status: 'connecting', error: '', tools: [], serverInfo: null, transport: transport.type };
    this.runtime.set(id, rt);

    if (transport.type === 'stdio') {
      if (!transport.command) throw new Error('server 没有配置 command');
      client = new McpStdioClient({ timeoutMs: 20000 });
      client.on('log', (line) => {
        const s = String(line || '').trim();
        if (s) this._log(`[${id}] ${s.slice(0, 500)}`);
      });
      client.on('exit', () => {
        if (this.runtime.get(id) === rt && !this.stopping) {
          rt.status = 'stopped';
          rt.error = 'server 进程已退出';
        }
      });
    } else {
      if (!transport.url) throw new Error('server 没有配置连接地址');
      client = new McpHttpClient({ timeoutMs: 20000 });
    }
    rt.client = client;

    client.on('error', (e) => {
      rt.status = 'error';
      rt.error = e && e.message ? e.message : String(e);
    });

    try {
      if (transport.type === 'stdio') {
        const env = { ...process.env, ...(transport.env && typeof transport.env === 'object' ? transport.env : {}) };
        await client.connect({
          command: transport.command,
          args: Array.isArray(transport.args) ? transport.args.map(String) : [],
          cwd: transport.cwd || undefined,
          env,
        });
      } else {
        await client.connect({
          url: transport.url,
          headers: transport.headers && typeof transport.headers === 'object' ? transport.headers : {},
          protocol: transport.protocol === 'sse' ? 'sse' : 'streamable',
        });
      }
      const init = await client.initialize('nebula-launcher');
      rt.serverInfo = init && init.serverInfo ? init.serverInfo : null;
      rt.tools = await client.listTools();
      rt.status = 'online';
      rt.error = '';
      this.rebuildToolMap();
      this._log(`[${id}] 已连接，${rt.tools.length} 个工具`);
      return this._public(id);
    } catch (e) {
      rt.status = 'error';
      rt.error = e.message;
      try { client.stop(); } catch { /* ignore */ }
      this.rebuildToolMap();
      throw e;
    }
  }

  _public(id) {
    const rec = this.store.get(id);
    const rt = this.runtime.get(id);
    return {
      id,
      name: rec ? rec.name : id,
      status: rt ? rt.status : 'stopped',
      error: rt ? rt.error : '',
      tools: rt ? rt.tools.map((t) => t.name) : [],
      serverInfo: rt ? rt.serverInfo : null,
    };
  }

  stop(id) {
    const rt = this.runtime.get(id);
    if (rt) {
      try { rt.client.stop(); } catch { /* ignore */ }
      this.runtime.delete(id);
    }
    this.rebuildToolMap();
  }

  stopAll() {
    this.stopping = true;
    for (const id of [...this.runtime.keys()]) this.stop(id);
  }

  async restart(id) {
    this.stop(id);
    return this.start(id);
  }

  async toggle(id, enabled) {
    const ok = this.store.toggle(id, enabled);
    if (!ok) throw new Error('没有这个 MCP server');
    if (enabled) return this.start(id);
    this.stop(id);
    return this._public(id);
  }

  async remove(id) {
    this.stop(id);
    const ok = this.store.remove(id);
    if (!ok) throw new Error('没有这个 MCP server');
    return { ok: true };
  }

  async add(entry) {
    const rec = this.store.add(entry);
    if (rec.enabled !== false) {
      try { await this.start(rec.id); } catch (e) { this._log(`[${rec.id}] 添加后连接失败：${e.message}`); }
    } else {
      this.stop(rec.id);
    }
    return this.store.get(rec.id);
  }

  sampleEntry() {
    const script = this._installSamplePath();
    if (!fs.existsSync(script)) throw new Error(`示例 server 文件不存在：${script}`);
    return {
      id: 'mock-demo',
      name: '本地示例 MCP',
      desc: '随启动器附带的 echo 工具，用来验证 MCP 连接和调用链路。',
      source: 'builtin',
      verified: true,
      enabled: true,
      transport: {
        type: 'stdio',
        command: process.execPath,
        args: [script],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      },
      permissions: ['工具调用'],
    };
  }

  async installSample() {
    if (this.store.get('mock-demo')) throw new Error('示例 MCP 已经安装过了');
    return this.add(this.sampleEntry());
  }

  openDir() {
    const { shell } = require('electron');
    fs.mkdirSync(this.dataDir, { recursive: true });
    return shell.openPath(this.dataDir);
  }

  /** 汇总所有在线 server 的工具，给设置页和 Agent 提示词用 */
  flatTools() {
    const out = [];
    for (const [id, rt] of this.runtime) {
      if (rt.status !== 'online') continue;
      const rec = this.store.get(id);
      for (const t of rt.tools) {
        const schema = this._schemaOf(id, t);
        out.push({
          serverId: id,
          serverName: rec ? rec.name : id,
          name: t.name,
          description: t.description || '',
          inputSchema: t.inputSchema || { type: 'object', properties: {} },
          exposedName: schema.function.name,
          destructive: !(t.annotations && t.annotations.readOnlyHint === true),
          readOnly: !!(t.annotations && t.annotations.readOnlyHint === true),
          annotations: t.annotations || {},
        });
      }
    }
    return out;
  }

  _schemaOf(serverId, tool) {
    return {
      type: 'function',
      function: {
        name: `mcp_${safeName(serverId)}__${safeName(tool.name)}`.slice(0, 64),
        description: `[MCP · ${this.store.get(serverId)?.name || serverId}] ${tool.description || tool.name}`,
        parameters: tool.inputSchema || { type: 'object', properties: {} },
      },
    };
  }

  rebuildToolMap() {
    this.toolMap.clear();
    for (const [id, rt] of this.runtime) {
      if (rt.status !== 'online') continue;
      for (const t of rt.tools) {
        const schema = this._schemaOf(id, t);
        this.toolMap.set(schema.function.name, {
          serverId: id,
          toolName: t.name,
          tool: t,
          schema,
          destructive: !(t.annotations && t.annotations.readOnlyHint === true),
          readOnly: !!(t.annotations && t.annotations.readOnlyHint === true),
        });
      }
    }
  }

  schemas() {
    if (!this.toolMap.size) this.rebuildToolMap();
    return [...this.toolMap.values()].map((v) => v.schema);
  }

  async confirmCall(info, args) {
    if (this.confirmFn) {
      try { return await this.confirmFn(info, args); } catch (e) { return { ok: false, canceled: true, error: `确认页失败：${e.message}` }; }
    }
    const rec = this.store.get(info.serverId);
    const win = this.getWindow();
    const argText = JSON.stringify(args || {}, null, 2).slice(0, 2400);
    const command = this.store.previewCommand(info.serverId) || '';
    const isHttp = rec && rec.transport && rec.transport.type === 'http';
    const destructive = info.destructive;
    const opts = {
      type: destructive ? 'warning' : 'question',
      buttons: ['拒绝', '允许一次'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: 'MCP 工具调用确认',
      message: `允许星云 AI 调用「${rec ? rec.name : info.serverId}」的 ${info.toolName}？`,
      detail: [
        info.tool.description || '',
        '',
        `MCP server：${rec ? rec.name : info.serverId}`,
        `${isHttp ? '连接地址' : '启动命令'}：${command}`,
        '',
        '参数：',
        argText || '{}',
        '',
        destructive ? '这个工具可能写入文件、执行命令或联网，每次调用都会确认。' : '这个工具声明为只读。',
      ].filter(Boolean).join('\n'),
      checkboxLabel: destructive ? '' : `本会话不再询问 ${info.toolName}`,
      checkboxChecked: false,
    };
    let r;
    try {
      r = await dialog.showMessageBox(win, opts);
    } catch {
      r = { response: 0 };
    }
    if (r.response !== 1) return { ok: false, canceled: true, error: '用户拒绝了这个 MCP 工具调用' };
    return { ok: true, remember: !destructive && !!r.checkboxChecked };
  }

  async callTool(exposedName, args = {}) {
    const info = this.toolMap.get(exposedName);
    if (!info) return { ok: false, error: `没有这个 MCP 工具：${exposedName}` };
    if (this.sessionAllowed.has(`${info.serverId}:${info.toolName}`) && info.readOnly) {
      // 只读且本会话已确认，直接放过
    } else {
      const c = await this.confirmCall(info, args);
      if (!c.ok) return c;
      if (!info.destructive && c.remember) this.sessionAllowed.add(`${info.serverId}:${info.toolName}`);
    }

    let rt = this.runtime.get(info.serverId);
    if (!rt || rt.status !== 'online') {
      try {
        await this.start(info.serverId);
        rt = this.runtime.get(info.serverId);
        this.rebuildToolMap();
      } catch (e) {
        return { ok: false, error: `MCP server 连接失败：${e.message}` };
      }
    }
    if (!rt || rt.status !== 'online') return { ok: false, error: 'MCP server 不在线' };

    try {
      const result = await rt.client.callTool(info.toolName, args);
      const text = contentToText(result);
      const isError = !!(result && result.isError);
      return {
        ok: !isError,
        summary: isError ? `MCP 工具返回错误：${text}` : text,
        data: { serverId: info.serverId, tool: info.toolName, raw: result },
      };
    } catch (e) {
      return { ok: false, error: `MCP 调用失败：${e.message}` };
    }
  }
}

module.exports = { McpManager };
