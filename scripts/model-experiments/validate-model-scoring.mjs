#!/usr/bin/env node
/**
 * D4.1 模型评分策略验证（诊断，不作为准确率结论）。
 *
 * 复用 D1-D3 冻结评估的同一批 265 个可分类样本 id，只读取既有 predictions.jsonl 对比：
 * - 评分节点数是否减少（重复节点跳过）
 * - 结果是否标记未校准、是否保留 max 聚合但去掉按次数累加
 * - 规则主权是否保持、模型-only 是否 provisional、接近候选辅助排序是否触发
 *
 * 不重新训练、不修改权重/特征维度/标签数；holdout 未盲审，因此不宣称准确率提高。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FCLDOCS, MODEL_ROOT, readBundle, bundleExists, loadProduction, LABEL_TO_CATEGORY, sha256File,
} from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(here, 'results', 'd4');
const PRED_PATH = path.join(here, 'results', 'baseline-frozen', 'predictions.jsonl');
const preRows = fs.readFileSync(PRED_PATH, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const { model, entries } = await loadProduction(MODEL_ROOT);
const { classifyLog } = await import(`${FCLDOCS}/src/components/errorSearch/localModel.js`);
const { analyzeLog } = await import(`${FCLDOCS}/src/components/errorSearch/searchPipeline.js`);

const stats = {
  samplesRequested: preRows.length,
  samplesChecked: 0,
  skippedMissing: 0,
  preTotalScoredNodes: 0,
  postTotalScoredNodes: 0,
  samplesWithFewerScoredNodes: 0,
  totalSkippedDuplicateNodes: 0,
  samplesWithSkippedDuplicates: 0,
  samplesScoredZero: 0,
  preSamplesScoredZero: 0,
  resultsAllUncalibrated: true,
  modelScoringMetaPresent: 0,
  pipeline: {
    ruleSource: 0,
    modelSource: 0,
    none: 0,
    modelAssisted: 0,
    provisional: 0,
    needsConfirmation: 0,
    ruleSovereigntyViolations: 0,
    weakRefMatch: 0,
    weakRefEligible: 0,
  },
  prePipeline: {
    weakRefMatch: 0,
    weakRefEligible: 0,
    ruleSource: 0,
    modelSource: 0,
    none: 0,
  },
};

for (const row of preRows) {
  if (!bundleExists(row.id)) { stats.skippedMissing += 1; continue; }
  let raw;
  try { raw = readBundle(row.id); } catch { stats.skippedMissing += 1; continue; }
  stats.samplesChecked += 1;
  const preScored = Number(row.scoredNodes || 0);
  stats.preTotalScoredNodes += preScored;
  if (preScored === 0) stats.preSamplesScoredZero += 1;

  const m = classifyLog(model, raw, { limit: 100 });
  stats.postTotalScoredNodes += Number(m.scoredNodes || 0);
  if ((m.modelScoring?.skippedDuplicateNodes || 0) > 0) stats.samplesWithSkippedDuplicates += 1;
  stats.totalSkippedDuplicateNodes += Number(m.modelScoring?.skippedDuplicateNodes || 0);
  if (m.scoredNodes < preScored) stats.samplesWithFewerScoredNodes += 1;
  if (Number(m.scoredNodes || 0) === 0) stats.samplesScoredZero += 1;
  if (m.modelScoring) stats.modelScoringMetaPresent += 1;
  if ((m.results || []).some((r) => r.calibrated !== false || r.scoreKind !== 'uncalibrated-model-score')) {
    stats.resultsAllUncalibrated = false;
  }

  const p = analyzeLog(model, raw, entries);
  if (p.top?.source === 'rule') stats.pipeline.ruleSource += 1;
  else if (p.top?.source === 'model') stats.pipeline.modelSource += 1;
  else stats.pipeline.none += 1;
  if (p.top?.modelAssisted) stats.pipeline.modelAssisted += 1;
  if (p.top?.provisional) stats.pipeline.provisional += 1;
  if (p.top?.needsConfirmation) stats.pipeline.needsConfirmation += 1;
  if (p.ruleTop && p.top && p.top.source === 'model') stats.pipeline.ruleSovereigntyViolations += 1;

  if (p.top?.id) {
    const mapped = LABEL_TO_CATEGORY[p.top.id];
    if (row.category && mapped) {
      stats.pipeline.weakRefEligible += 1;
      if (mapped === row.category) stats.pipeline.weakRefMatch += 1;
    }
  }
  if (row.pipelineTop && row.pipelineTopSource) {
    if (row.pipelineTopSource === 'rule') stats.prePipeline.ruleSource += 1;
    else if (row.pipelineTopSource === 'model') stats.prePipeline.modelSource += 1;
    else stats.prePipeline.none += 1;
    if (LABEL_TO_CATEGORY[row.pipelineTop] && row.category) {
      stats.prePipeline.weakRefEligible += 1;
      if (LABEL_TO_CATEGORY[row.pipelineTop] === row.category) stats.prePipeline.weakRefMatch += 1;
    }
  }
}

const summary = {
  generatedAt: '2027-01-02',
  note: '仅为 D4 模型评分策略在既有冻结样本上的诊断统计；holdout 未盲审，不能解释为准确率提高。',
  modelRoot: MODEL_ROOT,
  weightsSha256: sha256File(path.join(MODEL_ROOT, 'weights.bin')),
  stats,
  reduction: {
    nodeScoreCallsPre: stats.preTotalScoredNodes,
    nodeScoreCallsPost: stats.postTotalScoredNodes,
    nodeScoreCallsReduction: stats.preTotalScoredNodes - stats.postTotalScoredNodes,
    reductionRate: stats.preTotalScoredNodes
      ? Number(((stats.preTotalScoredNodes - stats.postTotalScoredNodes) / stats.preTotalScoredNodes).toFixed(4))
      : 0,
    meanPreScoredNodes: Number((stats.preTotalScoredNodes / Math.max(1, stats.samplesChecked)).toFixed(2)),
    meanPostScoredNodes: Number((stats.postTotalScoredNodes / Math.max(1, stats.samplesChecked)).toFixed(2)),
  },
};
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'model-scoring-validation.json'), `${JSON.stringify(summary, null, 2)}\n`);
const md = [
  '# D4.1 模型评分策略验证（诊断）',
  '',
  `- 样本：D1-D3 冻结预测中的 ${stats.samplesChecked} 条可读取样本（跳过缺失 ${stats.skippedMissing}）；权重 sha256=\`${summary.weightsSha256}\`（未修改）`,
  '- 注意：holdout-v1 仍是 pending_audit，下列数字只是已有冻结样本上的诊断统计，不代表真实泛化准确率提高。',
  '',
  '## 评分调用是否减少',
  '',
  `- 评分节点总数：改造前 ${stats.preTotalScoredNodes} → 改造后 ${stats.postTotalScoredNodes}（减少 ${summary.reduction.nodeScoreCallsReduction}，${(summary.reduction.reductionRate * 100).toFixed(1)}%）`,
  `- 平均每样本评分节点：${summary.reduction.meanPreScoredNodes} → ${summary.reduction.meanPostScoredNodes}`,
  `- 出现重复节点跳过的样本：${stats.samplesWithSkippedDuplicates}；累计跳过重复节点 ${stats.totalSkippedDuplicateNodes}`,
  `- 评分节点减少的样本：${stats.samplesWithFewerScoredNodes}；评分为 0 的样本：改造前 ${stats.preSamplesScoredZero} → 改造后 ${stats.samplesScoredZero}`,
  `- 模型评分元数据齐全样本：${stats.modelScoringMetaPresent}/${stats.samplesChecked}；结果全部标记未校准：${stats.resultsAllUncalibrated}`,
  '',
  '## 规则主权与候选职责',
  '',
  `- 当前 pipeline 顶层来源：rule ${stats.pipeline.ruleSource} / model ${stats.pipeline.modelSource} / none ${stats.pipeline.none}`,
  `- 规则存在时模型越权覆盖：${stats.pipeline.ruleSovereigntyViolations} 条`,
  `- 接近候选模型辅助排序触发：${stats.pipeline.modelAssisted} 条；模型-only provisional：${stats.pipeline.provisional} 条；needsConfirmation：${stats.pipeline.needsConfirmation} 条`,
  `- 改造前 pipeline 顶层来源：rule ${stats.prePipeline.ruleSource} / model ${stats.prePipeline.modelSource} / none ${stats.prePipeline.none}`,
  `- 弱参考粗类匹配（仅诊断，非金标）：改造前 ${stats.prePipeline.weakRefMatch}/${stats.prePipeline.weakRefEligible}，改造后 ${stats.pipeline.weakRefMatch}/${stats.pipeline.weakRefEligible}`,
  '',
  '## 限制',
  '',
  '- max 聚合仍在（模型职责是规则辅助），已通过重复签名去重与取消按次数加分降低噪声；未修改模型权重/维度/标签。',
  '- 接近候选辅助排序是否真正改善排序，需要人工盲审或后续独立标注验证；当前冻结样本仅能证明规则主权未破坏、未出现模型评分缺失。',
  '- holdout 未完成盲审，不宣称模型评分准确率提高。',
];
fs.writeFileSync(path.join(OUT_DIR, 'model-scoring-validation.md'), `${md.join('\n')}\n`);
console.log(JSON.stringify(summary.reduction));
console.log(JSON.stringify(stats.pipeline));