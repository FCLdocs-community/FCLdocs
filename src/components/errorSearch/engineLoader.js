/**
 * 诊断引擎异步入口：把 matcher / searchPipeline（含 extractor/templates）
 * 从 /error/search 初始路由 chunk 中拆出，按用途分别加载：
 * - matcher：规则匹配所需的小 chunk，点击分析时优先就绪；
 * - pipeline：解决方案/模型后处理的大 chunk，后台静默预取。
 */
let cachedMatcher = null;
let cachedPipeline = null;

export function loadMatcher() {
  if (!cachedMatcher) {
    cachedMatcher = import('./matcher.js').catch((error) => {
      cachedMatcher = null;
      throw error;
    });
  }
  return cachedMatcher;
}

export function loadPipeline() {
  if (!cachedPipeline) {
    cachedPipeline = import('./searchPipeline.js').catch((error) => {
      cachedPipeline = null;
      throw error;
    });
  }
  return cachedPipeline;
}

export function loadSearchCore() {
  return Promise.all([loadMatcher(), loadPipeline()]).then(([matcher, pipeline]) => ({ matcher, pipeline }));
}

export function resetSearchCoreCache() {
  cachedMatcher = null;
  cachedPipeline = null;
}
