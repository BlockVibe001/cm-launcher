/**
 * ai-agent.js — 原生 Function Calling 循环 + 插件自修正（MIT）
 *
 * 和旧版「让模型输出一段 JSON 再正则解析」不同，这里把 tools 直接发给平台，
 * 由平台返回标准 tool_calls；工具执行结果以 role=tool 回填，模型自己决定是否重试。
 */
'use strict';

const { writePluginCode } = require('./plugin-writer');

const WRITE_PLUGIN_TOOL = {
  type: 'function',
  function: {
    name: 'write_plugin_code',
    description: '把一段完整的 Node.js 插件代码写入启动器 plugins 目录，并立即做语法检查和激活自检。如果返回 error，请根据 error 修改 code 后再次调用本工具，直到成功。',
    parameters: {
      type: 'object',
      properties: {
        plugin_name: {
          type: 'string',
          description: '插件名称，例如 auto-login、quick-craft；会转成小写 id 作为目录名。',
        },
        code: {
          type: 'string',
          description: '完整的 index.js 源码，必须导出 activate(ctx) 或直接导出函数；不要省略、不要用伪代码。',
        },
      },
      required: ['plugin_name', 'code'],
      additionalProperties: false,
    },
  },
};

// Agent 真正能上网读资料：只读 http/https，不执行页面脚本、不带用户 Cookie。
const WEB_FETCH_TOOL = {
  type: 'function',
  function: {
    name: 'web_fetch',
    description: '读取一个公开 http/https 网页的正文，用于查 Minecraft Wiki、Modrinth 文档、模组说明或最新资料。只读；如果网页需要登录或返回错误，如实说明，不要编造内容。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '完整 http/https 地址' },
        max_chars: { type: 'number', description: '最多返回多少字符，默认 6000，最大 12000' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
};

const ALL_TOOLS = [WRITE_PLUGIN_TOOL, WEB_FETCH_TOOL];

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n) || 0));
}

function htmlToText(html) {
  return decodeEntities(String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim());
}

async function fetchWebPage(args) {
  let u;
  try { u = new URL(String(args && args.url || '').trim()); } catch { throw new Error('url 不是合法地址'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('只允许 http/https 网页');
  const max = Math.max(1000, Math.min(12000, Number(args && args.max_chars) || 6000));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(u.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'NebulaLauncher/1.0 (+https://github.com/BlockVibe001/cm-launcher)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
      },
    });
    if (!res.ok) throw new Error(`网页返回 ${res.status}`);
    const type = String(res.headers.get('content-type') || '').toLowerCase();
    if (!/text\/|json|xml|javascript/.test(type)) throw new Error(`这个地址不是文本网页（${type || '未知类型'}）`);
    const raw = await res.text();
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
    const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : '';
    const text = /html|xml/.test(type) ? htmlToText(raw) : String(raw).replace(/\s+/g, ' ').trim();
    return {
      ok: true,
      url: u.toString(),
      title,
      text: text.slice(0, max),
      truncated: text.length > max,
      length: text.length,
    };
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('网页读取超时（20 秒）');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const AGENT_PRESETS = {
  standard: {
    label: '标准',
    maxSteps: 6,
    temperature: 0.3,
    system: [
      '你是星云启动器里的插件开发 Agent。',
      '需要写插件时，必须调用 write_plugin_code 工具，而不是把代码贴在聊天里。',
      '插件入口导出 activate(ctx)；ctx 提供 ctx.registerCommand({id,title,run})、ctx.registerUiEntry({id,title,render})、ctx.notify(title,body) 等能力。',
      '工具返回 error 时，读取 error、修正代码并再次调用 write_plugin_code；不要假装成功。',
      '需要 Minecraft Wiki、Modrinth 或其它网页的真实资料时，调用 web_fetch；读不到就如实说明，不要编造。',
      '最终用简短中文告诉玩家插件名、目录和是否激活成功。',
    ].join('\n'),
    tools: ALL_TOOLS,
  },
  minimal: {
    label: '极简',
    maxSteps: 2,
    temperature: 0.1,
    system: [
      '你是极简模式 Agent：只做用户明确要求的一件事，不扩展、不解释无关内容。',
      '需要写插件时调用 write_plugin_code；工具报错就修正一次，仍失败则如实说明。',
      '极简模式不开放联网工具，只允许写插件。',
    ].join('\n'),
    tools: [WRITE_PLUGIN_TOOL],
  },
  creative: {
    label: '创造',
    maxSteps: 8,
    temperature: 0.6,
    system: [
      '你是创造模式 Agent：在满足需求的前提下，可以给插件加更完整、更有趣的交互与默认配置。',
      '写插件必须调用 write_plugin_code；工具报错时自行分析并重写，直到通过语法和激活自检。',
    ].join('\n'),
    tools: ALL_TOOLS,
  },
  ptc: {
    label: 'PTC',
    maxSteps: 8,
    temperature: 0.2,
    system: [
      '你是 PTC 模式 Agent：先规划再批量执行，减少来回。',
      '写插件必须调用 write_plugin_code；每次把完整代码写入，不要只给 diff。工具报错时读取 error 并自动修正。',
    ].join('\n'),
    tools: ALL_TOOLS,
  },
};

function parseArgs(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return null; }
}

async function executeTool(call, opts = {}) {
  const name = call && call.function && call.function.name;
  const args = parseArgs(call && call.function && call.function.arguments);
  if (args === null) {
    return { ok: false, error: '工具参数不是合法 JSON，请重新生成完整的 arguments。' };
  }
  if (typeof name === 'string' && name.startsWith('mcp_')) {
    if (typeof opts.mcpCall !== 'function') return { ok: false, error: 'MCP Host 未启用' };
    try {
      return await opts.mcpCall(name, args);
    } catch (e) {
      return { ok: false, error: `MCP 调用失败：${e.message}` };
    }
  }
  if (name === 'write_plugin_code') {
    try {
      const r = await writePluginCode(args);
      if (r.ok) {
        return {
          ok: true,
          summary: `插件「${args.plugin_name}」已写入并激活成功：${r.dir}`,
          data: { id: r.id, dir: r.dir },
        };
      }
      return { ok: false, error: r.error, stage: r.stage, data: { id: r.id, dir: r.dir } };
    } catch (e) {
      return { ok: false, error: `写入失败：${e.message}` };
    }
  }
  if (name === 'web_fetch') {
    try {
      const r = await fetchWebPage(args);
      return {
        ok: true,
        summary: `${r.title ? `《${r.title}》\n` : ''}${r.text}${r.truncated ? '\n…（网页较长，已截取前面部分）' : ''}`,
        data: { url: r.url, title: r.title, length: r.length, truncated: r.truncated },
      };
    } catch (e) {
      return { ok: false, error: `读取网页失败：${e.message}` };
    }
  }
  return { ok: false, error: `未知工具：${name}` };
}

/**
 * 运行 Function Calling Agent。
 *
 * @param {object} opts
 * @param {import('./ai-provider').AIProvider} opts.provider
 * @param {Array} opts.messages       历史消息（不含系统提示）
 * @param {string} opts.preset        standard / minimal / creative / ptc
 * @param {function} opts.onDelta     文本增量回调（流式）
 * @param {function} opts.onTool      工具事件 {phase:'start'|'end', name, args, result}
 * @returns {Promise<{content:string, messages:Array, steps:number}>}
 */
async function runAgent(opts) {
  const provider = opts.provider;
  if (!provider || typeof provider.streamChat !== 'function') throw new Error('ai-agent 需要 AIProvider');
  const preset = AGENT_PRESETS[opts.preset] || AGENT_PRESETS.standard;
  const toolPreset = AGENT_PRESETS[opts.toolPreset] || preset;
  const maxSteps = Number(opts.maxSteps) > 0 ? Number(opts.maxSteps) : preset.maxSteps;
  const tools = Array.isArray(opts.tools) && opts.tools.length ? opts.tools.slice() : toolPreset.tools.slice();
  const extraTools = Array.isArray(opts.extraTools) ? opts.extraTools.filter((t) => t && t.function) : [];
  if (extraTools.length) tools.push(...extraTools);
  const customSystem = String(opts.presetSystem || '').trim();
  const temperature = Number.isFinite(Number(opts.temperature)) ? Number(opts.temperature) : preset.temperature;
  const mcpHint = extraTools.some((t) => String(t.function.name || '').startsWith('mcp_'))
    ? '已安装的 MCP 工具以 mcp_ 开头。需要外部能力时直接调用它们；工具返回错误就如实说明，不要编造结果。'
    : '';

  const messages = [
    { role: 'system', content: [toolPreset.system, mcpHint, customSystem].filter(Boolean).join('\n\n') },
    ...(Array.isArray(opts.messages) ? opts.messages.filter(Boolean) : []),
  ];
  let content = '';
  let steps = 0;

  for (let step = 0; step < maxSteps; step++) {
    steps = step + 1;
    const r = await provider.streamChat(messages, {
      tools,
      toolChoice: 'auto',
      temperature,
      onDelta: typeof opts.onDelta === 'function' ? opts.onDelta : undefined,
      signal: opts.signal,
    });

    content = r.content || content;
    if (!r.toolCalls || !r.toolCalls.length) {
      messages.push({ role: 'assistant', content: r.content || '' });
      return { content: r.content || '', messages, steps };
    }

    // 标准 OpenAI 协议：assistant 消息要带 tool_calls，随后每个工具结果用 role=tool 回填
    messages.push({
      role: 'assistant',
      content: r.content || null,
      tool_calls: r.toolCalls.map((t, i) => ({
        id: t.id || `call_${Date.now()}_${i}`,
        type: 'function',
        function: { name: t.function.name, arguments: t.function.arguments || '{}' },
      })),
    });

    for (const call of r.toolCalls) {
      const name = call.function && call.function.name;
      const args = parseArgs(call.function && call.function.arguments) || {};
      if (typeof opts.onTool === 'function') {
        try { opts.onTool({ phase: 'start', name, args }); } catch { /* ignore */ }
      }
      const result = await executeTool(call, { mcpCall: opts.mcpCall });
      if (typeof opts.onTool === 'function') {
        try { opts.onTool({ phase: 'end', name, args, result }); } catch { /* ignore */ }
      }
      messages.push({
        role: 'tool',
        tool_call_id: call.id || `call_${Date.now()}`,
        content: JSON.stringify(result),
      });
    }
  }

  const last = messages[messages.length - 1];
  return {
    content: content || (last && last.content) || '工具已经执行完，但模型没有给出最终总结。',
    messages,
    steps,
  };
}

module.exports = {
  runAgent,
  executeTool,
  AGENT_PRESETS,
  WRITE_PLUGIN_TOOL,
  WEB_FETCH_TOOL,
  fetchWebPage,
};
