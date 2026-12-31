/**
 * 解决方案入口（兼容旧导入路径）。
 * 实现已拆分到 solution/shared.js、solution/extractor.js、solution/templates.js。
 */

export {
  dedupeDeps,
  parseMcVersionMismatch,
  parseFixAdd,
  parseFixReplace,
  parseFabricDepMismatch,
  cleanVersion,
  detectClassTransformers,
  parseModList,
  detectBrokenModClass,
  detectMissingCoremod,
  detectRequiredJava,
  formatRange,
} from "./solution/shared.js";
export { extractEntities } from "./solution/extractor.js";
export { buildSolution } from "./solution/templates.js";
