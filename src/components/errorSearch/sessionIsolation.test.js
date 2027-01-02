import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseModel, classifyLog } from './localModel';
import { buildEvidenceChain } from './evidenceChain';
import { analyzeLog } from './searchPipeline';

function loadTestModel() {
  const meta = JSON.parse(readFileSync('static/models/log-cls/meta.json', 'utf8'));
  const bin = new Uint8Array(readFileSync('static/models/log-cls/weights.bin'));
  return parseModel(meta, bin);
}

const entries = [
  { id: '/error/mod-loading-failed', title: 'Forge / NeoForge 模组加载失败', url: '/forge', severity: 'blocking', fingerprints: ['ModLoadingException'], aliases: [], keywords: [], exceptionClasses: [] },
];

describe('D4.1 session 隔离进入证据链与流水线', () => {
  const model = loadTestModel();

  it('崩溃时间可由不晚于它的启动时间证明归属，崩溃后的 ERROR 仍归同一会话', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Time: 2026-12-10 20:39:28',
      'Description: Biome decoration',
      'java.lang.IndexOutOfBoundsException: Index -1 out of bounds for length 84',
      '\tat org.example.Biome.place(Biome.java:10)',
      '-- System Details --',
      '===== latest.log =====',
      '[20:39:20] [main/INFO]: Loading Minecraft 1.20.1 with Fabric Loader 0.14.21',
      '[20:39:21] [Render thread/INFO]: logged in with entity id 1',
      '[20:39:29] [Render thread/ERROR]: Cannot get config value before config is loaded.',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    expect(chain.sessions).toHaveLength(1);
    expect(chain.rootCause.raw).toContain('IndexOutOfBoundsException');
    expect(chain.rootCause.raw).not.toContain('config value');
  });

  it('旧 session 的 fatal 不会覆盖新 session 的根因选择', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1, pid=111, tid=1',
      '# Problematic frame:',
      '# C  [libold.so+0x10]',
      'OpenJDK exited with code : 6',
      '===== latest.log =====',
      'Loading Minecraft 1.21.1 with NeoForge 21.1.0',
      '[Render thread/INFO]: Setting user: demo',
      '[Render thread/INFO]: Sound engine started',
      '[Render thread/INFO]: logged in with entity id 1',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    expect(chain.sessions).toHaveLength(2);
    expect(chain.sessionSegmentation.diagnosticSessionId).toBe('session-2');
    expect(chain.rootCause).toBeNull();
    const oldNode = chain.nodes.find((n) => n.raw.includes('libold.so'));
    expect(oldNode).toBeTruthy();
    expect(oldNode.sessionId).toBe('session-1');
    expect(oldNode.sessionStatus).toBe('confirmed');
    const c = analyzeLog(model, log, entries);
    expect(c.evidenceChain.sessions).toHaveLength(2);
    expect(c.rootCause).toBeNull();
    expect(c.top).toBeNull();
    expect(c.entities.type).toBeUndefined();
    expect(c.outcome).toBe('launched');
  });

  it('旧 session 正常、新 session 崩溃：根因只取新会话', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: Sound engine started',
      'OpenJDK exited with code : 0',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'java.lang.NullPointerException: current run crashed',
      '\tat org.example.Current.tick(Current.java:10)',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.evidenceChain.sessions).toHaveLength(2);
    expect(c.rootCause?.raw).toContain('current run crashed');
    expect(c.rootCause?.sessionId).toBe('session-2');
    expect(c.rootCause?.lineNo).toBe(7);
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
  });

  it('hs_err 与 latest.log 无法消歧时暴露歧义，且不把 hs_err 当成本轮根因', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1, pid=222, tid=1',
      '# Problematic frame:',
      '# C  [libambiguous.so+0x10]',
      '===== latest.log =====',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: Setting user: demo',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    expect(chain.sessions.map((s) => s.status)).toEqual(['ambiguous', 'ambiguous']);
    expect(chain.sessionAmbiguity?.unresolved).toBe(true);
    expect(chain.sessionAmbiguity.ambiguities[0].sessions).toEqual(['session-1', 'session-2']);
    const hsNode = chain.nodes.find((n) => n.raw.includes('libambiguous.so'));
    expect(hsNode.sessionId).toBeNull();
    expect(hsNode.sessionStatus).toBe('ambiguous');
    expect(hsNode.sessionCandidates).toEqual(expect.arrayContaining(['session-1', 'session-2']));
    expect(chain.rootCause).toBeNull();
    const r = classifyLog(model, log);
    expect(r.evidenceChain.sessionAmbiguity?.unresolved).toBe(true);
    expect(r.rootCause).toBeNull();
  });

  it('缺失启动标记的单会话仍可在唯一会话内选根因，同时标记 unknown', () => {
    const log = [
      '[Render thread/ERROR]: java.lang.IllegalStateException: outer failed',
      'Caused by: java.lang.IllegalArgumentException: missing marker root',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    expect(chain.sessions).toHaveLength(1);
    expect(chain.sessions[0].status).toBe('unknown');
    expect(chain.rootCause?.raw).toContain('missing marker root');
    expect(chain.rootCause.sessionId).toBeNull();
    expect(chain.rootCause.sessionStatus).toBe('unknown');
    expect(chain.rootCause.sessionCandidates).toEqual(['session-1']);
  });

  it('日志轮转但没有进程重启时仍在同一会话内回顾根因', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      'java.lang.IllegalArgumentException: rotated root',
      '===== latest.log =====',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    expect(chain.sessions).toHaveLength(1);
    expect(chain.rootCause?.raw).toContain('rotated root');
    expect(chain.rootCause.sessionStatus).toBe('confirmed');
  });

  it('多次启动与退出交错时，异常因果边不跨会话', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      'java.lang.IllegalStateException: first outer',
      'Caused by: java.lang.IllegalArgumentException: first cause',
      'OpenJDK exited with code : 1',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      'java.lang.IllegalStateException: second outer',
      'Caused by: java.lang.IllegalArgumentException: second cause',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    expect(chain.sessions).toHaveLength(2);
    const nodesById = new Map(chain.nodes.map((n) => [n.id, n]));
    for (const edge of chain.edges) {
      const from = nodesById.get(edge.from);
      const to = nodesById.get(edge.to);
      if (!from || !to) continue;
      expect(from.sessionKey).toBe(to.sessionKey);
      expect(edge.sessionKey).toBe(to.sessionKey);
    }
    const firstCause = chain.nodes.find((n) => n.raw.includes('first cause'));
    const secondOuter = chain.nodes.find((n) => n.raw.includes('second outer'));
    expect(firstCause.parentId).not.toBe(secondOuter.id);
    expect(chain.rootCause?.raw).toContain('second cause');
    expect(chain.rootCause?.sessionId).toBe('session-2');
  });
});
