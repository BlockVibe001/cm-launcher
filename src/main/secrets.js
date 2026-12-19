/* secrets.js — 用 electron safeStorage 加密敏感凭据（token 等）
 * 加密后的 blob 存 base64，加 enc: 前缀标记，读取时自动解密。
 */
const { safeStorage } = require('electron');

const PREFIX = 'enc:';

function available() {
  try { return safeStorage.isEncryptionAvailable(); } catch { return false; }
}

function encrypt(plain) {
  if (!plain || typeof plain !== 'string') return plain;
  if (!available()) return plain; // 不可用就原样存，降级明文
  try {
    const buf = safeStorage.encryptString(plain);
    return PREFIX + buf.toString('base64');
  } catch { return plain; }
}

function decrypt(stored) {
  if (!stored || typeof stored !== 'string') return stored;
  if (!stored.startsWith(PREFIX)) return stored; // 未加密的旧数据，直接返回
  try {
    const buf = Buffer.from(stored.slice(PREFIX.length), 'base64');
    return safeStorage.decryptString(buf);
  } catch { return stored; }
}

module.exports = { encrypt, decrypt, available };
