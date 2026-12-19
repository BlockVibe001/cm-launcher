/* CM 浏览器（Electron 版）：书签栏 + 单标签浏览 + 地址栏/前后退/窗口控制。
 * 由 browser.html 引入；主进程通过 window.api 桥接。
 */
(() => {
  const api = window.api;
  if (!api) return;

  const $ = (id) => document.getElementById(id);
  const HOME_URL = 'https://www.mcmod.cn/';
  const MODE_LABEL = { auto: '下载：自动进实例', ask: '下载：每次问我', queue: '下载：只存下载目录' };

  const state = { marks: [], mode: 'auto', current: null };

  let toastTimer = null;
  function toast(message) {
    const el = $('bw-toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
  }

  function normalize(raw) {
    const s = String(raw || '').trim();
    if (!s) return HOME_URL;
    if (/^https?:\/\//i.test(s)) return s;
    if (/^[\w-]+(\.[\w-]+)+(\/|:|$)/.test(s)) return `https://${s}`;
    return `https://www.bing.com/search?q=${encodeURIComponent(s)}`;
  }

  /* ---------- 视图：单标签 webview ----------
   * 这里不能用 iframe：跨域页面下父窗口读不到 location、也调不动 history，
   * 地址栏会停在旧地址、后退按钮形同虚设。
   * 导航状态统一由主进程的 webContents.navigationHistory 提供
   * （Electron 33 里 webview 元素自带的 canGoBack/goBack 已不可靠）。
   */
  let view = null;

  function ensureView() {
    if (view && view.isConnected) return view;
    view = document.createElement('webview');
    view.className = 'bw-view';
    // 分区与主进程 will-attach-webview 保持一致：登录态可留住、网页下载能被接管
    view.setAttribute('partition', 'persist:cmbrowser');
    // 允许 window.open 走到主进程的 setWindowOpenHandler（那里会 deny 并改在当前标签打开）；
    // 不开 allowpopups 时部分版本会静默吞掉点击，玩家点链接没反应
    view.setAttribute('allowpopups', '');
    $('bw-views').innerHTML = '';
    $('bw-views').appendChild(view);
    view.addEventListener('dom-ready', () => { api.state().then(applyState).catch(() => {}); });
    return view;
  }

  /** 主进程推来的导航状态：地址栏、前后退、加载中、标题 */
  function applyState(st) {
    if (!st) return;
    if (st.url) {
      state.current = st.url;
      if (document.activeElement !== $('bw-url')) $('bw-url').value = st.url;
    }
    state.loading = !!st.loading;
    state.title = st.title || '';
    $('bw-back').disabled = !st.canBack;
    $('bw-fwd').disabled = !st.canForward;
    $('bw-reload').textContent = state.loading ? '×' : '⟳';
    $('bw-reload').title = state.loading ? '停止加载' : '刷新';
    updateStar();
    renderTabs();
  }

  function load(url) {
    const u = normalize(url);
    state.current = u;
    const v = ensureView();
    $('bw-url').value = u;
    if (v.getAttribute('src') === u) api.reload().catch(() => {});
    else v.setAttribute('src', u);
    renderTabs();
  }

  async function back() {
    if (!(await api.back().catch(() => false))) toast('没有上一页');
  }
  async function fwd() {
    if (!(await api.forward().catch(() => false))) toast('没有下一页');
  }
  function reload() {
    if (state.loading) api.stop().catch(() => {});
    else api.reload().catch(() => {});
  }

  /* ---------- 标签栏 ---------- */
  function renderTabs() {
    const box = $('bw-tabs');
    box.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'bw-tab on';
    const label = document.createElement('span');
    label.className = 'bw-tab-t';
    const title = state.title || '';
    label.textContent = (title || (state.current ? state.current.replace(/^https?:\/\//, '') : '网页')).slice(0, 40);
    label.title = state.current || '';
    el.appendChild(label);
    box.appendChild(el);
  }

  /* ---------- 收藏栏 ---------- */
  function renderMarks() {
    const box = $('bw-marks');
    box.innerHTML = '';
    for (const m of state.marks) {
      const b = document.createElement('button');
      b.className = 'bw-mark';
      b.type = 'button';
      b.textContent = m.name || m.url;
      b.title = m.url;
      b.onclick = () => load(m.url);
      box.appendChild(b);
    }
    updateStar();
  }

  function updateStar() {
    const marked = !!state.current && state.marks.some((m) => m.url === state.current);
    $('bw-star').textContent = marked ? '★' : '☆';
    $('bw-star').title = marked ? '取消收藏当前页' : '收藏当前页';
  }

  async function toggleStar() {
    if (!state.current || !/^https?:/i.test(state.current)) return;
    const hit = state.marks.findIndex((m) => m.url === state.current);
    if (hit >= 0) state.marks.splice(hit, 1);
    else state.marks.push({ name: (state.current.replace(/^https?:\/\//, '').slice(0, 20)) || '书签', url: state.current });
    try {
      await api.setBookmarks(state.marks);
      renderMarks();
      toast(hit >= 0 ? '已取消收藏' : '已收藏到书签栏');
    } catch (e) {
      toast('收藏失败：' + e.message);
    }
  }

  /* ---------- 外观同步 ---------- */
  function applyLook(info) {
    const t = info.theme || 'dark';
    const mode = t === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : t;
    document.body.setAttribute('data-mode', mode);
    document.body.setAttribute('data-accent', info.accent || 'nebula');
    const g = Number((info.ui || {}).glassLevel);
    document.body.style.setProperty('--g', String(Number.isFinite(g) ? g / 100 : 0.55));
    document.body.setAttribute('data-material', (info.ui || {}).glassMaterial || 'custom');
  }

  /* ---------- 启动 ---------- */
  async function init() {
    // 窗口控制（无边框）
    $('bw-min').onclick = () => api.minimize();
    $('bw-max').onclick = () => api.toggleMaximize();
    $('bw-close').onclick = () => api.close();

    let info = {};
    try {
      info = await api.info();
      state.marks = info.bookmarks || [];
      state.mode = info.downloadMode || 'auto';
      applyLook(info);
    } catch (e) { /* 书签取不到就用空 */ }

    const sel = $('bw-mode');
    for (const m of (info.modes || ['auto', 'ask', 'queue'])) {
      const o = document.createElement('option');
      o.value = m;
      o.textContent = MODE_LABEL[m] || m;
      sel.appendChild(o);
    }
    sel.value = state.mode;
    sel.onchange = () => {
      state.mode = sel.value;
      api.setDownloadMode(state.mode).catch(() => {});
    };

    $('bw-new').onclick = () => load(HOME_URL);
    $('bw-back').onclick = back;
    $('bw-fwd').onclick = fwd;
    $('bw-reload').onclick = reload;
    $('bw-home').onclick = () => load(HOME_URL);
    $('bw-star').onclick = () => toggleStar();
    $('bw-dir').onclick = () => toast('下载目录在启动器「设置 → 下载」中查看');
    $('bw-url').onkeydown = (e) => { if (e.key === 'Enter') { load(e.target.value); e.target.blur(); } };

    renderMarks();

    // 主进程推过来的导航事件
    api.onNavigate((url) => { if (url) load(url); });
    api.onNewTab((url) => { if (url) load(url); });
    api.onState(applyState);

    load(info.url || HOME_URL);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
