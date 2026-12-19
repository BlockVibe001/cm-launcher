// 联机助手：局域网开房、公网联机（UPnP 自动开端口 / IPv6 直连）、第三方工具收纳与启动
const fs = require('fs');
const os = require('os');
const path = require('path');
const dgram = require('dgram');
const http = require('http');
const zlib = require('zlib');
const { URL } = require('url');
const { spawn } = require('child_process');
const { app, shell } = require('electron');
const config = require('../config');
const logger = require('../logger');
const downloads = require('../system/downloads');
const { downloadFile } = require('./downloader');
const { extractZip } = require('../util/zipread');

/**
 * 预置联机工具。
 * url 留空表示「没有可验证的官方直链」，此时卡片走「装进启动器」——
 * 选一次安装包，由启动器自己解压、定位 exe 并托管，之后永久一键启动。
 * 填上 url 后同一颗按钮会改成自动下载安装。
 * resources/tools/<id>/ 里放了东西的话属于「随启动器内置」，不用下载也不用安装。
 */
const PRESETS = [
  {
    id: 'taohua',
    name: '陶瓦联机',
    icon: '🏺',
    desc: '虚拟局域网联机工具，支持房间号直连',
    // 随启动器内置；下面几条只在内置文件缺失 / 损坏时才用得上。
    // GitHub Releases 在国内经常连不上（连接被拒绝/超时），所以首选 Gitee 镜像
    url: 'https://gitee.com/burningtnt/Terracotta/releases/download/v0.4.2/terracotta-0.4.2-windows-x86_64-pkg.tar.gz',
    mirrors: [
      'https://github.com/burningtnt/Terracotta/releases/download/v0.4.2/terracotta-0.4.2-windows-x86_64-pkg.tar.gz',
      'https://gh-proxy.com/https://github.com/burningtnt/Terracotta/releases/download/v0.4.2/terracotta-0.4.2-windows-x86_64-pkg.tar.gz',
    ],
    page: 'https://gitee.com/burningtnt/Terracotta/releases',
    exes: ['terracotta.exe', 'terracotta-0.4.2-windows-x86_64.exe', '陶瓦联机.exe', 'taohua联机.exe'],
    folders: ['陶瓦联机', 'Terracotta', 'Taohua', 'TaohuaLan'],
  },
  {
    id: 'easytier',
    name: 'EasyTier',
    icon: '🛰️',
    desc: '去中心化组网，跨网络联机；也可当通用内网穿透',
    // 随启动器内置；GitHub 直连不通时自动换公共加速镜像（文件与官方一致）
    url: 'https://github.com/EasyTier/EasyTier/releases/download/v2.6.4/easytier-windows-x86_64-v2.6.4.zip',
    mirrors: [
      'https://gh-proxy.com/https://github.com/EasyTier/EasyTier/releases/download/v2.6.4/easytier-windows-x86_64-v2.6.4.zip',
    ],
    page: 'https://github.com/EasyTier/EasyTier/releases',
    exes: ['easytier-core.exe'],
    folders: ['easytier', 'EasyTier'],
  },
  {
    id: 'redstone',
    name: '红石联机',
    icon: '🔺',
    desc: '国内常用的 MC 内网穿透联机工具',
    // 官网的 webui 下载接口：给的是不带扩展名的裸 exe，所以要显式声明包型和落地文件名
    url: 'https://hongshi.site/api/download/webui?platform=windows&arch=amd64',
    page: 'https://hongshi.site/',
    pkg: 'exe',
    file: 'hongshi-windows-amd64.exe',
    exes: ['hongshi-windows-amd64.exe', '红石联机.exe', 'redstonelan.exe', 'RedstoneLan.exe', '红石.exe'],
    folders: ['红石联机', 'RedstoneLan', 'Redstone'],
  },
  {
    id: 'sakura',
    name: 'Sakura Frp',
    icon: '🌸',
    desc: '通用内网穿透，可自行映射 25565 端口',
    // 官方只提供安装程序（不是绿色包），装进启动器反而添乱，所以只给个下载页
    url: '',
    page: 'https://www.natfrp.com/tunnel/download',
    exes: ['SakuraFrpLauncher.exe', 'SakuraLauncher.exe', 'SakuraFrp.exe'],
    folders: ['SakuraFrpLauncher', 'SakuraFrp'],
  },
];

const CUSTOM_ID = 'custom';

function exists(p) {
  try { fs.accessSync(p); return true; } catch { return false; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** child 是否位于 parent 目录内部（用于区分「启动器托管」和「玩家手动指定」） */
function isUnderDir(child, parent) {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function subdirs(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { return []; }
}

/* ---------- 本机局域网地址 ---------- */

function localIPs() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces || [])) {
    for (const net of list || []) {
      if (net.family !== 'IPv4' && net.family !== 4) continue;
      if (net.internal) continue;
      out.push({ name, address: net.address, netmask: net.netmask });
    }
  }
  // 常见家用网段优先
  const rank = (a) => (a.address.startsWith('192.168.') ? 0
    : a.address.startsWith('10.') ? 1
      : /^172\.(1[6-9]|2\d|3[01])\./.test(a.address) ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}

/* ---------- 公网联机：UPnP 自动端口映射 + IPv6 直连 ---------- */
/*
 * 目标是不依赖任何第三方工具、也不下载任何东西就能让朋友连进来：
 *   ① UPnP：开房时向家用路由自动申请把端口映射到本机，拿到公网 IPv4；
 *   ② IPv6：运营商普遍已下发公网 IPv6，直接给对方 [地址]:端口 即可绕过 NAT。
 * 两者都失败时才需要退回「装进启动器」那套外部工具。
 */

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const IGD_ST = 'urn:schemas-upnp-org:device:InternetGatewayDevice:1';

/** 本机第一个可用的局域网 IPv4，作为 UPnP 映射的内网目标 */
function localIPv4() {
  const l = localIPs();
  return (l[0] && l[0].address) || '';
}

/**
 * 本机可用于直连的公网 IPv6。
 * 只保留全局单播（2000::/3），排除回环、fe80:: 链路本地和 IPv4 映射地址；
 * 家宽的 IPv6 一般就在这里面，对方用 [地址]:端口 直接连，全程不需要任何工具。
 */
function publicIPv6s() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces() || {})) {
    for (const net of list || []) {
      if (net.family !== 'IPv6' && net.family !== 6) continue;
      if (net.internal) continue;
      const address = String(net.address).split('%')[0];
      if (!/^[23]/.test(address)) continue;   // 2000::/3，公网全局单播
      out.push({ name, address });
    }
  }
  return out;
}

/** SSDP 广播找网关（IGD）设备，返回它们描述文件的 LOCATION */
function ssdpDiscover(timeout = 1500) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try { sock.close(); } catch { /* 已关闭 */ }
      resolve(found);
    };
    const search = (st) =>
      `M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDR}:${SSDP_PORT}\r\n`
      + 'MAN: "ssdp:discover"\r\nMX: 1\r\n'
      + `ST: ${st}\r\n\r\n`;

    sock.on('message', (msg, rinfo) => {
      const loc = /LOCATION:\s*(\S+)/i.exec(msg.toString('utf8'));
      if (loc && !found.some((f) => f.location === loc[1])) {
        found.push({ location: loc[1].trim(), from: rinfo.address });
      }
    });
    sock.on('error', finish);
    sock.bind(() => {
      try {
        for (const st of [IGD_ST, 'upnp:rootdevice']) {
          const buf = Buffer.from(search(st));
          sock.send(buf, 0, buf.length, SSDP_PORT, SSDP_ADDR);
        }
      } catch { finish(); }
      setTimeout(finish, timeout);
    });
  });
}

function httpGet(url, timeout = 2500) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve(body));
    });
    req.on('error', reject);
    req.setTimeout(timeout, () => req.destroy(new Error('读取网关描述超时')));
  });
}

/** 从网关描述 XML 里挑出 WAN 连接服务（负责端口映射的那个） */
function parseWanService(xml, baseUrl) {
  const blocks = String(xml).match(/<service>[\s\S]*?<\/service>/gi) || [];
  for (const block of blocks) {
    const type = (/<serviceType>([\s\S]*?)<\/serviceType>/i.exec(block) || [])[1] || '';
    if (!/WAN(IP|PPP)Connection/i.test(type)) continue;
    const ctrl = (/<controlURL>([\s\S]*?)<\/controlURL>/i.exec(block) || [])[1] || '';
    if (!ctrl.trim()) continue;
    try {
      return { serviceType: type.trim(), controlURL: new URL(ctrl.trim(), baseUrl).toString() };
    } catch { /* 控制地址不合法，继续找 */ }
  }
  return null;
}

/** 发一条 UPnP SOAP 指令 */
function soap(controlURL, serviceType, action, body, timeout = 3500) {
  return new Promise((resolve, reject) => {
    const payload = '<?xml version="1.0"?>'
      + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
      + 's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
      + `<u:${action} xmlns:u="${serviceType}">${body}</u:${action}>`
      + '</s:Body></s:Envelope>';
    const u = new URL(controlURL);
    const req = http.request({
      host: u.hostname,
      port: u.port || 80,
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        SOAPAction: `"${serviceType}#${action}"`,
        'Content-Length': Buffer.byteLength(payload),
        Connection: 'close',
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => {
        if (res.statusCode >= 400) reject(new Error(`UPnP 返回 HTTP ${res.statusCode}`));
        else resolve(text);
      });
    });
    req.on('error', reject);
    req.setTimeout(timeout, () => req.destroy(new Error('UPnP 请求超时')));
    req.end(payload);
  });
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * 让路由器把这个端口映射到本机。
 * @returns {Promise<{port:number, ip:string, gateway:string, desc:string}|null>} 失败返回 null（不抛）
 */
async function upnpMap(port, opts = {}) {
  const discover = opts.discover || ssdpDiscover;
  const fetchXml = opts.fetchXml || httpGet;
  const callSoap = opts.callSoap || soap;
  const internal = opts.internalIp || localIPv4();
  const desc = opts.description || 'BlockVibeLauncher';
  if (!port || !internal) return null;

  let gateways = [];
  try { gateways = await discover(opts.timeout || 1500); } catch { return null; }

  for (const gw of gateways) {
    try {
      const xml = await fetchXml(gw.location);
      const svc = parseWanService(xml, gw.location);
      if (!svc) continue;
      await callSoap(svc.controlURL, svc.serviceType, 'AddPortMapping',
        '<NewRemoteHost></NewRemoteHost>'
        + `<NewExternalPort>${port}</NewExternalPort>`
        + '<NewProtocol>TCP</NewProtocol>'
        + `<NewInternalPort>${port}</NewInternalPort>`
        + `<NewInternalClient>${esc(internal)}</NewInternalClient>`
        + '<NewEnabled>1</NewEnabled>'
        + `<NewPortMappingDescription>${esc(desc)}</NewPortMappingDescription>`
        + '<NewLeaseDuration>0</NewLeaseDuration>');
      let ip = '';
      try {
        const r = await callSoap(svc.controlURL, svc.serviceType, 'GetExternalIPAddress',
          '<NewRemoteHost></NewRemoteHost>');
        const m = /<NewExternalIPAddress>([\s\S]*?)<\/NewExternalIPAddress>/i.exec(r);
        ip = m ? m[1].trim() : '';
      } catch { /* 部分路由器不给查，忽略 */ }
      logger.info(`UPnP 端口映射成功：${internal}:${port} → ${ip || '公网 IP 未知'}`);
      return { port, ip, gateway: gw.from, internal, desc };
    } catch { /* 这台网关不行，试下一个 */ }
  }
  logger.info('UPnP 端口映射失败：没有找到支持 UPnP 的网关');
  return null;
}

/** 撤销上面那条映射（退出时清理，避免路由器里越积越多） */
async function upnpUnmap(port, opts = {}) {
  const discover = opts.discover || ssdpDiscover;
  const fetchXml = opts.fetchXml || httpGet;
  const callSoap = opts.callSoap || soap;
  if (!port) return false;
  let gateways = [];
  try { gateways = await discover(opts.timeout || 1200); } catch { return false; }
  for (const gw of gateways) {
    try {
      const svc = parseWanService(await fetchXml(gw.location), gw.location);
      if (!svc) continue;
      await callSoap(svc.controlURL, svc.serviceType, 'DeletePortMapping',
        '<NewRemoteHost></NewRemoteHost>'
        + `<NewExternalPort>${port}</NewExternalPort>`
        + '<NewProtocol>TCP</NewProtocol>');
      return true;
    } catch { /* 试下一个 */ }
  }
  return false;
}

/**
 * 汇总一个端口上所有可用的公网入口。
 * @returns {Promise<{port:number, ipv6:string[], ipv4:object|null}>}
 */
async function publicEndpoints(port, opts = {}) {
  const ipv6 = publicIPv6s();
  const ipv4 = ipv6.length ? null : await upnpMap(port, opts);
  return { port, ipv6: ipv6.map((i) => i.address), ipv4 };
}

/* ---------- 游戏日志里的开房端口 ---------- */

/** 从一行游戏日志里识别「已对局域网开放」的端口，识别不到返回 0 */
function detectLanPort(line) {
  const s = String(line || '');
  const pats = [
    /Local game hosted on port (\d{2,5})/i,
    /Started serving on (?:[0-9a-fA-F:.]+:)?(\d{2,5})/i,
    /Started on port (\d{2,5})/i,
    /Opening (?:LAN|to LAN) on port (\d{2,5})/i,
    /Listening on .*:(\d{2,5})/i,
  ];
  for (const re of pats) {
    const m = re.exec(s);
    if (m) {
      const p = Number(m[1]);
      if (p >= 1024 && p <= 65535) return p;
    }
  }
  return 0;
}

/* ---------- 工具探测 ---------- */

function searchRoots() {
  const home = app.getPath('home');
  const roots = [];
  const push = (p) => { if (p && isDir(p) && !roots.includes(p)) roots.push(p); };
  for (const key of ['appData', 'userData', 'temp', 'desktop', 'documents', 'downloads']) {
    try { push(app.getPath(key)); } catch { /* 某些平台无此目录 */ }
  }
  if (process.env.LOCALAPPDATA) push(path.join(process.env.LOCALAPPDATA, 'Programs'));
  if (process.env.ProgramFiles) push(process.env.ProgramFiles);
  if (process.env['ProgramFiles(x86)']) push(process.env['ProgramFiles(x86)']);
  push(path.join(home, 'Desktop'));
  push(path.join(home, 'Downloads'));
  return roots;
}

/** 在目录中按文件名匹配查找 exe（深度受限） */
function findExe(root, exeNames, depth = 3) {
  if (depth < 0) return null;
  let items = [];
  try { items = fs.readdirSync(root, { withFileTypes: true }); } catch { return null; }
  for (const it of items) {
    const full = path.join(root, it.name);
    if (it.isFile()) {
      if (exeNames.some((n) => n.toLowerCase() === it.name.toLowerCase())) return full;
    }
  }
  for (const it of items) {
    if (!it.isDirectory()) continue;
    const found = findExe(path.join(root, it.name), exeNames, depth - 1);
    if (found) return found;
  }
  return null;
}

function detectOne(preset, roots) {
  // ① 先看预设的目录名
  for (const root of roots) {
    for (const folder of preset.folders) {
      const dir = path.join(root, folder);
      if (!isDir(dir)) continue;
      const exe = findExe(dir, preset.exes, 2);
      if (exe) return exe;
    }
  }
  // ② 再在整个搜索根里找同名 exe
  for (const root of roots) {
    const exe = findExe(root, preset.exes, 2);
    if (exe) return exe;
  }
  return '';
}

/* ---------- 收纳到启动器自己的工具目录 ---------- */

/** 启动器托管的工具根目录：%userData%/tools/<id>/ */
function toolsRoot() {
  return path.join(app.getPath('userData'), 'tools');
}

function toolDir(id) {
  const dir = path.join(toolsRoot(), id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 兜底：目录里任意一个可执行文件（不知道确切文件名时用） */
function firstExe(root, depth = 3) {
  if (depth < 0) return '';
  let items = [];
  try { items = fs.readdirSync(root, { withFileTypes: true }); } catch { return ''; }
  for (const it of items) {
    if (it.isFile() && /\.(exe|bat|cmd)$/i.test(it.name)) return path.join(root, it.name);
  }
  for (const it of items) {
    if (!it.isDirectory()) continue;
    const found = firstExe(path.join(root, it.name), depth - 1);
    if (found) return found;
  }
  return '';
}

/** 在托管目录里找该工具的 exe */
function managedExe(id) {
  const dir = path.join(toolsRoot(), id);
  if (!isDir(dir)) return '';
  const preset = PRESETS.find((p) => p.id === id);
  return findExe(dir, (preset && preset.exes) || [], 3) || firstExe(dir, 3);
}

/* ---------- 随启动器一起分发的内置工具 ---------- */

/**
 * 内置工具目录：开发时是仓库里的 resources/tools，打包后是安装目录的 resources/tools。
 * 放在这里的工具点一下就能用，不需要下载，也不需要玩家自己准备安装包。
 */
function bundledRoot() {
  // 不只看 app.isPackaged：某些环境（CI、套壳 IDE）会强制 isPackaged=true，
  // 导致开发态去 process.resourcesPath 找 tools 而永远找不到。
  // 直接判断哪个目录真实存在，两个运行形态都能命中。
  const devDir = path.join(__dirname, '..', '..', '..', 'resources', 'tools');
  const pkgDir = path.join(process.resourcesPath || '', 'tools');
  return isDir(devDir) ? devDir : pkgDir;
}

function bundledExe(id) {
  const preset = PRESETS.find((p) => p.id === id);
  const dir = path.join(bundledRoot(), id);
  if (!isDir(dir)) return '';
  return findExe(dir, (preset && preset.exes) || [], 2) || firstExe(dir, 2);
}

/**
 * 统一的 exe 解析顺序：
 * 手动指定 → 启动器托管（装进来的）→ 随包内置 → 本机已装的同款软件。
 */
function resolveExe(id) {
  const saved = (config.get('lanTools') || {})[id] || {};
  if (saved.path && exists(saved.path)) return saved.path;
  if (id === CUSTOM_ID) return '';
  const preset = PRESETS.find((p) => p.id === id);
  return managedExe(id) || bundledExe(id) || (preset ? detectOne(preset, searchRoots()) : '');
}

/** 极简 tar 解包：只取普通文件（官方绿色包就这个形态），不做链接 / 权限 */
function untar(buf, dir) {
  let off = 0;
  const out = [];
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    const name = header.subarray(0, 100).toString('utf8').replace(/\0[\s\S]*$/, '').trim();
    if (!name) break;   // 连续两个全零块表示归档结束
    const size = parseInt(header.subarray(124, 136).toString('utf8').replace(/\0[\s\S]*$/, '').trim(), 8) || 0;
    const type = header[156];
    const dataOff = off + 512;
    if (type === 0 || type === 48) {   // '0' = 普通文件
      const safe = path.normalize(name).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
      const dest = path.join(dir, safe);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf.subarray(dataOff, dataOff + size));
      out.push(safe);
    }
    off = dataOff + Math.ceil(size / 512) * 512;
  }
  return out;
}

/** 把安装包（zip / tar.gz / exe / bat）解压收纳进托管目录，并自动定位 exe */
function install(id, file) {
  if (!exists(file)) throw new Error('安装包不存在');
  const dir = toolDir(id);
  const preset = PRESETS.find((p) => p.id === id);
  // 下载接口给的是裸 exe，统一改成 preset 声明的名字，方便之后按名字定位
  const keep = (preset && preset.file) || path.basename(file);
  if (/\.zip$/i.test(file)) {
    extractZip(file, dir);
  } else if (/\.tar\.gz$|\.tgz$/i.test(file)) {
    untar(zlib.gunzipSync(fs.readFileSync(file)), dir);
  } else {
    const dest = path.join(dir, keep);
    // 包已经在托管目录里（就是下载落地的位置）时复制自己会报错，跳过即可
    if (path.resolve(dest) !== path.resolve(file)) fs.copyFileSync(file, dest);
    else if (path.basename(file) !== keep) fs.renameSync(file, dest);
  }
  const exe = managedExe(id);
  // 自动收纳的路径由启动器管理，不算「玩家手动指定」
  if (exe) setPath(id, exe, undefined, { manual: false });
  logger.info(exe ? `联机工具已收纳：${id} → ${exe}` : `联机工具已收纳但未找到可执行文件：${id}`);
  return { dir, exe };
}

/**
 * 把下载 / 解压 / 写盘过程中的底层错误归成一类，给出「下一步该做什么」。
 * 玩家看到的不能只是 fetch 的原文，否则「404」「ECONNREFUSED」「EPERM」
 * 全都长得像同一句「失败」，没法判断是源失效、断网还是杀软拦截。
 * kind: nourl | notfound | network | checksum | permission | extract | download
 */
function classifyToolError(raw, preset, urls) {
  const err = raw instanceof Error ? raw : new Error(String(raw || '未知错误'));
  const msg = String(err.message || '');
  const code = String((err.cause && err.cause.code) || err.code || '');
  const all = `${msg} ${code}`;
  const name = (preset && preset.name) || '该工具';
  const first = urls && urls.length ? `（${urls[0]}）` : '';

  let kind = 'download';
  if (code === 'nourl' || /没有配置下载地址/.test(msg)) kind = 'nourl';
  else if (/HTTP\s+(404|410)/i.test(msg)) kind = 'notfound';
  else if (/SHA1|校验/i.test(msg)) kind = 'checksum';
  else if (/不是有效的安装包/.test(msg)) kind = 'invalidpkg';
  else if (/EPERM|EACCES|EBUSY|EROFS|ENOSPC|EISDIR/i.test(all)) kind = 'permission';
  else if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|fetch failed|abort|timeout|超时/i.test(all)) kind = 'network';
  else if (code === 'extract' || /解压|安装包不存在|没有找到可执行文件/.test(msg)) kind = 'extract';

  const netReason = /ECONNREFUSED/i.test(all) ? '连接被拒绝'
    : /ENOTFOUND|EAI_AGAIN/i.test(all) ? '域名解析失败'
      : /ETIMEDOUT|timeout|超时/i.test(all) ? '连接超时'
        : /ECONNRESET/i.test(all) ? '连接被重置'
          : '无法建立连接';
  const text = {
    nourl: `${name} 没有可直接下载的地址：请点「打开下载页」手动下载，或点「指定」选择本机已安装的可执行文件。`,
    notfound: `${name} 的下载地址已失效（HTTP 404，官方文件可能已下架或版本号变了）${first}。请点「打开下载页」手动下载最新安装包，或点「指定」选用本机已有的程序。`,
    network: `${name} 下载失败：网络不可达（${netReason}）${first}。请检查网络或代理后重试；也可以点「打开下载页」手动下载，或点「指定」选择本地文件。`,
    checksum: `${name} 校验不通过：下载的文件不完整或已损坏（临时文件已清理）。请重试，或手动下载后用「指定」选择。`,
    invalidpkg: `${name} 下载到的不是有效的安装包（镜像可能返回了错误页），已删除。请重试、点「打开下载页」手动下载，或点「指定」选择本地文件。`,
    permission: `${name} 写入工具目录失败（${code || '权限被拒绝'}）。通常是被安全软件拦截或没有写权限：请把启动器加入杀软白名单，或点「指定」直接指向已有的程序。`,
    extract: `${name} 已下载，但解压后没有找到可执行文件。可能下载到的是错误页面或包不完整，请重试，或手动解压后用「指定」选择程序。`,
    download: `${name} 下载失败：${msg || '未知原因'}。可以重试、点「打开下载页」手动下载，或点「指定」选择本地文件。`,
  }[kind];

  const out = new Error(text);
  out.kind = kind;
  out.cause = err;
  return out;
}

/** 粗略校验下载到的包类型：镜像返回的 HTML 错误页 / 空文件不能当安装包继续解压 */
function looksLikePackage(file, kind) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4);
    fs.readSync(fd, buf, 0, 4, 0);
    fs.closeSync(fd);
    if (kind === 'zip') return buf[0] === 0x50 && buf[1] === 0x4b;       // PK
    if (kind === 'targz') return buf[0] === 0x1f && buf[1] === 0x8b;     // gzip
    return buf[0] === 0x4d && buf[1] === 0x5a;                            // MZ
  } catch { return false; }
}

/** 配置了 url 的预置工具：启动器自己下载并收纳（大陆优先走镜像） */
async function fetchTool(id) {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) throw new Error('未知的联机工具');

  const already = managedExe(id);
  if (already) return { dir: path.dirname(already), exe: already };

  const urls = [preset.url, ...(preset.mirrors || [])].filter(Boolean);
  if (!urls.length) throw classifyToolError(Object.assign(new Error('no url'), { code: 'nourl' }), preset);

  const dir = toolDir(id);
  // 收纳时要靠扩展名判断怎么解包；下载地址不带扩展名的（如官网接口）由 preset.pkg 说了算
  const kind = preset.pkg || (/\.zip(\?|$)/i.test(urls[0]) ? 'zip' : /\.tar\.gz(\?|$)|\.tgz(\?|$)/i.test(urls[0]) ? 'targz' : 'exe');
  const name = kind === 'zip' ? 'package.zip' : kind === 'targz' ? 'package.tar.gz' : (preset.file || 'package.exe');
  const pkg = path.join(dir, name);
  await downloads.track(`获取 ${preset.name}`, 'tool', async (onProgress) => {
    let lastErr = null;
    for (const u of urls) {
      try {
        await downloadFile(u, pkg, null, undefined, onProgress, {
          label: preset.name,
          log: true,
        });
        return pkg;
      } catch (e) {
        lastErr = e;
        logger.info(`下载 ${preset.name} 失败，换下一个源：${u}（${e.message}）`);
      }
    }
    throw classifyToolError(lastErr || new Error('所有下载源都不可用'), preset, urls);
  }, { url: urls[0], dest: pkg });

  if (!looksLikePackage(pkg, kind)) {
    try { fs.rmSync(pkg, { force: true }); } catch { /* ignore */ }
    throw classifyToolError(Object.assign(new Error('下载到的不是有效的安装包'), { code: 'extract' }), preset, urls);
  }

  let res;
  try {
    res = install(id, pkg);
  } catch (e) {
    throw classifyToolError(Object.assign(new Error(e.message || String(e)), { code: 'extract' }), preset, urls);
  }
  if (!res.exe) {
    throw classifyToolError(Object.assign(new Error('没有找到可执行文件'), { code: 'extract' }), preset, urls);
  }
  return res;
}

function detect() {
  const saved = config.get('lanTools') || {};
  const roots = searchRoots();
  const toolsRootDir = toolsRoot();
  const tools = PRESETS.map((p) => {
    const savedPath = (saved[p.id] && saved[p.id].path) || '';
    const managed = managedExe(p.id);
    const bundled = bundledExe(p.id);
    // 手动指定：玩家在界面里点「指定」选的路径；老配置没有 manual 标记，
    // 但路径不在托管目录里的，同样按手动指定处理
    const manual = savedPath && exists(savedPath)
      && (saved[p.id].manual === true || !isUnderDir(savedPath, toolsRootDir))
      ? savedPath : '';
    const scanned = detectOne(p, roots);
    const path0 = manual || managed || bundled || scanned;
    return {
      id: p.id,
      name: p.name,
      icon: p.icon,
      desc: p.desc,
      path: path0,
      found: !!path0,
      source: manual ? 'manual' : managed ? 'managed' : bundled ? 'bundled' : scanned ? 'detected' : '',
      manual: !!manual,
      managed: !!managed,
      bundled: !!bundled,
      auto: !!p.url,
      page: p.page || '',
      custom: false,
    };
  });

  const customPath = (saved[CUSTOM_ID] && saved[CUSTOM_ID].path) || '';
  tools.push({
    id: CUSTOM_ID,
    name: (saved[CUSTOM_ID] && saved[CUSTOM_ID].name) || '自定义工具',
    icon: '🧩',
    desc: '添加任意可执行文件（其他联机工具 / 自己写的脚本）',
    path: customPath,
    found: !!customPath && exists(customPath),
    source: customPath ? 'manual' : '',
    manual: !!customPath,
    custom: true,
  });

  return { tools, ips: localIPs(), ipv6: publicIPv6s() };
}

function setPath(id, p, name, opts = {}) {
  const all = { ...(config.get('lanTools') || {}) };
  if (!p) delete all[id];
  else all[id] = { path: p, name: name || all[id]?.name || '', manual: opts.manual === true };
  config.set('lanTools', all);
  logger.info(p ? `登记联机工具 ${id}：${p}${opts.manual ? '（手动指定）' : ''}` : `清除联机工具 ${id}`);
  return all;
}

/**
 * 红石联机默认会用系统浏览器打开 WebUI。
 * 这里用官方 `--no-browser` 参数让它只打印本地地址，再交给系统默认浏览器打开。
 * 不走启动器内置浏览器，避免玩家在网页里误触内置浏览器的下载/登录逻辑。
 */
function launchRedstone(exe) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['--no-browser'], {
      cwd: path.dirname(exe),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let settled = false;
    let timer = null;
    let output = '';
    const finish = (err, url) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        try { child.kill(); } catch { /* 已经退出 */ }
        reject(err);
        return;
      }
      try { child.unref(); } catch { /* 忽略 */ }
      // 显式交给系统默认浏览器，不经过启动器内置浏览器
      shell.openExternal(url).catch(() => { /* 打开失败时进程已经启动，玩家仍可手动访问 */ });
      resolve({ path: exe, pid: child.pid, url, external: true });
    };
    const scan = (buf) => {
      output += String(buf || '');
      const m = output.match(/http:\/\/127\.0\.0\.1:\d+\/?/);
      if (m) finish(null, m[0]);
    };
    child.stdout.on('data', scan);
    child.stderr.on('data', scan);
    child.on('error', (e) => finish(new Error(`红石联机启动失败：${e.message}`)));
    child.on('exit', (code) => {
      if (!settled) finish(new Error(`红石联机已退出（${code}），没有返回 WebUI 地址`));
    });
    timer = setTimeout(() => {
      finish(new Error('红石联机没有返回 WebUI 地址（等待超时），请确认红石版本是最新的'));
    }, 8000);
  });
}

function launch(id) {
  const preset = PRESETS.find((p) => p.id === id);
  const exe = resolveExe(id);
  if (!exe) {
    throw new Error(preset
      ? `没有找到 ${preset.name} 的可执行文件：请先点「一键获取」或「打开下载页」，也可以点「指定」选择本机已安装的程序。`
      : '未找到该工具的可执行文件，请先手动指定');
  }
  if (!exists(exe)) throw new Error('可执行文件不存在，请重新指定');

  // 红石联机：不再让 exe 拉起系统浏览器，改为把它的 WebUI 地址交给星云浏览器
  if (id === 'redstone') return launchRedstone(exe);

  const child = spawn(exe, [], {
    cwd: path.dirname(exe),
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  logger.info(`启动联机工具：${exe}`);
  return { path: exe, pid: child.pid };
}

module.exports = {
  detect,
  localIPs,
  publicIPv6s,
  upnpMap,
  upnpUnmap,
  publicEndpoints,
  detectLanPort,
  parseWanService,
  setPath,
  launch,
  install,
  fetchTool,
  classifyToolError,
  toolsRoot,
  bundledRoot,
  bundledExe,
  resolveExe,
  managedExe,
  PRESETS,
};