'use strict';

const fs = require('fs');
const { LinkBackend, Stage, makeStatus, isComplete } = require('../contracts');
const { Codes, messageOf } = require('../link-error');
const { ProcessHost } = require('../process-host');
const { buildArgs } = require('../easytier-args');
const { createDefaultParser } = require('../log-parser');

/**
 * 兜底通道：玩家直接填 网络名 + 密钥 + 中继。永远可用，不依赖任何格式规范。
 * 路由排最后，只有全部格式识别失败时才进入。
 */
class ManualAdapter {
  constructor(options = {}) {
    this.backend = LinkBackend.Manual;
    this.priority = 99;
    this.exePath = options.exePath || '';
    this.host = null;
    this.connectedHint = options.connectedHint || null;
    // 规则文件里的正则必须用真实日志样本校准；未校准时 parser 只会匹配到空规则。
    this.parser = options.parser || createDefaultParser();
  }

  canHandle(rawCode) {
    if (typeof rawCode !== 'string') return false;
    const parts = rawCode.split('|');
    return parts.length >= 2 && parts[0].trim().length > 0 && parts[1].trim().length > 0;
  }

  async parse(rawCode) {
    const parts = rawCode.split('|');
    const info = {
      backend: this.backend,
      roomCode: rawCode,
      networkName: parts[0].trim(),
      networkSecret: parts[1].trim(),
      relay: parts[2] ? parts[2].trim() : null,
      gamePort: 25565,
      extra: {}
    };
    if (!isComplete(info)) throw new Error('manual params incomplete');
    return info;
  }

  async create(options = {}) {
    return {
      backend: this.backend,
      roomCode: null,
      networkName: randomString(8),
      networkSecret: randomString(12),
      relay: null,
      gamePort: options.gamePort || 25565,
      extra: {}
    };
  }

  /**
   * @param {object} info
   * @param {{onStatus:(s:object)=>void, timeoutMs?:number, signal?:AbortSignal}} io
   */
  async join(info, io = {}) {
    const onStatus = io.onStatus || (() => {});
    const timeoutMs = io.timeoutMs || 30000;

    if (!this.exePath || !fs.existsSync(this.exePath)) {
      const s = makeStatus(Stage.Failed, messageOf(Codes.EXE_MISSING), {
        errorCode: Codes.EXE_MISSING, canRetry: true, canFallbackToManual: true,
      });
      onStatus(s);
      return s;
    }

    onStatus(makeStatus(Stage.Starting, '正在启动联机组件…'));

    this.host = new ProcessHost();
    let connected = false;
    let connectedStatus = null;
    let timedOut = false;
    let exitCode = null;
    let failedStatus = null;

    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };

      const timer = setTimeout(() => {
        timedOut = true;
        finish();
      }, timeoutMs);

      try {
        this.host.start(this.exePath, buildArgs(info), {
          onLine: (line) => {
            const parsed = this.parser ? this.parser.parse(line) : null;
            if (parsed && parsed.errorCode) {
              failedStatus = makeStatus(Stage.Failed, messageOf(parsed.errorCode), {
                errorCode: parsed.errorCode, canRetry: true, canFallbackToManual: true,
              });
              onStatus(failedStatus);
              finish();
              return;
            }
            if (parsed && parsed.stage === Stage.Connected) {
              connected = true;
              connectedStatus = makeStatus(Stage.Connected, '已连接，进入游戏后可看到对方房间', {
                virtualIp: parsed.virtualIp || null, canRetry: false,
              });
              onStatus(connectedStatus);
              finish();
              return;
            }
            if (parsed && parsed.stage === Stage.Handshaking) {
              onStatus(makeStatus(Stage.Handshaking, '正在建立连接…'));
              return;
            }
            if (this.connectedHint && this.connectedHint.test(line)) {
              connected = true;
              connectedStatus = makeStatus(Stage.Connected, '已连接，进入游戏后可看到对方房间', { canRetry: false });
              onStatus(connectedStatus);
              finish();
            }
          },
          onError: (err) => {
            const code = err && err.code === 'ENOENT' ? Codes.EXE_MISSING : Codes.EXE_PERM;
            failedStatus = makeStatus(Stage.Failed, messageOf(code), {
              errorCode: code, canRetry: true, canFallbackToManual: true,
            });
            onStatus(failedStatus);
            finish();
          },
          onExit: (code) => {
            exitCode = code;
            if (!connected && !failedStatus) {
              failedStatus = makeStatus(Stage.Failed, messageOf(Codes.CRASH), {
                errorCode: Codes.CRASH, canRetry: true, canFallbackToManual: true,
              });
            }
            finish();
          }
        });
      } catch {
        failedStatus = makeStatus(Stage.Failed, messageOf(Codes.CRASH), {
          errorCode: Codes.CRASH, canRetry: true,
        });
        onStatus(failedStatus);
        finish();
      }
    });

    if (connected) {
      return connectedStatus || makeStatus(Stage.Connected, '已连接，进入游戏后可看到对方房间', { canRetry: false });
    }

    if (timedOut) {
      await this.host.stop();
      const s = makeStatus(Stage.Failed, messageOf(Codes.TIMEOUT), {
        errorCode: Codes.TIMEOUT, canRetry: true, canFallbackToManual: true,
      });
      onStatus(s);
      return s;
    }

    if (failedStatus) {
      if (failedStatus.errorCode === Codes.CRASH && exitCode === 0) {
        failedStatus = makeStatus(Stage.Failed, '联机组件已退出，请重试', {
          errorCode: Codes.CRASH, canRetry: true, canFallbackToManual: true,
        });
      }
      onStatus(failedStatus);
      return failedStatus;
    }

    if (this.host && this.host.isRunning) {
      const s = makeStatus(Stage.Handshaking, '正在建立连接…');
      onStatus(s);
      return s;
    }

    const s = makeStatus(Stage.Failed, messageOf(Codes.TIMEOUT), {
      errorCode: Codes.TIMEOUT, canRetry: true, canFallbackToManual: true,
    });
    onStatus(s);
    return s;
  }

  async leave() {
    if (this.host) await this.host.stop();
    this.host = null;
  }
}

function randomString(len) {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

module.exports = { ManualAdapter };
