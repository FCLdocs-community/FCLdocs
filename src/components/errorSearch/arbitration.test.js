import { describe, expect, it } from 'vitest';
import { arbitrateResults } from './arbitration.js';

const entries = [
  { id: '/error/错误码/rule-page', title: '规则页', url: '/rule', severity: 'crash' },
  { id: '/error/错误码/evidence-page', title: '证据页', url: '/evidence', severity: 'crash' },
];

describe('搜索结果显式仲裁', () => {
  it('规则候选保留页面与评分主权，实体不反向重排模型候选', () => {
    const ruleResults = [{ entry: entries[0], score: 123, confidence: 'high', severity: 'crash', reasons: ['原文命中'] }];
    const modelResults = [{ id: 'model-page', title: '模型页', max: 0.9, severity: 'crash' }];
    const { results, top } = arbitrateResults({
      ruleResults,
      modelResults,
      entities: { type: 'missing_dep', suspectPage: 'evidence-page' },
      entries,
    });
    expect(top.id).toBe('rule-page');
    expect(top.score).toBe(123);
    expect(top.source).toBe('rule');
    expect(results[1].id).toBe('model-page');
    expect(results[1].source).toBe('model');
    expect(results.some((r) => r.id === 'evidence-page')).toBe(false);
  });

  it('泛化规则候选也不被实体页面标签覆盖', () => {
    const generic = { ...entries[0], id: '/error/错误码/runtimeexception' };
    const ruleResults = [{ entry: generic, score: 123, confidence: 'high', severity: 'crash', reasons: ['原文命中'] }];
    const { top } = arbitrateResults({
      ruleResults,
      entities: { type: 'missing_dep', suspectPage: 'evidence-page' },
      entries,
    });
    expect(top.id).toBe('runtimeexception');
    expect(top.score).toBe(123);
    expect(top.source).toBe('rule');
  });

  it('没有规则候选时保留模型候选，实体只补充方案事实', () => {
    const modelResults = [{ id: 'model-page', title: '模型页', max: 0.8, severity: 'crash' }];
    const { top } = arbitrateResults({ modelResults, entities: { suspectPage: 'evidence-page' }, entries });
    expect(top.id).toBe('model-page');
    expect(top.source).toBe('model');
  });

  it('规则与模型都无候选时不使用实体反向补页', () => {
    const { top, fallbackUsed } = arbitrateResults({ entities: { suspectPage: 'evidence-page' }, entries });
    expect(top).toBeNull();
    expect(fallbackUsed).toBe(false);
  });

  it('失败状态下的可选 warning 不降低最终页面严重度', () => {
    const ruleResults = [{ entry: entries[0], score: 100, confidence: 'high', severity: 'crash' }];
    const { top } = arbitrateResults({ ruleResults, entities: { warningOnly: true }, outcome: 'crashed', launchState: 'failed' });
    expect(top.severity).toBe('crash');
  });

  it('warning 只调整严重度，不改变状态和候选页面', () => {
    const ruleResults = [{ entry: entries[0], score: 100, confidence: 'high', severity: 'crash' }];
    const { top } = arbitrateResults({ ruleResults, entities: { warningOnly: true, suspectPage: 'evidence-page' }, entries });
    expect(top.id).toBe('rule-page');
    expect(top.severity).toBe('warning');
    expect(top.score).toBe(100);
  });
});

describe('规则与模型冲突仲裁', () => {
  it('规则高置信且与模型不一致时保持规则优先，但显式标记需人工确认', () => {
    const ruleResults = [{ entry: entries[0], score: 123, confidence: 'high', severity: 'crash', reasons: ['原文命中'] }];
    const modelResults = [{ id: 'model-page', title: '模型页', max: 0.92, severity: 'crash' }];
    const { results, top, conflicts } = arbitrateResults({ ruleResults, modelResults, entries });
    expect(top.id).toBe('rule-page');
    expect(top.source).toBe('rule');
    // 模型不能仅凭较高分数推翻具有明确原文证据的规则结果
    expect(conflicts).not.toBeNull();
    expect(conflicts.resolvedBy).toBe('rule');
    expect(conflicts.ruleId).toBe('rule-page');
    expect(conflicts.modelId).toBe('model-page');
    expect(top.needsConfirmation).toBe(true);
    expect(top.reasons.join(' ')).toContain('模型候选');
    expect(results[1].id).toBe('model-page');
  });

  it('规则仅关键词级证据时仍保持规则优先，模型高分只能标记冲突', () => {
    const ruleResults = [{ entry: entries[0], score: 440, confidence: 'medium', severity: 'crash', reasons: ['关键词组合：demo'] }];
    const modelResults = [{ id: 'model-page', title: '模型页', max: 0.9, severity: 'crash' }];
    const { results, top, conflicts } = arbitrateResults({ ruleResults, modelResults, entries });
    expect(top.id).toBe('rule-page');
    expect(top.source).toBe('rule');
    // 模型 softmax 会饱和，不能凭分数把规则候选挤到后面
    expect(results.map((r) => r.id)).toEqual(['rule-page', 'model-page']);
    expect(conflicts.resolvedBy).toBe('rule');
    expect(top.needsConfirmation).toBe(true);
  });

  it('规则与模型指向同一页面时不标记冲突', () => {
    const samePage = { ...entries[0], id: '/error/错误码/rule-page' };
    const ruleResults = [{ entry: samePage, score: 123, confidence: 'high', severity: 'crash', reasons: ['原文命中'] }];
    const modelResults = [{ id: 'rule-page', title: '规则页', max: 0.9, severity: 'crash' }];
    const { top, conflicts } = arbitrateResults({ ruleResults, modelResults, entries });
    expect(top.id).toBe('rule-page');
    expect(top.source).toBe('rule');
    expect(conflicts).toBeNull();
    expect(top.needsConfirmation).toBeUndefined();
  });

  it('模型首选与规则相同时，去重后的次选不冒充模型首选制造冲突', () => {
    const samePage = { ...entries[0], id: '/error/错误码/rule-page' };
    const ruleResults = [{ entry: samePage, score: 123, confidence: 'high', severity: 'crash', reasons: ['原文命中'] }];
    const modelResults = [
      { id: '/error/错误码/rule-page', title: '规则页', max: 0.92, severity: 'crash' },
      { id: 'model-page', title: '模型页', max: 0.6, severity: 'crash' },
    ];
    const { top, results, conflicts } = arbitrateResults({ ruleResults, modelResults, entries });
    expect(top.id).toBe('rule-page');
    expect(conflicts).toBeNull();
    expect(top.needsConfirmation).toBeUndefined();
    expect(results.map((r) => r.id)).toEqual(['rule-page', 'model-page']);
  });

  it('第 10 批：模型未校准分数达到 0.85 时不得辅助重排相近规则', () => {
    const ruleResults = [
      { entry: entries[0], score: 123, confidence: 'high', severity: 'crash', reasons: ['原文命中'] },
      { entry: entries[1], score: 115, confidence: 'medium', severity: 'crash', reasons: ['相近证据'] },
    ];
    const modelResults = [{ id: 'evidence-page', title: '证据页', max: 0.85, severity: 'crash' }];
    const { top, modelAssist, conflicts } = arbitrateResults({ ruleResults, modelResults, entries });
    expect(top.id).toBe('rule-page');
    expect(modelAssist).toBeNull();
    expect(conflicts.resolvedBy).toBe('rule');
    expect(top.needsConfirmation).toBe(true);
  });

  it('模型分数不够强时不推翻中置信规则，仅保留冲突标记', () => {
    const ruleResults = [{ entry: entries[0], score: 440, confidence: 'medium', severity: 'crash', reasons: ['关键词组合：demo'] }];
    const modelResults = [{ id: 'model-page', title: '模型页', max: 0.6, severity: 'crash' }];
    const { top, conflicts } = arbitrateResults({ ruleResults, modelResults, entries });
    expect(top.id).toBe('rule-page');
    expect(conflicts.resolvedBy).toBe('rule');
    expect(top.needsConfirmation).toBe(true);
  });
});
