/* ============================================================
 * feat_music.js — 更多功能 / 音乐
 *
 * 第二版：
 *   1) 在线曲库 Audius（公开 API、无需 Key、支持 Range 流式播放）：
 *      热门 / 搜索 / 播放 / 仅艺人开放时下载。
 *   2) 本地音乐：选择电脑里的音频文件播放，不扫描、不上传。
 *   3) 全局播放器：音频与播放状态挂在模块级单例上，切到别的页面
 *      不会被打断；离开音乐页后右下角出现迷你播放条，可暂停/下一首/回到音乐页。
 *   4) 全网搜索：一键跳 B站 / 抖音 / 快手 / 汽水（抖音曲库）官方搜索页，不解析下载。
 *
 * 说明：本模块不提供网易云/QQ 等版权歌曲的第三方解析或付费下载。
 * ============================================================ */
(function () {
  'use strict';

  const PAGE = 'music';
  const APP_NAME = 'nebula-launcher';
  const FALLBACK_HOST = 'https://api.audius.co';
  const PAGE_SIZE = 30;

  /* 单色线性图标（currentColor，避免 Windows 把 ⏮▶ 渲染成彩色 emoji） */
  const ICONS = {
    play: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M8 5.6v12.8a.8.8 0 0 0 1.23.67l9.6-6.4a.8.8 0 0 0 0-1.34l-9.6-6.4A.8.8 0 0 0 8 5.6Z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><rect x="6.8" y="5" width="3.4" height="14" rx="1.1"/><rect x="13.8" y="5" width="3.4" height="14" rx="1.1"/></svg>',
    prev: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="5.6" y="5" width="2.1" height="14" rx="1"/><path d="M18.6 5.7v12.6a.8.8 0 0 1-1.23.67l-8.8-6.3a.8.8 0 0 1 0-1.34l8.8-6.3a.8.8 0 0 1 1.23.67Z"/></svg>',
    next: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="16.3" y="5" width="2.1" height="14" rx="1"/><path d="M5.4 5.7v12.6a.8.8 0 0 0 1.23.67l8.8-6.3a.8.8 0 0 0 0-1.34l-8.8-6.3a.8.8 0 0 0-1.23.67Z"/></svg>',
    heart: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8Z"/></svg>',
    heartFill: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8Z"/></svg>',
  };

  /* ---------------- 工具 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  }
  function artUrl(a) {
    if (!a) return '';
    if (typeof a === 'string') return a;
    return a['480x480'] || a.medium || a['150x150'] || a.small || a['1000x1000'] || '';
  }
  function fetchJSON(url, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms || 11000);
    return fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } })
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .finally(() => clearTimeout(timer));
  }

  /* ---------------- 最近播放 / 我的喜欢（仅存本机 localStorage） ---------------- */
  const LS_HIST = 'nebula.music.history.v1';
  const LS_FAV = 'nebula.music.favs.v1';
  function readStore(key) {
    try {
      const v = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(v) ? v : [];
    } catch { return []; }
  }
  function writeStore(key, list) {
    try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* 存储满或被禁用时忽略 */ }
  }
  // 本地文件用的是临时 blob: 地址，重启后失效；落盘时去掉，只保留歌名等信息
  function persistable(tr) {
    const o = Object.assign({}, tr);
    if (typeof o.src === 'string' && o.src.indexOf('blob:') === 0) { o.src = ''; o.stale = true; }
    if (typeof o.downloadUrl === 'string' && o.downloadUrl.indexOf('blob:') === 0) delete o.downloadUrl;
    return o;
  }

  let hostPromise = null;
  function pickHost() {
    if (hostPromise) return hostPromise;
    hostPromise = (async () => {
      try {
        const j = await fetchJSON(FALLBACK_HOST, 8000);
        const list = Array.isArray(j.data) ? j.data.filter((x) => typeof x === 'string') : [];
        if (list.length) return list[Math.floor(Math.random() * list.length)].replace(/\/$/, '');
      } catch { /* 用兜底网关 */ }
      return FALLBACK_HOST;
    })();
    return hostPromise;
  }

  function normOnline(t, host) {
    const art = artUrl(t.artwork) || artUrl(t.user && t.user.profile_picture);
    return {
      key: 'au-' + t.id,
      id: t.id,
      title: t.title || '未知曲目',
      artist: (t.user && t.user.name) || '未知艺人',
      duration: Number(t.duration) || 0,
      art,
      downloadable: t.downloadable === true,
      src: host + '/v1/tracks/' + t.id + '/stream?app_name=' + encodeURIComponent(APP_NAME),
      downloadUrl: host + '/v1/tracks/' + t.id + '/download?app_name=' + encodeURIComponent(APP_NAME),
      local: false,
    };
  }

  async function fetchTrending() {
    const host = await pickHost();
    const j = await fetchJSON(host + '/v1/tracks/trending?app_name=' + encodeURIComponent(APP_NAME) + '&limit=' + PAGE_SIZE);
    return (j.data || []).map((t) => normOnline(t, host));
  }
  async function searchOnline(q) {
    const host = await pickHost();
    const url = host + '/v1/tracks/search?app_name=' + encodeURIComponent(APP_NAME) +
      '&limit=' + PAGE_SIZE + '&query=' + encodeURIComponent(q);
    const j = await fetchJSON(url);
    return (j.data || []).map((t) => normOnline(t, host));
  }

  /* ---------------- iTunes 试听源（合法 30s 预览，无需 Key，CORS 开放） ---------------- */
  function normITunes(t) {
    let art = t.artworkUrl100 || '';
    // 把 100x100 封面换成 400x400
    art = art.replace(/\/\d+x\d+bb\.(jpg|png)(\?.*)?$/, '/400x400bb.$1');
    return {
      key: 'it-' + t.trackId,
      id: t.trackId,
      title: t.trackName || '未知曲目',
      artist: t.artistName || '未知艺人',
      // trackTimeMillis 是完整曲时长；预览只有约 30s，列表不显示误导性总时长
      duration: 0,
      art,
      downloadable: false,
      preview: true,
      src: t.previewUrl,
      pageUrl: t.trackViewUrl || '',
      local: false,
    };
  }

  async function itunesSearchRegion(cc, q) {
    const url = 'https://itunes.apple.com/search?media=music&entity=song&country=' + cc +
      '&limit=' + PAGE_SIZE + '&term=' + encodeURIComponent(q);
    const j = await fetchJSON(url, 13000);
    return (j.results || [])
      .filter((t) => t && t.previewUrl && t.trackName)
      .map(normITunes);
  }

  async function searchITunes(q) {
    // 实测国区/美区在部分网络下歌曲结果为空，港、台区华语曲库全且带试听；
    // 港区无可用结果时回退台区。
    let list = await itunesSearchRegion('HK', q);
    if (!list.length) {
      try { list = await itunesSearchRegion('TW', q); } catch { /* 保留空结果 */ }
    }
    return list;
  }

  /* ---------------- Jamendo 合法完整曲库（Creative Commons，需免费 Client ID） ----------------
     Client ID 是公开的应用标识（不是密钥），用户可在音乐页自助填写，仅存本机；
     也可把申请到的 ID 填到 JAMENDO_DEFAULT_ID 作为安装包内置默认值。 */
  const LS_JM_ID = 'nebula.music.jamendoId.v1';
  const JAMENDO_DEFAULT_ID = '65ac5741';
  const JAMENDO_APPLY_URL = 'https://devportal.jamendo.com/';

  function jamendoId() {
    try {
      return (localStorage.getItem(LS_JM_ID) || JAMENDO_DEFAULT_ID || '').trim();
    } catch { return JAMENDO_DEFAULT_ID; }
  }
  function setJamendoId(v) {
    try { localStorage.setItem(LS_JM_ID, String(v || '').trim()); } catch { /* 存储不可用时忽略 */ }
  }

  async function jamendoGet(params) {
    const id = jamendoId();
    if (!id) throw new Error('NO_KEY');
    const q = new URLSearchParams(Object.assign({
      client_id: id,
      format: 'json',
      limit: String(PAGE_SIZE),
      audioformat: 'mp32',
    }, params));
    const j = await fetchJSON('https://api.jamendo.com/v3.0/tracks/?' + q.toString(), 13000);
    const head = j && j.headers;
    if (!head || head.status === 'failed') {
      const msg = (head && head.error_message) || 'Jamendo 请求失败';
      if (/client id|credential|authoriz/i.test(msg)) throw new Error('KEY_INVALID');
      throw new Error(msg);
    }
    return Array.isArray(j.results) ? j.results : [];
  }

  function normJamendo(t) {
    return {
      key: 'jm-' + t.id,
      id: t.id,
      title: t.name || '未知曲目',
      artist: t.artist_name || 'Jamendo 艺人',
      duration: Number(t.duration) || 0,
      art: t.image || t.album_image || '',
      downloadable: false,
      src: t.audio || t.audiodownload || '',
      pageUrl: t.shareurl || '',
      ccUrl: t.license_ccurl || '',
      source: 'jamendo',
      local: false,
    };
  }

  async function fetchJamendoTrending() {
    const rs = await jamendoGet({ order: 'popularity_month' });
    return rs.map(normJamendo).filter((t) => t.src);
  }
  async function searchJamendo(q) {
    const rs = await jamendoGet({ search: q, order: 'relevance' });
    return rs.map(normJamendo).filter((t) => t.src);
  }

  function jamendoGateHTML() {
    return `<div class="mu-state" style="max-width:450px;margin:8px auto;text-align:left;padding:26px 26px 22px;border-radius:22px;background:rgba(9,13,22,.58);border:1px solid rgba(255,255,255,.13);-webkit-backdrop-filter:blur(26px) saturate(165%);backdrop-filter:blur(26px) saturate(165%);box-shadow:0 24px 60px -28px rgba(0,0,0,.75);color:rgba(255,255,255,.94)">
      <div style="font-size:15.5px;font-weight:700;color:#fff;margin-bottom:7px;letter-spacing:-.01em">接入 Jamendo 免费曲库</div>
      <div style="font-size:12px;line-height:1.75;color:rgba(255,255,255,.82);margin-bottom:16px">
        大量 Creative Commons 独立音乐，可完整播放。Client ID 只保存在本机，不会上传；不填也能继续用 Audius / iTunes。
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <input id="mu-jm-key" type="text" placeholder="粘贴 Jamendo Client ID" autocomplete="off"
          style="flex:1 1 210px;min-width:0;height:38px;padding:0 15px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:rgba(0,0,0,.30);color:#fff;font-size:12.5px;outline:none">
        <button class="mu-btn primary" data-act="jm-save" type="button">保存并试听</button>
      </div>
      <div style="display:flex;gap:10px;align-items:center;margin-top:14px;flex-wrap:wrap">
        <button class="mu-btn" data-act="jm-apply" type="button">免费申请 Key</button>
        <span style="font-size:11px;color:rgba(255,255,255,.62)">devportal.jamendo.com → 新建应用 → 复制 Client ID</span>
      </div>
    </div>`;
  }

  /* ============================================================
   * 全局单例：音频与播放状态不随页面销毁
   * ============================================================ */
  const MU = {
    audio: null,
    queue: [],
    cur: null,
    playing: false,
    seekDrag: false,
    volume: 0.8,
    localUrls: [],
    ui: null,      // 音乐页的 DOM 引用
    mini: null,    // 旧右下角迷你条（已停用，保留引用避免报错）
    miniClosed: false,
    island: null,      // 顶部音乐灵动岛
    islandOpen: false, // 岛是否展开为完整控制条
    islandYield: false, // 通知岛占用顶部时让位
    islandYieldObs: null,
    _islandCloseTimer: 0, // 收起延时句柄（挂在单例上，外部也能清）
    _lastPointer: null, // 最近一次鼠标位置，用于边缘宽限判定
    _pointerButtons: 0, // 岛内按住的鼠标键数，拖拽/点按时不自动收起
    islandOutsideBound: false,
    history: readStore(LS_HIST), // 最近播放（新→旧）
    favs: readStore(LS_FAV),     // 我的喜欢（新收藏在前）
    localTracks: [],             // 本次会话添加的本地歌曲
    onlineList: [],              // 最近一次在线结果，切 tab 回来不丢
  };

  function currentIndex() {
    if (!MU.cur) return -1;
    return MU.queue.findIndex((t) => t.key === MU.cur.key);
  }

  function ensureAudio() {
    if (MU.audio) return MU.audio;
    const a = new Audio();
    a.preload = 'metadata';
    a.volume = MU.volume;
    a.style.display = 'none';
    document.body.appendChild(a);

    a.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(a.duration)) MU.cur && (MU.cur.duration = a.duration);
      syncAll(true);
    });
    a.addEventListener('timeupdate', () => { if (!MU.seekDrag) syncProgress(); });
    a.addEventListener('play', () => { MU.playing = true; if (MU.cur) pushHistory(MU.cur); syncAll(); });
    a.addEventListener('pause', () => { MU.playing = false; syncAll(); });
    a.addEventListener('ended', () => next());
    a.addEventListener('waiting', () => {
      const ui = MU.ui;
      if (ui && MU.cur && !a.paused && a.readyState < 3) ui.pArtist.textContent = '正在缓冲…';
    });
    a.addEventListener('canplay', () => { if (!MU.seekDrag) syncProgress(); });
    a.addEventListener('playing', () => { if (MU.ui && MU.cur) syncAll(false); });
    a.addEventListener('error', () => {
      MU.playing = false;
      const ui = MU.ui;
      if (ui && MU.cur) ui.pArtist.textContent = '这首加载失败，试试下一首';
      syncAll();
    });
    MU.audio = a;
    return a;
  }

  function playTrack(tr) {
    if (!tr) return;
    const a = ensureAudio();
    MU.cur = tr;
    MU.miniClosed = false;
    a.src = tr.src;
    // 立刻用新曲信息重置进度，避免 metadata 到达前残留上一首的时间/进度条
    if (MU.ui) {
      MU.ui.curEl.textContent = '0:00';
      MU.ui.totalEl.textContent = tr.duration ? fmtTime(tr.duration) : '0:00';
      MU.ui.seekEl.value = '0';
      MU.ui.seekEl.style.setProperty('--p', '0%');
    }
    const p = a.play();
    if (p && p.catch) p.catch((e) => {
      // 快速切歌/重新加载会让上一次 play() 以 AbortError 中断，属正常竞态，不提示
      if (e && e.name === 'AbortError') return;
      const ui = MU.ui;
      if (ui && e && e.name === 'NotAllowedError') {
        ui.pArtist.textContent = '播放被系统拦下了，再点一次播放键';
      }
    });
    syncAll();
  }

  function toggle() {
    const a = ensureAudio();
    if (!MU.cur) {
      if (MU.queue.length) playTrack(MU.queue[0]);
      return;
    }
    if (!a.src) { playTrack(MU.cur); return; }
    if (a.paused) { const p = a.play(); if (p && p.catch) p.catch(() => {}); }
    else a.pause();
  }

  function step(dir) {
    if (!MU.queue.length) return;
    let i = currentIndex();
    if (i < 0) i = dir > 0 ? -1 : 0;
    let n = i + dir;
    if (n < 0) n = MU.queue.length - 1;
    if (n >= MU.queue.length) n = 0;
    playTrack(MU.queue[n]);
  }
  function next() { step(1); }
  function prev() { step(-1); }

  function setQueue(list, autoplayFirst) {
    MU.queue = list.slice();
    // 正在播放的歌若还在新列表里，保持不动
    if (MU.cur) {
      const still = MU.queue.find((t) => t.key === MU.cur.key);
      if (still) MU.cur = still;
    }
    if (autoplayFirst && MU.queue.length) playTrack(MU.queue[0]);
    else syncAll();
  }

  function stopAndClear() {
    const a = MU.audio;
    if (a) { try { a.pause(); } catch { /* 忽略 */ } a.removeAttribute('src'); try { a.load(); } catch { /* 忽略 */ } }
    MU.playing = false;
    MU.cur = null;
    MU.miniClosed = true;
    syncAll();
  }

  /* ---------- 最近播放 / 喜欢 ---------- */
  function pushHistory(tr) {
    if (!tr || !tr.key || !tr.title) return;
    const item = Object.assign({}, tr);
    MU.history = [item].concat(MU.history.filter((x) => x.key !== tr.key)).slice(0, 100);
    writeStore(LS_HIST, MU.history.map(persistable));
    const ui = MU.ui;
    if (ui && ui.tab === 'history') { ui.rows = MU.history; paintRows(); }
  }

  function isFav(key) {
    return MU.favs.some((x) => x.key === key);
  }

  function toggleFav(tr) {
    if (!tr || !tr.key) return;
    if (isFav(tr.key)) {
      MU.favs = MU.favs.filter((x) => x.key !== tr.key);
    } else {
      MU.favs = [Object.assign({}, tr)].concat(MU.favs).slice(0, 500);
    }
    writeStore(LS_FAV, MU.favs.map(persistable));
    const ui = MU.ui;
    if (ui) {
      if (ui.tab === 'fav') ui.rows = MU.favs;
      paintRows();
    }
  }

  /* 全网跳转：只打开各平台官方搜索页，不解析/下载任何版权音视频。
     汽水音乐没有独立网页搜索（官网仅下载客户端），其曲库与抖音互通，走抖音搜索。 */
  const PLATFORMS = [
    { id: 'qq', name: 'QQ音乐', sub: '华语曲库 · 跳转官方播放',
      build: (kw) => 'https://y.qq.com/n/ryqq/search?w=' + encodeURIComponent(kw) },
    { id: 'netease', name: '网易云音乐', sub: '华语 / 独立 · 跳转官方播放',
      build: (kw) => 'https://music.163.com/#/search/m/?s=' + encodeURIComponent(kw) + '&type=1' },
    { id: 'douyin', name: '抖音', sub: '短视频 · 热门 BGM',
      build: (kw) => 'https://www.douyin.com/search/' + encodeURIComponent(kw) + '?type=general' },
    { id: 'qishui', name: '汽水音乐', sub: '网页搜索走抖音曲库',
      build: (kw) => 'https://www.douyin.com/search/' + encodeURIComponent(kw) + '?type=general' },
    { id: 'kuaishou', name: '快手', sub: '短视频搜索',
      build: (kw) => 'https://www.kuaishou.com/search/video?searchKey=' + encodeURIComponent(kw) },
    { id: 'bili', name: '哔哩哔哩', sub: 'MV · 翻唱 · 现场',
      build: (kw) => 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(kw + ' MV') },
  ];

  function openExternal(url) {
    if (window.api && typeof window.api.browserOpen === 'function') window.api.browserOpen(url);
    else window.open(url, '_blank');
  }

  let srcMenu = null;
  function closeSourceMenu() {
    if (srcMenu) { srcMenu.remove(); srcMenu = null; }
    document.removeEventListener('mousedown', onSrcOutside, true);
    window.removeEventListener('resize', closeSourceMenu);
  }
  function onSrcOutside(e) { if (srcMenu && !srcMenu.contains(e.target)) closeSourceMenu(); }

  function openSourceMenu(anchor, tr) {
    if (!tr || tr.local) return;
    closeSourceMenu();
    const kw = [tr.title, tr.artist].filter(Boolean).join(' ');
    const menu = document.createElement('div');
    menu.className = 'mu-src-menu';
    menu.innerHTML =
      '<div class="mu-src-title">在其他平台搜索「' + esc(tr.title) + '」</div>' +
      PLATFORMS.map((p) =>
        '<button class="mu-src-item" data-p="' + p.id + '">' +
        '<span class="mu-src-name">' + p.name + '</span>' +
        '<span class="mu-src-sub">' + p.sub + '</span></button>').join('') +
      '<button class="mu-src-cancel">取消</button>';
    document.body.appendChild(menu);

    const r = anchor.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const left = Math.min(Math.max(8, r.right - mr.width), window.innerWidth - mr.width - 8);
    let top = r.bottom + 8;
    if (top + mr.height > window.innerHeight - 8) top = Math.max(8, r.top - mr.height - 8);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';

    menu.addEventListener('click', (e) => {
      const it = e.target.closest('[data-p]');
      if (it) {
        const p = PLATFORMS.find((x) => x.id === it.dataset.p);
        if (p) openExternal(p.build(kw));
      }
      closeSourceMenu();
    });
    srcMenu = menu;
    setTimeout(() => document.addEventListener('mousedown', onSrcOutside, true), 0);
    window.addEventListener('resize', closeSourceMenu);
  }

  async function downloadTrack(tr) {
    if (!tr || tr.local || !tr.downloadable) return;
    try {
      const resp = await fetch(tr.downloadUrl);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = (tr.title + ' - ' + tr.artist).replace(/[\\/:*?"<>|]+/g, '_') + '.mp3';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) {
      const ui = MU.ui;
      if (ui) ui.pArtist.textContent = '下载失败：' + (e.message || '该曲目可能未开放下载');
    }
  }

  /* ============================================================
   * 迷你播放条（离开音乐页后出现）
   * ============================================================ */
  function ensureMini() {
    if (MU.mini && document.body.contains(MU.mini)) return MU.mini;
    const bar = document.createElement('div');
    bar.className = 'mu-mini';
    bar.hidden = true;
    bar.innerHTML = `
      <div class="mu-mini-cover" data-role="cover">♪</div>
      <div class="mu-mini-meta">
        <b data-role="title">—</b>
        <span data-role="artist"></span>
      </div>
      <button class="mu-mini-btn play" data-role="play" title="播放/暂停">${ICONS.play}</button>
      <button class="mu-mini-btn" data-role="next" title="下一首">${ICONS.next}</button>
      <button class="mu-mini-btn wide" data-role="src" title="去 抖音 / 汽水 / 快手搜索">全网</button>
      <button class="mu-mini-btn" data-role="open" title="回到音乐页">↗</button>
      <button class="mu-mini-btn close" data-role="close" title="停止并关闭">✕</button>`;
    document.body.appendChild(bar);

    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-role]');
      if (!b) return;
      const role = b.dataset.role;
      if (role === 'play') toggle();
      else if (role === 'next') next();
      else if (role === 'src') openSourceMenu(b, MU.cur);
      else if (role === 'close') stopAndClear();
      else if (role === 'open') gotoMusicPage();
    });
    MU.mini = bar;
    return bar;
  }

  function gotoMusicPage() {
    if (MU.ui) return; // 已经在音乐页
    if (!window.renderPage) return;
    window.renderPage('more');
    // 等「更多」页渲染完再把音乐分类填进去
    setTimeout(function () {
      const host = document.getElementById('content');
      if (host && window.__nebulaMore && window.__nebulaMore.openCat) {
        window.__nebulaMore.openCat('music', host);
      }
    }, 0);
  }

  function syncMini() {
    // 离页播放控件统一改成顶部「音乐灵动岛」；旧右下角迷你条不再弹出
    if (MU.mini) MU.mini.hidden = true;
    syncIsland();
  }

  /* ============================================================
   * 音乐灵动岛：离开音乐页后挂到顶部正中（苹果灵动岛样式）
   * 紧凑态 = 封面 + 跳动波形；展开 = 歌名 + 上一首/播放/下一首/关闭。
   * ============================================================ */
  function ensureIsland() {
    if (MU.island && document.body.contains(MU.island)) return MU.island;
    const bar = document.createElement('div');
    bar.className = 'mu-island';
    bar.setAttribute('aria-hidden', 'true');
    bar.innerHTML = `
      <button class="mi-cover" data-act="open" title="回到音乐页"><span class="mi-note">♪</span></button>
      <span class="mi-spacer"></span>
      <span class="mi-wave" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
      <span class="mi-meta" data-act="open">
        <b data-role="title">—</b>
        <span data-role="artist"></span>
      </span>
      <span class="mi-ctl">
        <button class="mi-btn" data-act="prev" title="上一首">${ICONS.prev}</button>
        <button class="mi-btn play" data-act="play" title="播放/暂停">${ICONS.play}</button>
        <button class="mi-btn" data-act="next" title="下一首">${ICONS.next}</button>
      </span>
      <button class="mi-close" data-act="close" title="停止并关闭"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>`;
    document.body.appendChild(bar);

    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (b) {
        const act = b.dataset.act;
        if (act === 'play') { e.stopPropagation(); toggle(); return; }
        if (act === 'next') { e.stopPropagation(); next(); return; }
        if (act === 'prev') { e.stopPropagation(); prev(); return; }
        if (act === 'close') { e.stopPropagation(); stopAndClear(); return; }
        if (act === 'open') { e.stopPropagation(); gotoMusicPage(); return; }
      }
      // 点岛体空白：紧凑态展开成完整控制条
      if (!MU.islandOpen) setIslandOpen(true);
    });

    // 悬停 / 键盘焦点 / 鼠标按压统一管理展开收起，给移动路径留足宽限
    const PAD_CLOSED = 16; // 收起时靠近多少 px 内即展开
    const PAD_OPEN = 30;   // 展开后边缘外扩的判定宽限，穿过生长动画也不误收
    let wasNear = false;
    const clearClose = () => {
      if (MU._islandCloseTimer) { clearTimeout(MU._islandCloseTimer); MU._islandCloseTimer = 0; }
    };
    const inPad = (pad) => {
      const p = MU._lastPointer;
      if (!p) return false;
      const r = bar.getBoundingClientRect();
      return p.x >= r.left - pad && p.x <= r.right + pad &&
             p.y >= r.top - pad && p.y <= r.bottom + pad;
    };
    const tryClose = () => {
      MU._islandCloseTimer = 0;
      if (MU.island !== bar || !MU.islandOpen) return;
      // 只认真实悬停和鼠标按压；鼠标点击留在按钮上的焦点不能阻止自动收起，
      // 否则点过一次暂停、鼠标移开后岛会一直挂着。键盘 Tab 场景由 focusout 负责关。
      if (bar.matches(':hover') || (MU._pointerButtons || 0) > 0) return;
      setIslandOpen(false);
    };
    // 已有倒计时就不被高频 mousemove 反复重置；只在真正离开时安排一次
    const scheduleClose = (delay) => {
      if (MU._islandCloseTimer) return;
      MU._islandCloseTimer = setTimeout(tryClose, delay);
    };
    const openIfAllowed = () => {
      if (bar.classList.contains('show') && !MU.islandYield) {
        clearClose();
        setIslandOpen(true);
      }
    };

    bar.addEventListener('mouseenter', openIfAllowed);
    bar.addEventListener('pointerenter', openIfAllowed);
    bar.addEventListener('focusin', () => { clearClose(); openIfAllowed(); });
    bar.addEventListener('pointerdown', () => {
      clearClose();
      MU._pointerButtons = (MU._pointerButtons || 0) + 1;
    });
    window.addEventListener('pointerup', () => {
      MU._pointerButtons = Math.max(0, (MU._pointerButtons || 1) - 1);
    }, { passive: true });
    bar.addEventListener('mouseleave', () => { wasNear = false; scheduleClose(520); });
    bar.addEventListener('focusout', () => scheduleClose(320));

    // 全局鼠标位置做几何容差：展开变高/变宽的动画期间，鼠标短暂落到视觉盒外也不收起
    window.addEventListener('mousemove', (e) => {
      MU._lastPointer = { x: e.clientX, y: e.clientY };
      MU._pointerButtons = e.buttons || 0;
      if (MU.island !== bar || !bar.classList.contains('show') || MU.islandYield) return;
      if (!MU.islandOpen) {
        if (inPad(PAD_CLOSED)) openIfAllowed();
        return;
      }
      const near = bar.matches(':hover') || inPad(PAD_OPEN);
      if (near) {
        wasNear = true;
        clearClose();
      } else if (wasNear) {
        // 只在“从附近真正离开”的瞬间安排收起，远离后持续移动不会一直续命
        wasNear = false;
        scheduleClose(430);
      }
    }, { passive: true });

    if (!MU.islandOutsideBound) {
      MU.islandOutsideBound = true;
      document.addEventListener('pointerdown', (e) => {
        if (MU.islandOpen && MU.island && !MU.island.contains(e.target)) setIslandOpen(false);
      }, true);
    }

    MU.island = bar;
    setupIslandYield();
    return bar;
  }

  function setIslandOpen(open) {
    MU.islandOpen = !!open;
    if (MU._islandCloseTimer) { clearTimeout(MU._islandCloseTimer); MU._islandCloseTimer = 0; }
    if (MU.island) MU.island.classList.toggle('open', MU.islandOpen);
  }

  /* 普通通知岛（下载/授权/提示）在顶部时，音乐岛平滑让位隐藏，避免两岛重叠 */
  function setupIslandYield() {
    if (MU.islandYieldObs) return;
    const n = document.getElementById('notify-island');
    if (!n) return;
    const check = () => {
      // 只有通知岛和其中的胶囊真正可见、有尺寸时才让音乐岛让位；
      // 空容器、display:none、0 尺寸或已淡出的残留节点不再把音乐岛锁成不可点。
      let visible = false;
      if (!n.hidden) {
        const hostCs = getComputedStyle(n);
        const pill = n.querySelector('.island-pill:not(.leaving)');
        if (pill && hostCs.display !== 'none' && hostCs.visibility !== 'hidden') {
          const r = pill.getBoundingClientRect();
          const cs = getComputedStyle(pill);
          visible = r.width > 6 && r.height > 6 && cs.display !== 'none' &&
                    cs.visibility !== 'hidden' && Number(cs.opacity || '1') > 0.08;
        }
      }
      MU.islandYield = visible;
      if (MU.island) {
        MU.island.classList.toggle('yield', visible && MU.island.classList.contains('show'));
        // 通知消失后若鼠标正停在音乐岛上，恢复时直接展开，不用再挪一次鼠标
        if (!visible && MU.islandOpen === false && MU.island.matches(':hover')) {
          setIslandOpen(true);
        }
      }
    };
    const mo = new MutationObserver(check);
    mo.observe(n, { attributes: true, attributeFilter: ['hidden', 'class'], childList: true, subtree: true });
    MU.islandYieldObs = mo;
  }

  function syncIsland() {
    const bar = ensureIsland();
    const show = !MU.ui && MU.cur && !MU.miniClosed && MU.audio && MU.audio.src;
    bar.classList.toggle('show', !!show);
    bar.setAttribute('aria-hidden', show ? 'false' : 'true');
    if (!show) { setIslandOpen(false); return; }

    const cover = bar.querySelector('.mi-cover');
    cover.innerHTML = MU.cur.art
      ? `<img src="${esc(MU.cur.art)}" alt="">` : '<span class="mi-note">♪</span>';
    bar.querySelector('[data-role="title"]').textContent = MU.cur.title || '—';
    bar.querySelector('[data-role="artist"]').textContent = MU.cur.artist || '';
    bar.querySelector('[data-act="play"]').innerHTML = MU.playing ? ICONS.pause : ICONS.play;
    bar.classList.toggle('playing', MU.playing);
    bar.classList.toggle('yield', !!MU.islandYield);
  }

  /* ---------- 统一刷新：页面内 UI（若有）+ 迷你条 ---------- */
  function syncProgress() {
    const a = MU.audio;
    const ui = MU.ui;
    if (ui && a) {
      // 新曲 metadata 未到时 a.duration 可能是旧值/NaN，回退到列表自带时长，避免总时长串台
      const dur = (Number.isFinite(a.duration) && a.duration > 0)
        ? a.duration
        : (MU.cur && MU.cur.duration) || 0;
      if (!dur) return;
      const p = Math.max(0, Math.min(1, a.currentTime / dur));
      ui.curEl.textContent = fmtTime(a.currentTime);
      ui.totalEl.textContent = fmtTime(dur);
      ui.seekEl.value = String(Math.round(p * 1000));
      ui.seekEl.style.setProperty('--p', (p * 100) + '%');
    }
  }

  function syncAll(full) {
    const ui = MU.ui;
    if (ui) {
      const a = MU.audio;
      ui.pEl.classList.toggle('mu-noplay', !MU.cur);
      ui.playBtn.innerHTML = MU.playing ? ICONS.pause : ICONS.play;
      if (MU.cur) {
        ui.pTitle.textContent = MU.cur.title;
        ui.pArtist.textContent = MU.cur.artist + (MU.cur.local ? ' · 本地' : '');
        ui.pCover.innerHTML = MU.cur.art
          ? `<img src="${esc(MU.cur.art)}" alt="">` : '🎵';
        ui.mvBtn.disabled = !MU.cur || MU.cur.local;
      } else {
        ui.pTitle.textContent = '还没有播放';
        ui.pArtist.textContent = '从列表里选一首歌';
        ui.pCover.innerHTML = '♪';
        ui.mvBtn.disabled = true;
        ui.curEl.textContent = '0:00';
        ui.totalEl.textContent = '0:00';
        ui.seekEl.value = '0';
        ui.seekEl.style.setProperty('--p', '0%');
      }
      if (full && a && a.duration) syncProgress();
      paintRows();
    }
    syncMini();
  }

  /* ============================================================
   * 样式
   * ============================================================ */
  function ensureStyle() {
    if (document.getElementById('mu-style')) return;
    const st = document.createElement('style');
    st.id = 'mu-style';
    st.textContent = `
.mu-wrap{display:flex;flex-direction:column;gap:14px;width:100%;max-width:1000px;padding-bottom:24px}
/* 只有放大到宽桌面窗口（越过 1020 紧凑断点）时才放宽并居中；缩小窗口时完全保持原有布局 */
@media (min-width:1021px){
  .mu-wrap{max-width:1200px;margin:0 auto}
  /* 外层「返回更多」栏与音乐内容同宽居中，避免只有列表居中、面包屑仍贴左 */
  #content:has(.mu-wrap) .m-subbar{width:100%;max-width:1200px;margin-left:auto;margin-right:auto;box-sizing:border-box}
}
.mu-head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap}
.mu-title{font-size:18px;font-weight:700;color:var(--text,#eef2f8)}
.mu-sub{font-size:12px;color:var(--text-dim,#9aa4b2);margin-top:3px}
.mu-tools{display:flex;gap:10px;row-gap:12px;align-items:center;flex-wrap:wrap}
.mu-search{position:relative;width:250px}
.mu-search input{width:100%;height:34px;box-sizing:border-box;padding:0 12px;border-radius:10px;font-size:12.5px;
  color:var(--text,#eef2f8);background:rgba(255,255,255,.05);border:1px solid var(--border,rgba(255,255,255,.14));outline:none}
.mu-search input:focus{border-color:rgba(125,180,255,.6);box-shadow:0 0 0 3px rgba(96,165,250,.16)}
.mu-btn{height:34px;padding:0 14px;border-radius:10px;font-size:12.5px;cursor:pointer;color:var(--text,#eef2f8);
  background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.16);white-space:nowrap}
.mu-btn.primary{background:rgba(120,160,255,.22);border-color:rgba(120,160,255,.55)}
.mu-btn:hover{background:rgba(255,255,255,.13)}
.mu-seg{position:relative;display:inline-flex;flex:0 0 auto;align-items:center;gap:2px;
  padding:2px;border-radius:11px;background:rgba(120,128,140,.20);border:1px solid rgba(255,255,255,.08);
  width:auto;min-width:0}
.mu-thumb{position:absolute;top:2px;bottom:2px;left:0;width:0;border-radius:9px;pointer-events:none;
  background:rgba(255,255,255,.94);
  box-shadow:0 3px 10px -2px rgba(0,0,0,.38),0 1px 2px rgba(0,0,0,.18)}
.mu-seg.ready .mu-thumb{transition:transform .34s cubic-bezier(.32,.72,0,1),width .34s cubic-bezier(.32,.72,0,1)}
.mu-seg button{position:relative;z-index:1;height:28px;padding:0 15px;border:0;background:transparent;cursor:pointer;
  border-radius:9px;font-size:12.5px;font-weight:500;letter-spacing:.01em;color:rgba(235,240,250,.62);white-space:nowrap;
  transition:color .2s ease}
.mu-seg button:hover{color:rgba(255,255,255,.92)}
.mu-seg button.on{color:#161922;font-weight:600}
body[data-mode="light"] .mu-seg{background:rgba(120,128,140,.14);border-color:rgba(20,30,55,.06)}
body[data-mode="light"] .mu-seg button{color:rgba(40,50,70,.58)}
body[data-mode="light"] .mu-seg button:hover{color:#16203a}
body[data-mode="light"] .mu-seg button.on{color:#11151f}
.mu-card{border-radius:20px;padding:8px 10px;color:var(--text,#eef2f8);
  background:linear-gradient(158deg,rgba(66,74,96,var(--lkg-a,var(--panel-a,.28))) 0%,rgba(26,30,44,var(--lkg-a,var(--panel-a,.28))) 100%);
  border:1px solid var(--lkg-edge,rgba(255,255,255,.13));
  box-shadow:inset 0 1px 0 rgba(255,255,255,.16),0 26px 60px -34px rgba(0,0,0,.7);
  backdrop-filter:blur(var(--glass-blur,6px)) saturate(var(--glass-sat,130%));
  -webkit-backdrop-filter:blur(var(--glass-blur,6px)) saturate(var(--glass-sat,130%))}
.mu-list{display:flex;flex-direction:column;min-height:220px;max-height:430px;overflow-y:auto;padding:4px}
.mu-list::-webkit-scrollbar{width:8px}
.mu-list::-webkit-scrollbar-thumb{background:rgba(255,255,255,.15);border-radius:8px}
.mu-row{display:grid;grid-template-columns:42px 1fr auto auto;align-items:center;gap:12px;padding:8px 10px;border-radius:13px;cursor:pointer}
.mu-acts{display:flex;align-items:center;gap:8px}
.mu-row:hover{background:rgba(255,255,255,.07)}
.mu-row.playing{background:rgba(120,160,255,.16)}
.mu-cover{width:42px;height:42px;border-radius:10px;overflow:hidden;display:flex;align-items:center;justify-content:center;
  font-size:18px;background:linear-gradient(135deg,rgba(120,160,255,.35),rgba(167,139,250,.3));flex:0 0 auto}
.mu-cover img{width:100%;height:100%;object-fit:cover;display:block}
.mu-meta{min-width:0}
.mu-meta b{display:block;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mu-meta span{display:block;font-size:11.5px;color:var(--text-dim,#9aa4b2);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mu-dur{font-size:11.5px;color:var(--text-dim,#9aa4b2);font-variant-numeric:tabular-nums}
.mu-act{width:32px;height:32px;border-radius:50%;border:1px solid rgba(255,255,255,.18);cursor:pointer;
  background:rgba(255,255,255,.08);color:var(--text,#eef2f8);font-size:12px;display:flex;align-items:center;justify-content:center;
  transition:background .18s ease,transform .12s ease}
.mu-act svg{display:block}
.mu-act:hover{background:rgba(255,255,255,.18)}
.mu-act:active{transform:scale(.92)}
.mu-act.dl{font-size:14px}
.mu-act.fav{border-color:transparent;background:transparent;color:rgba(255,255,255,.5)}
.mu-act.fav:hover{background:rgba(255,91,110,.16);color:#ff7a8a}
.mu-act.fav.on{color:#ff5b6e;border-color:rgba(255,91,110,.35);background:rgba(255,91,110,.14)}
body[data-mode="light"] .mu-act.fav{color:rgba(30,40,70,.45)}
body[data-mode="light"] .mu-act.fav:hover{color:#f0445c}
.mu-coll-count{font-size:12px;color:var(--text-dim,#9aa4b2);white-space:nowrap}
@media (max-width:900px){.mu-seg button{padding:0 11px;font-size:12px} .mu-search{width:min(250px,100%)}}
.mu-act.mv,.mu-act.src{width:auto;padding:0 11px;border-radius:999px;font-size:11px;letter-spacing:.02em}
.mu-state{padding:44px 18px;text-align:center;font-size:13px;color:var(--text-dim,#aab4c6)}
.mu-cc{color:inherit;opacity:.72;text-decoration:underline;text-underline-offset:2px;cursor:pointer;transition:opacity .15s ease}
.mu-cc:hover{opacity:1}
.mu-jm-credit{padding:12px 16px 4px;font-size:11px;line-height:1.6;color:var(--text-dim,#9aa6bd);text-align:center}
.mu-jm-credit a{color:inherit;text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.mu-jm-credit a:hover{color:#fff}
.mu-state .mu-btn{margin-top:14px}
.mu-empty-add{margin-top:6px}
/* 页面内播放条 */
.mu-player{position:sticky;bottom:8px;display:grid;
  grid-template-columns:minmax(150px,1fr) auto minmax(118px,1fr);
  grid-template-areas:"info ctrls vol" "seek seek seek";
  column-gap:18px;row-gap:12px;align-items:center;
  border-radius:18px;padding:12px 16px;color:var(--text,#eef2f8);
  background:linear-gradient(158deg,rgba(58,66,88,.72),rgba(22,26,40,.72));
  border:1px solid rgba(255,255,255,.16);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.22),0 24px 50px -24px rgba(0,0,0,.8);
  backdrop-filter:blur(22px) saturate(180%);-webkit-backdrop-filter:blur(22px) saturate(180%)}
.mu-pinfo{grid-area:info;display:flex;align-items:center;gap:11px;min-width:0}
.mu-pinfo .mu-cover{width:46px;height:46px}
.mu-pinfo b{display:block;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mu-pinfo span{display:block;font-size:11px;color:var(--text-dim,#9aa4b2);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* 控件与进度在 DOM 里同属 .mu-pcenter，用 contents 拆成播放器网格的直接轨道 */
.mu-pcenter{display:contents;min-width:0}
.mu-controls{grid-area:ctrls;display:flex;align-items:center;justify-content:center;gap:14px}
.mu-ctl{border:0;background:transparent;color:rgba(232,238,250,.82);cursor:pointer;width:36px;height:36px;border-radius:50%;
  display:flex;align-items:center;justify-content:center;transition:background .18s ease,color .18s ease,transform .12s ease}
.mu-ctl svg{display:block}
.mu-ctl:hover{background:rgba(255,255,255,.12);color:#fff}
.mu-ctl:active{transform:scale(.92)}
.mu-ctl.play{width:48px;height:48px;color:#16203a;
  background:linear-gradient(180deg,#ffffff 0%,#e7ecf6 100%);
  box-shadow:0 8px 20px -8px rgba(0,0,0,.65),inset 0 1px 0 #fff,inset 0 -1px 0 rgba(20,30,55,.12)}
.mu-ctl.play:hover{background:linear-gradient(180deg,#ffffff 0%,#f2f5fb 100%);color:#0e1730}
.mu-ctl.play svg{width:18px;height:18px}
.mu-ctl.mv,.mu-ctl.src{width:auto;padding:0 13px;border-radius:999px;font-size:11.5px;border:1px solid rgba(255,255,255,.22)}
.mu-ctl.mv:disabled,.mu-ctl.src:disabled{opacity:.4;cursor:default}
.mu-mini-btn.wide{width:auto;padding:0 11px;border-radius:999px;font-size:11px}
.mu-seek{grid-area:seek;display:grid;grid-template-columns:40px 1fr 40px;gap:10px;align-items:center;font-size:10.5px;color:var(--text-dim,#9aa4b2);
  font-variant-numeric:tabular-nums}
input[type=range].mu-range{-webkit-appearance:none;appearance:none;width:100%;height:5px;border-radius:6px;outline:none;cursor:pointer;
  background:linear-gradient(90deg,rgba(140,175,255,.85) var(--p,0%),rgba(255,255,255,.14) var(--p,0%))}
input[type=range].mu-range::-webkit-slider-thumb{-webkit-appearance:none;width:13px;height:13px;border-radius:50%;
  background:#fff;border:0;box-shadow:0 2px 8px rgba(0,0,0,.5);cursor:pointer}
.mu-vol{grid-area:vol;justify-self:end;display:flex;align-items:center;gap:8px;width:120px}
.mu-vol input{height:4px}
.mu-noplay .mu-pinfo b,.mu-noplay .mu-pinfo span{opacity:.6}
/* 迷你播放条：离开音乐页才出现 */
.mu-mini{position:fixed;right:18px;bottom:18px;z-index:9500;display:flex;align-items:center;gap:10px;
  padding:8px 10px 8px 8px;border-radius:999px;color:var(--text,#eef2f8);max-width:340px;
  background:linear-gradient(158deg,rgba(58,66,88,.82),rgba(20,24,38,.86));
  border:1px solid rgba(255,255,255,.18);
  box-shadow:0 18px 40px -18px rgba(0,0,0,.85),inset 0 1px 0 rgba(255,255,255,.24);
  backdrop-filter:blur(20px) saturate(180%);-webkit-backdrop-filter:blur(20px) saturate(180%)}
.mu-mini[hidden]{display:none}
.mu-mini-cover{width:36px;height:36px;border-radius:50%;overflow:hidden;flex:0 0 auto;display:flex;align-items:center;
  justify-content:center;font-size:15px;background:linear-gradient(135deg,rgba(120,160,255,.4),rgba(167,139,250,.35))}
.mu-mini-cover img{width:100%;height:100%;object-fit:cover}
.mu-mini-meta{min-width:0;max-width:130px}
.mu-mini-meta b{display:block;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mu-mini-meta span{display:block;font-size:10.5px;color:var(--text-dim,#9aa4b2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mu-mini-btn{width:30px;height:30px;border-radius:50%;border:1px solid rgba(255,255,255,.18);cursor:pointer;
  background:rgba(255,255,255,.08);color:var(--text,#eef2f8);font-size:12px;display:flex;align-items:center;justify-content:center;flex:0 0 auto;
  transition:background .18s ease,transform .12s ease}
.mu-mini-btn svg{display:block}
.mu-mini-btn:hover{background:rgba(255,255,255,.18)}
.mu-mini-btn:active{transform:scale(.92)}
.mu-mini-btn.play{width:34px;height:34px;color:#16203a;background:linear-gradient(180deg,#fff,#e7ecf6);border-color:transparent}
.mu-mini-btn.play:hover{background:#fff}
.mu-mini-btn.close{font-size:11px;opacity:.7}
body[data-mode="light"] .mu-card{background:linear-gradient(158deg,rgba(255,255,255,.72),rgba(238,243,252,.62));border-color:rgba(20,30,55,.1)}
body[data-mode="light"] .mu-row:hover{background:rgba(20,30,55,.06)}
body[data-mode="light"] .mu-row.playing{background:rgba(80,130,240,.14)}
body[data-mode="light"] .mu-seg{background:rgba(20,30,55,.06);border-color:rgba(20,30,55,.08)}
body[data-mode="light"] .mu-seg button{color:#5c6678}
body[data-mode="light"] .mu-seg button.on{color:#16203a}
body[data-mode="light"] .mu-thumb{background:linear-gradient(180deg,#fff,#e9eef8);border-color:rgba(20,30,55,.1)}
body[data-mode="light"] .mu-player{background:linear-gradient(158deg,rgba(255,255,255,.86),rgba(236,241,250,.82));border-color:rgba(20,30,55,.1)}
body[data-mode="light"] .mu-mini{background:linear-gradient(158deg,rgba(255,255,255,.92),rgba(236,241,250,.9));
  border-color:rgba(20,30,55,.1);color:#16203a;box-shadow:0 18px 40px -20px rgba(20,30,55,.35)}
body[data-mode="light"] .mu-mini-meta span{color:#5c6678}
body[data-mode="light"] .mu-mini-btn{color:#16203a;border-color:rgba(20,30,55,.12);background:rgba(20,30,55,.05)}
/* 顶部音乐灵动岛：收起=封面+跳动波形小胶囊；悬停展开成两行控制卡（苹果风） */
.mu-island{position:fixed;top:10px;left:50%;z-index:9900;transform-origin:50% 0;
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  width:78px;height:38px;padding:0 13px 0 4px;box-sizing:border-box;
  background:#000;border:1px solid rgba(255,255,255,.1);border-radius:999px;color:#fff;
  box-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 18px 40px -16px rgba(0,0,0,.95);
  cursor:pointer;overflow:hidden;white-space:nowrap;pointer-events:none;-webkit-app-region:no-drag;app-region:no-drag;
  opacity:0;visibility:hidden;transform:translate(-50%,-150%) scale(.82);
  transition:width .46s cubic-bezier(.32,1.22,.36,1),height .4s cubic-bezier(.32,1.08,.36,1),
    border-radius .42s cubic-bezier(.32,.9,.3,1),padding .34s ease,
    opacity .22s ease,transform .52s cubic-bezier(.22,1.26,.36,1),visibility .3s;}
.mu-island *{-webkit-app-region:no-drag;app-region:no-drag;}
.mu-island.show{opacity:1;visibility:visible;pointer-events:auto;transform:translate(-50%,0) scale(1);}
.mu-island.yield{opacity:0!important;pointer-events:none!important;transform:translate(-50%,-10px) scale(.9)!important;}

.mi-cover{position:relative;width:30px;height:30px;flex:0 0 auto;border-radius:50%;padding:0;border:0;cursor:pointer;overflow:hidden;
  display:grid;place-items:center;color:#fff;background:linear-gradient(150deg,#5b7cfa,#8a5cf6);
  transition:width .38s cubic-bezier(.32,1.1,.36,1),height .38s cubic-bezier(.32,1.1,.36,1),border-radius .34s ease;}
.mi-cover img{width:100%;height:100%;object-fit:cover;display:block}
.mi-note{font-size:13px;line-height:1}
.mi-spacer{display:none!important}
/* 收起态右侧跳动波形：播放时错落起伏；暂停时统一矮条并变灰 */
.mi-wave{display:flex;align-items:center;justify-content:flex-end;gap:2.5px;height:15px;flex:0 0 auto}
.mi-wave i{width:3px;height:100%;border-radius:2px;background:rgba(255,255,255,.92);
  transform:scaleY(.3);transform-origin:50% 50%;animation:miEq 1.05s ease-in-out infinite}
.mi-wave i:nth-child(1){animation-delay:-.50s}
.mi-wave i:nth-child(2){animation-delay:-.28s}
.mi-wave i:nth-child(3){animation-delay:-.08s}
.mi-wave i:nth-child(4){animation-delay:-.38s}
.mu-island:not(.playing) .mi-wave i{animation:none;transform:scaleY(.34);background:rgba(255,255,255,.38)}
@keyframes miEq{0%,100%{transform:scaleY(.28)}50%{transform:scaleY(1)}}

.mi-meta{display:none;min-width:0;flex-direction:column;cursor:pointer;text-align:left}
.mi-meta b{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mi-meta span{font-size:10.5px;color:rgba(255,255,255,.55);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
.mi-ctl{display:none;align-items:center;justify-content:center;gap:22px}
.mi-btn{width:32px;height:32px;border-radius:50%;border:0;background:transparent;color:#fff;cursor:pointer;
  display:grid;place-items:center;transition:background .16s ease,transform .12s ease}
.mi-btn:hover{background:rgba(255,255,255,.16)}
.mi-btn:active{transform:scale(.9)}
.mi-btn svg{display:block}
.mi-btn.play{width:38px;height:38px;background:#fff;color:#111;box-shadow:0 6px 16px -6px rgba(0,0,0,.7)}
.mi-btn.play:hover{background:#fff}
.mi-close{display:none;width:22px;height:22px;flex:0 0 auto;border:0;border-radius:50%;background:transparent;
  color:rgba(255,255,255,.5);font-size:11px;cursor:pointer;align-items:center;justify-content:center}
.mi-close:hover{color:#fff;background:rgba(255,255,255,.14)}

/* 展开：向下长成两行（第一行封面/歌名/关闭，第二行播放控制），不拉成长条 */
.mu-island.open{
  display:grid;align-items:center;
  grid-template-columns:40px minmax(0,1fr) 22px;
  grid-template-areas:"cover meta close" "ctl ctl ctl";
  column-gap:10px;row-gap:10px;
  width:252px;max-width:calc(100vw - 20px);height:112px;padding:12px 14px;
  border-radius:24px;cursor:default;gap:10px;}
.mu-island.open .mi-cover{grid-area:cover;width:40px;height:40px;border-radius:11px}
.mu-island.open .mi-wave{display:none}
.mu-island.open .mi-meta{grid-area:meta;display:flex;animation:miIn .3s .08s cubic-bezier(.22,.9,.3,1) both}
.mu-island.open .mi-close{grid-area:close;display:flex;animation:miIn .26s .15s ease both}
.mu-island.open .mi-ctl{grid-area:ctl;display:flex;animation:miIn .34s .13s cubic-bezier(.22,.9,.3,1) both}
@keyframes miIn{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.mu-island{transition-duration:.01ms!important;animation:none!important} .mu-island.open *{animation:none!important} .mi-wave i{animation:none}}

/* 全网平台菜单 */
.mu-src-menu{position:fixed;z-index:9800;width:248px;padding:8px;border-radius:18px;color:var(--text,#eef2f8);
  background:linear-gradient(158deg,rgba(52,60,82,.92),rgba(20,24,38,.94));
  border:1px solid rgba(255,255,255,.16);
  box-shadow:0 28px 60px -22px rgba(0,0,0,.85),inset 0 1px 0 rgba(255,255,255,.22);
  backdrop-filter:blur(26px) saturate(180%);-webkit-backdrop-filter:blur(26px) saturate(180%);
  animation:muSrcIn .18s cubic-bezier(.22,1.1,.36,1)}
@keyframes muSrcIn{from{opacity:0;transform:translateY(-5px) scale(.97)}to{opacity:1;transform:none}}
.mu-src-title{padding:8px 11px 9px;font-size:11.5px;color:var(--text-dim,#aab4c6);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mu-src-item{width:100%;display:flex;flex-direction:column;align-items:flex-start;gap:2px;
  padding:9px 11px;border:0;border-radius:12px;background:transparent;color:var(--text,#eef2f8);cursor:pointer;text-align:left}
.mu-src-item:hover{background:rgba(255,255,255,.1)}
.mu-src-name{font-size:13px;font-weight:600}
.mu-src-sub{font-size:10.5px;color:var(--text-dim,#9aa4b2)}
.mu-src-cancel{width:100%;margin-top:4px;padding:9px;border:0;border-top:1px solid rgba(255,255,255,.1);
  background:transparent;color:var(--text-dim,#aab4c6);font-size:12.5px;cursor:pointer;border-radius:0 0 12px 12px}
.mu-src-cancel:hover{color:#fff}
body[data-mode="light"] .mu-src-menu{background:linear-gradient(158deg,rgba(255,255,255,.96),rgba(238,243,252,.95));
  border-color:rgba(20,30,55,.1);color:#16203a;box-shadow:0 28px 60px -24px rgba(30,40,70,.4)}
body[data-mode="light"] .mu-src-item:hover{background:rgba(20,30,55,.06)}
body[data-mode="light"] .mu-src-cancel{border-top-color:rgba(20,30,55,.1)}
/* 中等宽度：右侧音源/搜索/热门整组换到第二行，避免和左侧页签挤在一行 */
@media (max-width:1020px){
  #mu-online-tools{flex:1 1 100%!important;justify-content:flex-start!important;min-width:0!important}
  .mu-search{flex:1 1 200px;width:auto;max-width:320px}
}
/* 偏窄：音量收起，播放器只留 信息+控件，进度仍横贯底部 */
@media (max-width:860px){
  .mu-player{grid-template-columns:minmax(0,1fr) auto;
    grid-template-areas:"info ctrls" "seek seek";column-gap:12px}
  .mu-vol{display:none}
}
@media (max-width:720px){
  .mu-dur{display:none}
  .mu-row{grid-template-columns:36px minmax(0,1fr) auto;gap:9px;padding:8px}
  .mu-cover{width:36px;height:36px;border-radius:9px}
  .mu-acts{gap:6px}
  .mu-act{width:30px;height:30px}
  .mu-act.src{padding:0 9px}
  .mu-controls{gap:9px}
  .mu-ctl{width:32px;height:32px}
  .mu-ctl.play{width:42px;height:42px}
  .mu-pinfo .mu-cover{width:40px;height:40px}
  .mu-mini{right:10px;bottom:10px;max-width:calc(100% - 20px)}
}
`;
    document.head.appendChild(st);
  }

  /* ============================================================
   * 页面
   * ============================================================ */
  function paintRows() {
    const ui = MU.ui;
    if (!ui) return;
    const listEl = ui.listEl;
    if (ui.collCountEl) ui.collCountEl.textContent = '';
    if (ui.loading) {
      if (!listEl.querySelector('.mu-state')) listEl.innerHTML = '<div class="mu-state">正在加载…</div>';
      return;
    }
    const list = ui.rows || MU.queue;
    if (ui.collCountEl && (ui.tab === 'history' || ui.tab === 'fav')) {
      ui.collCountEl.textContent = list.length
        ? (ui.tab === 'history' ? '最近 ' + list.length + ' 首' : '已收藏 ' + list.length + ' 首')
        : '';
    }
    if (!list.length) {
      if (ui.tab === 'local') {
        listEl.innerHTML = `<div class="mu-state">还没有本地歌曲
          <div class="mu-empty-add"><button class="mu-btn primary" id="mu-empty-pick">＋ 选择电脑里的音乐</button></div>
          <div style="margin-top:10px;font-size:11.5px">支持 MP3 / FLAC / M4A / WAV / OGG，仅在本机播放，不会上传。</div>
        </div>`;
        const b = listEl.querySelector('#mu-empty-pick');
        if (b) b.onclick = () => ui.fileEl.click();
      } else if (ui.tab === 'history') {
        listEl.innerHTML = `<div class="mu-state">还没有播放记录
          <div style="margin-top:8px;font-size:11.5px;opacity:.75">在在线曲库、iTunes 或本地音乐里点过的歌，会自动出现在这里。</div></div>`;
      } else if (ui.tab === 'fav') {
        listEl.innerHTML = `<div class="mu-state">还没有收藏的音乐
          <div style="margin-top:8px;font-size:11.5px;opacity:.75">点歌曲行右侧的爱心，喜欢的歌会集中保存在这里。</div></div>`;
      } else if (ui.source === 'jamendo' && !jamendoId()) {
        listEl.innerHTML = jamendoGateHTML();
      } else if (ui.source === 'itunes') {
        listEl.innerHTML = ui.query
          ? '<div class="mu-state">没有找到可试听的曲目，换个歌名或歌手试试。</div>'
          : `<div class="mu-state">输入歌名或歌手，搜索约 30 秒合法试听片段
               <div style="margin-top:8px;font-size:11.5px;opacity:.75">完整歌曲请在汽水音乐 / 抖音等平台收听，点右侧「全网」可直接跳转搜索。</div>
             </div>`;
      } else {
        listEl.innerHTML = '<div class="mu-state">没有找到相关曲目，换个关键词试试。</div>';
      }
      return;
    }

    listEl.innerHTML = list.map((tr, i) => {
      const isCur = MU.cur && MU.cur.key === tr.key;
      const icon = isCur && MU.playing ? ICONS.pause : ICONS.play;
      const dl = (!tr.local && tr.downloadable)
        ? `<button class="mu-act dl" data-act="dl" data-i="${i}" title="下载（艺人开放）">⬇</button>` : '';
      const srcBtn = tr.local ? '' : `<button class="mu-act src" data-act="src" data-i="${i}" title="去 抖音 / 汽水 / 快手 / B站搜索">全网</button>`;
      const faved = isFav(tr.key);
      const favBtn = `<button class="mu-act fav ${faved ? 'on' : ''}" data-act="fav" data-i="${i}" title="${faved ? '取消收藏' : '收藏到我的喜欢'}">${faved ? ICONS.heartFill : ICONS.heart}</button>`;
      return `
      <div class="mu-row ${isCur ? 'playing' : ''}" data-i="${i}">
        <div class="mu-cover">${tr.art ? `<img src="${esc(tr.art)}" alt="" loading="lazy">` : '♪'}</div>
        <div class="mu-meta">
          <b>${esc(tr.title)}</b>
          <span>${esc(tr.artist)}${tr.local ? (tr.src ? ' · 本地' : ' · 本地文件需重新添加') : tr.preview ? ' · 30秒试听' : tr.ccUrl ? ` · <a class="mu-cc" data-act="cc" data-i="${i}" title="查看 Creative Commons 授权协议">CC 授权</a>` : ''}</span>
        </div>
        <div class="mu-dur">${tr.duration ? fmtTime(tr.duration) : '—'}</div>
        <div class="mu-acts">
          ${favBtn}
          ${srcBtn}
          ${dl}
          <button class="mu-act" data-act="play" data-i="${i}" title="播放/暂停">${icon}</button>
        </div>
      </div>`;
    }).join('');
    if (ui.tab === 'online' && ui.source === 'jamendo') {
      listEl.innerHTML += `<div class="mu-jm-credit">音乐来自
        <a data-act="jm-home" title="打开 Jamendo 官网">Jamendo</a>
        · Creative Commons 授权，点歌曲旁的「CC 授权」查看具体协议</div>`;
    }
  }

  function render(host) {
    ensureStyle();

    const ui = {
      tab: 'online',
      source: 'audius',
      loading: true,
      query: '',
      listEl: null, pEl: null, pCover: null, pTitle: null, pArtist: null,
      playBtn: null, mvBtn: null, seekEl: null, volEl: null, curEl: null, totalEl: null,
      fileEl: null,
      rows: null,
      collCountEl: null,
    };
    MU.ui = ui;

    host.innerHTML = `
      <div class="mu-wrap">
        <div class="mu-head">
          <div>
            <div class="mu-title">音乐</div>
            <div class="mu-sub">Audius · Jamendo 完整曲库 · iTunes 试听 · 本地播放 · 最近与收藏 · 全网搜索</div>
          </div>
        </div>

        <div class="mu-tools">
          <div class="mu-seg" id="mu-seg">
            <span class="mu-thumb"></span>
            <button data-tab="online" class="on" title="在线曲库">在线</button>
            <button data-tab="local" title="本地音乐">本地</button>
            <button data-tab="history" title="最近播放">最近</button>
            <button data-tab="fav" title="我的喜欢">喜欢</button>
          </div>
          <div id="mu-online-tools" style="flex:1 1 340px;display:flex;justify-content:flex-end;align-items:center;gap:10px;min-width:0;flex-wrap:wrap">
            <div class="seg-group" id="mu-src-seg" style="flex:0 0 auto">
              <button class="seg active" data-src="audius" type="button">Audius</button>
              <button class="seg" data-src="jamendo" type="button">Jamendo</button>
              <button class="seg" data-src="itunes" type="button">iTunes 试听</button>
            </div>
            <div class="mu-search">
              <input id="mu-q" type="text" placeholder="搜索曲名 / 艺人（Audius）" autocomplete="off">
            </div>
            <button class="mu-btn" id="mu-reload">热门</button>
          </div>
          <div id="mu-local-tools" hidden style="flex:1;display:flex;justify-content:flex-end;gap:10px">
            <button class="mu-btn primary" id="mu-pick">＋ 添加本地歌曲</button>
            <input type="file" id="mu-file" accept="audio/*,.mp3,.flac,.m4a,.wav,.ogg,.aac" multiple hidden>
          </div>
          <div id="mu-coll-tools" hidden style="flex:1;display:flex;justify-content:flex-end;align-items:center;gap:12px">
            <span class="mu-coll-count" id="mu-coll-count"></span>
            <button class="mu-btn" id="mu-clear-coll">清空</button>
          </div>
        </div>

        <div class="mu-card">
          <div class="mu-list" id="mu-list">
            <div class="mu-state">正在加载热门音乐…</div>
          </div>
        </div>

        <div class="mu-player mu-noplay" id="mu-player">
          <div class="mu-pinfo">
            <div class="mu-cover" id="mu-p-cover">♪</div>
            <div style="min-width:0">
              <b id="mu-p-title">还没有播放</b>
              <span id="mu-p-artist">从列表里选一首歌</span>
            </div>
          </div>
          <div class="mu-pcenter">
            <div class="mu-controls">
              <button class="mu-ctl" id="mu-prev" title="上一首">${ICONS.prev}</button>
              <button class="mu-ctl play" id="mu-play" title="播放/暂停">${ICONS.play}</button>
              <button class="mu-ctl" id="mu-next" title="下一首">${ICONS.next}</button>
              <button class="mu-ctl src" id="mu-src" title="去 抖音 / 汽水 / 快手 / B站搜索" disabled>全网</button>
            </div>
            <div class="mu-seek">
              <span id="mu-cur">0:00</span>
              <input type="range" class="mu-range" id="mu-seek" min="0" max="1000" value="0" step="1">
              <span id="mu-total">0:00</span>
            </div>
          </div>
          <div class="mu-vol">
            <span style="font-size:13px">🔊</span>
            <input type="range" class="mu-range" id="mu-vol" min="0" max="100" value="80">
          </div>
        </div>
      </div>`;

    ui.listEl = host.querySelector('#mu-list');
    const qEl = host.querySelector('#mu-q');
    const segEl = host.querySelector('#mu-seg');
    const onlineTools = host.querySelector('#mu-online-tools');
    const localTools = host.querySelector('#mu-local-tools');
    ui.fileEl = host.querySelector('#mu-file');
    const pickBtn = host.querySelector('#mu-pick');
    const reloadBtn = host.querySelector('#mu-reload');
    const collTools = host.querySelector('#mu-coll-tools');
    const clearCollBtn = host.querySelector('#mu-clear-coll');
    ui.collCountEl = host.querySelector('#mu-coll-count');

    ui.pEl = host.querySelector('#mu-player');
    ui.pCover = host.querySelector('#mu-p-cover');
    ui.pTitle = host.querySelector('#mu-p-title');
    ui.pArtist = host.querySelector('#mu-p-artist');
    ui.playBtn = host.querySelector('#mu-play');
    ui.mvBtn = host.querySelector('#mu-src');
    const prevBtn = host.querySelector('#mu-prev');
    const nextBtn = host.querySelector('#mu-next');
    ui.seekEl = host.querySelector('#mu-seek');
    ui.volEl = host.querySelector('#mu-vol');
    ui.curEl = host.querySelector('#mu-cur');
    ui.totalEl = host.querySelector('#mu-total');

    /* ---------- 滑块 ---------- */
    function moveThumb(animate) {
      const thumb = segEl.querySelector('.mu-thumb');
      const on = segEl.querySelector('button.on');
      if (!thumb || !on) return;
      if (!animate) thumb.style.transition = 'none';
      thumb.style.width = on.offsetWidth + 'px';
      thumb.style.transform = 'translateX(' + on.offsetLeft + 'px)';
      if (!animate) { void thumb.offsetWidth; thumb.style.transition = ''; }
    }
    requestAnimationFrame(() => {
      moveThumb(false);
      requestAnimationFrame(() => segEl.classList.add('ready'));
    });
    window.addEventListener('resize', function onR() {
      if (!document.body.contains(segEl)) { window.removeEventListener('resize', onR); return; }
      moveThumb(false);
    });

    /* ---------- 列表交互 ---------- */
    ui.listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      const row = e.target.closest('.mu-row[data-i]');
      const i = btn ? +btn.dataset.i : (row ? +row.dataset.i : -1);
      const act = btn ? btn.dataset.act : '';
      // Jamendo Key 引导卡上的按钮没有行号，必须在下面的 i 校验之前处理
      if (act === 'jm-save') {
        const inp = ui.listEl.querySelector('#mu-jm-key');
        const v = (inp && inp.value || '').trim();
        if (!v) { if (inp) inp.focus(); return; }
        setJamendoId(v);
        loadTrending();
        return;
      }
      if (act === 'jm-apply') {
        if (window.api && typeof window.api.browserOpen === 'function') window.api.browserOpen(JAMENDO_APPLY_URL);
        return;
      }
      if (act === 'jm-home') {
        if (window.api && typeof window.api.browserOpen === 'function') window.api.browserOpen('https://www.jamendo.com/');
        return;
      }
      if (act === 'jm-edit') {
        setJamendoId('');
        ui.loading = false; ui.query = ''; ui.rows = []; MU.onlineList = [];
        paintRows();
        return;
      }
      const list = ui.rows || MU.queue;
      if (i < 0 || !list[i]) return;
      const tr = list[i];
      if (btn && btn.dataset.act === 'fav') { e.stopPropagation(); toggleFav(tr); return; }
      if (btn && btn.dataset.act === 'dl') { e.stopPropagation(); downloadTrack(tr); return; }
      if (btn && btn.dataset.act === 'src') { e.stopPropagation(); openSourceMenu(btn, tr); return; }
      if (btn && btn.dataset.act === 'cc') {
        e.stopPropagation();
        if (tr.ccUrl && window.api && typeof window.api.browserOpen === 'function') window.api.browserOpen(tr.ccUrl);
        return;
      }
      if (tr.local && !tr.src) {
        if (ui.pArtist) ui.pArtist.textContent = '本地文件需重新添加后才能播放：' + tr.title;
        return;
      }
      if (MU.cur && MU.cur.key === tr.key) toggle();
      else {
        // 从最近/喜欢/本地等列表点歌时，把播放队列切到当前列表
        if (MU.queue !== list) setQueue(list, false);
        playTrack(tr);
      }
    });

    ui.listEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target && e.target.id === 'mu-jm-key') {
        e.preventDefault();
        const save = ui.listEl.querySelector('[data-act="jm-save"]');
        if (save) save.click();
      }
    });

    /* ---------- 数据加载 ---------- */
    async function loadTrending() {
      ui.tab = 'online';
      ui.loading = true; ui.query = ''; qEl.value = '';
      if (ui.source === 'jamendo' && !jamendoId()) {
        ui.loading = false; ui.rows = []; MU.onlineList = [];
        paintRows();
        return;
      }
      paintRows();
      try {
        const tracks = ui.source === 'jamendo' ? await fetchJamendoTrending() : await fetchTrending();
        MU.onlineList = tracks;
        if (MU.ui !== ui) return;      // 已经离开页面
        ui.loading = false;
        if (ui.tab === 'online') { ui.rows = tracks; setQueue(tracks); }
      } catch (err) {
        if (MU.ui !== ui) return;
        ui.loading = false;
        if (ui.tab !== 'online') { syncMini(); return; }
        const keyBad = err && err.message === 'KEY_INVALID';
        const msg = keyBad ? 'Jamendo Client ID 无效或未授权，请重新填写。' : (err.message || '网络错误');
        ui.listEl.innerHTML = `<div class="mu-state" style="max-width:440px;margin:8px auto;padding:24px 26px;border-radius:22px;background:rgba(9,13,22,.58);border:1px solid rgba(255,255,255,.13);-webkit-backdrop-filter:blur(26px) saturate(165%);backdrop-filter:blur(26px) saturate(165%);box-shadow:0 24px 60px -28px rgba(0,0,0,.75);color:rgba(255,255,255,.92)">${keyBad ? 'Key 校验失败' : '在线曲库暂时连不上'}（${esc(msg)}）
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
            <button class="mu-btn primary" id="mu-retry">重试</button>
            ${keyBad ? '<button class="mu-btn" data-act="jm-edit" type="button">重新填写 Key</button>' : ''}
          </div></div>`;
        const rb = ui.listEl.querySelector('#mu-retry');
        if (rb) rb.onclick = loadTrending;
        syncMini();
      }
    }

    async function doSearch(q) {
      const query = (q || '').trim();
      if (!query) {
        if (ui.source === 'itunes') {
          ui.query = '';
          ui.loading = false;
          MU.onlineList = [];
          ui.rows = [];
          paintRows();
          return;
        }
        loadTrending();
        return;
      }
      if (ui.source === 'jamendo' && !jamendoId()) {
        ui.query = query;
        ui.loading = false; ui.rows = [];
        paintRows();
        return;
      }
      ui.loading = true; ui.query = query;
      paintRows();
      try {
        const tracks = ui.source === 'itunes'
          ? await searchITunes(ui.query)
          : ui.source === 'jamendo'
            ? await searchJamendo(ui.query)
            : await searchOnline(ui.query);
        MU.onlineList = tracks;
        if (MU.ui !== ui) return;
        ui.loading = false;
        if (ui.tab === 'online') { ui.rows = tracks; setQueue(tracks); }
      } catch (err) {
        if (MU.ui !== ui) return;
        ui.loading = false;
        if (ui.tab !== 'online') { syncMini(); return; }
        const keyBad = err && err.message === 'KEY_INVALID';
        const msg = keyBad ? 'Client ID 无效，请重新填写' : (err.message || '网络错误');
        ui.listEl.innerHTML = `<div class="mu-state" style="max-width:440px;margin:8px auto;padding:24px 26px;border-radius:22px;background:rgba(9,13,22,.58);border:1px solid rgba(255,255,255,.13);-webkit-backdrop-filter:blur(26px) saturate(165%);backdrop-filter:blur(26px) saturate(165%);box-shadow:0 24px 60px -28px rgba(0,0,0,.75);color:rgba(255,255,255,.92)">搜索失败：${esc(msg)}
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
            <button class="mu-btn primary" id="mu-retry">重试</button>
            ${keyBad ? '<button class="mu-btn" data-act="jm-edit" type="button">重新填写 Key</button>' : ''}
          </div></div>`;
        const rb = ui.listEl.querySelector('#mu-retry');
        if (rb) rb.onclick = () => doSearch(ui.query);
        syncMini();
      }
    }

    let searchTimer = null;
    qEl.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const v = qEl.value;
      searchTimer = setTimeout(() => doSearch(v), 420);
    });
    reloadBtn.onclick = loadTrending;

    /* ---------- 在线来源切换：Audius 完整曲库 / iTunes 试听 ---------- */
    const srcSeg = host.querySelector('#mu-src-seg');
    function applySourceUI() {
      qEl.placeholder = ui.source === 'itunes'
        ? '搜索歌名 / 歌手（约 30 秒试听）'
        : ui.source === 'jamendo'
          ? '搜索 Jamendo 独立音乐（Creative Commons）'
          : '搜索曲名 / 艺人（Audius）';
      reloadBtn.hidden = ui.source === 'itunes';
    }
    if (srcSeg) {
      srcSeg.addEventListener('click', (e) => {
        const b = e.target.closest('[data-src]');
        if (!b) return;
        const s = b.dataset.src;
        if (s === ui.source) return;
        ui.source = s;
        srcSeg.querySelectorAll('.seg').forEach((x) => x.classList.toggle('active', x === b));
        applySourceUI();
        qEl.value = '';
        clearTimeout(searchTimer);
        ui.query = '';
        MU.onlineList = [];
        if (s === 'itunes') {
          ui.loading = false;
          ui.rows = [];
          paintRows();
        } else if (s === 'jamendo' && !jamendoId()) {
          ui.loading = false;
          ui.rows = [];
          paintRows();
        } else {
          loadTrending();
        }
      });
    }
    applySourceUI();

    /* ---------- tab ---------- */
    let clearArmed = false;
    let clearTimer = 0;
    function resetClearArm() {
      clearArmed = false;
      clearTimeout(clearTimer);
      if (clearCollBtn) clearCollBtn.textContent = '清空';
    }
    function switchTab(tab) {
      if (tab === ui.tab) return;
      ui.tab = tab;
      ui.loading = false;
      resetClearArm();
      segEl.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
      moveThumb(true);
      onlineTools.hidden = tab !== 'online';
      localTools.hidden = tab !== 'local';
      collTools.hidden = tab !== 'history' && tab !== 'fav';
      if (tab === 'online') {
        if (MU.onlineList.length) { ui.rows = MU.onlineList; paintRows(); }
        else loadTrending();
      } else if (tab === 'local') {
        ui.rows = MU.localTracks;
        paintRows();
      } else if (tab === 'history') {
        ui.rows = MU.history;
        paintRows();
      } else {
        ui.rows = MU.favs;
        paintRows();
      }
    }
    segEl.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (b) switchTab(b.dataset.tab);
    });

    clearCollBtn.addEventListener('click', () => {
      const tab = ui.tab;
      if (tab !== 'history' && tab !== 'fav') return;
      if (!clearArmed) {
        clearArmed = true;
        clearCollBtn.textContent = '再点一次确认';
        clearTimer = setTimeout(resetClearArm, 2600);
        return;
      }
      resetClearArm();
      if (tab === 'history') {
        MU.history = [];
        writeStore(LS_HIST, []);
        ui.rows = MU.history;
      } else {
        MU.favs = [];
        writeStore(LS_FAV, []);
        ui.rows = MU.favs;
      }
      paintRows();
    });

    /* ---------- 本地文件 ---------- */
    pickBtn.onclick = () => ui.fileEl.click();
    ui.fileEl.addEventListener('change', () => {
      const files = Array.from(ui.fileEl.files || []).filter((f) =>
        f.type.startsWith('audio/') || /\.(mp3|flac|m4a|wav|ogg|aac|opus)$/i.test(f.name));
      if (!files.length) return;
      MU.localUrls.forEach((u) => URL.revokeObjectURL(u));
      MU.localUrls = [];
      const tracks = files.map((f, i) => {
        const url = URL.createObjectURL(f);
        MU.localUrls.push(url);
        return {
          key: 'local-' + Date.now() + '-' + i,
          title: f.name.replace(/\.[^.]+$/, ''),
          artist: '本地文件',
          duration: 0,
          art: '',
          src: url,
          local: true,
        };
      });
      ui.tab = 'local';
      ui.loading = false;
      MU.localTracks = tracks;
      ui.rows = tracks;
      segEl.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === 'local'));
      moveThumb(true);
      onlineTools.hidden = true; localTools.hidden = false; collTools.hidden = true;
      setQueue(tracks);
      ui.fileEl.value = '';
    });

    /* ---------- 播放器控件 ---------- */
    ui.playBtn.onclick = toggle;
    nextBtn.onclick = next;
    prevBtn.onclick = prev;
    ui.mvBtn.onclick = (e) => { e.stopPropagation(); openSourceMenu(ui.mvBtn, MU.cur); };

    ui.volEl.value = String(Math.round(MU.volume * 100));
    ui.volEl.style.setProperty('--p', ui.volEl.value + '%');
    ui.volEl.addEventListener('input', () => {
      MU.volume = Number(ui.volEl.value) / 100;
      if (MU.audio) MU.audio.volume = MU.volume;
      ui.volEl.style.setProperty('--p', ui.volEl.value + '%');
    });

    ui.seekEl.addEventListener('pointerdown', () => { MU.seekDrag = true; });
    ui.seekEl.addEventListener('input', () => {
      const p = Number(ui.seekEl.value) / 1000;
      ui.seekEl.style.setProperty('--p', (p * 100) + '%');
      if (MU.audio && MU.audio.duration) ui.curEl.textContent = fmtTime(p * MU.audio.duration);
    });
    ui.seekEl.addEventListener('change', () => {
      const p = Number(ui.seekEl.value) / 1000;
      if (MU.audio && MU.audio.duration) MU.audio.currentTime = p * MU.audio.duration;
      MU.seekDrag = false;
    });

    // 先把已存在的播放状态画到页面上（从别的页面回来时接着放）
    if (MU.cur && MU.audio && MU.audio.duration) ui.totalEl.textContent = fmtTime(MU.audio.duration);
    syncAll(true);

    loadTrending();
  }

  /* 页面挂载：记录 UI，隐藏迷你条；离开时保留播放，交给迷你条 */
  function mount(host) {
    render(host);
    const ui = MU.ui;
    const mo = new MutationObserver(() => {
      if (!document.body.contains(host)) {
        mo.disconnect();
        if (MU.ui === ui) MU.ui = null;
        syncMini();
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  if (typeof window.registerFeatPage === 'function') {
    window.registerFeatPage(PAGE, mount);
  }
})();
