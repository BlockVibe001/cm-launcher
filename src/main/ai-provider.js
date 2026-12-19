/**
 * ai-provider.js — 星云启动器统一 AI 请求层（MIT）
 *
 * 设计目标：
 * 1. 所有 OpenAI 兼容平台（DeepSeek / 豆包方舟 / 通义千问 / 智谱 / Kimi / OpenAI / Ollama…）
 *    共用同一套 baseUrl + apiKey + model 配置，加新平台只加一条预设。
 * 2. 同时支持普通对话、SSE 流式对话、原生 Function Calling（tools / tool_calls）。
 * 3. 错误统一成“状态码 + 地址 + 模型 + 平台原文 + 处理建议”，不把 Key 写进日志。
 *
 * 这个文件不依赖任何第三方 SDK，Node 18+ 的 fetch 就够；许可证保持 MIT。
 */

'use strict';

const CHAT_SUFFIX = /\/chat\/completions\/?$/i;
const AUDIO_SPEECH_SUFFIX = /\/audio\/speech\/?$/i;
const DEFAULT_TIMEOUT = 120000;

/** 常见平台预设；id 只用于前端展示和记忆，不参与请求 */
const PROVIDER_PRESETS = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'doubao', name: '字节豆包（火山方舟）', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-pro-32k' },
  { id: 'dashscope', name: '通义千问 Qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { id: 'moonshot', name: '月之暗面 Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
  { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant' },
  { id: 'gemini', name: 'Google Gemini（OpenAI 兼容）', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash' },
  { id: 'xai', name: 'xAI Grok', baseUrl: 'https://api.x.ai/v1', model: 'grok-beta' },
  { id: 'agnes', name: 'Agnes AI', baseUrl: 'https://apihub.agnes-ai.com/v1', model: 'agnes-2.5-pro' },
  { id: 'mistral', name: 'Mistral AI', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-large-latest' },
  { id: 'perplexity', name: 'Perplexity', baseUrl: 'https://api.perplexity.ai', model: 'sonar-pro' },
  { id: 'cohere', name: 'Cohere', baseUrl: 'https://api.cohere.ai/compatibility/v1', model: 'command-r-plus' },
  { id: 'deepinfra', name: 'DeepInfra', baseUrl: 'https://api.deepinfra.com/v1/openai', model: 'meta-llama/Meta-Llama-3.1-70B-Instruct' },
  { id: 'novita', name: 'Novita AI', baseUrl: 'https://api.novita.ai/v3/openai', model: 'meta-llama/llama-3.1-70b-instruct' },
  { id: 'baichuan', name: '百川大模型', baseUrl: 'https://api.baichuan-ai.com/v1', model: 'Baichuan4' },
  { id: 'minimax', name: 'MiniMax', baseUrl: 'https://api.minimax.chat/v1', model: 'abab6.5s-chat' },
  { id: 'spark', name: '讯飞星火', baseUrl: 'https://spark-api-open.xf-yun.com/v1', model: 'generalv3.5' },
  { id: 'hunyuan', name: '腾讯混元', baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'hunyuan-turbos-latest' },
  { id: 'qianfan', name: '百度文心', baseUrl: 'https://qianfan.baidubce.com/v2', model: 'ernie-4.0-8k' },
  { id: 'stepfun', name: '阶跃星辰', baseUrl: 'https://api.stepfun.com/v1', model: 'step-2-16k' },
  { id: 'githubmodels', name: 'GitHub Models', baseUrl: 'https://models.inference.ai.azure.com', model: 'gpt-4o-mini' },
  { id: 'nvidia', name: 'NVIDIA NIM', baseUrl: 'https://integrate.api.nvidia.com/v1', model: 'meta/llama-3.1-70b-instruct' },
  { id: 'cerebras', name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', model: 'llama-3.3-70b' },
  { id: 'sambanova', name: 'SambaNova', baseUrl: 'https://api.sambanova.ai/v1', model: 'Meta-Llama-3.1-70B-Instruct' },
  { id: 'lmstudio', name: 'LM Studio 本地', baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model' },
  { id: 'vllm', name: 'vLLM 本地', baseUrl: 'http://127.0.0.1:8000/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
  { id: 'ollama', name: 'Ollama 本地', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
];

function safeUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    ['key', 'api_key', 'token', 'access_token'].forEach((k) => u.searchParams.delete(k));
    return u.toString();
  } catch {
    return String(raw || '');
  }
}

function normalizeBaseUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) throw new ProviderError('请先填写接口地址 Base URL，例如 https://api.deepseek.com/v1');
  if (!/^https?:\/\//i.test(s)) throw new ProviderError('接口地址必须以 http:// 或 https:// 开头');
  s = s.replace(/[?#].*$/, '').replace(/\/+$/, '');
  s = s.replace(CHAT_SUFFIX, '').replace(AUDIO_SPEECH_SUFFIX, '').replace(/\/+$/, '');
  s = s.replace(/(\/v1)(?:\/v1)+$/i, '$1');
  try {
    const u = new URL(s);
    if (!u.pathname || u.pathname === '/') s = `${s}/v1`;
  } catch {
    throw new ProviderError('接口地址格式无效，请检查空格或中文标点');
  }
  return s;
}

function extractErrorDetail(raw) {
  const text = String(raw || '').trim();
  if (!text) return '(空响应体)';
  try {
    const j = JSON.parse(text);
    const err = j.error && typeof j.error === 'object' ? j.error : j;
    const msg = (err && (err.message || err.msg || err.detail)) || j.message || j.msg || j.detail;
    if (typeof msg === 'string' && msg.trim()) return `${msg.trim()}\n原始响应：${text.slice(0, 800)}`;
  } catch { /* 不是 JSON */ }
  return text.slice(0, 800);
}

function hintFor(status, body, model) {
  const b = String(body || '');
  if (status === 401 || status === 403) return '检查 Key 是否过期、平台是否允许当前 IP/客户端调用；中转站还可能按分组限制模型。';
  if (status === 404) return 'Base URL 或路径可能不对：一般以 /v1 结尾，程序会请求 /chat/completions。';
  if (status === 402) return '账户余额不足，或该模型免费额度已用完。';
  if (status === 429) return '被限流或并发超限，稍后重试或查看平台配额。';
  if (status === 400 && /model/i.test(b)) return `平台不接受模型名「${model || ''}」，请填写平台文档里的确切模型 ID。`;
  if (status === 400) return '请求参数不被平台接受，请看原始响应；常见原因是模型不支持 temperature / tools / max_tokens。';
  if (status >= 500) return '平台或上游异常，稍后重试；持续出现请联系平台。';
  return '请把原始响应发给平台客服，并核对 Base URL、模型名与 Key。';
}

class ProviderError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = extra.status || 0;
    this.url = extra.url || '';
    this.body = extra.body || '';
    this.model = extra.model || '';
  }
}

class AIProvider {
  /**
   * @param {{baseUrl:string, apiKey:string, model:string, timeout?:number, headers?:object}} cfg
   */
  constructor(cfg = {}) {
    this.baseUrl = normalizeBaseUrl(cfg.baseUrl);
    this.apiKey = String(cfg.apiKey || '').trim();
    this.model = String(cfg.model || '').trim();
    this.timeout = Number(cfg.timeout) > 0 ? Number(cfg.timeout) : DEFAULT_TIMEOUT;
    this.extraHeaders = cfg.headers && typeof cfg.headers === 'object' ? cfg.headers : {};
    if (!this.apiKey) throw new ProviderError('请先填写 API Key');
    if (!this.model) throw new ProviderError('请先填写模型名 model');
  }

  headers(extra = {}) {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
      ...this.extraHeaders,
      ...extra,
    };
  }

  /** 统一 fetch：超时、网络错误、HTTP 错误都转成可读异常 */
  async request(path, opts = {}) {
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const timeout = Number(opts.timeout) > 0 ? Number(opts.timeout) : this.timeout;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    const outer = opts.signal;
    if (outer) {
      if (outer.aborted) ctrl.abort();
      else outer.addEventListener('abort', () => ctrl.abort(), { once: true });
    }
    let res;
    try {
      res = await fetch(url, {
        method: opts.method || 'GET',
        headers: this.headers(opts.headers),
        body: opts.body,
        signal: ctrl.signal,
      });
    } catch (e) {
      const isTimeout = e && (e.name === 'AbortError' || /timeout/i.test(e.message || ''));
      throw new ProviderError(
        isTimeout
          ? `AI 请求超时（${Math.round(timeout / 1000)} 秒无响应）\n请求地址：${safeUrl(url)}`
          : `AI 请求失败（网络错误）：${(e && e.message) || e}\n请求地址：${safeUrl(url)}`,
        { url, model: this.model }
      );
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new ProviderError(
        [
          `AI 接口返回 ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`,
          `请求地址：${safeUrl(url)}`,
          `模型：${this.model}`,
          `平台返回：${extractErrorDetail(body).replace(this.apiKey, '***')}`,
          `处理建议：${hintFor(res.status, body, this.model)}`,
        ].join('\n'),
        { status: res.status, url, body, model: this.model }
      );
    }
    return res;
  }

  static pickContent(data) {
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    if (!choice) return '';
    const msg = choice.message || {};
    if (typeof msg.content === 'string' && msg.content.trim()) return msg.content;
    if (Array.isArray(msg.content)) {
      return msg.content.map((p) => (typeof p === 'string' ? p : (p && (p.text || '')) || '')).join('');
    }
    if (typeof choice.text === 'string') return choice.text;
    return '';
  }

  /**
   * 非流式对话，支持原生 tools。
   * @returns {Promise<{content:string, toolCalls:Array, raw:any}>}
   */
  async chat(messages, opts = {}) {
    const payload = { model: this.model, messages };
    if (opts.temperature !== undefined) payload.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) payload.max_tokens = opts.maxTokens;
    if (Array.isArray(opts.tools) && opts.tools.length) {
      payload.tools = opts.tools;
      payload.tool_choice = opts.toolChoice || 'auto';
    }
    const res = await this.request('/chat/completions', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: opts.signal,
      timeout: opts.timeout,
    });
    const rawText = await res.text();
    let data;
    try { data = JSON.parse(rawText); } catch {
      throw new ProviderError(`AI 返回的不是 JSON\n返回原文：${rawText.slice(0, 800)}`, { url: this.baseUrl });
    }
    const message = (data.choices && data.choices[0] && data.choices[0].message) || {};
    return {
      content: AIProvider.pickContent(data),
      toolCalls: Array.isArray(message.tool_calls) ? message.tool_calls : [],
      raw: data,
    };
  }

  /**
   * SSE 流式对话。
   * onDelta(text) 会被逐段调用；最终返回完整 content + toolCalls。
   */
  async streamChat(messages, opts = {}) {
    const payload = { model: this.model, messages, stream: true };
    if (opts.temperature !== undefined) payload.temperature = opts.temperature;
    if (opts.maxTokens !== undefined) payload.max_tokens = opts.maxTokens;
    if (Array.isArray(opts.tools) && opts.tools.length) {
      payload.tools = opts.tools;
      payload.tool_choice = opts.toolChoice || 'auto';
    }
    const res = await this.request('/chat/completions', {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: { Accept: 'text/event-stream' },
      signal: opts.signal,
      timeout: opts.timeout,
    });
    if (!res.body) throw new ProviderError('当前运行环境不支持流式响应');

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let full = '';
    const toolMap = new Map();

    const consumeLine = (line) => {
      const s = line.trim();
      if (!s || !s.startsWith('data:')) return;
      const data = s.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let obj;
      try { obj = JSON.parse(data); } catch { return; }
      const delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
      if (!delta) return;
      if (typeof delta.content === 'string' && delta.content) {
        full += delta.content;
        if (typeof opts.onDelta === 'function') opts.onDelta(delta.content, full);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number(tc.index) || 0;
          const prev = toolMap.get(idx) || { id: '', type: 'function', function: { name: '', arguments: '' } };
          if (tc.id) prev.id = tc.id;
          if (tc.function) {
            if (tc.function.name) prev.function.name += tc.function.name;
            if (tc.function.arguments) prev.function.arguments += tc.function.arguments;
          }
          toolMap.set(idx, prev);
        }
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) consumeLine(line);
      }
      if (buffer) consumeLine(buffer);
    } finally {
      try { reader.releaseLock(); } catch { /* ignore */ }
    }

    return {
      content: full,
      toolCalls: Array.from(toolMap.values()).filter((t) => t.function && t.function.name),
    };
  }

  async listModels() {
    const res = await this.request('/models', { method: 'GET', timeout: 15000 });
    const data = await res.json().catch(() => null);
    return data && Array.isArray(data.data)
      ? data.data.map((m) => m.id).filter(Boolean)
      : [];
  }

  /** 语音转写（OpenAI Whisper 兼容端点） */
  async transcribe(audioBuffer, opts = {}) {
    const boundary = `----XingyunBoundary${Math.random().toString(36).slice(2)}`;
    const fields = [
      ['model', opts.model || 'whisper-1'],
      ['language', opts.language || ''],
      ['response_format', opts.responseFormat || 'json'],
    ];
    const chunks = [];
    for (const [name, value] of fields) {
      if (!value) continue;
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
    }
    const filename = opts.filename || 'audio.wav';
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type:${opts.mime || 'audio/wav'}\r\n\r\n`));
    chunks.push(Buffer.isBuffer(audioBuffer) ? audioBuffer : Buffer.from(audioBuffer));
    chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
    const res = await this.request('/audio/transcriptions', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: Buffer.concat(chunks),
      timeout: opts.timeout || 60000,
    });
    const data = await res.json().catch(() => null);
    return { text: String((data && (data.text || data.result)) || '').trim(), language: (data && data.language) || '' };
  }

  /** OpenAI TTS（/audio/speech），返回 MP3 Buffer */
  async speech(text, opts = {}) {
    const payload = {
      model: opts.model || 'tts-1',
      input: String(text || '').slice(0, 4096),
      voice: opts.voice || 'alloy',
      response_format: opts.format || 'mp3',
      speed: Number(opts.speed) || 1,
    };
    if (opts.instructions) payload.instructions = String(opts.instructions).slice(0, 300);
    const res = await this.request('/audio/speech', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeout: opts.timeout || 60000,
    });
    return {
      buffer: Buffer.from(await res.arrayBuffer()),
      mime: payload.response_format === 'wav' ? 'audio/wav' : 'audio/mpeg',
    };
  }
}

function createProvider(cfg) {
  return new AIProvider(cfg);
}

module.exports = {
  AIProvider,
  ProviderError,
  createProvider,
  normalizeBaseUrl,
  PROVIDER_PRESETS,
  safeUrl,
  hintFor,
};
