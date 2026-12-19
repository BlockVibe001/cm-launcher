// 服务器列表（servers.dat）导入导出
// 原版/PCL2/HMCL 的 servers.dat 是 gzip 压缩的 NBT：{ servers: [ {name, ip, icon, acceptTextures} ] }
const fs = require('fs');
const zlib = require('zlib');
const { TAG, parseNbt, writeNbt } = require('./nbt');

function readNbtFile(file) {
  const buf = fs.readFileSync(file);
  // gzip 魔数 1f 8b；没压缩的裸 NBT 也允许
  const raw = (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) ? zlib.gunzipSync(buf) : buf;
  return parseNbt(raw);
}

function str(node) {
  return node && node.t === TAG.STRING ? String(node.v) : '';
}

/** 读 servers.dat，返回 [{name, address, icon}] */
function readServersDat(file) {
  if (!file || !fs.existsSync(file)) throw new Error('文件不存在');
  const root = readNbtFile(file);
  const list = (root.v && root.v.servers && root.v.servers.t === TAG.LIST) ? root.v.servers.v : [];
  const out = [];
  for (const item of list) {
    if (!item || item.t !== TAG.COMPOUND) continue;
    const ip = str(item.v.ip).trim();
    if (!ip) continue;
    out.push({
      name: str(item.v.name).trim() || ip,
      address: ip,
      icon: str(item.v.icon).slice(0, 256),
    });
  }
  return out;
}

/** 把 [{name, address}] 写成标准的 servers.dat */
function writeServersDat(file, servers) {
  const list = (servers || []).map((s) => {
    const address = String(s.address || s.ip || '').trim();
    const name = String(s.name || address).trim() || address;
    const compound = {
      name: { t: TAG.STRING, v: name },
      ip: { t: TAG.STRING, v: address },
      icon: { t: TAG.STRING, v: '' },
      acceptTextures: { t: TAG.BYTE, v: 1 },
    };
    return { t: TAG.COMPOUND, v: compound };
  });
  const root = {
    t: TAG.COMPOUND,
    v: { servers: { t: TAG.LIST, e: TAG.COMPOUND, v: list } },
  };
  const nbt = writeNbt(root, '');
  fs.writeFileSync(file, zlib.gzipSync(nbt));
  return { ok: true, count: list.length };
}

/** 合并：按地址去重（忽略大小写与首尾空格） */
function mergeServers(existing, incoming) {
  const list = Array.isArray(existing) ? existing.slice() : [];
  const seen = new Set(list.map((s) => String(s.address || s.ip || '').trim().toLowerCase()));
  let added = 0;
  for (const s of incoming) {
    const key = String(s.address || '').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    list.push({ name: s.name || s.address, address: s.address, icon: s.icon || '' });
    added++;
  }
  return { list, added };
}

module.exports = { readServersDat, writeServersDat, mergeServers };
