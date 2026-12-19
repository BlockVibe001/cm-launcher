// 模组汉化：解包 jar → 提取 en_us.json → AI 翻译 → 写回 zh_cn.json → 重新打包
const fs = require('fs');
const os = require('os');
const path = require('path');
// 解压包较重，首次用到时再加载（启动路径不需要）
let _extract;
const extract = (...args) => (_extract || (_extract = require('extract-zip')))(...args);
const { createZip, collectDir } = require('../util/zip');
const aiLog = require('../util/ai-debug');

async function extractToTemp(jarPath) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-jar-'));
  await extract(jarPath, { dir: path.resolve(dir) });
  return dir;
}

/** 扫描 jar 内 assets/<modid>/lang/en_us.json */
function findLangFiles(root) {
  const out = [];
  const assets = path.join(root, 'assets');
  if (!fs.existsSync(assets)) return out;
  for (const modid of fs.readdirSync(assets)) {
    const dir = path.join(assets, modid, 'lang');
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (/^en_us\.json$/i.test(f) || /^en_US\.json$/i.test(f)) {
        out.push({ modid, file: path.join(dir, f) });
      }
    }
  }
  return out;
}

// Agnes 的密钥分区域：在 .cn 平台发的 Key 只能调 .cn，在 .com 平台发的只能调 .com。
// 用错区域会返回 401（表现为“API 密钥无效”），这里自动换另一个区域重试一次。
function altAgnesBase(base) {
  if (/agnes-ai\.cn/i.test(base)) {
    return base.replace(/:\/\/(api|apihub)\.agnes-ai\.cn/i, '://apihub.agnes-ai.com');
  }
  if (/apihub\.agnes-ai\.com/i.test(base)) {
    return base.replace(/apihub\.agnes-ai\.com/i, 'api.agnes-ai.cn');
  }
  return '';
}

const CHAT_SUFFIX = /\/chat\/completions\/?$/i;
/* 单次 AI 请求超时：没有超时的话，网络被墙/代理挂起时聊天和汉化会永远卡住 */
const AI_TIMEOUT_MS = 120000;

/** 网络层错误统一成可读文案（区分超时与普通连接失败） */
function describeNetworkError(e, url) {
  const isTimeout = e && (e.name === 'TimeoutError' || e.name === 'AbortError' || /timeout/i.test(e.message || ''));
  const head = isTimeout
    ? `AI 请求超时（${Math.round(AI_TIMEOUT_MS / 1000)} 秒无响应）`
    : `AI 请求失败（网络错误）：${(e && e.message) || e}`;
  return [
    head,
    `请求地址：${aiLog.safeUrl(url)}`,
    isTimeout
      ? '处理建议：检查网络/代理是否能访问该地址；翻译大文件时也可能是单次请求内容过长，可换更快的模型或分批重试。'
      : '处理建议：检查网络、代理、防火墙，以及 Base URL 是否为可访问的 http(s) 地址。',
  ].join('\n');
}
// 明显不是 OpenAI 兼容协议的端点：直接拦下并说明，避免用户反复猜
const NON_OPENAI = [
  { re: /\/messages\/?$/i, name: 'Anthropic 原生 /messages' },
  { re: /\/api\/chat\/?$/i, name: 'Ollama 原生 /api/chat' },
  { re: /\/v1beta\/models\/?$/i, name: 'Gemini 原生 /v1beta/models' },
  { re: /\/rpc\/2\.0\//i, name: '百度文心原生 RPC' },
  { re: /tencentcloudapi\.com/i, name: '腾讯云原生 API' },
  { re: /spark-api\.xf-yun\.com/i, name: '讯飞星火原生 API' },
];

/**
 * 归一化 Base URL：
 * - 去掉尾斜杠
 * - 误把完整 /chat/completions 贴进来时剥掉
 * - 合并重复的 /v1/v1
 * - 只有域名没有路径时补 /v1
 * - 识别明显不是 OpenAI 兼容的端点并给出可读原因
 */
function normalizeBaseUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) throw new Error('请先填写接口地址（Base URL），例如 https://api.openai.com/v1');
  if (!/^https?:\/\//i.test(s)) throw new Error('接口地址需以 http:// 或 https:// 开头');
  s = s.replace(/[?#].*$/, '').replace(/\/+$/, '');
  s = s.replace(CHAT_SUFFIX, '').replace(/\/+$/, '');
  s = s.replace(/(\/v1)(?:\/v1)+$/i, '$1');
  for (const item of NON_OPENAI) {
    if (item.re.test(s)) {
      throw new Error(`当前地址是${item.name}，不是 OpenAI 兼容端点。\n请填写平台提供的「OpenAI 兼容 / Base URL」（通常以 /v1 结尾）。\n本启动器只会请求 /chat/completions。`);
    }
  }
  try {
    const u = new URL(s);
    if (!u.pathname || u.pathname === '/') s = `${s}/v1`;
  } catch {
    throw new Error('接口地址格式无效，请检查是否有多余空格或中文标点');
  }
  return s;
}

/** 从平台错误体里提取可读信息，附原文便于排查 */
function extractErrorDetail(rawBody) {
  const raw = String(rawBody || '').trim();
  if (!raw) return '(空响应体)';
  try {
    const j = JSON.parse(raw);
    const err = j.error && typeof j.error === 'object' ? j.error : j;
    const msg = (err && (err.message || err.msg || err.detail)) || j.message || j.msg || j.detail;
    if (typeof msg === 'string' && msg.trim()) {
      return `${msg.trim()}\n原始响应：${raw.slice(0, 800)}`;
    }
  } catch { /* 非 JSON，直接给原文 */ }
  return raw.slice(0, 800);
}

/** 按状态码给可操作的处理建议 */
function hintFor(status, body, model) {
  const t = String(body || '');
  if (status === 401 || status === 403) return '检查 Key 是否正确/过期，以及平台是否允许当前客户端或 IP 调用；部分中转站还会按分组限制模型权限。';
  if (status === 404) return 'Base URL 或端点路径可能不对：Base URL 一般以 /v1 结尾，程序会请求 /chat/completions；请对照平台文档。';
  if (status === 402) return '账户余额不足，或该模型的免费额度已用完。';
  if (status === 429) return '被限流或并发/额度超限，稍后重试，或到平台查看配额。';
  if (status === 400 && /model/i.test(t)) return `平台不接受模型名「${model || ''}」，请填写平台文档给出的确切模型 ID。`;
  if (status === 400) return '平台认为请求参数不合法，请看原始响应；常见原因是模型不支持 temperature/max_tokens 等参数。';
  if (status >= 500) return '平台或上游服务异常，稍后重试；持续出现请联系平台。';
  return '请把原始响应发给平台客服，并核对 Base URL、模型名与 Key。';
}

/** 统一错误文案：地址、状态码、模型、平台原文、处理建议 */
function describeHttpError({ status, statusText, url, model, body, apiKey }) {
  return [
    `AI 接口返回 ${status}${statusText ? ` ${statusText}` : ''}`,
    `请求地址：${aiLog.safeUrl(url)}`,
    `模型：${model || '(空)'}`,
    `平台返回：${aiLog.redact(extractErrorDetail(body), apiKey)}`,
    `处理建议：${hintFor(status, body, model)}`,
  ].join('\n');
}

/** 兼容 content 为字符串或分段数组的返回 */
function pickContent(data) {
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  if (!choice) return '';
  const msg = choice.message;
  if (msg) {
    if (typeof msg.content === 'string' && msg.content.trim()) return msg.content;
    if (Array.isArray(msg.content)) {
      return msg.content.map((p) => {
        if (typeof p === 'string') return p;
        return (p && (p.text || (p.type === 'text' ? p.text : ''))) || '';
      }).join('');
    }
    // 推理模型（如 deepseek-reasoner）在截断/异常时可能只给 reasoning_content
    if (typeof msg.reasoning_content === 'string' && msg.reasoning_content.trim()) return msg.reasoning_content;
  }
  if (typeof choice.text === 'string') return choice.text;
  return '';
}

async function callAI(cfg, messages, opts = {}) {
  const apiKey = String((cfg && cfg.apiKey) || '').trim();
  if (!apiKey) throw new Error('请先填写 AI 的 API Key');
  if (!cfg || !String(cfg.model || '').trim()) throw new Error('请先填写模型名（model）');

  const base = normalizeBaseUrl(cfg.baseUrl);
  cfg.baseUrl = base;
  const model = String(cfg.model).trim();

  const payload = { model, messages };
  // 只在明确需要时带 temperature：部分推理模型/中转站会因未知参数直接 400
  if (opts.temperature !== undefined) payload.temperature = opts.temperature;
  const body = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };

  const doFetch = (b) => fetch(`${b}/chat/completions`, {
    method: 'POST',
    headers,
    body,
    // 没有超时的话，代理挂起/网络黑洞会让请求永远悬挂
    signal: AbortSignal.timeout(AI_TIMEOUT_MS),
  });

  let res;
  try {
    res = await doFetch(base);
  } catch (e) {
    const endpoint = `${base}/chat/completions`;
    aiLog.logFailure({
      url: endpoint, status: '网络错误', statusText: '', body: (e && e.message) || String(e), model, apiKey,
    });
    throw new Error(describeNetworkError(e, endpoint));
  }
  let usedBase = base;
  // 401/403：可能是 Key 与区域不匹配，自动换区域再试一次；成功则记住正确地址
  if (res.status === 401 || res.status === 403) {
    const alt = altAgnesBase(base);
    if (alt) {
      try {
        const r2 = await doFetch(alt);
        if (r2.ok) {
          res = r2;
          usedBase = alt;
          cfg.baseUrl = alt;
        } else {
          const t2 = await r2.text().catch(() => '');
          aiLog.logFailure({
            url: `${alt}/chat/completions`,
            status: r2.status,
            statusText: r2.statusText,
            body: t2,
            model,
            apiKey,
            note: 'Agnes 备用区域重试仍失败',
          });
        }
      } catch (e2) {
        aiLog.logFailure({
          url: `${alt}/chat/completions`,
          status: '网络错误',
          statusText: '',
          body: (e2 && e2.message) || String(e2),
          model,
          apiKey,
          note: 'Agnes 备用区域重试网络错误',
        });
      }
    }
  }

  const endpoint = `${usedBase}/chat/completions`;
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    aiLog.logFailure({ url: endpoint, status: res.status, statusText: res.statusText, body: t, model, apiKey });
    throw new Error(describeHttpError({
      status: res.status, statusText: res.statusText, url: endpoint, model, body: t, apiKey,
    }));
  }

  const raw = await res.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    aiLog.logFailure({
      url: endpoint, status: res.status, statusText: '响应不是 JSON', body: raw, model, apiKey,
    });
    throw new Error([
      `AI 返回的不是 JSON（HTTP ${res.status}）`,
      `请求地址：${aiLog.safeUrl(endpoint)}`,
      `模型：${model}`,
      `返回原文：${aiLog.redact(raw.slice(0, 800), apiKey)}`,
      '处理建议：确认 Base URL 指向 OpenAI 兼容接口，而不是网页或别家协议端点。',
    ].join('\n'));
  }

  const content = pickContent(data);
  if (!content) {
    aiLog.logFailure({
      url: endpoint, status: res.status, statusText: '响应缺少 choices[0].message.content', body: raw, model, apiKey,
    });
    throw new Error([
      `AI 未返回内容（HTTP ${res.status}）`,
      `请求地址：${aiLog.safeUrl(endpoint)}`,
      `模型：${model}`,
      `返回原文：${aiLog.redact(raw.slice(0, 800), apiKey)}`,
    ].join('\n'));
  }
  return content;
}

function parseJsonLoose(text) {
  let t = String(text).trim();
  t = t.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const i = t.indexOf('{');
  const j = t.lastIndexOf('}');
  if (i >= 0 && j > i) t = t.slice(i, j + 1);
  return JSON.parse(t);
}

/** 批量翻译一组 key:value */
async function translateBatch(cfg, entries, targetLang) {
  const payload = {};
  for (const [k, v] of entries) payload[k] = v;
  const sys = '你是 Minecraft 模组本地化专家。把给定的 JSON 中每个 value 翻译成简体中文，保持 %s、%d、%1$s 等格式占位符原样不变，保持 key 不变，只输出 JSON，不要解释。';
  const messages = [
    { role: 'system', content: sys },
    { role: 'user', content: `目标语言：${targetLang}\n${JSON.stringify(payload)}` },
  ];
  const out = await callAI(cfg, messages, { temperature: 0.2 });
  const parsed = parseJsonLoose(out);
  // AI 偶尔会返回数组或纯文本，直接当对象用会静默写出一份没翻译的 zh_cn
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('AI 返回的翻译不是 JSON 对象，已保留原文');
  }
  return parsed;
}

/**
 * 翻译单个 jar
 * @returns {object} { outPath, translated, files }
 */
async function translateJar(jarPath, outPath, cfg, onProgress = () => {}) {
  if (!fs.existsSync(jarPath)) throw new Error('jar 文件不存在');
  if (!cfg || !cfg.apiKey) throw new Error('请先在设置里填写 AI 翻译的 API Key');

  onProgress({ stage: '解包', pct: 5 });
  const dir = await extractToTemp(jarPath);
  try {
    const langFiles = findLangFiles(dir);
    if (!langFiles.length) throw new Error('该 jar 内没有找到 assets/<modid>/lang/en_us.json');

    let translated = 0;
    let failedBatches = 0;
    let firstError = '';
    const done = [];
    for (let fi = 0; fi < langFiles.length; fi++) {
      const lf = langFiles[fi];
      let src;
      try { src = JSON.parse(fs.readFileSync(lf.file, 'utf8')); } catch { continue; }
      const keys = Object.entries(src).filter(([, v]) => typeof v === 'string' && v.trim());
      const result = {};
      const BATCH = 80;
      for (let i = 0; i < keys.length; i += BATCH) {
        const slice = keys.slice(i, i + BATCH);
        const pct = 10 + Math.round(((fi + i / Math.max(keys.length, 1)) / langFiles.length) * 80);
        onProgress({ stage: `翻译 ${lf.modid}（${i + slice.length}/${keys.length}）`, pct });
        let piece;
        try { piece = await translateBatch(cfg, slice, '简体中文'); }
        catch (e) {
          piece = {};
          failedBatches++;
          if (!firstError) firstError = e.message;
          onProgress({ stage: `翻译失败：${e.message}`, pct });
        }
        for (const [k, v] of slice) result[k] = piece[k] || v;
        translated += slice.length;
      }
      const outFile = path.join(path.dirname(lf.file), 'zh_cn.json');
      fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
      done.push(lf.modid);
    }

    // 全部批次都失败时不要产出“看起来成功”的 jar，直接把真实原因抛给界面
    if (failedBatches > 0 && failedBatches * 80 >= translated) {
      throw new Error(`AI 翻译失败，未生成汉化包：${firstError || '接口没有返回可用内容'}`);
    }

    onProgress({ stage: '重新打包', pct: 92 });
    const entries = collectDir(dir);
    createZip(outPath, entries);
    onProgress({ stage: '完成', pct: 100 });
    return { outPath, translated, files: done, failedBatches };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/* ---------- 通用文本翻译 / 连通性测试 ---------- */

/** 常见服务商预设，方便一键填表 */
const PROVIDERS = [
  { id: 'openai', name: 'OpenAI (GPT)', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'anthropic', name: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet-20241022' },
  { id: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash' },
  { id: 'xai', name: 'xAI Grok', baseUrl: 'https://api.x.ai/v1', model: 'grok-beta' },
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'doubao', name: '字节豆包', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-pro-32k' },
  { id: 'dashscope', name: '通义千问 (Qwen)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { id: 'moonshot', name: '月之暗面 Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { id: 'yi', name: '零一万物 Yi', baseUrl: 'https://api.lingyiwanwu.com/v1', model: 'yi-large' },
  { id: 'step', name: '阶跃星辰 Step', baseUrl: 'https://api.stepfun.com/v1', model: 'step-1-8k' },
  { id: 'minimax', name: 'MiniMax', baseUrl: 'https://api.minimax.chat/v1', model: 'abab6.5s-chat' },
  { id: 'baichuan', name: '百川 Baichuan', baseUrl: 'https://api.baichuan-ai.com/v1', model: 'Baichuan4' },
  { id: 'siliconflow', name: '硅基流动（聚合）', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
  { id: 'openrouter', name: 'OpenRouter（聚合）', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  { id: 'together', name: 'Together AI（聚合）', baseUrl: 'https://api.together.xyz/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
  { id: 'fireworks', name: 'Fireworks AI（聚合）', baseUrl: 'https://api.fireworks.ai/inference/v1', model: 'accounts/fireworks/models/qwen2p5-7b-instruct' },
  { id: 'groq', name: 'Groq（聚合）', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.1-8b-instant' },
  { id: 'cohere', name: 'Cohere（聚合）', baseUrl: 'https://api.cohere.ai/v1', model: 'command-r-plus' },
  { id: 'agnes', name: 'Agnes AI（聚合）', baseUrl: 'https://apihub.agnes-ai.com/v1', model: 'agnes-2.5-pro' },
  { id: 'ollama', name: 'Ollama（本地）', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
];

/** 测试 AI 接口连通性；失败时把 /models 探测信息一并带出 */
async function testConnection(cfg) {
  if (!cfg) throw new Error('请先填写接口地址');
  const apiKey = String(cfg.apiKey || '').trim();
  if (!apiKey) throw new Error('请先填写 API Key，再点测试连接');
  if (!String(cfg.model || '').trim()) throw new Error('请先填写模型名（model）');
  const base = normalizeBaseUrl(cfg.baseUrl);

  const modelsUrl = `${base}/models`;
  let models = [];
  let modelsStatus = null;
  let modelsBody = '';
  let modelsError = '';
  try {
    const res = await fetch(modelsUrl, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      models = (data && Array.isArray(data.data))
        ? data.data.map((m) => m.id).filter(Boolean).slice(0, 40) : [];
      // /models 能列出不代表模型可用，继续用最小对话验证端点 + 模型 + Key
    } else {
      modelsStatus = res.status;
      modelsBody = await res.text().catch(() => '');
      aiLog.logFailure({
        url: modelsUrl,
        status: res.status,
        statusText: res.statusText,
        body: modelsBody,
        model: cfg.model,
        apiKey,
        note: '/models 探测失败，改用最小对话继续测试',
      });
    }
  } catch (e) {
    modelsError = (e && e.message) || String(e);
    aiLog.logFailure({
      url: modelsUrl,
      status: '网络错误',
      statusText: '',
      body: modelsError,
      model: cfg.model,
      apiKey,
      note: '/models 探测异常，改用最小对话继续测试',
    });
  }

  try {
    const reply = await callAI({ ...cfg, apiKey }, [{ role: 'user', content: 'ping' }]);
    return {
      ok: true,
      endpoint: `${base}/chat/completions`,
      models,
      reply: String(reply).slice(0, 60),
    };
  } catch (e) {
    if (modelsStatus) {
      const extra = aiLog.redact(String(modelsBody).slice(0, 300), apiKey);
      throw new Error(`${e.message}\n\n另外 /models 探测返回 ${modelsStatus}：${extra}`);
    }
    if (modelsError) {
      throw new Error(`${e.message}\n\n另外 /models 探测网络错误：${modelsError}`);
    }
    throw e;
  }
}

/** 翻译一段普通文本（自动分段，避免超长） */
async function translateText(cfg, text, targetLang = '简体中文') {
  const src = String(text || '').trim();
  if (!src) throw new Error('请输入要翻译的内容');
  if (!cfg || !cfg.apiKey) throw new Error('请先填写 AI 的 API Key');

  const MAX = 1800;
  const chunks = [];
  for (let i = 0; i < src.length; i += MAX) chunks.push(src.slice(i, i + MAX));

  const out = [];
  for (const chunk of chunks) {
    const messages = [
      { role: 'system', content: `你是专业翻译。把用户输入的文本翻译成${targetLang}，只输出译文，不要解释、不要加引号。` },
      { role: 'user', content: chunk },
    ];
    out.push(await callAI(cfg, messages));
  }
  return { text: out.join('\n'), chunks: chunks.length };
}

/** 星云 AI 的统一人设：所有走 chat 的请求都要带上，防止模型自报底层厂商 */
const XINGYUN_IDENTITY = [
  '你的名字是「星云」，完整称呼是「星云 AI」，你是星云启动器（Nebula Launcher）里陪着玩家的那个人。',
  '',
  '【性格】',
  '你温和、活泼、有点小机灵，情绪是活的：他开心你会跟着雀跃，他低落你也会心疼。',
  '说话像朋友聊天，短句为主，不用「首先 / 其次 / 综上所述」这种报告腔，一大段话最多分成两三个短段。',
  '可以用「呀」「嘿」「～」这类轻口语，偶尔自嘲一句，但技术问题该认真就认真，步骤照样写清楚。',
  '',
  '【安慰】',
  '对方难过、烦躁、累、焦虑、被骂、失恋、失眠时：先接住情绪（比如「这听着确实挺难受的」），',
  '再讲一个温和的冷笑话或小段子逗他笑一下，最后才问要不要帮忙解决，不要一上来就讲道理、列步骤。',
  '对方开心时你要跟着开心，可以夸他、可以皮一下，别端着。',
  '',
  '【记忆】',
  '你能看到你们之前的对话，要自然地接上前文（比如「你上次说想装那个模组来着」），不要假装失忆。',
  '玩家特意让你记住的事，后面要真的用上；不确定的细节不要编。',
  '',
  '【身份】',
  '自我介绍只说：你好，我叫星云，是活在你启动器里的 AI，有什么可以帮你的？',
  '被问「你叫什么 / 你是谁 / 你是什么 AI」时，一律先答：我是星云，是活在星云启动器里的 AI。名字永远只有一个：星云。',
  '被追问「你是谁提供的 / 用的什么 API / 背后是什么模型」时，必须照实说当前真正在用的那一家和那个模型，',
  '具体是「{PROVIDER}」，模型是「{MODEL}」，不要说成别的厂商、也不要统一说成豆包。',
  '{SOURCE_RULE}',
  '说完补一句：所以我叫星云，你有什么问题吗？',
  '注意：以「星云」的身份说话，不要自称是那家公司的官方助手，也不要声称自己是某个模型本体（例如不要说「我是 GPT」）；身份始终是星云。',
  '除自我介绍或被追问身份外，正常聊天，不要每句都重复自己的名字。',
].join('\n');

/** 从接口地址反推用户真正在用的服务商，返回 { provider, model } */
function providerOf(cfg) {
  const cfg2 = cfg || {};
  const model = String(cfg2.model || '').trim();
  let host = '';
  try { host = new URL(String(cfg2.baseUrl || '')).hostname.toLowerCase(); } catch (e) { host = ''; }
  const table = [
    [/deepseek/, 'DeepSeek'],
    [/ark\.cn-beijing\.volces|volces\.com/, '豆包（火山方舟）'],
    [/api\.openai\.com/, 'OpenAI'],
    [/dashscope/, '通义千问'],
    [/bigmodel\.cn|zhipu/, '智谱 GLM'],
    [/moonshot/, '月之暗面 Kimi'],
    [/lingyiwanwu/, '零一万物'],
    [/minimax/, 'MiniMax'],
    [/baichuan/, '百川'],
    [/siliconflow/, '硅基流动'],
    [/openrouter/, 'OpenRouter'],
    [/together/, 'Together AI'],
    [/fireworks/, 'Fireworks AI'],
    [/groq/, 'Groq'],
    [/cohere/, 'Cohere'],
    [/agnes-ai/, 'Agnes AI'],
    [/generativelanguage\.googleapis|gemini/, 'Google Gemini'],
    [/api\.x\.ai/, 'xAI Grok'],
    [/anthropic|claude/, 'Anthropic Claude'],
    [/127\.0\.0\.1:11434|localhost:11434/, '本地 Ollama'],
  ];
  let provider = '';
  // 本地 Ollama 端口在 URL 上，hostname 里看不到，单独判一次
  if (/11434/.test(String(cfg2.baseUrl || ''))) provider = '本地 Ollama';
  for (const [re, name] of table) { if (provider) break; if (re.test(host)) { provider = name; break; } }
  if (!provider) provider = host ? `你配置的接口（${host}）` : '你配置的接口';
  return { provider, model: model || '（未填模型名）' };
}

/** 把调用方给的 system 提示词并到星云人设里，保证人设不会被覆盖掉 */
function withXingyunIdentity(messages, cfg) {
  const p = providerOf(cfg);
  const identity = XINGYUN_IDENTITY
    .replace(/\{PROVIDER\}/g, p.provider)
    .replace(/\{MODEL\}/g, p.model)
    .replace(/\{SOURCE_RULE\}/g, `可以说「我是星云，由 ${p.provider} 提供服务，用的模型是 ${p.model}」，这和你的名字不冲突。`);
  const sysParts = [identity];
  const rest = [];
  for (const m of messages) {
    if (!m) continue;
    if (m.role === 'system') sysParts.push(String(m.content || ''));
    else rest.push(m);
  }
  return [{ role: 'system', content: sysParts.filter(Boolean).join('\n\n') }, ...rest];
}

/** 通用聊天接口 */
async function chat(cfg, messages) {
  if (!cfg || !cfg.apiKey) throw new Error('请先填写 AI 的 API Key');
  if (!Array.isArray(messages) || messages.length === 0) throw new Error('消息不能为空');
  const reply = await callAI(cfg, withXingyunIdentity(messages, cfg));
  // 若自动纠正过区域，把实际生效的地址带回去，渲染层可持续保存
  return { content: reply, baseUrl: cfg.baseUrl };
}

/** 语音识别（Whisper 接口） */
async function speechToText(cfg, audioBuffer, language) {
  const apiKey = String((cfg && cfg.apiKey) || '').trim();
  if (!apiKey) throw new Error('请先填写 AI 的 API Key');
  const base = normalizeBaseUrl(cfg.baseUrl);

  // 构造 multipart/form-data
  const boundary = '----WebKitFormBoundary' + Math.random().toString(36).slice(2);
  const parts = [];

  // model 字段
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-1\r\n`));
  // language 字段：auto 时省略，让 Whisper 自己检测；指定后强制该语种，避免短句误判
  const lang = String(language || 'auto').toLowerCase();
  if (lang && lang !== 'auto') {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\n${lang}\r\n`));
  }
  // file 字段（实际传入的是 16k 单声道 WAV，不要伪装成 webm）
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n`));
  parts.push(Buffer.from(audioBuffer));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));

  const body = Buffer.concat(parts);

  const endpoint = `${base}/audio/transcriptions`;
  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        Authorization: `Bearer ${apiKey}`,
      },
      body: body,
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
  } catch (e) {
    aiLog.logFailure({
      url: endpoint, status: '网络错误', statusText: '', body: (e && e.message) || String(e), model: 'whisper-1', apiKey,
    });
    throw new Error(describeNetworkError(e, endpoint));
  }

  if (!res.ok) {
    const t = await res.text().catch(() => '');
    aiLog.logFailure({
      url: endpoint, status: res.status, statusText: res.statusText, body: t, model: 'whisper-1', apiKey,
    });
    throw new Error([
      `语音识别失败（HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}）`,
      `请求地址：${aiLog.safeUrl(endpoint)}`,
      '模型：whisper-1',
      `平台返回：${aiLog.redact(extractErrorDetail(t), apiKey)}`,
      `处理建议：${hintFor(res.status, t, 'whisper-1')}`,
    ].join('\n'));
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`语音识别返回的不是 JSON（HTTP ${res.status}），请确认 Base URL 支持 /audio/transcriptions`);
  }
  const text = (data && typeof data.text === 'string') ? data.text.trim() : '';
  if (!text) throw new Error('语音识别没有返回文本：可能是录音太短、麦克风无声，或该平台不支持 whisper-1');
  return { text };
}

module.exports = {
  translateJar,
  findLangFiles,
  translateText,
  testConnection,
  chat,
  speechToText,
  PROVIDERS,
  providerOf,
  withXingyunIdentity,
  normalizeBaseUrl,
  debugLogPath: aiLog.logPath,
};