/**
 * tts-service.js — 星云 AI 拟真朗读服务
 *
 * 朗读通道按优先级：
 * 1. 用户自己填了 OpenAI 兼容 /audio/speech 或 Azure Key：走用户配置（BYOK）。
 * 2. 没填 Key，或用户通道失败：自动走 Microsoft Edge 免费神经音色（免 Key、多语言、多音色）。
 *    Edge 通道由 `msedge-tts`（MIT）在服务端调用 Read Aloud 接口，不向客户端暴露任何 Key。
 * 3. 以上都失败：由渲染层回落到本地离线模型 / 系统语音。
 *
 * 这里只负责“文字 → 音频 Buffer/流”；分句与播放队列由渲染层负责，
 * 这样 AI 流式输出时每来一句就能先合成一句，不用等整段回答结束。
 */
'use strict';

const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const TTS_VOICES = [
  { id: 'nova', label: '温柔女声 · Nova', provider: 'openai', voice: 'nova', azure: 'zh-CN-XiaoxiaoNeural', lang: 'zh-CN' },
  { id: 'shimmer', label: '清亮女声 · Shimmer', provider: 'openai', voice: 'shimmer', azure: 'zh-CN-XiaoyiNeural', lang: 'zh-CN' },
  { id: 'onyx', label: '磁性男声 · Onyx', provider: 'openai', voice: 'onyx', azure: 'zh-CN-YunjianNeural', lang: 'zh-CN' },
  { id: 'echo', label: '沉稳男声 · Echo', provider: 'openai', voice: 'echo', azure: 'zh-CN-YunxiNeural', lang: 'zh-CN' },
  { id: 'alloy', label: '清朗少年 · Alloy', provider: 'openai', voice: 'alloy', azure: 'zh-CN-YunxiaNeural', lang: 'zh-CN' },
  { id: 'fable', label: '播报男声 · Fable', provider: 'openai', voice: 'fable', azure: 'zh-CN-YunyangNeural', lang: 'zh-CN' },
  // 微软免费 Read Aloud 自带的多语言神经音色：同一发音人可读中英日韩等，专门解决中英混读换人问题。
  { id: 'ava', label: '全球女声 · Ava（多语言）', provider: 'openai', voice: 'nova', azure: 'en-US-AvaMultilingualNeural', lang: 'mul', multilingual: true },
  { id: 'emma', label: '全球女声 · Emma（多语言）', provider: 'openai', voice: 'shimmer', azure: 'en-US-EmmaMultilingualNeural', lang: 'mul', multilingual: true },
  { id: 'andrew', label: '全球男声 · Andrew（多语言）', provider: 'openai', voice: 'onyx', azure: 'en-US-AndrewMultilingualNeural', lang: 'mul', multilingual: true },
  { id: 'brian', label: '全球男声 · Brian（多语言）', provider: 'openai', voice: 'echo', azure: 'en-US-BrianMultilingualNeural', lang: 'mul', multilingual: true },
  { id: 'seraphina', label: '全球女声 · Seraphina（多语言）', provider: 'openai', voice: 'shimmer', azure: 'de-DE-SeraphinaMultilingualNeural', lang: 'mul', multilingual: true },
  { id: 'vivienne', label: '全球女声 · Vivienne（多语言）', provider: 'openai', voice: 'alloy', azure: 'fr-FR-VivienneMultilingualNeural', lang: 'mul', multilingual: true },
  { id: 'florian', label: '全球男声 · Florian（多语言）', provider: 'openai', voice: 'fable', azure: 'de-DE-FlorianMultilingualNeural', lang: 'mul', multilingual: true },
  { id: 'remy', label: '全球男声 · Remy（多语言）', provider: 'openai', voice: 'onyx', azure: 'fr-FR-RemyMultilingualNeural', lang: 'mul', multilingual: true },
];

const DEFAULT_VOICE = 'nova';

/**
 * 同一批云端音色在 Edge 免费通道里必须是不同发音人。
 * 中文使用每个音色自带的 azure 音色；英文再各配一个不同音色；
 * 中英混合走 4 个多语言发音人，其他语种按性别给出同语种自然音色。
 */
const EDGE_EN_BY_ID = {
  nova: 'en-US-AriaNeural',
  shimmer: 'en-US-JennyNeural',
  onyx: 'en-US-GuyNeural',
  echo: 'en-US-BrianNeural',
  alloy: 'en-US-AvaNeural',
  fable: 'en-US-EmmaNeural',
};

const EDGE_LANG_FALLBACK = {
  'ja-JP': { female: 'ja-JP-NanamiNeural', male: 'ja-JP-KeitaNeural' },
  'ko-KR': { female: 'ko-KR-SunHiNeural', male: 'ko-KR-InJoonNeural' },
  'fr-FR': { female: 'fr-FR-DeniseNeural', male: 'fr-FR-HenriNeural' },
  'de-DE': { female: 'de-DE-KatjaNeural', male: 'de-DE-ConradNeural' },
  'es-ES': { female: 'es-ES-ElviraNeural', male: 'es-ES-AlvaroNeural' },
  'pt-BR': { female: 'pt-BR-FranciscaNeural', male: 'pt-BR-AntonioNeural' },
  'ru-RU': { female: 'ru-RU-SvetlanaNeural', male: 'ru-RU-DmitryNeural' },
  'ar-SA': { female: 'ar-SA-ZariyahNeural', male: 'ar-SA-HamedNeural' },
  'hi-IN': { female: 'hi-IN-SwaraNeural', male: 'hi-IN-MadhurNeural' },
  'th-TH': { female: 'th-TH-PremwadeeNeural', male: 'th-TH-NiwatNeural' },
  'it-IT': { female: 'it-IT-ElsaNeural', male: 'it-IT-DiegoNeural' },
  'vi-VN': { female: 'vi-VN-HoaiMyNeural', male: 'vi-VN-NamMinhNeural' },
  'tr-TR': { female: 'tr-TR-EmelNeural', male: 'tr-TR-AhmetNeural' },
  'id-ID': { female: 'id-ID-GadisNeural', male: 'id-ID-ArdiNeural' },
  'nl-NL': { female: 'nl-NL-FennaNeural', male: 'nl-NL-MaartenNeural' },
  'pl-PL': { female: 'pl-PL-ZofiaNeural', male: 'pl-PL-MarekNeural' },
  'sv-SE': { female: 'sv-SE-SofieNeural', male: 'sv-SE-MattiasNeural' },
  'da-DK': { female: 'da-DK-ChristelNeural', male: 'da-DK-JeppeNeural' },
  'nb-NO': { female: 'nb-NO-PernilleNeural', male: 'nb-NO-FinnNeural' },
  'fi-FI': { female: 'fi-FI-NooraNeural', male: 'fi-FI-HarriNeural' },
  'cs-CZ': { female: 'cs-CZ-VlastaNeural', male: 'cs-CZ-DaliborNeural' },
  'el-GR': { female: 'el-GR-AthinaNeural', male: 'el-GR-NestorasNeural' },
  'he-IL': { female: 'he-IL-HilaNeural', male: 'he-IL-AvriNeural' },
  'hu-HU': { female: 'hu-HU-NoemiNeural', male: 'hu-HU-TamasNeural' },
  'uk-UA': { female: 'uk-UA-PolinaNeural', male: 'uk-UA-OstapNeural' },
  'ro-RO': { female: 'ro-RO-IoanaNeural', male: 'ro-RO-EmilNeural' },
  'ms-MY': { female: 'ms-MY-YasminNeural', male: 'ms-MY-OsmanNeural' },
  'fil-PH': { female: 'fil-PH-BlessicaNeural', male: 'fil-PH-AngeloNeural' },
  'en-US': { female: 'en-US-AriaNeural', male: 'en-US-GuyNeural' },
};

function xmlEscape(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function voiceById(id) {
  return TTS_VOICES.find((v) => v.id === id) || TTS_VOICES.find((v) => v.id === DEFAULT_VOICE);
}

/**
 * 先按文字脚本判断中文/日文/韩文/俄文/阿拉伯文等；
 * 拉丁字母语言（英/法/德/西/葡/意/荷/土/越/印尼）再用 MIT 的 franc-min 做语言识别。
 * 这一步只影响“用哪个语种的发音人”，不会改写原文。
 */
function scriptLanguageOf(text) {
  const s = String(text || '');
  // 任何非拉丁文字里夹了英文单词，都按“混读”处理，交给同一个多语言发音人。
  if (/[A-Za-z]{2,}/.test(s) && /[\u0370-\u03ff\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(s)) return 'mul';
  if (/[\u3040-\u30ff]/.test(s)) return 'ja-JP';
  if (/[\uac00-\ud7af]/.test(s)) return 'ko-KR';
  if (/[\u0600-\u06ff]/.test(s)) return 'ar-SA';
  if (/[\u0400-\u04ff]/.test(s)) {
    return /[іїєґ]/i.test(s) ? 'uk-UA' : 'ru-RU';
  }
  if (/[\u0590-\u05ff]/.test(s)) return 'he-IL';
  if (/[\u0370-\u03ff]/.test(s)) return 'el-GR';
  if (/[\u4e00-\u9fff]/.test(s)) {
    // 中英混读必须走同一个多语言发音人，否则一句话里会中文一个声、英文一个声。
    return /[A-Za-z]{2,}/.test(s) ? 'mul' : 'zh-CN';
  }
  if (/[\u0e00-\u0e7f]/.test(s)) return 'th-TH';
  if (/[\u0900-\u097f]/.test(s)) return 'hi-IN';
  return 'latin';
}

const FRANC_TO_AZURE = {
  eng: 'en-US', fra: 'fr-FR', deu: 'de-DE', spa: 'es-ES', por: 'pt-BR',
  ita: 'it-IT', nld: 'nl-NL', tur: 'tr-TR', ind: 'id-ID', vie: 'vi-VN',
  pol: 'pl-PL', swe: 'sv-SE', dan: 'da-DK', nob: 'nb-NO', fin: 'fi-FI',
  ces: 'cs-CZ', ell: 'el-GR', heb: 'he-IL', hun: 'hu-HU', ukr: 'uk-UA',
  ron: 'ro-RO', msa: 'ms-MY', fil: 'fil-PH',
};
let francPromise = null;
function getFranc() {
  if (!francPromise) francPromise = import('franc-min').then((m) => m.franc).catch(() => null);
  return francPromise;
}

async function detectSpeechLang(text) {
  const script = scriptLanguageOf(text);
  if (script !== 'latin') return script;
  const s = String(text || '');
  if (/[\u1ea0-\u1ef9]/i.test(s)) return 'vi-VN';
  if (/[ğışçöü]/i.test(s) && /\b(bir|ve|için|merhaba|teşekkür|değil)\b/i.test(s)) return 'tr-TR';

  // 短句用停用词兜底；长句交给 franc-min，避免 “Bonjour” 这种短句被误判成别的语言。
  const lower = ` ${s.toLowerCase()} `;
  if (/\b(bonjour|merci|je|suis|vous|nous|une|voix|français|pour|avec)\b/.test(lower)) return 'fr-FR';
  if (/\b(hallo|ich|bin|das|ist|eine|stimme|deutsch|und|nicht)\b/.test(lower)) return 'de-DE';
  if (/\b(hola|soy|esta|una|voz|español|gracias|para|con)\b/.test(lower)) return 'es-ES';
  if (/\b(olá|ola|eu|sou|esta|uma|voz|português|obrigado)\b/.test(lower)) return 'pt-BR';
  if (/\b(ciao|sono|questa|voce|italiana|grazie|per)\b/.test(lower)) return 'it-IT';
  if (/\b(merhaba|teşekkür|bir|için|değil|ses)\b/.test(lower)) return 'tr-TR';
  if (/\b(terima kasih|saya|dan|untuk|dengan|suara)\b/.test(lower)) return 'id-ID';
  if (/\b(xin chào|cảm ơn|tôi|và|cho|tiếng việt)\b/.test(lower)) return 'vi-VN';

  if (s.trim().split(/\s+/).length >= 4) {
    const franc = await getFranc();
    if (franc) {
      try {
        const code = franc(s, { only: Object.keys(FRANC_TO_AZURE), minLength: 3 });
        if (FRANC_TO_AZURE[code]) return FRANC_TO_AZURE[code];
      } catch { /* ignore */ }
    }
  }
  return 'en-US';
}

function azureLanguageOf(text) {
  const script = scriptLanguageOf(text);
  return script === 'latin' ? 'en-US' : script;
}

function isMaleVoice(chosen) {
  return !!(chosen && (chosen.id === 'onyx' || chosen.id === 'echo' || chosen.id === 'fable' || chosen.id === 'andrew' || chosen.id === 'brian' || chosen.id === 'florian' || chosen.id === 'remy'));
}

function sameAzureLang(chosen, lang) {
  return !!(chosen && chosen.azure && chosen.lang && chosen.lang.toLowerCase() === String(lang).toLowerCase());
}

const MULTILINGUAL_FEMALE = 'en-US-AvaMultilingualNeural';
const MULTILINGUAL_MALE = 'en-US-AndrewMultilingualNeural';
// 6 个中文音色各自对应的混读多语言音色：既保持男女声，也尽量让每个音色听起来不同。
const MIXED_MULTILINGUAL = {
  nova: 'en-US-AvaMultilingualNeural',
  shimmer: 'en-US-EmmaMultilingualNeural',
  alloy: 'fr-FR-VivienneMultilingualNeural',
  onyx: 'en-US-AndrewMultilingualNeural',
  echo: 'en-US-BrianMultilingualNeural',
  fable: 'de-DE-FlorianMultilingualNeural',
};

function azureVoiceFor(text, chosen, cfg, langOverride, forceVoice) {
  if (cfg && cfg.azureVoice) return cfg.azureVoice;
  const lang = langOverride || azureLanguageOf(text);
  // 整段锁定音色：中英混读也不换发音人，避免读到一半突然换声线。
  if (forceVoice && chosen && chosen.azure) return chosen.azure;
  // 用户选的就是全球多语言音色：整段只用这一个发音人，中英日韩都不换人。
  if (chosen && chosen.multilingual) return chosen.azure;
  // 中英混合：按原音色落到固定、同性别的高质量多语言发音人，避免中文音色硬读英文单词。
  if (lang === 'mul') {
    return (chosen && MIXED_MULTILINGUAL[chosen.id]) || (isMaleVoice(chosen) ? MULTILINGUAL_MALE : MULTILINGUAL_FEMALE);
  }
  // 中文：让 6 个音色分别落到 6 个不同的中文发音人。
  if (sameAzureLang(chosen, lang)) return chosen.azure;
  // 英文：同样按音色 id 给出 6 个不同的英文发音人。
  if (lang === 'en-US' && chosen && EDGE_EN_BY_ID[chosen.id]) return EDGE_EN_BY_ID[chosen.id];
  // 其他语种：按性别选同语种音色，至少不会拿中文音色硬读。
  const table = EDGE_LANG_FALLBACK[lang];
  if (table) return isMaleVoice(chosen) ? table.male : table.female;
  return (chosen && chosen.azure) || 'zh-CN-XiaoxiaoNeural';
}

/** Edge 免费通道选音色；规则与 Azure 保持一致，保证“同一个 id 在不同语种下都有合适的声音”。 */
function edgeVoiceFor(text, chosen, cfg, langOverride, forceVoice) {
  if (cfg && cfg.edgeVoice) return cfg.edgeVoice;
  return azureVoiceFor(text, chosen, {}, langOverride, forceVoice);
}

function azureEndpoint(cfg) {
  const region = String((cfg && cfg.region) || '').trim() || 'eastasia';
  return `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
}

function openAiEndpoint(cfg) {
  let base = String((cfg && cfg.baseUrl) || '').trim();
  if (!base) base = 'https://api.openai.com/v1';
  base = base.replace(/[?#].*$/, '').replace(/\/+$/, '');
  base = base.replace(/\/audio\/speech\/?$/i, '').replace(/\/+$/, '');
  if (!/\/v1$/i.test(base) && !/\/api\/v3$/i.test(base)) base += '/v1';
  return `${base}/audio/speech`;
}

function pickProvider(cfg) {
  const p = String((cfg && cfg.provider) || '').trim().toLowerCase();
  if (p === 'azure') return 'azure';
  if (p === 'openai') return 'openai';
  if (p === 'edge') return 'edge';
  return cfg && cfg.region ? 'azure' : 'openai';
}

/** Edge 免费接口有频率限制；连续朗读时至少间隔 1.1 秒，避免第 5、6 句被服务端直接断开。 */
let edgeLastRequestAt = 0;
async function edgeThrottle() {
  const gap = 1100;
  const wait = Math.max(0, gap - (Date.now() - edgeLastRequestAt));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  edgeLastRequestAt = Date.now();
}

/** Edge 服务端偶尔会在长回复中掉线；单次失败不要直接切到系统机器人音，先退避重试。 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Edge 服务端在合成结束时会关闭连接；每句新建一个客户端最稳，避免复用旧连接导致音频截断。 */
async function edgeSynthesizeOnce(input, cfg, chosen, rate, timeout, lang, forceVoice) {
  const voice = edgeVoiceFor(input, chosen, cfg, lang, forceVoice);
  const client = new MsEdgeTTS({
    connectionTimeoutMs: Math.min(20000, timeout),
    synthesisTimeoutMs: Math.min(60000, timeout),
  });

  try {
    await edgeThrottle();
    await client.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = await client.toStream(input, {
      rate: Math.max(0.25, Math.min(4, Number(rate) || 1)),
      pitch: '+0Hz',
      volume: '+0%',
    });

    const buffer = await new Promise((resolve, reject) => {
      const chunks = [];
      let settled = false;
      const done = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };
      const timer = setTimeout(() => {
        try { audioStream.destroy && audioStream.destroy(); } catch { /* ignore */ }
        done(reject, new Error(`免费语音合成超时（${Math.round(timeout / 1000)} 秒）`));
      }, Math.max(5000, Number(timeout) || 60000));
      audioStream.on('data', (d) => chunks.push(Buffer.from(d)));
      audioStream.on('end', () => done(resolve, Buffer.concat(chunks)));
      audioStream.on('close', () => done(resolve, Buffer.concat(chunks)));
      audioStream.on('error', (e) => done(reject, e));
    });

    if (!buffer.length) throw new Error('免费语音通道没有返回音频');
    return { buffer, mime: 'audio/mpeg', voice: `${voice} (Edge Free)` };
  } catch (e) {
    throw e;
  }
}

async function edgeSynthesize(input, cfg, chosen, rate, timeout, lang, forceVoice) {
  let lastError;
  const perTry = Math.min(Math.max(8000, Number(timeout) || 20000), 20000);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await edgeSynthesizeOnce(input, cfg, chosen, rate, perTry, lang, forceVoice);
    } catch (e) {
      lastError = e;
      if (attempt < 3) await sleep(1000 + attempt * 1200);
    }
  }
  throw lastError;
}

async function synthesizeWithKey(input, cfg, provider, apiKey, chosen, rate, format, timeout, signal, lang, forceVoice) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });

  try {
    if (provider === 'azure') {
      const voice = azureVoiceFor(input, chosen, cfg, lang, forceVoice);
      const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${xmlEscape(lang || azureLanguageOf(input))}">`
        + `<voice name="${xmlEscape(voice)}"><prosody rate="${Math.round((rate - 1) * 100)}%">${xmlEscape(input)}</prosody></voice></speak>`;
      const res = await fetch(azureEndpoint(cfg), {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': apiKey,
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
          'User-Agent': 'NebulaLauncher',
        },
        body: ssml,
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Azure TTS 返回 ${res.status}：${body.slice(0, 500)}`);
      }
      return { buffer: Buffer.from(await res.arrayBuffer()), mime: 'audio/mpeg', voice: voice };
    }

    const res = await fetch(openAiEndpoint(cfg), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        model: String((cfg && cfg.model) || 'tts-1'),
        input: input.slice(0, 4096),
        voice: String((cfg && cfg.openaiVoice) || chosen.voice || 'nova'),
        response_format: format === 'wav' ? 'wav' : 'mp3',
        speed: Math.max(0.25, Math.min(4, rate)),
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`OpenAI TTS 返回 ${res.status}：${body.slice(0, 500)}`);
    }
    return {
      buffer: Buffer.from(await res.arrayBuffer()),
      mime: format === 'wav' ? 'audio/wav' : 'audio/mpeg',
      voice: String((cfg && cfg.openaiVoice) || chosen.voice || 'nova'),
    };
  } catch (e) {
    if (e && (e.name === 'AbortError' || /timeout/i.test(e.message || ''))) {
      throw new Error(`语音合成超时（${Math.round(timeout / 1000)} 秒）`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 合成一段文字。
 * @param {string} text
 * @param {object} cfg  ai.tts 配置：{provider, baseUrl, apiKey, region, voice, speed, format, edgeFree}
 * @param {object} opt  {voiceId, speed, signal, timeout}
 * @returns {Promise<{buffer:Buffer, mime:string, voice:string}>}
 */
async function synthesize(text, cfg = {}, opt = {}) {
  const input = String(text || '').trim();
  if (!input) throw new Error('朗读文本为空');
  const provider = pickProvider(cfg);
  const apiKey = String((cfg && cfg.apiKey) || '').trim();
  const chosen = voiceById(opt.voiceId || cfg.voice || DEFAULT_VOICE);
  const rate = Number(opt.speed || cfg.speed) || 1;
  const format = String((cfg && cfg.format) || 'mp3').toLowerCase();
  const timeout = Number(opt.timeout) > 0 ? Number(opt.timeout) : 60000;
  const edgeFree = cfg.edgeFree !== false;
  const forceVoice = !!opt.lockVoice;
  const lang = await detectSpeechLang(input);

  // 用户显式选了 Edge 免费通道，或者根本没填 Key：直接走免 Key 通道。
  if (provider === 'edge' || !apiKey) {
    if (!edgeFree) throw new Error('请先在设置里填写语音 API Key');
    return edgeSynthesize(input, cfg, chosen, rate, timeout, lang, forceVoice);
  }

  // 有 Key 时先尊重用户配置；失败再自动回落 Edge，避免“云端 6 个音色全变成同一个百度音”。
  try {
    return await synthesizeWithKey(input, cfg, provider, apiKey, chosen, rate, format, timeout, opt.signal, lang, forceVoice);
  } catch (primaryError) {
    if (!edgeFree) throw primaryError;
    try {
      return await edgeSynthesize(input, cfg, chosen, rate, timeout, lang, forceVoice);
    } catch (edgeError) {
      // 把用户通道的原始错误保留下来，便于设置页排查 Key / Region。
      primaryError.message = `${primaryError.message}；免费通道也失败：${edgeError.message}`;
      throw primaryError;
    }
  }
}

/**
 * 流式合成：把响应 body 逐块 yield 出来。
 * OpenAI 兼容端点支持逐块；Azure / Edge 一次性返回整段。
 */
async function* synthesizeStream(text, cfg = {}, opt = {}) {
  const provider = pickProvider(cfg);
  if (provider === 'azure' || provider === 'edge') {
    const one = await synthesize(text, cfg, opt);
    yield one.buffer;
    return;
  }
  const input = String(text || '').trim();
  if (!input) return;
  const apiKey = String((cfg && cfg.apiKey) || '').trim();
  if (!apiKey) {
    const one = await synthesize(text, cfg, opt);
    yield one.buffer;
    return;
  }
  const chosen = voiceById(opt.voiceId || cfg.voice || DEFAULT_VOICE);
  const ctrl = new AbortController();
  if (opt.signal) opt.signal.addEventListener('abort', () => ctrl.abort(), { once: true });
  let res;
  try {
    res = await fetch(openAiEndpoint(cfg), {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({
        model: String((cfg && cfg.model) || 'tts-1'),
        input: input.slice(0, 4096),
        voice: String((cfg && cfg.openaiVoice) || chosen.voice || 'nova'),
        response_format: 'mp3',
        speed: Math.max(0.25, Math.min(4, Number(opt.speed || cfg.speed) || 1)),
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`OpenAI TTS 返回 ${res.status}：${body.slice(0, 500)}`);
    }
  } catch (e) {
    if (!cfg || cfg.edgeFree !== false) {
      const one = await synthesize(text, cfg, opt);
      yield one.buffer;
      return;
    }
    throw e;
  }
  if (!res.body) {
    const one = Buffer.from(await res.arrayBuffer());
    yield one;
    return;
  }
  const reader = res.body.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.length) yield Buffer.from(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

module.exports = { TTS_VOICES, DEFAULT_VOICE, synthesize, synthesizeStream, voiceById };
