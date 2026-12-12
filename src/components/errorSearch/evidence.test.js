import { describe, expect, it } from 'vitest';
import { extractEvidence, summarizeEvidence } from './evidence';

describe('evidence 异常链提取', () => {
  it('提取外层异常和 Caused by，并保留行号', () => {
    const ev = extractEvidence([
      'java.lang.RuntimeException: outer failed',
      '\tat a.b.C.d(C.java:1)',
      'Caused by: java.lang.IllegalStateException: inner failed',
      '\tat a.b.C.e(C.java:2)',
    ].join('\n'));
    expect(ev.exceptions).toHaveLength(2);
    expect(ev.exceptions[0]).toMatchObject({
      type: 'RuntimeException',
      message: 'outer failed',
      causedBy: false,
      sourceLine: 1,
    });
    expect(ev.exceptions[1]).toMatchObject({
      type: 'IllegalStateException',
      message: 'inner failed',
      causedBy: true,
      sourceLine: 3,
    });
  });

  it('提取不带包名的简单异常', () => {
    const ev = extractEvidence('IllegalArgumentException: wrong argument');
    expect(ev.exceptions[0]).toMatchObject({
      type: 'IllegalArgumentException',
      message: 'wrong argument',
    });
  });

  it('不把堆栈帧或普通日志当成异常', () => {
    const ev = extractEvidence([
      '\tat foo.Bar(BazException.java:1)',
      'Expected range: [1.20.1,1.21)',
      'Error: something went wrong',
      '\t... 6 more',
    ].join('\n'));
    expect(ev.exceptions).toEqual([]);
  });

  it('异常数量有上限', () => {
    const lines = Array.from({ length: 50 }, (_, i) => `java.lang.RuntimeException: e${i}`);
    expect(extractEvidence(lines.join('\n')).exceptions).toHaveLength(40);
  });
});

describe('evidence 文件与路径提取', () => {
  it('从 Error analyzing 提取损坏的 jar', () => {
    const ev = extractEvidence(
      '[20:24:30] [main/ERROR]: Error analyzing [/tmp/mods/foo.jar]: java.util.zip.ZipException: zip file is empty'
    );
    expect(ev.files[0]).toMatchObject({
      file: '/tmp/mods/foo.jar',
      reason: 'zip',
      sourceLine: 1,
      confidence: 0.98,
    });
  });

  it('相邻行出现 zip 路径时也能关联，且不重复', () => {
    const ev = extractEvidence([
      'java.util.zip.ZipException: zip file is empty',
      'Error analyzing [/tmp/mods/bar.jar]: zip file is empty',
    ].join('\n'));
    const zips = ev.files.filter((x) => x.reason === 'zip');
    expect(zips).toHaveLength(1);
    expect(zips[0].file).toBe('/tmp/mods/bar.jar');
  });

  it('提取本地库加载失败路径', () => {
    const ev = extractEvidence([
      'Failed to locate library: liblwjgl.so',
      "Can't load library: /data/app/libfoo.so",
    ].join('\n'));
    expect(ev.files).toEqual([
      expect.objectContaining({ file: 'liblwjgl.so', reason: 'native' }),
      expect.objectContaining({ file: '/data/app/libfoo.so', reason: 'native' }),
    ]);
  });

  it('普通日志里的 jar 不产生文件证据', () => {
    const ev = extractEvidence('Loaded 12 mods from /storage/emulated/0/mods');
    expect(ev.files).toEqual([]);
  });
});

describe('evidence 数值提取', () => {
  it('提取堆上限、分配字节数、class 版本、Java 版本和退出码', () => {
    const ev = extractEvidence([
      'java -Xmx4G -jar server.jar',
      '# Native memory allocation (malloc) failed to allocate 1048576 bytes for Chunk::new',
      'class file version 61.0',
      'Java Version: 17.0.1',
      'OpenJDK exited with code : -1',
    ].join('\n'));
    expect(ev.numbers).toMatchObject({
      xmxMB: 4096,
      allocBytes: 1048576,
      classFileMajor: 61,
      javaVersion: '17.0.1',
      exitCode: -1,
    });
  });

  it('没有明确单位时留空', () => {
    expect(extractEvidence('memory is low, version 61').numbers).toEqual({});
  });
});

describe('evidence 渲染与 JVM 特殊信息', () => {
  it('提取 attachment group 和渲染器', () => {
    const ev = extractEvidence([
      'java.lang.IllegalArgumentException: No attachment group for hand_cutout',
      'Renderer: Krypton Wrapper',
    ].join('\n'));
    expect(ev.render).toMatchObject({
      attachment: 'hand_cutout',
      renderer: 'Krypton Wrapper',
    });
    expect(ev.hasConcrete).toBe(true);
  });

  it('提取 hs_err 的 Internal Error、信号和崩溃帧', () => {
    const ev = extractEvidence([
      '#',
      '# Internal Error (generateOopMap.cpp:2165), pid=1, tid=2',
      '# fatal error: Illegal class file encountered. Try running with -Xverify:all',
      '#',
      '# SIGILL (0x4) at pc=0x0000007f, pid=1, tid=2',
      'Problematic frame:',
      '# C  [libjvm.so+0x123456]',
    ].join('\n'));
    expect(ev.jvm.internalError).toBe(
      'generateOopMap.cpp:2165: Illegal class file encountered. Try running with -Xverify:all'
    );
    expect(ev.jvm.illegalClass).toContain('Illegal class file');
    expect(ev.jvm.signal).toBe('SIGILL');
    expect(ev.jvm.frameKind).toBe('C');
    expect(ev.jvm.frame).toBe('[libjvm.so+0x123456]');
  });
});

describe('evidence 摘要只使用已提取内容', () => {
  const empty = extractEvidence('');

  it('空日志没有具体证据，也不编造摘要', () => {
    expect(empty.hasConcrete).toBe(false);
    expect(summarizeEvidence('hs-err-access-violation', empty)).toBe('');
    expect(summarizeEvidence('', empty)).toBe('');
    expect(summarizeEvidence('out-of-memory-native', null)).toBe('');
  });

  it('证据摘要不带终端颜色控制符（ANSI）', () => {
    const ev = extractEvidence('Renderer: \u001b[1;33mKrypton Wrapper\u001b[0m');
    expect(ev.render.renderer).toBe('Krypton Wrapper');
    expect(JSON.stringify(ev)).not.toContain('\u001b');
  });

  it('内存页使用分配字节数', () => {
    const ev = extractEvidence('# Native memory allocation (malloc) failed to allocate 1048576 bytes');
    expect(summarizeEvidence('out-of-memory-native', ev)).toBe('原生内存分配失败：一次请求 1048576 字节');
  });

  it('zip 页使用具体文件', () => {
    const ev = extractEvidence('Error analyzing [/tmp/mods/foo.jar]: zip file is empty');
    expect(summarizeEvidence('zip-end-header', ev)).toBe('/tmp/mods/foo.jar 读取失败：zip 文件为空或已损坏');
  });

  it('hs_err 页优先使用 Internal Error', () => {
    const ev = extractEvidence('# Internal Error (generateOopMap.cpp:2165), pid=1');
    expect(summarizeEvidence('hs-err-access-violation', ev)).toBe(
      'JVM 内部错误：generateOopMap.cpp:2165'
    );
  });

  it('匹配的异常页使用对应异常', () => {
    const ev = extractEvidence('java.lang.IllegalArgumentException: bad value');
    expect(summarizeEvidence('illegalargumentexception', ev)).toBe(
      'IllegalArgumentException：bad value'
    );
  });

  it('页面与已有证据不匹配时返回空字符串', () => {
    const ev = extractEvidence('java.lang.IllegalArgumentException: bad value');
    expect(summarizeEvidence('zip-end-header', ev)).toBe('');
  });
});
