'use strict';

const os = require('os');
const privateCode = require('./private-code');

function lanAddress(port) {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const list of Object.values(nets)) {
    for (const it of list || []) {
      if (it.family !== 'IPv4' || it.internal) continue;
      candidates.push(it.address);
    }
  }
  const privateIp = candidates.find((ip) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip));
  return privateIp ? `${privateIp}:${port}` : '';
}

function same24(a, b) {
  const left = String(a || '').split(':')[0];
  const right = String(b || '').split(':')[0];
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(left) || !/^\d+\.\d+\.\d+\.\d+$/.test(right)) return false;
  return left.split('.').slice(0, 3).join('.') === right.split('.').slice(0, 3).join('.');
}


/**
 * 星云直连（内部专用）：独立模块，不碰 src/main/link 的兼容通道。
 * - 码：NEBULA-DIRECT: 私有格式，只有星云能解。
 * - 传输：复用已有的自研 Go 直连核心 nebula-direct.exe（STUN + P2P），
 *   不依赖 EasyTier、不弹管理员授权。
 * - 其他启动器即使拿到直连码，也解不出房间与公网地址。
 */

const BACKEND = 'nebula-internal';

function loadDirect(injected) {
  return injected || require('../nebula-direct');
}

function internalEnabled() {
  // 默认开启；发行构建可显式设 NEBULA_DIRECT_INTERNAL=0 关闭。
  return String(process.env.NEBULA_DIRECT_INTERNAL || '1') !== '0';
}

function assertEnabled() {
  if (!internalEnabled()) throw new Error('星云直连仅内部构建可用');
}

async function startHost({ room, gamePort = 25565, ttlMs, direct } = {}) {
  assertEnabled();
  const name = String(room || '').trim() || 'nebula';
  // Go 房间服务会校验房间名，房卡里不带名字，所以双方统一用固定房间名
  const wireRoom = privateCode.WIRE_ROOM || 'nebula';
  const port = Number(gamePort) || 25565;
  const d = loadDirect(direct);
  try {
    const r = await d.host({
      room: wireRoom,
      gameAddr: `127.0.0.1:${port}`,
      tcpGameAddr: `127.0.0.1:${port}`,
      stun: true,
    });
    const hostAddr = String((r && (r.code || r.host || r.address)) || '').trim();
    if (!hostAddr) throw new Error('直连核心没有返回房主地址');
    const lanHost = lanAddress(25566);
    // 房卡只装公网地址 + 端口：20 位数字，够短也够稳
    const code = privateCode.encode({ room: wireRoom, host: hostAddr, gamePort: port, ttlMs });
    return { backend: BACKEND, code, address: `127.0.0.1:${port}`, hostCode: hostAddr, lanCode: lanHost || '', internalOnly: true };
  } catch (e) {
    await Promise.resolve(d.leave()).catch(() => {});
    throw e;
  }
}

async function join({ code, direct } = {}) {
  assertEnabled();
  const payload = privateCode.decode(code);
  const d = loadDirect(direct);
  await Promise.resolve(d.leave()).catch(() => {});
  const local = lanAddress(payload.gamePort);
  const lan = payload.lanHost && same24(local, payload.lanHost) ? payload.lanHost : '';
  const targets = [lan, payload.host].filter(Boolean);
  let lastErr;
  for (const target of targets) {
    try {
      const r = await d.join({
        room: payload.room,
        roomAddr: target,
        udpPort: 19133,
        tcpPort: 25566,
        stun: true,
      });
      return {
        backend: BACKEND,
        room: payload.room,
        address: r.tcpAddr || '127.0.0.1:25566',
        udpAddr: r.udpAddr || '127.0.0.1:19133',
        internalOnly: true,
        expiresAt: payload.expiresAt,
      };
    } catch (e) {
      lastErr = e;
      await Promise.resolve(d.leave()).catch(() => {});
    }
  }
  throw lastErr || new Error('没有可用的房主地址');
}

function parse(code) {
  return privateCode.decode(code);
}

async function leave() {
  return loadDirect().leave();
}

module.exports = {
  BACKEND,
  isPrivateCode: privateCode.isPrivateCode,
  privateCode,
  startHost,
  join,
  leave,
  parse,
  internalEnabled,
};
