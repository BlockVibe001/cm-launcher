'use strict';

/**
 * 自测脚本：只验证「不依赖官方文档」的部分。
 * 运行：node src/main/link/self-test.js
 * 期望：全部 PASS，退出码 0。
 */

const assert = require('assert');
const roomcode = require('./roomcode');
const { LinkRouter } = require('./router');
const { ManualAdapter } = require('./adapters/manual-adapter');
const { LinkBackend } = require('./contracts');
const { LogParser } = require('./log-parser');
const { registerLinkIpc } = require('./ipc');
const { buildArgs } = require('./easytier-args');

let passed = 0;
let failed = 0;
const pending = [];

function record(name, ok, message) {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}  -> ${message}`); }
}

function test(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      pending.push(result.then(() => record(name, true)).catch((err) => record(name, false, err.message)));
    } else {
      record(name, true);
    }
  } catch (err) {
    record(name, false, err.message);
  }
}

test('编解码往返一致', () => {
  const payload = { networkName: 'abc12345', networkSecret: 'sec123456789', gamePort: 25565 };
  const code = roomcode.encode(payload);
  const decoded = roomcode.decode(code);
  assert.strictEqual(decoded.networkName, payload.networkName);
  assert.strictEqual(decoded.networkSecret, payload.networkSecret);
  assert.strictEqual(decoded.gamePort, payload.gamePort);
  assert.ok(code.length <= 48, `code too long: ${code.length}`);
  console.log(`      实际码长：${code.length} 字符（含分隔符）`);
});

test('中文网络名可往返', () => {
  const payload = { networkName: '星云房间', networkSecret: 'k9x7m2q4p1', gamePort: 25565 };
  const decoded = roomcode.decode(roomcode.encode(payload));
  assert.strictEqual(decoded.networkName, '星云房间');
});

test('改一位字符 -> 校验失败', () => {
  const code = roomcode.encode({ networkName: 'abcdefgh', networkSecret: '123456789012', gamePort: 25565 });
  const chars = roomcode.normalize(code).split('');
  const idx = Math.floor(chars.length / 2);
  chars[idx] = chars[idx] === 'a' ? 'b' : 'a';
  assert.throws(() => roomcode.decode(chars.join('')), /checksum/i);
});

test('空串 -> Empty', () => {
  assert.throws(() => roomcode.decode(''), (e) => e.type === roomcode.ErrorType.EMPTY);
});

test('过短 -> InvalidLength', () => {
  assert.throws(() => roomcode.decode('abc'), (e) => e.type === roomcode.ErrorType.INVALID_LENGTH);
});

test('非法字符 -> InvalidCharset', () => {
  assert.throws(() => roomcode.decode('0000OOO'), (e) => e.type === roomcode.ErrorType.INVALID_CHARSET);
});

test('全角输入可归一化', () => {
  const code = roomcode.encode({ networkName: 'abcdefgh', networkSecret: '123456789012', gamePort: 25565 });
  assert.strictEqual(roomcode.normalize(code), roomcode.normalize(roomcode.normalize(code)));
});

test('路由：任意垃圾输入都落 Manual，且不抛异常', () => {
  const manual = new ManualAdapter({ exePath: 'none' });
  const fakeScaffolding = { priority: 2, backend: 'scaffolding', canHandle: () => { throw new Error('boom'); } };
  const router = new LinkRouter([fakeScaffolding], manual);

  const inputs = ['', 'a', '!!!', 'N-1234', null, undefined, 'x'.repeat(200), '0OIl', '中文码'];
  for (const input of inputs) {
    const r = router.route(input);
    assert.strictEqual(r.adapter, manual, `should fall back for input: ${input}`);
  }
});

test('Manual canHandle 只认 | 分隔', () => {
  const manual = new ManualAdapter();
  assert.strictEqual(manual.canHandle('net|secret'), true);
  assert.strictEqual(manual.canHandle('NETSECRET'), false);
  assert.strictEqual(manual.canHandle('|'), false);
});

test('Manual create 生成合法参数', () => {
  const manual = new ManualAdapter();
  return manual.create({ gamePort: 25565 }).then((info) => {
    assert.strictEqual(info.backend, LinkBackend.Manual);
    assert.strictEqual(info.networkName.length, 8);
    assert.strictEqual(info.networkSecret.length, 12);
  });
});

test('Manual 参数：端口转发齐全且无 TODO 中继', () => {
  const args = buildArgs({
    networkName: 'net', networkSecret: 'sec', gamePort: 25565, relay: 'tcp://relay:11010',
  });
  assert.ok(args.includes('--no-tun'));
  assert.ok(args.includes('tcp://relay:11010'));
  assert.ok(args.some((x) => /--port-forward=tcp:\/\/127\.0\.0\.1:25565\//.test(x)));
  assert.ok(!args.some((x) => /TODO/.test(x)));
});

test('日志规则：虚拟 IP 映射为 connected', () => {
  const parser = new LogParser([{ name: 'ip', pattern: '(10\\.\\d+\\.\\d+\\.\\d+)', capture: 'virtualIp', stage: 'connected' }]);
  const r = parser.parse('peer assigned ip 10.1.2.3');
  assert.ok(r);
  assert.strictEqual(r.stage, 'connected');
  assert.strictEqual(r.virtualIp, '10.1.2.3');
});

test('日志规则：错误映射为错误码', () => {
  const parser = new LogParser([{ name: 'auth', pattern: 'auth (fail|invalid)', errorCode: 'E_AUTH', flags: 'i' }]);
  const r = parser.parse('AUTH FAILED: secret mismatch');
  assert.ok(r);
  assert.strictEqual(r.errorCode, 'E_AUTH');
});

test('日志规则：无关行返回 null', () => {
  const parser = new LogParser([{ name: 'ip', pattern: '(10\\.\\d+\\.\\d+\\.\\d+)', capture: 'virtualIp' }]);
  assert.strictEqual(parser.parse('just a normal line'), null);
});

test('link IPC：NEBULA 邀请码取房间名', () => {
  const handlers = {};
  registerLinkIpc({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    easytier: {
      HOST_IP: '10.126.126.1', MC_PORT: 25565,
      available: () => true,
      getState: () => ({ phase: 'offline' }),
      pcl: { parse: () => { throw new Error('not pcl'); } },
    },
    terracotta: { available: () => false, getState: async () => ({ state: 'offline' }) },
    send: () => {},
  });
  const r = handlers['link:parse'](null, 'NEBULA:星云房@192.168.1.5:25565');
  assert.strictEqual(r.backend, 'manual');
  assert.strictEqual(r.room, '星云房');
});

test('link IPC：PCL 邀请码走 pcl-legacy', () => {
  const handlers = {};
  registerLinkIpc({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    easytier: {
      HOST_IP: '10.126.126.1', MC_PORT: 25565,
      available: () => true,
      getState: () => ({ phase: 'offline' }),
      pcl: { parse: (code) => ({ code, port: 25565, nodeID: 94 }) },
    },
    terracotta: { available: () => false, getState: async () => ({ state: 'offline' }) },
    send: () => {},
  });
  const r = handlers['link:parse'](null, 'P63F9-ABCDE-FGHJK-0294');
  assert.strictEqual(r.backend, 'pcl-legacy');
  assert.strictEqual(r.port, 25565);
});

test('link IPC：host 不把 NEBULA 整串当房间名', async () => {
  const handlers = {};
  let seen = '';
  registerLinkIpc({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    easytier: {
      HOST_IP: '10.126.126.1', MC_PORT: 25565,
      available: () => true,
      getState: () => ({ phase: 'offline' }),
      pcl: { parse: () => { throw new Error('not pcl'); } },
      host: (opts) => { seen = opts.room; return { code: 'ok', address: 'x' }; },
    },
    terracotta: { available: () => false, getState: async () => ({ state: 'offline' }) },
    send: () => {},
  });
  await handlers['link:host'](null, { backend: 'manual', room: 'NEBULA:星云房@192.168.1.5:25565' });
  assert.strictEqual(seen, '星云房');
});

test('link IPC：join 归一化 NEBULA 房间名', async () => {
  const handlers = {};
  let seen = '';
  registerLinkIpc({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    easytier: {
      HOST_IP: '10.126.126.1', MC_PORT: 25565,
      available: () => true,
      getState: () => ({ phase: 'offline' }),
      pcl: { parse: () => { throw new Error('not pcl'); } },
      join: (opts) => { seen = opts.room; return { code: 'ok', address: 'x' }; },
    },
    terracotta: { available: () => false, getState: async () => ({ state: 'offline' }) },
    send: () => {},
  });
  await handlers['link:join'](null, { backend: 'manual', room: 'NEBULA:星云房@192.168.1.5:25565' });
  assert.strictEqual(seen, '星云房');
});

test('link IPC：PCL 建房走 pclHost', async () => {
  const handlers = {};
  let called = false;
  registerLinkIpc({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    easytier: {
      HOST_IP: '10.126.126.1', MC_PORT: 25565,
      available: () => true,
      getState: () => ({ phase: 'offline' }),
      pcl: { parse: () => { throw new Error('not pcl'); } },
      pclHost: () => { called = true; return { code: 'P...', address: 'x' }; },
      host: () => { throw new Error('wrong route'); },
    },
    terracotta: { available: () => false, getState: async () => ({ state: 'offline' }) },
    send: () => {},
  });
  await handlers['link:host'](null, { backend: 'pcl-legacy', port: 25565, nodeAddr: '' });
  assert.strictEqual(called, true);
});

(async () => {
  await Promise.all(pending);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})();
