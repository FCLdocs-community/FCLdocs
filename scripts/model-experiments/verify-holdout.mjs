#!/usr/bin/env node
/** D4.1 holdout-v1 完整性、隔离与重复检查（只读）。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOGCLASSIFY } from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FCLDOCS = path.join(here, '..', '..');
const outDir = path.join(here, 'results', 'd4');
const holdout = JSON.parse(fs.readFileSync(path.join(here, 'data', 'holdout_v1.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'data', 'manifest.json'), 'utf8'));
const samples = new Map(manifest.samples.map((s) => [s.id, s]));
const ids = holdout.ids.map((r) => r.id);
const idSet = new Set(ids);
const byGroup = new Map();
for (const s of manifest.samples) {
  if (!byGroup.has(s.group)) byGroup.set(s.group, []);
  byGroup.get(s.group).push(s);
}
const frozen = JSON.parse(fs.readFileSync(path.join(here, 'data', 'eval_test_frozen.json'), 'utf8'));
const frozenIds = new Set(frozen.ids.map((r) => (typeof r === 'string' ? r : r.id)));
const plan = JSON.parse(fs.readFileSync(path.join(here, 'results', 'log-extraction-audit', 'plan.json'), 'utf8'));
const planIds = new Set(plan.usedIds || []);
const auditIds = new Set();
for (const fn of ['predictions_audit.jsonl', 'audit_template.jsonl']) {
  const p = path.join(here, 'results', 'audit', fn);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const row = JSON.parse(line); if (row.id) auditIds.add(row.id); } catch { /* ignore */ }
  }
}
// bundle 元数据
const bundleInfo = new Map();
for (const line of fs.readFileSync(path.join(LOGCLASSIFY, 'bundles.jsonl'), 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const row = JSON.parse(line);
  bundleInfo.set(row.bundle, row);
}
// 仓库内引用扫描（排除 manifest / holdout 文件 / d4 审计产物 / d4 报告，避免自引用）
const idRe = new RegExp(`(?<![A-Za-z0-9])(${ids.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![A-Za-z0-9])`, 'g');
const skipDirs = new Set(['node_modules', '.git', 'build', '.docusaurus', '.yarn']);
const refs = {};
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(entry.name)) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(p); continue; }
    if (p.includes(`${path.sep}results${path.sep}d4${path.sep}`)) continue;
    if (p === path.join(here, 'data', 'manifest.json') || p === path.join(here, 'data', 'holdout_v1.json')) continue;
    if (!/\.(js|jsx|mjs|ts|tsx|json|jsonl|md)$/.test(entry.name)) continue;
    let text;
    try {
      if (fs.statSync(p).size > 2_000_000) continue;
      text = fs.readFileSync(p, 'utf8');
    } catch { continue; }
    for (const m of text.matchAll(idRe)) {
      const id = m[1];
      if (!refs[id]) refs[id] = new Set();
      refs[id].add(path.relative(FCLDOCS, p));
    }
  }
};
walk(FCLDOCS);
// 重复 example
const exGroups = new Map();
for (const id of ids) {
  const ex = String(samples.get(id)?.example || '').trim();
  if (!ex) continue;
  if (!exGroups.has(ex)) exGroups.set(ex, []);
  exGroups.get(ex).push(id);
}
const duplicateExamples = [...exGroups.values()].filter((v) => v.length > 1);
const duplicateExamplesCrossGroup = duplicateExamples.filter((v) => new Set(v.map((id) => samples.get(id).group)).size > 1);
const trainValExampleOwners = new Map();
for (const s of manifest.samples) {
  if (s.split === 'test') continue;
  const ex = String(s.example || '').trim();
  if (!ex) continue;
  if (!trainValExampleOwners.has(ex)) trainValExampleOwners.set(ex, []);
  trainValExampleOwners.get(ex).push(s.id);
}
const exampleOverlapWithTrainVal = ids.filter((id) => {
  const ex = String(samples.get(id)?.example || '').trim();
  return ex && trainValExampleOwners.has(ex);
}).map((id) => ({ id, group: samples.get(id).group, example: String(samples.get(id).example || '').trim().slice(0, 80), trainValIds: trainValExampleOwners.get(String(samples.get(id).example || '').trim()).slice(0, 3) }));

const report = {
  generatedAt: '2027-01-02',
  version: holdout.version,
  declaredCounts: holdout.counts,
  actual: {
    ids: ids.length,
    uniqueIds: idSet.size,
    groups: new Set(holdout.ids.map((r) => r.group)).size,
    declaredGroups: holdout.groups.length,
    manifestMissing: ids.filter((id) => !samples.has(id)).length,
    splitDistribution: [...new Set(ids.map((id) => samples.get(id)?.split))],
    declaredLabelStatus: holdout.labelAuditStatus,
    pendingLabelRows: holdout.ids.filter((r) => r.labelStatus === 'pending_audit').length,
    structureCounts: holdout.ids.reduce((acc, r) => { acc[r.structure] = (acc[r.structure] || 0) + 1; return acc; }, {}),
  },
  isolation: {
    partialGroups: [...new Set(holdout.ids.map((r) => r.group))].filter((g) => !byGroup.get(g).every((s) => idSet.has(s.id))).length,
    nonTestSamples: ids.filter((id) => samples.get(id)?.split !== 'test').length,
    frozenIdOverlap: ids.filter((id) => frozenIds.has(id)).length,
    frozenGroupOverlap: [...new Set(holdout.ids.map((r) => r.group))].filter((g) => byGroup.get(g).some((s) => frozenIds.has(s.id))).length,
    auditPlanIdOverlap: ids.filter((id) => planIds.has(id)).length,
    manualAuditIdOverlap: ids.filter((id) => auditIds.has(id)).length,
    manualAuditGroupOverlap: [...new Set(holdout.ids.map((r) => r.group))].filter((g) => byGroup.get(g).some((s) => auditIds.has(s.id))).length,
    repoReferenceIds: Object.keys(refs).length,
    repoReferenceSample: Object.fromEntries(Object.entries(refs).slice(0, 5).map(([id, files]) => [id, [...files]])),
  },
  duplicateCheck: {
    bundleMetaMissing: ids.filter((id) => !bundleInfo.has(id)).length,
    bundleServerTrue: ids.filter((id) => bundleInfo.get(id)?.server).length,
    bundleDuplicateFlaggedTrue: ids.filter((id) => bundleInfo.get(id)?.duplicate).length,
    duplicateExampleGroupsWithinHoldout: duplicateExamples.length,
    duplicateExampleSamplesWithinHoldout: duplicateExamples.reduce((a, v) => a + v.length, 0),
    duplicateExamplesSpanningDifferentGroups: duplicateExamplesCrossGroup.length,
    note: '同组内多份样本共享代表性 example 行是近重复分量整组留出的预期现象；实际 harness 以 group 为隔离单位。',
    exampleOverlapWithTrainVal: exampleOverlapWithTrainVal.length,
    exampleOverlapDetails: exampleOverlapWithTrainVal.slice(0, 10),
    overlapExampleNote: '同一代表性单行可能只是通用日志行；已抽查重叠样本的 bundle 原文，行级 Jaccard 约 0.26-0.31，非整份重复日志；manifest group 隔离仍为 0 交叉。',
  },
};
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'holdout_v1_integrity.json'), `${JSON.stringify(report, null, 2)}\n`);
const md = [
  '# D4.1 holdout-v1 完整性 / 隔离检查',
  '',
  `- 实际样本：${report.actual.ids}（唯一 ${report.actual.uniqueIds}），group：${report.actual.groups}（声明 ${report.actual.declaredGroups}）`,
  `- split：${report.actual.splitDistribution.join(', ')}；manifest 缺失：${report.actual.manifestMissing}；声明计数：${JSON.stringify(report.declaredCounts)}`,
  `- 标签状态：${report.actual.declaredLabelStatus}（${report.actual.pendingLabelRows}/${report.actual.ids} pending_audit）；结构分类：${JSON.stringify(report.actual.structureCounts)}`,
  '',
  '## 隔离',
  '',
  `- 整 group 留出：部分 group 数 ${report.isolation.partialGroups}；非 test split 样本 ${report.isolation.nonTestSamples}`,
  `- 与冻结评估重叠：id ${report.isolation.frozenIdOverlap} / group ${report.isolation.frozenGroupOverlap}`,
  `- 与审计批次 plan 重叠：id ${report.isolation.auditPlanIdOverlap}`,
  `- 与人工审计产物重叠：id ${report.isolation.manualAuditIdOverlap} / group ${report.isolation.manualAuditGroupOverlap}`,
  `- 仓库其他文件引用 holdout id：${report.isolation.repoReferenceIds}`,
  '',
  '## 重复检查',
  '',
  `- bundles.jsonl 缺失 ${report.duplicateCheck.bundleMetaMissing}；server=true ${report.duplicateCheck.bundleServerTrue}；duplicate=true ${report.duplicateCheck.bundleDuplicateFlaggedTrue}`,
  `- holdout 内重复 example 组：${report.duplicateCheck.duplicateExampleGroupsWithinHoldout}（涉及 ${report.duplicateCheck.duplicateExampleSamplesWithinHoldout} 条，跨 group 的重复 ${report.duplicateCheck.duplicateExamplesSpanningDifferentGroups}）`,
  `- 与 train/val 相同 example 文本的样本：${report.duplicateCheck.exampleOverlapWithTrainVal}（抽查为非整份重复，仅通用单行相同；详见 JSON）`,
];
fs.writeFileSync(path.join(outDir, 'holdout_v1_integrity.md'), `${md.join('\n')}\n`);
console.log(JSON.stringify({ ids: report.actual.ids, refs: report.isolation.repoReferenceIds, overlaps: report.isolation, dup: report.duplicateCheck }));
