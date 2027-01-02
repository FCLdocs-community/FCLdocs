#!/usr/bin/env node
/**
 * D4.5 改造前基线分析：只读 D1-D3 已有冻结评估产物，不重新跑模型基准。
 * 输出 results/d4/model-role-analysis.json 与 .md。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const predictionsPath = path.join(here, 'results', 'baseline-frozen', 'predictions.jsonl');
const evalPath = path.join(here, 'results', 'baseline-frozen', 'eval.json');
const outDir = path.join(here, 'results', 'd4');
const rows = fs.readFileSync(predictionsPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const evalJson = JSON.parse(fs.readFileSync(evalPath, 'utf8'));

const scored = rows.map((r) => Number(r.scoredNodes || 0)).filter((n) => Number.isFinite(n));
const candidates = rows.map((r) => Number(r.chainCandidates || 0)).filter((n) => Number.isFinite(n));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs) => {
  const sorted = xs.slice().sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};
const sources = {};
const scoreBuckets = {};
let conflicts = 0;
let modelTopMatchesPipeline = 0;
let modelOnly = 0;
for (const row of rows) {
  sources[row.pipelineTopSource || 'none'] = (sources[row.pipelineTopSource || 'none'] || 0) + 1;
  if (row.pipelineNeedsConfirmation) conflicts += 1;
  if (row.pipelineTopSource === 'model') modelOnly += 1;
  if (row.modelTop && row.pipelineTop && row.modelTop === row.pipelineTop) modelTopMatchesPipeline += 1;
  const score = Number(row.modelScore);
  if (Number.isFinite(score)) {
    const bucket = score >= 0.95 ? '0.95-1.00' : score >= 0.85 ? '0.85-0.95' : score >= 0.7 ? '0.70-0.85'
      : score >= 0.5 ? '0.50-0.70' : '<0.50';
    scoreBuckets[bucket] = (scoreBuckets[bucket] || 0) + 1;
  }
}
const totalScoredNodes = scored.reduce((a, b) => a + b, 0);
const analysis = {
  generatedAt: '2027-01-02',
  source: {
    predictions: 'scripts/model-experiments/results/baseline-frozen/predictions.jsonl',
    eval: 'scripts/model-experiments/results/baseline-frozen/eval.json',
    note: '复用 D1-D3 冻结测试产物，不重新执行模型评估',
  },
  frozenSample: {
    sampled: evalJson.meta?.sampled ?? rows.length,
    classified: rows.length,
  },
  callFrequency: {
    classifyLogCallsPerLog: 1,
    nodeScoreCalls: totalScoredNodes,
    labelScoresEvaluatedTop5: totalScoredNodes * 5,
    askedMaxModelNodesPerLog: 24,
    meanScoredNodes: Number(mean(scored).toFixed(2)),
    medianScoredNodes: median(scored),
    maxScoredNodes: scored.length ? Math.max(...scored) : 0,
    meanChainCandidates: Number(mean(candidates).toFixed(2)),
    scoredNodesAtCap24: rows.filter((r) => Number(r.scoredNodes || 0) === 24).length,
  },
  scoreDistribution: {
    modelScoreBuckets: scoreBuckets,
    saturatedAtOrAbove095: rows.filter((r) => Number(r.modelScore) >= 0.95).length,
    saturatedRate: Number((rows.filter((r) => Number(r.modelScore) >= 0.95).length / Math.max(1, rows.length)).toFixed(4)),
    uncalibrated: true,
  },
  contribution: {
    pipelineTopSource: sources,
    modelOnlyTop: modelOnly,
    ruleModelConflict: conflicts,
    conflictRate: Number((conflicts / Math.max(1, rows.length)).toFixed(4)),
    modelTopEqualsPipelineTop: modelTopMatchesPipeline,
  },
  conclusions: [
    '模型每份日志遍历最多 24 个证据节点、每节点取 Top-5 标签分数，再做 max + hits 聚合。',
    `冻结测试 ${rows.length} 条可分类样本中，${sources.rule || 0} 条最终来自规则，模型直接作为最终来源 ${modelOnly} 条。`,
    `${conflicts} 条（${((conflicts / Math.max(1, rows.length)) * 100).toFixed(1)}%）存在规则/模型候选冲突；模型分数 ≥0.95 的样本 ${rows.filter((r) => Number(r.modelScore) >= 0.95).length} 条，分数高度饱和且未经校准。`,
    '因此 D4.5 需要：规则唯一根因时不参与覆盖；规则候选接近时才辅助排序；无规则时标记 provisional；冲突保留双方来源；重复节点只评分一次且去掉按次数累加分。',
  ],
};

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'model-role-analysis.json'), `${JSON.stringify(analysis, null, 2)}\n`);
const md = [
  '# D4.5 模型评分职责基线分析（改造前）',
  '',
  `- 数据来源：\`${analysis.source.predictions}\`（D1-D3 冻结测试，${analysis.frozenSample.classified} 条可分类样本）`,
  '- 未重新执行模型评估/训练，仅统计已有预测产物。',
  '',
  '## 调用频率',
  '',
  `- 每条日志 classifyLog 调用 1 次；窗口上限 24 个节点，实际平均评分节点 ${analysis.callFrequency.meanScoredNodes}、中位数 ${analysis.callFrequency.medianScoredNodes}、最大 ${analysis.callFrequency.maxScoredNodes}。`,
  `- 265 条样本合计节点评分 ${totalScoredNodes} 次，按每节点 Top-5 计约 ${totalScoredNodes * 5} 次标签分数评估；${analysis.callFrequency.scoredNodesAtCap24} 条样本触达 24 节点上限。`,
  `- 证据链候选平均 ${analysis.callFrequency.meanChainCandidates} 条/日志，模型只看其中前 24 条。`,
  '',
  '## 分数分布（未校准）',
  '',
  ...Object.entries(scoreBuckets).map(([bucket, count]) => `- ${bucket}：${count} 条`),
  '',
  `- 分数 ≥0.95 占比 ${(analysis.scoreDistribution.saturatedRate * 100).toFixed(1)}%；模型 softmax 已饱和，不能解释为概率。`,
  '',
  '## 实际贡献',
  '',
  ...Object.entries(sources).map(([source, count]) => `- pipelineTopSource=${source}：${count} 条`),
  `- 规则与模型候选冲突：${conflicts} 条（${(analysis.contribution.conflictRate * 100).toFixed(1)}%）；模型直接作为最终来源：${modelOnly} 条。`,
  '',
  '## 改造方向',
  '',
  ...analysis.conclusions.map((line) => `- ${line}`),
];
fs.writeFileSync(path.join(outDir, 'model-role-analysis.md'), `${md.join('\n')}\n`);
console.log(JSON.stringify(analysis.callFrequency));
console.log(JSON.stringify(analysis.contribution));
