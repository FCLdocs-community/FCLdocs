import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { arbitrateResults } from './arbitration.js';
import { classifyLog, parseModel } from './localModel.js';

function loadTestModel() {
  const meta = JSON.parse(readFileSync('static/models/log-cls/meta.json', 'utf8'));
  const bin = new Uint8Array(readFileSync('static/models/log-cls/weights.bin'));
  return parseModel(meta, bin);
}

const entries = [
  { id: '/error/rule-page-a', title: '规则页 A', url: '/a', severity: 'crash' },
  { id: '/error/rule-page-b', title: '规则页 B', url: '/b', severity: 'crash' },
];

describe('D4.5 模型职责调整', () => {
  it('重复节点只评分一次，聚合不再按出现次数累加，分数标记为未校准', () => {
    const model = loadTestModel();
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      ...Array.from({ length: 20 }, (_, i) => `[12:00:${String(i).padStart(2, '0')}] [Render thread/ERROR]: java.lang.NullPointerException: repeated failure`),
      '[12:01:00] [Render thread/ERROR]: java.lang.IllegalStateException: another distinct failure',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.modelScoring.candidateNodes).toBeGreaterThan(5);
    expect(r.modelScoring.scoredNodes).toBeLessThan(r.modelScoring.candidateNodes);
    expect(r.modelScoring.skippedDuplicateNodes).toBeGreaterThanOrEqual(10);
    expect(r.scoredNodes).toBe(r.modelScoring.scoredNodes);
    expect(r.modelScoring.calibrated).toBe(false);
    expect(r.modelScoring.scoreKind).toBe('uncalibrated-model-score');
    for (const result of r.results) {
      expect(result.calibrated).toBe(false);
      expect(result.scoreKind).toBe('uncalibrated-model-score');
    }
  });

  it('规则已有唯一明确根因时不需要模型参与覆盖', () => {
    const ruleResults = [{ entry: entries[0], score: 12000, confidence: 'high', severity: 'crash', reasons: ['指纹完全匹配'] }];
    const modelResults = [{ id: 'rule-page-b', title: '规则页 B', max: 0.99, severity: 'crash' }];
    const r = arbitrateResults({ ruleResults, modelResults, entries });
    expect(r.top.id).toBe('rule-page-a');
    expect(r.top.source).toBe('rule');
    expect(r.modelAssist).toBeNull();
    expect(r.modelRole).toBe('conflict-record');
    expect(r.conflicts?.resolvedBy).toBe('rule');
    expect(r.conflicts?.modelScoreKind).toBe('uncalibrated-model-score');
    expect(r.conflicts?.modelScoreCalibrated).toBe(false);
    expect(r.conflicts?.bothEvidencePreserved).toBe(true);
    expect(r.conflicts?.ruleSource).toBe('rule');
    expect(r.conflicts?.modelSource).toBe('model');
  });

  it('规则存在多个强度相近候选时，模型首选可以辅助排序但仍标为规则候选', () => {
    const ruleResults = [
      { entry: entries[0], score: 1000, confidence: 'medium', severity: 'crash', reasons: ['关键词组合'] },
      { entry: entries[1], score: 950, confidence: 'medium', severity: 'crash', reasons: ['关键词组合'] },
    ];
    const modelResults = [{ id: 'rule-page-b', title: '规则页 B', max: 0.91, severity: 'crash' }];
    const r = arbitrateResults({ ruleResults, modelResults, entries });
    expect(r.top.id).toBe('rule-page-b');
    expect(r.top.source).toBe('rule');
    expect(r.top.modelAssisted).toBe(true);
    expect(r.top.reasons.join(' ')).toContain('辅助排序');
    expect(r.modelAssist?.applied).toBe(true);
    expect(r.modelAssist?.promotedId).toBe('rule-page-b');
    expect(r.modelAssist?.previousTopId).toBe('rule-page-a');
    expect(r.modelRole).toBe('ranking-assist');
    expect(r.conflicts).toBeNull();
  });

  it('规则候选分数差距大时模型首选不能重排靠近的候选', () => {
    const ruleResults = [
      { entry: entries[0], score: 12000, confidence: 'high', severity: 'crash', reasons: ['指纹完全匹配'] },
      { entry: entries[1], score: 8000, confidence: 'medium', severity: 'crash', reasons: ['异常类名'] },
    ];
    const modelResults = [{ id: 'rule-page-b', title: '规则页 B', max: 0.98, severity: 'crash' }];
    const r = arbitrateResults({ ruleResults, modelResults, entries });
    expect(r.top.id).toBe('rule-page-a');
    expect(r.modelAssist).toBeNull();
    expect(r.modelRole).toBe('conflict-record');
    expect(r.top.needsConfirmation).toBe(true);
  });

  it('规则证据不足时模型候选只能作为 provisional 候选，不伪装成确定结论', () => {
    const modelResults = [{ id: 'rule-page-b', title: '规则页 B', max: 1, severity: 'crash' }];
    const r = arbitrateResults({ ruleResults: [], modelResults, entries });
    expect(r.top.id).toBe('rule-page-b');
    expect(r.top.source).toBe('model');
    expect(r.top.provisional).toBe(true);
    expect(r.top.needsConfirmation).toBe(true);
    expect(r.top.calibrated).toBe(false);
    expect(r.top.scoreKind).toBe('uncalibrated-model-score');
    expect(r.top.reasons.join(' ')).toContain('仅供参考');
    expect(r.modelRole).toBe('provisional-candidate');
    expect(r.conflicts).toBeNull();
  });

  it('规则与模型一致时不制造冲突，也不标记需要确认', () => {
    const ruleResults = [{ entry: entries[0], score: 12000, confidence: 'high', severity: 'crash', reasons: ['指纹完全匹配'] }];
    const modelResults = [{ id: 'rule-page-a', title: '规则页 A', max: 0.9, severity: 'crash' }];
    const r = arbitrateResults({ ruleResults, modelResults, entries });
    expect(r.top.id).toBe('rule-page-a');
    expect(r.conflicts).toBeNull();
    expect(r.top.needsConfirmation).toBeUndefined();
    expect(r.modelRole).toBe('not-needed');
  });
});
