/* ============================================================
 * feat_plugins.js — 插件市场（多源）
 *
 * 设计（C 方案）：
 *  - 货架 = 若干份 index.json。官方精选一份，玩家可以再加任意第三方源。
 *  - 插件本体放作者自己的 GitHub Release，启动器只下载不托管。
 *  - 源可以用分享码（NSRC1-...）互相传，不需要服务器。
 *
 * 接入方式：
 *  - 在设置页「插件」区块加一个「插件市场」按钮，点开本模块的全屏面板。
 *  - 不改 app.js 逻辑：安装完成直接点一下现有的「重新扫描」按钮刷新列表。
 *  - 后端能力由 plugin-registry.js + main.js 的 plugins:market-* 通道提供。
 *
 * 待补：多语言词条（当前中文，文案集中在 T() 里，后续可整体接 __DICT__）。
 * ============================================================ */
(function () {
  'use strict';

  const api = window.api;
  if (!api || typeof api.marketList !== 'function') return; // Tauri 分支未适配时静默退出

  /* ---------- 文案 ---------- */
  const T = {
    title: '插件市场',
    tabDiscover: '发现',
    tabSources: '我的源',
    tabPublish: '发布',
    refresh: '刷新清单',
    searching: '刷新中…',
    empty: '这个源里还没有插件。',
    noSource: '还没配置任何插件源。去「我的源」填一个 index.json 地址，或用别人给的分享码导入。',
    install: '安装',
    reinstall: '重新安装',
    update: '更新',
    uninstall: '卸载',
    installed: '已安装',
    running: '运行中',
    verified: '已验证',
    failed: '加载失败',
    confirmTitle: '确认安装插件',
    confirmBody: '插件直接运行在启动器主进程里，能读配置、写自己的目录、弹通知。只装你信任的作者。',
    installed1: '已安装',
    removed: '已卸载',
    needRefresh: '请先刷新清单',
    sourceOfficial: '官方精选',
    sourceAdd: '添加源',
    code: '分享码',
    copy: '复制',
    copied: '已复制',
    del: '删除',
    export: '导出 zip',
    exporting: '打包中…',
    publishTip: '做完的插件：先导出 zip，传到你自己仓库的 Release，再把下面的清单条目贴进 index.json。别人加你的源或扫你的分享码就能装。',
  };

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
  function sizeText(n) {
    const v = Number(n) || 0;
    if (!v) return '';
    if (v < 1024) return v + ' B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
    return (v / 1024 / 1024).toFixed(1) + ' MB';
  }
  function toast(msg, bad) {
    let box = document.getElementById('mk-toast');
    if (!box) {
      box = ce('div');
      box.id = 'mk-toast';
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
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast(T.copied);
    } catch {
      const ta = ce('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast(T.copied); } catch { toast('复制失败，请手动选中', true); }
      ta.remove();
    }
  }

  /* ---------- 样式 ---------- */
  if (!document.getElementById('fx-market-style')) {
    const st = ce('style');
    st.id = 'fx-market-style';
    st.textContent = [
      '.mk-mask{position:fixed;inset:0;z-index:9500;background:rgba(6,8,14,.62);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:26px}',
      '.mk-win{width:min(1060px,96vw);height:min(760px,92vh);display:flex;flex-direction:column;border-radius:18px;overflow:hidden;background:var(--bg-1,#11141c);border:1px solid var(--border,rgba(255,255,255,.12))}',
      '.mk-head{display:flex;align-items:center;gap:12px;padding:16px 20px;border-bottom:1px solid var(--border,rgba(255,255,255,.1))}',
      '.mk-head h2{font-size:16px;margin:0;font-weight:600}',
      '.mk-tabs{display:flex;gap:6px;margin-left:18px}',
      '.mk-tab{height:30px;padding:0 14px;border-radius:9px;font-size:12.5px;cursor:pointer;background:transparent;border:1px solid transparent;color:var(--text-dim,#9aa4b2)}',
      '.mk-tab.on{background:rgba(120,160,255,.16);border-color:rgba(120,160,255,.45);color:var(--text,#eef2f8)}',
      '.mk-x{margin-left:auto;width:30px;height:30px;border-radius:8px;background:transparent;border:1px solid var(--border,rgba(255,255,255,.12));color:var(--text-dim,#9aa4b2);cursor:pointer;font-size:15px}',
      '.mk-body{flex:1;overflow-y:auto;padding:18px 20px 24px}',
      '.mk-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:14px}',
      '.mk-bar input[type=text],.mk-input{height:32px;padding:0 11px;border-radius:9px;background:var(--bg-0,#0b0e14);border:1px solid var(--border,rgba(255,255,255,.12));color:var(--text,#eef2f8);font-size:12.5px;box-sizing:border-box}',
      '.mk-bar input[type=text]{flex:1;min-width:180px}',
      '.mk-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:12px}',
      '.mk-card{padding:14px;border-radius:13px;background:rgba(255,255,255,.04);border:1px solid var(--border,rgba(255,255,255,.08));display:flex;flex-direction:column;gap:8px}',
      '.mk-card-top{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}',
      '.mk-card-top b{font-size:13.5px}',
      '.mk-ver{font-size:11px;color:var(--text-dim,#9aa4b2)}',
      '.mk-desc{font-size:12px;line-height:1.55;color:var(--text-dim,#9aa4b2);min-height:34px}',
      '.mk-tags{display:flex;gap:5px;flex-wrap:wrap}',
      '.mk-chip{font-size:10.5px;padding:2px 7px;border-radius:6px;background:rgba(255,255,255,.06);color:var(--text-dim,#9aa4b2)}',
      '.mk-chip.ok{background:rgba(90,220,150,.14);color:#7ee2ab}',
      '.mk-chip.warn{background:rgba(255,190,80,.14);color:#ffcb6b}',
      '.mk-chip.bad{background:rgba(255,110,110,.14);color:#ff8f8f}',
      '.mk-acts{display:flex;gap:7px;flex-wrap:wrap;margin-top:auto;padding-top:4px}',
      '.mk-btn{height:28px;padding:0 12px;border-radius:8px;font-size:12px;cursor:pointer;border:1px solid var(--border,rgba(255,255,255,.14));background:rgba(255,255,255,.05);color:var(--text,#eef2f8)}',
      '.mk-btn.primary{background:rgba(120,160,255,.2);border-color:rgba(120,160,255,.55)}',
      '.mk-btn.danger{background:rgba(255,110,110,.12);border-color:rgba(255,110,110,.4);color:#ffb3b3}',
      '.mk-btn:disabled{opacity:.5;cursor:default}',
      '.mk-row{display:flex;gap:10px;align-items:center;padding:11px 12px;border-radius:11px;background:rgba(255,255,255,.035);margin-bottom:8px;flex-wrap:wrap}',
      '.mk-row .grow{flex:1;min-width:150px}',
      '.mk-url{font-size:11px;color:var(--text-dim,#9aa4b2);word-break:break-all;line-height:1.45}',
      '.mk-note{font-size:12px;line-height:1.65;color:var(--text-dim,#9aa4b2);background:rgba(120,160,255,.08);border:1px solid rgba(120,160,255,.22);border-radius:11px;padding:11px 13px;margin-bottom:14px}',
      '.mk-code{font-family:ui-monospace,Consolas,monospace;font-size:11px;line-height:1.6;white-space:pre-wrap;word-break:break-all;background:var(--bg-0,#0b0e14);border:1px solid var(--border,rgba(255,255,255,.12));border-radius:9px;padding:10px;color:var(--text,#eef2f8);max-height:210px;overflow:auto}',
      '.mk-h{font-size:13px;font-weight:600;margin:16px 0 9px}',
      '.mk-small{font-size:11.5px;color:var(--text-dim,#9aa4b2);line-height:1.6}',
      '.mk-close{position:relative}',
    ].join('\n');
    document.head.appendChild(st);
  }

  /* ---------- 状态 ---------- */
  const S = {
    tab: 'discover',
    data: null,
    status: null,
    query: '',
    busy: false,
    open: false,
  };

  function win() {
    return document.getElementById('mk-win');
  }

  async function reload() {
    try {
      const [st, list] = await Promise.all([api.marketStatus(), api.marketList()]);
      S.status = st;
      S.data = list;
    } catch (e) {
      toast('读取市场失败：' + ((e && e.message) || e), true);
    }
  }

  function refreshPluginList() {
    // 复用设置页现有的「重新扫描」按钮：它内部会 reload + 重新渲染插件列表
    const btn = document.getElementById('plugin-reload');
    if (btn) btn.click();
  }

  /* ---------- 渲染：发现 ---------- */
  function renderDiscover(box) {
    const bar = ce('div', 'mk-bar');
    const q = ce('input');
    q.type = 'text';
    q.placeholder = '搜索插件名 / 作者 / 标签';
    q.value = S.query;
    q.oninput = () => { S.query = q.value; renderCards(); };
    const btn = ce('button', 'mk-btn', T.refresh);
    btn.onclick = async () => {
      if (S.busy) return;
      S.busy = true;
      btn.disabled = true;
      btn.textContent = T.searching;
      try {
        const r = await api.marketRefresh();
        const bad = (r.sources || []).filter((x) => !x.ok);
        const good = (r.sources || []).filter((x) => x.ok);
        if (!r.sources || !r.sources.length) toast(T.noSource, true);
        else if (bad.length) toast(`${good.length} 个源成功，${bad.length} 个失败：${bad[0].error}`, true);
        else toast(`已刷新 ${good.length} 个源`);
        await reload();
        renderAll();
      } catch (e) {
        toast('刷新失败：' + ((e && e.message) || e), true);
      } finally {
        S.busy = false;
        btn.disabled = false;
        btn.textContent = T.refresh;
      }
    };
    bar.appendChild(q);
    bar.appendChild(btn);
    box.appendChild(bar);

    if (S.status && !S.status.officialConfigured) {
      const note = ce('div', 'mk-note',
        '官方精选清单还没设置地址。可以在「我的源」里填自己的 index.json，'
        + '也可以直接粘贴别人给的分享码（NSRC1- 开头）添加一个源。');
      box.appendChild(note);
    }

    const grid = ce('div', 'mk-grid');
    grid.id = 'mk-grid';
    box.appendChild(grid);
    renderCards();
  }

  function renderCards() {
    const grid = document.getElementById('mk-grid');
    if (!grid) return;
    const all = (S.data && S.data.plugins) || [];
    const kw = S.query.trim().toLowerCase();
    const list = kw
      ? all.filter((p) => [p.name, p.author, p.description, (p.tags || []).join(' '), p.id]
        .join(' ').toLowerCase().includes(kw))
      : all;

    grid.innerHTML = '';
    if (!list.length) {
      grid.appendChild(ce('div', 'mk-small', esc(all.length ? '没有匹配的插件' : T.empty)));
      return;
    }

    list.forEach((p) => {
      const card = ce('div', 'mk-card');
      const top = ce('div', 'mk-card-top');
      top.innerHTML = `<b>${esc(p.name)}</b><span class="mk-ver">v${esc(p.version)}</span>`
        + (p.author ? `<span class="mk-ver">by ${esc(p.author)}</span>` : '');
      if (p.verified) top.appendChild(ce('span', 'mk-chip ok', T.verified));
      if (p.installed) top.appendChild(ce('span', 'mk-chip ok', p.loaded ? T.running : T.installed));
      card.appendChild(top);

      card.appendChild(ce('div', 'mk-desc', esc(p.description || '（作者没写介绍）')));

      const tags = ce('div', 'mk-tags');
      (p.tags || []).forEach((t) => tags.appendChild(ce('span', 'mk-chip', esc(t))));
      tags.appendChild(ce('span', 'mk-chip', esc(p.sourceName || p.sourceId || '')));
      if (p.alsoIn && p.alsoIn.length) tags.appendChild(ce('span', 'mk-chip', `另在 ${esc(p.alsoIn.join('、'))}`));
      const sz = sizeText(p.size);
      if (sz) tags.appendChild(ce('span', 'mk-chip', sz));
      card.appendChild(tags);

      if (p.localError) card.appendChild(ce('div', 'mk-small', `<span style="color:#ff8f8f">${T.failed}：${esc(p.localError)}</span>`));

      const acts = ce('div', 'mk-acts');
      const newer = p.installed && p.localVersion && p.localVersion !== p.version;
      const main = ce('button', 'mk-btn primary', p.installed ? (newer ? T.update : T.reinstall) : T.install);
      main.onclick = () => doInstall(p, main);
      acts.appendChild(main);

      if (p.installed) {
        const del = ce('button', 'mk-btn danger', T.uninstall);
        del.onclick = async () => {
          if (!window.confirm(`卸载「${p.name}」？插件目录会被删掉。`)) return;
          del.disabled = true;
          try {
            const r = await api.marketUninstall(p.id, { keepFiles: false });
            if (!r || !r.ok) throw new Error((r && r.error) || '卸载失败');
            toast(`已卸载 ${p.name}`);
            await reload();
            renderAll();
            refreshPluginList();
          } catch (e) {
            toast('卸载失败：' + ((e && e.message) || e), true);
          } finally {
            del.disabled = false;
          }
        };
        acts.appendChild(del);
      }

      if (p.homepage || p.repo) {
        const home = ce('button', 'mk-btn', '主页');
        home.onclick = () => window.api.openExternal
          ? window.api.openExternal(p.homepage || `https://github.com/${p.repo}`)
          : copyText(p.homepage || `https://github.com/${p.repo}`);
        acts.appendChild(home);
      }
      card.appendChild(acts);
      grid.appendChild(card);
    });
  }

  async function doInstall(p, btn) {
    const ok = window.confirm(
      `${T.confirmTitle}：${p.name} v${p.version}\n`
      + `作者：${p.author || '未署名'}    来源：${p.sourceName || p.sourceId || '未知'}\n\n`
      + `${T.confirmBody}`
    );
    if (!ok) return;
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '安装中…';
    try {
      const r = await api.marketInstall(p.id);
      if (!r || !r.ok) throw new Error((r && r.error) || '安装失败');
      toast(`${p.name} 已安装${r.loadError ? '，但加载报错：' + r.loadError : ''}`, !!r.loadError);
      await reload();
      renderAll();
      refreshPluginList();
    } catch (e) {
      toast('安装失败：' + ((e && e.message) || e), true);
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }

  /* ---------- 渲染：我的源 ---------- */
  function renderSources(box) {
    const st = S.status || {};
    const official = (st.sources || []).find((s) => s.builtin) || {};
    const customs = (st.sources || []).filter((s) => !s.builtin);

    const h1 = ce('div', 'mk-h', T.sourceOfficial);
    box.appendChild(h1);
    const row0 = ce('div', 'mk-row');
    const wrap0 = ce('div', 'grow');
    const input0 = ce('input', 'mk-input');
    input0.type = 'text';
    input0.style.width = '100%';
    input0.placeholder = 'https://raw.githubusercontent.com/你的用户名/nebula-plugins/main/index.json';
    input0.value = official.url || '';
    wrap0.appendChild(input0);
    wrap0.appendChild(ce('div', 'mk-url', '清单地址。可以直接填 GitHub 仓库地址，会自动补成 main 分支的 index.json。'));
    row0.appendChild(wrap0);

    const save = ce('button', 'mk-btn primary', '保存');
    save.onclick = async () => {
      try {
        await api.marketSettings({ officialSource: { url: input0.value.trim() } });
        toast('已保存');
        await reload();
        renderAll();
      } catch (e) { toast('保存失败：' + e.message, true); }
    };
    row0.appendChild(save);

    const share = ce('button', 'mk-btn', '导出分享码');
    share.onclick = async () => {
      try {
        const code = await api.marketEncodeCode({ name: official.name || '星云精选', url: input0.value.trim(), author: 'official' });
        await copyText(code);
      } catch (e) { toast('生成失败：' + e.message, true); }
    };
    row0.appendChild(share);
    box.appendChild(row0);

    box.appendChild(ce('div', 'mk-h', '第三方源'));
    if (!customs.length) {
      box.appendChild(ce('div', 'mk-small', '还没有第三方源。粘贴一个分享码，或填别人的 index.json 地址。'));
    }
    customs.forEach((s) => {
      const row = ce('div', 'mk-row');
      const g = ce('div', 'grow');
      g.innerHTML = `<b style="font-size:12.5px">${esc(s.name)}</b>`
        + ` <span class="mk-chip">${s.count} 个插件</span>`
        + (s.error ? ` <span class="mk-chip bad">${esc(s.error)}</span>` : '')
        + `<div class="mk-url">${esc(s.url)}</div>`;
      row.appendChild(g);

      const sw = ce('input');
      sw.type = 'checkbox';
      sw.checked = s.enabled !== false;
      sw.title = '启用 / 停用这个源';
      sw.onchange = async () => {
        try {
          await api.marketToggleSource(s.id, sw.checked);
          await reload();
          renderAll();
        } catch (e) { toast(e.message, true); sw.checked = !sw.checked; }
      };
      row.appendChild(sw);

      const cp = ce('button', 'mk-btn', T.code);
      cp.onclick = async () => {
        try {
          const code = await api.marketEncodeCode({ name: s.name, url: s.url, author: s.author || '' });
          await copyText(code);
        } catch (e) { toast(e.message, true); }
      };
      row.appendChild(cp);

      const del = ce('button', 'mk-btn danger', T.del);
      del.onclick = async () => {
        if (!window.confirm(`删除源「${s.name}」？已经装好的插件不受影响。`)) return;
        try {
          await api.marketRemoveSource(s.id);
          await reload();
          renderAll();
        } catch (e) { toast(e.message, true); }
      };
      row.appendChild(del);
      box.appendChild(row);
    });

    box.appendChild(ce('div', 'mk-h', T.sourceAdd));
    const addRow = ce('div', 'mk-row');
    const addWrap = ce('div', 'grow');
    const codeInput = ce('input', 'mk-input');
    codeInput.type = 'text';
    codeInput.style.width = '100%';
    codeInput.placeholder = '粘贴分享码 NSRC1-... 或 index.json 地址';
    addWrap.appendChild(codeInput);
    const nameInput = ce('input', 'mk-input');
    nameInput.type = 'text';
    nameInput.style.cssText = 'width:100%;margin-top:7px';
    nameInput.placeholder = '给这个源起个名字（可留空）';
    addWrap.appendChild(nameInput);
    addRow.appendChild(addWrap);

    const add = ce('button', 'mk-btn primary', '添加');
    add.onclick = async () => {
      const raw = codeInput.value.trim();
      if (!raw) return;
      add.disabled = true;
      try {
        if (raw.startsWith('NSRC1-')) {
          await api.marketImportCode(raw);
        } else {
          await api.marketAddSource({ name: nameInput.value.trim() || '自定义源', url: raw });
        }
        toast('源已添加，正在刷新…');
        codeInput.value = '';
        nameInput.value = '';
        await api.marketRefresh();
        await reload();
        renderAll();
      } catch (e) {
        toast('添加失败：' + ((e && e.message) || e), true);
      } finally {
        add.disabled = false;
      }
    };
    addRow.appendChild(add);
    box.appendChild(addRow);

    const localBtn = ce('button', 'mk-btn', '从本地 index.json 导入');
    localBtn.onclick = async () => {
      try {
        const r = await api.marketImportIndex();
        if (r && r.canceled) return;
        if (!r || !r.ok) throw new Error((r && r.error) || '导入失败');
        toast(`已导入 ${r.count} 条`);
        await reload();
        renderAll();
      } catch (e) { toast('导入失败：' + e.message, true); }
    };
    box.appendChild(localBtn);

    box.appendChild(ce('div', 'mk-h', '下载加速'));
    const mrow = ce('div', 'mk-row');
    const msw = ce('input');
    msw.type = 'checkbox';
    msw.checked = !!st.useMirror;
    msw.onchange = async () => {
      try {
        await api.marketSettings({ useMirror: msw.checked });
        S.status.useMirror = msw.checked;
        toast(msw.checked ? '已开启镜像加速' : '已关闭镜像，直连 GitHub');
      } catch (e) { toast(e.message, true); msw.checked = !msw.checked; }
    };
    mrow.appendChild(msw);
    const mtxt = ce('div', 'grow', '国内直连 GitHub 经常超时，开启后清单和插件包会走镜像。镜像只做转发，不改内容。');
    mrow.appendChild(mtxt);

    const sel = ce('select', 'mk-input');
    (st.mirrors || []).forEach((m) => {
      const o = ce('option', null, esc(m.name));
      o.value = m.id;
      if (m.id === st.mirror) o.selected = true;
      sel.appendChild(o);
    });
    sel.onchange = async () => {
      try { await api.marketSettings({ mirror: sel.value }); toast('已切换镜像'); } catch (e) { toast(e.message, true); }
    };
    mrow.appendChild(sel);
    box.appendChild(mrow);
  }

  /* ---------- 渲染：发布 ---------- */
  function renderPublish(box) {
    box.appendChild(ce('div', 'mk-note', T.publishTip));

    const installed = (S.data && S.data.installed) || [];
    const h = ce('div', 'mk-h', '我装了的插件');
    box.appendChild(h);
    if (!installed.length) {
      box.appendChild(ce('div', 'mk-small', '还没有已安装的插件。先在设置页创建或用一个示例插件。'));
    }

    installed.forEach((p) => {
      const row = ce('div', 'mk-row');
      const g = ce('div', 'grow');
      g.innerHTML = `<b style="font-size:12.5px">${esc(p.name)}</b> <span class="mk-ver">v${esc(p.version)}</span>`
        + `<div class="mk-url">${esc(p.id)}${p.source && p.source.name ? ' · 来自 ' + esc(p.source.name) : ''}</div>`;
      row.appendChild(g);

      const exp = ce('button', 'mk-btn primary', T.export);
      const out = ce('div', 'mk-small');
      out.style.cssText = 'flex-basis:100%';
      exp.onclick = async () => {
        exp.disabled = true;
        exp.textContent = T.exporting;
        try {
          const r = await api.marketExport(p.id);
          if (!r || !r.ok) throw new Error((r && r.error) || '导出失败');
          out.innerHTML = `已生成 <b>${esc(r.path)}</b><br>${r.files} 个文件 · ${sizeText(r.size)}<br>sha256：<code>${esc(r.sha256)}</code>`;
          const acts = ce('div', 'mk-acts');
          const cp = ce('button', 'mk-btn', '复制 sha256');
          cp.onclick = () => copyText(r.sha256);
          const dir = ce('button', 'mk-btn', '打开导出目录');
          dir.onclick = () => api.marketOpenExportDir();
          const entry = ce('button', 'mk-btn', '生成清单条目');
          entry.onclick = async () => {
            try {
              const base = await api.marketEntryFromLocal(p.id);
              const repo = window.prompt('你的 GitHub 仓库（owner/repo）：', base.repo || '') || '';
              const tag = window.prompt('Release 标签（例如 v1.0.0）：', 'v' + base.version) || '';
              if (!repo || !tag) return;
              const full = await api.marketMakeEntry({
                ...base, repo, tag, sha256: r.sha256, size: r.size, asset: `${p.id}-${base.version}.zip`,
              });
              out.innerHTML = `<div class="mk-code">${esc(JSON.stringify(full, null, 2))}</div>`;
              const cp2 = ce('button', 'mk-btn primary', '复制这段 JSON');
              cp2.onclick = () => copyText(JSON.stringify(full, null, 2));
              out.appendChild(cp2);
            } catch (e) { toast('生成条目失败：' + e.message, true); }
          };
          acts.appendChild(cp);
          acts.appendChild(dir);
          acts.appendChild(entry);
          out.appendChild(acts);
        } catch (e) {
          out.innerHTML = `<span style="color:#ff8f8f">${esc('导出失败：' + ((e && e.message) || e))}</span>`;
        } finally {
          exp.disabled = false;
          exp.textContent = T.export;
        }
      };
      row.appendChild(exp);
      row.appendChild(out);
      box.appendChild(row);
    });

    const steps = ce('div', 'mk-small');
    steps.style.marginTop = '14px';
    steps.innerHTML = [
      '<b>上架步骤</b>',
      '0. 入口写法要和插件系统一致：<code>module.exports = (ctx) =&gt; { ... }</code>，或导出 <code>activate(ctx)</code>；写成 onLoad 会显示「入口文件需要导出 activate(ctx)」。',
      '1. 导出 zip，把 zip 传到你自己仓库的 Release（标签形如 v1.0.0，文件名建议 id-版本.zip）。',
      '2. 生成清单条目，把 download 换成 Release 里的真实下载地址。',
      '3. 条目贴进你的 index.json（顶层 { "plugins": [ ... ] }），把 index.json 放到仓库根目录并开启 Pages，或用 raw 地址。',
      '4. 在「我的源」填这个 index.json 地址，或把分享码发给别人。',
      '5. 想让更多人不填地址就能装，可以向官方精选清单提 PR；官方会标「已验证」。',
    ].join('<br>');
    box.appendChild(steps);
  }

  /* ---------- 组装 ---------- */
  function renderAll() {
    const body = document.getElementById('mk-body');
    if (!body) return;
    body.innerHTML = '';
    if (S.tab === 'discover') renderDiscover(body);
    else if (S.tab === 'sources') renderSources(body);
    else renderPublish(body);
    document.querySelectorAll('.mk-tab').forEach((t) => {
      t.classList.toggle('on', t.dataset.tab === S.tab);
    });
  }

  function build() {
    if (win()) return;
    const mask = ce('div', 'mk-mask');
    mask.id = 'mk-mask';
    mask.onclick = (e) => { if (e.target === mask) close(); };

    const w = ce('div', 'mk-win');
    w.id = 'mk-win';

    const head = ce('div', 'mk-head');
    head.appendChild(ce('h2', null, '🏪 ' + T.title));
    const tabs = ce('div', 'mk-tabs');
    [['discover', T.tabDiscover], ['sources', T.tabSources], ['publish', T.tabPublish]].forEach(([id, label]) => {
      const t = ce('button', 'mk-tab', label);
      t.dataset.tab = id;
      t.onclick = () => { S.tab = id; renderAll(); };
      tabs.appendChild(t);
    });
    head.appendChild(tabs);
    const x = ce('button', 'mk-x', '✕');
    x.onclick = close;
    head.appendChild(x);
    w.appendChild(head);

    const body = ce('div', 'mk-body');
    body.id = 'mk-body';
    w.appendChild(body);

    mask.appendChild(w);
    document.body.appendChild(mask);
  }

  async function open() {
    build();
    S.open = true;
    const body = document.getElementById('mk-body');
    if (body) body.innerHTML = '<div class="mk-small">读取中…</div>';
    await reload();
    renderAll();
  }

  function close() {
    const mask = document.getElementById('mk-mask');
    if (mask) mask.remove();
    S.open = false;
  }

  /* ---------- 挂入口 ---------- */
  function makeBtn() {
    const b = ce('button', 'btn', '🏪 插件市场');
    b.id = 'plugin-market';
    b.type = 'button';
    b.onclick = () => open();
    return b;
  }

  // 设置页的插件区块是切到设置页才渲染的，所以：
  // 1) 模板里已经有 id=plugin-market（app.js 内置按钮）时什么都不做；
  // 2) 没有就等 #plugin-block 出现后自己插一个，保证入口一定在。
  function injectBtn() {
    if (document.getElementById('plugin-market')) return true;
    const block = document.getElementById('plugin-block');
    if (!block) return false;
    const row = block.querySelector('.row');
    if (!row) return false;
    row.appendChild(makeBtn());
    return true;
  }

  function mount() {
    const openBtn = document.getElementById('plugin-market');
    if (openBtn && !openBtn.dataset.bound) {
      openBtn.dataset.bound = '1';
      openBtn.onclick = () => open();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { injectBtn(); mount(); }, { once: true });
  } else {
    injectBtn();
    mount();
  }

  // 设置页每次重建 DOM 都会把按钮冲掉，用观察器补回去
  try {
    const ob = new MutationObserver(() => {
      if (injectBtn()) mount();
    });
    ob.observe(document.body, { childList: true, subtree: true });
  } catch { /* 观察器不可用时仍可依赖 app.js 模板里的按钮 */ }

  // 页面刚启动时 #plugin-block 可能还没生成，短轮询兜一段时间
  const timer = setInterval(() => {
    const done = injectBtn();
    mount();
    if (done) clearInterval(timer);
  }, 700);
  setTimeout(() => clearInterval(timer), 60000);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && S.open) close();
  });

  window.__nebulaMarket = { open, close, reload };
})();
