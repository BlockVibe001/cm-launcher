// PCL 简洁联机标记约定（Scaffolding 兼容邀请码）
// 只实现公开约定，不复制任何第三方启动器源码。
// 规范：https://github.com/Meloong-Git/PCL/wiki/简洁联机标记约定
const https = require('https');

const VERSION = '02';
const HOST_IP = '10.114.114.114';
const DEFAULT_NODE_ID = 94;
const DEFAULT_NODE_ADDR = 'tcp://mc1.easytier.cn:55558';
/** 节点接口不可达时，至少保证官方 94 号节点能被解析出来 */
const KNOWN_NODES = { 94: DEFAULT_NODE_ADDR };
/** 官方 94 节点不可达时，补几个社区公共中继；PCL 约定允许追加节点 */
const EXTRA_PEERS = [
  'tcp://183.230.36.171:11010',
  'tcp://et.sumnight.top:11010',
  'tcp://easytier.weiai.org.cn:11010',
  'tcp://225284.xyz:11010',
];
const ALPHABET = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';

let cache = { at: 0, nodes: [] };

const hex4 = (n) => Number(n).toString(16).padStart(4, '0').toUpperCase();
const hex3 = (n) => Number(n).toString(16).padStart(3, '0').toUpperCase();

function random5() {
  let s = '';
  for (let i = 0; i < 5; i += 1) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return s;
}

/** 统一大小写与易混字符：O→0，I→1 */
function normalize(code) {
  return String(code || '').trim().toUpperCase().replace(/O/g, '0').replace(/I/g, '1');
}

/** 生成 v2 邀请码；nodeID 为 0 表示自定义节点 */
function generate(port, nodeId = DEFAULT_NODE_ID, attachment = '') {
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('端口必须是 1-65535 的整数');
  const id = Number(nodeId);
  if (!Number.isInteger(id) || id < 0 || id > 4095) throw new Error('节点 ID 必须是 0-4095');
  return normalize(`P${hex4(p)}-${random5()}-${random5()}-${VERSION}${hex3(id)}${attachment || ''}`);
}

/** 解析并校验 v2 邀请码 */
function parse(code) {
  const s = normalize(code);
  if (s.length < 23) throw new Error('邀请码太短');
  if (s[0] !== 'P' || s[5] !== '-' || s[11] !== '-' || s[17] !== '-') throw new Error('邀请码格式不对');
  if (s.slice(18, 20) !== VERSION) throw new Error('邀请码版本不是 02');
  if (!/^[0-9A-F]{4}$/.test(s.slice(1, 5))) throw new Error('端口段不是十六进制');
  if (!/^[0-9A-F]{3}$/.test(s.slice(20, 23))) throw new Error('节点段不是十六进制');
  if (!/^[0-9A-Z-]+$/.test(s.slice(0, 23))) throw new Error('邀请码含非法字符');
  return {
    port: parseInt(s.slice(1, 5), 16),
    networkName: s.slice(0, 11),
    networkSecret: s.slice(12, 17),
    nodeID: parseInt(s.slice(20, 23), 16),
    attachment: s.slice(23) || '',
    code: s,
  };
}

function requestJson(url, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) { reject(new Error(`HTTP ${res.statusCode}`)); return; }
        try { resolve(JSON.parse(text)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('节点接口超时')));
    req.on('error', reject);
  });
}

async function fetchPage(base, page) {
  const u = new URL(base);
  u.searchParams.set('page', String(page));
  u.searchParams.set('per_page', '1000');
  const j = await requestJson(u.toString());
  if (!j || j.success === false || !j.data || !Array.isArray(j.data.items)) throw new Error('节点接口返回异常');
  return { items: j.data.items, total: Number(j.data.total_pages) || 1 };
}

/** 拉取 EasyTier 公共节点；失败时退回内置的最小可用节点 */
async function fetchNodes(force = false) {
  if (!force && cache.nodes.length && Date.now() - cache.at < 10 * 60 * 1000) return cache.nodes;
  const bases = ['https://uptime.easytier.cn/api/nodes', 'https://easytier.meloong.com/'];
  for (const base of bases) {
    try {
      const first = await fetchPage(base, 1);
      const all = [...first.items];
      for (let p = 2; p <= first.total; p += 1) {
        const next = await fetchPage(base, p);
        all.push(...next.items);
      }
      const nodes = all.map((n) => ({
        id: Number(n.id),
        address: String(n.address || ''),
        tags: Array.isArray(n.tags) ? n.tags : [],
        active: n.is_active !== false && n.is_approved !== false,
        relay: !!n.allow_relay,
        usage: Number(n.usage_percentage) || 0,
        health: Number(n.health_percentage_24h) || 0,
      })).filter((n) => n.address && n.active && Number.isInteger(n.id));
      if (nodes.length) {
        cache = { at: Date.now(), nodes };
        return nodes;
      }
    } catch { /* 换下一个源 */ }
  }
  cache = { at: Date.now(), nodes: [{ id: DEFAULT_NODE_ID, address: DEFAULT_NODE_ADDR, tags: ['国内', 'MC中继'], active: true, relay: false, usage: 0, health: 100 }] };
  return cache.nodes;
}

/** 建房选一个低负载的国内 MC 节点；没有可用数据就用 94 */
async function pickNode() {
  const nodes = await fetchNodes();
  const ok = nodes.filter((n) => n.tags.includes('国内') && n.tags.includes('MC中继'));
  const list = ok.length ? ok : nodes;
  const score = (n) => n.usage * (110 - n.health);
  list.sort((a, b) => score(a) - score(b));
  const pick = list.find((n) => !n.relay) || list[0] || { id: DEFAULT_NODE_ID, address: DEFAULT_NODE_ADDR };
  return { id: pick.id, address: pick.address };
}

/** 按邀请码里的节点 ID 找地址；找不到时用内置节点表，未知 ID 交给自定义节点 */
async function nodeAddress(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return '';
  if (KNOWN_NODES[n]) return KNOWN_NODES[n];
  const nodes = await fetchNodes();
  const hit = nodes.find((x) => x.id === n && x.address);
  return hit ? hit.address : '';
}

/** 统一节点地址写法：没写协议时默认 tcp:// */
function normalizeNodeAddr(addr) {
  const s = String(addr || '').trim();
  if (!s) return '';
  return /^[a-z0-9+.-]+:\/\//i.test(s) ? s : `tcp://${s}`;
}

function safeName(text, fallback) {
  const s = String(text || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 24);
  return s || fallback;
}

function peerArgs(nodeAddr) {
  const list = [nodeAddr, ...EXTRA_PEERS].filter(Boolean);
  return ['-p', ...Array.from(new Set(list))];
}

/** 房主参数：固定 10.114.114.114，只放行 MC 端口 */
function hostArgs(code, nodeAddr, port, name = 'Server') {
  const d = parse(code);
  return [
    '--encryption-algorithm=chacha20',
    ...peerArgs(nodeAddr),
    '--network-name', d.networkName,
    '--network-secret', d.networkSecret,
    '-i', HOST_IP,
    '--hostname', `Server-${safeName(name, 'Nebula')}`,
    '--tcp-whitelist', String(port),
    '--udp-whitelist', String(port),
  ];
}

/** 加入者参数：Client 前缀 + 本地端口转发 + 不放行入站 */
function guestArgs(code, nodeAddr, localPort, name = '') {
  const d = parse(code);
  const suffix = safeName(name, require('crypto').randomBytes(3).toString('hex'));
  return [
    '--encryption-algorithm=chacha20',
    ...peerArgs(nodeAddr),
    '--network-name', d.networkName,
    '--network-secret', d.networkSecret,
    '--hostname', `Client-${suffix}`,
    ...['tcp', 'udp'].flatMap((proto) => [
      `--port-forward=${proto}://127.0.0.1:${localPort}/${HOST_IP}:${d.port}`,
      `--port-forward=${proto}://[::1]:${localPort}/${HOST_IP}:${d.port}`,
    ]),
    '--tcp-whitelist=0',
    '--udp-whitelist=0',
    '--no-tun',
    '-d',
  ];
}

module.exports = {
  VERSION,
  HOST_IP,
  DEFAULT_NODE_ID,
  DEFAULT_NODE_ADDR,
  normalize,
  generate,
  parse,
  fetchNodes,
  pickNode,
  nodeAddress,
  normalizeNodeAddr,
  hostArgs,
  guestArgs,
};
