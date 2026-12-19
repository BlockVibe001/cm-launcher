# 星云直连（内部专用）

这个模块是**新做的独立直连模式**，不修改 `src/main/link` 里的兼容通道，也不覆盖现有的 `src/main/nebula-direct.js`（Go 直连后台）。

## 分层

| 层 | 对谁开放 | 说明 |
|---|---|---|
| `NEBULA-DIRECT:` 星云直连 | 只给星云启动器内部 | 私有 AES-GCM 码，只有星云能解；传输走自研 Go 直连核心 |
| PCL / 陶瓦 / EasyTier / IP 等兼容通道 | 所有支持的启动器 | 继续走 `src/main/link`，保持互通 |

其他启动器即使拿到一个 `NEBULA-DIRECT:` 码，也解不出房间名和房主公网地址，不能加入同一张网络。

## 文件

- `private-code.js`：私有码编解码、过期校验、内部网络名派生
- `index.js`：建房 / 加入，调用 `src/main/nebula-direct.js` 的 Go 直连核心
- `self-test.js`：私有码、篡改、过期、跨模式拒绝、零依赖检查

## API

```js
const direct = require('./nebula-internal');

// 房主：先开好游戏局域网，再生成内部直连码
const { code, address } = await direct.startHost({ room: '内部房', gamePort: 25565 });

// 加入方：只接受 NEBULA-DIRECT: 码
const result = await direct.join({ code });
```

传输直接复用 `nebula-direct.exe`（STUN + P2P），不会弹 EasyTier 的管理员授权。IPC：`nebula:internalHost` / `nebula:internalJoin` / `nebula:internalLeave`；预加载暴露为 `nebulaInternalHost` / `nebulaInternalJoin` / `nebulaInternalLeave`。渲染层的「星云直连（仅星云内部）」已改走这里，旧 `NEBULA:` 房卡仍保留兼容。

## 边界

- 私有码里的内部密钥在客户端二进制中，能挡住普通用户和其他启动器，但不能替代服务端鉴权；不要把码公开到论坛/群。
- 当前没有账号 / 白名单校验；要严格限定到“只有内部人员能用”，还需要下一步接登录态或内部授权，这一层这次没有做。
- 现有 `src/main/link` 一行未改；PCL / 陶瓦 / 手动 EasyTier 仍全部开放。
