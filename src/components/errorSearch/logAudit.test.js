import { describe, expect, it } from 'vitest';
import {
  AUDIT_LOGS_PER_TASK,
  AUDIT_TASKS,
  appendAuditBatch,
  buildTrainQueue,
  selectNextAuditBatch,
  usedAuditIds,
} from '../../../scripts/model-experiments/lib/logAudit.mjs';

const makeSamples = (count = 400) => Array.from({ length: count }, (_, i) => ({
  id: `train-${i}`,
  split: 'train',
  category: `cat-${i % 7}`,
})).concat([
  { id: 'test-only', split: 'test', category: 'cat-0' },
  { id: 'val-only', split: 'val', category: 'cat-1' },
]);

describe('日志抽取审计批次抽样', () => {
  it('每批固定 5 个子任务，每个 30 份，且全部来自 train split', () => {
    const samples = makeSamples();
    const batch = selectNextAuditBatch(samples);
    expect(batch.tasks).toHaveLength(AUDIT_TASKS);
    expect(batch.tasks.map((t) => t.ids.length)).toEqual(Array(5).fill(AUDIT_LOGS_PER_TASK));
    const trainIds = new Set(samples.filter((s) => s.split === 'train').map((s) => s.id));
    for (const id of batch.ids) expect(trainIds.has(id)).toBe(true);
    expect(new Set(batch.ids).size).toBe(150);
  });

  it('固定种子可复现，下一批与已用样本不重复', () => {
    const samples = makeSamples();
    const first = selectNextAuditBatch(samples, {}, 20270102);
    expect(first.ids).toEqual(selectNextAuditBatch(samples, {}, 20270102).ids);
    const plan = appendAuditBatch({ batches: [], usedIds: [] }, first);
    const second = selectNextAuditBatch(samples, plan, 20270102);
    expect(usedAuditIds(plan).size).toBe(150);
    expect(plan.batches).toHaveLength(5);
    expect(plan.batches.map((task) => task.batch)).toEqual([1, 1, 1, 1, 1]);
    expect(second.ids.some((id) => usedAuditIds(plan).has(id))).toBe(false);
    expect(second.batch).toBe(2);
  });

  it('队列只含 train 样本并保持分层多样性', () => {
    const queue = buildTrainQueue(makeSamples(350));
    expect(queue).toHaveLength(350);
    expect(queue.every((s) => s.split === 'train')).toBe(true);
    expect(new Set(queue.slice(0, 30).map((s) => s.category)).size).toBe(7);
  });

  it('剩余日志不足一批时明确报错，不静默少抽', () => {
    expect(() => selectNextAuditBatch(makeSamples(149))).toThrow(/不足/);
  });
});
