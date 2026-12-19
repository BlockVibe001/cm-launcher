'use strict';

/**
 * 自研私有房间号编解码。纯本地计算，不联网、不读文件、不引任何 npm 包。
 *
 * 字节布局：[version 1B][payloadLen 1B][payload][crc8 1B]
 * payload   ：[nameLen 1B][name utf8][secretLen 1B][secret utf8][port 2B]
 *
 * 注意：这是本项目私有格式，仅星云启动器内部通用；
 * 公开格式（Scaffolding / PCL Legacy）的字段表必须来自官方规范，不得用本文件替代。
 */

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const CURRENT_VERSION = 1;
const MAX_FIELD = 63;

const ErrorType = Object.freeze({
  EMPTY: 'Empty',
  INVALID_LENGTH: 'InvalidLength',
  INVALID_CHARSET: 'InvalidCharset',
  INVALID_CHECKSUM: 'InvalidChecksum',
  UNSUPPORTED_VERSION: 'UnsupportedVersion',
  MALFORMED: 'MalformedPayload'
});

function codeError(type, message) {
  const e = new Error(message);
  e.name = 'RoomCodeException';
  e.type = type;
  return e;
}

function crc8(buf, offset, length) {
  let crc = 0x00;
  for (let i = offset; i < offset + length; i++) {
    crc ^= buf[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x80) ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

function encodeBase58(buf) {
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  let out = '';
  while (n > 0n) {
    const rem = n % 58n;
    out = ALPHABET[Number(rem)] + out;
    n /= 58n;
  }
  let zeros = 0;
  while (zeros < buf.length && buf[zeros] === 0) zeros++;
  return '1'.repeat(zeros) + out;
}

function decodeBase58(text) {
  let n = 0n;
  for (const ch of text) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw codeError(ErrorType.INVALID_CHARSET, `invalid char "${ch}"`);
    n = n * 58n + BigInt(idx);
  }
  const bytes = [];
  while (n > 0n) {
    bytes.push(Number(n & 0xffn));
    n >>= 8n;
  }
  let ones = 0;
  while (ones < text.length && text[ones] === '1') ones++;
  for (let i = 0; i < ones; i++) bytes.push(0);
  bytes.reverse();
  return bytes;
}

function normalize(input) {
  if (typeof input !== 'string') return '';
  let out = '';
  for (const ch of input) {
    if (/\s/.test(ch) || ch === '-' || ch === '_') continue;
    const code = ch.charCodeAt(0);
    out += (code >= 0xff01 && code <= 0xff5e) ? String.fromCharCode(code - 0xfee0) : ch;
  }
  return out;
}

function group(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    if (i > 0 && i % 4 === 0) out += '-';
    out += raw[i];
  }
  return out;
}

function encode(payload) {
  const name = Buffer.from(payload.networkName || '', 'utf8');
  const secret = Buffer.from(payload.networkSecret || '', 'utf8');

  if (name.length === 0 || secret.length === 0) throw codeError(ErrorType.MALFORMED, 'name or secret is empty');
  if (name.length > MAX_FIELD || secret.length > MAX_FIELD) throw codeError(ErrorType.MALFORMED, 'field too long');

  const port = Number.isInteger(payload.gamePort) ? payload.gamePort : 25565;
  if (port < 1 || port > 65535) throw codeError(ErrorType.MALFORMED, 'port out of range');

  const payloadLen = 1 + name.length + 1 + secret.length + 2;
  const buf = Buffer.alloc(2 + payloadLen + 1);

  buf[0] = CURRENT_VERSION;
  buf[1] = payloadLen;

  let i = 2;
  buf[i++] = name.length;
  name.copy(buf, i); i += name.length;
  buf[i++] = secret.length;
  secret.copy(buf, i); i += secret.length;
  buf[i++] = (port >> 8) & 0xff;
  buf[i++] = port & 0xff;

  buf[i] = crc8(buf, 2, payloadLen);
  return group(encodeBase58(buf));
}

function decode(code) {
  if (!code || !String(code).trim()) throw codeError(ErrorType.EMPTY, 'empty code');

  const normalized = normalize(code);
  if (normalized.length < 4) throw codeError(ErrorType.INVALID_LENGTH, 'too short');

  const bytes = decodeBase58(normalized);
  if (bytes.length < 4) throw codeError(ErrorType.INVALID_LENGTH, 'decoded too short');

  const version = bytes[0];
  if (version !== CURRENT_VERSION) throw codeError(ErrorType.UNSUPPORTED_VERSION, `version ${version}`);

  const payloadLen = bytes[1];
  if (bytes.length !== payloadLen + 3) throw codeError(ErrorType.INVALID_LENGTH, 'length mismatch');

  if (bytes[2 + payloadLen] !== crc8(bytes, 2, payloadLen)) throw codeError(ErrorType.INVALID_CHECKSUM, 'checksum failed');

  let i = 2;
  const nameLen = bytes[i++];
  if (i + nameLen > 2 + payloadLen) throw codeError(ErrorType.MALFORMED, 'name overrun');
  const name = Buffer.from(bytes.slice(i, i + nameLen)).toString('utf8');
  i += nameLen;

  const secretLen = bytes[i++];
  if (i + secretLen > 2 + payloadLen) throw codeError(ErrorType.MALFORMED, 'secret overrun');
  const secret = Buffer.from(bytes.slice(i, i + secretLen)).toString('utf8');
  i += secretLen;

  if (i + 2 > 2 + payloadLen) throw codeError(ErrorType.MALFORMED, 'port overrun');
  const port = (bytes[i] << 8) | bytes[i + 1];
  if (port < 1 || port > 65535) throw codeError(ErrorType.MALFORMED, 'port out of range');

  return { version, networkName: name, networkSecret: secret, gamePort: port };
}

function validate(code) {
  try { decode(code); return true; } catch { return false; }
}

module.exports = { encode, decode, validate, normalize, ErrorType, ALPHABET };
