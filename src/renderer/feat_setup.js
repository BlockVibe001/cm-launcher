 /* ============================================================
 * feat_setup.js — 首次启动向导（类似新手机开机设置）
 * 免责声明同意后进入：
 *   1. 欢迎
 *   2. Java 检查 / 选择 / 下载其他版本
 *   3. 内存检查 / 推荐配置
 *   4. 基础设置（游戏目录、主题、开机自启）
 * 不进入 AI 页面，不调用在线 AI API；所有文案都是内置脚本。
 * 完成状态写入 localStorage：cm.envChecked = '1'
 * ============================================================ */
(function () {
  'use strict';

  var KEY = 'cm.envChecked';
  var STEPS = 4;
  var JAVA_PRESETS = [8, 17, 21, 25];

  var mask = null;
  var step = 0;
  var info = null;
  var rec = null;
  var javas = null;
  var javaLoading = true;
  var javaError = '';
  var installError = '';
  var javaBusy = false;
  var javaBusyMajor = 0;
  var javaPercent = 0;
  var javaStage = '';
  var selectedJava = '';
  var memoryMode = 'recommended';
  var themeChoice = 'dark';
  var autostart = false;
  var busy = false;
  var lastPaint = 0;

  window.__DICT__ = window.__DICT__ || {};
  window.__DICT__['zh-CN'] = Object.assign(window.__DICT__['zh-CN'] || {}, {
    'fx.setup.title': '基础环境检查',
    'fx.setup.sub': '星云启动器 · 第一次启动',
    'fx.setup.hello': '你好，我是星云，是你内置在启动器里的 AI 助手。接下来由我帮你做一下基本检查。',
    'fx.setup.welcome.note': '我会检查 Java、内存和几项基础设置。全部在本机完成，不会上传你的数据。',
    'fx.setup.start': '开始检查',
    'fx.setup.skip': '先跳过',
    'fx.setup.next': '下一步',
    'fx.setup.back': '上一步',
    'fx.setup.step': '第 {n} / {total} 步',
    'fx.setup.java': 'Java 环境',
    'fx.setup.java.desc': '先扫描电脑上已安装的 Java。想用哪个就选哪个；不想用现有的，也可以直接下载别的版本。',
    'fx.setup.java.scan': '正在扫描 Java…',
    'fx.setup.java.scanFail': 'Java 扫描失败：',
    'fx.setup.java.retry': '重新扫描',
    'fx.setup.java.auto': '自动匹配（推荐）',
    'fx.setup.java.autoDesc': '每次启动时按游戏版本自动挑选最合适的 Java',
    'fx.setup.java.found': '已检测到 {n} 个 Java',
    'fx.setup.java.none': '没有检测到 Java。选一个版本，我可以直接帮你装。',
    'fx.setup.java.old': '只检测到 Java {v}；玩 1.17 及以上版本还需要 Java 17/21。',
    'fx.setup.java.download': '下载其他 Java',
    'fx.setup.java.downloadTip': '下载到启动器自己的 Java 目录，不会污染系统环境。',
    'fx.setup.java.installing': '正在下载 Java {v}',
    'fx.setup.java.extract': '正在解压 Java {v}',
    'fx.setup.java.installed': 'Java {v} 已安装并选中。',
    'fx.setup.java.installFail': 'Java 安装失败：',
    'fx.setup.java.need': '当前没有选中 Java；可以先下一步，之后在设置里补。',
    'fx.setup.memory': '内存',
    'fx.setup.memory.desc': '给 Minecraft 分多少内存。推荐值会按物理内存和当前可用内存算。',
    'fx.setup.total': '系统内存',
    'fx.setup.free': '当前可用',
    'fx.setup.recommend': '推荐给 Minecraft',
    'fx.setup.min': '最小内存',
    'fx.setup.useRecommend': '使用推荐值',
    'fx.setup.useRecommendDesc': '把 -Xmx 设为推荐值，启动更稳',
    'fx.setup.autoMemory': '自动分配',
    'fx.setup.autoMemoryDesc': '每次启动按可用内存和模组数量重新计算',
    'fx.setup.tip': '-Xmx 只是上限，不会一启动就占满；之后可以在设置里随时改。',
    'fx.setup.low': '内存偏小，建议先关掉一些后台程序。',
    'fx.setup.ok': '内存够用，按推荐值就可以。',
    'fx.setup.good': '内存充足，可以放心玩。',
    'fx.setup.limited': '当前可用内存偏紧，已按可用值下调推荐。',
    'fx.setup.over': '超过物理内存的一半，可能拖慢系统。',
    'fx.setup.memoryFail': '读取内存失败，可以先用自动分配，之后在设置里手动调。',
    'fx.setup.basic': '基础设置',
    'fx.setup.basic.desc': '最后几项，之后都能在设置里改。',
    'fx.setup.gameDir': '游戏目录',
    'fx.setup.gameDirDesc': '版本、模组、存档都会放在这里',
    'fx.setup.changeDir': '更改目录',
    'fx.setup.dirPicked': '已选择游戏目录',
    'fx.setup.theme': '外观',
    'fx.setup.themeDark': '深色',
    'fx.setup.themeLight': '浅色',
    'fx.setup.themeSystem': '跟随系统',
    'fx.setup.autostart': '开机自启',
    'fx.setup.autostartDesc': '登录 Windows 后自动打开星云启动器',
    'fx.setup.finish': '完成并进入',
    'fx.setup.done': '基础设置完成',
    'fx.setup.saveFail': '保存失败：',
  });

  function tr(key, fallback) {
    try { return (typeof t === 'function' ? t(key) : fallback) || fallback; }
    catch (e) { return fallback; }
  }
  function isDone() {
    try { return localStorage.getItem(KEY) === '1'; } catch (e) { return false; }
  }
  function markDone() {
    try { localStorage.setItem(KEY, '1'); } catch (e) { /* ignore */ }
  }
  function memoryStatus(totalMB) {
    var n = Number(totalMB) || 0;
    if (!n) return '没能读到系统内存，可以稍后在设置里手动分配。';
    if (n < 4096) return '内存偏小，建议先分配 1~2 GB，并关掉占内存的程序。';
    if (n < 8192) return '内存够用，推荐分配 2~3 GB，能兼顾游戏和其他程序。';
    return '内存充足，可以放心分配更多，画面和加载都会更稳。';
  }
  function fmt(mb) {
    var n = Number(mb) || 0;
    if (n >= 1024) {
      var g = n / 1024;
      return (Math.abs(g - Math.round(g)) < 0.05 ? String(Math.round(g)) : g.toFixed(1)) + ' GB';
    }
    return Math.round(n) + ' MB';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function injectStyle() {
    if (document.getElementById('fx-setup-style')) return;
    var css = ''
      + '.fx-setup-card{width:min(560px,94vw);padding:22px 24px 18px;border-radius:22px;position:relative;'
      + 'background:linear-gradient(145deg,rgba(28,32,44,.97),rgba(13,16,24,.98));'
      + 'border:1px solid rgba(255,255,255,.13);box-shadow:0 24px 80px rgba(0,0,0,.55);'
      + 'max-height:calc(100vh - 38px);overflow-y:auto;overflow-x:hidden}'
      + '.fx-setup-card::-webkit-scrollbar{width:6px}'
      + '.fx-setup-card::-webkit-scrollbar-thumb{background:rgba(255,255,255,.16);border-radius:6px}'
      + '.fx-setup-glow{position:absolute;width:210px;height:210px;right:-82px;top:-108px;border-radius:50%;'
      + 'background:radial-gradient(circle,rgba(92,132,255,.28),transparent 68%);pointer-events:none}'
      + '.fx-setup-head{display:flex;align-items:center;gap:13px;position:relative;padding-right:92px}'
      + '.fx-setup-avatar{width:48px;height:48px;border-radius:15px;display:grid;place-items:center;flex:0 0 auto;'
      + 'font-size:24px;background:linear-gradient(135deg,rgba(92,132,255,.26),rgba(160,90,255,.2));'
      + 'border:1px solid rgba(255,255,255,.12)}'
      + '.fx-setup-title{font-size:20px;font-weight:800;color:#fff;margin:0 0 4px}'
      + '.fx-setup-sub{font-size:10.5px;letter-spacing:.15em;text-transform:uppercase;color:var(--text-faint)}'
      + '.fx-setup-step{position:absolute;right:0;top:4px;font-size:10.5px;color:var(--text-faint)}'
      + '.fx-setup-dots{display:flex;gap:5px;position:absolute;right:0;bottom:2px}'
      + '.fx-setup-dots i{width:18px;height:3px;border-radius:99px;background:rgba(255,255,255,.16)}'
      + '.fx-setup-dots i.on{background:var(--accent)}'
      + '.fx-setup-hello{font-size:13px;line-height:1.75;color:var(--text-dim);margin:16px 0 12px}'
      + '.fx-setup-hello b{color:#fff}'
      + '.fx-setup-welcome{display:flex;gap:14px;align-items:flex-start;padding:16px;border-radius:15px;'
      + 'background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.09);margin:6px 0 12px}'
      + '.fx-setup-welcome .fx-setup-avatar{width:54px;height:54px;font-size:27px}'
      + '.fx-setup-welcome-title{font-size:16px;font-weight:800;color:#fff;margin:1px 0 4px}'
      + '.fx-setup-welcome-text{font-size:12.5px;line-height:1.7;color:var(--text-dim)}'
      + '.fx-setup-checks{display:grid;grid-template-columns:1fr 1fr 1fr;gap:7px;margin:12px 0 4px}'
      + '.fx-setup-check{font-size:11px;color:var(--text-dim);padding:8px 9px;border-radius:9px;'
      + 'background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07)}'
      + '.fx-setup-check b{display:block;color:var(--text);font-size:11.5px;margin-bottom:2px}'
      + '.fx-setup-loading{display:flex;align-items:center;gap:10px;padding:10px 0 14px;color:var(--text-dim);font-size:13px}'
      + '.fx-setup-spin{width:18px;height:18px;border-radius:50%;border:2px solid rgba(255,255,255,.16);'
      + 'border-top-color:var(--accent);animation:fx-setup-spin .8s linear infinite}'
      + '@keyframes fx-setup-spin{to{transform:rotate(360deg)}}'
      + '.fx-setup-section{font-size:12.5px;line-height:1.7;color:var(--text-dim)}'
      + '.fx-setup-subtitle{font-size:15px;font-weight:800;color:#fff;margin:12px 0 5px}'
      + '.fx-setup-choice{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:11px;'
      + 'background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.09);margin-bottom:7px;cursor:pointer}'
      + '.fx-setup-choice:hover{border-color:rgba(255,255,255,.2);background:rgba(255,255,255,.07)}'
      + '.fx-setup-choice.on{border-color:rgba(92,132,255,.55);background:rgba(92,132,255,.1)}'
      + '.fx-setup-choice input{margin:2px 0 0;accent-color:var(--accent)}'
      + '.fx-setup-choice-main{font-size:12.5px;font-weight:700;color:var(--text)}'
      + '.fx-setup-choice-sub{font-size:10.5px;color:var(--text-faint);margin-top:2px;word-break:break-all}'
      + '.fx-setup-badge{display:inline-block;font-size:10px;padding:1px 7px;border-radius:999px;background:rgba(34,197,94,.12);'
      + 'color:#86efac;border:1px solid rgba(34,197,94,.22);margin-left:6px;vertical-align:1px}'
      + '.fx-setup-badge.warn{background:rgba(246,193,119,.1);color:#f6c177;border-color:rgba(246,193,119,.22)}'
      + '.fx-setup-note{font-size:11.5px;line-height:1.6;color:var(--text-dim);padding:9px 11px;border-radius:9px;'
      + 'background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07);margin:9px 0}'
      + '.fx-setup-note.warn{color:#f6c177;background:rgba(246,193,119,.07);border-color:rgba(246,193,119,.16)}'
      + '.fx-setup-java-dl{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}'
      + '.fx-setup-chip{border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06);color:var(--text);'
      + 'border-radius:8px;height:29px;padding:0 10px;font-size:11.5px;cursor:pointer}'
      + '.fx-setup-chip:hover{border-color:rgba(92,132,255,.55);color:#fff}'
      + '.fx-setup-chip:disabled{opacity:.45;cursor:not-allowed}'
      + '.fx-setup-bar{height:5px;border-radius:999px;background:rgba(255,255,255,.08);overflow:hidden;margin-top:9px}'
      + '.fx-setup-bar i{display:block;height:100%;border-radius:inherit;width:0;'
      + 'background:linear-gradient(90deg,var(--accent),var(--accent-2));transition:width .25s ease}'
      + '.fx-setup-progress{font-size:10.5px;color:var(--text-faint);margin-top:5px}'
      + '.fx-setup-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:9px 0 7px}'
      + '.fx-setup-stat{padding:9px 11px;border-radius:10px;background:rgba(255,255,255,.055);'
      + 'border:1px solid rgba(255,255,255,.08)}'
      + '.fx-setup-stat-label{font-size:10.5px;color:var(--text-faint);margin-bottom:3px}'
      + '.fx-setup-stat-value{font-size:14px;font-weight:800;color:var(--text)}'
      + '.fx-setup-stat.hl{border-color:rgba(92,132,255,.26);background:rgba(92,132,255,.09)}'
      + '.fx-setup-meter{height:6px;border-radius:999px;background:rgba(255,255,255,.08);overflow:hidden;margin:4px 0 5px}'
      + '.fx-setup-meter i{display:block;height:100%;border-radius:inherit;'
      + 'background:linear-gradient(90deg,var(--accent),var(--accent-2));transition:width .35s ease}'
      + '.fx-setup-meter-meta{display:flex;justify-content:space-between;font-size:10.5px;color:var(--text-faint)}'
      + '.fx-setup-dir{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;line-height:1.55;word-break:break-all;'
      + 'color:var(--text);padding:9px 11px;border-radius:9px;background:rgba(255,255,255,.045);'
      + 'border:1px solid rgba(255,255,255,.08);margin-top:5px}'
      + '.fx-setup-theme{display:grid;grid-template-columns:1fr 1fr 1fr;gap:7px;margin-top:5px}'
      + '.fx-setup-theme button{border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);color:var(--text-dim);'
      + 'border-radius:10px;padding:9px 6px;font-size:11.5px;cursor:pointer}'
      + '.fx-setup-theme button.on{border-color:rgba(92,132,255,.55);background:rgba(92,132,255,.12);color:#fff}'
      + '.fx-setup-switch{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:11px;'
      + 'background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.09);margin-top:7px}'
      + '.fx-setup-switch input{accent-color:var(--accent)}'
      + '.fx-setup-actions{display:flex;gap:8px;justify-content:flex-end;align-items:center;flex-wrap:wrap;margin-top:15px}'
      + '.fx-setup-actions .fx-setup-left{margin-right:auto;display:flex;gap:8px;align-items:center}'
      + '.fx-setup-btn-sm{height:28px;padding:0 10px;font-size:11.5px;border-radius:8px}';
    var style = document.createElement('style');
    style.id = 'fx-setup-style';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  }

  function close() {
    if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
    mask = null;
    busy = false;
  }

  function stepBar() {
    var dots = '';
    for (var i = 0; i < STEPS; i++) dots += '<i class="' + (i <= step ? 'on' : '') + '"></i>';
    return '<div class="fx-setup-step">' + tr('fx.setup.step', '第 {n} / {total} 步')
      .replace('{n}', String(step + 1)).replace('{total}', String(STEPS)) + '</div>'
      + '<div class="fx-setup-dots">' + dots + '</div>';
  }

  function shell(inner) {
    if (!mask) return;
    mask.innerHTML = ''
      + '<div class="fx-setup-card modal" role="dialog" aria-modal="true" aria-labelledby="fx-setup-title">'
      +   '<div class="fx-setup-glow"></div>'
      +   '<div class="fx-setup-head">'
      +     '<div class="fx-setup-avatar">✦</div>'
      +     '<div><div class="fx-setup-title" id="fx-setup-title">' + tr('fx.setup.title', '基础环境检查') + '</div>'
      +     '<div class="fx-setup-sub">' + tr('fx.setup.sub', '星云启动器 · 第一次启动') + '</div></div>'
      +     stepBar()
      +   '</div>'
      +   inner
      + '</div>';
  }

  function welcomePage() {
    return '<div class="fx-setup-hello"><b>' + tr('fx.setup.hello', '') + '</b></div>'
      + '<div class="fx-setup-welcome">'
      +   '<div class="fx-setup-avatar">✦</div>'
      +   '<div><div class="fx-setup-welcome-title">星云</div>'
      +   '<div class="fx-setup-welcome-text">' + tr('fx.setup.welcome.note', '') + '</div></div>'
      + '</div>'
      + '<div class="fx-setup-checks">'
      +   '<div class="fx-setup-check"><b>☕ Java</b>检查 / 换版本</div>'
      +   '<div class="fx-setup-check"><b>▤ 内存</b>推荐分配</div>'
      +   '<div class="fx-setup-check"><b>⚙ 基础</b>目录 / 外观</div>'
      + '</div>'
      + '<div class="fx-setup-actions">'
      +   '<div class="fx-setup-left"><button class="btn ghost" type="button" data-fx-setup="skip">' + tr('fx.setup.skip', '先跳过') + '</button></div>'
      +   '<button class="btn primary" type="button" data-fx-setup="next">' + tr('fx.setup.start', '开始检查') + '</button>'
      + '</div>';
  }

  function javaPage() {
    var list = Array.isArray(javas) ? javas : [];
    var body = '<div class="fx-setup-subtitle">' + tr('fx.setup.java', 'Java 环境') + '</div>'
      + '<div class="fx-setup-section">' + tr('fx.setup.java.desc', '') + '</div>';

    if (javaLoading) {
      body += '<div class="fx-setup-loading"><span class="fx-setup-spin"></span><span>' + tr('fx.setup.java.scan', '正在扫描 Java…') + '</span></div>';
    } else if (javaError) {
      body += '<div class="fx-setup-note warn">' + esc(tr('fx.setup.java.scanFail', '') + javaError) + '</div>'
        + '<div class="fx-setup-java-dl"><button class="btn fx-setup-btn-sm" type="button" data-fx-setup="java-scan">' + tr('fx.setup.java.retry', '重新扫描') + '</button></div>';
    } else {
      body += '<div class="fx-setup-choice ' + (selectedJava === '' ? 'on' : '') + '" data-fx-java-choice="">'
        + '<input type="radio" name="fx-java" ' + (selectedJava === '' ? 'checked' : '') + ' value="">'
        + '<div><div class="fx-setup-choice-main">' + tr('fx.setup.java.auto', '自动匹配（推荐）') + '</div>'
        + '<div class="fx-setup-choice-sub">' + tr('fx.setup.java.autoDesc', '') + '</div></div>'
        + '</div>';
      if (list.length) {
        list.forEach(function (j, i) {
          var path = String(j.path || '');
          var major = Number(j.major) || 0;
          var bits = j.bits ? ' · ' + j.bits + ' 位' : '';
          var label = 'Java ' + (major || '?') + bits;
          var id = 'fx-java-' + i;
          body += '<label class="fx-setup-choice ' + (selectedJava === path ? 'on' : '') + '" for="' + id + '">'
            + '<input id="' + id + '" type="radio" name="fx-java" value="' + esc(path) + '" ' + (selectedJava === path ? 'checked' : '') + '>'
            + '<div><div class="fx-setup-choice-main">' + esc(label) + '<span class="fx-setup-badge">已检测到</span></div>'
            + '<div class="fx-setup-choice-sub">' + esc(path) + '</div></div></label>';
        });
      } else {
        body += '<div class="fx-setup-note warn">' + tr('fx.setup.java.none', '') + '</div>';
      }
    }

    if (!javaLoading) {
      body += '<div class="fx-setup-note">' + tr('fx.setup.java.download', '下载其他 Java') + ' · ' + tr('fx.setup.java.downloadTip', '') + '</div>'
        + '<div class="fx-setup-java-dl">'
        + JAVA_PRESETS.map(function (m) {
          return '<button class="fx-setup-chip" type="button" data-fx-java-download="' + m + '"' + (javaBusy ? ' disabled' : '') + '>Java ' + m + '</button>';
        }).join('')
        + '</div>';
    }

    if (javaBusy) {
      body += '<div class="fx-setup-bar"><i data-fx-java-bar style="width:' + Math.max(0, Math.min(100, javaPercent)) + '%"></i></div>'
        + '<div class="fx-setup-progress" data-fx-java-progress>' + tr('fx.setup.java.installing', '正在下载 Java {v}')
          .replace('{v}', String(javaBusyMajor)) + (javaStage ? ' · ' + javaStage : '') + ' · ' + Math.round(javaPercent) + '%</div>';
    }
    if (installError) {
      body += '<div class="fx-setup-note warn">' + esc(tr('fx.setup.java.installFail', '') + installError) + '</div>';
    }

    return body
      + '<div class="fx-setup-actions">'
      +   '<div class="fx-setup-left"><button class="btn ghost" type="button" data-fx-setup="back">← ' + tr('fx.setup.back', '上一步') + '</button></div>'
      +   '<button class="btn primary" type="button" data-fx-setup="next"' + (javaBusy ? ' disabled' : '') + '>' + tr('fx.setup.next', '下一步') + '</button>'
      + '</div>';
  }

  function memoryPage() {
    var body = '<div class="fx-setup-subtitle">' + tr('fx.setup.memory', '内存') + '</div>'
      + '<div class="fx-setup-section">' + tr('fx.setup.memory.desc', '') + '</div>';
    if (!info) {
      body += '<div class="fx-setup-note warn">' + tr('fx.setup.memoryFail', '') + '</div>';
    } else {
      var totalMB = Number(info.totalMB) || 0;
      var freeMB = Number(info.freeMB) || 0;
      var usedMB = Number(info.usedMB) || 0;
      var usedPercent = Number(info.usedPercent) || 0;
      var maxMB = Number(rec && rec.recommended) || Number(state && state.config && state.config.maxMemory) || 4096;
      var minMB = Number(rec && rec.minRecommended) || 512;
      var limited = !!(rec && rec.limited);
      var overHalf = totalMB && maxMB > totalMB / 2;
      body += '<div class="fx-setup-grid">'
        +   '<div class="fx-setup-stat"><div class="fx-setup-stat-label">' + tr('fx.setup.total', '系统内存') + '</div>'
        +     '<div class="fx-setup-stat-value">' + fmt(totalMB) + '</div></div>'
        +   '<div class="fx-setup-stat"><div class="fx-setup-stat-label">' + tr('fx.setup.free', '当前可用') + '</div>'
        +     '<div class="fx-setup-stat-value">' + fmt(freeMB) + '</div></div>'
        +   '<div class="fx-setup-stat hl"><div class="fx-setup-stat-label">' + tr('fx.setup.recommend', '推荐给 Minecraft') + '</div>'
        +     '<div class="fx-setup-stat-value">' + fmt(maxMB) + '</div></div>'
        +   '<div class="fx-setup-stat"><div class="fx-setup-stat-label">' + tr('fx.setup.min', '最小内存') + '</div>'
        +     '<div class="fx-setup-stat-value">' + fmt(minMB) + '</div></div>'
        + '</div>'
        + '<div class="fx-setup-meter"><i style="width:' + Math.max(0, Math.min(100, usedPercent)) + '%"></i></div>'
        + '<div class="fx-setup-meter-meta"><span>' + (rec && rec.band ? ('物理内存 ' + rec.band + ' 档') : '') + '</span>'
        +   '<span>已用 ' + usedPercent + '% · ' + fmt(usedMB) + '</span></div>'
        + '<div class="fx-setup-note">' + memoryStatus(totalMB) + (limited ? ' ' + tr('fx.setup.limited', '') : '') + '</div>'
        + (overHalf ? '<div class="fx-setup-note warn">' + tr('fx.setup.over', '') + '</div>' : '')
        + '<div class="fx-setup-choice ' + (memoryMode === 'recommended' ? 'on' : '') + '" data-fx-memory-mode="recommended">'
        +   '<input type="radio" name="fx-memory" ' + (memoryMode === 'recommended' ? 'checked' : '') + '>'
        +   '<div><div class="fx-setup-choice-main">' + tr('fx.setup.useRecommend', '使用推荐值') + ' · ' + fmt(maxMB) + '</div>'
        +   '<div class="fx-setup-choice-sub">' + tr('fx.setup.useRecommendDesc', '') + '</div></div>'
        + '</div>'
        + '<div class="fx-setup-choice ' + (memoryMode === 'auto' ? 'on' : '') + '" data-fx-memory-mode="auto">'
        +   '<input type="radio" name="fx-memory" ' + (memoryMode === 'auto' ? 'checked' : '') + '>'
        +   '<div><div class="fx-setup-choice-main">' + tr('fx.setup.autoMemory', '自动分配') + '</div>'
        +   '<div class="fx-setup-choice-sub">' + tr('fx.setup.autoMemoryDesc', '') + '</div></div>'
        + '</div>'
        + '<div class="fx-setup-note">' + tr('fx.setup.tip', '') + '</div>';
    }
    return body
      + '<div class="fx-setup-actions">'
      +   '<div class="fx-setup-left"><button class="btn ghost" type="button" data-fx-setup="back">← ' + tr('fx.setup.back', '上一步') + '</button></div>'
      +   '<button class="btn primary" type="button" data-fx-setup="next">' + tr('fx.setup.next', '下一步') + '</button>'
      + '</div>';
  }

  function basicPage() {
    var theme = themeChoice || 'dark';
    var dir = (state && state.config && state.config.gameDir) || '';
    var isC = /^[cC]:/.test(dir);
    return '<div class="fx-setup-subtitle">' + tr('fx.setup.basic', '基础设置') + '</div>'
      + '<div class="fx-setup-section">' + tr('fx.setup.basic.desc', '') + '</div>'
      + '<div class="fx-setup-note">'
      +   '<div style="display:flex;align-items:center;gap:8px"><b style="color:var(--text)">' + tr('fx.setup.gameDir', '游戏目录') + '</b>'
      +   '<button class="btn ghost fx-setup-btn-sm" type="button" data-fx-setup="dir" style="margin-left:auto">' + tr('fx.setup.changeDir', '更改目录') + '</button></div>'
      +   '<div class="fx-setup-dir">' + esc(dir || '未设置') + '</div>'
      +   '<div class="fx-setup-choice-sub" style="margin-top:4px">' + (isC ? '默认在 C 盘；建议换到 D/E 等空间大的盘。' : tr('fx.setup.gameDirDesc', '')) + '</div>'
      + '</div>'
      + '<div class="fx-setup-note" style="margin-top:10px">'
      +   '<div style="color:var(--text);font-weight:800;margin-bottom:6px">' + tr('fx.setup.theme', '外观') + '</div>'
      +   '<div class="fx-setup-theme">'
      +     '<button type="button" data-fx-theme="dark" class="' + (theme === 'dark' ? 'on' : '') + '">☾ ' + tr('fx.setup.themeDark', '深色') + '</button>'
      +     '<button type="button" data-fx-theme="light" class="' + (theme === 'light' ? 'on' : '') + '">☀ ' + tr('fx.setup.themeLight', '浅色') + '</button>'
      +     '<button type="button" data-fx-theme="system" class="' + (theme === 'system' ? 'on' : '') + '">▣ ' + tr('fx.setup.themeSystem', '跟随系统') + '</button>'
      +   '</div>'
      + '</div>'
      + '<div class="fx-setup-switch"><input type="checkbox" id="fx-autostart" ' + (autostart ? 'checked' : '') + '>'
      +   '<label for="fx-autostart"><div class="fx-setup-choice-main">' + tr('fx.setup.autostart', '开机自启') + '</div>'
      +   '<div class="fx-setup-choice-sub">' + tr('fx.setup.autostartDesc', '') + '</div></label></div>'
      + '<div class="fx-setup-actions">'
      +   '<div class="fx-setup-left"><button class="btn ghost" type="button" data-fx-setup="back">← ' + tr('fx.setup.back', '上一步') + '</button></div>'
      +   '<button class="btn primary" type="button" data-fx-setup="finish">' + tr('fx.setup.finish', '完成并进入') + '</button>'
      + '</div>';
  }

  function page() {
    if (step === 1) return javaPage();
    if (step === 2) return memoryPage();
    if (step === 3) return basicPage();
    return welcomePage();
  }

  function bind() {
    var next = mask.querySelector('[data-fx-setup="next"]');
    if (next) next.onclick = function () {
      if (step === 0) { step = 1; render(); return; }
      if (step === 1) { step = 2; render(); return; }
      if (step === 2) { step = 3; render(); return; }
    };
    var back = mask.querySelector('[data-fx-setup="back"]');
    if (back) back.onclick = function () { step = Math.max(0, step - 1); render(); };
    var skip = mask.querySelector('[data-fx-setup="skip"]');
    if (skip) skip.onclick = finishKeep;
    var finish = mask.querySelector('[data-fx-setup="finish"]');
    if (finish) finish.onclick = finishAll;

    mask.querySelectorAll('[data-fx-java-choice]').forEach(function (el) {
      el.onclick = function () {
        selectedJava = el.getAttribute('data-fx-java-choice') || '';
        render();
      };
    });

    mask.querySelectorAll('[data-fx-java-download]').forEach(function (btn) {
      btn.onclick = function () { downloadJava(Number(btn.getAttribute('data-fx-java-download'))); };
    });

    var scan = mask.querySelector('[data-fx-setup="java-scan"]');
    if (scan) scan.onclick = scanJava;

    mask.querySelectorAll('[data-fx-memory-mode]').forEach(function (el) {
      el.onclick = function () {
        memoryMode = el.getAttribute('data-fx-memory-mode') || 'recommended';
        render();
      };
    });

    var dirBtn = mask.querySelector('[data-fx-setup="dir"]');
    if (dirBtn) dirBtn.onclick = pickDir;

    mask.querySelectorAll('[data-fx-theme]').forEach(function (btn) {
      btn.onclick = function () {
        themeChoice = btn.getAttribute('data-fx-theme') || 'dark';
        if (state && state.config) {
          state.config.theme = themeChoice;
          try { if (window.applyTheme) applyTheme(); } catch (e) { /* ignore */ }
        }
        render();
      };
    });

    var auto = mask.querySelector('#fx-autostart');
    if (auto) auto.onchange = function () { autostart = !!auto.checked; };
  }

  function render() {
    shell(page());
    bind();
  }

  function javaStatusText() {
    if (javaLoading) return tr('fx.setup.java.scan', '正在扫描 Java…');
    if (javaError) return tr('fx.setup.java.scanFail', 'Java 扫描失败：') + javaError;
    var list = Array.isArray(javas) ? javas : [];
    if (!list.length) return tr('fx.setup.java.none', '没有检测到 Java。');
    var best = list.slice().sort(function (a, b) { return (Number(b.major) || 0) - (Number(a.major) || 0); })[0];
    var major = Number(best && best.major) || 0;
    var text = tr('fx.setup.java.found', '已检测到 {n} 个 Java').replace('{n}', String(list.length));
    if (major && major < 17) {
      text += ' ' + tr('fx.setup.java.old', '只检测到 Java {v}；玩 1.17 及以上版本还需要 Java 17/21。').replace('{v}', String(major));
    }
    return text;
  }

  function paintJavaProgress() {
    if (!mask) return;
    var bar = mask.querySelector('[data-fx-java-bar]');
    if (bar) bar.style.width = Math.max(0, Math.min(100, javaPercent)) + '%';
    var label = mask.querySelector('[data-fx-java-progress]');
    if (label) {
      label.textContent = tr('fx.setup.java.installing', '正在下载 Java {v}')
        .replace('{v}', String(javaBusyMajor)) + ' · ' + Math.round(javaPercent) + '%'
        + (javaStage ? ' · ' + javaStage : '');
    }
  }

  function scanJava() {
    javaLoading = true;
    javaError = '';
    installError = '';
    render();
    return api.javaList(true).then(function (list) {
      javas = Array.isArray(list) ? list : [];
      javaLoading = false;
      if (!selectedJava && javas.length) selectedJava = '';
      render();
    }).catch(function (e) {
      javas = null;
      javaLoading = false;
      javaError = (e && e.message) || String(e || '');
      render();
    });
  }

  function downloadJava(major) {
    if (javaBusy) return;
    javaBusy = true;
    javaBusyMajor = major;
    javaPercent = 0;
    javaStage = '准备中';
    installError = '';
    render();
    api.javaDownload(major).then(function (res) {
      javaBusy = false;
      javaStage = '';
      javaPercent = 100;
      return api.javaList(true).then(function (list) {
        javas = Array.isArray(list) ? list : [];
        if (res && res.path) selectedJava = String(res.path);
        render();
        try { toast(tr('fx.setup.java.installed', 'Java {v} 已安装并选中。').replace('{v}', String(major))); } catch (e) { /* ignore */ }
      });
    }).catch(function (e) {
      javaBusy = false;
      javaStage = '';
      installError = (e && e.message) || String(e || '');
      render();
    });
  }

  function pickDir() {
    Promise.resolve(api.pickDir()).then(function (dir) {
      if (!dir) return;
      return api.configUpdate({ gameDir: dir, gameDirPicked: true }).then(function () {
        if (state && state.config) state.config.gameDir = dir;
        try { toast(tr('fx.setup.dirPicked', '已选择游戏目录')); } catch (e) { /* ignore */ }
        render();
      });
    }).catch(function (e) {
      try { toast('选择目录失败：' + ((e && e.message) || e), true); } catch (e2) { /* ignore */ }
    });
  }

  function finishKeep() {
    if (busy) return;
    busy = true;
    markDone();
    close();
    try { toast(tr('fx.setup.done', '基础设置完成')); } catch (e) { /* ignore */ }
  }

  async function finishAll() {
    if (busy || javaBusy) return;
    busy = true;
    var btn = mask && mask.querySelector('[data-fx-setup="finish"]');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    var patch = {
      javaPath: selectedJava || '',
      autoMemory: memoryMode === 'auto' || !rec,
      theme: themeChoice || (state && state.config && state.config.theme) || 'dark',
      autostart: !!autostart,
    };
    if (memoryMode === 'recommended' && rec) {
      patch.maxMemory = Number(rec.recommended) || 4096;
      patch.minMemory = Number(rec.minRecommended) || 512;
    }
    try {
      await api.configUpdate(patch);
      if (state && state.config) Object.assign(state.config, patch);
      try { if (window.applyTheme) applyTheme(); } catch (e) { /* ignore */ }
      try { if (api.setAutostart) api.setAutostart(patch.autostart); } catch (e) { /* ignore */ }
      markDone();
      close();
      try { toast(tr('fx.setup.done', '基础设置完成')); } catch (e) { /* ignore */ }
    } catch (e) {
      busy = false;
      if (btn) { btn.disabled = false; btn.textContent = tr('fx.setup.finish', '完成并进入'); }
      try { toast(tr('fx.setup.saveFail', '保存失败：') + ((e && e.message) || e), true); } catch (e2) { /* ignore */ }
    }
  }

  async function load() {
    if (!mask) return;
    javaLoading = true;
    var memoryTask = Promise.all([
      api.memoryInfo(),
      api.memoryRecommend({ instanceId: (state && state.config && state.config.selectedInstance) || '' }),
    ]).then(function (r) {
      info = r[0] || {};
      rec = r[1] || {};
    }).catch(function () {
      info = null;
      rec = null;
    });
    var javaTask = api.javaList(true).then(function (list) {
      javas = Array.isArray(list) ? list : [];
    }).catch(function (e) {
      javas = null;
      javaError = (e && e.message) || String(e || '');
    });
    await Promise.all([memoryTask, javaTask]);
    javaLoading = false;
    render();
  }

  function show() {
    if (isDone() || mask) return;
    injectStyle();
    mask = document.createElement('div');
    mask.className = 'modal-mask fx-setup-mask';
    mask.style.zIndex = '2100';
    document.body.appendChild(mask);
    step = 0;
    info = null;
    rec = null;
    javas = null;
    javaLoading = true;
    javaError = '';
    installError = '';
    javaBusy = false;
    javaPercent = 0;
    busy = false;
    selectedJava = (state && state.config && state.config.javaPath) || '';
    memoryMode = 'recommended';
    themeChoice = (state && state.config && state.config.theme) || 'dark';
    autostart = !!(state && state.config && state.config.autostart);
    render();
    load();
  }

  if (api && api.onJavaProgress) {
    api.onJavaProgress(function (p) {
      if (!mask || !p || Number(p.major) !== javaBusyMajor) return;
      javaPercent = Math.max(0, Math.min(100, Number(p.percent) || 0));
      javaStage = p.stage === 'extract' ? '解压中' : (p.name || '下载中');
      var now = Date.now();
      if (now - lastPaint > 250) {
        lastPaint = now;
        paintJavaProgress();
      }
    });
  }

  window.__featSetup = {
    show: show,
    isDone: isDone,
    markDone: markDone,
  };

  if (window.__onHook) {
    window.__onHook('appReady', function () {
      if (isDone()) return;
      setTimeout(function () {
        try {
          if (window.__featDisclaimer && typeof __featDisclaimer.isAccepted === 'function'
            && !__featDisclaimer.isAccepted()) return;
        } catch (e) { return; }
        show();
      }, 650);
    });
  }
})();
