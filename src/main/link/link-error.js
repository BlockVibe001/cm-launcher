'use strict';

/**
 * 错误码 -> 玩家文案。
 * 每个错误必须给出「原因 + 下一步动作」，界面上不允许只显示“连接失败”。
 */
const Codes = Object.freeze({
  EXE_MISSING: 'E_EXE_MISSING',
  EXE_PERM: 'E_EXE_PERM',
  AUTH: 'E_AUTH',
  RELAY: 'E_RELAY',
  NAT: 'E_NAT',
  TIMEOUT: 'E_TIMEOUT',
  PORT: 'E_PORT',
  CODE_FORMAT: 'E_CODE_FORMAT',
  TERRA_BRIDGE: 'E_TERRA_BRIDGE',
  CRASH: 'E_CRASH'
});

const MESSAGES = Object.freeze({
  [Codes.EXE_MISSING]: '联机组件缺失，请重新安装，或检查是否被杀毒软件隔离',
  [Codes.EXE_PERM]: '无法启动联机组件，请检查安全软件拦截后重试',
  [Codes.AUTH]: '邀请码不匹配，请确认双方使用的是同一个邀请码',
  [Codes.RELAY]: '无法连接到中转节点，请检查网络或稍后重试',
  [Codes.NAT]: '双方网络环境限制直连，建议一方更换网络，或改用手动参数',
  [Codes.TIMEOUT]: '连接超时，请重试',
  [Codes.PORT]: '游戏端口被占用，请关闭冲突程序后重试',
  [Codes.CODE_FORMAT]: '邀请码格式不正确，请核对后重新输入',
  [Codes.TERRA_BRIDGE]: '陶瓦组件不可用，请改用手动参数，或使用官方启动器',
  [Codes.CRASH]: '联机组件意外退出，已自动清理，请重试'
});

function messageOf(code) {
  return MESSAGES[code] || '连接失败，请重试';
}

module.exports = { Codes, MESSAGES, messageOf };
