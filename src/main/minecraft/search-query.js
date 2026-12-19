/**
 * 资源中心搜索词：中文 / 繁体中文 / English 统一成 Modrinth、CurseForge 能命中的英文关键词。
 *
 * 不依赖在线翻译：先把繁体转成简体，再按「具体 Mod 名 → 类型词 → 通用词」的顺序替换。
 * 例如：
 *   鈉 / 钠 / Sodium       → sodium
 *   模組 / 模组 / Mod      → mod
 *   資源包 / 材质包         → resource pack
 *   植物魔法                → botania
 */

const TRADITIONAL_PHRASES = [
  ['模組', '模组'], ['資源包', '资源包'], ['材質包', '材质包'], ['數據包', '数据包'],
  ['整合包', '整合包'], ['世界', '世界'], ['地圖', '地图'], ['存檔', '存档'],
  ['遊戲', '游戏'], ['啟動', '启动'], ['設定', '设置'], ['動畫', '动画'],
  ['機械', '机械'], ['動力', '动力'], ['應用', '应用'], ['農夫', '农夫'],
  ['樂事', '乐事'], ['旅者', '旅者'], ['小地圖', '小地图'], ['記憶', '记忆'],
  ['優化', '优化'], ['效能', '性能'], ['動物', '动物'], ['生態', '生态'],
  ['建築', '建筑'], ['農業', '农业'], ['裝備', '装备'], ['藥水', '药水'],
  ['終界', '末地'], ['維度', '维度'], ['漢化', '汉化'], ['附屬', '附属'],
  ['槍械', '枪械'], ['現代', '现代'], ['中世紀', '中世纪'], ['空島', '空岛'],
  ['寶可夢', '宝可梦'], ['資源', '资源'],
];

// 常见繁体字 → 简体字；覆盖资源中心常搜的词和常见 Mod 名。
const TRADITIONAL_CHARS = {
  鈉: '钠', 鋰: '锂', 銣: '铷', 銦: '铟', 氪: '氪',
  鐵: '铁', 銅: '铜', 鑽: '钻', 礦: '矿', 龍: '龙', 劍: '剑', 藥: '药',
  樹: '树', 島: '岛', 維: '维', 終: '终', 組: '组', 體: '体', 線: '线',
  網: '网', 頁: '页', 設: '设', 啟: '启', 動: '动', 遊: '游', 戲: '戏',
  機: '机', 電: '电', 與: '与', 為: '为', 這: '这', 個: '个', 們: '们',
  來: '来', 時: '时', 候: '候', 會: '会', 對: '对', 還: '还', 過: '过',
  說: '说', 話: '话', 問: '问', 題: '题', 幫: '帮', 請: '请', 讓: '让',
  給: '给', 發: '发', 現: '现', 覺: '觉', 從: '从', 後: '后',
  圖: '图', 標: '标', 籤: '签', 進: '进', 階: '阶', 級: '级', 點: '点',
  擊: '击', 開: '开', 關: '关', 選: '选', 擇: '择', 載: '载', 試: '试',
  聽: '听', 讀: '读', 書: '书', 螢: '萤', 視: '视', 畫: '画', 質: '质',
  燈: '灯', 環: '环', 夢: '梦', 農: '农', 業: '业',
  屬: '属', 於: '于', 葉: '叶', 蟲: '虫', 魚: '鱼', 鳥: '鸟', 貓: '猫',
  狗: '狗', 馬: '马', 車: '车', 門: '门', 風: '风', 雲: '云', 雨: '雨',
  雷: '雷', 火: '火', 冰: '冰', 巖: '岩', 砂: '沙', 綠: '绿',
  紅: '红', 藍: '蓝', 黃: '黄', 紫: '紫', 黑: '黑', 白: '白',
};

// 具体 Mod / 光影 / 资源包名：长词优先，避免「植物魔法」被通用词「魔法」抢先替换。
const NAME_ALIASES = [
  ['钠', 'sodium'],
  ['锂', 'lithium'], ['虹彩', 'iris'], ['铷', 'rubidium'], ['铟', 'indium'],
  ['铁氧体', 'ferrite core'], ['星光', 'starlight'], ['氪', 'krypton'],
  ['机械动力', 'create'], ['通用机械', 'mekanism'], ['应用能源', 'ae2'],
  ['植物魔法', 'botania'], ['暮色森林', 'twilight forest'], ['亚历克斯生物', 'alexs mobs'],
  ['农夫乐事', 'farmers delight'], ['超多生物群系', 'biomes o plenty'],
  ['你将会去的生物群系', 'oh the biomes youll go'], ['方块宝可梦', 'cobblemon'],
  ['宝可梦', 'pixelmon'], ['精致背包', 'sophisticated backpacks'],
  ['旅行者背包', 'travelers backpack'], ['小地图', 'xaeros minimap'],
  ['旅行地图', 'journeymap'], ['物品管理器', 'jei'],
  ['苹果皮', 'appleskin'], ['饰品', 'curios'], ['神化', 'apotheosis'],
  ['帕秋莉手册', 'patchouli'], ['新生魔艺', 'ars nouveau'], ['血魔法', 'blood magic'],
  ['匠魂', 'tinkers construct'], ['沉浸工程', 'immersive engineering'],
  ['热力膨胀', 'thermal expansion'], ['工业时代', 'industrial craft'],
  ['格雷科技', 'gregtech'], ['林业', 'forestry'], ['神秘时代', 'thaumcraft'],
  ['巫术', 'witchery'], ['高清修复', 'optifine'],
  ['元素周期表', 'periodic table'], ['更好的战斗', 'better combat'],
  ['更好的动画', 'better animations'], ['更好的叶子', 'better leaves'],
  ['更快的加载', 'faster loading'], ['内存泄漏修复', 'memory leak fix'],
  ['实体剔除', 'entity culling'], ['即时渲染', 'immediately fast'],
  ['现代修复', 'modern fix'], ['星光修复', 'starlight'],
];

const TYPE_ALIASES = [
  ['模组', 'mod'], ['整合包', 'modpack'], ['光影', 'shader'],
  ['资源包', 'resource pack'], ['材质包', 'resource pack'], ['数据包', 'datapack'],
  ['世界', 'world'], ['地图', 'map'], ['存档', 'world save'],
  ['建筑', 'building'], ['科技', 'tech'], ['魔法', 'magic'],
  ['冒险', 'adventure'], ['优化', 'optimization'], ['性能', 'performance'],
  ['家具', 'furniture'], ['农业', 'farming'], ['食物', 'food'],
  ['武器', 'weapon'], ['工具', 'tools'], ['生物', 'mobs'], ['怪物', 'mobs'],
  ['村庄', 'village'], ['地牢', 'dungeon'], ['维度', 'dimension'],
  ['界面', 'ui'], ['动画', 'animation'], ['音效', 'sound'], ['音乐', 'music'],
  ['汉化', 'chinese'], ['中文', 'chinese'], ['附属', 'addon'], ['前置', 'library'],
  ['生存', 'survival'], ['空岛', 'skyblock'], ['宝可梦', 'cobblemon'],
  ['机械', 'tech'], ['铁路', 'rail'], ['枪械', 'gun'], ['现代', 'modern'],
  ['中世纪', 'medieval'], ['幻想', 'fantasy'], ['恐怖', 'horror'],
  ['硬核', 'hardcore'], ['光影包', 'shader'], ['材质', 'resource pack'],
];

function normalizeText(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toSimplified(value) {
  let s = normalizeText(value);
  for (const [from, to] of TRADITIONAL_PHRASES) s = s.split(from).join(to);
  let out = '';
  for (const ch of s) out += TRADITIONAL_CHARS[ch] || ch;
  return out.replace(/\s+/g, ' ').trim();
}

function replaceLiteral(text, from, to) {
  if (!from) return text;
  return text.split(from).join(` ${to} `);
}

function translateQuery(value) {
  let s = toSimplified(value);
  // 长词优先，避免「植物魔法」先被「魔法」拆走
  const names = NAME_ALIASES.slice().sort((a, b) => b[0].length - a[0].length);
  for (const [zh, en] of names) {
    if (s.toLowerCase().includes(zh.toLowerCase())) s = replaceLiteral(s, zh, en);
  }
  for (const [zh, en] of TYPE_ALIASES) {
    if (s.toLowerCase().includes(zh.toLowerCase())) s = replaceLiteral(s, zh, en);
  }
  return s.replace(/\s+/g, ' ').trim();
}

function uniq(list) {
  const seen = new Set();
  return list.filter((x) => {
    const key = x.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 返回按优先级排列的搜索词：
 * 1. 翻译后的英文（中文/繁中输入时）
 * 2. 简体化后的原文
 * 3. 用户原文
 * 纯英文输入只返回原文，避免额外请求。
 */
function buildSearchQueries(raw, projectType) {
  const original = normalizeText(raw);
  if (!original) return [''];
  const simplified = toSimplified(original);
  const translated = translateQuery(original);
  const candidates = [translated, simplified, original];
  // 某些英文单复数在 Modrinth 的全文索引里差别不大，但光影加一个复数兜底
  if (/^(shader|shaders)$/i.test(translated)) candidates.push('shaders');
  if (/^(resource pack|resourcepack|resource pack)$/i.test(translated)) candidates.push('resourcepack');
  return uniq(candidates);
}

module.exports = { buildSearchQueries, toSimplified, translateQuery };
