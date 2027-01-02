import { describe, expect, it } from 'vitest';
import {
  scopeTextToSession,
  segmentSessions,
  selectDiagnosticSession,
  sessionMetaForLine,
} from './sessions.js';

const readSessionAt = (log, needle) => {
  const seg = segmentSessions(log);
  const lineNo = log.split('\n').findIndex((line) => line.includes(needle)) + 1;
  return { seg, lineNo, meta: sessionMetaForLine(seg, lineNo) };
};

describe('D4.1 进程与会话分段', () => {
  it('单次运行正常识别为 confirmed，并保留启动标记', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: Setting user: demo',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(1);
    expect(seg.sessions[0].status).toBe('confirmed');
    expect(seg.sessions[0].hasLaunch).toBe(true);
    expect(seg.sessions[0].anchorKind).toBe('loading-minecraft');
    expect(seg.sessions[0].signals).toContain('launch:loading-minecraft');
    expect(seg.lineMeta.every((row) => row.sessionId === 'session-1')).toBe(true);
  });

  it('同一 bundle 混合两次运行：退出码结束旧会话，新启动开启新会话', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[main/ERROR]: java.lang.IllegalStateException: first run failed',
      'OpenJDK exited with code : 1',
      '===== latest.log =====',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: Setting user: demo',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(2);
    expect(seg.sessions[0].hasExit).toBe(true);
    expect(seg.sessions[0].exitCodes).toEqual([1]);
    expect(seg.sessions[1].hasExit).toBe(false);
    const oldMeta = readSessionAt(log, 'first run failed').meta;
    const newMeta = readSessionAt(log, 'Sound engine started').meta;
    expect(oldMeta.sessionId).toBe('session-1');
    expect(newMeta.sessionId).toBe('session-2');
    expect(newMeta.sourceFile).toBe('latest.log');
    expect(selectDiagnosticSession(seg).id).toBe('session-2');
  });

  it('上一次运行存在 fatal、本次运行正常：旧 fatal 归旧会话，新会话不带 fatal 标记', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: old fatal',
      'OpenJDK exited with code : 1',
      'Loading Minecraft 1.21.1 with NeoForge 21.1.0',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(2);
    expect(seg.sessions[0].hasCrashReport).toBe(true);
    expect(seg.sessions[1].hasCrashReport).toBe(false);
    expect(seg.sessions[1].hasLaunch).toBe(true);
    expect(readSessionAt(log, 'old fatal').meta.sessionId).toBe('session-1');
    expect(readSessionAt(log, 'Sound engine started').meta.sessionId).toBe('session-2');
    const scoped = scopeTextToSession(log, seg);
    expect(scoped).not.toContain('old fatal');
    expect(scoped).toContain('Sound engine started');
    expect(scoped.split('\n')).toHaveLength(log.split('\n').length);
  });

  it('上一次运行正常、本次运行崩溃：根因落在最后一个崩溃会话', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: Sound engine started',
      'OpenJDK exited with code : 0',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'java.lang.NullPointerException: current run crashed',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(2);
    expect(seg.sessions[0].exitCodes).toEqual([0]);
    expect(seg.sessions[1].hasCrashReport).toBe(true);
    expect(seg.sessions[1].exitCodes).toEqual([1]);
    expect(readSessionAt(log, 'current run crashed').meta.sessionId).toBe('session-2');
    const scoped = scopeTextToSession(log, seg);
    expect(scoped).toContain('current run crashed');
    expect(scoped).not.toContain('Sound engine started');
  });

  it('hs_err 与 latest.log 没有 pid/时间/退出证据时标记歧义，不强行归入同一会话', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1, pid=1234, tid=5678',
      '# Problematic frame:',
      '# C  [libdemo.so+0x10]',
      '===== latest.log =====',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: Setting user: demo',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(2);
    expect(seg.sessions.map((s) => s.status)).toEqual(['ambiguous', 'ambiguous']);
    expect(seg.ambiguities).toHaveLength(1);
    expect(seg.ambiguities[0].type).toBe('session_attribution');
    const hsMeta = readSessionAt(log, 'Problematic frame').meta;
    expect(hsMeta.sessionStatus).toBe('ambiguous');
    expect(hsMeta.sessionId).toBeNull();
    expect(hsMeta.sessionCandidates).toEqual(expect.arrayContaining(['session-1', 'session-2']));
    const logMeta = readSessionAt(log, 'Sound engine started').meta;
    expect(logMeta.sessionStatus).toBe('ambiguous');
    expect(logMeta.sessionId).toBeNull();
  });

  it('hs_err 与 latest.log 有崩溃时间覆盖日志时间时确认为同一次运行', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1, pid=4321, tid=99',
      '# Problematic frame:',
      '# C  [libdemo.so+0x10]',
      'Time: Sat Dec  5 14:06:48 2026 CST elapsed time: 10 seconds',
      '===== latest.log =====',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[14:06:40] [Render thread/INFO]: Setting user: demo',
      '[14:06:45] [Render thread/INFO]: Sound engine started',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(1);
    expect(seg.sessions[0].status).toBe('confirmed');
    expect(seg.sessions[0].hasHsErr).toBe(true);
    expect(seg.sessions[0].hasLaunch).toBe(true);
  });

  it('日志轮转但没有进程重启：文件头只更新 sourceFile，不拆分会话', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: Setting user: demo',
      '===== latest.log =====',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(1);
    const first = readSessionAt(log, 'Setting user').meta;
    const rotated = readSessionAt(log, 'Sound engine started').meta;
    expect(first.sourceFile).toBe('');
    expect(rotated.sourceFile).toBe('latest.log');
    expect(first.sessionId).toBe(rotated.sessionId);
  });

  it('缺失启动标记的日志：保留唯一会话但标记 unknown，不伪造 confirmed', () => {
    const log = [
      '[Render thread/ERROR]: java.lang.NullPointerException: boom',
      'Caused by: java.lang.IllegalArgumentException: root',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(1);
    expect(seg.sessions[0].status).toBe('unknown');
    const meta = sessionMetaForLine(seg, 1);
    expect(meta.sessionStatus).toBe('unknown');
    expect(meta.sessionId).toBeNull();
    expect(meta.sessionCandidates).toEqual(['session-1']);
    expect(selectDiagnosticSession(seg).id).toBe('session-1');
  });

  it('多次启动和退出交错出现时逐段切开，退出码不串会话', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: Sound engine started',
      'OpenJDK exited with code : 0',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '---- Minecraft Crash Report ----',
      'java.lang.IllegalStateException: run two failed',
      'OpenJDK exited with code : 1',
      '===== latest.log =====',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: joined server',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(3);
    expect(seg.sessions.map((s) => s.status)).toEqual(['confirmed', 'confirmed', 'confirmed']);
    expect(seg.sessions[0].exitCodes).toEqual([0]);
    expect(seg.sessions[1].exitCodes).toEqual([1]);
    expect(seg.sessions[2].hasExit).toBe(false);
    expect(readSessionAt(log, 'run two failed').meta.sessionId).toBe('session-2');
    expect(readSessionAt(log, 'joined server').meta.sessionId).toBe('session-3');
  });

  it('confirmed 会话范围内嵌套的 unknown 片段不能成为诊断会话', () => {
    const seg = { sessions: [
      { id: 'session-1', startLine: 1, endLine: 100, status: 'confirmed', hasLaunch: true },
      { id: 'session-2', startLine: 20, endLine: 60, status: 'unknown', hasLaunch: false },
    ] };
    expect(selectDiagnosticSession(seg).id).toBe('session-1');
    expect(selectDiagnosticSession({ sessions: [seg.sessions[1]] }).id).toBe('session-2');
  });

  it('退出码后同启动时间的重复导出合并为同一会话，不制造假重启', () => {
    const log = [
      '===== launcher_log.txt =====',
      '[16:58:50] [main] [FabricLoader/GameProvider/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.20.1',
      '[16:58:50] [main] [FabricLoader/ERROR]: Incompatible mods found!',
      '# Process exited with status: exit code: 1',
      '===== latest.log =====',
      '[16:58:50] [main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.20.1',
      '[16:58:50] [main/ERROR]: Incompatible mods found!',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(1);
    expect(seg.sessions[0].exitCodes).toEqual([1]);
    expect(seg.sessions[0].status).toBe('confirmed');
    expect(seg.sessions[0].signals).toContain('duplicate-export');
  });

  it('同一 hs_err pid 的重复导出与后续启动日志合并', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1, pid=20767, tid=1',
      'OpenJDK exited with code : 6',
      '===== hs_err_pid20767.log =====',
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1, pid=20767, tid=1',
    ].join('\n');
    const seg = segmentSessions(log);
    expect(seg.sessions).toHaveLength(1);
    expect(seg.sessions[0].hasHsErr).toBe(true);
    expect(seg.sessions[0].exitCodes).toEqual([6]);
  });
});
