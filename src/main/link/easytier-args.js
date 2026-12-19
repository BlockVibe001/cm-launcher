'use strict';

/**
 * EasyTier 参数构造。全项目只有这一处允许出现参数名。
 * 参数名来自现有已跑通的 src/main/minecraft/easytier.js，不再保留 TODO_RELAY。
 */

const ARG_NETWORK_NAME = '--network-name';
const ARG_NETWORK_SECRET = '--network-secret';
const ARG_PEER = '-p';
const DEFAULT_HOST_IP = '10.126.126.1';
const DEFAULT_MC_PORT = 25565;

function peerArgs(relay) {
  const list = String(relay || '').split(/[\s,;]+/).filter(Boolean);
  return list.flatMap((url) => [ARG_PEER, url]);
}

/**
 * 返回参数数组。禁止拼字符串：密钥含空格或特殊字符时会静默失败。
 * 这里生成的是「加入方」参数：--no-tun + 本地端口转发，不需要管理员。
 * @returns {string[]}
 */
function buildArgs(info) {
  if (!info || !info.networkName || !info.networkSecret) {
    throw new Error('networkName / networkSecret required');
  }
  const port = Number(info.gamePort) || DEFAULT_MC_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('gamePort out of range');
  const hostIp = (info.extra && info.extra.hostIp) || DEFAULT_HOST_IP;

  return [
    ARG_NETWORK_NAME, info.networkName,
    ARG_NETWORK_SECRET, info.networkSecret,
    '--hostname', 'cm-guest',
    '--no-tun',
    '-d',
    ...['tcp', 'udp'].flatMap((proto) => [
      `--port-forward=${proto}://127.0.0.1:${port}/${hostIp}:${port}`,
      `--port-forward=${proto}://[::1]:${port}/${hostIp}:${port}`,
    ]),
    '--tcp-whitelist=0',
    '--udp-whitelist=0',
    ...peerArgs(info.relay),
  ];
}

module.exports = { buildArgs, DEFAULT_HOST_IP, DEFAULT_MC_PORT };
