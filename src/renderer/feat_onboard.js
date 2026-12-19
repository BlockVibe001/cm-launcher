/* ============================================================
 * feat_onboard.js — 新手引导
 * 亮点：点“去下载/去资源中心”先收起引导，不再压住后面的弹窗；
 *       首次默认 C 盘时把“选游戏目录”并进引导，不再单独弹一次。
 * ============================================================ */
(function () {
  'use strict';

  var KEY = 'cm.onboarded';

  /* 统一线性图标（替代彩色 emoji，保持苹果风单色质感） */
  var SVG_ATTR = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"';
  var ICONS = {
    spark: '<svg ' + SVG_ATTR + '><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3Z"/><path d="M19 14.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z"/></svg>',
    folder: '<svg ' + SVG_ATTR + '><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2c.7 0 1.3.3 1.8.8l1.4 1.4h6.6A2.5 2.5 0 0 1 21 9.7v6.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-9Z"/></svg>',
    download: '<svg ' + SVG_ATTR + '><path d="M12 4v10.5"/><path d="M8 11l4 4 4-4"/><path d="M4.5 19h15"/></svg>',
    grid: '<svg ' + SVG_ATTR + '><rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="13" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><rect x="13" y="13" width="7" height="7" rx="1.8"/></svg>',
    check: '<svg ' + SVG_ATTR + '><circle cx="12" cy="12" r="8.5"/><path d="M8.4 12.4l2.4 2.4 4.8-5.2"/></svg>',
    close: '<svg ' + SVG_ATTR + '><path d="M18 6 6 18M6 6l12 12"/></svg>',
    back: '<svg ' + SVG_ATTR + '><path d="M15 18l-6-6 6-6"/></svg>'
  };

  window.__DICT__ = window.__DICT__ || {};
  window.__DICT__['zh-CN'] = Object.assign(window.__DICT__['zh-CN'] || {}, {
    'fx.onboard.welcome.title': '欢迎使用星云启动器',
    'fx.onboard.welcome.body': '先选好游戏文件放哪，再装一个版本，几分钟就能开玩。',
    'fx.onboard.dir.title': '先选游戏文件放哪',
    'fx.onboard.dir.body': '默认会放在 C 盘。建议选 D/E 等空间大的盘，版本、模组、存档都放这里，不占 C 盘。',
    'fx.onboard.dir.pick': '选择目录',
    'fx.onboard.dir.keep': '就用当前目录',
    'fx.onboard.download.title': '下载第一个版本',
    'fx.onboard.download.body': '选原版或 Fabric/Forge，点下载后自动装好，不用再手动补文件。',
    'fx.onboard.download.go': '去下载版本',
    'fx.onboard.center.title': '资源中心',
    'fx.onboard.center.body': '模组、光影、资源包、皮肤都在这里；下载记录会写到「下载与日志」。',
    'fx.onboard.center.go': '打开资源中心',
    'fx.onboard.done.title': '可以开玩了',
    'fx.onboard.done.body': '回到首页选中刚装好的实例，点「立即启动」即可。',
    'fx.onboard.start': '开始',
    'fx.onboard.next': '下一步',
    'fx.onboard.back': '上一步',
    'fx.onboard.skip': '跳过',
    'fx.onboard.done': '开始使用',
    'fx.onboard.reopen': '重新打开新手引导',
    'fx.onboard.step': '第 {n} / {total} 步',
  });
  window.__DICT__['en'] = Object.assign(window.__DICT__['en'] || {}, {
    'fx.onboard.welcome.title': 'Welcome to Nebula Launcher',
    'fx.onboard.welcome.body': 'Pick where game files live, install one version, and you are ready to play.',
    'fx.onboard.dir.title': 'Choose a game folder',
    'fx.onboard.dir.body': 'The default is on C:. Pick a roomier drive — versions, mods and worlds will live there.',
    'fx.onboard.dir.pick': 'Choose folder',
    'fx.onboard.dir.keep': 'Keep current folder',
    'fx.onboard.download.title': 'Install your first version',
    'fx.onboard.download.body': 'Pick Vanilla, Fabric or Forge and download — files are installed automatically.',
    'fx.onboard.download.go': 'Download a version',
    'fx.onboard.center.title': 'Resource Center',
    'fx.onboard.center.body': 'Mods, shaders, resource packs and skins live here; every download is logged.',
    'fx.onboard.center.go': 'Open Resource Center',
    'fx.onboard.done.title': 'Ready to play',
    'fx.onboard.done.body': 'Go back home, pick the new instance and hit Launch.',
    'fx.onboard.start': 'Start',
    'fx.onboard.next': 'Next',
    'fx.onboard.back': 'Back',
    'fx.onboard.skip': 'Skip',
    'fx.onboard.done': 'Get started',
    'fx.onboard.reopen': 'Reopen the welcome tour',
    'fx.onboard.step': 'Step {n} / {total}',
  });

  function isDone() {
    try { return localStorage.getItem(KEY) === '1'; } catch (e) { return false; }
  }
  function markDone() {
    try { localStorage.setItem(KEY, '1'); } catch (e) { /* ignore */ }
  }

  function injectStyle() {
    if (document.getElementById('fx-onboard-style')) return;
    var css = `
.modal-mask.fx-ob-shade{
  position:fixed;inset:0;z-index:2000;display:grid;place-items:center;padding:24px;
  background:rgba(10,13,24,.42);
  -webkit-backdrop-filter:blur(22px) saturate(160%);backdrop-filter:blur(22px) saturate(160%);
  animation:fxObFade .28s ease both;
}
.fx-ob-card{
  width:min(480px,94vw);max-height:88vh;overflow-x:hidden;overflow-y:auto;position:relative;
  padding:30px 30px 24px;border-radius:28px;
  background:linear-gradient(158deg,rgba(46,52,74,.72),rgba(20,23,36,.82));
  border:1px solid rgba(255,255,255,.16);
  -webkit-backdrop-filter:blur(30px) saturate(180%);backdrop-filter:blur(30px) saturate(180%);
  box-shadow:0 40px 110px -28px rgba(0,0,0,.72),inset 0 1px 0 rgba(255,255,255,.22);
  animation:fxObCard .46s cubic-bezier(.22,1.18,.36,1) both;
  scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.22) transparent;
}
.fx-ob-card::-webkit-scrollbar{width:6px}
.fx-ob-card::-webkit-scrollbar-thumb{background:rgba(255,255,255,.18);border-radius:99px}
.fx-ob-glow{position:absolute;pointer-events:none;top:-130px;right:-90px;width:320px;height:260px;border-radius:50%;
  background:radial-gradient(circle,rgba(122,150,255,.30),rgba(150,110,255,.10) 55%,transparent 72%);
  filter:blur(8px);}
.fx-ob-anim{position:relative;animation:fxObIn .36s .05s cubic-bezier(.22,.9,.3,1) both;}
.fx-ob-top{display:flex;align-items:center;justify-content:space-between;gap:12px;position:relative;}
.fx-ob-step{font-size:11.5px;font-weight:600;letter-spacing:.06em;color:rgba(226,232,248,.55);}
.fx-ob-close{width:30px;height:30px;flex:0 0 auto;border:1px solid rgba(255,255,255,.12);border-radius:50%;
  display:grid;place-items:center;cursor:pointer;color:rgba(226,232,248,.62);
  background:rgba(255,255,255,.08);transition:background .18s,color .18s,transform .18s;}
.fx-ob-close svg{width:14px;height:14px}
.fx-ob-close:hover{background:rgba(255,255,255,.18);color:#fff;transform:scale(1.06)}
.fx-ob-close:active{transform:scale(.94)}
.fx-ob-ico{width:60px;height:60px;border-radius:19px;display:grid;place-items:center;margin:20px 0 16px;color:#fff;
  background:linear-gradient(150deg,#74a4ff,#8a63f4);
  border:1px solid rgba(255,255,255,.22);
  box-shadow:0 16px 34px -14px rgba(116,124,255,.78),inset 0 1px 0 rgba(255,255,255,.4);}
.fx-ob-ico svg{width:28px;height:28px}
.fx-ob-ico.ok{background:linear-gradient(150deg,#3ddc97,#12b886);
  box-shadow:0 16px 34px -14px rgba(18,184,134,.7),inset 0 1px 0 rgba(255,255,255,.4);}
.fx-ob-title{font-size:23px;font-weight:800;letter-spacing:-.01em;line-height:1.25;color:#fff;margin:0 0 9px;}
.fx-ob-body{font-size:13.5px;line-height:1.8;color:rgba(224,230,246,.74);margin:0;}
.fx-ob-path{font-family:ui-monospace,"Cascadia Code",Consolas,monospace;font-size:12px;line-height:1.6;
  padding:10px 12px;border-radius:13px;margin-top:13px;word-break:break-all;color:#dbe3f7;
  background:rgba(8,11,22,.34);border:1px solid rgba(255,255,255,.1);
  border-left:2px solid rgba(122,150,255,.7);}
.fx-ob-dots{display:flex;gap:6px;justify-content:center;align-items:center;margin:20px 0 4px;}
.fx-ob-dots i{width:6px;height:6px;border-radius:99px;background:rgba(255,255,255,.2);
  transition:width .32s cubic-bezier(.32,1.2,.36,1),background .3s;}
.fx-ob-dots i.on{width:20px;background:linear-gradient(90deg,#7aa2ff,#a07bff);}
.fx-ob-actions{display:flex;gap:9px;justify-content:flex-end;align-items:center;flex-wrap:wrap;
  margin-top:16px;padding-top:16px;border-top:1px solid rgba(255,255,255,.09);}
.fx-ob-back{margin-right:auto;display:inline-flex;align-items:center;gap:3px;border:0;background:none;
  color:rgba(226,232,248,.58);font-size:13px;font-weight:500;cursor:pointer;padding:8px 6px;border-radius:9px;
  transition:color .18s,background .18s;}
.fx-ob-back svg{width:15px;height:15px}
.fx-ob-back:hover{color:#fff;background:rgba(255,255,255,.08)}
.fx-ob-btn{height:39px;padding:0 18px;border-radius:13px;font-size:13.5px;font-weight:600;cursor:pointer;
  white-space:nowrap;border:1px solid transparent;display:inline-flex;align-items:center;justify-content:center;
  transition:transform .16s cubic-bezier(.32,1.3,.4,1),filter .18s,background .18s,border-color .18s,box-shadow .18s;}
.fx-ob-btn:active{transform:scale(.965)}
.fx-ob-btn-primary{color:#fff;background:linear-gradient(180deg,#6f9dff,#4f78f5);
  box-shadow:0 12px 26px -12px rgba(79,120,245,.9),inset 0 1px 0 rgba(255,255,255,.32);}
.fx-ob-btn-primary:hover{filter:brightness(1.08);transform:translateY(-1px)}
.fx-ob-btn-secondary{color:#e9eefc;background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.15);}
.fx-ob-btn-secondary:hover{background:rgba(255,255,255,.17);transform:translateY(-1px)}
.fx-ob-skip{height:39px;padding:0 12px;border:0;background:none;color:rgba(226,232,248,.5);
  font-size:13px;font-weight:500;cursor:pointer;border-radius:11px;transition:color .18s,background .18s;}
.fx-ob-skip:hover{color:#fff;background:rgba(255,255,255,.08)}
body[data-mode="light"] .modal-mask.fx-ob-shade{background:rgba(30,40,72,.26);}
body[data-mode="light"] .fx-ob-card{
  background:linear-gradient(158deg,rgba(255,255,255,.88),rgba(240,244,255,.82));
  border-color:rgba(20,32,70,.08);
  box-shadow:0 40px 110px -30px rgba(40,60,120,.5),inset 0 1px 0 rgba(255,255,255,.9);}
body[data-mode="light"] .fx-ob-step{color:rgba(60,72,110,.55)}
body[data-mode="light"] .fx-ob-close{background:rgba(20,32,70,.06);border-color:rgba(20,32,70,.08);color:#6a7593}
body[data-mode="light"] .fx-ob-close:hover{background:rgba(20,32,70,.12);color:#1d2742}
body[data-mode="light"] .fx-ob-title{color:#161c2e}
body[data-mode="light"] .fx-ob-body{color:#56607c}
body[data-mode="light"] .fx-ob-path{background:rgba(20,32,70,.05);border-color:rgba(20,32,70,.09);
  border-left-color:rgba(79,120,245,.65);color:#33405f}
body[data-mode="light"] .fx-ob-dots i{background:rgba(20,32,70,.16)}
body[data-mode="light"] .fx-ob-dots i.on{background:linear-gradient(90deg,#5b86f5,#8a63f4)}
body[data-mode="light"] .fx-ob-actions{border-top-color:rgba(20,32,70,.09)}
body[data-mode="light"] .fx-ob-back,body[data-mode="light"] .fx-ob-skip{color:#7883a0}
body[data-mode="light"] .fx-ob-back:hover,body[data-mode="light"] .fx-ob-skip:hover{color:#1d2742;background:rgba(20,32,70,.06)}
body[data-mode="light"] .fx-ob-btn-secondary{color:#28324d;background:rgba(20,32,70,.05);border-color:rgba(20,32,70,.1)}
body[data-mode="light"] .fx-ob-btn-secondary:hover{background:rgba(20,32,70,.1)}
@keyframes fxObFade{from{opacity:0}to{opacity:1}}
@keyframes fxObCard{from{opacity:0;transform:translateY(20px) scale(.955)}to{opacity:1;transform:none}}
@keyframes fxObIn{from{opacity:0;transform:translateY(11px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){
  .fx-ob-card,.fx-ob-anim,.modal-mask.fx-ob-shade{animation:none}
}
`;
    var style = document.createElement('style');
    style.id = 'fx-onboard-style';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  var mask = null;
  var idx = 0;
  var chosenDir = '';
  var dirStepEnabled = false;

  function close() {
    if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
    mask = null;
  }

  function finish() {
    markDone();
    close();
  }

  function currentDir() {
    return chosenDir || (window.state && state.config && state.config.gameDir) || '';
  }

  function needsDirStep() {
    return dirStepEnabled;
  }

  function steps() {
    var list = [
      {
        ico: '👋', icon: 'spark', title: t('fx.onboard.welcome.title'), body: t('fx.onboard.welcome.body'),
        primary: { label: t('fx.onboard.start'), run: function () { idx++; render(); } },
        skip: true,
      },
    ];
    if (needsDirStep()) {
      list.push({
        ico: '📁', icon: 'folder', title: t('fx.onboard.dir.title'), body: t('fx.onboard.dir.body'), path: currentDir(),
        primary: { label: t('fx.onboard.dir.pick'), run: pickDir },
        secondary: { label: t('fx.onboard.dir.keep'), run: function () {
          api.configUpdate({ gameDirPicked: true }).catch(function () {});
          idx++; render();
        } },
        skip: true,
      });
    }
    list.push({
      ico: '📦', icon: 'download', title: t('fx.onboard.download.title'), body: t('fx.onboard.download.body'),
      primary: { label: t('fx.onboard.download.go'), run: function () {
        finish();
        setTimeout(function () { try { openVersionInstaller({ mode: 'new' }); } catch (e) {} }, 120);
      } },
      skip: true,
    });
    list.push({
      ico: '✦', icon: 'grid', title: t('fx.onboard.center.title'), body: t('fx.onboard.center.body'),
      primary: { label: t('fx.onboard.center.go'), run: function () {
        finish();
        setTimeout(function () { try { renderPage('center'); } catch (e) {} }, 80);
      } },
      skip: true,
    });
    list.push({
      ico: '🎉', icon: 'check', tone: 'ok', title: t('fx.onboard.done.title'), body: t('fx.onboard.done.body'),
      primary: { label: t('fx.onboard.done'), run: finish },
    });
    return list;
  }

  async function pickDir() {
    try {
      var dir = await api.pickDir();
      if (!dir) return;
      await api.configUpdate({ gameDir: dir, gameDirPicked: true });
      if (window.state) state.config = await api.configGetAll();
      chosenDir = dir;
      toast('游戏目录已设为 ' + dir);
      idx++;
      render();
    } catch (e) {
      toast('选择目录失败：' + (e.message || e), true);
    }
  }

  function render() {
    var list = steps();
    if (idx >= list.length) idx = list.length - 1;
    var cur = list[idx];
    var dots = list.map(function (_, i) { return '<i class="' + (i === idx ? 'on' : '') + '"></i>'; }).join('');
    var ico = ICONS[cur.icon] || cur.ico || '';
    var buttons = '<button class="fx-ob-btn fx-ob-btn-primary" data-ob="primary">' + cur.primary.label + '</button>';
    if (cur.secondary) buttons += '<button class="fx-ob-btn fx-ob-btn-secondary" data-ob="secondary">' + cur.secondary.label + '</button>';
    if (cur.skip) buttons += '<button class="fx-ob-skip" data-ob="skip">' + t('fx.onboard.skip') + '</button>';

    mask.innerHTML = ''
      + '<div class="fx-ob-card" role="dialog" aria-modal="true">'
      + '<div class="fx-ob-glow"></div>'
      + '<div class="fx-ob-top">'
      + '<div class="fx-ob-step">' + t('fx.onboard.step').replace('{n}', idx + 1).replace('{total}', list.length) + '</div>'
      + '<button class="fx-ob-close" data-ob="skip" aria-label="' + t('fx.onboard.skip') + '">' + ICONS.close + '</button>'
      + '</div>'
      + '<div class="fx-ob-anim">'
      + '<div class="fx-ob-ico' + (cur.tone ? ' ' + cur.tone : '') + '">' + ico + '</div>'
      + '<h3 class="fx-ob-title">' + cur.title + '</h3>'
      + '<p class="fx-ob-body">' + cur.body + '</p>'
      + (cur.path ? '<div class="fx-ob-path">' + cur.path.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</div>' : '')
      + '</div>'
      + '<div class="fx-ob-dots">' + dots + '</div>'
      + '<div class="fx-ob-actions">'
      + (idx > 0 ? '<button class="fx-ob-back" data-ob="back">' + ICONS.back + '<span>' + t('fx.onboard.back') + '</span></button>' : '')
      + buttons
      + '</div>'
      + '</div>';

    var primary = mask.querySelector('[data-ob="primary"]');
    if (primary) primary.onclick = cur.primary.run;
    var secondary = mask.querySelector('[data-ob="secondary"]');
    if (secondary) secondary.onclick = cur.secondary.run;
    var back = mask.querySelector('[data-ob="back"]');
    if (back) back.onclick = function () { idx = Math.max(0, idx - 1); render(); };
    mask.querySelectorAll('[data-ob="skip"]').forEach(function (el) {
      el.onclick = finish;
    });
  }

  function show() {
    injectStyle();
    close();
    idx = 0;
    chosenDir = '';
    dirStepEnabled = /^[cC]:/.test((window.state && state.config && state.config.gameDir) || '');
    mask = document.createElement('div');
    mask.className = 'modal-mask fx-ob-shade';
    document.body.appendChild(mask);
    render();
  }

  if (window.__onHook) {
    window.__onHook('appReady', function () {
      if (window.__featDisclaimer && !window.__featDisclaimer.isAccepted()) return;
      // 首次启动走 feat_setup 的开机向导；它存在时不再自动叠旧的新手引导，
      // 设置页仍保留“重新打开新手引导”入口。
      if (window.__featSetup && typeof window.__featSetup.isDone === 'function') return;
      if (!isDone()) setTimeout(show, 500);
    });
    window.__onHook('pageRendered', function (page, pageEl) {
      if (page !== 'settings' || !pageEl) return;
      var wrap = document.createElement('div');
      wrap.className = 'glass';
      wrap.style.cssText = 'padding:18px;margin-top:18px;';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn fx-onboard-reopen';
      btn.textContent = t('fx.onboard.reopen');
      btn.addEventListener('click', show);
      wrap.appendChild(btn);
      pageEl.appendChild(wrap);
    });
  }

  window.__featOnboard = { show: show, markDone: markDone, isDone: isDone };
})();
