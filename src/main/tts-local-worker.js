/**
 * 离线神经语音的工作进程（sherpa-onnx）
 * 必须跑在独立进程里：Electron 主进程会拒绝 sherpa 返回的外部内存数组。
 * 用行协议通信：stdin 收 {"id","text","speed"}，stdout 回 {"id","b64"} 或 {"id","error"}。
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const dir = process.argv[2];

/** 音量归一化 + 去头尾静音 + 淡入淡出：避免「声音发闷 / 忽大忽小 / 开头啪一声」 */
function polish(samples, sampleRate) {
  if (!samples || !samples.length) return samples;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]);
    if (v > peak) peak = v;
  }
  // 目标峰值 0.92：太小声抬起来，太爆的压下去
  const gain = peak > 0.0001 ? Math.min(4, 0.92 / peak) : 1;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain;

  // 去头尾静音（阈值 0.02），留 30ms 余量
  const th = 0.02;
  let head = 0;
  while (head < out.length && Math.abs(out[head]) < th) head++;
  let tail = out.length - 1;
  while (tail > 0 && Math.abs(out[tail]) < th) tail--;
  head = Math.max(0, head - Math.round(sampleRate * 0.03));
  tail = Math.min(out.length - 1, tail + Math.round(sampleRate * 0.04));
  const cut = out.subarray(head, tail + 1);

  // 8ms 淡入 / 12ms 淡出
  const fi = Math.min(cut.length, Math.round(sampleRate * 0.008));
  const fo = Math.min(cut.length, Math.round(sampleRate * 0.012));
  const res = new Float32Array(cut.length);
  res.set(cut);
  for (let i = 0; i < fi; i++) res[i] *= i / fi;
  for (let i = 0; i < fo; i++) res[res.length - 1 - i] *= i / fo;
  return res;
}

function encodeWav(samples, sampleRate) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    let s = Math.max(-1, Math.min(1, samples[i]));
    s = s < 0 ? s * 0x8000 : s * 0x7fff;
    buf.writeInt16LE(Math.round(s), 44 + i * 2);
  }
  return buf;
}

let engine = null;
function getEngine() {
  if (engine) return engine;
  const sherpa = require('sherpa-onnx-node');
  engine = new sherpa.OfflineTts({
    model: {
      vits: {
        model: path.join(dir, 'vits-zh-hf-fanchen-C.onnx'),
        lexicon: path.join(dir, 'lexicon.txt'),
        tokens: path.join(dir, 'tokens.txt'),
      },
      numThreads: 2,
      debug: false,
      provider: 'cpu',
    },
    maxNumSentences: 1,
    ruleFsts: ['date.fst', 'number.fst', 'phone.fst'].map((f) => path.join(dir, f)).join(','),
  });
  return engine;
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
    // 预热：只加载模型，不生成音频
    if (msg.warm) {
      getEngine();
      reply({ id: msg.id, warm: true });
      return;
    }
    const tts = getEngine();
    const audio = tts.generate({ text: msg.text, sid: 0, speed: msg.speed || 1 });
    const wav = encodeWav(polish(audio.samples, audio.sampleRate), audio.sampleRate);
    reply({ id: msg.id, b64: wav.toString('base64') });
  } catch (e) {
    reply({ id: msg.id, error: e.message });
  }
});

reply({ ready: true });
