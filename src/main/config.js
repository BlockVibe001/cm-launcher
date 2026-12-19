const fs = require('fs');
const path = require('path');
const { app } = require('electron');

let configPath = null;
let cache = null;
let lastSnapshotAt = 0;
let lastInstanceCount = null;

function snapshotConfig(force) {
  try {
    if (!configPath || !fs.existsSync(configPath)) return;
    // 永远保留「上一次」配置，任何一次误写都能退回一步
    fs.copyFileSync(configPath, `${configPath}.bak`);
    const now = Date.now();
    const count = Object.keys((cache && cache.instances) || {}).length;
    // 定时快照 + 实例数量突然减少时立即快照：覆盖「实例被清空」这种事故
    const countDropped = lastInstanceCount !== null && count < lastInstanceCount;
    if (force || countDropped || now - lastSnapshotAt > 5 * 60 * 1000) {
      const dir = path.join(app.getPath('userData'), 'config-backups');
      fs.mkdirSync(dir, { recursive: true });
      const d = new Date();
      const name = `config-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}.json`;
      fs.copyFileSync(configPath, path.join(dir, name));
      const files = fs.readdirSync(dir).filter((f) => /^config-.*\.json$/.test(f)).sort();
      while (files.length > 30) {
        const old = files.shift();
        try { fs.unlinkSync(path.join(dir, old)); } catch (_) {}
      }
      lastSnapshotAt = now;
    }
    lastInstanceCount = count;
  } catch (_) { /* 备份失败不能阻断正常保存 */ }
}

function defaults() {
  return {
    gameDir: path.join(app.getPath('appData'), '.minecraft'),
    javaPath: '',
    minMemory: 512,
    maxMemory: 4096,
    autoMemory: true,           // 每次启动按物理内存 + 模组数量自动计算 -Xmx
    width: 854,
    height: 480,
    jvmArgs: '',
    speedBoost: true,           // 游戏加速：自适应堆 + G1 调优参数 + 提升进程优先级
    autostart: false,           // 开机自启（写入系统登录项）
    // 全局快捷键（Electron accelerator 语法，留空 = 不注册）
    hotkeys: { toggle: '', launch: '' },
    aiCrash: true,              // 崩溃归因弹窗里显示「AI 分析」按钮
    mirror: 'bmcl',
    showSnapshots: false,
    // 下载并发线程数（同时进行的 HTTP 下载数），1–256
    downloadThreads: 64,
    selectedInstance: 'default',
    instances: {
      default: {
        name: '默认',
        versionId: '',
        // 空串 = 跟随全局 gameDir。早先这里快照了 %APPDATA%\.minecraft，
        // 用户在设置里把全局目录改到别的盘后，默认实例仍指向 C 盘旧路径，
        // 游戏文件就照样下载到 C 盘（「设置改了不生效」的根因）。
        gameDir: '',
        modLoader: 'vanilla',
        loaderVersion: '',
        javaPath: '',
        memory: null,
        jvmArgs: '',
        icon: '⛏',
      },
    },
    account: null,
    accounts: [],   // 保存的多账号列表
    skinHistory: [], // 最近用过的皮肤 [{path,name,t}]，点击即可重新使用
    // UI 主题
    accent: 'axolotl',
    theme: 'oled',              // 外观模式：dark 深色 | light 浅色 | oled 纯黑 | system 跟随系统
    // 背景（设置页可选）
    wallpaperType: 'builtin',   // builtin 内置渐变 | custom 用户上传 | dynamic 内置动态 | none 无壁纸
    wallpaperUrl: '',           // 自定义背景文件绝对路径
    wallpaperKind: '',          // image 静态图 | animated 动图 | video 视频 | live 实况照片
    wallpaperLive: '',          // 实况照片抽出的视频路径（可空）
    wallpaperDynamic: '',       // 内置动态壁纸 id（aurora / nebula / breathe / grid / liquid / flow）
    wallpaperPerfAuto: true,    // 低性能模式：帧耗时持续超标时自动降级为静帧
    // 界面外观偏好（设置页可实时调整）
    ui: {
      glassLevel: 74,     // 液态玻璃通透度 0–100；74 对应「透明」档
      glassMaterial: 'clear',  // 材质档：custom 自定义 | clear 透明 | acrylic 亚克力 | solid 不透明
      glassAuto: true,    // 窗口失焦时自动省电
      density: 'normal',  // 界面密度：compact | normal | cozy
      aura: 'std',        // 背景氛围光斑：off | soft | std | strong
      renderer: 'desktop', // 界面渲染器：desktop 桌面 | mobile 手机适配
    },
    servers: [],
    // 一键开服（独立服务端）：userData/servers/<id>/ 下的服务器清单
    localServers: [],
    // EasyTier 联机用的公共共享节点（留空则用内置候选）
    easytierNodes: [],
    // 内置浏览器：下载落地方式 auto 自动分流 | ask 每次询问 | queue 只存下载目录
    browserDownloadMode: 'auto',
    browserBookmarks: null,     // null = 还没调过，用内置的默认收藏栏
    // 皮肤站列表
    skinStations: [
      { name: 'LittleSkin', authUrl: 'https://littleskin.cn/api/yggdrasil' },
      { name: 'BlessingSkin 自建', authUrl: '' },
    ],
    activeSkinStation: 'LittleSkin',
    // Axolotl 实验室
    ai: {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini',
    },
    recentSchematics: [],   // 最近预览的投影文件
    recipeNamespace: 'cm_craft',
    recipePackFormat: 15,
    // 首页桌面
    homeMode: 'widget',   // 'simple' 简洁列表 | 'widget' 小组件桌面
    launchTarget: 'java', // 首页启动目标：java | bedrock（重启后保持）
    bedrockKind: 'stable',// 基岩版启动版本：stable 正式版 | preview 预览版
    homeWidgets: [
      { id: 'greeting', visible: true, span: 2 },
      { id: 'pinnedInstances', visible: true, span: 1 },
      { id: 'pinnedWorlds', visible: true, span: 1 },
      { id: 'pinnedServers', visible: true, span: 1 },
      { id: 'recentWorlds', visible: true, span: 1 },
      { id: 'calendar', visible: true, span: 1 },
      { id: 'news', visible: true, span: 1 },
      { id: 'stats', visible: true, span: 2 },
    ],
    // 启动器自更新：更新地址由玩家自己填，留空则不检查
    update: {
      // 正式版 / 测试版各用各的更新地址，互不影响。
      // 留空时主进程回退到不同的官方 GitHub 接口（latest / 全量列表）。
      urlStable: '',
      urlBeta: '',
      // 安卓专用更新地址：独立于 Windows 正式版/测试版，避免版本号互相覆盖
      urlAndroid: '',
      // 本机更新源目录；留空用 <userData>/更新源/正式、/测试 与 /安卓
      sourceStable: '',
      sourceBeta: '',
      sourceAndroid: '',
      channel: 'stable',   // stable = 正式版，beta = 测试版，android = 安卓专用
      autoCheck: true,
      lastCheckAt: 0,
    },
    pinned: { instances: [], servers: [], worlds: [] },
    playLog: {},   // { 'YYYY-MM-DD': { total: n, instances: { id: {name, count} } } }
    newsCache: null,
    newsCacheAt: 0,
    // 实验功能：通知浮岛（顶部正中弹出的液态玻璃胶囊）
    islandEnabled: false,
    // 通知浮岛垂直偏移（px）：负数上移、正数下移，默认 -10（比旧的 16px 再上移 10px）
    notifyOffsetY: -10,
    // 通知分类开关：只控制启动器内的浮岛提示，游戏退出的系统通知由 notifyOnExit 控制
    notifyTypes: { download: true, launch: true, exit: true, system: true },
    // 按天游玩记录：{ 'YYYY-MM-DD': { seconds, launches, crashes, instances } }
    playDaily: {},
    // 插件：disabled 里是用户手动停用的插件 id
    plugins: { disabled: [] },
    // 云同步（WebDAV）：密码单独加密存在 sync-credentials.json，不进入这里
    sync: { url: '', username: '', includeSaves: false, lastSyncAt: 0 },
    // 云端备份：先完整实现后端，入口默认锁住（enabled=false），仅用于开发验证
    cloudBackup: { enabled: false, lastBackupAt: 0 },
    // 定时自动备份：默认关闭，开启后按 intervalHours 备份当前实例存档，保留 keep 份
    autoBackup: { enabled: false, intervalHours: 6, keep: 5, onExit: true, lastRunAt: 0 },
    // 逐项镜像源（versions / libraries / assets）；没设过的分组回退到 mirror 总开关
    mirrors: {},
  };
}

function ensure() {
  if (cache) return cache;
  configPath = path.join(app.getPath('userData'), 'config.json');
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    // 首次或损坏
  }
  // 玩家主动删掉默认实例后，deepMerge 会把 defaults 里的 default 再合回来（重启复活）。
  // 因此记住「配置里存在 instances、但没有 default 键」这种情形，合并完再把它删掉。
  const stored = data.instances;
  const defaultRemoved = stored && typeof stored === 'object' && !Array.isArray(stored)
    && !Object.prototype.hasOwnProperty.call(stored, 'default');

  cache = deepMerge(defaults(), data);
  sanitize(cache);
  if (defaultRemoved) delete cache.instances.default;

  // selectedInstance 兜底：指向已删除实例时落到剩余第一个，全删光则置空。
  const ids = Object.keys(cache.instances || {});
  if (!ids.includes(cache.selectedInstance)) cache.selectedInstance = ids[0] || '';
  return cache;
}

/**
 * 老版本配置文件里可能留着已经废弃或非法的取值（deepMerge 会把它们保留下来），
 * 这里统一纠正，避免旧配置把界面带偏。
 */
function sanitize(c) {
  const THEMES = ['dark', 'light', 'oled', 'system'];
  if (!THEMES.includes(c.theme)) c.theme = 'dark';

  const ui = c.ui || {};
  if (!['compact', 'normal', 'cozy'].includes(ui.density)) ui.density = 'normal';
  if (!['off', 'soft', 'std', 'strong'].includes(ui.aura)) ui.aura = 'std';
  if (!['desktop', 'mobile'].includes(ui.renderer)) ui.renderer = 'desktop';
  const g = Number(ui.glassLevel);
  ui.glassLevel = Number.isFinite(g) ? Math.max(0, Math.min(100, Math.round(g))) : 55;
  // 档位只认这四个；早期版本叫 transparent 的那个档现在叫 clear（透明），
  // 老配置里认不出来的值一律回落「自定义」，由滑杆值继续生效，画面不会突变。
  if (!['custom', 'clear', 'acrylic', 'solid'].includes(ui.glassMaterial)) ui.glassMaterial = 'custom';
  // 档位与滑杆值必须自洽：滑杆被拖到别的值就说明已经是「自定义」了。
  // 否则会留下「档位写不透明、实际 59% 通透」这种自相矛盾的配置（模糊倍率也会跟着错）。
  const PRESET_G = { clear: 100, acrylic: 45, solid: 4 };
  if (ui.glassMaterial !== 'custom' && PRESET_G[ui.glassMaterial] !== ui.glassLevel) ui.glassMaterial = 'custom';
  ui.glassAuto = ui.glassAuto !== false;
  delete ui.glass;               // 旧的字符串档位，已被 glassLevel 取代
  c.ui = ui;

  // 登录列表兜底：老版本 / 更新以后可能只有 account 却没把它记进 accounts 列表，
  // 这样「已保存账号」里就选不到它，只能重新登录。这里统一补齐，保证登录不丢。
  if (!Array.isArray(c.accounts)) c.accounts = [];
  if (!Array.isArray(c.skinHistory)) c.skinHistory = [];
  if (c.account && typeof c.account === 'object' && c.account.uuid
    && !c.accounts.some((a) => a && a.uuid === c.account.uuid)) {
    c.accounts.push(c.account);
  }

  // 皮肤站地址纠错：早期版本把 LittleSkin 的接口误写成了 mcskin.littleservice.cn，
  // 那个地址下的 /api/yggdrasil/authserver/authenticate 返回 404，登录时只看到一句
  // 「Not Found」。老配置会把错误地址一直留着（deepMerge 保留已存数组），这里统一改回官方地址。
  if (Array.isArray(c.skinStations)) {
    for (const s of c.skinStations) {
      if (s && typeof s.authUrl === 'string' && /littleservice\.cn/i.test(s.authUrl)) {
        s.authUrl = 'https://littleskin.cn/api/yggdrasil';
      }
    }
  }

  c.speedBoost = c.speedBoost !== false;
  c.aiCrash = c.aiCrash !== false;
  c.autostart = c.autostart === true;
  // 并发线程数：旧配置没有这个键时给默认值；非法值收敛到 1–256
  const dt = parseInt(c.downloadThreads, 10);
  c.downloadThreads = Number.isFinite(dt) ? Math.max(1, Math.min(256, dt)) : 64;

  // 默认实例必须跟随全局游戏目录：旧配置里它存着 C 盘旧路径的快照，
  // 会把全局目录的修改「吃掉」。值等于旧默认路径时一律清空交回全局。
  const insts = c.instances || {};
  const def = insts.default;
  if (def && def.gameDir === path.join(app.getPath('appData'), '.minecraft')) {
    def.gameDir = '';
  }

  c.islandEnabled = c.islandEnabled === true;
  const no = parseInt(c.notifyOffsetY, 10);
  c.notifyOffsetY = Number.isFinite(no) ? Math.max(-40, Math.min(40, no)) : -10;
  // 老配置没有 notifyTypes 时默认全开，升级后不会突然少掉提示
  const nt = c.notifyTypes || {};
  c.notifyTypes = {
    download: nt.download !== false,
    launch: nt.launch !== false,
    exit: nt.exit !== false,
    system: nt.system !== false,
  };
  if (!c.playDaily || typeof c.playDaily !== 'object' || Array.isArray(c.playDaily)) c.playDaily = {};
  if (!c.plugins || typeof c.plugins !== 'object' || Array.isArray(c.plugins)) c.plugins = { disabled: [] };
  if (!Array.isArray(c.plugins.disabled)) c.plugins.disabled = [];
  // 云同步：密码不在配置里，只保留地址、用户名、开关与上次同步时间
  const sy = (c.sync && typeof c.sync === 'object' && !Array.isArray(c.sync)) ? c.sync : {};
  sy.url = typeof sy.url === 'string' ? sy.url.trim() : '';
  sy.username = typeof sy.username === 'string' ? sy.username : '';
  sy.includeSaves = sy.includeSaves === true;
  sy.lastSyncAt = Number.isFinite(Number(sy.lastSyncAt)) ? Number(sy.lastSyncAt) : 0;
  c.sync = sy;

  // 云端备份：功能锁默认关闭，只有明确开启（开发验证）才允许真实上传/下载
  const cb = (c.cloudBackup && typeof c.cloudBackup === 'object' && !Array.isArray(c.cloudBackup))
    ? c.cloudBackup : {};
  cb.enabled = cb.enabled === true;
  cb.lastBackupAt = Number.isFinite(Number(cb.lastBackupAt)) ? Number(cb.lastBackupAt) : 0;
  c.cloudBackup = cb;
  if (!['', 'image', 'animated', 'video', 'live'].includes(c.wallpaperKind || '')) c.wallpaperKind = '';
  if (!['builtin', 'custom', 'dynamic', 'none'].includes(c.wallpaperType)) c.wallpaperType = 'builtin';
  // 动态壁纸 id 只认内置的六套；非法值回落极光，避免老配置/手改配置把界面搞成空白
  const WALL_FX = ['aurora', 'nebula', 'breathe', 'grid', 'liquid', 'flow'];
  if (!WALL_FX.includes(c.wallpaperDynamic)) c.wallpaperDynamic = c.wallpaperType === 'dynamic' ? 'aurora' : '';
  c.wallpaperPerfAuto = c.wallpaperPerfAuto !== false;

  // 更新配置兜底：地址只保证是字符串（URL 是否合法等真要请求时再判），
  // lastCheckAt 若不是数字，「6 小时内不重复检查」就永远失效，统一归零。
  const up = c.update || {};
  // 老配置只有 url：迁移到正式版，测试版留空走自己的默认地址
  if (!up.urlStable && typeof up.url === 'string') up.urlStable = up.url;
  up.urlStable = typeof up.urlStable === 'string' ? up.urlStable.trim() : '';
  up.urlBeta = typeof up.urlBeta === 'string' ? up.urlBeta.trim() : '';
  up.urlAndroid = typeof up.urlAndroid === 'string' ? up.urlAndroid.trim() : '';
  // 旧默认地址 releases/latest/download/update.json 在仓库里没有资产，保留它只会 404；
  // 旧版正式 / 测试 / 手机共用 GitHub releases API，升级后统一迁到三个独立目录。
  const legacy = (v) => !v || /api\.github\.com\/repos\/BlockVibe001\/cm-launcher\/releases/i.test(v);
  if (legacy(up.urlStable)) up.urlStable = '';
  if (legacy(up.urlBeta)) up.urlBeta = '';
  if (legacy(up.urlAndroid)) up.urlAndroid = '';
  // 测试版和手机版不能共用同一个地址
  if (up.urlBeta && (up.urlBeta === up.urlStable || up.urlBeta === up.urlAndroid)) up.urlBeta = '';
  if (up.urlAndroid && up.urlAndroid === up.urlStable) up.urlAndroid = '';
  up.sourceStable = typeof up.sourceStable === 'string' ? up.sourceStable.trim() : '';
  up.sourceBeta = typeof up.sourceBeta === 'string' ? up.sourceBeta.trim() : '';
  up.sourceAndroid = typeof up.sourceAndroid === 'string' ? up.sourceAndroid.trim() : '';
  delete up.url;
  // 通道只认 stable / beta / android，老配置或手改后一律回落正式版
  up.channel = ['beta', 'android'].includes(up.channel) ? up.channel : 'stable';
  up.lastCheckAt = Number.isFinite(Number(up.lastCheckAt)) ? Number(up.lastCheckAt) : 0;
  up.autoCheck = up.autoCheck !== false;
  c.update = up;
  return c;
}

function deepMerge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function save() {
  ensure();
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  snapshotConfig(false);
  const tmp = `${configPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
  fs.renameSync(tmp, configPath);
}

function getAll() {
  return JSON.parse(JSON.stringify(ensure()));
}

function get(key) {
  return ensure()[key];
}

function set(key, value) {
  ensure()[key] = value;
  save();
}

function update(obj) {
  Object.assign(ensure(), obj);
  save();
}

/**
 * 设置当前账号，同时按 uuid 把它同步进多账号列表。
 * 登录、切换、令牌续期统一走这里，避免列表里留着一份过期令牌。
 */
function setAccount(acc) {
  ensure();
  const list = cache.accounts || [];
  let cur = acc;
  if (acc && acc.uuid) {
    const idx = list.findIndex((a) => a && a.uuid === acc.uuid);
    if (idx >= 0) {
      // 同名离线账号重新登录会产生全新对象，保留旧账号绑定的皮肤，
      // 否则每次重新登录离线号，之前选的皮肤就丢了。
      cur = { ...list[idx], ...acc };
      list[idx] = cur;
    } else list.push(cur);
  }
  cache.accounts = list;
  cache.account = cur || null;
  save();
  return cache.account;
}

module.exports = { getAll, get, set, update, setAccount, sanitize };
