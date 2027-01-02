/**
 * 日志抽取审计的确定性抽样。
 * 只从 manifest 的 train split 取样；每个 bundle 最多进入一个批次。
 */
import { makeRng } from './common.mjs';

export const AUDIT_TASKS = 5;
export const AUDIT_LOGS_PER_TASK = 30;

function shuffle(list, rng) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 按粗类别分层后再轮询交错，让每个子任务都覆盖多种日志。 */
export function buildTrainQueue(samples, seed = 20270102) {
  const byCategory = new Map();
  for (const sample of samples) {
    if (sample.split !== 'train') continue;
    if (!byCategory.has(sample.category)) byCategory.set(sample.category, []);
    byCategory.get(sample.category).push(sample);
  }
  const categories = [...byCategory.keys()].sort();
  const shuffled = new Map();
  for (const [index, category] of categories.entries()) {
    shuffled.set(category, shuffle(byCategory.get(category), makeRng(seed + index * 7919)));
  }

  const queue = [];
  let offset = 0;
  while (true) {
    let added = false;
    for (const category of categories) {
      const row = shuffled.get(category)[offset];
      if (row) {
        queue.push(row);
        added = true;
      }
    }
    if (!added) break;
    offset += 1;
  }
  return queue;
}

export function usedAuditIds(plan) {
  const ids = new Set(plan.usedIds || []);
  for (const batch of plan.batches || []) {
    for (const id of batch.ids || []) ids.add(id);
  }
  return ids;
}

/** 返回下一批 5 个只读子任务的清单，不修改输入。 */
export function selectNextAuditBatch(samples, plan = {}, seed = 20270102) {
  const used = usedAuditIds(plan);
  const rows = buildTrainQueue(samples, seed).filter((row) => !used.has(row.id));
  const ids = rows.slice(0, AUDIT_TASKS * AUDIT_LOGS_PER_TASK).map((row) => row.id);
  if (ids.length !== AUDIT_TASKS * AUDIT_LOGS_PER_TASK) {
    throw new Error(`train split 可审计日志不足：需要 150，剩余 ${ids.length}`);
  }
  const nextBatch = Math.max(0, ...(plan.batches || []).map((row) => Number(row.batch) || 0)) + 1;
  const tasks = Array.from({ length: AUDIT_TASKS }, (_, index) => ({
    task: index + 1,
    batch: nextBatch,
    ids: ids.slice(index * AUDIT_LOGS_PER_TASK, (index + 1) * AUDIT_LOGS_PER_TASK),
  }));
  return { batch: nextBatch, ids, tasks, remaining: rows.length - ids.length };
}

export function appendAuditBatch(plan, batch) {
  const next = {
    ...plan,
    // plan 以子任务为记录单位；不能把整个 batch 对象追加成一条，否则批号会每次虚增。
    batches: [...(plan.batches || []), ...batch.tasks.map((task) => ({ ...task, batch: batch.batch }))],
  };
  next.usedIds = [...usedAuditIds(next)];
  next.queueRemaining = batch.remaining;
  return next;
}
