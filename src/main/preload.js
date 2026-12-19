const { contextBridge, ipcRenderer, webUtils } = require('electron');

// 启动动画层：只收启动进度，不暴露任何业务能力
contextBridge.exposeInMainWorld('splashAPI', {
  onInit: (cb) => ipcRenderer.on('splash:init', (_e, payload) => cb(payload)),
  onStage: (cb) => ipcRenderer.on('splash:stage', (_e, payload) => cb(payload)),
  onDone: (cb) => ipcRenderer.on('splash:done', () => cb()),
  skip: () => ipcRenderer.send('splash:skip'),
});

contextBridge.exposeInMainWorld('api', {
  // 配置
  configGetAll: () => ipcRenderer.invoke('config:get'),
  configSet: (key, value) => ipcRenderer.invoke('config:set', key, value),
  configUpdate: (obj) => ipcRenderer.invoke('config:update', obj),
  splashListThemes: () => ipcRenderer.invoke('splash:themes'),
  splashImportTheme: () => ipcRenderer.invoke('splash:importTheme'),
  splashOpenThemes: () => ipcRenderer.invoke('splash:openThemes'),
  splashGetScene: (id) => ipcRenderer.invoke('splash:scene:get', id),
  splashSaveScene: (id, scene) => ipcRenderer.invoke('splash:scene:save', id, scene),
  splashCreateTheme: (opts) => ipcRenderer.invoke('splash:theme:create', opts),
  splashAddAsset: (id) => ipcRenderer.invoke('splash:asset:add', id),

  // 自定义背景
  wallpaperPick: () => ipcRenderer.invoke('wallpaper:pick'),
  wallpaperLive: (p) => ipcRenderer.invoke('wallpaper:live', p),
  wallpaperSetPath: (p) => ipcRenderer.invoke('wallpaper:setPath', p),

  // 版本
  versionsManifest: (force) => ipcRenderer.invoke('versions:manifest', force),
  versionsSizes: (ids) => ipcRenderer.invoke('versions:sizes', ids),
  versionsInstalled: (gameDir) => ipcRenderer.invoke('versions:installed', gameDir),
  versionsDownload: (mcVersion, gameDir) => ipcRenderer.invoke('versions:download', mcVersion, gameDir),
  versionsRemove: (gameDir, id) => ipcRenderer.invoke('versions:remove', gameDir, id),
  versionsFindLocal: (id) => ipcRenderer.invoke('versions:findLocal', id),

  // Java
  javaList: () => ipcRenderer.invoke('java:list'),
  javaPick: () => ipcRenderer.invoke('java:pick'),
  javaRequired: (mcVersion) => ipcRenderer.invoke('java:required', mcVersion),
  javaMatch: (mcVersion) => ipcRenderer.invoke('java:match', mcVersion),
  javaInstalled: () => ipcRenderer.invoke('java:installed'),
  javaRemote: (major) => ipcRenderer.invoke('java:remote', major),
  javaHome: () => ipcRenderer.invoke('java:home'),
  javaDownload: (major) => ipcRenderer.invoke('java:download', major),
  javaUninstall: (major) => ipcRenderer.invoke('java:uninstall', major),
  onJavaProgress: (cb) => ipcRenderer.on('java:progress', (_e, p) => cb(p)),

  // 对话框
  pickDir: () => ipcRenderer.invoke('dialog:dir'),
  pickFile: (filters) => ipcRenderer.invoke('dialog:file', filters),

  // 账号
  authOffline: (username) => ipcRenderer.invoke('auth:offline', username),
  authMicrosoft: () => ipcRenderer.invoke('auth:microsoft'),
  authYggdrasil: (data) => ipcRenderer.invoke('auth:yggdrasil', data),
  authLogout: () => ipcRenderer.invoke('auth:logout'),
  authSwitch: (uuid) => ipcRenderer.invoke('auth:switch', uuid),
  authRemove: (uuid) => ipcRenderer.invoke('auth:remove', uuid),

  // 实例
  instancesList: () => ipcRenderer.invoke('instances:list'),
  instancesSave: (id, data) => ipcRenderer.invoke('instances:save', id, data),
  instancesDelete: (id) => ipcRenderer.invoke('instances:delete', id),
  instancesCopy: (id) => ipcRenderer.invoke('instances:copy', id),
  instancesIsolate: (id) => ipcRenderer.invoke('instances:isolate', id),
  instancesUnisolate: (id) => ipcRenderer.invoke('instances:unisolate', id),
  instancesIsolationStatus: (id) => ipcRenderer.invoke('instances:isolationStatus', id),
  instancesExport: (id) => ipcRenderer.invoke('instances:export', id),

  // 实例内容管理
  contentResourcePacks: (gameDir) => ipcRenderer.invoke('content:resourcepacks', gameDir),
  contentResourcePackToggle: (gameDir, name, on) => ipcRenderer.invoke('content:resourcepack:toggle', gameDir, name, on),
  contentResourcePackMove: (gameDir, name, dir) => ipcRenderer.invoke('content:resourcepack:move', gameDir, name, dir),
  contentShaders: (gameDir) => ipcRenderer.invoke('content:shaders', gameDir),
  contentShaderEnable: (gameDir, name) => ipcRenderer.invoke('content:shader:enable', gameDir, name),
  contentShaderReorder: (gameDir, name, dir) => ipcRenderer.invoke('content:shader:reorder', gameDir, name, dir),
  contentShaderSettings: (gameDir) => ipcRenderer.invoke('content:shader:settings', gameDir),
  contentShaderSet: (gameDir, key, value) => ipcRenderer.invoke('content:shader:set', gameDir, key, value),
  contentSaves: (gameDir) => ipcRenderer.invoke('content:saves', gameDir),
  contentScreenshots: (gameDir) => ipcRenderer.invoke('content:screenshots', gameDir),
  contentLogs: (gameDir) => ipcRenderer.invoke('content:logs', gameDir),
  contentLogRead: (gameDir, rel) => ipcRenderer.invoke('content:log:read', gameDir, rel),
  contentDelete: (gameDir, category, name) => ipcRenderer.invoke('content:delete', gameDir, category, name),
  contentFixChinese: (gameDir) => ipcRenderer.invoke('content:fixChinese', gameDir),

  // 工具箱：Mod 体检 / 数据包 / 服务器列表（modsEnable 早就有，别重复声明）
  modsDoctor: (gameDir, loader) => ipcRenderer.invoke('mods:doctor', gameDir, loader),
  datapackWorlds: (gameDir) => ipcRenderer.invoke('datapacks:worlds', gameDir),
  datapackList: (gameDir, world) => ipcRenderer.invoke('datapacks:list', gameDir, world),
  datapackSet: (gameDir, world, name, on) => ipcRenderer.invoke('datapacks:set', gameDir, world, name, on),
  datapackRemove: (gameDir, world, name) => ipcRenderer.invoke('datapacks:remove', gameDir, world, name),
  datapackImport: (gameDir, world) => ipcRenderer.invoke('datapacks:import', gameDir, world),
  serverListImport: (gameDir) => ipcRenderer.invoke('serverlist:import', gameDir),
  serverListExport: (gameDir) => ipcRenderer.invoke('serverlist:export', gameDir),

  // 定时自动备份
  autoBackupOpts: () => ipcRenderer.invoke('autobackup:opts'),
  autoBackupSave: (patch) => ipcRenderer.invoke('autobackup:save', patch),
  autoBackupRun: () => ipcRenderer.invoke('autobackup:run'),
  onAutoBackupDone: (cb) => ipcRenderer.on('autobackup:done', (_e, p) => cb(p)),

  // 逐项镜像源与测速
  mirrorSources: () => ipcRenderer.invoke('mirror:sources'),
  mirrorActual: () => ipcRenderer.invoke('mirror:actual'),
  mirrorSetSource: (group, source) => ipcRenderer.invoke('mirror:setSource', group, source),
  mirrorProbe: () => ipcRenderer.invoke('mirror:probe'),

  // 存档（世界）编辑
  worldList: (gameDir) => ipcRenderer.invoke('world:list', gameDir),
  worldInfo: (saveDir) => ipcRenderer.invoke('world:info', saveDir),
  worldSchema: () => ipcRenderer.invoke('world:schema'),
  worldUpdate: (saveDir, patch) => ipcRenderer.invoke('world:update', saveDir, patch),
  worldInstallUrl: (url, gameDir) => ipcRenderer.invoke('world:installUrl', url, gameDir),
  worldRename: (gameDir, from, to) => ipcRenderer.invoke('world:rename', gameDir, from, to),
  worldDuplicate: (gameDir, from) => ipcRenderer.invoke('world:duplicate', gameDir, from),
  worldExportZip: (gameDir, saveName) => ipcRenderer.invoke('world:exportZip', gameDir, saveName),
  worldImportZip: (gameDir) => ipcRenderer.invoke('world:importZip', gameDir),

  // 游戏内设置（options.txt）
  optionsRead: (gameDir) => ipcRenderer.invoke('options:read', gameDir),
  optionsApply: (gameDir, patch) => ipcRenderer.invoke('options:apply', gameDir, patch),

  // 崩溃报告与磁盘占用
  crashList: (gameDir) => ipcRenderer.invoke('crash:list', gameDir),
  crashAnalyze: (file) => ipcRenderer.invoke('crash:analyze', file),
  instancesUsage: (gameDir) => ipcRenderer.invoke('instances:usage', gameDir),

  // 全局快捷键
  hotkeysGet: () => ipcRenderer.invoke('hotkeys:get'),
  hotkeysSet: (patch) => ipcRenderer.invoke('hotkeys:set', patch),

  // 存档备份
  backupCreate: (gameDir, saveName) => ipcRenderer.invoke('backup:create', gameDir, saveName),
  backupList: (gameDir) => ipcRenderer.invoke('backup:list', gameDir),
  backupRestore: (gameDir, backupFile) => ipcRenderer.invoke('backup:restore', gameDir, backupFile),
  backupDelete: (gameDir, backupFile) => ipcRenderer.invoke('backup:delete', gameDir, backupFile),

  // Axolotl 实验室
  labRecipeExport: (payload) => ipcRenderer.invoke('lab:recipeExport', payload),
  labSlime: (seed, cx0, cz0, w, h) => ipcRenderer.invoke('lab:slime', seed, cx0, cz0, w, h),
  labSeedFromSave: (saveDir) => ipcRenderer.invoke('lab:seedFromSave', saveDir),
  labChunkbase: (seed, version) => ipcRenderer.invoke('lab:chunkbase', seed, version),
  labSeedTile: (payload) => ipcRenderer.invoke('lab:seedTile', payload),
  labSeedStructs: (payload) => ipcRenderer.invoke('lab:seedStructs', payload),
  labSeedStrongholds: (payload) => ipcRenderer.invoke('lab:seedStrongholds', payload),
  labSeedSpawn: (payload) => ipcRenderer.invoke('lab:seedSpawn', payload),
  labSeedSlime: (payload) => ipcRenderer.invoke('lab:seedSlime', payload),
  labSeedBiome: (payload) => ipcRenderer.invoke('lab:seedBiome', payload),
  labSchematicOpen: (presetPath) => ipcRenderer.invoke('lab:schematicOpen', presetPath),
  labSchematicReplace: (from, to) => ipcRenderer.invoke('lab:schematicReplace', from, to),
  labSchematicExport: () => ipcRenderer.invoke('lab:schematicExport'),
  labTranslateJar: () => ipcRenderer.invoke('lab:translateJar'),
  onLabTranslateProgress: (cb) => ipcRenderer.on('lab:translate:progress', (_e, p) => cb(p)),

  // AI / 翻译
  aiProviders: () => ipcRenderer.invoke('ai:providers'),
  aiProviderPresets: () => ipcRenderer.invoke('ai:providerPresets'),
  aiAgentPresets: () => ipcRenderer.invoke('ai:agentPresets'),
  aiWritePluginTool: () => ipcRenderer.invoke('ai:writePluginTool'),
  aiWritePluginCode: (args) => ipcRenderer.invoke('ai:writePluginCode', args),
  aiTest: (cfg) => ipcRenderer.invoke('ai:test', cfg),
  aiChat: (cfg) => ipcRenderer.invoke('ai:chat', cfg),
  aiChatStream: (cfg) => ipcRenderer.invoke('ai:chatStream', cfg),
  aiAgentRun: (cfg) => ipcRenderer.invoke('ai:agentRun', cfg),
  onAiStreamEvent: (cb) => {
    ipcRenderer.removeAllListeners('ai:chatStream:event');
    ipcRenderer.on('ai:chatStream:event', (_e, ev) => cb(ev));
  },
  onAiAgentEvent: (cb) => {
    ipcRenderer.removeAllListeners('ai:agent:event');
    ipcRenderer.on('ai:agent:event', (_e, ev) => cb(ev));
  },
  aiTtsVoices: () => ipcRenderer.invoke('ai:ttsVoices'),
  aiTtsSpeech: (text, opt) => ipcRenderer.invoke('ai:ttsSpeech', text, opt),
  aiHistoryGet: () => ipcRenderer.invoke('ai:historyGet'),
  aiHistorySave: (data) => ipcRenderer.invoke('ai:historySave', data),
  aiHistoryDelete: (id) => ipcRenderer.invoke('ai:historyDelete', id),
  aiHistoryClear: () => ipcRenderer.invoke('ai:historyClear'),
  aiHistoryPath: () => ipcRenderer.invoke('ai:historyPath'),
  aiTranslate: (cfg, text, targetLang) => ipcRenderer.invoke('ai:translate', cfg, text, targetLang),
  aiSpeechToText: (cfg, audioBuffer, language) => ipcRenderer.invoke('ai:speechToText', cfg, audioBuffer, language),
  aiSpeechLocal: (audioBuffer, language) => ipcRenderer.invoke('ai:speechLocal', audioBuffer, language),
  aiSpeechListen: (seconds) => ipcRenderer.invoke('ai:speechListen', seconds),
  aiSpeechCancel: () => ipcRenderer.invoke('ai:speechCancel'),
  aiTts: (text, spd, lan) => ipcRenderer.invoke('ai:tts', text, spd, lan),
  aiFetchUrl: (url, maxChars) => ipcRenderer.invoke('ai:fetchUrl', url, maxChars),
  aiWebSearch: (q) => ipcRenderer.invoke('ai:webSearch', q),
  aiTtsDoubao: (text, opt) => ipcRenderer.invoke('ai:ttsDoubao', text, opt),
  aiTtsLocal: async (text, opt) => {
    const raw = await ipcRenderer.invoke('ai:ttsLocal', text, opt);
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  },
  aiTtsWarmup: () => ipcRenderer.invoke('ai:ttsWarmup'),
  onTtsLocalStatus: (cb) => {
    ipcRenderer.removeAllListeners('ai:ttsLocalStatus');
    ipcRenderer.on('ai:ttsLocalStatus', (_e, s) => cb(s));
  },
  aiLogPath: () => ipcRenderer.invoke('ai:logPath'),

  // Mod 更新 / 回滚
  modsCheckUpdates: (gameDir, mcVersion, loader) => ipcRenderer.invoke('mods:checkUpdates', gameDir, mcVersion, loader),
  modsResolve: (gameDir, file) => ipcRenderer.invoke('mods:resolve', gameDir, file),
  modsVersions: (projectId, mcVersion, loader) => ipcRenderer.invoke('mods:versions', projectId, mcVersion, loader),
  modsInstallVersion: (projectId, versionId, gameDir, replaceFile) =>
    ipcRenderer.invoke('mods:installVersion', projectId, versionId, gameDir, replaceFile),

  // Mod Loader
  forgeVersions: (mcVersion) => ipcRenderer.invoke('modloader:forge:versions', mcVersion),
  forgeInstall: (mcVersion, fv, gameDir, javaPath) =>
    ipcRenderer.invoke('modloader:forge:install', mcVersion, fv, gameDir, javaPath),
  neoForgeVersions: (mcVersion) => ipcRenderer.invoke('modloader:neoforge:versions', mcVersion),
  neoForgeInstall: (mcVersion, nv, gameDir, javaPath) =>
    ipcRenderer.invoke('modloader:neoforge:install', mcVersion, nv, gameDir, javaPath),
  fabricLoaders: () => ipcRenderer.invoke('modloader:fabric:loaders'),
  fabricInstall: (mcVersion, lv, gameDir) =>
    ipcRenderer.invoke('modloader:fabric:install', mcVersion, lv, gameDir),
  quiltLoaders: () => ipcRenderer.invoke('modloader:quilt:loaders'),
  quiltInstall: (mcVersion, lv, gameDir) =>
    ipcRenderer.invoke('modloader:quilt:install', mcVersion, lv, gameDir),

  // Mod 管理
  modsList: (gameDir) => ipcRenderer.invoke('mods:list', gameDir),
  modsEnable: (gameDir, fileName, enabled) => ipcRenderer.invoke('mods:enable', gameDir, fileName, enabled),
  modsDelete: (gameDir, fileName) => ipcRenderer.invoke('mods:delete', gameDir, fileName),
  // 模组配置文件编辑器（只碰 <gameDir>/config 里的文本文件）
  modsConfigList: (gameDir) => ipcRenderer.invoke('mods:configList', gameDir),
  modsConfigRead: (gameDir, rel) => ipcRenderer.invoke('mods:configRead', gameDir, rel),
  modsConfigWrite: (gameDir, rel, text) => ipcRenderer.invoke('mods:configWrite', gameDir, rel, text),

  // 搜索（projectType: mod/modpack/shader/resourcepack/datapack；cls: mod/world/resourcepack/modpack）
  cfSearch: (query, mcVersion, modLoader, cls) => ipcRenderer.invoke('search:curseforge', query, mcVersion, modLoader, cls),
  cfFiles: (modId, mcVersion) => ipcRenderer.invoke('search:curseforge:files', modId, mcVersion),
  cfDownload: (file, gameDir) => ipcRenderer.invoke('search:curseforge:download', file, gameDir),
  cfWorldInstall: (file, gameDir) => ipcRenderer.invoke('search:curseforge:world', file, gameDir),
  mrSearch: (query, mcVersion, modLoader, projectType) => ipcRenderer.invoke('search:modrinth', query, mcVersion, modLoader, projectType),
  mrSearchPage: (query, mcVersion, modLoader, projectType, offset) => ipcRenderer.invoke('search:modrinth:page', query, mcVersion, modLoader, projectType, offset),
  mrVersions: (projectId, mcVersion, modLoader) => ipcRenderer.invoke('search:modrinth:versions', projectId, mcVersion, modLoader),
  mrProject: (projectId) => ipcRenderer.invoke('search:modrinth:project', projectId),
  mrDownload: (file, gameDir, projectType) => ipcRenderer.invoke('search:modrinth:download', file, gameDir, projectType),
  mrInstallPack: (file, gameRoot) => ipcRenderer.invoke('search:modrinth:installpack', file, gameRoot),
  modpackCheckUpdate: (instanceId) => ipcRenderer.invoke('modpack:checkUpdate', instanceId),
  modpackApplyUpdate: (instanceId) => ipcRenderer.invoke('modpack:applyUpdate', instanceId),

  // 游戏
  launch: (instanceId, extra) => ipcRenderer.invoke('game:launch', instanceId, extra),
  cancel: (instanceId) => ipcRenderer.invoke('game:cancel', instanceId),
  running: () => ipcRenderer.invoke('game:running'),
  verify: (instanceId) => ipcRenderer.invoke('game:verify', instanceId),
  mirrorHealth: () => ipcRenderer.invoke('mirror:health'),

  // 首页桌面
  homeNews: (force) => ipcRenderer.invoke('home:news', force),
  homePlayLog: () => ipcRenderer.invoke('home:playLog'),

  // 拖拽智能识别
  dndInspect: (paths) => ipcRenderer.invoke('dnd:inspect', paths),
  dndImport: (items, opts) => ipcRenderer.invoke('dnd:import', items, opts),
  pickFiles: (filters) => ipcRenderer.invoke('dialog:files', filters),
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },

  // 从其他启动器搬家
  migrateDetect: () => ipcRenderer.invoke('migrate:detect'),
  migrateDetectIn: (dir) => ipcRenderer.invoke('migrate:detectIn', dir),
  migrateRun: (payload) => ipcRenderer.invoke('migrate:run', payload),
  onMigrateProgress: (cb) => ipcRenderer.on('migrate:progress', (_e, p) => cb(p)),

  // 皮肤系统
  skinOfficial: (nameOrUuid) => ipcRenderer.invoke('skin:official', nameOrUuid),
  skinDownload: (url, label) => ipcRenderer.invoke('skin:download', url, label),
  skinReadLocal: (p) => ipcRenderer.invoke('skin:readLocal', p),
  skinLocalList: () => ipcRenderer.invoke('skin:localList'),
  skinLocalDelete: (name) => ipcRenderer.invoke('skin:localDelete', name),
  skinUploadOfficial: (filePath, variant) => ipcRenderer.invoke('skin:uploadOfficial', filePath, variant),
  skinUploadYggdrasil: (filePath, variant) => ipcRenderer.invoke('skin:uploadYggdrasil', filePath, variant),
  skinLibrary: (base, query, page, opts) => ipcRenderer.invoke('skin:library', base, query, page, opts),
  skinApplyStation: (base, tid, kind) => ipcRenderer.invoke('skin:applyStation', base, tid, kind),
  skinCurrent: () => ipcRenderer.invoke('skin:current'),
  skinUse: (filePath, opts) => ipcRenderer.invoke('skin:use', filePath, opts),
  skinHistory: () => ipcRenderer.invoke('skin:history'),
  skinHistoryRemove: (name) => ipcRenderer.invoke('skin:historyRemove', name),
  skinHistoryClear: () => ipcRenderer.invoke('skin:historyClear'),
  capeDownload: (url, label) => ipcRenderer.invoke('cape:download', url, label),
  capeLocalList: () => ipcRenderer.invoke('cape:localList'),
  capeLocalDelete: (name) => ipcRenderer.invoke('cape:localDelete', name),
  capeUse: (filePath) => ipcRenderer.invoke('cape:use', filePath),
  capeHistory: () => ipcRenderer.invoke('cape:history'),
  capeHistoryRemove: (name) => ipcRenderer.invoke('cape:historyRemove', name),
  capeHistoryClear: () => ipcRenderer.invoke('cape:historyClear'),

  // 下载任务队列
  downloadsList: () => ipcRenderer.invoke('downloads:list'),
  downloadsAdd: (opts) => ipcRenderer.invoke('downloads:add', opts),
  downloadsCancel: (id) => ipcRenderer.invoke('downloads:cancel', id),
  downloadsPause: (id) => ipcRenderer.invoke('downloads:pause', id),
  downloadsResume: (id) => ipcRenderer.invoke('downloads:resume', id),
  downloadsRetry: (id) => ipcRenderer.invoke('downloads:retry', id),
  downloadsRemove: (id) => ipcRenderer.invoke('downloads:remove', id),
  downloadsClear: () => ipcRenderer.invoke('downloads:clear'),
  downloadsOpenDir: () => ipcRenderer.invoke('downloads:openDir'),
  onDownloadsChanged: (cb) => ipcRenderer.on('downloads:changed', (_e, list) => cb(list)),
  downloadsConcurrency: () => ipcRenderer.invoke('downloads:concurrency'),
  onDownloadConcurrency: (cb) => ipcRenderer.on('download:concurrency', (_e, p) => cb(p)),

  // 内置浏览器（独立窗口，见 src/renderer/browser.html）
  browserOpen: (url) => ipcRenderer.invoke('browser:open', url),
  browserInfo: () => ipcRenderer.invoke('browser:info'),

  // 运行日志 / 服务器 Ping
  logHistory: () => ipcRenderer.invoke('log:history'),
  serverPing: (address) => ipcRenderer.invoke('server:ping', address),
  serverPingAll: (addresses) => ipcRenderer.invoke('server:pingAll', addresses),

  // 联机助手
  lanDetect: () => ipcRenderer.invoke('lan:detect'),
  lanIps: () => ipcRenderer.invoke('lan:ips'),
  lanSetPath: (id, p, name, opts) => ipcRenderer.invoke('lan:setPath', id, p, name, opts),
  lanLaunch: (id) => ipcRenderer.invoke('lan:launch', id),
  lanInstall: (id, file) => ipcRenderer.invoke('lan:install', id, file),
  lanFetch: (id) => ipcRenderer.invoke('lan:fetch', id),
  lanToolsDir: () => ipcRenderer.invoke('lan:toolsDir'),
  lanUpnp: (port) => ipcRenderer.invoke('lan:upnp', port),
  lanUpnpClose: (port) => ipcRenderer.invoke('lan:upnpClose', port),
  lanPublicEndpoints: (port) => ipcRenderer.invoke('lan:publicEndpoints', port),
  onLanPort: (cb) => ipcRenderer.on('game:lanPort', (_e, info) => cb(info)),

  // 陶瓦联机（内置）
  scaffoldInfo: () => ipcRenderer.invoke('scaffold:info'),
  scaffoldState: () => ipcRenderer.invoke('scaffold:state'),
  scaffoldCodeOf: (name) => ipcRenderer.invoke('scaffold:codeOf', name),
  scaffoldHost: (opts) => ipcRenderer.invoke('scaffold:host', opts),
  scaffoldJoin: (opts) => ipcRenderer.invoke('scaffold:join', opts),
  scaffoldLeave: () => ipcRenderer.invoke('scaffold:leave'),
  onScaffoldState: (cb) => ipcRenderer.on('scaffold:state', (_e, s) => cb(s)),

  // EasyTier 联机（内置）
  easytierInfo: () => ipcRenderer.invoke('easytier:info'),
  easytierState: () => ipcRenderer.invoke('easytier:state'),
  easytierCodeOf: (name) => ipcRenderer.invoke('easytier:codeOf', name),
  easytierNodes: (list) => ipcRenderer.invoke('easytier:nodes', list),
  easytierProbe: (text) => ipcRenderer.invoke('easytier:probe', text),
  easytierHost: (opts) => ipcRenderer.invoke('easytier:host', opts),
  easytierJoin: (opts) => ipcRenderer.invoke('easytier:join', opts),
  easytierManualHost: (opts) => ipcRenderer.invoke('easytier:manualHost', opts),
  easytierManualJoin: (opts) => ipcRenderer.invoke('easytier:manualJoin', opts),
  easytierPclHost: (opts) => ipcRenderer.invoke('easytier:pclHost', opts),
  easytierPclJoin: (opts) => ipcRenderer.invoke('easytier:pclJoin', opts),
  easytierPclParse: (code) => ipcRenderer.invoke('easytier:pclParse', code),
  easytierLeave: () => ipcRenderer.invoke('easytier:leave'),
  onEasytierState: (cb) => ipcRenderer.on('easytier:state', (_e, s) => cb(s)),

  // 统一联机命名空间（新界面用这套；底层仍走 EasyTier / 陶瓦）
  linkInfo: () => ipcRenderer.invoke('link:info'),
  linkState: () => ipcRenderer.invoke('link:state'),
  linkParse: (raw) => ipcRenderer.invoke('link:parse', raw),
  linkHost: (opts) => ipcRenderer.invoke('link:host', opts),
  linkJoin: (opts) => ipcRenderer.invoke('link:join', opts),
  linkLeave: () => ipcRenderer.invoke('link:leave'),
  onLinkState: (cb) => ipcRenderer.on('link:state', (_e, s) => cb(s)),

  // 星云直连（自研 Go 核心）
  nebulaInfo: () => ipcRenderer.invoke('nebula:info'),
  nebulaState: () => ipcRenderer.invoke('nebula:state'),
  nebulaHost: (opts) => ipcRenderer.invoke('nebula:host', opts || {}),
  nebulaJoin: (opts) => ipcRenderer.invoke('nebula:join', opts || {}),
  nebulaJoinEdge: (opts) => ipcRenderer.invoke('nebula:joinEdge', opts || {}),
  nebulaLeave: () => ipcRenderer.invoke('nebula:leave'),
  onNebulaState: (cb) => ipcRenderer.on('nebula:state', (_e, s) => cb(s)),
  // 星云内部直连（独立私有码通道，仅星云客户端能解）
  nebulaInternalHost: (opts) => ipcRenderer.invoke('nebula:internalHost', opts || {}),
  nebulaInternalJoin: (opts) => ipcRenderer.invoke('nebula:internalJoin', opts || {}),
  nebulaInternalLeave: () => ipcRenderer.invoke('nebula:internalLeave'),

  // 一键开服（独立服务端）
  msrvList: () => ipcRenderer.invoke('msrv:list'),
  msrvTypes: (mcVersion) => ipcRenderer.invoke('msrv:types', mcVersion),
  msrvCreate: (opts) => ipcRenderer.invoke('msrv:create', opts),
  msrvStart: (id) => ipcRenderer.invoke('msrv:start', id),
  msrvStop: (id) => ipcRenderer.invoke('msrv:stop', id),
  msrvInput: (id, line) => ipcRenderer.invoke('msrv:input', id, line),
  msrvProps: (id) => ipcRenderer.invoke('msrv:props:get', id),
  msrvPropsSet: (id, patch) => ipcRenderer.invoke('msrv:props:set', id, patch),
  msrvUpdate: (id, patch) => ipcRenderer.invoke('msrv:update', id, patch),
  msrvDelete: (id, deleteFiles) => ipcRenderer.invoke('msrv:delete', id, deleteFiles),
  msrvLogs: (id, lines) => ipcRenderer.invoke('msrv:logs', id, lines),
  msrvAddr: (port) => ipcRenderer.invoke('msrv:addr', port),
  msrvWhitelistList: (id) => ipcRenderer.invoke('msrv:whitelist:list', id),
  msrvWhitelistAdd: (id, name) => ipcRenderer.invoke('msrv:whitelist:add', id, name),
  msrvWhitelistRemove: (id, name) => ipcRenderer.invoke('msrv:whitelist:remove', id, name),
  msrvOpsList: (id) => ipcRenderer.invoke('msrv:ops:list', id),
  msrvOpsAdd: (id, name) => ipcRenderer.invoke('msrv:ops:add', id, name),
  msrvOpsRemove: (id, name) => ipcRenderer.invoke('msrv:ops:remove', id, name),
  msrvMembersList: (id) => ipcRenderer.invoke('msrv:members:list', id),
  msrvMemberAction: (id, action, name, value) => ipcRenderer.invoke('msrv:members:action', id, action, name, value),
  msrvMods: (id) => ipcRenderer.invoke('msrv:mods', id),
  msrvModEnable: (id, name, enabled) => ipcRenderer.invoke('msrv:mod:enable', id, name, enabled),
  msrvModDelete: (id, name) => ipcRenderer.invoke('msrv:mod:delete', id, name),
  msrvModImport: (id, filePath) => ipcRenderer.invoke('msrv:mod:import', id, filePath),
  msrvModSearch: (id, query) => ipcRenderer.invoke('msrv:mod:search', id, query),
  msrvModFiles: (id, projectId) => ipcRenderer.invoke('msrv:mod:files', id, projectId),
  msrvModInstall: (id, file) => ipcRenderer.invoke('msrv:mod:install', id, file),
  msrvPackExport: (id, opts) => ipcRenderer.invoke('msrv:pack:export', id, opts),
  msrvShaderSearch: (query, mcVersion) => ipcRenderer.invoke('msrv:shader:search', query, mcVersion),
  msrvShaderInstall: (file, instanceId) => ipcRenderer.invoke('msrv:shader:install', file, instanceId),
  onMsrvProgress: (cb) => ipcRenderer.on('msrv:progress', (_e, p) => cb(p)),
  onMsrvState: (cb) => ipcRenderer.on('msrv:state', (_e, s) => cb(s)),
  onMsrvLog: (cb) => ipcRenderer.on('msrv:log', (_e, l) => cb(l)),

  // 基岩版（只检测与启动，安装/更新由 Microsoft Store 负责）
  bedrockStatus: (force) => ipcRenderer.invoke('bedrock:status', !!force),
  bedrockLaunch: (opts) => ipcRenderer.invoke('bedrock:launch', opts || {}),
  bedrockOpenStore: (kind) => ipcRenderer.invoke('bedrock:open-store', kind),
  bedrockOpenSaves: (kind) => ipcRenderer.invoke('bedrock:open-saves', kind),
  bedrockInstallPackage: (filePath) => ipcRenderer.invoke('bedrock:install-package', filePath),
  bedrockImportAddon: (filePath, kind) => ipcRenderer.invoke('bedrock:import-addon', filePath, kind),
  bedrockCfSearch: (query, offset) => ipcRenderer.invoke('bedrock:cf-search', query, offset),
  bedrockCfFiles: (modId) => ipcRenderer.invoke('bedrock:cf-files', modId),
  bedrockCfInstall: (file, kind) => ipcRenderer.invoke('bedrock:cf-install', file, kind),
  bedrockVersions: (force) => ipcRenderer.invoke('bedrock:versions', !!force),
  bedrockVersionDownloads: (version, type) => ipcRenderer.invoke('bedrock:version-downloads', version, type),
  bedrockWindowsVersions: (force) => ipcRenderer.invoke('bedrock:windows-versions', !!force),

  // Horizon（Rust 客户端）
  horizonReleases: (force) => ipcRenderer.invoke('horizon:releases', !!force),
  horizonDownload: (opts) => ipcRenderer.invoke('horizon:download', opts || {}),
  horizonOpenDir: (gameDir) => ipcRenderer.invoke('horizon:open-dir', gameDir),

  // 插件系统
  pluginsList: () => ipcRenderer.invoke('plugins:list'),
  pluginsToggle: (id, on) => ipcRenderer.invoke('plugins:toggle', id, on),
  pluginsRunCommand: (id, cmdId) => ipcRenderer.invoke('plugins:run-command', id, cmdId),
  pluginsRunEntry: (id, entryId) => ipcRenderer.invoke('plugins:run-entry', id, entryId),
  pluginsReload: () => ipcRenderer.invoke('plugins:reload'),
  pluginsInstallSample: () => ipcRenderer.invoke('plugins:install-sample'),
  pluginsOpenDir: () => ipcRenderer.invoke('plugins:open-dir'),

  // 插件市场（官方精选 + 玩家自定义源）
  marketStatus: () => ipcRenderer.invoke('plugins:market-status'),
  marketSettings: (patch) => ipcRenderer.invoke('plugins:market-settings', patch),
  marketSources: () => ipcRenderer.invoke('plugins:market-sources'),
  marketAddSource: (payload) => ipcRenderer.invoke('plugins:market-source-add', payload),
  marketRemoveSource: (id) => ipcRenderer.invoke('plugins:market-source-remove', id),
  marketToggleSource: (id, on) => ipcRenderer.invoke('plugins:market-source-toggle', id, on),
  marketEncodeCode: (payload) => ipcRenderer.invoke('plugins:market-code-encode', payload),
  marketDecodeCode: (code) => ipcRenderer.invoke('plugins:market-code-decode', code),
  marketImportCode: (code) => ipcRenderer.invoke('plugins:market-code-import', code),
  marketRefresh: (sourceId) => ipcRenderer.invoke('plugins:market-refresh', sourceId),
  marketList: () => ipcRenderer.invoke('plugins:market-list'),
  marketInstall: (id) => ipcRenderer.invoke('plugins:market-install', id),
  marketInstallUrl: (url, meta) => ipcRenderer.invoke('plugins:market-install-url', url, meta),
  marketUninstall: (id, opts) => ipcRenderer.invoke('plugins:market-uninstall', id, opts),
  marketExport: (id) => ipcRenderer.invoke('plugins:market-export', id),
  marketMakeEntry: (payload) => ipcRenderer.invoke('plugins:market-entry-make', payload),
  marketEntryFromLocal: (id) => ipcRenderer.invoke('plugins:market-entry-local', id),
  marketImportIndex: () => ipcRenderer.invoke('plugins:market-import-index'),
  marketOpenExportDir: () => ipcRenderer.invoke('plugins:market-open-export-dir'),
  onPluginsChanged: (cb) => ipcRenderer.on('plugins:changed', () => cb()),
  onPluginNotify: (cb) => ipcRenderer.on('plugin:notify', (_e, n) => cb(n)),

  // MCP Host（子进程只在主进程里跑）
  mcpList: () => ipcRenderer.invoke('mcp:list'),
  mcpAdd: (entry) => ipcRenderer.invoke('mcp:add', entry),
  mcpToggle: (id, on) => ipcRenderer.invoke('mcp:toggle', id, on),
  mcpRemove: (id) => ipcRenderer.invoke('mcp:remove', id),
  mcpRestart: (id) => ipcRenderer.invoke('mcp:restart', id),
  mcpInstallSample: () => ipcRenderer.invoke('mcp:install-sample'),
  mcpOpenDir: () => ipcRenderer.invoke('mcp:open-dir'),
  mcpTools: () => ipcRenderer.invoke('mcp:tools'),
  mcpCallTool: (name, args) => ipcRenderer.invoke('mcp:call', name, args || {}),
  onMcpConfirm: (cb) => ipcRenderer.on('mcp:confirm:request', (_e, p) => cb(p)),
  mcpConfirmReply: (id, result) => ipcRenderer.send('mcp:confirm:reply', id, result || {}),

  // 云同步（WebDAV，手动上传/下载）
  syncGet: () => ipcRenderer.invoke('sync:get'),
  syncSave: (p) => ipcRenderer.invoke('sync:save', p || {}),
  syncTest: (p) => ipcRenderer.invoke('sync:test', p || {}),
  syncRun: (dir) => ipcRenderer.invoke('sync:run', dir),
  syncResolve: (choice) => ipcRenderer.invoke('sync:resolve', choice),
  syncUploadSaves: (id) => ipcRenderer.invoke('sync:upload-saves', id),
  syncDownloadSaves: (id) => ipcRenderer.invoke('sync:download-saves', id),

  // 云端备份（开发中，功能锁默认关闭）
  cloudBackupStatus: () => ipcRenderer.invoke('cloud-backup:status'),
  cloudBackupEnable: (on) => ipcRenderer.invoke('cloud-backup:enable', !!on),
  cloudBackupCreate: (opts) => ipcRenderer.invoke('cloud-backup:create', opts || {}),
  cloudBackupList: () => ipcRenderer.invoke('cloud-backup:list'),
  cloudBackupRestore: (id, opts) => ipcRenderer.invoke('cloud-backup:restore', id, opts || {}),
  cloudBackupDelete: (id) => ipcRenderer.invoke('cloud-backup:delete', id),
  cloudBackupPrune: (keep) => ipcRenderer.invoke('cloud-backup:prune', keep),

  // 好友分享（无服务器：分享码 / 分享文件）
  friendsExport: (id, saveFile) => ipcRenderer.invoke('friends:export', id, !!saveFile),
  friendsDecode: (text) => ipcRenderer.invoke('friends:decode', text),
  friendsImport: (share) => ipcRenderer.invoke('friends:import', share),
  friendsOpenFile: () => ipcRenderer.invoke('friends:open-file'),

  // 启动器自更新
  updaterVersion: () => ipcRenderer.invoke('update:version'),
  updaterCheck: (url, channel) => ipcRenderer.invoke('update:check', url, channel),
  updateSourceInfo: () => ipcRenderer.invoke('update:sourceInfo'),
  updateOpenSourceDir: (channel) => ipcRenderer.invoke('update:openSourceDir', channel),
  updaterReleases: (force) => ipcRenderer.invoke('update:releases', !!force),
  updaterChangelog: (force, platform) => ipcRenderer.invoke('update:changelog', !!force, platform || 'windows'),
  updaterDownload: (manifest) => ipcRenderer.invoke('update:download', manifest),
  updaterInstall: (p) => ipcRenderer.invoke('update:install', p),
  updaterRollbackInfo: () => ipcRenderer.invoke('update:rollback:info'),
  updaterRollback: () => ipcRenderer.invoke('update:rollback'),
  setAutostart: (on) => ipcRenderer.invoke('app:set-autostart', on),
  updaterOpen: (url) => ipcRenderer.invoke('update:open', url),
  onUpdateProgress: (cb) => ipcRenderer.on('update:progress', (_e, p) => cb(p)),

  // 内存管理
  memoryInfo: () => ipcRenderer.invoke('memory:info'),
  memoryRecommend: (opts) => ipcRenderer.invoke('memory:recommend', opts),
  memoryClean: (level) => ipcRenderer.invoke('memory:clean', level),
  gameDirChange: (dir, move) => ipcRenderer.invoke('gameDir:change', dir, move),

  // 外部
  openUrl: (url) => ipcRenderer.invoke('shell:open', url),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  osInfo: () => ipcRenderer.invoke('os:info'),
  getInstallDir: () => ipcRenderer.invoke('getInstallDir'),
  exportDiag: (dest) => ipcRenderer.invoke('exportDiag', dest),
  exportPortable: (dest) => ipcRenderer.invoke('exportPortable', dest),
  statsExport: (payload) => ipcRenderer.invoke('stats:export', payload),
  saveTextFile: (payload) => ipcRenderer.invoke('dialog:saveText', payload),
  writeFile: (path, content) => ipcRenderer.invoke('writeFile', path, content),
  readFile: (path) => ipcRenderer.invoke('readFile', path),
  openFile: () => ipcRenderer.invoke('openFile'),
  notify: (title, body) => ipcRenderer.invoke('notify', title, body),
  copyDir: (src, dest) => ipcRenderer.invoke('shell:copyDir', src, dest),
  openGameDir: () => ipcRenderer.invoke('shell:openGameDir'),
  openModsDir: () => ipcRenderer.invoke('shell:openModsDir'),
  openConfigDir: () => ipcRenderer.invoke('shell:openConfigDir'),
  openSavesDir: () => ipcRenderer.invoke('shell:openSavesDir'),
  // 星云 AI 的电脑操作（主进程里有白名单，这里只是通道）
  sysApps: () => ipcRenderer.invoke('sys:apps'),
  sysOpenApp: (name, opts) => ipcRenderer.invoke('sys:openApp', name, opts),
  sysOpenUrl: (url) => ipcRenderer.invoke('sys:openUrl', url),
  sysInfo: () => ipcRenderer.invoke('sys:info'),

  // 窗口
  minimize: () => ipcRenderer.send('window:minimize'),
  toggleMaximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  // 界面字号：页面级缩放（替代 CSS zoom，避免 100vh 被放大裁掉）
  setUiZoom: (f) => ipcRenderer.invoke('ui:set-zoom', f),

  // 主进程事件
  onLog: (cb) => ipcRenderer.on('log', (_e, entry) => cb(entry)),
  onProgress: (cb) => ipcRenderer.on('download:progress', (_e, p) => cb(p)),
  onDownloadsProgress: (cb) => ipcRenderer.on('downloads:progress', (_e, p) => cb(p)),
  onModloaderProgress: (cb) => ipcRenderer.on('modloader:progress', (_e, p) => cb(p)),
  onGameStarted: (cb) => ipcRenderer.on('game:started', (_e, p) => cb(p)),
  onGameExit: (cb) => ipcRenderer.on('game:exit', (_e, p) => cb(p)),
  onGameCrash: (cb) => ipcRenderer.on('game:crash', (_e, p) => cb(p)),
  onDeviceCode: (cb) => {
    const handler = (_e, info) => cb(info);
    ipcRenderer.on('auth:devicecode', handler);
    return {
      ready: Promise.resolve(),
      off: () => ipcRenderer.removeListener('auth:devicecode', handler),
    };
  },

  // 星云 AI 独立小窗
  aiPopoutOpen: () => ipcRenderer.invoke('ai:popout-open'),
  aiPopoutPin: (on) => ipcRenderer.invoke('ai:popout-pin', on),
  aiPopoutMin: () => ipcRenderer.invoke('ai:popout-min'),
  aiPopoutMax: () => ipcRenderer.invoke('ai:popout-max'),
  aiPopoutClose: () => ipcRenderer.invoke('ai:popout-close'),
  onAiMaxState: (cb) => {
    const handler = (_e, maximized) => cb(maximized);
    ipcRenderer.on('ai:max-state', handler);
    return () => ipcRenderer.removeListener('ai:max-state', handler);
  },
});
