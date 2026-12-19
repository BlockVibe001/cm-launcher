'use strict';

const crypto = require('crypto');
const net = require('net');

/**
 * 星云房卡：N 开头的一串数字，四位数一组，比如
 *   N4821-9037-5514-2260-8834-1177
 * 里面装的是「房间入口地址 + 房间入口端口 + 游戏端口 + 8 位校验」。
 *
 * 设计取舍：
 * - 纯数字，手抄、口述都不容易错；四位一组，念起来像报房号。
 * - 不加密：地址本来就是要发给朋友的，加密只会把码撑长；用 8 位 HMAC 挡住抄错一位。
 * - 长度本身表示地址族，尾部不浪费标志位：
 *     24 位 = IPv4
 *     52 位 = IPv6
 */

const PREFIX = 'N';
const GROUP = 4;
const DIGIT_COUNTS = { v4: 24, v6: 52 };

function ipBytes(ip) {
  const text = String(ip || '').trim();
  if (net.isIPv4(text)) {
    return { family: 4, bytes: text.split('.').map((n) => Number(n) & 255) };
  }
  if (!net.isIPv6(text)) throw new Error('地址格式不对：' + text);
  let t = text;
  const zone = t.indexOf('%');
  if (zone >= 0) t = t.slice(0, zone);
  const halves = t.split('::');
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length > 1 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length > 1 ? 8 - head.length - tail.length : 0;
  const groups = [...head, ...Array(Math.max(0, fill)).fill('0'), ...tail];
  const bytes = [];
  groups.slice(0, 8).forEach((g) => {
    const n = parseInt(g || '0', 16) || 0;
    bytes.push((n >> 8) & 255, n & 255);
  });
  while (bytes.length < 16) bytes.push(0);
  return { family: 6, bytes: bytes.slice(0, 16) };
}

function bytesToIp(bytes, family) {
  if (family === 4) return bytes.join('.');
  const parts = [];
  for (let i = 0; i < 16; i += 2) parts.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  let best = { at: -1, len: 0 };
  let run = { at: -1, len: 0 };
  parts.forEach((p, i) => {
    if (p === '0') {
      if (run.at < 0) run = { at: i, len: 0 };
      run.len += 1;
      if (run.len > best.len) best = { at: run.at, len: run.len };
    } else {
      run = { at: -1, len: 0 };
    }
  });
  if (best.len >= 2) {
    const left = parts.slice(0, best.at).join(':');
    const right = parts.slice(best.at + best.len).join(':');
    return `${left}::${right}`;
  }
  return parts.join(':');
}

function macOf(key, bytes) {
  return crypto.createHmac('sha256', key).update(Buffer.from(bytes)).digest()[0];
}

function packDigits(bytes, digits) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  const text = n.toString(10).padStart(digits, '0');
  if (text.length > digits) throw new Error('房卡超长');
  return text;
}

function unpackDigits(text) {
  let n = BigInt(text);
  const bytes = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 255n));
    n >>= 8n;
  }
  return bytes;
}

function group(text) {
  const out = [];
  for (let i = 0; i < text.length; i += GROUP) out.push(text.slice(i, i + GROUP));
  return out.join('-');
}

function ungroup(text) {
  return String(text || '').replace(/[\s-]/g, '').replace(/^N/i, '');
}

/**
 * @param {Buffer} key  内部密钥
 * @param {{host:string, port:number, gamePort:number}} opts
 */
function encode(key, { host, port, gamePort } = {}) {
  const relayPort = Number(port);
  const game = Number(gamePort) || 25565;
  if (!Number.isInteger(relayPort) || relayPort < 1 || relayPort > 65535) throw new Error('房间端口不合法');
  if (!Number.isInteger(game) || game < 1 || game > 65535) throw new Error('游戏端口不合法');
  const addr = ipBytes(host);
  const bytes = [
    (relayPort >> 8) & 255, relayPort & 255,
    ...addr.bytes,
    (game >> 8) & 255, game & 255,
  ];
  bytes.push(macOf(key, bytes));
  return PREFIX + group(packDigits(bytes, addr.family === 4 ? DIGIT_COUNTS.v4 : DIGIT_COUNTS.v6));
}

function decode(key, code) {
  const text = ungroup(code);
  if (!/^\d+$/.test(text)) throw new Error('不是星云房卡');
  const layout = Object.keys(DIGIT_COUNTS).find((k) => DIGIT_COUNTS[k] === text.length);
  if (!layout) throw new Error('房卡位数不对，可能少抄或多抄了几位');
  const family = layout === 'v4' ? 4 : 6;
  const addrLen = family === 4 ? 4 : 16;
  const want = 2 + addrLen + 2 + 1;
  const raw = unpackDigits(text);
  const buf = new Array(want).fill(0);
  const offset = want - raw.length;
  if (offset < 0) throw new Error('房卡内容损坏');
  raw.forEach((b, i) => { buf[offset + i] = b; });
  const body = buf.slice(0, want - 1);
  if (macOf(key, body) !== buf[want - 1]) throw new Error('房卡校验失败，可能抄错了一位');
  const port = (body[0] << 8) | body[1];
  const gamePort = (body[want - 3] << 8) | body[want - 2];
  if (!port || !gamePort) throw new Error('房卡里的端口不对');
  return {
    host: bytesToIp(body.slice(2, 2 + addrLen), family),
    port,
    gamePort,
    family,
  };
}

const isCard = (code) => /^N[\d\s-]{10,}$/i.test(String(code || '').trim());

module.exports = { PREFIX, encode, decode, isCard, DIGIT_COUNTS };
