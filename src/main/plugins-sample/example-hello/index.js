/**
 * 示例插件：最小可用的插件长什么样。
 *
 * 约定：
 * - 导出 activate(ctx)，启动器加载插件时调用一次；
 * - ctx.registerCommand 注册一个可执行命令；
 * - ctx.registerUiEntry 注册一个可展示的界面入口（返回 HTML 字符串）；
 * - 任何抛错都会被启动器捕获，只影响本插件，不会拖垮启动器。
 */
module.exports = {
  activate(ctx) {
    // 插件自己的配置存在 plugins/<id>/config.json，和启动器配置互不干扰
    const cfg = ctx.getConfig();
    if (!cfg.firstRunAt) ctx.setConfig({ firstRunAt: Date.now() });

    ctx.registerCommand({
      id: 'hello',
      title: '打个招呼',
      run() {
        return '你好！这是示例插件注册的第一个命令。';
      },
    });

    ctx.registerUiEntry({
      id: 'about',
      title: '插件说明',
      render(c) {
        return [
          '<b>示例插件 v' + c.version + '</b>',
          '<div style="margin-top:8px;line-height:1.7">',
          '这个插件只做三件事：注册一个命令、注册一个界面入口、加载时弹一条通知。',
          '<br>你可以复制 <code>plugins/example-hello</code> 目录来写自己的插件。',
          '<br>配置值 firstRunAt：' + (ctx.getConfig().firstRunAt || '—'),
          '</div>',
        ].join('');
      },
    });

    ctx.notify('示例插件', '已加载，可在 设置 → 插件 里试用');
    ctx.log('示例插件已激活');
  },

  deactivate() {
    // 可选：停用 / 重新加载前调用，用来清理定时器等资源
  },
};
