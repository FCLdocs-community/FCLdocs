import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

describe('D4.1 holdout 独立人工盲审清单', () => {
  const holdout = readJson('scripts/model-experiments/data/holdout_v1.json');
  const auditPath = 'scripts/model-experiments/results/d4/holdout_v1_blind_audit.jsonl';
  const rows = fs.readFileSync(auditPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

  it('审计清单数量与 holdout-v1 完全一致，且每条都可追溯到 bundle 路径', () => {
    expect(rows).toHaveLength(151);
    expect(rows).toHaveLength(holdout.ids.length);
    expect(rows.map((r) => r.id)).toEqual(holdout.ids.map((r) => r.id));
    expect(new Set(rows.map((r) => r.id)).size).toBe(151);
    for (const row of rows) {
      expect(row.bundlePath).toBe(`/home/HDD/logshare/logshare-logs-20261212/${row.id}`);
      expect(row.group).toBe(holdout.ids.find((x) => x.id === row.id).group);
    }
  });

  it('盲审文件不包含任何模型/规则预测或参考结论字段', () => {
    const forbiddenKeys = [
      'modelTop', 'modelTop3', 'modelScore', 'pipelineTop', 'pipelineTopSource', 'ruleTop',
      'ruleTop3', 'rootCause', 'rootCauseLineNo', 'structure', 'flags', 'category',
      'example', 'entitiesType', 'solutionFault', 'prediction', 'predicted',
    ];
    for (const row of rows) {
      for (const key of forbiddenKeys) expect(row[key]).toBeUndefined();
      expect(JSON.stringify(row)).not.toMatch(/modelTop|pipelineTop|ruleTop|rootCause|entitiesType|solutionFault/);
    }
  });

  it('人工标签与证据字段保持空白，允许标签集合明确且未被自动填充', () => {
    const allowed = ['confirmed_root_cause', 'multiple_candidates', 'multi_session', 'unclear', 'insufficient_evidence'];
    for (const row of rows) {
      expect(row.allowedLabels).toEqual(allowed);
      expect(row.label).toBe('');
      expect(row.evidenceLines).toEqual([]);
      expect(row.notes).toBe('');
      expect(row.reviewer).toBe('');
      expect(row.reviewedAt).toBe('');
      expect(row.auditStatus).toBe('pending_manual_audit');
    }
    expect(fs.existsSync('scripts/model-experiments/results/d4/holdout_v1_blind_audit_README.md')).toBe(true);
  });
});
