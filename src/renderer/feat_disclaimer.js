/* ============================================================
 * feat_disclaimer.js — 首次安装免责声明
 * 第一次进入启动器时先弹出免责声明；点「我已阅读并同意」后
 * 才继续进入原有新手引导。同意状态写入 localStorage：
 *   cm.disclaimerAccepted = '1'
 * 之后每次启动不再重复弹出。
 * ============================================================ */
(function () {
  'use strict';

  var KEY = 'cm.disclaimerAccepted';
  var mask = null;

  window.__DICT__ = window.__DICT__ || {};
  window.__DICT__['zh-CN'] = Object.assign(window.__DICT__['zh-CN'] || {}, {
    'fx.disclaimer.title': '免责声明',
    'fx.disclaimer.sub': 'NEBULA LAUNCHER · 使用前请先阅读',
    'fx.disclaimer.body':
      '<p><b>1.</b> 星云启动器是独立第三方工具，和 Mojang、微软没有任何关系，不是官方软件，Minecraft商标、版权归 Mojang / 微软所有。</p>' +
      '<p><b>2.</b> 本启动器不存放、不托管任何游戏、模组文件，只提供版本索引链接。原版MC、Horizon、ClassiCube、模组，全部从各个项目官方源直接下载，文件不归我们管控。</p>' +
      '<p><b>3.</b> Horizon、ClassiCube为第三方独立复刻客户端，不是Mojang原版；游玩Horizon，需要你自行持有正版Minecraft资源。</p>' +
      '<p><b>4.</b> 第三方项目有自己的开源协议与版权，相关责任由原作者承担；我们只展示链接，不担保第三方资源的安全与稳定。</p>' +
      '<p><b>5.</b> 启动器按现状提供，不保证全程无故障。你使用本启动器的所有风险自行承担，因使用产生数据丢失、设备问题等，我们不负责。</p>' +
      '<p><b>6.</b> 请遵守Minecraft官方EULA以及各个第三方项目的许可协议，禁止用来做盗版、违规分发等行为。</p>' +
      '<p><b>7.</b> 不同意这份声明，请不要使用本启动器。</p>',
    'fx.disclaimer.agree': '我已阅读并同意',
    'fx.disclaimer.quit': '退出启动器',
    'fx.disclaimer.foot': '同意后不再重复显示',
  });
  window.__DICT__['en'] = Object.assign(window.__DICT__['en'] || {}, {
    'fx.disclaimer.title': 'Disclaimer',
    'fx.disclaimer.sub': 'NEBULA LAUNCHER · Please read before use',
    'fx.disclaimer.body':
      '<p><b>1.</b> Nebula Launcher is an independent third-party tool and is not affiliated with Mojang or Microsoft. Minecraft trademarks and copyright belong to Mojang / Microsoft.</p>' +
      '<p><b>2.</b> This launcher does not store or host any game or mod files; it only provides version index links. All files are downloaded from each project\'s official source and are not controlled by us.</p>' +
      '<p><b>3.</b> Horizon and ClassiCube are independent third-party clients, not Mojang originals; playing Horizon requires your own legal Minecraft resources.</p>' +
      '<p><b>4.</b> Third-party projects have their own licenses and copyright; responsibility lies with their authors. We only display links and do not guarantee the safety or stability of third-party resources.</p>' +
      '<p><b>5.</b> The launcher is provided as-is without any guarantee. You use it at your own risk; we are not liable for data loss or device issues.</p>' +
      '<p><b>6.</b> Follow the Minecraft EULA and all third-party licenses. Piracy and unauthorized distribution are prohibited.</p>' +
      '<p><b>7.</b> If you do not agree, do not use Nebula Launcher.</p>',
    'fx.disclaimer.agree': 'I have read and agree',
    'fx.disclaimer.quit': 'Exit launcher',
    'fx.disclaimer.foot': 'This will not be shown again after you agree',
  });

  function tr(key, fallback) {
    try { return (typeof t === 'function' ? t(key) : fallback) || fallback; }
    catch (e) { return fallback; }
  }
  function isAccepted() {
    try { return localStorage.getItem(KEY) === '1'; } catch (e) { return false; }
  }
  function markAccepted() {
    try { localStorage.setItem(KEY, '1'); } catch (e) { /* ignore */ }
  }

  function injectStyle() {
    if (document.getElementById('fx-disclaimer-style')) return;
    var css = ''
      + '.fx-disclaimer-modal { width:min(520px, 92vw); max-height:min(78vh, 640px); display:flex; flex-direction:column; }'
      + '.fx-disclaimer-sub { font-size:11px; letter-spacing:.14em; text-transform:uppercase; color:var(--text-dim); margin-top:6px; }'
      + '.fx-disclaimer-body { margin:16px 0 14px; line-height:1.72; font-size:13px; color:var(--text-dim); overflow:auto; padding-right:8px; flex:1; min-height:0; }'
      + '.fx-disclaimer-body p { margin:0 0 12px; }'
      + '.fx-disclaimer-body b { color:var(--text); }'
      + '.fx-disclaimer-actions { display:flex; gap:8px; justify-content:flex-end; flex-wrap:wrap; align-items:center; }'
      + '.fx-disclaimer-foot { margin-right:auto; font-size:11px; color:var(--text-dim); opacity:.7; }'
      + '.fx-disclaimer-body::-webkit-scrollbar { width:8px; }'
      + '.fx-disclaimer-body::-webkit-scrollbar-thumb { background:var(--bg-4); border-radius:8px; }';
    var style = document.createElement('style');
    style.id = 'fx-disclaimer-style';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  function close() {
    if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
    mask = null;
  }

  function show() {
    if (isAccepted() || mask) return;
    injectStyle();
    mask = document.createElement('div');
    mask.className = 'modal-mask fx-disclaimer-mask';
    mask.innerHTML = ''
      + '<div class="modal fx-disclaimer-modal" role="dialog" aria-modal="true" aria-labelledby="fx-disclaimer-title">'
      +   '<div class="modal-title" id="fx-disclaimer-title">' + tr('fx.disclaimer.title', '免责声明') + '</div>'
      +   '<div class="fx-disclaimer-sub">' + tr('fx.disclaimer.sub', 'NEBULA LAUNCHER · 使用前请先阅读') + '</div>'
      +   '<div class="fx-disclaimer-body">' + tr('fx.disclaimer.body', '') + '</div>'
      +   '<div class="fx-disclaimer-actions">'
      +     '<span class="fx-disclaimer-foot">' + tr('fx.disclaimer.foot', '同意后不再重复显示') + '</span>'
      +     '<button class="btn ghost" type="button" data-fx-disclaimer="quit">' + tr('fx.disclaimer.quit', '退出启动器') + '</button>'
      +     '<button class="btn primary" type="button" data-fx-disclaimer="agree">' + tr('fx.disclaimer.agree', '我已阅读并同意') + '</button>'
      +   '</div>'
      + '</div>';
    document.body.appendChild(mask);

    mask.querySelector('[data-fx-disclaimer="agree"]').addEventListener('click', function () {
      markAccepted();
      close();
      setTimeout(function () {
        // 同意后进入四步基础环境检查；检查过才落到旧的新手引导。
        if (window.__featSetup && typeof window.__featSetup.show === 'function'
          && typeof window.__featSetup.isDone === 'function' && !window.__featSetup.isDone()) {
          window.__featSetup.show();
          return;
        }
        if (window.__featOnboard && typeof window.__featOnboard.show === 'function'
          && typeof window.__featOnboard.isDone === 'function' && !window.__featOnboard.isDone()) {
          window.__featOnboard.show();
        }
      }, 280);
    });
    mask.querySelector('[data-fx-disclaimer="quit"]').addEventListener('click', function () {
      try {
        if (window.api && typeof api.close === 'function') api.close();
        else window.close();
      } catch (e) { window.close(); }
    });
  }

  window.__featDisclaimer = {
    show: show,
    markAccepted: markAccepted,
    isAccepted: isAccepted,
  };

  if (window.__onHook) {
    window.__onHook('appReady', function () {
      if (isAccepted()) return;
      // 等首页先渲染出来，再叠免责声明；比新手引导稍早一点
      setTimeout(show, 420);
    });
  }
})();
