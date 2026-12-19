'use strict';

const { spawn, spawnSync } = require('child_process');
const readline = require('readline');

/**
 * 子进程生命周期管理。
 * 关键点：stdout 与 stderr 必须同时读取，否则子进程写满缓冲区会卡死（表现为“一直连不上”）。
 */
class ProcessHost {
  constructor() {
    this.proc = null;
    this.spawnError = null;
  }

  get isRunning() {
    return Boolean(this.proc && !this.spawnError && this.proc.exitCode === null && !this.proc.killed);
  }

  /**
   * @param {string} exePath 小组件可执行文件绝对路径
   * @param {string[]} args 参数数组（禁止传拼接好的字符串）
   * @param {{onLine?:(line:string)=>void, onError?:(err:Error)=>void, onExit?:(code:number|null)=>void}} handlers
   */
  start(exePath, args, handlers = {}) {
    this.spawnError = null;
    this.proc = spawn(exePath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    for (const stream of [this.proc.stdout, this.proc.stderr]) {
      if (!stream) continue;
      const rl = readline.createInterface({ input: stream });
      rl.on('line', (line) => {
        if (handlers.onLine) handlers.onLine(line);
      });
    }

    this.proc.on('error', (err) => {
      this.spawnError = err;
      if (handlers.onError) handlers.onError(err);
    });

    this.proc.on('exit', (code) => {
      this.proc = null;
      if (handlers.onExit) handlers.onExit(code);
    });

    return this.proc;
  }

  /** 停止进程。Windows 下按进程树强杀，避免只杀父进程留子进程。 */
  stop(timeoutMs = 2000) {
    return new Promise((resolve) => {
      const proc = this.proc;
      if (!proc || proc.exitCode !== null) {
        this.proc = null;
        this.spawnError = null;
        resolve();
        return;
      }

      const pid = proc.pid;
      const timer = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
        this.proc = null;
        this.spawnError = null;
        resolve();
      }, timeoutMs);

      const done = () => {
        clearTimeout(timer);
        this.proc = null;
        this.spawnError = null;
        resolve();
      };

      proc.once('exit', done);

      try {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
        } else {
          proc.kill('SIGKILL');
        }
      } catch {
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      }
    });
  }
}

module.exports = { ProcessHost };
