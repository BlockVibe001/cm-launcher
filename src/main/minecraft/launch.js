const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const config = require('../config');
const logger = require('../logger');
const downloads = require('../system/downloads');
const { matchesRules } = require('./rules');
const { resolveVersionDetail } = require('./versions');
const { prepareGame, CanceledError, mavenLibPath } = require('./downloader');
const { listJavas, pickFor, requiredJava, versionInfo } = require('./java');
const microsoftAuth = require('../auth/microsoft');
const yggdrasilAuth = require('../auth/yggdrasil');
const { getInstance } = require('./instances');
const { detectLanPort } = require('./lan');

// 多开：每个实例一条独立子进程 / 取消控制器，键为实例 id
const children = new Map();
const controllers = new Map();
// 多开 / 连续启动时不必每次都为同一个 java.exe 起一个 `java -version`。
const javaMajorCache = new Map();

/** 把续期后的账号写回配置（令牌加密后再落盘，避免明文持久化） */
function persistAccount(acc) {
  const secrets = require('../secrets');
  const stored = { ...acc };
  if (stored.accessToken) stored.accessToken = secrets.encrypt(stored.accessToken);
  if (stored.refreshToken) stored.refreshToken = secrets.encrypt(stored.refreshToken);
  config.setAccount(stored);
}

/**
 * 是否在运行。传 instanceId 只判断该实例，不传则判断「有没有任意实例在跑」。
 * 多开时只有同一个实例重复启动才拦截。
 */
function isRunning(instanceId) {
  if (instanceId) return children.has(instanceId);
  return children.size > 0;
}

/** 取消下载/启动准备。传 instanceId 只取消该实例；不传取消全部。 */
function cancel(instanceId) {
  if (instanceId) {
    const c = controllers.get(instanceId);
    if (c) c.abort();
  } else {
    controllers.forEach((c) => c.abort());
  }
}

/** 当前正在运行的实例 id 列表 */
function runningInstances() {
  return Array.from(children.keys());
}

/** 处理带规则的参数数组（JVM / game arguments 通用） */
function filterArgs(args, features) {
  const out = [];
  for (const item of args || []) {
    if (typeof item === 'string') {
      out.push(item);
      continue;
    }
    if (matchesRules(item.rules, features)) {
      if (Array.isArray(item.value)) out.push(...item.value);
      else out.push(item.value);
    }
  }
  return out;
}

/** quickPlay 参数仅 1.20+ 支持 */
function supportsQuickPlay(versionId) {
  const m = /^1\.(\d+)/.exec(String(versionId));
  if (!m) return false;
  return Number(m[1]) >= 20;
}

/**
 * 加速档的堆上限：按物理内存的一半抬高，上限 8G、下限 2G。
 * 只在比用户配置更大时生效，所以设得更大的人不会被压回去。
 */
function boostedMax(configured) {
  const totalMb = Math.floor(os.totalmem() / 1048576);
  const auto = Math.max(2048, Math.min(8192, Math.round(totalMb * 0.5)));
  return Math.max(Number(configured) || 0, auto);
}

/** 加速档追加的 JVM 参数（G1 调优，社区实践里最稳的一套） */
function boostArgs() {
  return [
    '-XX:+UseG1GC',
    // G1NewSizePercent / G1MaxNewSizePercent 在 JDK8/9 上是实验性选项，
    // 不解锁直接报「must be enabled via -XX:+UnlockExperimentalVMOptions」，JVM 直接退出（退出码1）。
    // 必须放在它们前面；高版本 JDK 上该开关无副作用。
    '-XX:+UnlockExperimentalVMOptions',
    '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=200',
    '-XX:+DisableExplicitGC',
    '-XX:G1NewSizePercent=30',
    '-XX:G1MaxNewSizePercent=40',
    '-XX:G1HeapRegionSize=8M',
    '-XX:G1ReservePercent=20',
    '-XX:G1HeapWastePercent=5',
    '-XX:G1MixedGCCountTarget=4',
    '-XX:InitiatingHeapOccupancyPercent=15',
    '-XX:G1MixedGCLiveThresholdPercent=90',
    '-XX:G1RSetUpdatingPauseTimePercent=5',
    '-XX:SurvivorRatio=32',
    '-XX:MaxTenuringThreshold=1',
    '-XX:+PerfDisableSharedMem',
    '-Dusing.aikars.flags=https://mcflags.emc.gs',
  ];
}

function buildLaunchArgs(vj, gameDir, account, opts = {}) {
  const cfg = config.getAll();
  const maxMem = opts.maxMemory ?? cfg.maxMemory;
  const minMem = opts.minMemory ?? cfg.minMemory;
  const width = opts.width ?? cfg.width;
  const height = opts.height ?? cfg.height;
  const extraJvm = opts.jvmArgs || cfg.jvmArgs || '';

  const versionsDir = path.join(gameDir, 'versions', vj.id);
  const nativesDir = path.join(versionsDir, 'natives');
  const librariesDir = path.join(gameDir, 'libraries');
  const assetsDir = path.join(gameDir, 'assets');

  // ---- classpath ----
  const cpList = [];
  for (const lib of vj.libraries || []) {
    if (lib.rules && !matchesRules(lib.rules)) continue;
    const art = lib.downloads && lib.downloads.artifact;
    if (art) {
      cpList.push(path.join(librariesDir, art.path));
      continue;
    }
    // Fabric/Quilt 式：库没有 downloads.artifact，只有 maven 坐标 —— 按坐标算路径。
    // 漏了它 fabric-loader 不在 classpath 上，JVM 报「找不到或无法加载主类 KnotClient」。
    const rel = mavenLibPath(lib.name || '');
    if (rel) cpList.push(path.join(librariesDir, rel));
  }
  cpList.push(path.join(versionsDir, `${vj.id}.jar`));
  const cpSep = process.platform === 'win32' ? ';' : ':';
  const classpath = [...new Set(cpList)].join(cpSep);

  const assetIndexId = vj.assetIndex ? vj.assetIndex.id : (vj.assets || 'legacy');

  // 旧版本资源目录推断（virtual / map_to_resources）
  let gameAssets = assetsDir;
  try {
    const idx = JSON.parse(fs.readFileSync(
      path.join(assetsDir, 'indexes', `${assetIndexId}.json`), 'utf8',
    ));
    if (idx.map_to_resources) gameAssets = path.join(gameDir, 'resources');
    else if (idx.virtual) gameAssets = path.join(assetsDir, 'virtual', assetIndexId);
  } catch {
    // 新版本不需要
  }

  // ---- 占位符替换表 ----
  const repl = new Map([
    ['natives_directory', nativesDir],
    ['launcher_name', 'CM-Launcher'],
    ['launcher_version', '1.0.0'],
    ['classpath', classpath],
    ['classpath_separator', cpSep],
    ['library_directory', librariesDir],
    ['auth_player_name', account.username],
    ['version_name', vj.id],
    ['game_directory', gameDir],
    ['assets_root', assetsDir],
    ['game_assets', gameAssets],
    ['assets_index_name', assetIndexId],
    ['auth_uuid', account.uuid],
    ['auth_access_token', account.accessToken],
    ['user_type', account.type === 'microsoft' ? 'msa' : 'legacy'],
    ['version_type', vj.type || 'release'],
    ['user_properties', '{}'],
    ['auth_session', `token:${account.accessToken}:${account.uuid}`],
    ['clientid', ''],
    ['client_id', ''],
    ['auth_xuid', account.xuid || ''],
    ['resolution_width', String(width)],
    ['resolution_height', String(height)],
  ]);

  const sub = (s) => s.replace(/\$\{([a-z_]+)\}/gi, (m, key) => (
    repl.has(key) ? repl.get(key) : m
  ));

  // ---- 游戏加速：自适应堆 + JVM 调优 ----
  const boost = opts.speedBoost ?? cfg.speedBoost ?? true;

  // ---- JVM 参数 ----
  const memArgs = [`-Xms${minMem}M`, `-Xmx${boost ? boostedMax(maxMem) : maxMem}M`];
  let jvmArgs;
  if (vj.arguments && Array.isArray(vj.arguments.jvm)) {
    jvmArgs = filterArgs(vj.arguments.jvm, {});
  } else {
    jvmArgs = ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}'];
    if (process.platform === 'darwin') jvmArgs.unshift('-XstartOnFirstThread');
  }
  jvmArgs = jvmArgs.map(sub);

  // 追加用户自定义 JVM 参数
  const extra = extraJvm.split(/\s+/).filter(Boolean);

  // 加速档：追加一组 G1 调优参数（社区验证充分的「Aikar's flags」思路），
  // 减少 GC 卡顿、缩短区块加载时的停顿。用户自己已经填了 GC 参数就不重复加，
  // 且放在用户参数前面，用户仍可覆盖。
  const userPickedGc = extra.some((a) => /UseG1GC|UseZGC|UseShenandoahGC/i.test(a));
  if (boost && !userPickedGc) jvmArgs.push(...boostArgs());

  // ---- JVM 类数据共享（CDS）----
  // Java 21+ 支持 AutoCreateSharedArchive：第一次启动时把 Minecraft / 模组类
  // 的解析结果写进 .jsa，之后每次启动直接映射，少做一遍类加载与校验。
  // 按「版本 + 完整 classpath 哈希」分文件，换模组不会误用旧缓存；Java 17
  // 不认识这个参数，绝对不能加，否则 JVM 直接退出。
  if (boost && Number(opts.javaMajor) >= 21) {
    try {
      const cdsDir = path.join(gameDir, '.cm-cds');
      fs.mkdirSync(cdsDir, { recursive: true });
      const key = crypto.createHash('sha1')
        .update(`${vj.id}|${classpath}`)
        .digest('hex').slice(0, 16);
      const archive = path.join(cdsDir, `${vj.id.replace(/[^a-zA-Z0-9._-]/g, '_')}-${key}.jsa`);
      jvmArgs.push(`-XX:SharedArchiveFile=${archive}`, '-XX:+AutoCreateSharedArchive');
    } catch (e) {
      logger.warn(`启用 JVM 类缓存失败：${e.message}`);
    }
  }

  jvmArgs.push(...extra);

  // ---- 游戏参数 ----
  let gameArgs;
  if (vj.arguments && Array.isArray(vj.arguments.game)) {
    // 始终启用自定义分辨率，注入设置中的窗口大小
    gameArgs = filterArgs(vj.arguments.game, { has_custom_resolution: true });
  } else {
    gameArgs = (vj.minecraftArguments || '').split(/\s+/);
  }
  gameArgs = gameArgs.map(sub);

  // ---- 全屏启动：实例里的图形化开关，等价于手写 --fullscreen ----
  if (opts.fullscreen && !String(opts.extraGameArgs || '').includes('--fullscreen')) {
    gameArgs.push('--fullscreen');
  }

  // ---- 实例附加游戏参数（例如 --fullscreen、自定义 seed 等） ----
  if (opts.extraGameArgs && String(opts.extraGameArgs).trim()) {
    gameArgs.push(...String(opts.extraGameArgs).trim().split(/\s+/).filter(Boolean));
  }

  // ---- 快速进入世界 / 服务器（1.20+ 的 quickPlay） ----
  if (supportsQuickPlay(vj.id)) {
    if (opts.quickPlayWorld) {
      gameArgs.push('--quickPlaySingleplayer', String(opts.quickPlayWorld));
    } else if (opts.quickPlayServer) {
      gameArgs.push('--quickPlayMultiplayer', String(opts.quickPlayServer));
    }
  }

  return [...memArgs, ...jvmArgs, vj.mainClass, ...gameArgs];
}

/**
 * 完整启动流程：解析实例 → 校验账号 → 下载文件 → 刷新令牌 → 找 Java → 启动。
 * @param {string} instanceId 实例 ID
 * @param {(channel: string, payload?: any) => void} send 向渲染进程推事件
 */
async function launch(instanceId, send, extra) {
  const instance = getInstance(instanceId) || getInstance(config.get('selectedInstance'));
  if (!instance) throw new Error('实例不存在');
  if (!instance.versionId) throw new Error('该实例未选择游戏版本');
  // 事件里带上实例 id，界面才能把「运行中」状态挂到正确的实例上
  const launchId = getInstance(instanceId) ? instanceId : config.get('selectedInstance');
  // 多开：只拦截「同一个实例」重复启动，不同实例可以同时开
  if (isRunning(launchId)) throw new Error(`实例「${instance.name || launchId}」已经在运行中`);

  // 账号：实例单独指定了账号就用它，否则回落到全局当前账号
  const cfgAll = config.getAll();
  const allAccounts = Array.isArray(cfgAll.accounts) ? cfgAll.accounts : [];
  let stored = null;
  if (instance.accountId) {
    stored = allAccounts.find((a) => (a.uuid || a.id) === instance.accountId) || null;
  }
  if (!stored) stored = cfgAll.account;
  if (!stored) throw new Error('请先登录账号');
  // 复制一份再解密，避免把明文令牌写回配置缓存
  const account = { ...stored };
  // 解密加密的 token（safeStorage 加密过的自动解密，明文原样返回）
  try {
    const secrets = require('../secrets');
    if (account.accessToken) account.accessToken = secrets.decrypt(account.accessToken);
    if (account.refreshToken) account.refreshToken = secrets.decrypt(account.refreshToken);
  } catch { /* 解密失败就用原值，大概率是旧明文数据 */ }

  const gameDir = instance.gameDir || config.get('gameDir');
  fs.mkdirSync(gameDir, { recursive: true });

  // 安全模式：上次崩溃留下的 mods_safe_bak 先恢复
  const modsDir = path.join(gameDir, 'mods');
  const modsBakDir = path.join(gameDir, 'mods_safe_bak');
  if (fs.existsSync(modsBakDir) && !fs.existsSync(modsDir)) {
    try { fs.renameSync(modsBakDir, modsDir); } catch (e) {}
  }

  logger.info(`启动实例「${instance.name}」，版本：${instance.versionId}`);
  const vj = await resolveVersionDetail(instance.versionId, gameDir);

  // 账号续期、Java 扫描和文件准备互不依赖，三件事并行做：
  // 玩家最明显的等待来自「校验 thousands 个资源文件」，不能在这后面再串一次网络刷新。
  const authPromise = (async () => {
    let acc = account;
    if (acc.type === 'microsoft') {
      logger.info('检查正版登录令牌…');
      acc = await microsoftAuth.refresh(acc);
      persistAccount(acc);      // 顺带把续期后的令牌同步回多账号列表
    } else if (acc.type === 'yggdrasil') {
      logger.info('检查皮肤站登录令牌…');
      acc = await yggdrasilAuth.refresh(acc);
      persistAccount(acc);
    }
    return acc;
  })().then((acc) => ({ acc }), (error) => ({ error }));

  const javaPromise = (async () => {
    let javaPath = instance.javaPath || config.get('javaPath');
    let javaMajor = 0;
    if (!javaPath) {
      const javas = await listJavas();
      if (javas.length === 0) {
        throw new Error('未找到 Java，请在设置中一键下载或手动指定 java.exe（1.20.5+ 需 Java 21，1.17+ 需 Java 17，旧版需 Java 8）');
      }
      const picked = pickFor(vj.id, javas);
      if (!picked && requiredJava(vj.id).major >= 17 && javas.every((j) => j.bits !== 64)) {
        throw new Error(`${vj.id} 需要 64 位 Java ${requiredJava(vj.id).major}，但只找到了 32 位 Java，请在设置里下载 64 位 Java 或手动指定`);
      }
      javaPath = (picked || javas[0]).path;
      javaMajor = (picked || javas[0]).major || 0;
      logger.info(`${vj.id} 需要 Java ${requiredJava(vj.id).major}，自动匹配：Java ${(picked || javas[0]).major}`);
    } else {
      // 手动指定的 Java 之前没有 major 信息。一次 `java -version` 放在并行阶段，
      // 只为判断能不能安全加 CDS 参数（Java 17 不认识会直接启动失败）。
      javaMajor = javaMajorCache.get(javaPath) || 0;
      if (!javaMajor) {
        try {
          const info = await versionInfo(javaPath);
          javaMajor = info ? info.major : 0;
          if (javaMajor) javaMajorCache.set(javaPath, javaMajor);
        } catch { /* 探测失败就不启用 CDS */ }
      }
    }
    return { javaPath, major: javaMajor };
  })().then((info) => ({ info }), (error) => ({ error }));

  // 下载/校验全部游戏文件（只把这一个阶段挂进下载队列）
  const ctrl = new AbortController();
  controllers.set(launchId, ctrl);
  try {
    await downloads.track(
      `下载 Minecraft ${vj.id}`,
      'version',
      (onProgress) => prepareGame(vj, gameDir, {
        signal: ctrl.signal,
        onProgress: (p) => {
          onProgress({
            percent: p.percent,
            received: p.bytesDone,
            total: p.bytesTotal,
            name: `下载 Minecraft ${vj.id} · ${p.current || '准备中'} (${p.completed}/${p.total})`,
          });
          send('download:progress', p);
        },
      }),
      { dest: path.join(gameDir, 'versions', vj.id) },
    );
  } finally {
    controllers.delete(launchId);
  }

  const authResult = await authPromise;
  if (authResult.error) throw authResult.error;
  const acc = authResult.acc;

  const javaResult = await javaPromise;
  if (javaResult.error) throw javaResult.error;
  const javaPath = javaResult.info.javaPath;
  const javaMajor = javaResult.info.major || 0;
  logger.info(`Java：${javaPath}${javaMajor ? `（Java ${javaMajor}）` : ''}`);


  // 安全模式：临时移走 mods 目录 + 用默认 JVM 参数（排查 mod 冲突用）
  const safeMode = !!(extra && extra.safeMode);
  let modsRenamed = false;
  if (safeMode && fs.existsSync(modsDir) && !fs.existsSync(modsBakDir)) {
    try {
      fs.renameSync(modsDir, modsBakDir);
      modsRenamed = true;
      logger.info('安全模式：已临时移走 mods 目录，禁用全部模组');
    } catch (e) { logger.warn(`安全模式移走 mods 失败：${e.message}`); }
  }

  const opts = {
    maxMemory: safeMode ? undefined : (instance.memory?.max || undefined),
    minMemory: safeMode ? undefined : (instance.memory?.min || undefined),
    jvmArgs: safeMode ? undefined : (instance.jvmArgs || undefined),
    // 实例级窗口大小 / 附加游戏参数；没填就沿用全局设置
    width: instance.width || undefined,
    height: instance.height || undefined,
    fullscreen: !!instance.fullscreen,
    extraGameArgs: instance.extraGameArgs || undefined,
    quickPlayWorld: extra && extra.quickPlayWorld,
    quickPlayServer: (extra && extra.quickPlayServer) || instance.server || undefined,
    javaMajor,
  };
  let args;
  try {
    args = buildLaunchArgs(vj, gameDir, acc, opts);
  } catch (e) {
    if (modsRenamed && fs.existsSync(modsBakDir)) {
      try { fs.renameSync(modsBakDir, modsDir); logger.info('安全模式：参数准备失败，已恢复 mods 目录'); }
      catch (err) { logger.warn(`恢复 mods 目录失败：${err.message}`); }
    }
    throw e;
  }
  logger.info(`启动游戏：${vj.id}，玩家 ${acc.username}`);

  let proc;
  try {
    proc = spawn(javaPath, args, {
      cwd: gameDir,
      env: { ...process.env },
      windowsHide: false,
    });
  } catch (e) {
    // spawn 同步失败（例如 Java 路径不存在）时，安全模式移走的 mods 必须还回去
    if (modsRenamed && fs.existsSync(modsBakDir)) {
      try { fs.renameSync(modsBakDir, modsDir); logger.info('安全模式：启动失败，已恢复 mods 目录'); }
      catch (err) { logger.warn(`恢复 mods 目录失败：${err.message}`); }
    }
    throw new Error(`启动 Java 失败：${e.message}`);
  }
  children.set(launchId, proc);

  // 加速档：把游戏进程优先级抬到「高于正常」，减少后台程序抢 CPU 造成的卡顿
  if (config.get('speedBoost') !== false) {
    try { os.setPriority(proc.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL); }
    catch (e) { logger.warn(`提升游戏进程优先级失败：${e.message}`); }
  }

  // 崩溃回溯：只保留最近 400 行输出，内存开销可忽略
  const tail = [];
  const pushTail = (line) => {
    tail.push(`[${new Date().toISOString()}] ${line}`);
    if (tail.length > 400) tail.shift();
  };

  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    if (!d.trim()) return;
    logger.info(d.trim());
    pushTail(d.trim());
    // 抓到「已对局域网开放」的端口就推给界面，公网联机可以直接用它做映射
    const port = detectLanPort(d);
    if (port) send('game:lanPort', { port });
  });
  proc.stderr.on('data', (d) => {
    if (!d.trim()) return;
    logger.warn(d.trim());
    pushTail(d.trim());
  });
  proc.on('error', (err) => {
    logger.error(`游戏进程错误：${err.message}`);
    children.delete(launchId);
    send('game:exit', { instanceId: launchId, code: -1 });
  });
  proc.on('close', (code) => {
    logger.info(`游戏已退出（退出码 ${code}）`);
    // 安全模式：恢复 mods 目录
    if (modsRenamed && fs.existsSync(modsBakDir)) {
      try { fs.renameSync(modsBakDir, modsDir); logger.info('安全模式：已恢复 mods 目录'); }
      catch (e) { logger.warn(`恢复 mods 目录失败：${e.message}`); }
    }
    children.delete(launchId);
    // 非正常退出：做一次本地归因，并把最近输出落盘，供用户/AI 进一步分析
    if (code !== 0) {
      try {
        const result = recordCrash(gameDir, instance, code, tail.join('\n'));
        send('game:crash', { instanceId: launchId, code, ...result });
      } catch (e) {
        logger.warn(`崩溃归因失败：${e.message}`);
      }
    }
    send('game:exit', { instanceId: launchId, code });
  });

  send('game:started', { instanceId: launchId });
  return true;
}

/** 崩溃特征库：命中第一条就作为主要归因 */
const CRASH_RULES = [
  { re: /java\.lang\.OutOfMemoryError|Java heap space|GC overhead limit exceeded/i,
    cause: '内存不足', tip: '在实例设置里调大内存，或降低渲染距离/关闭光影；32 位 Java 最多只能到 1.5G 左右。' },
  { re: /UnsupportedClassVersionError|class file version|requires Java\s*\d+|Unsupported major\.minor/i,
    cause: 'Java 版本不匹配', tip: '在设置 → Java 里换成对应版本（1.20.5+ 需 21，1.17+ 需 17，旧版需 8），或改用启动器自动匹配。' },
  { re: /ModResolutionException|Incompatible mod set|Missing or unsupported mandatory dependencies|requires .* which is missing/i,
    cause: '模组缺失前置 / 模组冲突', tip: '按报错提示补装前置模组；仍不行就用实例的「安全模式」启动，再用二分法排查新装的模组。' },
  { re: /NoSuchMethodError|NoClassDefFoundError|ClassNotFoundException|Mixin apply failed/i,
    cause: '模组与游戏版本不匹配', tip: '检查模组支持的 MC 版本与加载器版本，删掉不匹配的那个；光影/优化类模组也要对齐版本。' },
  { re: /GLFW error|Failed to create window|Pixel format|OpenGL|WGL/i,
    cause: '显卡驱动 / OpenGL 异常', tip: '更新显卡驱动；核显或远程桌面环境下可尝试关闭光影，或改用窗口模式启动。' },
  { re: /EXCEPTION_ACCESS_VIOLATION|A fatal error has been detected|SIGSEGV/i,
    cause: 'JVM/本地库崩溃', tip: '多为驱动或本地模组（如光影、优化）导致；先安全模式启动确认，再逐个排查。' },
  { re: /AccessDeniedException|拒绝访问|EBUSY|being used by another process/i,
    cause: '文件被占用 / 无权限', tip: '关闭占用该目录的程序（云盘同步、杀毒、另一个启动器），或把游戏目录移到非系统盘。' },
  { re: /UnknownHostException|Connect timed out|Failed to download|Connection reset/i,
    cause: '网络问题', tip: '在设置里切换下载镜像（BMCLAPI / 官方），或检查代理与防火墙。' },
];

/** 对崩溃日志做本地归因 */
function analyzeCrash(text) {
  const s = String(text || '');
  for (const r of CRASH_RULES) {
    if (r.re.test(s)) return { cause: r.cause, tip: r.tip };
  }
  return {
    cause: '未识别的异常退出',
    tip: '打开崩溃报告看最后的报错行；也可以在设置里开启「AI 崩溃归因」，让 AI 直接读日志给出原因。',
  };
}

/**
 * 落盘崩溃报告。crashRecorder 关闭时不写文件（只返回归因），
 * 避免用户明确关掉后仍然生成文件。
 */
function recordCrash(gameDir, instance, code, logText) {
  const analysis = analyzeCrash(logText);
  let report = '';
  if (config.get('crashRecorder') !== false) {
    try {
      const dir = path.join(gameDir, 'crash-reports');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      report = path.join(dir, `launcher-${stamp}.log`);
      const head = [
        `星云启动器崩溃报告`,
        `时间：${new Date().toLocaleString()}`,
        `实例：${instance.name || ''}（${instance.versionId || ''}）`,
        `退出码：${code}`,
        `归因：${analysis.cause}`,
        `建议：${analysis.tip}`,
        '────────────────────────',
      ].join('\n');
      fs.writeFileSync(report, `${head}\n${logText || '（没有捕获到游戏输出）'}\n`, 'utf8');
      logger.info(`崩溃报告已保存：${report}`);
    } catch (e) {
      logger.warn(`写入崩溃报告失败：${e.message}`);
      report = '';
    }
  }
  return { cause: analysis.cause, tip: analysis.tip, report, log: logText.slice(-4000) };
}

/**
 * 只下载 / 校验某个版本的全部游戏文件，不启动游戏。
 * 首页「下载版本」用它：先落盘，成功了再建实例，失败就不留残实例。
 * 复用 cancel()，所以界面上的「取消」对下载同样有效。
 */
async function prepare(mcVersion, gameDir, send) {
  const dir = gameDir || config.get('gameDir');
  fs.mkdirSync(dir, { recursive: true });
  const vj = await resolveVersionDetail(mcVersion, dir);
  // 单独下载版本也挂一个控制器，界面「取消」能中止它
  const ctrl = new AbortController();
  controllers.set('__prepare__', ctrl);
  try {
    await downloads.track(
      `下载 Minecraft ${vj.id}`,
      'version',
      (onProgress) => prepareGame(vj, dir, {
        signal: ctrl.signal,
        onProgress: (p) => {
          onProgress({
            percent: p.percent,
            received: p.bytesDone,
            total: p.bytesTotal,
            name: `下载 Minecraft ${vj.id} · ${p.current || '准备中'} (${p.completed}/${p.total})`,
          });
          if (send) send('download:progress', p);
        },
      }),
      { dest: path.join(dir, 'versions', vj.id) },
    );
  } finally {
    controllers.delete('__prepare__');
  }
  return { id: vj.id };
}

module.exports = {
  launch, prepare, cancel, isRunning, runningInstances, analyzeCrash,
  CanceledError, buildLaunchArgs, boostedMax, boostArgs,
};
