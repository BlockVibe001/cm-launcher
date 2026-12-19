'use strict';

const crypto = require('crypto');
const card = require('./card');

/**
 * 星云直连的私有码。只允许星云启动器自己编码/解码。
 * 这里刻意不复用 src/main/link 的兼容码：兼容码是给 PCL / 陶瓦 / HMCL 看的，
 * 星云直连码不向任何其他启动器暴露网络名和密钥。
 */

const PREFIX = 'NEBULA-DIRECT:';
const MAX_ROOM = 40;
const VERSION = 1;
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;

// 构建时内置的内部密钥；不要让渲染层/日志/错误文案拿到它。
const INTERNAL_SECRET = Buffer.from('RD2UqHP-6mFOH7WHZRE1iizpmZrCMSxnMMEo8XfONxQ', 'base64url');
const KEY = crypto.createHash('sha256')
  .update('nebula-direct-v1')
  .update(INTERNAL_SECRET)
  .digest();

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function unb64url(text) {
  return Buffer.from(String(text || ''), 'base64url');
}

function cleanRoom(room) {
  const value = String(room || '').trim();
  if (!value) throw new Error('房间名不能为空');
  if (value.length > MAX_ROOM) throw new Error('房间名过长');
  return value;
}

function cleanPort(port, fallback = 25565) {
  const value = Number(port) || fallback;
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error('端口不合法');
  return value;
}

// 房卡里的房间名固定；双方必须一致，Go 房间服务会校验这一段
const WIRE_ROOM = 'nebula';

// "1.2.3.4:25566" / "[2409::1]:25566" → [host, port]
function splitHostPort(text) {
  const value = String(text || '').trim();
  const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(value);
  if (!m) throw new Error('房主地址格式不对：' + value);
  return [m[1], cleanPort(m[2])];
}

function encode({ room, host, gamePort = 25565 } = {}) {
  // 新版：N + 数字分组，把房间入口地址 / 端口 / 游戏端口直接编进去，不加密也不依赖服务器
  const [ip, port] = splitHostPort(host);
  return card.encode(KEY, { host: ip, port, gamePort: cleanPort(gamePort) });
}

function encodeLegacy({ room, host, lanHost = '', gamePort = 25565, ttlMs = DEFAULT_TTL_MS } = {}) {
  const now = Date.now();
  const payload = {
    v: VERSION,
    r: cleanRoom(room),
    h: String(host || ''),
    l: String(lanHost || ''),
    p: cleanPort(gamePort),
    e: now + Math.max(60 * 1000, Number(ttlMs) || DEFAULT_TTL_MS),
  };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return PREFIX + b64url(Buffer.concat([iv, tag, ciphertext]));
}

function decode(code, now = Date.now()) {
  const raw = String(code || '').replace(/\s+/g, '').trim();
  if (!raw) throw new Error('直连码不能为空');
  if (card.isCard(raw)) {
    const c = card.decode(KEY, raw);
    const host = c.family === 6 ? `[${c.host}]:${c.port}` : `${c.host}:${c.port}`;
    return {
      version: 2,
      room: WIRE_ROOM,
      host,
      lanHost: '',
      gamePort: cleanPort(c.gamePort),
      expiresAt: Number.MAX_SAFE_INTEGER,
      internalOnly: true,
    };
  }
  if (!/^NEBULA-DIRECT:/i.test(raw)) throw new Error('不是星云直连码');
  const body = unb64url(raw.slice(PREFIX.length));
  if (body.length < 12 + 16 + 1) throw new Error('直连码不完整');
  const iv = body.subarray(0, 12);
  const tag = body.subarray(12, 28);
  const ciphertext = body.subarray(28);
  let plain;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('直连码校验失败');
  }
  let payload;
  try {
    payload = JSON.parse(plain);
  } catch {
    throw new Error('直连码内容损坏');
  }
  if (!payload || payload.v !== VERSION) throw new Error('直连码版本不支持');
  if (!payload.r || !payload.h) throw new Error('直连码缺少房间信息');
  if (!Number.isFinite(payload.e) || payload.e < now) throw new Error('直连码已过期，请让房主重新生成');
  return {
    version: payload.v,
    room: String(payload.r),
    host: String(payload.h),
    lanHost: String(payload.l || ''),
    gamePort: cleanPort(payload.p),
    expiresAt: payload.e,
    internalOnly: true,
  };
}

/**
 * 星云直连的网络名/密钥只由内部密钥派生。
 * 其他启动器拿到直连码也无法还原这两个值，因此不能加入同一张 EasyTier 网络。
 */
function deriveNetwork(room) {
  const value = cleanRoom(room);
  const name = crypto.createHmac('sha256', INTERNAL_SECRET).update(`net:${value}`).digest('hex').slice(0, 16);
  const secret = crypto.createHmac('sha256', INTERNAL_SECRET).update(`key:${value}`).digest('hex').slice(0, 32);
  return { name: `nb${name}`, secret };
}

module.exports = {
  PREFIX,
  DEFAULT_TTL_MS,
  encode,
  encodeLegacy,
  decode,
  deriveNetwork,
  isPrivateCode: (code) => card.isCard(code) || /^NEBULA-DIRECT:/i.test(String(code || '').trim()),
  WIRE_ROOM,
};
