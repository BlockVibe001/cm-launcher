// 星云直连后台：Electron 只跟 nebula-direct.exe 用 JSON 行通信。
// 核心逻辑在 Go（MIT），这里只负责进程、命令、状态转发。
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const logger = require('./logger');

const DEFAULT_STUN = 'stun.cloudflare.com:3478';

let child = null;
let seq = 0;
let buffer = '';
const pending = new Map();
const listeners = new Set();
let state = { role: 'offline', room: '', code: '', udpAddr: '', tcpAddr: '', peers: [], error: '' };
let pollTimer = null;

function startPoll() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (!child || state.role === 'offline') return;
    request({ cmd: 'state' }, 4000).catch(() => {});
  }, 3000);
}

function stopPoll() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

function exePath() {
  const env = process.env.NEBULA_DIRECT_EXE;
  if (env && fs.existsSync(env)) return env;
  const dev = path.join(__dirname, '..', '..', 'resources', 'netcore', 'nebula-direct.exe');
  const pkg = path.join(process.resourcesPath || '', 'netcore', 'nebula-direct.exe');
  return fs.existsSync(dev) ? dev : pkg;
}

function available() {
  const p = exePath();
  return !!p && fs.existsSync(p);
}

function notify() {
  for (const cb of listeners) {
    try { cb({ ...state }); } catch { /* 界面钩子不能影响后台 */ }
  }
}

function failPending(msg) {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.reject(new Error(msg));
  }
  pending.clear();
}

function handleEvent(ev) {
  if (!ev || !ev.event) return;
  if (ev.id && pending.has(ev.id)) {
    const p = pending.get(ev.id);
    pending.delete(ev.id);
    clearTimeout(p.timer);
    if (ev.event === 'error') p.reject(new Error(ev.message || '联机核心出错'));
    else p.resolve(ev);
  }
  if (ev.event === 'hosting') {
    state = { ...state, role: 'host', room: ev.room || '', code: ev.code || '', error: '' };
    startPoll();
  } else if (ev.event === 'joined') {
    state = { ...state, role: 'guest', room: ev.room || state.room, udpAddr: ev.udpAddr || '', tcpAddr: ev.tcpAddr || '', error: '' };
    startPoll();
  } else if (ev.event === 'left') {
    state = { role: 'offline', room: '', code: '', udpAddr: '', tcpAddr: '', peers: [], error: '' };
    stopPoll();
  } else if (ev.event === 'state') {
    const snap = ev.snapshot || {};
    state = {
      ...state,
      role: ev.role || state.role,
      room: ev.room || state.room,
      host: snap.host || '',
      backup: snap.backup || '',
      peers: snap.peers || [],
    };
  } else if (ev.event === 'error') {
    state = { ...state, error: ev.message || '联机核心出错' };
  }
  notify();
}

function ensure() {
  if (child && !child.killed) return;
  const exe = exePath();
  if (!exe || !fs.existsSync(exe)) throw new Error('缺少 nebula-direct.exe（resources/netcore 未随包安装）');
  child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += String(chunk || '');
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try { handleEvent(JSON.parse(line)); } catch (e) { logger.info(`直连后台输出无法解析：${e.message}`); }
    }
  });
  child.stderr.on('data', (d) => logger.info(`直连后台：${String(d || '').trim()}`));
  child.on('exit', (code) => {
    child = null;
    failPending(`直连后台已退出（${code}）`);
    stopPoll();
    state = { role: 'offline', room: '', code: '', udpAddr: '', tcpAddr: '', peers: [], error: '' };
    notify();
  });
  child.on('error', (e) => {
    failPending(`直连后台启动失败：${e.message}`);
  });
}

function request(cmd, timeout = 12000) {
  ensure();
  const id = String(++seq);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('直连后台等待超时'));
    }, timeout);
    pending.set(id, { resolve, reject, timer });
    try {
      child.stdin.write(`${JSON.stringify({ ...cmd, id })}\n`);
    } catch (e) {
      clearTimeout(timer);
      pending.delete(id);
      reject(e);
    }
  });
}

function peerOf(opts) {
  const id = (opts && opts.peerId) || `pc-${Date.now().toString(36)}`;
  return {
    id,
    name: (opts && opts.name) || 'PC',
    edition: (opts && opts.edition) || 'java',
    score: Number((opts && opts.score) || 80),
  };
}

function stunOf(opts) {
  if (!opts || opts.stun === false) return '';
  if (typeof opts.stun === 'string' && opts.stun.trim()) return opts.stun.trim();
  return DEFAULT_STUN;
}

function host(opts = {}) {
  return request({
    cmd: 'host',
    room: opts.room || 'nebula',
    peer: peerOf(opts),
    roomPort: Number(opts.roomPort) || 25566,
    relayPort: Number(opts.relayPort) || 25567,
    tcpRelayPort: Number(opts.tcpRelayPort) || 25568,
    gameAddr: opts.gameAddr || '127.0.0.1:19132',
    tcpGameAddr: opts.tcpGameAddr || '127.0.0.1:25565',
    stun: stunOf(opts),
    secret: opts.secret || '',
    edgeControl: opts.edgeControl || '',
    edgeToken: opts.edgeToken || '',
  });
}

function join(opts = {}) {
  return request({
    cmd: 'join',
    room: opts.room || 'nebula',
    roomAddr: opts.roomAddr || opts.code || '',
    peer: peerOf(opts),
    udpPort: Number(opts.udpPort) || 19133,
    tcpPort: Number(opts.tcpPort) || 25566,
    stun: stunOf(opts),
    secret: opts.secret || '',
  });
}

function joinEdge(opts = {}) {
  return request({
    cmd: 'joinEdge',
    edgeAddr: opts.addr || opts.edgeAddr || opts.code || '',
    udpPort: Number(opts.udpPort) || 19133,
    tcpPort: Number(opts.tcpPort) || 25566,
  });
}

function terraHost(opts = {}) {
  return request({
    cmd: 'terraHost',
    room: opts.room || '',
    player: opts.player || '',
    terraExe: opts.terraExe || '',
    terraPortFile: opts.terraPortFile || '',
    terraPort: Number(opts.terraPort) || 0,
  }, 45000);
}

function terraJoin(opts = {}) {
  return request({
    cmd: 'terraJoin',
    room: opts.room || '',
    player: opts.player || '',
    terraExe: opts.terraExe || '',
    terraPortFile: opts.terraPortFile || '',
    terraPort: Number(opts.terraPort) || 0,
  }, 45000);
}

function terraState() {
  return request({ cmd: 'terraState' }, 5000);
}

function terraLeave() {
  return request({ cmd: 'terraLeave' }, 5000).catch(() => ({ event: 'left' }));
}

function getState() {
  return { ...state };
}

function leave() {
  if (!child || child.killed) {
    stopPoll();
    state = { role: 'offline', room: '', code: '', udpAddr: '', tcpAddr: '', peers: [], error: '' };
    notify();
    return Promise.resolve({ event: 'left' });
  }
  return request({ cmd: 'leave' }, 5000).catch(() => ({ event: 'left' }));
}

function shutdown() {
  if (!child || child.killed) return;
  try { child.stdin.write(`${JSON.stringify({ cmd: 'quit', id: String(++seq) })}\n`); } catch { /* 已退出 */ }
  const c = child;
  child = null;
  setTimeout(() => { try { c.kill(); } catch { /* 已退出 */ } }, 1500);
}

function onState(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

module.exports = {
  available,
  exePath,
  host,
  join,
  joinEdge,
  terraHost,
  terraJoin,
  terraState,
  terraLeave,
  leave,
  getState,
  shutdown,
  onState,
  DEFAULT_STUN,
};
