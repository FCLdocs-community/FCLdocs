/**
 * D4.3 类型化因果关系：只在有明确来源依据时建立有向边。
 *
 * 关系类型：
 * - caused_by       外层事件明确由内层异常引起（Java Caused by 等）
 * - triggers        某事件触发了后续事件（如致命异常触发进程退出）
 * - consequent_of   当前事件是另一个事件的结果（如退出码是致命异常的结果）
 * - suppressed_by   当前异常是另一个异常的附属/被抑制异常
 * - correlated_with 有关联但无法证明因果（例如同一结构化错误块成员）
 */

export const RELATION_TYPES = Object.freeze([
  'caused_by',
  'triggers',
  'consequent_of',
  'suppressed_by',
  'correlated_with',
]);

/** 节点是否位于 Suppressed 异常子树中（不能取代主异常成为根因）。 */
export function isSuppressedSubtree(node, byId) {
  let current = node;
  let steps = 0;
  while (current && steps < 50) {
    if (current.isSuppressed) return true;
    current = current.parentId ? byId.get(current.parentId) : null;
    steps += 1;
  }
  return false;
}

function sameSession(a, b) {
  if (!a || !b) return false;
  if (!a.sessionKey || !b.sessionKey) return true;
  return a.sessionKey === b.sessionKey;
}

/** 沿明确的 caused_by 边追到最内层根因；没有明确边时返回原节点。 */
export function resolveCausalLeaf(node, edges, byId, allowed = null, maxSteps = 20) {
  if (!node) return node;
  let current = node;
  const seen = new Set([current.id]);
  for (let step = 0; step < maxSteps; step += 1) {
    const nextEdge = (edges || []).find((edge) => edge.from === current.id
      && edge.relation === 'caused_by'
      && edge.to !== current.id);
    if (!nextEdge) break;
    const next = byId.get(nextEdge.to);
    if (!next || seen.has(next.id) || !sameSession(current, next)) break;
    if (next.role === 'noise') break;
    if (allowed && !allowed.has(next.id)) break;
    seen.add(next.id);
    current = next;
  }
  return current;
}

/** 同一结构化块里的多个异常若没有因果边，只能建立 correlated_with。 */
export function addBlockCorrelations(edges, nodes, blocks, byId) {
  const hasCausalPath = (fromId, toId) => {
    const queue = [fromId];
    const seen = new Set([fromId]);
    while (queue.length) {
      const id = queue.shift();
      for (const edge of edges) {
        if (edge.from !== id) continue;
        if (edge.relation !== 'caused_by' && edge.relation !== 'triggers' && edge.relation !== 'suppressed_by') continue;
        if (edge.to === toId) return true;
        if (!seen.has(edge.to)) { seen.add(edge.to); queue.push(edge.to); }
      }
    }
    return false;
  };
  for (const block of blocks || []) {
    const members = (block.memberNodeIds || [])
      .map((id) => byId.get(id))
      .filter((n) => n && n.kind === 'exception' && !n.isSuppressed && n.role !== 'noise');
    if (members.length < 2) continue;
    let added = 0;
    for (let i = 0; i < members.length && added < 3; i += 1) {
      for (let j = i + 1; j < members.length && added < 3; j += 1) {
        const a = members[i];
        const b = members[j];
        if (!sameSession(a, b)) continue;
        if (hasCausalPath(a.id, b.id) || hasCausalPath(b.id, a.id)) continue;
        if (edges.some((e) => e.relation === 'correlated_with'
          && ((e.from === a.id && e.to === b.id) || (e.from === b.id && e.to === a.id)))) continue;
        edges.push({
          from: a.id,
          to: b.id,
          relation: 'correlated_with',
          basis: 'same-structured-block',
          blockId: block.blockId,
          sourceLines: [a.lineNo, b.lineNo],
          sessionKey: a.sessionKey,
          sessionId: a.sessionId,
          confidence: 0.55,
        });
        added += 1;
      }
    }
  }
}

/** 删除跨 session 的因果边，并确保每条关系都带来源依据。 */
export function sanitizeRelations(edges, nodes, seg) {
  const byId = new Map((nodes || []).map((n) => [n.id, n]));
  const lineMeta = seg?.lineMeta || [];
  return (edges || []).filter((edge) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (from && to && !sameSession(from, to)) return false;
    const target = to || from;
    if (target && edge.sessionKey && target.sessionKey && edge.sessionKey !== target.sessionKey) return false;
    // 伪节点（crash-report@line）要求行号在 session 内
    if (!to && !from && edge.sourceLines?.length && lineMeta.length) {
      const meta = lineMeta[Math.max(0, Number(edge.sourceLines[0]) - 1)];
      if (meta?.sessionKey && edge.sessionKey && meta.sessionKey !== edge.sessionKey) return false;
    }
    return true;
  });
}

/** 收集同一现场里无法互相归因的多个候选根因（保留歧义，不强行单选）。 */
const ROOT_CANDIDATE_KINDS = new Set([
  'native-crash', 'native', 'mixin', 'dependency', 'mod-loading', 'shader',
  'exception', 'config', 'error',
]);

export function collectRootCandidates(pool, edges, byId) {
  const leaves = new Map();
  const allowed = new Set((pool || []).map((n) => n.id));
  for (const node of pool || []) {
    if (!node || node.role === 'noise' || node.role === 'result') continue;
    if (isSuppressedSubtree(node, byId)) continue;
    if (!['fatal', 'error'].includes(node.severity)) continue;
    if (!ROOT_CANDIDATE_KINDS.has(node.kind)) continue;
    // hs_err 的 Signal Handlers 表不是实际崩溃栈，不能成为根因候选。
    if (/^SIG(?:SEGV|ILL|ABRT|BUS):\s.*(?:crash_handler|mask=)/i.test(String(node.raw || ''))) continue;
    const leaf = resolveCausalLeaf(node, edges, byId, allowed);
    if (!leaf || leaf.role === 'noise' || leaf.role === 'result') continue;
    if (isSuppressedSubtree(leaf, byId)) continue;
    leaves.set(leaf.id, leaf);
  }
  return Array.from(leaves.values());
}
