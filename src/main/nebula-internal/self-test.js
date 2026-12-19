'use strict';

const assert = require('assert');
const fs = require('fs');
const pc = require('./private-code');
const direct = require('./index');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${name}: ${err.message}`);
  }
}

(async () => {
  await test('房卡：N 开头、数字分组、能往返', () => {
    const code = pc.encode({ host: '112.32.244.109:54270', gamePort: 25565 });
    assert.ok(/^N\d{4}(-\d{4})+$/.test(code), '格式应为 N0000-0000…');
    const out = pc.decode(code);
    assert.strictEqual(out.host, '112.32.244.109:54270');
    assert.strictEqual(out.gamePort, 25565);
    assert.strictEqual(out.internalOnly, true);
    assert.strictEqual(out.room, pc.WIRE_ROOM);
  });

  await test('房卡：IPv6 也能编', () => {
    const code = pc.encode({ host: '[2409:8a30:9a72:3281:8836:cf63:7479:8]:54270', gamePort: 19132 });
    const out = pc.decode(code);
    assert.strictEqual(out.host, '[2409:8a30:9a72:3281:8836:cf63:7479:8]:54270');
    assert.strictEqual(out.gamePort, 19132);
  });

  await test('房卡：抄错一位就拒绝', () => {
    const code = pc.encode({ host: '10.126.126.1:25565', gamePort: 25565 });
    const digits = code.replace(/[^0-9]/g, '');
    const bad = String((Number(digits[3]) + 1) % 10);
    const changed = code.replace(digits[3], bad);
    assert.throws(() => pc.decode(changed), /校验失败|内容损坏|位数不对|端口不对/);
  });

  await test('私有码：拒绝外部前缀', () => {
    assert.throws(() => pc.decode('NEBULA:room@host'), /不是星云直连码/);
  });

  await test('网络名：同房间稳定、不同房间不同', () => {
    const a = pc.deriveNetwork('alpha');
    const b = pc.deriveNetwork('alpha');
    const c = pc.deriveNetwork('beta');
    assert.deepStrictEqual(a, b);
    assert.notStrictEqual(a.name, c.name);
    assert.notStrictEqual(a.secret, c.secret);
    assert.ok(a.name.startsWith('nb'));
    assert.strictEqual(a.secret.length, 32);
  });

  await test('startHost：调用自研直连核心并返回内部码', async () => {
    let hostArgs = null;
    const fake = {
      host: (args) => { hostArgs = args; return { code: '1.2.3.4:25566' }; },
      leave: () => {},
    };
    const r = await direct.startHost({ room: '内部房', gamePort: 25566, direct: fake });
    assert.strictEqual(hostArgs.room, pc.WIRE_ROOM);
    assert.strictEqual(hostArgs.gameAddr, '127.0.0.1:25566');
    assert.ok(/^N\d{4}(-\d{4})+$/.test(r.code));
    assert.strictEqual(r.address, '127.0.0.1:25566');
    assert.strictEqual(direct.parse(r.code).host, '1.2.3.4:25566');
    assert.strictEqual(direct.parse(r.code).gamePort, 25566);
  });

  await test('join：只接受星云直连码并转发到直连核心', async () => {
    let joinArgs = null;
    const fake = {
      join: (args) => { joinArgs = args; return { tcpAddr: '127.0.0.1:25566', udpAddr: '127.0.0.1:19133' }; },
      leave: () => {},
    };
    const code = pc.encode({ host: '1.2.3.4:25566', gamePort: 25566 });
    const r = await direct.join({ code, direct: fake });
    assert.strictEqual(joinArgs.room, pc.WIRE_ROOM);
    assert.strictEqual(joinArgs.roomAddr, '1.2.3.4:25566');
    assert.strictEqual(joinArgs.tcpPort, 25566);
    assert.strictEqual(r.address, '127.0.0.1:25566');
  });

  await test('join：普通兼容码不能进星云直连', async () => {
    const fake = { join: () => { throw new Error('不应调用'); }, leave: () => {} };
    await assert.rejects(() => direct.join({ code: 'NEBULA:room@x', direct: fake }), /不是星云直连码/);
  });

  await test('零第三方依赖：只用 Node 内置模块与自研直连核心', () => {
    const src = [
      fs.readFileSync(require.resolve('./private-code'), 'utf8'),
      fs.readFileSync(require.resolve('./index'), 'utf8'),
    ].join('\n');
    const requires = [...src.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]);
    assert.deepStrictEqual([...new Set(requires)].sort(), ['../nebula-direct', './card', './private-code', 'crypto', 'os']);
  });

  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
