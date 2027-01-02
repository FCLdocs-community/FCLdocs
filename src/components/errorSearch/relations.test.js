import { describe, expect, it } from 'vitest';
import { buildEvidenceChain, selectRootCause } from './evidenceChain.js';
import { RELATION_TYPES } from './relations.js';

describe('D4.3 类型化因果关系', () => {
  it('关系类型覆盖 caused_by / triggers / consequent_of / suppressed_by / correlated_with', () => {
    expect(RELATION_TYPES).toEqual(expect.arrayContaining([
      'caused_by', 'triggers', 'consequent_of', 'suppressed_by', 'correlated_with',
    ]));
  });

  it('Java Caused by 关系带来源依据，并优先沿明确因果追到叶子', () => {
    const log = [
      'java.lang.IllegalStateException: outer failure',
      '\tat org.example.Outer.run(Outer.java:1)',
      'Caused by: java.lang.IllegalArgumentException: inner root',
      '\tat org.example.Inner.boom(Inner.java:2)',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const outer = chain.nodes.find((n) => n.raw.includes('outer failure'));
    const inner = chain.nodes.find((n) => n.raw.includes('inner root'));
    const edge = chain.edges.find((e) => e.from === outer.id && e.to === inner.id && e.relation === 'caused_by');
    expect(edge).toBeTruthy();
    expect(edge.basis).toBe('java-caused-by');
    expect(edge.sourceLines).toEqual([outer.lineNo, inner.lineNo]);
    expect(edge.sessionKey).toBe(inner.sessionKey);
    expect(edge.confidence).toBeGreaterThan(0.9);
    expect(chain.rootCause.id).toBe(inner.id);
  });

  it('Suppressed 建立 suppressed_by 关系，且附属异常子树不能成为根因', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: primary direct failure',
      '\tat org.example.Main.run(Main.java:1)',
      'Suppressed: java.lang.NullPointerException: optional hook',
      '\tat org.example.Hook.fail(Hook.java:2)',
      'Caused by: java.lang.IllegalArgumentException: suppressed inner',
      '\tat org.example.Hook.inner(Hook.java:3)',
      '-- System Details --',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const primary = chain.nodes.find((n) => n.raw.includes('primary direct failure'));
    const suppressed = chain.nodes.find((n) => n.raw.includes('optional hook'));
    const suppressedInner = chain.nodes.find((n) => n.raw.includes('suppressed inner'));
    expect(primary).toBeTruthy();
    expect(suppressed).toBeTruthy();
    expect(suppressedInner).toBeTruthy();
    const edge = chain.edges.find((e) => e.from === suppressed.id && e.to === primary.id && e.relation === 'suppressed_by');
    expect(edge).toBeTruthy();
    expect(edge.basis).toBe('java-suppressed');
    expect(edge.sourceLines).toEqual([suppressed.lineNo, primary.lineNo]);
    // 附属异常里即使还有 Caused by，也不能覆盖主异常
    expect(chain.rootCause.id).toBe(primary.id);
    expect(chain.rootCandidates.some((n) => n.id === suppressedInner.id)).toBe(false);
  });

  it('进程退出是致命异常的 consequent_of / triggers，退出码节点不能成为根因', () => {
    const log = [
      '[main/FATAL]: java.lang.IllegalStateException: real crash',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const fatal = chain.nodes.find((n) => n.raw.includes('real crash'));
    const exit = chain.nodes.find((n) => n.raw.includes('OpenJDK exited'));
    expect(fatal).toBeTruthy();
    expect(exit).toBeTruthy();
    expect(exit.role).toBe('result');
    const triggers = chain.edges.find((e) => e.from === fatal.id && e.to === exit.id && e.relation === 'triggers');
    const consequent = chain.edges.find((e) => e.from === exit.id && e.to === fatal.id && e.relation === 'consequent_of');
    expect(triggers?.basis).toBe('process-exit');
    expect(consequent?.sourceLines).toEqual([exit.lineNo, fatal.lineNo]);
    expect(chain.rootCause.id).toBe(fatal.id);
    expect(chain.rootCause.id).not.toBe(exit.id);
  });

  it('同一结构化块里的并列异常只建立 correlated_with，并保留 blockId 依据', () => {
    const log = [
      '[main/ERROR]: Mixin apply failed mixins.example.json:client.ExampleMixin',
      '  java.lang.IllegalArgumentException: one cause',
      '  java.lang.IllegalStateException: another cause',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const correlated = chain.edges.filter((e) => e.relation === 'correlated_with');
    expect(correlated.length).toBeGreaterThanOrEqual(1);
    expect(correlated[0].basis).toBe('same-structured-block');
    expect(correlated[0].blockId).toBeTruthy();
    expect(correlated[0].sourceLines).toHaveLength(2);
  });

  it('普通相邻行不会仅因位置接近建立因果边或 correlated_with', () => {
    const log = [
      'java.lang.IllegalStateException: left side error',
      'java.lang.IllegalArgumentException: right side error',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    expect(chain.edges.filter((e) => e.relation === 'correlated_with')).toHaveLength(0);
    expect(chain.edges.filter((e) => e.relation === 'caused_by')).toHaveLength(0);
    expect(chain.edges.filter((e) => e.relation === 'triggers')).toHaveLength(0);
  });

  it('没有因果证据的多个并列错误保留多个候选并标记 rootCauseAmbiguous', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: first independent failure',
      '\tat org.example.A.run(A.java:1)',
      'java.lang.IllegalArgumentException: second independent failure',
      '\tat org.example.B.run(B.java:1)',
      '-- System Details --',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    expect(chain.rootCandidates).toHaveLength(2);
    expect(chain.rootCauseAmbiguous).toBe(true);
    expect(chain.rootCandidates.map((n) => n.raw).join('\n')).toContain('first independent failure');
    expect(chain.rootCandidates.map((n) => n.raw).join('\n')).toContain('second independent failure');
  });

  it('规则根因已唯一时，模型高分不能改写 selectRootCause 结果', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalArgumentException: rule root',
      '\tat org.example.Root.run(Root.java:1)',
      '-- System Details --',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const other = chain.nodes.find((n) => n.id !== chain.rootCause.id) || chain.rootCause;
    const scores = new Map([
      [other.id, { id: 'wrong-model-label', prob: 1 }],
      [chain.rootCause.id, { id: 'wrong-model-label', prob: 1 }],
    ]);
    const selected = selectRootCause(chain, scores, 'wrong-model-label');
    expect(selected.id).toBe(chain.rootCause.id);
    expect(selected.raw).toContain('rule root');
  });

  it('跨 session 不建立任何因果关系', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      'java.lang.IllegalStateException: first run outer',
      'Caused by: java.lang.IllegalArgumentException: first run inner',
      'OpenJDK exited with code : 1',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      'java.lang.IllegalStateException: second run outer',
      'Caused by: java.lang.IllegalArgumentException: second run inner',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const byId = new Map(chain.nodes.map((n) => [n.id, n]));
    for (const edge of chain.edges) {
      const from = byId.get(edge.from);
      const to = byId.get(edge.to);
      if (from && to) expect(from.sessionKey).toBe(to.sessionKey);
    }
    const firstInner = chain.nodes.find((n) => n.raw.includes('first run inner'));
    const secondOuter = chain.nodes.find((n) => n.raw.includes('second run outer'));
    expect(firstInner.parentId).not.toBe(secondOuter.id);
    expect(chain.rootCause?.raw).toContain('second run inner');
  });
});
