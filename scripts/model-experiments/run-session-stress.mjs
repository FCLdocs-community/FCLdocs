#!/usr/bin/env node
/**
 * D4.1 session 分段压力测试 runner：统计正确分段 / 错误合并 / 错误拆分 / 无法确定归属。
 * 合成用例 + 明确列出的真实 bundle（通过 readBundle 按已知路径只读，不遍历 HDD）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syntheticCases, realCases } from './session-stress-cases.mjs';
import { readBundle } from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { FCLDOCS } = await import('./lib/common.mjs');
const { segmentSessions } = await import(`${FCLDOCS}/src/components/errorSearch/sessions.js`);

function evaluate(seg, expected) {
  const sessionCount = seg.sessions.length;
  const statuses = seg.sessions.map((s) => s.status);
  const exits = seg.sessions.flatMap((s) => s.exitCodes);
  const ambiguous = (seg.ambiguities || []).length > 0;
  const countOk = sessionCount === expected.sessions;
  const statusOk = !expected.statuses || JSON.stringify(statuses) === JSON.stringify(expected.statuses);
  const exitsOk = !expected.exits || JSON.stringify(exits) === JSON.stringify(expected.exits);
  const ambiguousOk = expected.ambiguous === undefined ? true : ambiguous === expected.ambiguous;
  const matched = countOk && statusOk && exitsOk && ambiguousOk;
  let category;
  if (matched) category = expected.ambiguous ? 'ambiguousAttribution' : 'correctSegmentation';
  else if (sessionCount < expected.sessions) category = 'wrongMerge';
  else if (sessionCount > expected.sessions) category = 'wrongSplit';
  else category = expected.ambiguous && !ambiguous ? 'undeterminedLost' : 'statusMismatch';
  return {
    category,
    matched,
    actual: { sessionCount, statuses, exits, ambiguous, ambiguities: seg.ambiguities?.length || 0 },
    expected,
  };
}

const results = [];
for (const c of syntheticCases) {
  const seg = segmentSessions(c.text);
  results.push({ id: c.id, kind: c.kind, source: 'synthetic', ...evaluate(seg, c.expected) });
}
let realReadFailed = 0;
for (const c of realCases) {
  let text = '';
  try { text = readBundle(c.id); } catch { realReadFailed += 1; continue; }
  const seg = segmentSessions(text);
  results.push({ id: c.id, kind: c.kind, source: 'real_bundle', ...evaluate(seg, c.expected) });
}

const stats = {
  total: results.length,
  synthetic: results.filter((r) => r.source === 'synthetic').length,
  real: results.filter((r) => r.source === 'real_bundle').length,
  correctSegmentation: results.filter((r) => r.category === 'correctSegmentation').length,
  wrongMerge: results.filter((r) => r.category === 'wrongMerge').length,
  wrongSplit: results.filter((r) => r.category === 'wrongSplit').length,
  ambiguousAttribution: results.filter((r) => r.category === 'ambiguousAttribution').length,
  statusMismatch: results.filter((r) => r.category === 'statusMismatch').length,
  undeterminedLost: results.filter((r) => r.category === 'undeterminedLost').length,
  realReadFailed,
};
const output = { generatedAt: '2027-01-02', stats, results };
const outDir = path.join(here, 'results', 'd4');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'session-stress-results.json'), `${JSON.stringify(output, null, 2)}\n`);
const failed = results.filter((r) => !r.matched);
const md = [
  '# D4.1 Session 分段压力测试结果',
  '',
  `- 用例总数：${stats.total}（合成 ${stats.synthetic}，真实 bundle ${stats.real}）`,
  `- 正确分段：${stats.correctSegmentation}`,
  `- 错误合并：${stats.wrongMerge}`,
  `- 错误拆分：${stats.wrongSplit}`,
  `- 无法确定归属（按预期保留 ambiguity）：${stats.ambiguousAttribution}`,
  `- 状态/归属不一致（其余）：${stats.statusMismatch + stats.undeterminedLost}`,
  '',
  '## 未通过用例',
  '',
  ...(failed.length ? failed.map((r) => `- ${r.id}（${r.kind}）：${r.category}，实际 ${JSON.stringify(r.actual)}，预期 ${JSON.stringify(r.expected)}`) : ['- 无']),
];
fs.writeFileSync(path.join(outDir, 'session-stress-results.md'), `${md.join('\n')}\n`);
console.log(JSON.stringify(stats));
for (const r of failed) console.log('FAIL', r.id, r.category, JSON.stringify(r.actual), JSON.stringify(r.expected));
