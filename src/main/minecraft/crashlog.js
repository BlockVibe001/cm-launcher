/* ============================================================
 * crashlog.js — 崩溃报告读取与归因（自研，纯本地文本解析）
 * 之前的崩溃归因界面是 Tauri 版本留下的，Electron 下没有后端命令，等于没有。
 * ============================================================ */
const fs = require('fs');
const path = require('path');

const MAX_READ = 512 * 1024;

const RULES = [
  { re: /java\.lang\.OutOfMemoryError|GC overhead limit exceeded|Could not reserve enough space/i,
    kind: 'memory', title: '内存不够用',
    tips: ['把实例的 JVM 最大内存调大（-Xmx4G 起，8G 更稳）', '关掉后台占内存的程序再进游戏', '开太多模组时考虑换 64 位 Java'] },
  { re: /ModResolutionException|Incompatible mod set|requires .* which is missing|Duplicate mods|fabric-api.*missing/i,
    kind: 'mod-dep', title: '模组依赖不完整或互相冲突',
    tips: ['到工具箱跑一次「Mod 体检」，按提示补齐前置 / 禁用重复的那份', '把最近新加的模组单独禁用后再试', '确认所有模组都是同一个加载器、同一大版本'] },
  { re: /Mixin apply|MixinTransformerError|Mixin.*failed|InvalidInjectionException/i,
    kind: 'mixin', title: 'Mixin 注入失败（模组和游戏版本对不上）',
    tips: ['检查报错里点名的模组版本是否支持当前 MC 版本', '关闭该模组，或升级到对应版本', 'OptiFine 与 Fabric 混装是常见原因，改用 Iris'] },
  { re: /UnsupportedClassVersionError|has been compiled by a more recent version|NoSuchMethodError|NoClassDefFoundError/i,
    kind: 'java', title: 'Java 版本不对',
    tips: ['1.17+ 需要 Java 17，1.20.5+ 需要 Java 21', '在实例设置里检查 Java 路径与版本', '让启动器自动匹配 Java'] },
  { re: /Failed to download|UnknownHostException|SocketTimeoutException|Connection refused|SSLHandshakeException/i,
    kind: 'network', title: '下载 / 联网失败',
    tips: ['在设置页把下载源切成 BMCLAPI 再试', '检查代理 / 加速器是否影响游戏联网', '换一个网络环境或稍后重试'] },
  { re: /GLFW error|OpenGL|Pixel format|WGL|nvoglv|ig\d+icd|driver/i,
    kind: 'gpu', title: '显卡 / OpenGL 问题',
    tips: ['更新显卡驱动到官方最新版', '关掉光影或把图像品质降到「流畅」', '双显卡笔记本请指定独显运行 Java'] },
  { re: /java\.io\.IOException: .*(saves|level\.dat)|Corrupted|chunk.*corrupt/i,
    kind: 'world', title: '存档读写异常',
    tips: ['先用「存档 → 备份」把当前存档备份一份', '用工具箱的存档编辑器检查 level.dat 是否可读', '必要时从上一次备份恢复'] },
  { re: /watchdog|Server thread.*stuck|Timed out|Deadlock/i,
    kind: 'hang', title: '游戏线程卡死',
    tips: ['先排除最近新增的模组', '减少模拟距离 / 实体数量', '检查存档里是否有大量掉落物或红石机器'] },
];

function crashDir(gameDir) {
  return path.join(String(gameDir || ''), 'crash-reports');
}

function list(gameDir) {
  const dir = crashDir(gameDir);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!/\.txt$/i.test(name)) continue;
    try {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (!st.isFile()) continue;
      out.push({ name, path: p, mtime: st.mtimeMs, size: st.size });
    } catch { /* 单个文件读不到就跳过 */ }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, 30);
}

function pick(text, re, def = '') {
  const m = text.match(re);
  return m ? String(m[1] || m[0]).trim() : def;
}

/** 从崩溃报告里抽关键信息：描述、异常、栈顶、版本、加载器、模组列表 */
function analyze(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8').slice(0, MAX_READ); } catch (e) { throw new Error('读不到崩溃报告：' + e.message); }

  const description = pick(text, /Description:\s*(.+)/i);
  const exceptionLine = pick(text, /^(?:java\.|net\.|com\.)[^\n]*Exception[^\n]*$/m)
    || pick(text, /^(?:java\.|net\.|com\.)[^\n]*Error[^\n]*$/m);
  const topFrame = pick(text, /^\s*at\s+([^\n(]+\([^\n]*\))/m);
  const version = pick(text, /Minecraft Version:\s*(.+)/i);
  // 加载器那一行通常写成「Fabric Loader: 0.15.0」，要把版本一起带上
  let loader = '';
  const lm = text.match(/(Fabric Loader|Quilt Loader|NeoForge|Forge)\s*:\s*([^\n]+)/i);
  if (lm) loader = `${lm[1].replace(/\s*Loader/i, '')} ${lm[2].trim()}`;
  if (!loader) loader = pick(text, /(?:Fabric|Quilt|NeoForge|Forge)[^\n]{0,24}version[^\n]*?:\s*([^\n]+)/i);

  // 「Mod List:」段落里的条目：每行可能是「id 文件名 版本」或表格化文本
  const mods = [];
  const idx = text.search(/Mod List:/i);
  if (idx >= 0) {
    const tail = text.slice(idx, idx + 20000).split(/\r?\n/).slice(1, 400);
    for (const line of tail) {
      const t = line.trim();
      if (!t || /^[-=]{3,}/.test(t)) continue;
      if (/^(Details|Stacktrace|Crash Report|—+)/i.test(t)) break;
      // 只取形如「模组ID  文件名.jar」的行，避免把说明文字也算进来
      const m = t.match(/^([a-z][a-z0-9_-]{2,40})\s+([^\s]+\.(?:jar|zip))(?:\s+([^\s]+))?/i);
      if (m) mods.push({ id: m[1], file: m[2], version: m[3] || '' });
      if (mods.length >= 60) break;
    }
  }

  const hay = `${description}\n${exceptionLine}\n${topFrame}`;
  const hints = [];
  for (const r of RULES) if (r.re.test(text)) hints.push({ kind: r.kind, title: r.title, tips: r.tips });

  // 报错里点名的模组 id：形如 modid 出现在异常行/栈顶
  const named = [];
  const namedSrc = `${exceptionLine} ${topFrame}`.toLowerCase();
  for (const m of mods) {
    if (namedSrc.includes(m.id.toLowerCase())) named.push(m.id);
    if (named.length >= 6) break;
  }

  let head = '';
  try { head = text.slice(0, 6000); } catch { /* 忽略 */ }

  return {
    file,
    name: path.basename(file),
    description,
    exception: exceptionLine,
    topFrame,
    version,
    loader,
    mods,
    namedMods: named,
    hints,
    hay,
    excerpt: head,
  };
}

module.exports = { list, analyze, crashDir };
