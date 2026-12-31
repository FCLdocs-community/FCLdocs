/**
 * 纯前端轻量日志故障模型入口（兼容旧导入路径）。
 *
 * 已拆分为：
 * - model/hash.js      特征哈希、权重解析与稀疏线性推理
 * - evidenceChain.js   现场还原 + 证据链构造 + 根因选择
 * - model/classifier.js 证据链节点聚合分类
 *
 * 小模型只对证据链节点打分，输出现场、证据链和根因。
 */

export {
  murmur3,
  murmur3Range,
  normalizeText,
  featurize,
  parseModel,
  loadClassifier,
  classifyLine,
} from "./model/hash.js";
export { extractCandidates, collectCandidateNodes, extractScene, buildEvidenceChain, selectRootCause } from "./evidenceChain.js";
export { classifyLog } from "./model/classifier.js";
