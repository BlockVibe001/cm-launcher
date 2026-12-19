'use strict';

const { LinkBackend } = require('./contracts');

/**
 * link:* IPC 的统一入口。
 * 只做「参数归一 + 转发」，真正的组网仍走已经验证过的 easytier / terracotta，
 * 避免为了新命名空间再拉起第二套联机进程。
 */
function registerLinkIpc({ ipcMain, easytier, terracotta, send }) {
  let active = '';

  function roomOf(raw) {
    const text = String(raw || '').trim();
    const m = /^NEBULA:([^@\s]+)/i.exec(text);
    return m ? m[1] : text;
  }

  const easyState = (backend) => (s) => send('link:state', { backend, ...s });
  const terraState = (backend) => (s) => send('link:state', { backend, ...s });

  ipcMain.handle('link:info', () => ({
    manual: easytier.available(),
    terracotta: terracotta.available(),
    hostIp: easytier.HOST_IP,
    gamePort: easytier.MC_PORT,
  }));

  ipcMain.handle('link:state', async () => ({
    active,
    manual: easytier.getState(),
    terracotta: await terracotta.getState(),
  }));

  ipcMain.handle('link:parse', (_e, raw) => {
    const text = String(raw || '').trim();
    if (!text) return { backend: LinkBackend.Manual, code: '' };
    const terra = /U\/[0-9A-Z-]{16,19}/i.exec(text);
    if (terra) return { backend: LinkBackend.Terracotta, code: terra[0].toUpperCase() };
    const nebula = /^NEBULA:([^@\s]+)/i.exec(text);
    if (nebula) return { backend: LinkBackend.Manual, room: nebula[1] };
    try {
      const pcl = easytier.pcl.parse(text);
      if (pcl && pcl.code) return { backend: LinkBackend.PclLegacy, ...pcl };
    } catch { /* 不是 PCL 码就继续往下 */ }
    if (/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/i.test(text)) {
      return { backend: LinkBackend.Terracotta, code: `U/${text.toUpperCase()}` };
    }
    if (text.includes('|')) {
      const [name, secret, relay] = text.split('|').map((x) => x.trim());
      return { backend: LinkBackend.Manual, networkName: name || '', networkSecret: secret || '', relay: relay || '' };
    }
    return { backend: LinkBackend.Manual, code: text };
  });

  ipcMain.handle('link:host', async (_e, opts = {}) => {
    const backend = opts.backend || LinkBackend.Manual;
    if (backend === LinkBackend.Terracotta) {
      active = LinkBackend.Terracotta;
      return terracotta.host({
        name: opts.room || opts.name || '',
        player: opts.player || '',
        onState: terraState(LinkBackend.Terracotta),
      });
    }
    if (backend === LinkBackend.PclLegacy) {
      active = LinkBackend.PclLegacy;
      return easytier.pclHost({ ...opts, onState: easyState(LinkBackend.PclLegacy) });
    }
    active = LinkBackend.Manual;
    if (opts.networkName && opts.networkSecret) {
      return easytier.manualHost({
        name: opts.networkName, secret: opts.networkSecret, port: opts.gamePort,
        nodes: opts.nodes, onState: easyState(LinkBackend.Manual),
      });
    }
    return easytier.host({
      room: roomOf(opts.room || opts.code || opts.networkName),
      nodes: opts.nodes, onState: easyState(LinkBackend.Manual),
    });
  });

  ipcMain.handle('link:join', async (_e, opts = {}) => {
    const backend = opts.backend || LinkBackend.Manual;
    if (backend === LinkBackend.Terracotta) {
      active = LinkBackend.Terracotta;
      return terracotta.join({
        room: opts.room || opts.code || '',
        player: opts.player || '',
        onState: terraState(LinkBackend.Terracotta),
      });
    }
    if (backend === LinkBackend.PclLegacy) {
      active = LinkBackend.PclLegacy;
      return easytier.pclJoin({ ...opts, onState: easyState(LinkBackend.PclLegacy) });
    }
    active = LinkBackend.Manual;
    if (opts.networkName && opts.networkSecret) {
      return easytier.manualJoin({
        name: opts.networkName, secret: opts.networkSecret,
        remotePort: opts.gamePort, localPort: opts.localPort || opts.gamePort,
        nodes: opts.nodes, onState: easyState(LinkBackend.Manual),
      });
    }
    return easytier.join({
      room: roomOf(opts.room || opts.code || opts.networkName),
      nodes: opts.nodes, onState: easyState(LinkBackend.Manual),
    });
  });

  ipcMain.handle('link:leave', async () => {
    const was = active;
    active = '';
    if (was === LinkBackend.Terracotta) return terracotta.leave();
    return easytier.leave();
  });
}

module.exports = { registerLinkIpc };
