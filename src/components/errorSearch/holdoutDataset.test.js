import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reserveHoldoutFromBatch } from '../../../scripts/model-experiments/build-holdout.mjs';

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

describe('D4.4 独立留出集与盲测机制', () => {
  const holdout = readJson('scripts/model-experiments/data/holdout_v1.json');
  const manifest = readJson('scripts/model-experiments/data/manifest.json');
  const frozen = readJson('scripts/model-experiments/data/eval_test_frozen.json');
  const plan = readJson('scripts/model-experiments/results/log-extraction-audit/plan.json');

  it('holdout-v1 冻结、来源/版本/标签状态可追溯且可供评估工具复用', () => {
    expect(holdout.schema).toBe('d4-holdout-v1');
    expect(holdout.version).toBe('holdout-v1');
    expect(holdout.split).toBe('test');
    expect(holdout.labelAuditStatus).toBe('pending_audit');
    expect(holdout.dataSource.manifest).toContain('manifest.json');
    expect(holdout.dataSource.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(holdout.labelPolicy.rootBuckets).toEqual(expect.arrayContaining([
      'explicit_root', 'multi_candidate', 'multi_session_ambiguous', 'unjudgeable',
    ]));
    expect(holdout.ids).toHaveLength(holdout.counts.total);
    expect(new Set(holdout.ids.map((row) => row.id)).size).toBe(holdout.ids.length);
    expect(holdout.ids.every((row) => typeof row.id === 'string' && row.split === 'test')).toBe(true);
  });

  it('按近重复 group 整组留出，不与冻结评估/审计批次/train split 交叉', () => {
    const byGroup = new Map();
    for (const sample of manifest.samples) {
      if (!byGroup.has(sample.group)) byGroup.set(sample.group, []);
      byGroup.get(sample.group).push(sample);
    }
    const holdoutIds = new Set(holdout.ids.map((row) => row.id));
    const holdoutGroups = new Set(holdout.ids.map((row) => row.group));
    expect(holdoutGroups.size).toBe(holdout.groups.length);
    for (const group of holdoutGroups) {
      const fullGroup = byGroup.get(group) || [];
      expect(fullGroup.length).toBeGreaterThan(0);
      // 整个 group 的样本都在 holdout 里，截断版本不会被拆散
      expect(fullGroup.every((sample) => holdoutIds.has(sample.id))).toBe(true);
      expect(fullGroup.every((sample) => sample.split === 'test')).toBe(true);
    }
    const frozenIds = new Set(frozen.ids.map((row) => row.id));
    const frozenGroups = new Set(manifest.samples.filter((s) => frozenIds.has(s.id)).map((s) => s.group));
    const auditIds = new Set(plan.usedIds || []);
    expect(holdout.ids.some((row) => frozenIds.has(row.id))).toBe(false);
    expect(holdout.ids.some((row) => auditIds.has(row.id))).toBe(false);
    for (const group of holdoutGroups) expect(frozenGroups.has(group)).toBe(false);
  });

  it('保留多 session 歧义与无法判断样本并标记，不直接删除', () => {
    const ambiguous = holdout.ids.filter((row) => row.flags.includes('multi_session_ambiguous'));
    expect(ambiguous.length).toBe(holdout.counts.multiSessionAmbiguous);
    expect(ambiguous.length).toBeGreaterThan(0);
    expect(ambiguous.every((row) => row.structure === 'multi_session_ambiguous')).toBe(true);
    const unjudgeable = holdout.ids.filter((row) => row.flags.includes('unjudgeable_reference') || row.structure === 'unreadable');
    expect(unjudgeable.length).toBeGreaterThanOrEqual(holdout.counts.unjudgeable);
    expect(holdout.ids.every((row) => row.labelStatus === 'pending_audit')).toBe(true);
  });

  it('后续审计批次可按 group 整组预留约 10%，已有 holdout 不重复进入', () => {
    const fakeManifest = {
      samples: Array.from({ length: 20 }, (_, i) => ({
        id: `S${i}`,
        group: `G${Math.floor(i / 2)}`,
        split: 'train',
        category: 'mixin',
      })),
    };
    const batchIds = fakeManifest.samples.map((s) => s.id);
    const reserved = reserveHoldoutFromBatch(batchIds, fakeManifest, { ids: [{ id: 'S0' }] }, { ratio: 0.1, seed: 7 });
    // 每组 2 条，10% of 20 = 2 条 => 预留 1 个完整 group（2 条）
    expect(reserved.selectedSamples).toBe(2);
    expect(reserved.groups).toHaveLength(1);
    expect(reserved.ids).toHaveLength(2);
    expect(new Set(reserved.ids.map((r) => r.group)).size).toBe(1);
    expect(reserved.ids.every((row) => row.group !== 'G0')).toBe(true);
    expect(reserved.ids.every((row) => row.labelStatus === 'pending_audit')).toBe(true);
  });
});
