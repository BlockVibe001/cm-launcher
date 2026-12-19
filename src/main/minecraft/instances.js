const config = require('../config');

function listInstances() {
  return config.get('instances') || {};
}

function getInstance(id) {
  const all = listInstances();
  return all[id] || null;
}

function saveInstance(id, data) {
  const all = listInstances();
  if (all[id]) {
    all[id] = { ...all[id], ...data };
  } else {
    all[id] = {
      name: data.name || id,
      versionId: data.versionId || '',
      gameDir: data.gameDir,
      modLoader: data.modLoader || 'vanilla',
      loaderVersion: data.loaderVersion || '',
      javaPath: data.javaPath || '',
      memory: data.memory || null,
      jvmArgs: data.jvmArgs || '',
      icon: data.icon || '⛏',
      ...data,
    };
  }
  config.set('instances', all);
  return all[id];
}

/**
 * 复制实例：只复制实例配置（版本 / 加载器 / 内存 / JVM 参数等），
 * 不复制 gameDir 里的游戏文件 —— 副本与原实例共用同一份游戏目录。
 */
function copyInstance(id) {
  const src = getInstance(id);
  if (!src) throw new Error('实例不存在');
  const all = listInstances();
  const names = new Set(Object.values(all).map((x) => x && x.name));
  let name = `${src.name || '实例'} 副本`;
  let n = 2;
  while (names.has(name)) name = `${src.name || '实例'} 副本 ${n++}`;
  let newId = `inst_${Date.now().toString(36)}`;
  while (all[newId]) newId += '_';
  all[newId] = { ...src, name };
  config.set('instances', all);
  return { id: newId, ...all[newId] };
}

function deleteInstance(id) {
  const all = listInstances();
  // 所有实例都允许删除（包括最初的默认实例），启动器不保留任何"钉子户"。
  delete all[id];
  config.set('instances', all);
  if (config.get('selectedInstance') === id) {
    // 选中的实例没了：自动落到剩余的第一个；一个都不剩则置空，由界面引导下载。
    const rest = Object.keys(all);
    config.set('selectedInstance', rest[0] || '');
  }
}

module.exports = { listInstances, getInstance, saveInstance, copyInstance, deleteInstance };
