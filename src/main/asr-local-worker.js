/**
 * 离线语音识别工作进程（sherpa-onnx / Paraformer）
 * 独立进程运行，避免 Electron 主进程处理 sherpa 外部内存数组。
 * 行协议：stdin 收 {"id","wavB64"}，stdout 回 {"id","text"} 或 {"id","error"}。
 */
const path = require('path');
const readline = require('readline');

const dir = process.argv[2];
const whisperDir = process.argv[3] || '';
let engine = null;
const whisperEngines = new Map();

function getEngine() {
  if (engine) return engine;
  const sherpa = require('sherpa-onnx-node');
  engine = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      paraformer: { model: path.join(dir, 'model.int8.onnx') },
      tokens: path.join(dir, 'tokens.txt'),
      numThreads: 2,
      debug: false,
      provider: 'cpu',
    },
    decodingMethod: 'greedy_search',
  });
  return engine;
}

function getWhisper(language) {
  const key = String(language || '').toLowerCase() === 'auto' ? '' : String(language || '').toLowerCase();
  if (whisperEngines.has(key)) return whisperEngines.get(key);
  if (!whisperDir) throw new Error('whisper model dir not set');
  const sherpa = require('sherpa-onnx-node');
  const engine = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: path.join(whisperDir, 'base-encoder.int8.onnx'),
        decoder: path.join(whisperDir, 'base-decoder.int8.onnx'),
        // 空字符串 = 让 Whisper 自动检测语言；指定 en/ja/... 时强制该语言，
        // 避免短句、口音或噪声被误判成泰语等完全无关的语种。
        language: key,
        task: 'transcribe',
        tailPaddings: -1,
      },
      tokens: path.join(whisperDir, 'base-tokens.txt'),
      numThreads: 2,
      debug: false,
      provider: 'cpu',
    },
    decodingMethod: 'greedy_search',
  });
  whisperEngines.set(key, engine);
  return engine;
}

/** 把 16k 单声道 16bit WAV 解成 Float32 采样 */
function wavToSamples(buf) {
  let p = 12;
  let dataOff = -1;
  let dataLen = 0;
  let rate = 16000;
  let channels = 1;
  let bits = 16;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4);
    const sz = buf.readUInt32LE(p + 4);
    if (id === 'fmt ' && sz >= 16) {
      channels = buf.readUInt16LE(p + 10);
      rate = buf.readUInt32LE(p + 12);
      bits = buf.readUInt16LE(p + 22);
    } else if (id === 'data') {
      dataOff = p + 8;
      dataLen = Math.min(sz, buf.length - dataOff);
      break;
    }
    p += 8 + sz + (sz & 1);
  }
  if (dataOff < 0) throw new Error('wav data chunk not found');
  if (bits !== 16) throw new Error('only 16-bit wav is supported');
  const frames = Math.floor(dataLen / (2 * channels));
  let samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    samples[i] = buf.readInt16LE(dataOff + i * 2 * channels) / 32768;
  }
  if (rate !== 16000) {
    const ratio = rate / 16000;
    const outLen = Math.max(1, Math.round(frames / ratio));
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const src = i * ratio;
      const i0 = Math.floor(src);
      const i1 = Math.min(frames - 1, i0 + 1);
      const f = src - i0;
      out[i] = samples[Math.min(frames - 1, i0)] * (1 - f) + samples[i1] * f;
    }
    samples = out;
    rate = 16000;
  }
  return { samples, sampleRate: rate };
}

function cleanText(text) {
  let s = String(text || '');
  // Whisper 在静音/噪声上会输出 [Music]、(Applause) 这类占位标记，直接丢弃
  s = s.replace(/\[[^\]]{1,40}\]/g, ' ').replace(/\([^)]{0,40}(music|applause|laughter|silence|noise)[^)]*\)/gi, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

function runRecognizer(rec, samples, sampleRate) {
  const stream = rec.createStream();
  stream.acceptWaveform({ samples, sampleRate });
  rec.decode(stream);
  const result = rec.getResult(stream);
  return {
    text: cleanText(result && result.text),
    lang: String(result && (result.lang || result.language) || ''),
  };
}

function reply(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg = null;
  try { msg = JSON.parse(line); } catch (e) { return; }
  try {
    if (msg.warm) {
      if (msg.mode === 'whisper') getWhisper();
      else getEngine();
      reply({ id: msg.id, warm: true });
      return;
    }
    const wav = Buffer.from(String(msg.wavB64 || ''), 'base64');
    const { samples, sampleRate } = wavToSamples(wav);
    // 纯静音/极低电平直接返回空，避免 Whisper 凭空生成“音乐/问候语”
    let energy = 0;
    for (let i = 0; i < samples.length; i += 4) energy += samples[i] * samples[i];
    const rms = Math.sqrt(energy / Math.max(1, Math.floor(samples.length / 4)));
    if (rms < 0.004) {
      reply({ id: msg.id, text: '', lang: '', engine: 'vad' });
      return;
    }
    let out;
    const want = String(msg.language || 'auto').toLowerCase();
    if (want === 'zh' || want === 'cmn' || want === 'yue') {
      // 用户明确选中文：直接用中文 Paraformer，准确率和简体标点都比 Whisper 好。
      out = runRecognizer(getEngine(), samples, sampleRate);
      out.engine = 'paraformer';
      out.lang = 'zh';
    } else if (want && want !== 'auto' && whisperDir) {
      // 用户明确选其他语言：强制 Whisper 使用该语言，避免自动检测误判。
      out = runRecognizer(getWhisper(want), samples, sampleRate);
      out.engine = 'whisper';
      out.lang = want;
    } else if (msg.mode === 'auto' && whisperDir) {
      // auto：先用 Whisper 做多语言识别；检测到中文时再用中文 Paraformer 复核，
      // 拿到更准的简体和专有名词，其他语言直接用 Whisper。
      const w = runRecognizer(getWhisper(), samples, sampleRate);
      w.engine = 'whisper';
      if (/^zh|^cmn|^yue/i.test(w.lang) && dir) {
        const p = runRecognizer(getEngine(), samples, sampleRate);
        if (p.text) {
          p.engine = 'paraformer';
          p.lang = w.lang;
          out = p;
        } else {
          out = w;
        }
      } else {
        out = w;
      }
    } else if (msg.mode === 'whisper' && whisperDir) {
      out = runRecognizer(getWhisper(), samples, sampleRate);
      out.engine = 'whisper';
    } else {
      out = runRecognizer(getEngine(), samples, sampleRate);
      out.engine = 'paraformer';
    }
    reply({ id: msg.id, text: out.text, lang: out.lang || '', engine: out.engine || '' });
  } catch (e) {
    reply({ id: msg.id, error: e.message });
  }
});

reply({ ready: true });
