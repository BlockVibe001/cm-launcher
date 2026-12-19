/* ============================================================
 * legacy-pe-core.js — 远古 PE 索引共享内核
 * Windows / Android 共用：数据、筛选、来源 URL、下载动作协议。
 * 不包含 DOM、Electron、下载实现；平台层负责执行 action。
 * ============================================================ */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.LegacyPeCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const DATA = [
    {
      id: 'zhuowei-modpescripts',
      name: 'ModPEScripts 合集',
      author: 'zhuowei',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: '早期 ModPE Script Runtime 的脚本合集，适合做 0.x 脚本结构参考。',
      repo: 'zhuowei/ModPEScripts',
      license: '未标注',
      stars: 42,
      archived: false,
      risk: 'high',
    },
    {
      id: 'beatzunknown-modpe',
      name: 'ModPE_Scripts',
      author: 'beatzunknown',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: 'MIT 许可的 ModPE 脚本集合，仓库结构比较干净。',
      repo: 'beatzunknown/ModPE_Scripts',
      license: 'MIT',
      stars: 6,
      archived: false,
      risk: 'high',
    },
    {
      id: 'theendermen-mcpe',
      name: 'MCPE-ModPE',
      author: 'TheEndermenGamer',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: '个人 ModPE 模组仓库，适合查找早期小功能脚本。',
      repo: 'TheEndermenGamer/MCPE-ModPE',
      license: '未标注',
      stars: 7,
      archived: false,
      risk: 'high',
    },
    {
      id: 'kioni-modpe',
      name: 'MCPE js / ModPE',
      author: 'Kioni',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: '较早的 MCPE JS 脚本仓库，体量小，适合逐文件查看。',
      repo: 'Kioni/ModPE',
      license: '未标注',
      stars: 5,
      archived: false,
      risk: 'high',
    },
    {
      id: 'zchbrntmr-modpe',
      name: 'ModPE-Scripts',
      author: 'zchbrntmr',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: '2015 年前后的 ModPE 脚本集合，属于远古区常见样本。',
      repo: 'zchbrntmr/ModPE-Scripts',
      license: '未标注',
      stars: 4,
      archived: false,
      risk: 'high',
    },
    {
      id: 'arceusmatt-dusk',
      name: 'Dusk',
      author: 'ArceusMatt',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: 'ModPE 客户端 / 模组菜单项目，可用于研究旧版 ModPE UI。',
      repo: 'ArceusMatt/Dusk',
      license: '未标注',
      stars: 6,
      archived: false,
      risk: 'high',
    },
    {
      id: 'farmintheopkrap-mcpe',
      name: 'MCPE Mods Examples',
      author: 'FarminTheOPKrap',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: 'Byteandahalf 风格的 MCPE 脚本示例，适合了解旧 API 写法。',
      repo: 'FarminTheOPKrap/MCPE-Mods-Examples',
      license: '未标注',
      stars: 1,
      archived: false,
      risk: 'high',
    },
    {
      id: 'glitchmaster-modpe',
      name: 'ModPE Scripts by Glitchmaster_PE',
      author: 'Glitchmaster-PE',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: '2016 年左右的个人 ModPE 脚本仓库，条目较少。',
      repo: 'Glitchmaster-PE/ModPE-Scripts',
      license: '未标注',
      stars: 0,
      archived: false,
      risk: 'high',
    },
    {
      id: 'arjay07-mcpe',
      name: 'MCPE Mod Scripts',
      author: 'arjay07',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: 'Apache-2.0 许可的 MCPE 脚本集合。',
      repo: 'arjay07/mcpe-mod-scripts',
      license: 'Apache-2.0',
      stars: 2,
      archived: false,
      risk: 'high',
    },
    {
      id: 'ljuwon-newmodpe',
      name: 'NewModPE',
      author: 'ljuwon321',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher Pro',
      desc: '面向 BlockLauncher Pro 的 ModPE 改善插件，仅适合旧版环境。',
      repo: 'ljuwon321/NewModPE',
      license: '未标注',
      stars: 4,
      archived: false,
      risk: 'high',
    },
    {
      id: 'hexdro-mcpe-mods',
      name: 'Minecraft PE Mods',
      author: 'Hexdro',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: '作者整理的旧 MCPE 模组 / Add-on 合集，含多个历史项目。',
      repo: 'Hexdro/Minecraft-PE-Mods',
      license: '未标注',
      stars: 4,
      archived: false,
      risk: 'high',
    },
    {
      id: 'orgz1-mcpe',
      name: 'MCPE-Mods',
      author: 'Orgz1AAA',
      type: 'script',
      era: '0.10–0.16',
      loader: 'BlockLauncher',
      desc: '2017 年的 MCPE 模组仓库，作为旧资源样本保留。',
      repo: 'Orgz1AAA/MCPE-Mods',
      license: '未标注',
      stars: 0,
      archived: false,
      risk: 'high',
    },
    {
      id: 'ak911-modern-mcpe-maps',
      name: 'modern_mcpe_maps',
      author: 'AK911',
      type: 'map',
      era: '0.x',
      loader: '无',
      desc: '2020 年整理的 MCPE 地图仓库，版本未核对；作为地图样本补充。',
      repo: 'AK911/modern_mcpe_maps',
      license: '未标注',
      stars: 0,
      archived: false,
      risk: 'medium',
    },
    {
      id: 'yukarichiba-mcpe-map',
      name: 'MCPE-Map',
      author: 'YukariChiba',
      type: 'map',
      era: '0.x',
      loader: '无',
      desc: '已归档的 MCPE 地图仓库，需要自行确认版本和目录结构。',
      repo: 'YukariChiba/MCPE-Map',
      license: '未标注',
      stars: 0,
      archived: true,
      risk: 'medium',
    },
    {
      id: 'ffive-mcpe-maps',
      name: 'mcpe-maps-mvp',
      author: 'ffive',
      type: 'map',
      era: '0.x',
      loader: '无',
      desc: '早期 MCPE 地图实验仓库，适合做格式与目录样本。',
      repo: 'ffive/mcpe-maps-mvp',
      license: '未标注',
      stars: 0,
      archived: false,
      risk: 'medium',
    },
    {
      id: 'fightingfire-texture-code',
      name: 'MCPE 材质代码片段',
      author: 'Fightingfire',
      type: 'texture',
      era: '0.x',
      loader: '无',
      desc: '旧版材质 resources.json 代码片段，不是完整材质包。',
      repo: 'Fightingfire/MCPE-Texture-code',
      license: '未标注',
      stars: 0,
      archived: false,
      risk: 'medium',
    },
    {
      id: 'sukrisus-recolour',
      name: 'MCPE 材质改色工具',
      author: 'Sukrisus',
      type: 'texture',
      era: '0.x',
      loader: '无',
      desc: '材质包改色工具，适合制作老材质变体，不是成品材质包。',
      repo: 'Sukrisus/Recolour-tool',
      license: '未标注',
      stars: 0,
      archived: false,
      risk: 'medium',
    },
    {
      id: 'koshys-blocklauncher-patch',
      name: 'BlockLauncher Android 7 兼容补丁',
      author: 'KoshysDev',
      type: 'tool',
      era: '0.14',
      loader: 'BlockLauncher',
      desc: '让 BlockLauncher 1.12.5 在 Android 7 上运行的兼容补丁与说明。',
      repo: 'KoshysDev/blocklauncher-android7-patch',
      license: 'Apache-2.0',
      stars: 2,
      archived: false,
      risk: 'high',
    },
    {
      id: 'dantheman-mcpe-mapper',
      name: 'MCPE-Mapper',
      author: 'DanTheMan827',
      type: 'tool',
      era: '0.x',
      loader: '无',
      desc: '旧 MCPE 地图转换工具，适合把地图转成其他格式。',
      repo: 'DanTheMan827/MCPE-Mapper',
      license: '未标注',
      stars: 0,
      archived: false,
      risk: 'medium',
    },
    {
      id: 'bledogit-minecraftmapper',
      name: 'MinecraftMapper',
      author: 'bledogit',
      type: 'tool',
      era: '0.x',
      loader: '无',
      desc: 'Minecraft PE 地图修改工具，适合查看旧地图结构。',
      repo: 'bledogit/MinecraftMapper',
      license: '未标注',
      stars: 0,
      archived: false,
      risk: 'medium',
    },
    {
      id: 'ia-castle-von-fatalis',
      name: 'Castle Von Fatalis',
      author: 'Von_Fatalis',
      type: 'map',
      era: 'a0.1–0.8',
      loader: '无',
      desc: '2012–2013 年的远古 PE Alpha 地图，Internet Archive 保留了 v1–v15 的原始文件。',
      source: 'archive',
      url: 'https://archive.org/details/castle-von-fatalis',
      downloadUrl: 'https://archive.org/download/castle-von-fatalis',
      license: '未标注（归档页）',
      stars: 0,
      archived: true,
      risk: 'medium',
    },
    {
      id: 'ia-mcpe-archive-2013',
      name: 'Minecraft Archive Project 2013',
      author: 'Minecraft Archive Project',
      type: 'tool',
      era: '0.x',
      loader: '无',
      desc: '2013 年 MCPE 版本 / 安装包归档，约 5.9 GB；用于补旧版本环境，不是单个地图。',
      source: 'archive',
      url: 'https://archive.org/details/Minecraft_Archive_Project_Minecraft_Pocket_Edition_2013',
      downloadUrl: 'https://archive.org/details/Minecraft_Archive_Project_Minecraft_Pocket_Edition_2013',
      license: '未标注（归档页）',
      stars: 0,
      archived: true,
      risk: 'medium',
    },
    {
      id: 'mediafire-apixelados-014',
      name: 'Apixelados HD 0.14.X 材质',
      author: 'LinkGamer56',
      type: 'texture',
      era: '0.14',
      loader: '无',
      desc: 'MCPE 0.14.X 的 HD 材质包，MediaFire 外部镜像；文件约 10.23 MB。',
      source: 'mediafire',
      url: 'https://www.mediafire.com/file/q4i5slbq6q6dakn/Minecraft+PE+0.14.X+Texture+Pack+Oficial+HD+Apixelados+v7+Sin+Bugs+Porteada+Por+LinkGamer56.zip',
      downloadUrl: 'https://www.mediafire.com/file/q4i5slbq6q6dakn/Minecraft+PE+0.14.X+Texture+Pack+Oficial+HD+Apixelados+v7+Sin+Bugs+Porteada+Por+LinkGamer56.zip',
      license: '未标注（外部镜像）',
      stars: 0,
      archived: false,
      risk: 'medium',
    },
    {
      id: 'mediafire-midnight-0143',
      name: 'Midnight 16x 0.14.3 材质',
      author: 'ItzPrincipeYT',
      type: 'texture',
      era: '0.14',
      loader: '无',
      desc: 'MCPE 0.14.3 的 16x PvP 材质，外部 MediaFire 文件；来源为旧视频说明。',
      source: 'mediafire',
      url: 'https://www.mediafire.com/file/avbs860nrsm9yg3/MidNight_%5B16x%5D_by_ItzPrincipeYT.apk/file',
      downloadUrl: 'https://www.mediafire.com/file/avbs860nrsm9yg3/MidNight_%5B16x%5D_by_ItzPrincipeYT.apk/file',
      license: '未标注（外部镜像）',
      stars: 0,
      archived: false,
      risk: 'medium',
    },
    {
      id: 'grontmc-lokicraft-014',
      name: 'LoKiCraft PureCartoon 0.14',
      author: '未标注',
      type: 'texture',
      era: '0.14',
      loader: '无',
      desc: '0.14.0 卡通风格材质包，外部站页面；下载前确认页面内的实际文件。',
      source: 'external',
      url: 'https://grontmc.uz/mod/46451-lokicraft-purecartoon',
      downloadUrl: 'https://grontmc.uz/mod/46451-lokicraft-purecartoon',
      license: '未标注（外部站）',
      stars: 0,
      archived: false,
      risk: 'medium',
    },
  ];

  const TYPE_META = {
    all: { icon: '🧭', label: '全部' },
    map: { icon: '🗺️', label: '地图' },
    texture: { icon: '🎨', label: '材质' },
    script: { icon: '🧩', label: '脚本' },
    tool: { icon: '🛠️', label: '工具' },
  };

  const ERA_OPTIONS = [
    ['all', '全部年代'],
    ['a0.1–0.8', 'a0.1–0.8'],
    ['0.10–0.16', '0.10–0.16'],
    ['0.14', '0.14'],
    ['0.x', '0.x（未细分）'],
  ];

  function sourceUrl(item) {
    return item.url || ('https://github.com/' + item.repo);
  }

  function downloadUrl(item) {
    return item.downloadUrl || (sourceUrl(item) + '/archive/HEAD.zip');
  }

  function sourceLabel(item) {
    return ({ github: 'GitHub 归档', archive: 'Internet Archive', mediafire: 'MediaFire', external: '外部站' })[item.source || 'github'];
  }

  function actionLabel(item) {
    if (item.source === 'archive') return '打开归档';
    if (item.source === 'mediafire' || item.source === 'external') return '外部下载';
    return '下载到本地';
  }

  function isDirectArchive(item) {
    return !item.source || item.source === 'github';
  }

  function safeFileName(name) {
    return String(name || 'legacy-pe').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
  }
  function filterItems(items, state) {
    const q = String((state && state.q) || '').trim().toLowerCase();
    return (items || DATA).filter((x) => {
      if (state && state.type && state.type !== 'all' && x.type !== state.type) return false;
      if (state && state.era && state.era !== 'all' && x.era !== state.era) return false;
      if (!q) return true;
      return [x.name, x.author, x.desc, x.repo, x.license, x.loader, x.url, x.source]
        .join(' ').toLowerCase().includes(q);
    });
  }

  function actionFor(item) {
    if (isDirectArchive(item)) {
      return { type: 'download', kind: 'legacy-pe', url: downloadUrl(item), name: safeFileName(item.name) + '.zip' };
    }
    return { type: 'open', url: downloadUrl(item) };
  }

  return {
    DATA,
    TYPE_META,
    ERA_OPTIONS,
    filterItems,
    sourceUrl,
    downloadUrl,
    sourceLabel,
    actionLabel,
    isDirectArchive,
    safeFileName,
    actionFor,
  };
});
