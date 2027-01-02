import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FACT_KEYS, buildFactInterface, enrichFactInterface, getFact, getFactSource } from './factInterface.js';
import { buildEvidenceChain } from './evidenceChain.js';
import { segmentSessions } from './sessions.js';
import { extractEntities } from './solution/extractor.js';
import { buildSolution } from './solution/templates.js';
import { analyzeLog } from './searchPipeline.js';

const modelStub = { dim: 1, ngram: [3], classes: [], labels: [] };
const entries = [];
const LEGACY_FLAT_KEYS = [
  ...FACT_KEYS,
  'sessionLockInvalid',
  'sessionLockCls',
  'sessionLockCall',
  'sessionLockBackup',
  'sessionLockServer',
];

describe('D4.6 Facts Schema 层间事实接口', () => {
  it('extractor 只输出 version=1 结构化事实，不再输出任何旧扁平字段', () => {
    const log = [
      '[Render thread/ERROR]: Failed to check session lock, aborting (session.lock)',
      'java.lang.IllegalStateException: Lock is no longer valid',
      '\tat net.minecraft.server.MinecraftServer.checkLock(MinecraftServer.java:1)',
      '\tat net.minecraft.client.gui.screens.BackupPromptScreen.createBackup(BackupPromptScreen.java:2)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('session_lock');
    expect(e.factInterface?.version).toBe(1);
    expect(Array.isArray(e.factInterface.facts)).toBe(true);
    expect(Array.isArray(e.factInterface.evidence)).toBe(true);
    expect(Array.isArray(e.factInterface.sessions)).toBe(true);
    expect(Array.isArray(e.factInterface.relations)).toBe(true);
    expect(Array.isArray(e.factInterface.ambiguities)).toBe(true);
    expect(getFact(e, 'logHasSessionLock')).toBe(true);
    expect(getFact(e, 'sessionLockInvalid')).toBe(true);
    expect(getFact(e, 'sessionLock')).toBe('session.lock');
    const lockFact = e.factInterface.facts.find((f) => f.key === 'sessionLock');
    expect(lockFact.sourceLine).toBe(1);
    expect(lockFact.sourceRaw).toContain('session.lock');
    const source = getFactSource(e, 'sessionLockInvalid');
    expect(source.lineNo).toBeGreaterThan(0);
    expect(source.raw).toContain('session lock');
    for (const key of LEGACY_FLAT_KEYS) expect(Object.hasOwn(e, key)).toBe(false);
  });

  it('模板只从 Facts Schema 读取；缺失事实使用默认值，不读取旧扁平字段', () => {
    const log = [
      'Failed to check session lock, aborting',
      'java.lang.IllegalStateException: Lock is no longer valid',
      '\tat net.minecraft.server.MinecraftServer.checkLock(MinecraftServer.java:1)',
    ].join('\n');
    const e = extractEntities(log);
    const viaFacts = buildSolution({}, e);
    expect(viaFacts.fault).toContain('Lock is no longer valid');
    // 旧扁平字段即使存在也不会被 getFact 回退读取
    expect(getFact({ sessionLock: 'custom.lock' }, 'sessionLock', 'fallback')).toBe('fallback');
    expect(getFact({ logHasLatestLog: true }, 'logHasLatestLog', false)).toBe(false);
    expect(getFact({}, 'missing', 'default-value')).toBe('default-value');
    // 没有 factInterface 时模板不崩溃，也不会凭旧字段伪造 session_lock 细节
    const legacyOnly = { type: 'session_lock', sessionLockInvalid: true, sessionLock: 'fake.lock' };
    const fallback = buildSolution({}, legacyOnly);
    expect(fallback.fault).not.toContain('Lock is no longer valid');
    expect(fallback.fault).toContain('存档');
  });

  it('enrichFactInterface 带出证据、块、会话、关系与歧义，并保留事实来源行', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      'java.lang.IllegalStateException: outer failure',
      '\tat org.example.Outer.run(Outer.java:1)',
      'Caused by: java.lang.IllegalArgumentException: inner root',
      '\tat org.example.Inner.boom(Inner.java:2)',
      'latest.log',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const seg = segmentSessions(log);
    const chain = buildEvidenceChain(log, { sessions: seg });
    const base = buildFactInterface({ text: log });
    const sheet = enrichFactInterface(base, {
      chain,
      sessions: seg.sessions,
      relations: chain.edges,
      ambiguities: seg.ambiguities,
    });
    expect(sheet.version).toBe(1);
    expect(sheet.facts.find((f) => f.key === 'logHasLatestLog')).toBeTruthy();
    expect(sheet.evidence.some((x) => x.kind === 'node' && x.raw.includes('inner root') && x.sourceLine > 0)).toBe(true);
    expect(sheet.evidence.some((x) => x.kind === 'block')).toBe(true);
    expect(sheet.sessions).toHaveLength(1);
    expect(sheet.sessions[0].status).toBe('confirmed');
    const causedBy = sheet.relations.find((r) => r.relation === 'caused_by');
    expect(causedBy?.basis).toBe('java-caused-by');
    expect(causedBy?.sourceLines?.length).toBe(2);
    expect(sheet.ambiguities).toEqual([]);
  });

  it('多会话歧义会进入事实接口的 ambiguities', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1, pid=77, tid=1',
      '===== latest.log =====',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const seg = segmentSessions(log);
    const chain = buildEvidenceChain(log, { sessions: seg });
    const sheet = enrichFactInterface(buildFactInterface({ text: log }), {
      chain,
      sessions: seg.sessions,
      relations: chain.edges,
      ambiguities: seg.ambiguities,
    });
    expect(sheet.ambiguities).toHaveLength(1);
    expect(sheet.ambiguities[0].type).toBe('session_attribution');
    expect(sheet.sessions.map((s) => s.status)).toEqual(['ambiguous', 'ambiguous']);
  });

  it('诊断事实接口过滤前会话证据块并保留会话归属字段', () => {
    const log = [
      '[09:00:00] [main/INFO]: Loading Minecraft 1.20.1 with Fabric Loader 0.14.21',
      '[09:00:01] [main/ERROR]: java.lang.InvalidCredentialsException: 401',
      '\tat org.example.Auth.login(Auth.java:1)',
      'OpenJDK exited with code : 1',
      '===== latest.log =====',
      '[09:05:00] [main/INFO]: Loading Minecraft 1.20.1 with Fabric Loader 0.14.21',
      '[09:05:01] [Render thread/INFO]: Setting user: demo',
      '[09:05:02] [Render thread/INFO]: logged in with entity id 1',
    ].join('\n');
    const c = analyzeLog(modelStub, log, entries);
    const sheet = c.entities.factInterface;
    expect(sheet.evidence.every((row) => row.sessionKey === 'session-2')).toBe(true);
    expect(sheet.evidence.every((row) => ['sessionKey', 'sessionId', 'sessionStatus', 'sessionCandidates'].every((key) => Object.hasOwn(row, key)))).toBe(true);
    expect(JSON.stringify(sheet.evidence)).not.toContain('InvalidCredentialsException');
  });

  it('analyzeLog 输出的 entities.factInterface 含当前会话证据与关系', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: outer failure',
      '\tat org.example.Outer.run(Outer.java:1)',
      'Caused by: java.lang.IllegalArgumentException: inner root',
      '\tat org.example.Inner.boom(Inner.java:2)',
      '-- System Details --',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const c = analyzeLog(modelStub, log, entries);
    const sheet = c.entities.factInterface;
    expect(sheet?.version).toBe(1);
    expect(sheet.sessions).toHaveLength(1);
    expect(sheet.evidence.some((x) => x.kind === 'node' && x.raw.includes('inner root'))).toBe(true);
    expect(sheet.evidence.some((x) => x.kind === 'block' && x.blockKind === 'java_exception')).toBe(true);
    expect(sheet.relations.some((r) => r.relation === 'caused_by' && r.basis === 'java-caused-by')).toBe(true);
    expect(c.rootCause?.raw).toContain('inner root');
    for (const key of LEGACY_FLAT_KEYS) expect(Object.hasOwn(c.entities, key)).toBe(false);
  });

  it('所有迁移事实都保留来源行与正确语义，旧扁平字段全部删除', () => {
    const log = [
      'Failed to check session lock, aborting (session.lock)',
      'java.lang.IllegalStateException: Lock is no longer valid',
      '\tat net.minecraft.server.MinecraftServer.checkLock(MinecraftServer.java:1)',
      '[main/INFO]: Booting AlwaysPreTouch TieredStopAtLevel=1 replay_pid123 crash-reports latest.log MobileGlues',
      '[main/INFO]: Reading mods.toml fabric.mod.json fabric-api libc.so InvalidMixinException KnotClient',
      '[main/INFO]: Loading Forge NeoForge Fabric Loader fabric-language-kotlin UnsatisfiedLinkError Porting Lib',
    ].join('\n');
    const lines = log.split('\n');
    const e = extractEntities(log);
    const sheet = e.factInterface;
    expect(sheet.facts.length).toBeGreaterThanOrEqual(20);
    for (const fact of sheet.facts) {
      expect(FACT_KEYS).toContain(fact.key);
      expect(getFact(e, fact.key)).toEqual(fact.value);
      expect(fact.sourceLine).toBeGreaterThan(0);
      expect(fact.sourceRaw).toBe(lines[fact.sourceLine - 1]);
      expect(fact.derived).toBe(false);
      expect(fact.confidence).toBeGreaterThan(0);
    }
    expect(getFact(e, 'logHasLatestLog')).toBe(true);
    expect(getFact(e, 'logHasMobileGlues')).toBe(true);
    expect(getFact(e, 'logHasModMetaFile')).toBe(true);
    expect(getFact(e, 'sessionLock')).toBe('session.lock');
    for (const key of LEGACY_FLAT_KEYS) expect(Object.hasOwn(e, key)).toBe(false);
    // 空日志与不完整日志：facts 为空但不崩溃，读取返回调用方默认值
    const empty = extractEntities('');
    expect(empty.factInterface?.version).toBe(1);
    expect(empty.factInterface.facts).toEqual([]);
    expect(getFact(empty, 'logHasLatestLog', false)).toBe(false);
    const partial = extractEntities('latest.log only');
    expect(getFact(partial, 'logHasLatestLog')).toBe(true);
    expect(getFact(partial, 'logHasMobileGlues', false)).toBe(false);
  });

  it('模板源码不再直接读取旧扁平字段，extractor 不再双写旧字段', () => {
    const templates = fs.readFileSync('src/components/errorSearch/solution/templates.js', 'utf8');
    const extractor = fs.readFileSync('src/components/errorSearch/solution/extractor.js', 'utf8');
    const flatReadRe = /\be\.(?:logHas[A-Za-z0-9_]+|sessionLock[A-Za-z0-9_]*)\b/g;
    const flatWriteRe = /\be\.(?:logHas[A-Za-z0-9_]+|sessionLock[A-Za-z0-9_]*)\s*=/g;
    expect(templates.match(flatReadRe)).toBeNull();
    expect(extractor.match(flatWriteRe)).toBeNull();
    const required = [
      'logHasModsToml', 'logHasLatestLog', 'logHasMobileGlues', 'logHasCrashReports',
      'logHasFabricApi', 'logHasFabricModJson', 'logHasNeoForge', 'logHasFabricLoader',
      'logHasUnsatisfiedLinkError', 'logHasAlwaysPreTouch', 'logHasForgeWord', 'logHasTieredStop',
      'logHasLibcSo', 'logHasFabricLanguageKotlin', 'logHasReplayPid', 'logHasKnot',
      'logHasPortingLib', 'logHasInvalidMixin',
      'sessionLock', 'logHasSessionLock', 'sessionLockInvalid', 'sessionLockCls',
      'sessionLockCall', 'sessionLockBackup', 'sessionLockServer', 'logHasModMetaFile',
    ];
    for (const key of required) expect(FACT_KEYS).toContain(key);
    expect(getFact({}, 'logHasLatestLog', false)).toBe(false);
  });
});
