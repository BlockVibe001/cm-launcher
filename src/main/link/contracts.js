'use strict';

/** 联机后端类型 */
const LinkBackend = Object.freeze({
  Manual: 'manual',
  Scaffolding: 'scaffolding',
  PclLegacy: 'pcl-legacy',
  Terracotta: 'terracotta'
});

/** 连接阶段 */
const Stage = Object.freeze({
  Idle: 'idle',
  Starting: 'starting',
  Handshaking: 'handshaking',
  Connected: 'connected',
  Failed: 'failed',
  Stopped: 'stopped'
});

/**
 * 所有适配器唯一流通的数据结构。
 * 纯数据对象，禁止携带 DOM / BrowserWindow / 任何渲染层引用。
 */
function makeJoinInfo(input = {}) {
  return {
    backend: input.backend || LinkBackend.Manual,
    roomCode: input.roomCode || null,
    networkName: input.networkName || null,
    networkSecret: input.networkSecret || null,
    relay: input.relay || null,
    gamePort: input.gamePort || 25565,
    virtualIp: input.virtualIp || null,
    extra: input.extra || {}
  };
}

function isComplete(info) {
  if (!info) return false;
  if (info.backend === LinkBackend.Terracotta) return true;
  return Boolean(info.networkName) && Boolean(info.networkSecret);
}

function makeStatus(stage, message, extra = {}) {
  return Object.assign({ stage, message, errorCode: null, virtualIp: null, latencyMs: null, canRetry: false, canFallbackToManual: false }, extra);
}

module.exports = { LinkBackend, Stage, makeJoinInfo, isComplete, makeStatus };
