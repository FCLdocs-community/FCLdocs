import { describe, expect, it } from 'vitest';
import { buildEvidenceChain } from './evidenceChain.js';
import { extractEvidenceBlocks } from './evidenceBlocks.js';

const factMap = (block) => Object.fromEntries(block.facts.map((f) => [f.key, f]));
const factValues = (block, key) => block.facts.filter((f) => f.key === key).map((f) => f.value);

describe('D4.2 块级证据', () => {
  it('Mixin apply failed 多行结构成为完整块，事实带来源行', () => {
    const log = [
      '[main/ERROR]: Mixin apply failed mixins.example.json:client.ExampleMixin',
      '  Mixin: example.mixin.SomeMixin',
      '  Target: net.minecraft.SomeClass',
      '  Reason: Injection point not found',
      '  from mod examplemod',
    ].join('\n');
    const blocks = extractEvidenceBlocks(log);
    expect(blocks).toHaveLength(1);
    const b = blocks[0];
    expect(b.kind).toBe('mixin_failure');
    expect(b.startLine).toBe(1);
    expect(b.endLine).toBe(5);
    expect(b.members).toEqual([1, 2, 3, 4, 5]);
    expect(b.confidence).toBeGreaterThan(0.9);
    const facts = factMap(b);
    expect(facts.mixin.value).toBe('example.mixin.SomeMixin');
    expect(facts.mixin.sourceLine).toBe(2);
    expect(facts.target.value).toBe('net.minecraft.SomeClass');
    expect(facts.target.sourceLine).toBe(3);
    expect(facts.reason.value).toContain('Injection point not found');
    expect(facts.reason.sourceLine).toBe(4);
    expect(facts.mod.value).toBe('examplemod');
    expect(facts.mod.sourceLine).toBe(5);
  });

  it('Missing dependencies 块逐条保留依赖/请求方/版本范围事实', () => {
    const log = [
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'examplelib', Requested by: 'examplemod', Expected range: '[1.2,2.0)', Actual version: '[MISSING]'",
      "More details:",
      "Mod 'Example Mod' (examplemod) 1.0 requires version 1.2 or later of examplelib, which is missing!",
      'OpenJDK exited with code : 1',
    ].join('\n');
    const blocks = extractEvidenceBlocks(log);
    const b = blocks.find((x) => x.kind === 'missing_dependencies');
    expect(b).toBeTruthy();
    expect(b.startLine).toBe(1);
    expect(b.endLine).toBe(4);
    expect(factValues(b, 'dependency')).toHaveLength(1);
    const dep = JSON.parse(factValues(b, 'dependency')[0]);
    expect(dep).toEqual({ id: 'examplelib', requestedBy: 'examplemod', expectedRange: '[1.2,2.0)', actualVersion: '[MISSING]' });
    const depFact = b.facts.find((f) => f.key === 'dependency');
    expect(depFact.sourceLine).toBe(2);
    const reqFact = b.facts.find((f) => f.key === 'requirement');
    expect(reqFact.value).toContain('examplelib');
    expect(reqFact.sourceLine).toBe(4);
  });

  it('Java 异常与 stack trace 成为块，行级节点仍保留并引用成员', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: outer failed',
      '\tat org.example.Outer.run(Outer.java:10)',
      'Caused by: java.lang.IllegalArgumentException: inner root',
      '\tat org.example.Inner.boom(Inner.java:20)',
      'Suppressed: java.io.IOException: optional failure',
      '\tat org.example.Optional.close(Optional.java:30)',
      '-- System Details --',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const b = chain.blocks.find((x) => x.kind === 'java_exception');
    expect(b).toBeTruthy();
    expect(b.startLine).toBe(3);
    expect(b.endLine).toBe(8);
    expect(b.members).toEqual([3, 4, 5, 6, 7, 8]);
    const facts = factMap(b);
    expect(facts.exception.value).toBe('java.lang.IllegalStateException');
    expect(facts.exception.sourceLine).toBe(3);
    expect(facts.simpleException.value).toBe('IllegalStateException');
    expect(facts.message.value).toBe('outer failed');
    expect(factValues(b, 'cause')[0]).toContain('IllegalArgumentException: inner root');
    expect(b.facts.find((f) => f.key === 'cause').sourceLine).toBe(5);
    expect(factValues(b, 'suppressed')[0]).toContain('IOException: optional failure');
    expect(b.facts.find((f) => f.key === 'suppressed').sourceLine).toBe(7);
    expect(facts.topFrame.value).toBe('org.example.Outer');
    expect(facts.topFrame.sourceLine).toBe(4);
    expect(b.memberNodeIds.length).toBeGreaterThan(0);
    const lineNo5 = chain.nodes.find((n) => n.lineNo === 5);
    expect(lineNo5.blockIds).toContain(b.blockId);
    expect(chain.nodes.some((n) => n.lineNo === 3)).toBe(true);
  });

  it('hs_err 块携带 signal / pid / Problematic frame / native frame 类型化事实', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1, pid=20767, tid=3267',
      '# Problematic frame:',
      '# C  [libvulkan_freedreno.so+0x5f5a1c]',
      '# Native frames: (J=compiled Java code, j=interpreted, Vv=VM code, C=native code)',
      'C  [libvulkan_freedreno.so+0x5f5a1c]',
      'OpenJDK exited with code : 6',
    ].join('\n');
    const blocks = extractEvidenceBlocks(log);
    const b = blocks.find((x) => x.kind === 'jvm_crash');
    expect(b).toBeTruthy();
    expect(b.startLine).toBe(1);
    expect(b.endLine).toBe(7);
    const facts = factMap(b);
    expect(facts.signal.value).toBe('SIGSEGV');
    expect(facts.signal.sourceLine).toBe(2);
    expect(facts.pid.value).toBe('20767');
    expect(facts.problematicFrameKind.value).toBe('C');
    expect(facts.problematicFrame.value).toContain('libvulkan_freedreno.so');
    expect(facts.problematicModule.value).toBe('libvulkan_freedreno.so');
    expect(facts.problematicFrame.sourceLine).toBe(4);
    expect(facts.nativeFrame.value).toContain('libvulkan_freedreno.so');
    expect(facts.nativeFrame.sourceLine).toBe(6);
  });

  it('JVM Internal Error 块与 JVM Crash 区分', () => {
    const log = [
      '# Internal Error (os_linux_zero.cpp:281)',
      '# fatal error: Handshake failed',
    ].join('\n');
    const blocks = extractEvidenceBlocks(log);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe('jvm_internal_error');
    expect(factMap(blocks[0]).internalError.value).toBe('os_linux_zero.cpp:281');
    expect(factMap(blocks[0]).fatalError.value).toBe('Handshake failed');
  });

  it('块边界严格停在新日志行/空行/新 session，不吞无关日志', () => {
    const log = [
      'java.lang.IllegalStateException: first failure',
      '\tat org.example.First.run(First.java:1)',
      '',
      '[Render thread/INFO]: unrelated normal log line',
      'Caused by: java.lang.IllegalArgumentException: separate later error',
      'OpenJDK exited with code : 1',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      'java.lang.NullPointerException: second run failure',
      '\tat org.example.Second.run(Second.java:2)',
    ].join('\n');
    const segBlocks = extractEvidenceBlocks(log);
    const kinds = segBlocks.map((b) => `${b.kind}:${b.startLine}-${b.endLine}`);
    expect(kinds).toContain('java_exception:1-2');
    // 第 4 行普通日志不会被合并进前一个异常块
    expect(segBlocks.every((b) => !b.members.includes(4))).toBe(true);
    // 第 5 行的 Caused by 与第 1 行之间隔着普通日志，不属于同一块
    const separate = segBlocks.find((b) => b.startLine === 5);
    expect(separate).toBeTruthy();
    expect(separate.endLine).toBe(5);
    // 新 session 的异常块不跨 session 合并
    const second = segBlocks.find((b) => b.startLine === 8);
    expect(second).toBeTruthy();
    expect(second.sessionId).toBe('session-2');
    expect(second.endLine).toBe(9);
  });

  it('重复堆栈/次生异常不会因为块成员多而抬高根因权重', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: primary root failure',
      '\tat org.example.Primary.run(Primary.java:1)',
      ...Array.from({ length: 30 }, (_, i) => `\tat org.example.Stack.frame${i}(Stack.java:${i + 2})`),
      '-- System Details --',
      'Caused by: java.lang.NullPointerException: report noise',
      '\tat net.minecraft.CrashReport.addCategory(CrashReport.java:1)',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const rootBlock = chain.blocks.find((b) => b.kind === 'java_exception' && b.startLine === 3);
    expect(rootBlock.members.length).toBeGreaterThan(30);
    expect(chain.rootCause?.raw).toContain('primary root failure');
    expect(chain.rootCause?.raw).not.toContain('report noise');
  });
});
