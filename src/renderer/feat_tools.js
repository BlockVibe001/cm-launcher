/* ============================================================
 * 工具箱（tools）：Mod 体检 / 数据包管理 / 截图墙 / 服务器列表导入导出
 * 另在设置页尾部追加「自动备份」与「逐项镜像源」两块。
 * 依赖 app.js 暴露的全局：state / api / toast / t / escapeHtml
 * ============================================================ */
(function () {
  'use strict';

  const PAGE = 'tools';
  const st = { instId: '', world: '', doc: null, shots: [], dp: [] };

  function gameDirOf(inst) {
    return (inst && inst.gameDir) || (state.config && state.config.gameDir) || '';
  }

  function currentInstance() {
    const list = (state.config && state.config.instances) || {};
    const id = st.instId || state.selectedInstance || state.currentInstanceId;
    return { id, inst: list[id] || null };
  }

  function fmtSize(n) {
    if (!n) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }

  function fmtTime(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function fileUrl(p) {
    return 'file:///' + String(p).replace(/\\/g, '/').replace(/#/g, '%23').replace(/\?/g, '%3F');
  }

  /* ---------------- 页面骨架 ---------------- */

  function render(pageEl) {
    const list = (state.config && state.config.instances) || {};
    const ids = Object.keys(list);
    if (!st.instId || !list[st.instId]) st.instId = state.selectedInstance || state.currentInstanceId || ids[0] || '';

    pageEl.innerHTML = `
      <div class="page-title">工具箱</div>
      <div class="page-sub">Mod 体检 · 数据包 · 截图 · 服务器列表，都是本地直接改文件，不动游戏本体</div>

      <div class="panel" style="padding:18px 20px;margin-bottom:16px">
        <div class="row" style="justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">当前操作的实例</div>
            <div class="hint-text" style="margin-top:4px">下面的 Mod / 数据包 / 截图都读写这个实例的游戏目录</div>
          </div>
          <select class="input" id="tt-inst" style="width:auto;min-width:200px">
            ${ids.map((id) => `<option value="${id}"${id === st.instId ? ' selected' : ''}>${escapeHtml(list[id].name || id)}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="panel" style="padding:18px 20px;margin-bottom:16px" id="tt-doc-card">
        <div class="row" style="justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">Mod 体检</div>
            <div class="hint-text" style="margin-top:4px">找出重复模组、缺前置、加载器装错和读不出来的 jar</div>
          </div>
          <button class="btn primary" id="tt-scan" type="button">扫描 mods 目录</button>
        </div>
        <div id="tt-doc" style="margin-top:14px"></div>
      </div>

      <div class="panel" style="padding:18px 20px;margin-bottom:16px">
        <div class="row" style="justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">数据包</div>
            <div class="hint-text" style="margin-top:4px">按存档管理 datapacks：启停、删除、导入</div>
          </div>
          <div class="row" style="gap:8px">
            <select class="input" id="tt-world" style="width:auto;min-width:170px"><option value="">载入存档…</option></select>
            <button class="btn" id="tt-dp-import" type="button">导入 .zip</button>
          </div>
        </div>
        <div id="tt-dp" style="margin-top:14px"></div>
      </div>

      <div class="panel" style="padding:18px 20px;margin-bottom:16px">
        <div class="row" style="justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">截图墙</div>
            <div class="hint-text" style="margin-top:4px">游戏里按 F2 截的图，能直接预览、设成启动器壁纸</div>
          </div>
          <button class="btn" id="tt-shot-refresh" type="button">刷新</button>
        </div>
        <div id="tt-shots" style="margin-top:14px"></div>
      </div>

      <div class="panel" style="padding:18px 20px">
        <div class="row" style="justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">服务器列表</div>
            <div class="hint-text" style="margin-top:4px">和原版 / PCL2 / HMCL 的 servers.dat 互通：导入合并、导出备份</div>
          </div>
          <div class="row" style="gap:8px">
            <button class="btn" id="tt-sv-import" type="button">导入 servers.dat</button>
            <button class="btn" id="tt-sv-export" type="button">导出 servers.dat</button>
          </div>
        </div>
        <div id="tt-sv" class="hint-text" style="margin-top:10px">当前收藏：${(state.config.servers || []).length} 个服务器</div>
      </div>

      <div class="panel" style="padding:18px 20px;margin-top:16px">
        <div class="row" style="justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">游戏内设置</div>
            <div class="hint-text" style="margin-top:4px">直接改这个实例的 <code>options.txt</code>：画质、帧率、视野、音量，不用进游戏一页页翻</div>
          </div>
          <div class="row" style="gap:8px;align-items:center">
            <span class="hint-text" id="tt-opt-hint"></span>
            <button class="btn primary" id="tt-opt-save" type="button">保存设置</button>
          </div>
        </div>
        <div id="tt-opts" style="margin-top:14px"></div>
      </div>

      <div class="panel" style="padding:18px 20px;margin-top:16px">
        <div class="row" style="justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">崩溃报告</div>
            <div class="hint-text" style="margin-top:4px">游戏崩了会写进 <code>crash-reports</code>，这里直接读出来并给出可能原因</div>
          </div>
          <button class="btn" id="tt-crash-refresh" type="button">刷新</button>
        </div>
        <div id="tt-crash" style="margin-top:14px"></div>
      </div>

      <div class="panel" style="padding:18px 20px;margin-top:16px">
        <div class="row" style="justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">磁盘占用</div>
            <div class="hint-text" style="margin-top:4px">这个实例的模组 / 存档 / 资源包各占多少，C 盘吃紧时先看这里</div>
          </div>
          <button class="btn" id="tt-usage-refresh" type="button">重新统计</button>
        </div>
        <div id="tt-usage" style="margin-top:14px"></div>
      </div>
    `;

    const instSel = document.getElementById('tt-inst');
    if (instSel && window.enhanceSelect) enhanceSelect(instSel);
    instSel.onchange = () => {
      st.instId = instSel.value;
      st.doc = null;
      st.world = '';
      st.optDraft = {};
      document.getElementById('tt-doc').innerHTML = '';
      loadWorlds();
      loadShots();
      loadOptions();
      loadCrash();
      loadUsage();
    };

    document.getElementById('tt-scan').onclick = scanMods;
    document.getElementById('tt-shot-refresh').onclick = loadShots;
    document.getElementById('tt-opt-save').onclick = saveOptions;
    document.getElementById('tt-crash-refresh').onclick = loadCrash;
    document.getElementById('tt-usage-refresh').onclick = loadUsage;
    document.getElementById('tt-dp-import').onclick = importPack;
    document.getElementById('tt-sv-import').onclick = async () => {
      const { inst } = currentInstance();
      const r = await api.serverListImport(gameDirOf(inst));
      if (!r || r.cancelled) return;
      if (!r.ok) return toast(r.error || '导入失败', true);
      await refreshConfig();
      const box = document.getElementById('tt-sv');
      if (box) box.textContent = `当前收藏：${r.total} 个服务器`;
      toast(`读到 ${r.read} 个，新加入 ${r.added} 个`);
    };
    document.getElementById('tt-sv-export').onclick = async () => {
      const { inst } = currentInstance();
      const r = await api.serverListExport(gameDirOf(inst));
      if (!r || !r.ok) return r && r.cancelled ? null : toast((r && r.error) || '导出失败', true);
      toast(`已导出 ${r.count} 个服务器`);
    };

    loadWorlds();
    loadShots();
    loadOptions();
    loadCrash();
    loadUsage();
  }

  /* ---------------- Mod 体检 ---------------- */

  async function scanMods() {
    const { inst } = currentInstance();
    const dir = gameDirOf(inst);
    const box = document.getElementById('tt-doc');
    if (!box) return;
    box.innerHTML = '<div class="hint-text">正在读 mods 目录…</div>';
    try {
      const r = await api.modsDoctor(dir, (inst && inst.modLoader) || 'vanilla');
      st.doc = r;
      paintDoc(r);
    } catch (e) {
      box.innerHTML = `<div class="hint-text" style="color:var(--danger,#f87171)">扫描失败：${escapeHtml(e.message || e)}</div>`;
    }
  }

  function paintDoc(r) {
    const box = document.getElementById('tt-doc');
    if (!box) return;
    if (r.empty) {
      box.innerHTML = '<div class="hint-text">这个实例还没有 mods 目录，装过模组之后再来体检。</div>';
      return;
    }
    const chip = (label, n, tone) => `<span style="display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:7px;font-size:11.5px;border:1px solid var(--nr-line, rgba(255,255,255,.12));background:${tone || 'transparent'}">${label}<b style="font-weight:600">${n}</b></span>`;
    const issues = r.issues || [];
    const levelTone = { error: 'color:#fb7185', warn: 'color:#fbbf24', info: 'color:var(--text-dim)' };
    const list = issues.length
      ? issues.map((it, i) => `
        <div style="padding:11px 12px;border-radius:10px;border:1px solid var(--nr-hair-soft, rgba(255,255,255,.08));margin-top:8px">
          <div style="font-size:12.8px;font-weight:600;${levelTone[it.level] || ''}">${escapeHtml(it.title)}</div>
          <div class="hint-text" style="margin-top:4px;line-height:1.65">${escapeHtml(it.detail)}</div>
          <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">
            ${(it.activeFiles || it.files || []).map((f, j) => {
              const short = f.length > 22 ? f.slice(0, 20) + '…' : f;
              return `<button class="btn sm" data-doc-disable="${escapeHtml(f)}" data-idx="${i}_${j}" title="${escapeHtml(f)}" type="button">禁用 ${escapeHtml(short)}</button>`;
            }).join('')}
          </div>
        </div>`).join('')
      : `<div class="hint-text" style="margin-top:10px">没有发现问题：${r.enabled} 个启用模组，依赖齐全。</div>`;

    box.innerHTML = `
      <div class="row" style="gap:8px;flex-wrap:wrap">
        ${chip('共', r.total)}
        ${chip('启用', r.enabled)}
        ${chip('重复', r.summary.duplicate, r.summary.duplicate ? 'rgba(251,113,133,.12)' : '')}
        ${chip('缺前置', r.summary.missingDep, r.summary.missingDep ? 'rgba(251,113,133,.12)' : '')}
        ${chip('加载器', r.summary.loaderMismatch, r.summary.loaderMismatch ? 'rgba(251,191,36,.12)' : '')}
        ${chip('读不出', r.summary.broken, r.summary.broken ? 'rgba(251,191,36,.12)' : '')}
      </div>
      ${list}
    `;

    box.querySelectorAll('[data-doc-disable]').forEach((btn) => {
      btn.onclick = async () => {
        const file = btn.dataset.docDisable;
        const { inst } = currentInstance();
        btn.disabled = true;
        try {
          await api.modsEnable(gameDirOf(inst), file, false);
          toast(`已禁用 ${file}`);
          await scanMods();
        } catch (e) {
          btn.disabled = false;
          toast('禁用失败：' + (e.message || e), true);
        }
      };
    });
  }

  /* ---------------- 数据包 ---------------- */

  async function loadWorlds() {
    const { inst } = currentInstance();
    const sel = document.getElementById('tt-world');
    const box = document.getElementById('tt-dp');
    if (!sel || !box) return;
    box.innerHTML = '<div class="hint-text">正在列存档…</div>';
    try {
      const worlds = await api.datapackWorlds(gameDirOf(inst));
      if (!worlds.length) {
        sel.innerHTML = '<option value="">没有存档</option>';
        box.innerHTML = '<div class="hint-text">这个实例还没有存档，先进游戏或导入一个世界吧。</div>';
        return;
      }
      sel.innerHTML = worlds.map((w) => `<option value="${escapeHtml(w.name)}">${escapeHtml(w.name)}</option>`).join('');
      st.world = st.world && worlds.some((w) => w.name === st.world) ? st.world : worlds[0].name;
      sel.value = st.world;
      sel.onchange = () => { st.world = sel.value; loadDatapacks(); };
      loadDatapacks();
    } catch (e) {
      box.innerHTML = `<div class="hint-text">读存档失败：${escapeHtml(e.message || e)}</div>`;
    }
  }

  async function loadDatapacks() {
    const { inst } = currentInstance();
    const box = document.getElementById('tt-dp');
    if (!box || !st.world) return;
    box.innerHTML = '<div class="hint-text">正在读数据包…</div>';
    try {
      const r = await api.datapackList(gameDirOf(inst), st.world);
      st.dp = r.items || [];
      if (!r.items.length) {
        box.innerHTML = '<div class="hint-text">这个存档还没有数据包。可以点右上角「导入 .zip」。</div>';
        return;
      }
      box.innerHTML = r.items.map((d, i) => `
        <div class="row" style="justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;border:1px solid var(--nr-hair-soft, rgba(255,255,255,.08));margin-top:8px">
          <div style="min-width:0">
            <div style="font-size:12.8px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(d.name)}</div>
            <div class="hint-text" style="margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(d.description || '无描述')} · ${fmtSize(d.size)}${d.disabled ? ' · 已禁用' : ''}</div>
          </div>
          <div class="row" style="gap:6px;flex:none">
            <button class="btn sm" data-dp="${i}" data-act="toggle" type="button">${d.disabled ? '启用' : '禁用'}</button>
            <button class="btn sm danger" data-dp="${i}" data-act="del" type="button">删除</button>
          </div>
        </div>`).join('');
      box.querySelectorAll('[data-dp]').forEach((btn) => {
        btn.onclick = async () => {
          const d = st.dp[Number(btn.dataset.dp)];
          if (!d) return;
          const { inst } = currentInstance();
          try {
            if (btn.dataset.act === 'toggle') {
              await api.datapackSet(gameDirOf(inst), st.world, d.name, d.disabled);
            } else {
              if (!window.confirm(`删除数据包「${d.name}」？`)) return;
              await api.datapackRemove(gameDirOf(inst), st.world, d.name);
            }
            loadDatapacks();
          } catch (e) {
            toast('操作失败：' + (e.message || e), true);
          }
        };
      });
    } catch (e) {
      box.innerHTML = `<div class="hint-text">读数据包失败：${escapeHtml(e.message || e)}</div>`;
    }
  }

  async function importPack() {
    if (!st.world) return toast('先选一个存档', true);
    const { inst } = currentInstance();
    try {
      const r = await api.datapackImport(gameDirOf(inst), st.world);
      if (!r || r.cancelled) return;
      if (!r.ok) return toast(r.error || '导入失败', true);
      toast(`已导入 ${r.name}`);
      loadDatapacks();
    } catch (e) {
      toast('导入失败：' + (e.message || e), true);
    }
  }

  /* ---------------- 截图墙 ---------------- */

  async function loadShots() {
    const { inst } = currentInstance();
    const box = document.getElementById('tt-shots');
    if (!box) return;
    box.innerHTML = '<div class="hint-text">正在读截图目录…</div>';
    try {
      const items = await api.contentScreenshots(gameDirOf(inst));
      st.shots = items || [];
      if (!st.shots.length) {
        box.innerHTML = '<div class="hint-text">还没有截图。游戏里按 F2 就会存到 screenshots 目录。</div>';
        return;
      }
      box.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:10px">
          ${st.shots.map((s, i) => `
            <div style="border-radius:10px;overflow:hidden;border:1px solid var(--nr-hair-soft, rgba(255,255,255,.08));background:rgba(255,255,255,.03)">
              <div style="aspect-ratio:16/9;overflow:hidden;cursor:zoom-in" data-shot-view="${i}">
                <img src="${fileUrl(s.path)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block">
              </div>
              <div style="padding:7px 9px 8px">
                <div class="hint-text" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(s.name)}</div>
                <div class="row" style="gap:6px;margin-top:6px">
                  <button class="btn sm" data-shot-wall="${i}" type="button">设为壁纸</button>
                  <button class="btn sm danger" data-shot-del="${i}" type="button">删除</button>
                </div>
              </div>
            </div>`).join('')}
        </div>`;
      box.querySelectorAll('[data-shot-view]').forEach((el) => {
        el.onclick = () => viewShot(st.shots[Number(el.dataset.shotView)]);
      });
      box.querySelectorAll('[data-shot-del]').forEach((el) => {
        el.onclick = async () => {
          const s = st.shots[Number(el.dataset.shotDel)];
          if (!s || !window.confirm(`删除截图「${s.name}」？`)) return;
          const { inst } = currentInstance();
          try {
            await api.contentDelete(gameDirOf(inst), 'screenshots', s.name);
            toast('已删除');
            loadShots();
          } catch (e) {
            toast('删除失败：' + (e.message || e), true);
          }
        };
      });
      box.querySelectorAll('[data-shot-wall]').forEach((el) => {
        el.onclick = async () => {
          const s = st.shots[Number(el.dataset.shotWall)];
          if (!s) return;
          try {
            const d = await api.wallpaperSetPath(s.path);
            await api.configUpdate({
              wallpaperType: 'custom',
              wallpaperUrl: d.path,
              wallpaperKind: d.kind || 'image',
            });
            await refreshConfig();
            if (window.applyTheme) applyTheme();
            const bg = document.getElementById('bg-image');
            if (bg && d.url) { bg.src = d.url; bg.hidden = false; }
            toast('已把这张截图设为壁纸');
          } catch (e) {
            toast('设置壁纸失败：' + (e.message || e), true);
          }
        };
      });
    } catch (e) {
      box.innerHTML = `<div class="hint-text">读截图失败：${escapeHtml(e.message || e)}</div>`;
    }
  }

  function viewShot(s) {
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = `
      <div class="modal" style="width:min(92vw,1080px);padding:14px">
        <img src="${fileUrl(s.path)}" alt="" style="width:100%;max-height:74vh;object-fit:contain;border-radius:10px;display:block">
        <div class="row" style="justify-content:space-between;align-items:center;margin-top:10px;gap:10px">
          <div class="hint-text">${escapeHtml(s.name)} · ${fmtSize(s.size)} · ${fmtTime(s.mtime)}</div>
          <button class="btn" id="shot-close" type="button">关闭</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    const close = () => mask.remove();
    mask.querySelector('#shot-close').onclick = close;
    mask.onclick = (e) => { if (e.target === mask) close(); };
  }

  /* ---------------- 游戏内设置（options.txt） ---------------- */

  let optFields = [];
  let optDraft = {};

  function optValueLabel(field, value) {
    if (field.kind === 'seg') {
      const hit = (field.options || []).find(([v]) => v === String(value));
      return hit ? hit[1] : String(value);
    }
    if (field.unit) return `${value}${field.unit}`;
    if (field.key === 'gamma' || field.key === 'soundCategory_master') return `${Math.round(Number(value) * 100)}%`;
    if (field.kind === 'switch') return value ? '开' : '关';
    return String(value);
  }

  async function loadOptions() {
    const box = document.getElementById('tt-opts');
    const hint = document.getElementById('tt-opt-hint');
    const saveBtn = document.getElementById('tt-opt-save');
    if (!box) return;
    const { inst } = currentInstance();
    const gd = gameDirOf(inst);
    if (!gd) {
      box.innerHTML = '<div class="empty-tip">先在上方选一个实例</div>';
      return;
    }
    let r;
    try { r = await api.optionsRead(gd); } catch (e) {
      box.innerHTML = `<div class="empty-tip">读取失败：${escapeHtml(e.message)}</div>`;
      return;
    }
    optFields = r.fields || [];
    optDraft = {};
    if (hint) hint.textContent = r.exists ? '已读取 options.txt' : '还没有 options.txt，保存后会新建';
    if (saveBtn) saveBtn.disabled = false;

    box.style.display = 'grid';
    box.style.gridTemplateColumns = 'repeat(auto-fill,minmax(320px,1fr))';
    box.style.columnGap = '30px';
    box.style.rowGap = '0';
    box.innerHTML = optFields.map((f) => {
      const v = r.values[f.key];
      const label = `<div style="min-width:0">
        <div style="font-size:12.5px;font-weight:600;letter-spacing:-.01em">${escapeHtml(f.label)}</div>
        ${f.hint ? `<div class="hint-text" style="font-size:11px;margin-top:1px;line-height:1.4;max-width:196px">${escapeHtml(f.hint)}</div>` : ''}
      </div>`;
      const row = (ctl, extra = '') => `<div class="row" style="justify-content:space-between;align-items:center;gap:12px;min-height:48px;padding:2px 0;border-bottom:1px solid rgba(255,255,255,.045)">${label}<div class="row" style="gap:8px;align-items:center;flex:none">${ctl}${extra}</div></div>`;
      if (f.kind === 'range') {
        const val = `<span class="hint-text" id="tt-opt-v-${f.key}" style="min-width:56px;text-align:right;font-variant-numeric:tabular-nums">${optValueLabel(f, v)}</span>`;
        return row(`<input class="input" type="range" data-okey="${f.key}" min="${f.min}" max="${f.max}" step="${f.step || 1}" value="${v}" style="width:132px;padding:0">`, val);
      }
      if (f.kind === 'switch') {
        return row(`<label class="switch"><input type="checkbox" data-okey="${f.key}"${v ? ' checked' : ''}><span class="slider"></span></label>`);
      }
      const val = `<span class="hint-text" id="tt-opt-v-${f.key}" style="min-width:44px;text-align:right"></span>`;
      const segs = `<div class="seg-group" style="display:inline-flex;flex-wrap:wrap">
        ${(f.options || []).map(([ov, ol]) => `<button class="seg${String(v) === ov ? ' active' : ''}" type="button" data-okey="${f.key}" data-oval="${ov}">${escapeHtml(ol)}</button>`).join('')}
      </div>`;
      // 枚举的当前值由高亮按钮本身表达，右侧不再重复一遍文字
      return row(segs, val);
    }).join('');

    box.querySelectorAll('[data-okey]').forEach((el) => {
      if (el.tagName === 'INPUT' && el.type === 'range') {
        el.oninput = () => {
          optDraft[el.dataset.okey] = Number(el.value);
          const lab = box.querySelector(`#tt-opt-v-${el.dataset.okey}`);
          const f = optFields.find((x) => x.key === el.dataset.okey);
          if (lab && f) lab.textContent = optValueLabel(f, Number(el.value));
        };
      } else if (el.tagName === 'INPUT') {
        el.onchange = () => { optDraft[el.dataset.okey] = el.checked; };
      } else {
        el.onclick = () => {
          optDraft[el.dataset.okey] = el.dataset.oval;
          const sibs = box.querySelectorAll(`.seg[data-okey="${el.dataset.okey}"]`);
          sibs.forEach((b) => b.classList.toggle('active', b === el));
          const lab = box.querySelector(`#tt-opt-v-${el.dataset.okey}`);
          const f = optFields.find((x) => x.key === el.dataset.okey);
          if (lab && f) lab.textContent = optValueLabel(f, el.dataset.oval);
        };
      }
    });
  }

  async function saveOptions() {
    const { inst } = currentInstance();
    const gd = gameDirOf(inst);
    if (!gd) return toast('先选一个实例', true);
    const keys = Object.keys(optDraft);
    if (!keys.length) return toast('还没有改动');
    const btn = document.getElementById('tt-opt-save');
    if (btn) btn.disabled = true;
    try {
      const r = await api.optionsApply(gd, optDraft);
      optDraft = {};
      toast(`已写入 ${r.count} 项，进游戏生效`);
      const hint = document.getElementById('tt-opt-hint');
      if (hint) hint.textContent = '已保存 · 游戏运行时改动会被退出时的写回覆盖';
    } catch (e) {
      toast('保存失败：' + (e.message || e), true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ---------------- 崩溃报告 ---------------- */

  async function loadCrash() {
    const box = document.getElementById('tt-crash');
    if (!box) return;
    const { inst } = currentInstance();
    const gd = gameDirOf(inst);
    if (!gd) { box.innerHTML = '<div class="empty-tip">先在上方选一个实例</div>'; return; }
    box.innerHTML = '<div class="hint-text">读取中…</div>';
    let list = [];
    try { list = await api.crashList(gd); } catch (e) {
      box.innerHTML = `<div class="empty-tip">读取失败：${escapeHtml(e.message)}</div>`;
      return;
    }
    if (!list.length) {
      box.innerHTML = '<div class="empty-tip">没有崩溃记录，说明最近没崩过（或崩溃报告被清理了）</div>';
      return;
    }
    box.innerHTML = list.slice(0, 8).map((f) => `
      <div class="row" style="justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;border:1px solid var(--nr-hair-soft, rgba(255,255,255,.08));margin-bottom:8px">
        <div style="min-width:0">
          <div style="font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(f.name)}</div>
          <div class="hint-text" style="margin-top:2px">${fmtTime(f.mtime)} · ${fmtSize(f.size)}</div>
        </div>
        <div class="row" style="gap:6px">
          <button class="btn sm" data-cact="open" data-cfile="${escapeHtml(f.path)}">打开</button>
          <button class="btn sm primary" data-cact="analyze" data-cfile="${escapeHtml(f.path)}">分析</button>
        </div>
      </div>`).join('') + '<div id="tt-crash-detail"></div>';

    box.querySelectorAll('[data-cact]').forEach((btn) => {
      btn.onclick = async () => {
        const file = btn.dataset.cfile;
        if (btn.dataset.cact === 'open') { api.openPath(file); return; }
        const detail = document.getElementById('tt-crash-detail');
        if (!detail) return;
        detail.innerHTML = '<div class="hint-text">正在解析…</div>';
        try {
          const a = await api.crashAnalyze(file);
          detail.innerHTML = `
            <div style="margin-top:10px;padding:14px;border-radius:12px;border:1px solid var(--nr-hair-soft, rgba(255,255,255,.1));background:rgba(255,255,255,.04)">
              <div style="font-size:13px;font-weight:600">${escapeHtml(a.description || a.exception || '未识别到描述')}</div>
              <div class="hint-text" style="margin-top:6px">${a.version ? 'MC ' + escapeHtml(a.version) : ''}${a.loader ? ' · ' + escapeHtml(a.loader) : ''}</div>
              ${a.topFrame ? `<div class="hint-text" style="margin-top:6px;font-family:ui-monospace,Menlo,Consolas,monospace;word-break:break-all">${escapeHtml(a.topFrame)}</div>` : ''}
              ${a.hints.length ? a.hints.map((h) => `<div style="margin-top:10px"><div style="font-size:12.5px;font-weight:600">${escapeHtml(h.title)}</div><ul style="margin:6px 0 0 18px;padding:0;font-size:12px;line-height:1.65">${h.tips.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul></div>`).join('') : '<div class="hint-text" style="margin-top:10px">没匹配到已知问题，可以点「打开」直接看原文，或用页面里的 AI 分析。</div>'}
              ${a.namedMods && a.namedMods.length ? `<div class="hint-text" style="margin-top:10px">报错里点名的模组：${a.namedMods.map((m) => `<b>${escapeHtml(m)}</b>`).join('、')}</div>` : ''}
            </div>`;
        } catch (e) {
          detail.innerHTML = `<div class="empty-tip">解析失败：${escapeHtml(e.message)}</div>`;
        }
      };
    });
  }

  /* ---------------- 磁盘占用 ---------------- */

  async function loadUsage() {
    const box = document.getElementById('tt-usage');
    if (!box) return;
    const { inst } = currentInstance();
    const gd = gameDirOf(inst);
    if (!gd) { box.innerHTML = '<div class="empty-tip">先在上方选一个实例</div>'; return; }
    box.innerHTML = '<div class="hint-text">统计中…（大目录可能要一两秒）</div>';
    let r;
    try { r = await api.instancesUsage(gd); } catch (e) {
      box.innerHTML = `<div class="empty-tip">统计失败：${escapeHtml(e.message)}</div>`;
      return;
    }
    if (!r.exists) { box.innerHTML = '<div class="empty-tip">这个目录还不存在</div>'; return; }
    const max = Math.max(1, ...r.parts.map((p) => p.size));
    box.innerHTML = `
      <div class="row" style="justify-content:space-between;align-items:baseline;margin-bottom:10px">
        <span style="font-size:13px;font-weight:600">合计 ${fmtSize(r.total)}</span>
        <span class="hint-text" style="word-break:break-all">${escapeHtml(r.gameDir)}</span>
      </div>
      ${r.parts.map((p) => `
        <div class="row" style="gap:10px;align-items:center;margin-bottom:6px">
          <span style="width:64px;font-size:12px;flex:none">${escapeHtml(p.label)}</span>
          <div style="flex:1;height:6px;border-radius:3px;background:rgba(255,255,255,.08);overflow:hidden">
            <div style="height:100%;width:${Math.round((p.size / max) * 100)}%;background:linear-gradient(90deg,#8b5cf6,#ec4899);border-radius:3px"></div>
          </div>
          <span class="hint-text" style="width:78px;text-align:right;flex:none">${fmtSize(p.size)}</span>
        </div>`).join('')}`;
  }

  /* ---------------- 设置页追加块 ---------------- */

  function settingsExtra(pageEl) {
    if (!pageEl || pageEl.querySelector('#tt-set')) return;
    const box = document.createElement('div');
    box.id = 'tt-set';
    box.innerHTML = `
      <div class="panel" style="padding:20px;margin-top:16px">
        <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">定时自动备份</div>
        <div class="hint-text" style="margin-top:4px">按间隔把当前实例的存档复制到备份位置，超出份数的旧备份自动清掉</div>

        <div class="field" style="margin-top:14px">
          <label style="margin-bottom:4px">备份位置</label>
          <div class="row" style="gap:10px;align-items:center;flex-wrap:wrap">
            <input class="input" id="tt-bk-dir" readonly style="flex:1;min-width:240px" placeholder="默认：游戏目录\\backups">
            <button class="btn" id="tt-bk-dir-pick" type="button">选择文件夹 / 盘符</button>
            <button class="btn ghost" id="tt-bk-dir-reset" type="button">用默认</button>
          </div>
          <div class="hint-text" style="margin-top:6px">可放到 D:\\星云启动器备份 等任意盘符；选盘符根目录会自动建「星云启动器备份」子文件夹</div>
        </div>

        <div class="row" style="gap:22px;margin-top:14px;flex-wrap:wrap;align-items:center">
          <div class="row" style="gap:8px;align-items:center">
            <label class="switch"><input type="checkbox" id="tt-bk-on"><span class="slider"></span></label>
            <span style="font-size:12.5px">开启自动备份</span>
          </div>
          <div class="field" style="margin:0">
            <label style="margin-bottom:4px">间隔</label>
            <select class="input" id="tt-bk-interval" style="width:120px">
              <option value="2">每 2 小时</option>
              <option value="6">每 6 小时</option>
              <option value="12">每 12 小时</option>
              <option value="24">每天</option>
            </select>
          </div>
          <div class="field" style="margin:0">
            <label style="margin-bottom:4px">每个存档保留</label>
            <input class="input" type="number" id="tt-bk-keep" min="1" max="30" style="width:88px">
          </div>
          <div class="row" style="gap:8px;align-items:center">
            <label class="switch"><input type="checkbox" id="tt-bk-exit"><span class="slider"></span></label>
            <span style="font-size:12.5px">退出启动器时补一份</span>
          </div>
        </div>

        <div class="row" style="gap:10px;margin-top:12px;align-items:center;flex-wrap:wrap">
          <button class="btn" id="tt-bk-now" type="button">立即备份一次</button>
          <span class="hint-text" id="tt-bk-hint">上次：—</span>
        </div>
      </div>

      <div class="panel" style="padding:20px;margin-top:16px">
        <div class="row" style="justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div>
            <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">下载源（逐项）</div>
            <div class="hint-text" style="margin-top:4px">版本清单 / 依赖库 / 资源文件可以各走各的源；选「自动」会按测速结果挑一个能真正下载的源</div>
          </div>
          <button class="btn" id="tt-mirror-test" type="button">测速</button>
        </div>
        <div id="tt-mirror-rows" class="row" style="gap:10px;margin-top:14px;flex-wrap:wrap"></div>
        <div class="hint-text" id="tt-mirror-hint" style="margin-top:10px"></div>
      </div>

      <div class="panel" style="padding:20px;margin-top:16px">
        <div style="font-size:14px;font-weight:600;letter-spacing:-.01em">全局快捷键</div>
        <div class="hint-text" style="margin-top:4px">启动器最小化 / 被游戏盖住时也能用；留空表示不注册</div>
        <div class="row" style="gap:14px;margin-top:14px;flex-wrap:wrap;align-items:flex-end">
          <div class="field" style="margin:0">
            <label style="margin-bottom:4px">显示 / 隐藏启动器</label>
            <input class="input" id="tt-hk-toggle" placeholder="Ctrl+Alt+N" style="width:200px">
          </div>
          <div class="field" style="margin:0">
            <label style="margin-bottom:4px">快速启动当前实例</label>
            <input class="input" id="tt-hk-launch" placeholder="Ctrl+Alt+L" style="width:200px">
          </div>
          <button class="btn primary" id="tt-hk-save" type="button">保存</button>
          <button class="btn ghost" id="tt-hk-clear" type="button">全部清除</button>
        </div>
        <div class="hint-text" id="tt-hk-hint" style="margin-top:10px">写法示例：Ctrl+Alt+N、F9、Shift+F10</div>
      </div>
    `;
    pageEl.appendChild(box);

    const onEl = box.querySelector('#tt-bk-on');
    const intervalEl = box.querySelector('#tt-bk-interval');
    const keepEl = box.querySelector('#tt-bk-keep');
    const exitEl = box.querySelector('#tt-bk-exit');
    const hint = box.querySelector('#tt-bk-hint');
    const dirEl = box.querySelector('#tt-bk-dir');
    const dirPick = box.querySelector('#tt-bk-dir-pick');
    const dirReset = box.querySelector('#tt-bk-dir-reset');

    api.autoBackupOpts().then((o) => {
      onEl.checked = !!o.enabled;
      intervalEl.value = String(o.intervalHours || 6);
      keepEl.value = String(o.keep || 5);
      exitEl.checked = o.onExit !== false;
      dirEl.value = o.backupDir || '';
      hint.textContent = o.lastRunAt ? `上次：${fmtTime(o.lastRunAt)}` : '上次：还没有备份过';
    }).catch(() => {});

    const save = async () => {
      try {
        const o = await api.autoBackupSave({
          enabled: onEl.checked,
          intervalHours: Number(intervalEl.value) || 6,
          keep: Number(keepEl.value) || 5,
          onExit: exitEl.checked,
          backupDir: String(dirEl.value || '').trim(),
        });
        if (o && o.backupDir) dirEl.value = o.backupDir;
        toast('自动备份设置已保存');
      } catch (e) {
        toast('保存失败：' + (e.message || e), true);
      }
    };
    onEl.onchange = save;
    intervalEl.onchange = save;
    keepEl.onchange = save;
    exitEl.onchange = save;
    dirPick.onclick = async () => {
      try {
        const dir = await api.pickDir();
        if (!dir) return;
        dirEl.value = dir;
        await save();
      } catch (e) {
        toast('选择目录失败：' + (e.message || e), true);
      }
    };
    dirReset.onclick = async () => {
      dirEl.value = '';
      await save();
    };

    box.querySelector('#tt-bk-now').onclick = async () => {
      const btn = box.querySelector('#tt-bk-now');
      btn.disabled = true;
      try {
        const r = await api.autoBackupRun();
        if (!r.ok) {
          toast(r.running ? '游戏正在运行，先退出游戏再备份' : (r.error || '备份失败'), true);
        } else {
          toast(`已备份 ${r.count} 个存档${r.removed ? `，清理 ${r.removed} 份旧备份` : ''}`);
          hint.textContent = `上次：${fmtTime(Date.now())}`;
        }
      } catch (e) {
        toast('备份失败：' + (e.message || e), true);
      } finally {
        btn.disabled = false;
      }
    };

    paintMirror(box).catch(() => {});
    paintHotkeys(box).catch(() => {});
  }

  async function paintHotkeys(box) {
    const toggleEl = box.querySelector('#tt-hk-toggle');
    const launchEl = box.querySelector('#tt-hk-launch');
    const hint = box.querySelector('#tt-hk-hint');
    if (!toggleEl || !launchEl) return;
    const show = (msg) => { if (hint) hint.textContent = msg; };

    try {
      const r = await api.hotkeysGet();
      toggleEl.value = (r.hotkeys && r.hotkeys.toggle) || '';
      launchEl.value = (r.hotkeys && r.hotkeys.launch) || '';
    } catch { /* 老配置没有这个键就当空 */ }

    const save = async () => {
      const btn = box.querySelector('#tt-hk-save');
      if (btn) btn.disabled = true;
      try {
        const r = await api.hotkeysSet({ toggle: toggleEl.value, launch: launchEl.value });
        if (r.failed && r.failed.length) {
          show('这些没注册成功：' + r.failed.map((f) => `${f.accel}（${f.error}）`).join('、'));
          toast('部分快捷键没生效，换个组合试试', true);
        } else {
          show(`已保存${toggleEl.value || launchEl.value ? '，切到游戏里也能用' : '（都留空 = 不注册）'}`);
          toast('快捷键已保存');
        }
      } catch (e) {
        show('保存失败：' + (e.message || e));
      } finally {
        if (btn) btn.disabled = false;
      }
    };

    box.querySelector('#tt-hk-save').onclick = save;
    box.querySelector('#tt-hk-clear').onclick = async () => {
      toggleEl.value = '';
      launchEl.value = '';
      await save();
    };
  }

  async function paintMirror(box) {
    const rows = box.querySelector('#tt-mirror-rows');
    const hint = box.querySelector('#tt-mirror-hint');
    if (!rows) return;
    const cur = await api.mirrorSources();
    const groups = [
      ['versions', '版本清单'],
      ['libraries', '依赖库'],
      ['assets', '资源文件'],
    ];
    rows.innerHTML = groups.map(([key, label]) => `
      <div style="flex:1;min-width:230px;padding:12px;border-radius:10px;border:1px solid var(--nr-hair-soft, rgba(255,255,255,.08))">
        <div style="font-size:12.5px;font-weight:600">${label}</div>
        <div class="seg-group" style="margin-top:8px;display:inline-flex">
          <button class="seg ${cur[key] === 'auto' ? 'active' : ''}" data-mg="${key}" data-ms="auto" type="button">自动</button>
          <button class="seg ${cur[key] === 'bmcl' ? 'active' : ''}" data-mg="${key}" data-ms="bmcl" type="button">BMCLAPI</button>
          <button class="seg ${cur[key] === 'official' ? 'active' : ''}" data-mg="${key}" data-ms="official" type="button">官方</button>
        </div>
        <div class="hint-text" style="margin-top:6px;font-size:11.5px" data-mh="${key}"></div>
      </div>`).join('');

    const tipOf = (s) => (s === 'auto' ? '按测速结果自动挑' : (s === 'bmcl' ? '国内加速节点' : 'Mojang 原站'));
    const paintTips = () => {
      groups.forEach(([key]) => {
        const tip = rows.querySelector(`[data-mh="${key}"]`);
        if (tip) tip.textContent = tipOf(cur[key]);
      });
    };
    paintTips();
    rows.querySelectorAll('[data-mg]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          const next = await api.mirrorSetSource(btn.dataset.mg, btn.dataset.ms);
          Object.assign(cur, next);
          rows.querySelectorAll(`[data-mg="${btn.dataset.mg}"]`).forEach((b) => {
            b.classList.toggle('active', b.dataset.ms === next[btn.dataset.mg]);
          });
          paintTips();
          toast('下载源已切换');
        } catch (e) {
          toast('切换失败：' + (e.message || e), true);
        }
      };
    });

    box.querySelector('#tt-mirror-test').onclick = async () => {
      const btn = box.querySelector('#tt-mirror-test');
      btn.disabled = true;
      hint.textContent = '正在测速（清单 + 真实下载）…';
      try {
        const r = await api.mirrorProbe();
        const fmtMeta = (x) => (x && x.ok ? `清单 ${x.ms}ms` : '清单打不开');
        const fmtDl = (x) => {
          if (!x || !x.sample) return '下载 —';
          if (!x.sample.ok) return '下载不通';
          const kb = x.sample.kbps || 0;
          return kb >= 1024 ? `下载 ${(kb / 1024).toFixed(1)} MB/s` : `下载 ${kb} KB/s`;
        };
        const rec = r.recommend
          ? ` · 建议用 <b>${r.recommend === 'bmcl' ? 'BMCLAPI' : '官方'}</b>`
          : ' · 两边下载都不通，稍后再试';
        hint.innerHTML = `官方：${fmtMeta(r.official)}，${fmtDl(r.official)}`
          + ` ｜ BMCLAPI：${fmtMeta(r.bmcl)}，${fmtDl(r.bmcl)}${rec}`;
      } catch (e) {
        hint.textContent = '测速失败：' + (e.message || e);
      } finally {
        btn.disabled = false;
      }
    };
  }

  /* ---------------- 注册 ---------------- */

  window.registerFeatPage(PAGE, render);
  window.__onHook('pageRendered', function (page, pageEl) {
    if (page === 'settings') {
      try { settingsExtra(pageEl); } catch (e) { console.error('[tools] 设置扩展失败', e); }
    }
  });

  // 自动备份完成时给一条轻提示（不打断手头操作）
  if (window.api && api.onAutoBackupDone) {
    api.onAutoBackupDone((p) => {
      try { if (p && p.text) toast(p.text); } catch { /* 提示失败忽略 */ }
    });
  }
})();
