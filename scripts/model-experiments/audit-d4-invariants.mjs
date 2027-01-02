#!/usr/bin/env node
/**
 * D4.1 事实接口 / 块级证据 / 关系边 / 根因不确定性 完整性审查（只读）。
 * 在非 holdout 的真实 bundle（已知 id）上检查不变量，并统计模板剩余旧扁平字段依赖。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FCLDOCS, readBundle, bundleExists } from './lib/common.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(here, 'results', 'd4');
const { buildEvidenceChain } = await import(`${FCLDOCS}/src/components/errorSearch/evidenceChain.js`);
const { extractEntities } = await import(`${FCLDOCS}/src/components/errorSearch/solution/extractor.js`);
const { RELATION_TYPES } = await import(`${FCLDOCS}/src/components/errorSearch/relations.js`);
const { FACT_KEYS, getFact } = await import(`${FCLDOCS}/src/components/errorSearch/factInterface.js`);
const { segmentSessions } = await import(`${FCLDOCS}/src/components/errorSearch/sessions.js`);

const realIds = ['01nVRB', '0HQEKy', '05NAEK', '0GJUJS', '00tIv8', '0BMh24', 'PcdR83', '8eFiY6'];
const planPath = path.join(here, 'results', 'log-extraction-audit', 'plan.json');
if (fs.existsSync(planPath)) {
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  for (const id of (plan.batches?.[0]?.ids || []).slice(0, 12)) realIds.push(id);
}
const checkIds = [...new Set(realIds)];

// ---- 静态：templates 对旧扁平字段的剩余依赖 ----
const templatePath = path.join(FCLDOCS, 'src', 'components', 'errorSearch', 'solution', 'templates.js');
const extractorPath = path.join(FCLDOCS, 'src', 'components', 'errorSearch', 'solution', 'extractor.js');
const templateText = fs.readFileSync(templatePath, 'utf8');
const extractorText = fs.readFileSync(extractorPath, 'utf8');
const flatKeys = new Map();
for (const m of templateText.matchAll(/\be\.((?:logHas[A-Za-z0-9_]+)|(?:sessionLock[A-Za-z0-9_]*))/g)) {
  flatKeys.set(m[1], (flatKeys.get(m[1]) || 0) + 1);
}
const extractorFlatWrites = new Map();
for (const m of extractorText.matchAll(/\be\.((?:logHas[A-Za-z0-9_]+)|(?:sessionLock[A-Za-z0-9_]*))\s*=/g)) {
  extractorFlatWrites.set(m[1], (extractorFlatWrites.get(m[1]) || 0) + 1);
}
const sessionLockBranchMigrated = /getFact\(e, ["']sessionLockInvalid["']/.test(templateText)
  && /getFact\(e, ["']sessionLock["']/.test(templateText);

// ---- 真实 bundle 不变量 ----
const totals = {
  bundles: 0,
  unreadable: 0,
  blocks: 0,
  blocksByKind: {},
  factsChecked: 0,
  factSourceLineViolations: 0,
  blockRangeViolations: 0,
  blockSessionViolations: 0,
  blockMemberViolations: 0,
  duplicateBlockMemberIds: 0,
  nodesWithBlockIds: 0,
  relations: 0,
  legacyReportsRelations: 0,
  relationBasisMissing: 0,
  relationSourceMissing: 0,
  relationCrossSession: 0,
  relationUnknownType: 0,
  rootCandidates: 0,
  rootAmbiguousSamples: 0,
  rootCandidateRootMismatch: 0,
  rootTraceViolations: 0,
  rootCauseAmbiguousFlagMismatch: 0,
  factInterfaceSamples: 0,
  factInterfaceMismatches: 0,
  factInterfaceSourceLineViolations: 0,
  legacyFlatFieldsSampled: 0,
  legacyFlatFieldsRemaining: 0,
};
const failures = [];
for (const id of checkIds) {
  if (!bundleExists(id)) continue;
  let text;
  try { text = readBundle(id); } catch { totals.unreadable += 1; continue; }
  totals.bundles += 1;
  const lines = text.split(/\r?\n/);
  const seg = segmentSessions(text, {});
  const lineMeta = seg.lineMeta || [];
  const chain = buildEvidenceChain(text, { sessions: seg });
  const byId = new Map(chain.nodes.map((n) => [n.id, n]));
  const blockIdsSeen = new Set();
  for (const block of chain.blocks || []) {
    totals.blocks += 1;
    totals.blocksByKind[block.kind] = (totals.blocksByKind[block.kind] || 0) + 1;
    if (!(block.startLine >= 1 && block.endLine >= block.startLine && block.endLine <= lines.length)) {
      totals.blockRangeViolations += 1;
      failures.push({ id, type: 'block-range', block: block.blockId });
    }
    if (block.members.length !== block.endLine - block.startLine + 1
        || block.members.some((lineNo, i) => lineNo !== block.startLine + i)) {
      totals.blockRangeViolations += 1;
      failures.push({ id, type: 'block-members-range', block: block.blockId });
    }
    const startMeta = lineMeta[block.startLine - 1] || {};
    if (startMeta.sessionKey && block.sessionKey && startMeta.sessionKey !== block.sessionKey) {
      totals.blockSessionViolations += 1;
      failures.push({ id, type: 'block-session-start', block: block.blockId });
    }
    for (let idx = block.startLine - 1; idx < block.endLine; idx += 1) {
      const m = lineMeta[idx];
      if (m?.sessionKey && block.sessionKey && m.sessionKey !== block.sessionKey) {
        totals.blockSessionViolations += 1;
        failures.push({ id, type: 'block-session-span', block: block.blockId, line: idx + 1 });
        break;
      }
    }
    for (const fact of block.facts || []) {
      totals.factsChecked += 1;
      if (!(fact.sourceLine >= block.startLine && fact.sourceLine <= block.endLine && fact.sourceLine <= lines.length)) {
        totals.factSourceLineViolations += 1;
        failures.push({ id, type: 'fact-source-line', block: block.blockId, key: fact.key, sourceLine: fact.sourceLine });
      }
    }
    const memberSet = new Set(block.memberNodeIds || []);
    if (memberSet.size !== (block.memberNodeIds || []).length) totals.duplicateBlockMemberIds += 1;
    for (const nodeId of memberSet) {
      const node = byId.get(nodeId);
      if (!node || node.lineNo < block.startLine || node.lineNo > block.endLine
          || (block.sessionKey && node.sessionKey && node.sessionKey !== block.sessionKey)) {
        totals.blockMemberViolations += 1;
        failures.push({ id, type: 'block-member-node', block: block.blockId, nodeId });
      }
    }
    if (blockIdsSeen.has(block.blockId)) failures.push({ id, type: 'duplicate-block-id', block: block.blockId });
    blockIdsSeen.add(block.blockId);
  }
  for (const node of chain.nodes) {
    if ((node.blockIds || []).length) totals.nodesWithBlockIds += 1;
  }
  for (const edge of chain.edges || []) {
    totals.relations += 1;
    // reports 是兼容保留的报告结构边（非因果类型），不计为未知关系类型。
    if (edge.relation === 'reports') totals.legacyReportsRelations += 1;
    else if (!RELATION_TYPES.includes(edge.relation)) totals.relationUnknownType += 1;
    if (!edge.basis) totals.relationBasisMissing += 1;
    if (!Array.isArray(edge.sourceLines) || !edge.sourceLines.length
        || edge.sourceLines.some((ln) => !(ln >= 1 && ln <= lines.length))) totals.relationSourceMissing += 1;
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (from && to && from.sessionKey && to.sessionKey && from.sessionKey !== to.sessionKey) {
      totals.relationCrossSession += 1;
    }
  }
  totals.rootCandidates += (chain.rootCandidates || []).length;
  if (chain.rootCauseAmbiguous) totals.rootAmbiguousSamples += 1;
  if (Boolean(chain.rootCauseAmbiguous) !== ((chain.rootCandidates || []).length > 1)) {
    totals.rootCauseAmbiguousFlagMismatch += 1;
  }
  if (chain.rootCause) {
    const inCandidates = (chain.rootCandidates || []).some((n) => n.id === chain.rootCause.id);
    if (!inCandidates) totals.rootCandidateRootMismatch += 1;
    if (!chain.rootCause.lineNo || !lines[chain.rootCause.lineNo - 1]
        || !String(lines[chain.rootCause.lineNo - 1]).includes(String(chain.rootCause.raw || '').slice(0, 20))) {
      totals.rootTraceViolations += 1;
    }
  }

  // 事实接口与旧扁平字段一致性
  const entities = extractEntities(text);
  if (entities.factInterface) {
    totals.factInterfaceSamples += 1;
    for (const legacyKey of FACT_KEYS) {
      if (Object.hasOwn(entities, legacyKey)) {
        totals.legacyFlatFieldsRemaining += 1;
        failures.push({ id, type: 'legacy-flat-field-present', key: legacyKey });
      }
    }
    for (const fact of entities.factInterface.facts || []) {
      totals.legacyFlatFieldsSampled += 1;
      if (fact.sourceLine > 0) {
        const lineText = lines[fact.sourceLine - 1] || '';
        if (lineText !== fact.sourceRaw) {
          totals.factInterfaceSourceLineViolations += 1;
          failures.push({ id, type: 'fact-source-raw', key: fact.key, sourceLine: fact.sourceLine });
        }
      } else if (!fact.derived) {
        totals.factInterfaceSourceLineViolations += 1;
      }
      if (getFact(entities, fact.key) !== fact.value) totals.factInterfaceMismatches += 1;
    }
  }
}

const summary = {
  generatedAt: '2027-01-02',
  scope: {
    checkedBundles: totals.bundles,
    ids: checkIds,
    note: '只使用已知非 holdout bundle id；不遍历 HDD、不对 holdout 做调参。',
  },
  templates: {
    remainingFlatKeys: [...flatKeys.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count })),
    remainingFlatKeysCount: flatKeys.size,
    extractorFlatWrites: [...extractorFlatWrites.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count })),
    extractorFlatWritesCount: extractorFlatWrites.size,
    sessionLockBranchMigrated,
  },
  invariants: totals,
  failures: failures.slice(0, 50),
};
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'd4-invariants-audit.json'), `${JSON.stringify(summary, null, 2)}\n`);
const md = [
  '# D4.1 事实接口 / 块级证据完整性审查',
  '',
  `- 真实 bundle 检查数：${totals.bundles}（非 holdout 已知 id；不可读 ${totals.unreadable}）`,
  `- 块级证据：${totals.blocks} 个（${Object.entries(totals.blocksByKind).map(([k, v]) => `${k}=${v}`).join(' / ')}）；事实 ${totals.factsChecked} 条`,
  `- 块 sourceLine 越界：${totals.factSourceLineViolations}；块范围/成员非法：${totals.blockRangeViolations}；跨 session 块：${totals.blockSessionViolations}；成员节点归属错误：${totals.blockMemberViolations}；重复成员：${totals.duplicateBlockMemberIds}`,
  `- 关系边：${totals.relations} 条（其中兼容 reports 结构边 ${totals.legacyReportsRelations}）；未知类型 ${totals.relationUnknownType}；缺 basis ${totals.relationBasisMissing}；缺 sourceLines ${totals.relationSourceMissing}；跨 session ${totals.relationCrossSession}`,
  `- rootCandidates 总数：${totals.rootCandidates}；rootCauseAmbiguous 样本：${totals.rootAmbiguousSamples}；标志不一致：${totals.rootCauseAmbiguousFlagMismatch}；root 不在候选：${totals.rootCandidateRootMismatch}；root 原文回溯失败：${totals.rootTraceViolations}`,
  `- 事实接口样本：${totals.factInterfaceSamples}；旧扁平字段残留：${totals.legacyFlatFieldsRemaining}；事实读取不一致：${totals.factInterfaceMismatches}；sourceRaw 行号不一致：${totals.factInterfaceSourceLineViolations}`,
  '',
  '## 模板对旧扁平字段的剩余依赖',
  '',
  `- session_lock 分支已迁移到 getFact：${sessionLockBranchMigrated ? '是' : '否'}`,
  `- 模板剩余直接读取旧字段数：${flatKeys.size}（${[...flatKeys.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join('、') || '无'}）`,
  `- extractor 剩余旧扁平事实写入数：${extractorFlatWrites.size}（${[...extractorFlatWrites.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join('、') || '无'}）`,
  '',
  '## 失败明细',
  '',
  ...(failures.length ? failures.map((f) => `- ${JSON.stringify(f)}`) : ['- 无']),
];
fs.writeFileSync(path.join(OUT_DIR, 'd4-invariants-audit.md'), `${md.join('\n')}\n`);
console.log(JSON.stringify({ bundles: totals.bundles, blocks: totals.blocks, facts: totals.factsChecked, relations: totals.relations, failures: failures.length, remainingFlatKeys: flatKeys.size }));
if (failures.length) console.log(failures.slice(0, 10));
