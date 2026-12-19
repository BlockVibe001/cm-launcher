/**
 * 极简 WebDAV 客户端：只覆盖云同步需要的几个方法。
 *
 * 约定：
 * - 只接受 HTTPS，本机回环地址允许 HTTP；
 * - Basic Auth；
 * - 20 秒超时；
 * - PUT 优先写到 .tmp 再 MOVE，服务端不支持 MOVE 时回退直接 PUT。
 */
const fs = require('fs');
const http = require('http');
const https = require('https');

const TIMEOUT = 20000;
const MAX_REDIRECTS = 3;

function isLoopback(host) {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function normalizeBase(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('请先填写 WebDAV 地址');
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new Error('WebDAV 地址格式不正确');
  }
  if (!['https:', 'http:'].includes(u.protocol)) throw new Error('WebDAV 地址必须以 https:// 开头');
  if (u.protocol === 'http:' && !isLoopback(u.hostname)) {
    throw new Error('出于安全考虑，WebDAV 地址必须使用 HTTPS（本机地址除外）');
  }
  u.hash = '';
  u.search = '';
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return u;
}

function okStatus(status) {
  return status >= 200 && status < 300;
}

function statusError(res, action) {
  const map = {
    401: '账号或密码错误',
    403: '账号没有访问权限',
    404: '路径不存在',
    405: '服务端不支持该操作',
    409: '目录不存在或路径冲突',
    412: '服务端拒绝覆盖',
    507: '云端容量不足',
  };
  const err = new Error(`${action}失败：${map[res.status] || `HTTP ${res.status}`}`);
  err.status = res.status;
  return err;
}

/** 解析 WebDAV 的 207 Multi-Status，命名空间前缀可有可无 */
function parseMultistatus(xml, base) {
  const out = [];
  const blocks = String(xml || '').match(/<(?:[\w-]+:)?response\b[\s\S]*?<\/(?:[\w-]+:)?response>/gi) || [];
  const tag = (block, name) => {
    const m = block.match(new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i'));
    return m ? m[1].trim() : '';
  };
  for (const block of blocks) {
    const href = tag(block, 'href');
    if (!href) continue;
    let url;
    try { url = new URL(href, base); } catch { continue; }
    const pathName = decodeURIComponent(url.pathname);
    const trimmed = pathName.replace(/\/+$/, '');
    out.push({
      href: url.href,
      path: pathName,
      name: trimmed.split('/').pop() || '',
      isDir: /<(?:[\w-]+:)?collection\b/i.test(block),
      size: Number(tag(block, 'getcontentlength')) || 0,
      modified: tag(block, 'getlastmodified'),
    });
  }
  return out;
}

function createClient({ url, username, password }) {
  const base = normalizeBase(url);
  const auth = (username || password)
    ? 'Basic ' + Buffer.from(`${username || ''}:${password || ''}`).toString('base64')
    : '';

  const makeUrl = (rel) => new URL(String(rel || '').replace(/^\/+/, ''), base);

  function send(method, target, opts, left) {
    return new Promise((resolve, reject) => {
      const lib = target.protocol === 'https:' ? https : http;
      const headers = { ...(opts.headers || {}) };
      if (auth) headers.Authorization = auth;

      let body = opts.body;
      if (body != null) {
        if (!Buffer.isBuffer(body)) body = Buffer.from(String(body));
        headers['Content-Length'] = body.length;
      } else if (opts.file) {
        headers['Content-Length'] = opts.fileSize;
      }

      const req = lib.request(target, { method, headers, timeout: TIMEOUT }, (res) => {
        const status = res.statusCode || 0;
        const loc = res.headers.location;

        if (loc && [301, 302, 303, 307, 308].includes(status) && left > 0) {
          res.resume();
          let next;
          try {
            next = new URL(loc, target);
          } catch {
            reject(new Error('服务端返回了无效的重定向地址'));
            return;
          }
          const nextMethod = status === 303 ? 'GET' : method;
          const nextOpts = status === 303
            ? { ...opts, body: null, file: null }
            : opts;
          send(nextMethod, next, nextOpts, left - 1).then(resolve, reject);
          return;
        }

        if (opts.toFile) {
          const ws = fs.createWriteStream(opts.toFile);
          let size = 0;
          let failed = false;
          res.on('data', (chunk) => {
            size += chunk.length;
            if (opts.maxBytes && size > opts.maxBytes && !failed) {
              failed = true;
              res.destroy(new Error('文件超过大小上限'));
              ws.destroy();
            }
          });
          res.pipe(ws);
          ws.on('finish', () => { if (!failed) resolve({ status, headers: res.headers, size }); });
          ws.on('error', reject);
          res.on('error', reject);
          return;
        }

        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (opts.maxBytes && size > opts.maxBytes) {
            res.destroy(new Error('响应超过大小上限'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      });

      req.on('timeout', () => req.destroy(new Error('连接超时（20 秒）')));
      req.on('error', reject);

      if (opts.file) {
        const rs = fs.createReadStream(opts.file);
        rs.on('error', reject);
        rs.pipe(req);
      } else {
        if (body != null) req.write(body);
        req.end();
      }
    });
  }

  const request = (method, rel, opts = {}) => send(method, makeUrl(rel), opts, MAX_REDIRECTS);

  async function ensureCollection(rel) {
    const parts = String(rel || '').split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i += 1) {
      const p = parts.slice(0, i).join('/');
      // eslint-disable-next-line no-await-in-loop
      const res = await request('MKCOL', p);
      if (!okStatus(res.status) && res.status !== 405 && res.status !== 301 && res.status !== 302) {
        throw statusError(res, `创建目录 ${p}`);
      }
    }
  }

  async function getText(rel) {
    const res = await request('GET', rel);
    if (res.status === 404) return null;
    if (!okStatus(res.status)) throw statusError(res, '读取');
    return res.body.toString('utf8');
  }

  async function getToFile(rel, file, maxBytes) {
    const res = await request('GET', rel, { toFile: file, maxBytes });
    if (res.status === 404) {
      try { fs.unlinkSync(file); } catch {}
      return null;
    }
    if (!okStatus(res.status)) {
      try { fs.unlinkSync(file); } catch {}
      throw statusError(res, '下载');
    }
    return res;
  }

  async function put(rel, buffer, contentType) {
    const type = contentType || 'application/json; charset=utf-8';
    const tmp = `${rel}.tmp-${Date.now()}`;
    const res = await request('PUT', tmp, { body: buffer, headers: { 'Content-Type': type } });
    if (!okStatus(res.status)) throw statusError(res, '上传');
    const mv = await request('MOVE', tmp, {
      headers: { Destination: makeUrl(rel).href, Overwrite: 'T' },
    });
    if (okStatus(mv.status)) return { via: 'move' };
    const direct = await request('PUT', rel, { body: buffer, headers: { 'Content-Type': type } });
    if (!okStatus(direct.status)) throw statusError(direct, '上传');
    try { await request('DELETE', tmp); } catch {}
    return { via: 'put' };
  }

  /**
   * 列出目录（PROPFIND Depth:1）。返回的是服务端原始条目，包含目录自身。
   * 部分轻量服务端不支持 Depth:1，调用方需要自己兜底。
   */
  async function list(rel) {
    const res = await request('PROPFIND', rel, { headers: { Depth: '1' } });
    if (res.status === 404) return [];
    if (!okStatus(res.status) && res.status !== 207) throw statusError(res, '列出目录');
    return parseMultistatus(res.body.toString('utf8'), base);
  }

  async function putFile(rel, file, contentType) {
    const size = fs.statSync(file).size;
    const type = contentType || 'application/octet-stream';
    const tmp = `${rel}.tmp-${Date.now()}`;
    const res = await request('PUT', tmp, {
      file,
      fileSize: size,
      headers: { 'Content-Type': type },
    });
    if (!okStatus(res.status)) throw statusError(res, '上传');
    const mv = await request('MOVE', tmp, {
      headers: { Destination: makeUrl(rel).href, Overwrite: 'T' },
    });
    if (okStatus(mv.status)) return { via: 'move', size };
    const direct = await request('PUT', rel, {
      file,
      fileSize: size,
      headers: { 'Content-Type': type },
    });
    if (!okStatus(direct.status)) throw statusError(direct, '上传');
    try { await request('DELETE', tmp); } catch {}
    return { via: 'put', size };
  }

  /**
   * 能力探测：OPTIONS 读 Allow，PROPFIND 验证读权限，MKCOL 创建同步目录，
   * MOVE 用一个不存在的源做非破坏性探测。任何一项失败都只记录 warning。
   */
  async function probe() {
    const capabilities = { move: null, mkcol: null, propfind: null };
    const warnings = [];

    try {
      const res = await request('OPTIONS', '');
      if (res.status === 401) throw Object.assign(new Error('账号或密码错误'), { status: 401 });
      if (res.status === 403) throw Object.assign(new Error('账号没有访问权限'), { status: 403 });
      if (!okStatus(res.status) && res.status !== 405) warnings.push(`OPTIONS 返回 HTTP ${res.status}`);
      const allow = String(res.headers.allow || '').toUpperCase();
      if (allow) {
        capabilities.move = allow.includes('MOVE');
        capabilities.mkcol = allow.includes('MKCOL');
        if (!capabilities.move) warnings.push('服务端不支持 MOVE，将改为直接 PUT（同步仍可用）');
      }
    } catch (e) {
      if (e.status === 401 || e.status === 403) throw e;
      warnings.push(`OPTIONS 探测失败：${e.message}`);
    }

    try {
      const res = await request('PROPFIND', '', { headers: { Depth: '0' } });
      if (res.status === 401) throw Object.assign(new Error('账号或密码错误'), { status: 401 });
      capabilities.propfind = okStatus(res.status) || res.status === 207;
      if (!capabilities.propfind) warnings.push(`PROPFIND 返回 HTTP ${res.status}`);
    } catch (e) {
      if (e.status === 401) throw e;
      warnings.push(`PROPFIND 探测失败：${e.message}`);
    }

    try {
      await ensureCollection('nebula-launcher');
      if (capabilities.mkcol === null) capabilities.mkcol = true;
    } catch (e) {
      if (e.status === 401 || e.status === 403) throw e;
      warnings.push(`无法创建同步目录：${e.message}`);
      if (capabilities.mkcol === null) capabilities.mkcol = false;
    }

    if (capabilities.move === null) {
      try {
        const res = await request('MOVE', '.probe-not-exist', {
          headers: { Destination: makeUrl('.probe-target').href, Overwrite: 'F' },
        });
        if (res.status === 401) throw Object.assign(new Error('账号或密码错误'), { status: 401 });
        capabilities.move = ![405, 501].includes(res.status);
        if (!capabilities.move) warnings.push('服务端不支持 MOVE，将改为直接 PUT（同步仍可用）');
      } catch (e) {
        if (e.status === 401) throw e;
        warnings.push(`MOVE 探测失败：${e.message}`);
      }
    }

    return { ok: true, capabilities, warnings };
  }

  return {
    base: base.href,
    request,
    ensureCollection,
    getText,
    getToFile,
    put,
    putFile,
    list,
    probe,
    absolute: (rel) => makeUrl(rel).href,
  };
}

module.exports = { createClient, normalizeBase };
