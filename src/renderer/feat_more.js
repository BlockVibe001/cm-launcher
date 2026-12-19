/* ============================================================
 * feat_more.js — 「更多」二级页 + 三级分类内容
 *
 * 侧边栏只留常用项，不常用的功能收进「更多」：
 *   侧边栏「更多」→ 二级分类列表 → 三级内容（不跳页）
 *
 * 三级内容直接复用 app.js 的页面渲染器（window.__pageRenderers），
 * 渲染器都只写传进来的容器，所以换分类时只换内层内容，页面本身不跳转。
 * 插件是一个三级分类，单独实现：搜索 / 添加 / 移除（停用）/ 删除（删目录）。
 * ============================================================ */
(function () {
  'use strict';

  const api = window.api;
  if (!api || typeof api.pluginsList !== 'function') return;

  /* ---------- 图标：和主菜单同一套线性风格（20×20 描边） ---------- */
  const ICONS = {
    versions: '<svg viewBox="0 0 20 20"><path d="M10 3.3 16.2 6.7v6.6L10 16.7 3.8 13.3V6.7Z"/><path d="M3.8 6.7 10 10.1l6.2-3.4"/><path d="M10 10.1v6.6"/></svg>',
    downloads: '<svg viewBox="0 0 20 20"><path d="M10 3.8v7"/><path d="M6.9 8 10 11.1 13.1 8"/><path d="M4.4 14.2v1.3h11.2v-1.3"/></svg>',
    account: '<svg viewBox="0 0 20 20"><circle cx="10" cy="7.3" r="2.7"/><path d="M4.9 16.2c.9-2.6 2.8-3.9 5.1-3.9s4.2 1.3 5.1 3.9"/></svg>',
    skins: '<svg viewBox="0 0 20 20"><path d="M7.3 4.1 4 6.2l1.4 2.6 1.7-.9v8h5.8v-8l1.7.9L16 6.2l-3.3-2.1L10 5.6Z"/></svg>',
    lab: '<svg viewBox="0 0 20 20"><path d="M8.1 3.7h3.8"/><path d="M8.9 3.7v3.4l-4 6.9c-.5.9.1 2 1.1 2h8c1 0 1.6-1.1 1.1-2l-4-6.9V3.7"/></svg>',
    plugins: '<svg viewBox="0 0 20 20"><path d="M4.7 4.7h3.4v1.1a1.4 1.4 0 1 0 2.8 0V4.7h3.4v3.4h-1.1a1.4 1.4 0 1 0 0 2.8h1.1v3.4H4.7Z"/></svg>',
    tools: '<svg viewBox="0 0 20 20"><path d="M11.9 4.3a3.3 3.3 0 0 0-4.3 4.3L4.1 12.1v3.2h3.2l3.5-3.5a3.3 3.3 0 0 0 4.3-4.3l-1.9 1.9-1.8-.5-.5-1.8Z"/></svg>',
    weather: '<svg viewBox="0 0 20 20"><circle cx="14.4" cy="5.4" r="1.7"/><path d="M14.4 2.5v.9M17.3 5.4h-.9M16.5 3.3l-.6.6"/><path d="M5.6 15.4h8.6a2.8 2.8 0 0 0 .5-5.56 3.6 3.6 0 0 0-6.9-.88A2.85 2.85 0 0 0 5.6 15.4Z"/></svg>',
    music: '<svg viewBox="0 0 20 20"><path d="M8 13.6V5.1l8-1.6v8.3"/><circle cx="5.8" cy="13.8" r="2.1"/><circle cx="13.8" cy="12" r="2.1"/></svg>',
  };

  /* ---------- 分类表 ---------- */
  const CATS = [
    { id: 'versions', name: '版本管理', desc: '安装、切换、修复游戏版本与加载器' },
    { id: 'downloads', name: '下载与日志', desc: '下载队列进度与运行日志实时查看' },
    { id: 'account', name: '账号中心', desc: '微软登录、外置登录与离线账号' },
    { id: 'skins', name: '皮肤中心', desc: '皮肤、披风与 3D 预览' },
    { id: 'lab', name: '星云实验室', desc: '内置小工具合集，不用跳浏览器' },
    { id: 'weather', name: '天气', desc: '今日汇总、逐小时与未来 7 日预报，免费数据源' },
    { id: 'music', name: '音乐', desc: '免费在线曲库、本地播放，仅下载艺人开放的曲目' },
    { id: 'plugins', name: '插件', desc: '搜索、添加、移除、删除，接插件市场' },
    { id: 'tools', name: '工具箱', desc: '文件、日志、性能等实用工具' },
  ];

  /* ---------- 小工具 ---------- */
  function ce(tag, cls, html) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (html != null) el.innerHTML = html;
    return el;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  function mToast(msg, bad) {
    let box = document.getElementById('m-toast');
    if (!box) {
      box = ce('div');
      box.id = 'm-toast';
      box.style.cssText = 'position:fixed;right:22px;bottom:22px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none';
      document.body.appendChild(box);
    }
    const item = ce('div', null, esc(msg));
    item.style.cssText = 'pointer-events:auto;max-width:340px;padding:10px 14px;border-radius:10px;font-size:12.5px;'
      + 'background:' + (bad ? 'rgba(255,90,90,.16)' : 'rgba(120,170,255,.16)')
      + ';border:1px solid ' + (bad ? 'rgba(255,120,120,.5)' : 'rgba(120,170,255,.45)')
      + ';color:var(--text);backdrop-filter:blur(12px)';
    box.appendChild(item);
    setTimeout(() => { try { item.remove(); } catch { /* ignore */ } }, 3200);
  }
  function mPrompt(title, value) {
    return new Promise((resolve) => {
      const mask = ce('div', 'modal-mask');
      mask.innerHTML = `<div class="modal"><div class="modal-title">${title}</div>`
        + `<input class="input" id="m-prompt-input" placeholder="">`
        + `<div class="modal-actions"><button class="btn ghost" id="m-prompt-cancel">取消</button>`
        + `<button class="btn primary" id="m-prompt-ok">确定</button></div></div>`;
      document.body.appendChild(mask);
      const input = mask.querySelector('#m-prompt-input');
      input.value = value || '';
      setTimeout(() => { input.focus(); input.select(); }, 30);
      let done = false;
      const fin = (v) => { if (done) return; done = true; mask.remove(); resolve(v); };
      mask.querySelector('#m-prompt-ok').onclick = () => fin(input.value.trim());
      mask.querySelector('#m-prompt-cancel').onclick = () => fin(null);
      mask.onclick = (e) => { if (e.target === mask) fin(null); };
      input.onkeydown = (e) => {
        if (e.key === 'Enter') fin(input.value.trim());
        if (e.key === 'Escape') fin(null);
      };
    });
  }

  /* ---------- 样式 ---------- */
  if (!document.getElementById('fx-more-style')) {
    const st = ce('style');
    st.id = 'fx-more-style';
    st.textContent = [
      '.m-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px;margin-top:16px}',
      '.m-card{display:flex;flex-direction:column;gap:6px;padding:16px;border-radius:14px;cursor:pointer;text-align:left;',
      '  background:rgba(255,255,255,.04);border:1px solid var(--border,rgba(255,255,255,.1));color:var(--text,#eef2f8);',
      '  transition:transform .12s ease,border-color .12s ease,background .12s ease}',
      '.m-card:hover{transform:translateY(-2px);border-color:rgba(120,160,255,.45);background:rgba(120,160,255,.1)}',
      '.m-ico{display:flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;',
      '  background:rgba(120,160,255,.12);color:#a9c4ff;font-size:21px;line-height:1.1}',
      '.m-ico svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.45;stroke-linecap:round;stroke-linejoin:round}',
      '.m-addbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:14px;padding:11px 14px;',
      '  border-radius:12px;background:rgba(255,255,255,.04);border:1px solid var(--border,rgba(255,255,255,.1))}',
      '.m-addbar .m-addinfo{font-size:12px;color:var(--text-dim,#9aa4b2)}',
      '.m-pickrow{display:flex;align-items:center;gap:10px;padding:9px 11px;border-radius:10px;cursor:pointer;',
      '  border:1px solid var(--border,rgba(255,255,255,.1));background:rgba(255,255,255,.03)}',
      '.m-pickrow+.m-pickrow{margin-top:7px}',
      '.m-pickrow.on{border-color:rgba(120,160,255,.6);background:rgba(120,160,255,.14)}',
      '.m-pickname{flex:1;font-size:13px}',
      '.m-pickstate{font-size:11px;color:var(--text-dim,#9aa4b2)}',
      '.m-pickrow.on .m-pickstate{color:#9dc3ff}',
      '.m-pickico{display:flex;align-items:center;justify-content:center;width:28px;height:28px;color:#a9c4ff}',
      '.m-pickico svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.45;stroke-linecap:round;stroke-linejoin:round}',
      '.m-name{font-size:13.5px;font-weight:600}',
      '.m-desc{font-size:11.5px;line-height:1.5;color:var(--text-dim,#9aa4b2)}',
      '.m-subbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px}',
      '.m-back{height:28px;padding:0 12px;border-radius:8px;font-size:12px;cursor:pointer;',
      '  background:rgba(255,255,255,.05);border:1px solid var(--border,rgba(255,255,255,.14));color:var(--text,#eef2f8)}',
      '.m-crumb{font-size:11.5px;color:var(--text-dim,#9aa4b2)}',
      '.m-toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:12px 0 14px}',
      '.m-toolbar input{flex:1;min-width:180px;height:32px;padding:0 11px;border-radius:9px;box-sizing:border-box;',
      '  background:var(--bg-0,#0b0e14);border:1px solid var(--border,rgba(255,255,255,.12));color:var(--text,#eef2f8);font-size:12.5px}',
      '.m-btn{height:32px;padding:0 13px;border-radius:9px;font-size:12.5px;cursor:pointer;',
      '  background:rgba(255,255,255,.05);border:1px solid var(--border,rgba(255,255,255,.14));color:var(--text,#eef2f8)}',
      '.m-btn.primary{background:rgba(120,160,255,.2);border-color:rgba(120,160,255,.55)}',
      '.m-btn.danger{background:rgba(255,110,110,.12);border-color:rgba(255,110,110,.4);color:#ffb3b3}',
      '.m-btn:disabled{opacity:.5;cursor:default}',
      '.m-plist{display:flex;flex-direction:column;gap:10px}',
      '.m-pcard{padding:14px;border-radius:12px;background:rgba(255,255,255,.04);border:1px solid var(--border,rgba(255,255,255,.08))}',
      '.m-phead{display:flex;align-items:center;gap:9px;flex-wrap:wrap}',
      '.m-phead b{font-size:13.5px}',
      '.m-ver{font-size:11px;color:var(--text-dim,#9aa4b2)}',
      '.m-state{font-size:11px;padding:2px 7px;border-radius:6px;background:rgba(255,255,255,.06);color:var(--text-dim,#9aa4b2)}',
      '.m-state.ok{background:rgba(90,220,150,.14);color:#7ee2ab}',
      '.m-state.bad{background:rgba(255,110,110,.14);color:#ff8f8f}',
      '.m-pdesc{font-size:12px;line-height:1.55;color:var(--text-dim,#9aa4b2);margin-top:6px}',
      '.m-pacts{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px}',
      '.m-empty{font-size:12px;color:var(--text-dim,#9aa4b2);padding:18px 0}',
      '.nav-pin{border:1px dashed rgba(120,160,255,.45);border-radius:10px;margin-top:2px}',
      '.nav-pin.fixed{border-style:solid;border-color:rgba(120,160,255,.26)}',
      '.nav-pin .nav-label{color:#a9c4ff;font-size:12.5px}',
    ].join('\n');
    document.head.appendChild(st);
  }

  /* ---------- 二级：分类列表 ---------- */
  function renderMore(page) {
    page.innerHTML = '';
    page.appendChild(ce('div', 'page-title', '更多功能'));
    page.appendChild(ce('div', 'page-sub',
      '侧边栏只留常用入口，其余功能都在这里。点分类进去，页面不会跳走；舍不得常点的可以「添加到菜单」，长按也能临时放进侧边栏。'));

    // 添加到菜单
    const bar = ce('div', 'm-addbar');
    const info = ce('div', 'm-addinfo',
      fixedPinned.length ? `已添加到菜单：${fixedPinned.length} 个` : '还没自定义菜单，把常用功能拉上去吧');
    const addBtn = ce('button', 'm-btn primary', '＋ 添加到菜单');
    addBtn.onclick = () => openPick();
    bar.appendChild(info);
    bar.appendChild(addBtn);
    page.appendChild(bar);

    const grid = ce('div', 'm-grid');
    CATS.forEach((c) => {
      const card = ce('button', 'm-card');
      card.type = 'button';
      card.dataset.cat = c.id;
      card.innerHTML = `<div class="m-ico">${ICONS[c.id] || ''}</div>`
        + `<div class="m-name">${esc(c.name)}</div>`
        + `<div class="m-desc">${esc(c.desc)}</div>`;
      card.onclick = () => openCat(c.id, page);
      bindLongPress(card, () => pinCat(c.id));
      grid.appendChild(card);
    });
    page.appendChild(grid);
  }

  /* ---------- 添加到菜单：勾选式，点「完成」生效 ---------- */
  function openPick() {
    const draft = new Set(fixedPinned);
    const mask = ce('div', 'modal-mask');
    const box = ce('div', 'modal');
    box.style.maxWidth = '430px';
    box.innerHTML = '<div class="modal-title">添加到菜单</div>'
      + '<div style="font-size:12px;line-height:1.6;color:var(--text-dim,#9aa4b2);margin:-2px 0 11px">'
      + '点一下选中，再点一下取消；选好点「完成」就出现在左侧菜单里。不想留了就在这里取消再点完成。</div>'
      + '<div id="m-pick-list"></div>'
      + '<div class="modal-actions"><button class="btn ghost" id="m-pick-cancel">取消</button>'
      + '<button class="btn primary" id="m-pick-ok">完成</button></div>';
    mask.appendChild(box);
    document.body.appendChild(mask);

    const list = box.querySelector('#m-pick-list');
    const paint = () => {
      list.innerHTML = '';
      CATS.forEach((c) => {
        const on = draft.has(c.id);
        const row = ce('div', 'm-pickrow' + (on ? ' on' : ''));
        row.innerHTML = `<span class="m-pickico">${ICONS[c.id] || ''}</span>`
          + `<span class="m-pickname">${esc(c.name)}</span>`
          + `<span class="m-pickstate">${on ? '✓ 已添加' : '未添加'}</span>`;
        row.onclick = () => { if (on) draft.delete(c.id); else draft.add(c.id); paint(); };
        list.appendChild(row);
      });
    };
    paint();

    let done = false;
    const fin = (apply) => {
      if (done) return;
      done = true;
      mask.remove();
      if (!apply) return;
      fixedPinned = CATS.map((c) => c.id).filter((id) => draft.has(id));
      saveFixed();
      fixedPinned.forEach(registerPinPage);
      renderNavPins();
      mToast(fixedPinned.length ? `菜单已更新，共 ${fixedPinned.length} 个自定义入口` : '自定义入口已清空');
      if (window.renderPage) window.renderPage('more');
    };
    box.querySelector('#m-pick-ok').onclick = () => fin(true);
    box.querySelector('#m-pick-cancel').onclick = () => fin(false);
    mask.onclick = (e) => { if (e.target === mask) fin(false); };
  }

  /* ---------- 分类内容：填进任意容器（更多页和侧栏临时入口共用） ---------- */
  function fillCat(id, host) {
    if (id === 'plugins') {
      renderPlugins(host);
      return;
    }

    // feat 页面（工具箱等）优先，其次 app.js 内置渲染器
    const feat = window.__featPages && window.__featPages[id];
    if (feat && id !== 'more' && id.indexOf('pin-') !== 0) {
      try { feat(host); return; } catch (e) { mToast('打开失败：' + e.message, true); }
    }
    const renderer = window.__pageRenderers && window.__pageRenderers[id];
    if (typeof renderer === 'function') {
      try { renderer(host); return; } catch (e) { mToast('打开失败：' + e.message, true); }
    }
    host.appendChild(ce('div', 'm-empty', '这个功能还没接入，稍后再试。'));
  }

  /* ---------- 三级：从「更多」进入（带返回键） ---------- */
  function openCat(id, page) {
    const cat = CATS.find((c) => c.id === id) || { name: id };
    page.innerHTML = '';

    const bar = ce('div', 'm-subbar');
    const back = ce('button', 'm-back', '← 返回更多');
    // 返回走 renderPage：顺带触发 app.js 的清理（定时器、手势、下拉），不留残留
    back.onclick = () => { if (window.renderPage) window.renderPage('more'); };
    bar.appendChild(back);
    bar.appendChild(ce('div', 'm-crumb', `更多 / ${esc(cat.name)}`));
    page.appendChild(bar);

    const host = ce('div');
    host.id = 'm-cat-host';
    page.appendChild(host);
    fillCat(id, host);
  }

  /* ---------- 三级：插件 ---------- */
  const P = { keyword: '', list: [], loading: false };

  function renderPlugins(host) {
    host.innerHTML = '';

    const title = ce('div', 'page-title', '插件');
    title.style.fontSize = '17px';
    host.appendChild(title);
    host.appendChild(ce('div', 'page-sub',
      '插件放在数据目录的 plugins 里。运行在主进程，只装你信任的作者。'
      + '「停用」保留文件下次再开，「删除」直接删掉整个插件目录。'));

    const bar = ce('div', 'm-toolbar');
    const search = ce('input');
    search.type = 'text';
    search.id = 'm-p-search';
    search.placeholder = '搜索插件名 / 作者 / id / 描述';
    search.value = P.keyword;
    search.oninput = () => { P.keyword = search.value; paintList(); };
    bar.appendChild(search);

    const mk = (label, cls, fn) => {
      const b = ce('button', 'm-btn' + (cls ? ' ' + cls : ''), label);
      b.type = 'button';
      b.onclick = fn;
      return b;
    };
    bar.appendChild(mk('＋ 新建插件', 'primary', createPlugin));
    bar.appendChild(mk('安装示例', '', async () => {
      try {
        const r = await api.pluginsInstallSample();
        if (!r || !r.ok) throw new Error((r && r.error) || '安装失败');
        mToast(r.installed ? '示例插件已安装' : '示例插件已存在，已重新加载');
        await loadPlugins();
      } catch (e) { mToast('安装失败：' + e.message, true); }
    }));
    bar.appendChild(mk('🏪 插件市场', '', () => {
      if (window.__nebulaMarket) window.__nebulaMarket.open();
      else mToast('插件市场没加载起来，重启启动器试试', true);
    }));
    bar.appendChild(mk('打开目录', '', async () => {
      try {
        const r = await api.pluginsOpenDir();
        if (r && r.ok === false) mToast('打不开目录：' + (r.error || ''), true);
      } catch (e) { mToast(e.message, true); }
    }));
    bar.appendChild(mk('刷新', '', async () => {
      try { await api.pluginsReload(); await loadPlugins(); } catch (e) { mToast(e.message, true); }
    }));
    host.appendChild(bar);

    const list = ce('div', 'm-plist');
    list.id = 'm-p-list';
    host.appendChild(list);

    loadPlugins();
  }

  async function loadPlugins() {
    P.loading = true;
    try {
      const r = await api.pluginsList();
      P.list = Array.isArray(r) ? r : [];
    } catch (e) {
      P.list = [];
      mToast('读取插件失败：' + e.message, true);
    } finally {
      P.loading = false;
      paintList();
    }
  }

  function paintList() {
    const box = document.getElementById('m-p-list');
    if (!box) return;
    const kw = P.keyword.trim().toLowerCase();
    let list = P.list;
    if (kw) {
      list = list.filter((p) => [p.name, p.author, p.id, p.description].join(' ').toLowerCase().includes(kw));
    }
    box.innerHTML = '';
    if (!list.length) {
      box.appendChild(ce('div', 'm-empty', kw
        ? '没有匹配的插件，换个关键词试试。'
        : '还没有插件。点「新建插件」自己写一个，或去「插件市场」装一个。'));
      return;
    }

    list.forEach((p) => {
      const card = ce('div', 'm-pcard');
      const head = ce('div', 'm-phead');
      head.innerHTML = `<b>${esc(p.name || p.id)}</b><span class="m-ver">v${esc(p.version || '?')}</span>`
        + (p.author ? `<span class="m-ver">by ${esc(p.author)}</span>` : '');
      const state = ce('span', 'm-state');
      if (p.error) { state.classList.add('bad'); state.textContent = '加载失败'; }
      else if (!p.enabled) state.textContent = '已停用';
      else if (p.loaded) { state.classList.add('ok'); state.textContent = '运行中'; }
      else state.textContent = '已启用 · 未激活';
      head.appendChild(state);
      card.appendChild(head);

      if (p.description) card.appendChild(ce('div', 'm-pdesc', esc(p.description)));
      if (p.error) {
        const err = ce('div', 'm-pdesc', '原因：' + esc(p.error));
        err.style.color = '#ff8f8f';
        card.appendChild(err);
      }
      if (Array.isArray(p.permissions) && p.permissions.length) {
        card.appendChild(ce('div', 'm-pdesc', '权限：' + esc(p.permissions.join('、'))));
      }

      const acts = ce('div', 'm-pacts');

      const toggle = ce('button', 'm-btn', p.enabled ? '停用（移除入口）' : '重新启用');
      toggle.onclick = async () => {
        toggle.disabled = true;
        try {
          const r = await api.pluginsToggle(p.id, !p.enabled);
          if (!r || !r.ok) throw new Error((r && r.error) || '操作失败');
          mToast(p.enabled ? '已停用，文件还在，随时能开回来' : '已启用');
          await loadPlugins();
        } catch (e) { mToast(e.message, true); toggle.disabled = false; }
      };
      acts.appendChild(toggle);

      (p.commands || []).forEach((c) => {
        const b = ce('button', 'm-btn', '▶ ' + esc(c.title));
        b.onclick = async () => {
          b.disabled = true;
          try {
            const r = await api.pluginsRunCommand(p.id, c.id);
            if (!r || !r.ok) throw new Error((r && r.error) || '执行失败');
            mToast((c.title || '命令') + '：' + (r.message || '执行完成'));
          } catch (e) { mToast(e.message, true); }
          b.disabled = false;
        };
        acts.appendChild(b);
      });

      (p.entries || []).forEach((en) => {
        const b = ce('button', 'm-btn', '🪟 ' + esc(en.title));
        b.onclick = async () => {
          b.disabled = true;
          try {
            const r = await api.pluginsRunEntry(p.id, en.id);
            if (!r || !r.ok) throw new Error((r && r.error) || '打开失败');
          } catch (e) { mToast(e.message, true); }
          b.disabled = false;
        };
        acts.appendChild(b);
      });

      const del = ce('button', 'm-btn danger', '删除');
      del.onclick = async () => {
        const yes = window.confirm(`删除「${p.name || p.id}」？\n插件目录会被整个删掉，代码和配置一起没了。`);
        if (!yes) return;
        del.disabled = true;
        try {
          const r = await api.marketUninstall(p.id, { keepFiles: false });
          if (!r || !r.ok) throw new Error((r && r.error) || '删除失败');
          mToast(`已删除 ${p.name || p.id}`);
          await loadPlugins();
        } catch (e) { mToast('删除失败：' + e.message, true); del.disabled = false; }
      };
      acts.appendChild(del);

      card.appendChild(acts);
      box.appendChild(card);
    });
  }

  async function createPlugin() {
    const id = await mPrompt('插件 id（小写字母、数字、- 或 _）：', 'my-plugin');
    if (!id) return;
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id)) { mToast('id 只能用字母、数字、- 和 _', true); return; }
    const name = await mPrompt('插件显示名称：', '我的插件');
    if (name == null) return;
    try {
      const r = await api.pluginsCreate(id, name || id, '');
      if (!r || !r.ok) throw new Error((r && r.error) || '创建失败');
      mToast('已创建，编辑 index.js 写逻辑（导出函数或 activate）');
      await loadPlugins();
    } catch (e) { mToast('创建失败：' + e.message, true); }
  }

  /* ---------- 侧边栏自定义入口：手动添加（常驻）+ 长按（临时） ---------- */
  // 「添加到菜单」勾选的常驻，重启也还在；长按产生的是临时入口，离开即收回。
  const TEMP_LIMIT = 3;
  const FIXED_KEY = 'navPinned';
  const tempPinned = [];
  let fixedPinned = [];

  function normalizeFixed(arr) {
    if (!Array.isArray(arr)) return [];
    return CATS.map((c) => c.id).filter((id) => arr.indexOf(id) >= 0);
  }

  // 存在主进程 config.json 里：同步落盘，正常关闭和强杀都不会丢
  function saveFixed() {
    try {
      if (typeof api.configSet !== 'function') return;
      const r = api.configSet(FIXED_KEY, fixedPinned.slice());
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch { /* ignore */ }
  }

  function loadFixed() {
    try {
      if (typeof api.configGetAll !== 'function') return;
      const p = api.configGetAll();
      if (!p || typeof p.then !== 'function') return;
      p.then((all) => {
        const next = normalizeFixed(all && all[FIXED_KEY]);
        const same = next.length === fixedPinned.length && next.every((id, i) => id === fixedPinned[i]);
        fixedPinned = next;
        if (!same) {
          next.forEach(registerPinPage);
          renderNavPins();
        }
      }).catch(() => {});
    } catch { /* ignore */ }
  }

  function pinPageName(id) { return `pin-${id}`; }

  function registerPinPage(id) {
    if (typeof window.registerFeatPage !== 'function') return;
    const name = pinPageName(id);
    if (window.__featPages && window.__featPages[name]) return;
    window.registerFeatPage(name, (page) => {
      page.innerHTML = '';
      const host = ce('div');
      host.id = 'm-cat-host';
      page.appendChild(host);
      fillCat(id, host);
    });
  }

  function navPinButton(cat, kind) {
    const btn = ce('button', 'nav-item nav-pin' + (kind === 'fixed' ? ' fixed' : ''));
    btn.type = 'button';
    btn.dataset.page = pinPageName(cat.id);
    btn.dataset.pinKind = kind;
    btn.setAttribute('aria-label', cat.name);
    btn.innerHTML = `<span class="nav-ico">${ICONS[cat.id] || ''}</span>`
      + `<span class="nav-label">${esc(cat.name)}</span>`;
    btn.onclick = () => { if (window.renderPage) window.renderPage(btn.dataset.page); };
    return btn;
  }

  function pinSeq() {
    return fixedPinned.concat(tempPinned.filter((id) => fixedPinned.indexOf(id) < 0));
  }

  function renderNavPins() {
    const nav = document.querySelector('.sidenav');
    if (!nav) return;
    nav.querySelectorAll('.nav-item[data-page^="pin-"]').forEach((b) => b.remove());
    const anchor = nav.querySelector('.nav-item[data-page="more"]');
    if (!anchor) return;
    const cur = document.querySelector('#content .page');
    const curPage = cur ? cur.dataset.page : null;
    let prev = anchor;
    pinSeq().forEach((id) => {
      const cat = CATS.find((c) => c.id === id);
      if (!cat) return;
      const kind = fixedPinned.indexOf(id) >= 0 ? 'fixed' : 'temp';
      const btn = navPinButton(cat, kind);
      if (curPage === btn.dataset.page) btn.classList.add('active');
      prev.insertAdjacentElement('afterend', btn);
      prev = btn;
    });
  }

  function ensureNavPins() {
    const nav = document.querySelector('.sidenav');
    if (!nav) return;
    const want = pinSeq().map((id) => pinPageName(id));
    const have = [...nav.querySelectorAll('.nav-item[data-page^="pin-"]')].map((b) => b.dataset.page);
    const same = have.length === want.length && have.every((p, i) => p === want[i]);
    if (!same) { renderNavPins(); return; }
    const cur = document.querySelector('#content .page');
    const curPage = cur ? cur.dataset.page : null;
    nav.querySelectorAll('.nav-item[data-page^="pin-"]').forEach((b) => {
      b.classList.toggle('active', b.dataset.page === curPage);
    });
  }

  function pinCat(id) {
    const cat = CATS.find((c) => c.id === id);
    if (!cat) return;
    if (fixedPinned.indexOf(id) >= 0) { mToast(`「${cat.name}」已经是常驻菜单了`); return; }
    if (tempPinned.indexOf(id) >= 0) { mToast(`「${cat.name}」已经在侧边栏了`); return; }
    if (tempPinned.length >= TEMP_LIMIT) {
      mToast(`临时入口最多 ${TEMP_LIMIT} 个，先离开一个再加`, true);
      return;
    }
    tempPinned.push(id);
    registerPinPage(id);
    renderNavPins();
    mToast(`「${cat.name}」已临时放到侧边栏，离开后自动收回；想常驻就用「添加到菜单」`);
  }

  function unpinTemp(id) {
    const i = tempPinned.indexOf(id);
    if (i >= 0) tempPinned.splice(i, 1);
    renderNavPins();
  }

  // 长按 520ms 触发。长按成功后要吞掉紧随的那次 click，否则会顺带点进三级页面。
  // 一次按下只允许一个分类生效：事件万一冒到别的卡片上，也不会顺手多钉一个。
  let pressToken = 0;
  let pressConsumed = false;

  function bindLongPress(el, fn) {
    let timer = null;
    let fired = false;
    const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const start = () => {
      clear();
      fired = false;
      pressConsumed = false;
      const myToken = ++pressToken;
      timer = setTimeout(() => {
        timer = null;
        if (pressConsumed || myToken !== pressToken) return;
        pressConsumed = true;
        fired = true;
        fn();
      }, 520);
    };
    el.addEventListener('mousedown', start);
    el.addEventListener('touchstart', start, { passive: true });
    ['mouseup', 'mouseleave', 'touchend', 'touchcancel', 'dragstart'].forEach((ev) => {
      el.addEventListener(ev, clear);
    });
    el.addEventListener('click', (e) => {
      if (!fired) return;
      fired = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }

  // 临时入口只在它自己那一页成立：切到任何别的页面都收回；固定入口始终保留
  window.__onHook('pageRendered', (page) => {
    let changed = false;
    tempPinned.slice().forEach((id) => {
      if (pinPageName(id) !== page) {
        const i = tempPinned.indexOf(id);
        if (i >= 0) { tempPinned.splice(i, 1); changed = true; }
      }
    });
    if (changed) renderNavPins();
    else ensureNavPins();
  });

  /* ---------- 注册页面 ---------- */
  if (window.registerFeatPage) window.registerFeatPage('more', renderMore);
  window.__nebulaMore = { renderMore, openCat, openPick, list: () => P.list };

  // 恢复上次「添加到菜单」的结果
  fixedPinned.forEach(registerPinPage);
  renderNavPins();
  loadFixed();
  window.__onHook('appReady', () => {
    loadFixed();
    fixedPinned.forEach(registerPinPage);
    ensureNavPins();
  });
})();
