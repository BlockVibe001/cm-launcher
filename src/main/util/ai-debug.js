// AI 请求失败调试日志：写入 userData/logs/ai-debug.log，超过 1MB 轮转，保留 3 份。
// 所有 Key / Bearer 令牌在落盘前统一脱敏，禁止明文写入。
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const MAX_BYTES = 1024 * 1024;
const KEEP = 3;

function logPath() {
  return path.join(app.getPath('userData'), 'logs', 'ai-debug.log');
}

function mask(key) {
  const k = String(key || '');
  if (k.length <= 8) return '***';
  return `${k.slice(0, 4)}***${k.slice(-2)}`;
}

/** 把文本里的 Key、Bearer 令牌、api_key=… 全部替换为掩码 */
function redact(text, apiKey) {
  let s = String(text == null ? '' : text);
  const key = String(apiKey || '').trim();
  if (key) s = s.split(key).join(mask(key));
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***');
  s = s.replace(/\b(sk|ak)-[A-Za-z0-9._-]{6,}/g, (m) => `${m.slice(0, 4)}***`);
  s = s.replace(/(api[_-]?key|access[_-]?token|authorization)(["'\s:=]+)([^"'\s,}]{6,})/gi, '$1$2***');
  return s;
}

/** 去掉 query、账号密码，只保留可用于定位的地址 */
function safeUrl(u) {
  try {
    const x = new URL(u);
    x.search = '';
    x.username = '';
    x.password = '';
    return x.toString();
  } catch {
    return redact(String(u || ''));
  }
}

function rotate() {
  const p = logPath();
  try {
    if (!fs.existsSync(p) || fs.statSync(p).size < MAX_BYTES) return;
  } catch {
    return;
  }
  // ai-debug.log.3 丢弃，.2 → .3，.1 → .2，当前 → .1
  try { fs.rmSync(`${p}.${KEEP}`, { force: true }); } catch { /* ignore */ }
  for (let i = KEEP - 1; i >= 1; i--) {
    const from = i === 1 ? p : `${p}.${i - 1}`;
    const to = `${p}.${i}`;
    try {
      if (!fs.existsSync(from)) continue;
      fs.rmSync(to, { force: true });
      fs.renameSync(from, to);
    } catch { /* ignore */ }
  }
}

/**
 * 记录一次失败请求。
 * @param {{url?:string,status?:number|string,statusText?:string,body?:string,model?:string,apiKey?:string,note?:string}} info
 */
function logFailure(info = {}) {
  try {
    rotate();
    const dir = path.dirname(logPath());
    fs.mkdirSync(dir, { recursive: true });
    const lines = [
      `[${new Date().toISOString()}] HTTP ${info.status == null ? '-' : info.status}${info.statusText ? ` ${info.statusText}` : ''}`,
      `请求地址：${safeUrl(info.url)}`,
      `模型：${info.model || '(空)'}`,
      info.note ? `说明：${redact(info.note, info.apiKey)}` : '',
      `响应体：${redact(String(info.body == null ? '' : info.body).slice(0, 4000) || '(空)', info.apiKey)}`,
      '',
    ].filter(Boolean);
    fs.appendFileSync(logPath(), `${lines.join('\n')}\n`, 'utf8');
  } catch {
    // 日志写失败不能影响请求本身
  }
}

module.exports = { logPath, logFailure, redact, safeUrl, mask };
