const os = require('os');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { app } = require('electron');

const MB = 1024 * 1024;

/**
 * 启动器自身所有进程的常驻内存合计（字节）。
 * 用 app.getAppMetrics() 而不是 process.getProcessMemoryInfo()：
 * 前者覆盖主进程 / 渲染进程 / GPU / 工具进程，而且 memory.workingSetSize 的单位是 KB。
 * （早先把 KB 当字节、又除了两次 1024，导致「启动器占用」和「已释放」恒为 0MB。）
 */
function appWorkingSetBytes() {
  try {
    const list = app.getAppMetrics();
    if (Array.isArray(list) && list.length) {
      let kb = 0;
      for (const m of list) kb += (m.memory && m.memory.workingSetSize) || 0;
      if (kb > 0) return kb * 1024;
    }
  } catch { /* 退回单进程读数 */ }
  return process.memoryUsage().rss;
}

/**
 * 获取系统内存信息
 */
function getMemoryInfo() {
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  const processBytes = appWorkingSetBytes();

  return {
    totalBytes: total,
    freeBytes: free,
    usedBytes: used,
    processBytes,
    totalMB: Math.round(total / MB),
    freeMB: Math.round(free / MB),
    usedMB: Math.round(used / MB),
    processMB: Math.round(processBytes / MB),
    usedPercent: Math.round((used / total) * 100),
  };
}

/**
 * 根据物理内存推荐 Minecraft 最大内存（MB），做法对齐 PCL2：
 *   1. 按物理内存分档给出基准值（档位越大，单档跨度越大）
 *   2. 上限封在物理内存的一半 —— PCL2 反复强调「别超过物理内存一半」，
 *      分多了反而因为 GC 停顿变卡，系统也可能被挤到换页
 *   3. 再按当前可用内存收一道，避免刚开完大型程序就分配爆掉
 *   4. 向下对齐到 256MB
 */
const LADDER = [
  { maxTotalMB: 4096, mem: 1024, band: '≤4GB' },
  { maxTotalMB: 6144, mem: 2048, band: '4~6GB' },
  { maxTotalMB: 8192, mem: 3072, band: '6~8GB' },
  { maxTotalMB: 12288, mem: 4096, band: '8~12GB' },
  { maxTotalMB: 16384, mem: 5120, band: '12~16GB' },
  { maxTotalMB: 24576, mem: 6144, band: '16~24GB' },
  { maxTotalMB: 32768, mem: 8192, band: '24~32GB' },
  { maxTotalMB: 65536, mem: 10240, band: '32~64GB' },
  { maxTotalMB: Infinity, mem: 12288, band: '>64GB' },
];

/** 按已装模组数量增加的堆上限：模组越多，需要预留的堆越大 */
function modBumpMB(modCount, modpack) {
  const n = Math.max(0, Number(modCount) || 0);
  let bump = 0;
  if (n > 500) bump = 8192;
  else if (n > 250) bump = 6144;
  else if (n > 120) bump = 4096;
  else if (n > 60) bump = 2048;
  else if (n > 30) bump = 1024;
  else if (n > 10) bump = 512;
  if (modpack) bump += 1024;
  return bump;
}

/**
 * 根据物理内存 + 当前可用内存 + 实例模组数量推荐最大堆。
 * opts: { modCount, modpack, totalMB, freeMB }
 *
 * 说明：JVM 的 -Xmx 是「最多可用」而不是「一启动就吃掉」，
 * 模组多时把上限抬高不会立刻占满物理内存；真正占多少由 JVM 按需增长。
 * 所以一万个模组也给 4G 是不对的，会频繁 GC / OOM。
 */
function recommendMemory(opts = {}) {
  const info = getMemoryInfo();
  const total = Math.round(opts.totalMB) || info.totalMB;
  const free = Math.round(opts.freeMB) || info.freeMB;
  const modCount = Math.max(0, Number(opts.modCount) || 0);
  const modpack = !!opts.modpack;

  const step = LADDER.find((s) => total <= s.maxTotalMB) || LADDER[LADDER.length - 1];
  const base = step.mem;
  const bump = modBumpMB(modCount, modpack);

  // 物理内存一半是硬上限；可用内存的 85% 再收一道
  const capByHalf = Math.floor(total / 2);
  const capByFree = Math.floor(free * 0.85);
  // 绝对上限 32GB：再高对 Minecraft 的收益很小，反而 GC 一次更久
  const hardCap = 32768;
  let recommended = Math.min(base + bump, capByHalf, capByFree, hardCap);

  recommended = Math.max(1024, Math.round(recommended / 256) * 256);

  const minRecommended = Math.max(512, Math.round(recommended / 8 / 128) * 128);
  const limited = recommended < base + bump;

  return {
    recommended,
    minRecommended,
    totalMB: total,
    freeMB: free,
    totalGB: Math.round((total / 1024) * 10) / 10,
    band: step.band,
    baseMB: base,
    modBumpMB: bump,
    modCount,
    modpack,
    limitMB: Math.min(capByHalf, capByFree, hardCap),
    limited,
    isBase: !bump && recommended === Math.round(base / 256) * 256,
  };
}

/* ============================================================================
 * 内存清理（1~6 级，对齐其他启动器 / Chunkbase 式启动器的「内存加速」）
 *
 * 关键区别：
 *  - 1~3 级不提权：V8 GC、EmptyWorkingSet（工作集修剪）、清空低优先级待机列表
 *  - 4~6 级弹 UAC 提权：提权后可对全系统进程修剪工作集，并通过
 *    ntdll!NtSetSystemInformation 清空待机列表（Standby List，大头，
 *    通常占 1~4GB）、刷新修改页列表、收缩系统文件缓存
 *
 * 「待机列表」是 Windows 给文件页做的缓存，清掉后 os.freemem() 立刻上涨，
 * 这就是别的启动器能「一下子清很多」的原因。
 * ========================================================================== */

/** Windows PowerShell 绝对路径（不依赖 PATH，打包后 PATH 可能被裁剪） */
const PS_EXE = (() => {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const p = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try { return fs.existsSync(p) ? p : 'powershell.exe'; } catch { return 'powershell.exe'; }
})();

/** 把 PowerShell 脚本交给系统执行：走 -EncodedCommand，绕开层层引号转义 */
function runPowerShell(script, timeout = 20000) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve('');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    execFile(
      PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout, maxBuffer: 1024 * 1024 },
      (err, stdout) => resolve(err ? '' : String(stdout || '').trim()),
    );
  });
}

/** P/Invoke 类型 + 公共 helper（普通 / 提权进程各自编译一次） */
const PS_COMMON = `
$ErrorActionPreference = 'Stop'
$cs = @'
using System;
using System.Runtime.InteropServices;
namespace CMm {
  public class Api {
    [DllImport("ntdll.dll")]
    public static extern int NtSetSystemInformation(int infoClass, IntPtr info, int length);
    [DllImport("psapi.dll")]
    public static extern bool EmptyWorkingSet(IntPtr hProc);
    [DllImport("kernel32.dll")]
    public static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    static extern int GetLastError();
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr h, int access, out IntPtr token);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    static extern bool LookupPrivilegeValue(string host, string name, out long luid);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TP newState,
        int len, IntPtr prev, IntPtr retLen);
    // Pack=4：LUID 是 4 字节对齐（两个 DWORD），默认 8 字节对齐会让结构错位，特权永远启用不了
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct TP { public int Count; public long Luid; public int Attr; }
    public static bool EnablePrivilege(string name) {
      IntPtr token;
      if (!OpenProcessToken(GetCurrentProcess(), 0x0028, out token)) return false;
      long luid;
      if (!LookupPrivilegeValue(null, name, out luid)) return false;
      TP tp;
      tp.Count = 1; tp.Luid = luid; tp.Attr = 2;
      bool ok = AdjustTokenPrivileges(token, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero);
      // AdjustTokenPrivileges 即使部分失败也可能返回 true；必须再查 LastError
      return ok && GetLastError() == 0;
    }
  }
}
'@
if (-not ('CMm.Api' -as [type])) { Add-Type -TypeDefinition $cs }

# SystemMemoryListInformation = 80。命令值按 SYSTEM_MEMORY_LIST_COMMAND 枚举：
# 2 EmptyWorkingSets / 3 FlushModified / 4 PurgeStandby / 5 PurgeLowPriorityStandby
# 这个信息类只接收一个 ULONG（4 字节），长度传 8 会返回 STATUS_INFO_LENGTH_MISMATCH。
function Invoke-MemList($command) {
  $ptr = [Runtime.InteropServices.Marshal]::AllocHGlobal(4)
  [Runtime.InteropServices.Marshal]::WriteInt32($ptr, 0, [int]$command)
  $status = [CMm.Api]::NtSetSystemInformation(80, $ptr, 4)
  [Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
  return $status
}

# 读可用内存和待机缓存。Windows 的“可用内存”本来就包含待机缓存，
# 所以清空待机列表后可用内存不一定上涨，必须单独记待机缓存的前后差。
function Get-MemorySnapshot {
  try {
    $m = Get-CimInstance -ClassName Win32_PerfRawData_PerfOS_Memory -ErrorAction Stop
    $standby = [int64]0
    foreach ($v in @($m.StandbyCacheNormalPriorityBytes, $m.StandbyCacheReserveBytes, $m.StandbyCacheCoreBytes)) {
      if ($v) { $standby += [int64]$v }
    }
    return [ordered]@{ free = [int64]$m.AvailableBytes; standby = $standby }
  } catch {
    return [ordered]@{ free = [int64]0; standby = [int64]0 }
  }
}

# 修剪指定 pid（自身进程，必成）
function Trim-Self($pids) {
  $n = 0
  foreach ($id in $pids) {
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($p) { try { if ([CMm.Api]::EmptyWorkingSet($p.Handle)) { $n++ } } catch {} }
  }
  return $n
}

# 修剪除自身外的全部进程（需要相应权限，收不动静默跳过）
function Trim-Others($pidSet) {
  $n = 0
  foreach ($p in Get-Process -ErrorAction SilentlyContinue) {
    if (-not $pidSet.ContainsKey($p.Id)) {
      try { if ([CMm.Api]::EmptyWorkingSet($p.Handle)) { $n++ } } catch {}
    }
  }
  return $n
}

# 收缩系统文件缓存：SystemFileCacheInformation = 21。x64 结构共 64 字节
# （5 个 SIZE_T + 2 个 ULONG + 对齐），CurrentSize / PeakSize 填 -1 表示尽可能缩小
function Shrink-FileCache {
  if (-not [Environment]::Is64BitProcess) { return -1001 }
  $ptr = [Runtime.InteropServices.Marshal]::AllocHGlobal(64)
  for ($i = 0; $i -lt 64; $i++) { [Runtime.InteropServices.Marshal]::WriteByte($ptr, $i, 0) }
  [Runtime.InteropServices.Marshal]::WriteIntPtr($ptr, 0, [IntPtr][int64]-1)
  [Runtime.InteropServices.Marshal]::WriteIntPtr($ptr, 8, [IntPtr][int64]-1)
  $status = [CMm.Api]::NtSetSystemInformation(21, $ptr, 64)
  [Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
  return $status
}
`;

/** 1~2 级：不提权脚本，输出 SELF n / SYS n */
function buildNormalScript(level, pids) {
  const pidList = pids.join(',');
  return PS_COMMON + `
$pids = @(${pidList})
$pidSet = @{}
foreach ($i in $pids) { $pidSet[[int]$i] = $true }

$self = Trim-Self $pids
$sys = if (${level} -ge 2) { Trim-Others $pidSet } else { 0 }
Write-Output ("SELF " + $self)
Write-Output ("SYS " + $sys)
`;
}

/** 3~6 级：提权脚本，JSON 结果写到 resultFile（UTF16LE，Node 按 utf16le 读）
 *  三级：全进程工作集 + 清空低优先级待机列表
 *  四级：升级为清空全部待机列表（大头，1~4GB）
 *  五级：+ 修改页写回 + 收缩系统文件缓存
 *  六级：整套操作连做两轮 */
function buildElevatedScript(level, pids, resultFile) {
  const pidList = pids.join(',');
  return PS_COMMON + `
$ErrorActionPreference = 'Continue'
$resultFile = '${resultFile}'
$rounds = if (${level} -ge 6) { 2 } else { 1 }

# 启动器自身的 pid（由主进程传入；注意不能用 PowerShell 自动变量 $PID）
$launcherPids = @(${pidList})
$launcherSet = @{}
foreach ($i in $launcherPids) { $launcherSet[[int]$i] = $true }

$doLowStandby = ${level} -ge 3
$doStandbyAll = ${level} -ge 4
$doModified = ${level} -ge 5
$doFileCache = ${level} -ge 5

$trimmed = 0
$lowStandby = 'NA'
$standby = 'NA'
$modified = 'NA'
$filecache = 'NA'

# 清空待机列表需要 SeProfileSingleProcessPrivilege；收缩文件缓存还要 SeIncreaseQuotaPrivilege。
# 管理员进程里这些特权默认都是禁用状态，必须先显式启用，否则会直接被拒。
if (${level} -ge 3) { [CMm.Api]::EnablePrivilege('SeProfileSingleProcessPrivilege') | Out-Null }
if ($doFileCache) { [CMm.Api]::EnablePrivilege('SeIncreaseQuotaPrivilege') | Out-Null }

$memBefore = Get-MemorySnapshot

function Invoke-StandbyRound {
  $script:trimmed += Trim-Self $launcherPids
  $script:trimmed += Trim-Others $launcherSet
  Start-Sleep -Milliseconds 150
  if ($script:doLowStandby) { $script:lowStandby = Invoke-MemList 5 }
  if ($script:doStandbyAll) { $script:standby = Invoke-MemList 4 }
  if ($script:doModified) {
    $script:modified = Invoke-MemList 3
    Start-Sleep -Milliseconds 200
    $script:filecache = Shrink-FileCache
  }
  Start-Sleep -Milliseconds 150
  # 上面操作又把部分页推进待机列表，再收一轮工作集并清空
  $script:trimmed += Trim-Others $launcherSet
  if ($script:doStandbyAll) { $script:standby = Invoke-MemList 4 }
  elseif ($script:doLowStandby) { $script:lowStandby = Invoke-MemList 5 }
}

for ($r = 0; $r -lt $rounds; $r++) { Invoke-StandbyRound }
Start-Sleep -Milliseconds 400
$memAfter = Get-MemorySnapshot

$obj = [ordered]@{
  trimmed = [int]$trimmed
  lowStandby = $lowStandby
  standby = $standby
  modified = $modified
  filecache = $filecache
  rounds = [int]$rounds
  freeBefore = [int64]$memBefore.free
  freeAfter = [int64]$memAfter.free
  standbyBefore = [int64]$memBefore.standby
  standbyAfter = [int64]$memAfter.standby
}
$obj | ConvertTo-Json -Compress | Set-Content -Path $resultFile -Encoding Unicode
`;
}

/**
 * 弹 UAC 提权运行脚本并等待结束。
 * 外层（不提权）PowerShell 用 Start-Process -Verb RunAs -Wait 拉起提权进程；
 * 用户在 UAC 点否 → Start-Process 抛异常 → 输出 CANCELLED。
 */
function runElevated(script, timeoutMs) {
  return new Promise((resolve) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const outer =
      "try { "
      + "$p = Start-Process -FilePath '" + PS_EXE.replace(/'/g, "''") + "' -Verb RunAs -Wait -PassThru -WindowStyle Hidden "
      + "-ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','" + encoded + "'); "
      + "Write-Output ('EXIT ' + $p.ExitCode) "
      + "} catch { Write-Output 'CANCELLED' }";
    execFile(
      PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', outer],
      { windowsHide: true, timeout: timeoutMs || 120000 },
      (err, stdout) => {
        if (err) return resolve({ launchError: true });
        const text = String(stdout || '');
        if (text.indexOf('CANCELLED') >= 0) return resolve({ cancelled: true });
        const m = /EXIT (-?\d+)/.exec(text);
        resolve({ exitCode: m ? parseInt(m[1], 10) : null });
      },
    );
  });
}

/** 'NA' / 数字字符串 → number | null */
function parseStatus(v) {
  if (v === undefined || v === null || v === 'NA') return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
}

/**
 * 清理内存。
 * @param {number} level 1~6；默认 2（标准）
 * 返回口径：freedMB 按启动器自身进程前后差；systemFreedMB 按系统可用内存前后差。
 */
async function cleanMemory(level) {
  let lv = parseInt(level, 10);
  if (!Number.isFinite(lv)) lv = 2;
  lv = Math.max(1, Math.min(6, lv));

  const sysBefore = os.freemem();
  const beforeBytes = appWorkingSetBytes();
  const pids = (() => {
    try { return app.getAppMetrics().map((m) => m.pid); } catch { return [process.pid]; }
  })();
  const actions = [];

  if (typeof global.gc === 'function') {
    global.gc();
    actions.push('gc');
  }

  let selfTrimmed = 0;
  let sysTrimmed = 0;
  let lowStandbyStatus = null;
  let standbyStatus = null;
  let modifiedStatus = null;
  let fileCacheStatus = null;
  let standbyBeforeMB = 0;
  let standbyAfterMB = 0;
  let standbyFreedMB = 0;
  let rounds = 0;
  let cancelled = false;
  let elevatedFailed = false;

  if (process.platform === 'win32') {
    if (lv <= 2) {
      const out = await runPowerShell(buildNormalScript(lv, pids), 40000);
      const selfM = /SELF (-?\d+)/.exec(out);
      const sysM = /SYS (-?\d+)/.exec(out);
      if (selfM) selfTrimmed = parseInt(selfM[1], 10) || 0;
      if (sysM) sysTrimmed = parseInt(sysM[1], 10) || 0;
      if (selfTrimmed > 0 || sysTrimmed > 0) actions.push('workingset');
    } else {
      const resultFile = path.join(os.tmpdir(), `cm-memclean-${process.pid}-${Date.now()}.json`);
      const r = await runElevated(buildElevatedScript(lv, pids, resultFile), 120000);
      cancelled = !!r.cancelled;
      elevatedFailed = !!r.launchError;
      if (!cancelled) {
        try {
          // Set-Content -Encoding Unicode 会带 UTF-16 BOM，JSON.parse 遇到 BOM 会直接失败
          const raw = fs.readFileSync(resultFile, 'utf16le').replace(/^\uFEFF/, '');
          const j = JSON.parse(raw);
          sysTrimmed = parseInt(j.trimmed, 10) || 0;
          lowStandbyStatus = parseStatus(j.lowStandby);
          standbyStatus = parseStatus(j.standby);
          modifiedStatus = parseStatus(j.modified);
          fileCacheStatus = parseStatus(j.filecache);
          rounds = parseInt(j.rounds, 10) || 1;
          const beforeStandby = Number(j.standbyBefore) || 0;
          const afterStandby = Number(j.standbyAfter) || 0;
          standbyBeforeMB = Math.round(beforeStandby / MB);
          standbyAfterMB = Math.round(afterStandby / MB);
          standbyFreedMB = Math.max(0, standbyBeforeMB - standbyAfterMB);
        } catch { /* 结果文件缺失：释放量仍可按前后差兜底 */ }
        try { fs.unlinkSync(resultFile); } catch { /* ignore */ }
        if (sysTrimmed > 0) actions.push('workingset');
        if (lowStandbyStatus === 0 || standbyStatus === 0) actions.push('standby');
        if (modifiedStatus === 0) actions.push('modified');
        if (fileCacheStatus === 0) actions.push('filecache');
      }
    }
  }

  // 给系统一点时间把换出 / purge 的页记到账上，再读一次
  await new Promise((r) => setTimeout(r, 700));

  const afterBytes = appWorkingSetBytes();
  const sysAfter = os.freemem();

  return {
    level: lv,
    elevated: lv >= 3,
    cancelled,
    elevatedFailed,
    freedMB: Math.max(0, Math.round((beforeBytes - afterBytes) / MB)),
    systemFreedMB: Math.max(0, Math.round((sysAfter - sysBefore) / MB)),
    appBeforeMB: Math.round(beforeBytes / MB),
    appAfterMB: Math.round(afterBytes / MB),
    selfTrimmed,
    sysTrimmed,
    lowStandbyStatus,
    standbyStatus,
    modifiedStatus,
    fileCacheStatus,
    standbyBeforeMB,
    standbyAfterMB,
    standbyFreedMB,
    rounds,
    actions,
  };
}

module.exports = { getMemoryInfo, recommendMemory, cleanMemory, LADDER };
