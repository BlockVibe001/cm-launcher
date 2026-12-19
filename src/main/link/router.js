'use strict';

/**
 * 格式路由。顺序固定：陶瓦 -> Scaffolding -> PCL Legacy -> Manual。
 * CanHandle 内部异常必须吞掉视为 false：宁可漏判，不可误判。
 */
class LinkRouter {
  /**
   * @param {Array<{priority:number, backend:string, canHandle:(code:string)=>boolean}>} adapters
   * @param {object} fallback 永远可用的兜底适配器（Manual）
   */
  constructor(adapters = [], fallback) {
    this.adapters = adapters.slice().sort((a, b) => a.priority - b.priority);
    this.fallback = fallback;
  }

  /** @returns {{adapter:object, backend:string, matched:string}} */
  route(rawCode) {
    for (const adapter of this.adapters) {
      let ok = false;
      try {
        ok = adapter.canHandle(rawCode);
      } catch {
        ok = false;
      }
      if (ok) {
        return { adapter, backend: adapter.backend, matched: adapter.backend };
      }
    }
    return { adapter: this.fallback, backend: this.fallback.backend, matched: 'fallback' };
  }

  /** 给 UI 的识别提示文案；识别失败时返回 null，由 UI 显示“将按手动参数处理”。 */
  identify(rawCode) {
    const result = this.route(rawCode);
    return result.matched === 'fallback' ? null : result.backend;
  }
}

module.exports = { LinkRouter };
