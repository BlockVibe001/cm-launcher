/* ============================================================
 * legacy-pe.js — 远古 PE（0.x）资源索引
 * 只做：元数据、筛选、原站跳转、GitHub 归档加入应用内下载队列；IA / 外部站打开原页面。
 * 不镜像文件，不自动安装，不自动执行 ModPE 脚本。
 * ============================================================ */
(function () {
  'use strict';

  const CORE = window.LegacyPeCore;
  if (!CORE) {
    window.renderLegacyPeCenter = function (_inst, box) {
      if (box) box.innerHTML = '<div class="glass" style="padding:24px;text-align:center;color:var(--text-dim)">共享内核未加载：请确认 src/common/legacy-pe-core.js 已随安装包一起打包。</div>';
    };
    return;
  }
  const DATA = CORE.DATA;
  const TYPE_META = CORE.TYPE_META;
  const ERA_OPTIONS = CORE.ERA_OPTIONS;

  if (!document.getElementById('lgpe-style')) {
    const st = document.createElement('style');
    st.id = 'lgpe-style';
    st.textContent = `
      .lgpe-host { --lgpe-line: rgba(142,166,214,.16); }
      .lgpe-hero { display:flex; justify-content:space-between; gap:20px; align-items:flex-end; margin:6px 2px 16px; flex-wrap:wrap; }
      .lgpe-kicker { font-family: var(--mono, monospace); font-size:10px; letter-spacing:.16em; color:var(--text-dim); }
      .lgpe-hero h2 { margin:10px 0 6px; font-size:24px; letter-spacing:-.04em; }
      .lgpe-hero p { margin:0; max-width:680px; color:var(--text-dim); font-size:12px; line-height:1.7; }
      .lgpe-count { border:1px solid var(--lgpe-line); border-radius:999px; padding:10px 14px; color:var(--text-dim); font-size:11px; white-space:nowrap; }
      .lgpe-side { display:flex; flex-direction:column; align-items:flex-end; gap:8px; }
      .lgpe-count b { color:var(--text); font-size:16px; margin-right:4px; }
      .lgpe-warn { border:1px solid rgba(251,191,36,.22); background:rgba(251,191,36,.07); color:#f8d58a; border-radius:12px; padding:11px 14px; font-size:12px; line-height:1.65; margin-bottom:14px; }
      .lgpe-guide { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin-bottom:14px; }
      .lgpe-guide div { border:1px solid var(--lgpe-line); border-radius:11px; background:rgba(255,255,255,.03); padding:10px 12px; }
      .lgpe-guide b { display:block; font-size:11px; color:#cfe9ff; margin-bottom:4px; }
      .lgpe-guide span { display:block; color:var(--text-dim); font-size:10px; line-height:1.55; }
      .lgpe-toolbar { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-bottom:12px; }
      .lgpe-toolbar .input { min-width:220px; flex:1; }
      .lgpe-toolbar select { height:36px; border:1px solid var(--lgpe-line); border-radius:10px; background:var(--surface,rgba(255,255,255,.05)); color:var(--text); padding:0 10px; outline:none; }
      .lgpe-tabs { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:14px; }
      .lgpe-tab { border:1px solid var(--lgpe-line); background:rgba(255,255,255,.035); color:var(--text-dim); border-radius:999px; padding:8px 12px; cursor:pointer; font-size:11px; }
      .lgpe-tab.active { color:#dff4ff; background:rgba(100,200,255,.14); border-color:rgba(100,200,255,.3); }
      .lgpe-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:10px; }
      .lgpe-card { display:flex; gap:12px; align-items:flex-start; padding:15px; border:1px solid var(--lgpe-line); border-radius:14px; background:rgba(255,255,255,.045); }
      .lgpe-ico { width:34px; height:34px; border-radius:10px; display:grid; place-items:center; background:rgba(126,231,255,.1); font-size:18px; flex:none; }
      .lgpe-main { min-width:0; flex:1; }
      .lgpe-title { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
      .lgpe-name { font-weight:600; font-size:13px; }
      .lgpe-badge { font-size:9px; color:#a9dfff; border:1px solid rgba(126,231,255,.2); background:rgba(126,231,255,.07); padding:2px 7px; border-radius:999px; }
      .lgpe-archived { font-size:9px; color:#f8d58a; }
      .lgpe-desc { color:var(--text-dim); font-size:11px; line-height:1.65; margin:8px 0; }
      .lgpe-meta { display:flex; gap:8px; flex-wrap:wrap; color:var(--text-dim); font-size:10px; }
      .lgpe-meta span { border:1px solid var(--lgpe-line); border-radius:999px; padding:3px 7px; }
      .lgpe-risk { margin-top:9px; font-size:10px; line-height:1.5; color:#f8d58a; }
      .lgpe-actions { display:flex; flex-direction:column; gap:7px; flex:none; }
      .lgpe-actions .btn { height:30px; font-size:11px; white-space:nowrap; }
      .lgpe-empty { padding:36px 18px; text-align:center; color:var(--text-dim); font-size:12px; border:1px dashed var(--lgpe-line); border-radius:14px; }
      @media(max-width:700px){ .lgpe-grid{grid-template-columns:1fr} .lgpe-card{flex-wrap:wrap} .lgpe-actions{flex-direction:row} .lgpe-actions .btn{flex:1} .lgpe-guide{grid-template-columns:1fr} }
    `;
    document.head.appendChild(st);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  }

  const repoUrl = CORE.sourceUrl;
  const sourceLabel = CORE.sourceLabel;
  const actionLabel = CORE.actionLabel;

  async function addToQueue(action, btn) {
    if (!window.api || typeof api.downloadsAdd !== 'function') {
      api.openUrl(action.url);
      return;
    }
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '加入中…';
    try {
      await api.downloadsAdd({
        url: action.url,
        name: action.name,
        kind: action.kind,
      });
      btn.textContent = '已加入队列';
    } catch (e) {
      btn.textContent = '加入失败';
      btn.disabled = false;
      setTimeout(() => { if (btn.isConnected) btn.textContent = original; }, 3000);
      return;
    }
    setTimeout(() => {
      if (!btn.isConnected) return;
      btn.disabled = false;
      btn.textContent = original;
    }, 3000);
  }

  function riskText(item) {
    if (item.risk === 'high') return '⚠ 需 BlockLauncher；只从原仓库下载，先隔离测试。';
    return '⚠ 来源未审计；下载后自行检查。';
  }

  function render(inst, box) {
    // 不能改 box.id：这个 box 是资源中心的 #center-body，
    // 一旦改成 lgpe，切回 Java/基岩时 app.js 就再也找不到内容容器，界面会卡死在远古 PE。
    box.classList.add('lgpe-host');
    const state = { q: '', type: 'all', era: 'all' };
    box.innerHTML = `
      <div class="lgpe-hero">
        <div>
          <div class="lgpe-kicker">LEGACY PE · 0.x ARCHIVE INDEX</div>
          <h2>远古 PE 资源区</h2>
          <p>先做索引，不做镜像：这里只展示原仓库、归档页、原作者和许可状态。GitHub 归档会加入应用内下载队列；IA / MediaFire / 外部站会打开原页面；不自动装、不自动运行。</p>
        </div>
        <div class="lgpe-side">
          <div class="lgpe-count"><b>${DATA.length}</b>条样本</div>
          <button class="btn ghost sm" id="lgpe-open-dl">打开下载目录</button>
        </div>
      </div>
      <div class="lgpe-warn">来源已扩展为 GitHub、Internet Archive、MediaFire 和外部站；MCPEDL 暂未找到可验证 0.x 条目，先不硬塞。GitHub 归档走应用内下载队列，外部站只保证打开原页面，不保证直链。版本号按类型估算，未逐文件核对，下载前请先看原仓库 / 原页面的说明。Windows 端不能原生运行 ModPE，需搭配安卓模拟器 + BlockLauncher；地图、材质也未必兼容现代基岩版。</div>
      <div class="lgpe-guide">
        <div><b>地图 / 材质</b><span>GitHub 归档下载到默认下载目录；外部站先打开原页面，再自行保存。</span></div>
        <div><b>ModPE 脚本</b><span>Windows 端不能原生执行；走安卓模拟器 + BlockLauncher（0.10–0.16）。</span></div>
        <div><b>工具</b><span>地图转换 / 兼容补丁先读 README；不自动安装、不自动执行。</span></div>
      </div>
      <div class="lgpe-toolbar">
        <input class="input" id="lgpe-search" placeholder="搜索名称 / 作者 / 描述…">
        <select id="lgpe-era">${ERA_OPTIONS.map(([v, label]) => `<option value="${v}">${label}</option>`).join('')}</select>
      </div>
      <div class="lgpe-tabs">
        ${Object.entries(TYPE_META).map(([v, m]) => `<button class="lgpe-tab ${v === 'all' ? 'active' : ''}" data-lgpe-type="${v}">${m.icon} ${m.label}</button>`).join('')}
      </div>
      <div class="lgpe-grid" id="lgpe-grid"></div>
      <div class="lgpe-empty" id="lgpe-empty" style="display:none">没有匹配的条目。</div>
    `;

    const grid = box.querySelector('#lgpe-grid');
    const empty = box.querySelector('#lgpe-empty');
    const openDl = box.querySelector('#lgpe-open-dl');
    if (openDl) openDl.onclick = () => { if (api.downloadsOpenDir) api.downloadsOpenDir(); };
    const draw = () => {
      const list = CORE.filterItems(DATA, state);
      empty.style.display = list.length ? 'none' : '';
      grid.innerHTML = list.map((x) => `
        <div class="lgpe-card">
          <div class="lgpe-ico">${TYPE_META[x.type].icon}</div>
          <div class="lgpe-main">
            <div class="lgpe-title">
              <span class="lgpe-name">${escapeHtml(x.name)}</span>
              <span class="lgpe-badge">${TYPE_META[x.type].label}</span>
              ${x.archived ? '<span class="lgpe-archived">已归档</span>' : ''}
            </div>
            <div class="lgpe-desc">${escapeHtml(x.desc)}</div>
            <div class="lgpe-meta">
              <span>作者 ${escapeHtml(x.author)}</span>
              <span>${escapeHtml(x.license)}</span>
              <span>约 ${escapeHtml(x.era)}</span>
              <span>${escapeHtml(x.loader)}</span>
              <span>${escapeHtml(sourceLabel(x))}</span>
            </div>
            <div class="lgpe-risk">${riskText(x)}</div>
          </div>
          <div class="lgpe-actions">
            <button class="btn primary" data-act="download">${actionLabel(x)}</button>
            <button class="btn" data-act="open">原站</button>
          </div>
        </div>
      `).join('');
      grid.querySelectorAll('.lgpe-card').forEach((card, i) => {
        const item = list[i];
        const downloadBtn = card.querySelector('[data-act="download"]');
        downloadBtn.onclick = () => {
          const action = CORE.actionFor(item);
          if (action.type === 'download') addToQueue(action, downloadBtn);
          else api.openUrl(action.url);
        };
        card.querySelector('[data-act="open"]').onclick = () => api.openUrl(repoUrl(item));
      });
    };

    const tabs = box.querySelectorAll('[data-lgpe-type]');
    tabs.forEach((tab) => {
      tab.onclick = () => {
        tabs.forEach((x) => x.classList.remove('active'));
        tab.classList.add('active');
        state.type = tab.dataset.lgpeType;
        draw();
      };
    });
    box.querySelector('#lgpe-era').onchange = (e) => {
      state.era = e.target.value;
      draw();
    };
    box.querySelector('#lgpe-search').oninput = (e) => {
      state.q = e.target.value;
      draw();
    };
    draw();
  }

  window.renderLegacyPeCenter = render;
})();


