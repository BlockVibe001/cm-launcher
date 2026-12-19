// 纯 JS 的 PNG 处理（无第三方依赖）：解码 → 最近邻缩放 → 重新编码
// 用途：把皮肤站皮肤库里的 HD 材质（如 1024×512 披风）缩回原版尺寸，再上传到角色。
const zlib = require('zlib');

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG 头尺寸（不解码，仅读 IHDR） */
function readSize(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * 解码 PNG 为 RGBA。
 * 只支持 8 位色深、非隔行、颜色类型 0/2/4/6（灰度 / 真彩 / 灰度+透明 / 真彩+透明）。
 * 遇到不支持的形态返回 null，调用方应退回原图。
 */
function decode(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];
  let palette = null;
  let trns = null;

  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') {
      palette = Buffer.from(data);
    } else if (type === 'tRNS') {
      trns = Buffer.from(data);
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  if (!width || !height || bitDepth !== 8 || interlace !== 0) return null;
  if (![0, 2, 4, 6, 3].includes(colorType)) return null;

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }

  const bpp = channels;
  const stride = width * bpp;
  if (raw.length < (stride + 1) * height) return null;

  // 反滤波
  const out = Buffer.alloc(stride * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) v += paeth(a, b, c);
      cur[x] = v & 0xff;
    }
    cur.copy(out, y * stride);
    prev = cur;
  }

  // 统一成 RGBA
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, p = 0, q = 0; i < width * height; i++, p += bpp, q += 4) {
    if (colorType === 6) {
      rgba[q] = out[p]; rgba[q + 1] = out[p + 1]; rgba[q + 2] = out[p + 2]; rgba[q + 3] = out[p + 3];
    } else if (colorType === 2) {
      rgba[q] = out[p]; rgba[q + 1] = out[p + 1]; rgba[q + 2] = out[p + 2]; rgba[q + 3] = 255;
    } else if (colorType === 4) {
      rgba[q] = rgba[q + 1] = rgba[q + 2] = out[p]; rgba[q + 3] = out[p + 1];
    } else if (colorType === 0) {
      rgba[q] = rgba[q + 1] = rgba[q + 2] = out[p]; rgba[q + 3] = 255;
    } else if (colorType === 3 && palette) {
      const idx = out[p];
      rgba[q] = palette[idx * 3] || 0;
      rgba[q + 1] = palette[idx * 3 + 1] || 0;
      rgba[q + 2] = palette[idx * 3 + 2] || 0;
      rgba[q + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** RGBA → PNG（真彩+透明，filter 全 0） */
function encode(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  return Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 最近邻缩放（像素风材质不能插值，否则边缘发糊） */
function resizeNearest(img, w, h) {
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor((y * img.height) / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x * img.width) / w));
      const s = (sy * img.width + sx) * 4;
      const d = (y * w + x) * 4;
      out[d] = img.rgba[s];
      out[d + 1] = img.rgba[s + 1];
      out[d + 2] = img.rgba[s + 2];
      out[d + 3] = img.rgba[s + 3];
    }
  }
  return { width: w, height: h, rgba: out };
}

/**
 * 把材质规整成原版尺寸。
 * @param {Buffer} buf 原始 PNG
 * @param {'skin'|'cape'} kind
 * @returns {{buf: Buffer, size: {w:number,h:number}, resized: boolean}}
 *   - 已是标准尺寸：原样返回
 *   - 是整数倍 HD：最近邻缩回标准尺寸
 *   - 既不是标准也不是整数倍：抛错（尺寸不对，别硬塞进去）
 */
function normalize(buf, kind) {
  const size = readSize(buf);
  if (!size) throw new Error('不是有效的 PNG 图片');
  const { w, h } = size;

  if (kind === 'cape') {
    const std = (w === 64 && h === 32) || (w === 64 && h === 64);
    if (std) return { buf, size: { w, h }, resized: false };
    // HD 披风：64×32 的整数倍（1024×512、128×64…），或 64×64 的整数倍
    const ratio = w / h;
    if (w % 64 === 0 && (ratio === 2 || ratio === 1)) {
      const tw = 64;
      const th = ratio === 2 ? 32 : 64;
      const img = decode(buf);
      if (!img) throw new Error('这张披风是特殊编码的 PNG，暂不支持自动缩放，请换一张');
      const small = resizeNearest(img, tw, th);
      return { buf: encode(tw, th, small.rgba), size: { w: tw, h: th }, resized: true };
    }
    throw new Error(`披风尺寸异常（${w}×${h}），应为 64×32 / 64×64 或其整数倍`);
  }

  const std = (w === 64 && h === 32) || (w === 64 && h === 64);
  if (std) return { buf, size: { w, h }, resized: false };
  const ratio = w / h;
  if (w % 64 === 0 && (ratio === 2 || ratio === 1)) {
    const tw = 64;
    const th = ratio === 2 ? 32 : 64;
    const img = decode(buf);
    if (!img) throw new Error('这张皮肤是特殊编码的 PNG，暂不支持自动缩放，请换一张');
    const small = resizeNearest(img, tw, th);
    return { buf: encode(tw, th, small.rgba), size: { w: tw, h: th }, resized: true };
  }
  throw new Error(`皮肤尺寸异常（${w}×${h}），应为 64×32 / 64×64 或其整数倍`);
}

module.exports = { readSize, decode, encode, resizeNearest, normalize };
