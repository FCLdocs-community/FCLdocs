import { describe, it, expect } from 'vitest';
import {
  normalizeLog,
  extractExceptionClasses,
  extractCausedByChain,
  findDeepestCause,
  detectOutcome,
  detectLaunchState,
  matchError,
  condenseLog,
  CONFIG,
} from './matcher.js';

const entries = [
  {
    id: 'java-version',
    title: 'Java 版本不兼容导致启动失败',
    category: 'java',
    url: '/error/错误码/unsupported-class-version',
    fingerprints: [
      'java.lang.UnsupportedClassVersionError: <class> has been compiled by a more recent version of the Java Runtime (class file version XX.0)',
    ],
    aliases: ['compiled by a more recent version', 'Unsupported class file major version'],
    keywords: ['class file version', 'runtime only recognizes'],
    exceptionClasses: ['UnsupportedClassVersionError'],
  },
  {
    id: 'oom',
    title: 'OutOfMemoryError：内存不足',
    category: 'java',
    url: '/error/错误码/out-of-memory-heap',
    fingerprints: ['java.lang.OutOfMemoryError: Java heap space'],
    aliases: ['Java heap space', 'GC overhead limit'],
    keywords: ['out of memory', 'heap space'],
    exceptionClasses: ['OutOfMemoryError'],
  },
  {
    id: 'nosuchmethod',
    title: 'NoSuchMethodError：模组不兼容',
    category: 'mods',
    url: '/error/错误码/nosuchmethoderror',
    fingerprints: ["java.lang.NoSuchMethodError: '...'"],
    aliases: ['NoSuchMethodError', 'NoSuchFieldError'],
    keywords: ['no such method'],
    exceptionClasses: ['NoSuchMethodError', 'NoSuchFieldError'],
  },
  {
    id: 'mixin',
    title: 'Mixin 注入失败',
    category: 'mixin',
    url: '/error/错误码/mixin-apply-failed',
    fingerprints: ['Mixin apply failed ... InvalidInjectionException'],
    aliases: ['mixin apply failed', 'critical injection failure'],
    keywords: ['could not find any targets matching'],
    exceptionClasses: ['InvalidInjectionException', 'MixinTransformerError'],
  },
  {
    id: 'network',
    title: '网络连接失败',
    category: 'network',
    url: '/error/错误码/connection-refused',
    fingerprints: ['java.net.ConnectException: Connection refused'],
    aliases: ['connection refused', 'connection timed out'],
    keywords: ['connection reset', 'no route to host'],
    exceptionClasses: ['ConnectException', 'SocketException'],
  },
];

describe('normalizeLog', () => {
  it('去除时间戳/UUID/十六进制/路径，保留版本号', () => {
    const n = normalizeLog(
      '[2026-12-12 10:20:30] ERROR 0x7ffabc UUID 550e8400-e29b-41d4-a716-446655440000 C:\\Users\\a\\b /data/app/x class file version 65.0'
    );
    expect(n).not.toContain('2026-12-12');
    expect(n).not.toContain('0x7ffabc');
    expect(n).not.toContain('550e8400');
    expect(n).toContain('<hex>');
    expect(n).toContain('<path>');
    expect(n).toContain('65.0');
  });

  it('确定性与空白归一', () => {
    expect(normalizeLog('A   B\nC')).toBe(normalizeLog('a b c'));
  });
});

describe('异常提取', () => {
  it('提取异常类名，且不误伤 removeErroring 之类子串', () => {
    expect(extractExceptionClasses('Incorrect key server.removeErroringEntities')).toEqual([]);
    expect(extractExceptionClasses('java.lang.UnsupportedClassVersionError: x')).toContain(
      'UnsupportedClassVersionError'
    );
  });
  it('包装异常取最内层根因', () => {
    expect(
      findDeepestCause(
        'java.util.concurrent.ExecutionException: java.lang.NullPointerException: Cannot invoke "a.B.c()" because "x" is null'
      )
    ).toBe('nullpointerexception');
    expect(
      findDeepestCause(
        'java.lang.RuntimeException: outer\nCaused by: java.util.concurrent.CompletionException: mid\nCaused by: java.lang.IllegalStateException: inner'
      )
    ).toBe('illegalstateexception');
  });
  it('崩溃优先于启动日志', () => {
    expect(detectOutcome('Sound engine started\nMinecraft Crash Report\nMod Loading has failed')).toBe('crashed');
    expect(detectOutcome('WaterGodFurina加入了游戏')).toBe('launched');
    expect(detectOutcome('unrelated text')).toBe('unknown');
  });
  it('非零启动器进程退出码覆盖此前的正常启动标记', () => {
    const failed = '[Render thread/INFO]: Sound engine started\n# Process exited with status: exit code: 1';
    expect(detectOutcome(failed)).toBe('crashed');
    expect(detectLaunchState(failed)).toBe('failed');
    const clean = '[Render thread/INFO]: Sound engine started\n# Process exited with status: exit code: 0';
    expect(detectLaunchState(clean)).toBe('normal');
  });
  it('OpenJDK exited with code 143/130 无崩溃证据时不算崩溃/失败，带崩溃证据时仍算', () => {
    for (const code of [130, 143]) {
      const clean = `[Render thread/INFO]: Sound engine started\nOpenJDK exited with code : ${code}`;
      expect(detectOutcome(clean)).toBe('unknown');
      expect(detectLaunchState(clean)).toBe('normal');
      const crashed = `Minecraft Crash Report\nOpenJDK exited with code : ${code}`;
      expect(detectOutcome(crashed)).toBe('crashed');
      expect(detectLaunchState(crashed)).toBe('failed');
    }
    const mixed = [
      '[Render thread/INFO]: Sound engine started',
      '# Process exited with status: exit status: 143',
      'OpenJDK exited with code : 143',
    ].join('\n');
    expect(detectOutcome(mixed)).toBe('unknown');
    expect(detectLaunchState(mixed)).toBe('normal');
  });
  it('区分 FCL 的正常 0xffffffff 关闭和带崩溃报告的异常退出', () => {
    const clean = [
      '[Render thread/INFO]: Sound engine started',
      '[Server thread/INFO]: Saving and pausing game...',
      '[Server thread/INFO]: Saving chunks for level',
      '[Server thread/INFO]: Stopping server',
      '# Process exited with status: exit code: 0xffffffff',
    ].join('\n');
    expect(detectLaunchState(clean)).toBe('normal');
    expect(detectOutcome(clean)).toBe('unknown');

    const crashed = [
      'Minecraft Crash Report',
      '# Process exited with status: exit code: 0xffffffff',
    ].join('\n');
    expect(detectLaunchState(crashed)).toBe('failed');
    expect(detectOutcome(crashed)).toBe('crashed');
  });
  it('提取 Caused by 链', () => {
    const chain = extractCausedByChain(
      'java.lang.RuntimeException: a\nCaused by: java.lang.IllegalStateException: b\nCaused by: java.lang.UnsupportedClassVersionError: c'
    );
    expect(chain).toEqual([
      'IllegalStateException',
      'UnsupportedClassVersionError',
    ]);
  });
});

describe('分级匹配', () => {
  it('测试1：精确异常匹配', () => {
    const r = matchError('java.lang.UnsupportedClassVersionError', entries);
    expect(r.length).toBeGreaterThan(0);
    expect(r[0].entry.id).toBe('java-version');
  });

  it('测试2：动态参数干扰仍能匹配', () => {
    const r = matchError(
      '[2026-12-12 10:20:30] ERROR\njava.lang.UnsupportedClassVersionError:\nclass file version 65.0, this runtime only recognizes up to 61.0',
      entries
    );
    expect(r[0].entry.id).toBe('java-version');
  });

  it('测试3：别名匹配', () => {
    const r = matchError('compiled by a more recent version of the Java Runtime', entries);
    expect(r[0].entry.id).toBe('java-version');
    expect(r[0].confidence).toBe('high');
  });

  it('测试4：多层异常优先根因', () => {
    const r = matchError(
      'java.lang.RuntimeException: Could not execute entrypoint\nCaused by: java.lang.UnsupportedClassVersionError: compiled by a more recent version',
      entries
    );
    expect(r[0].entry.id).toBe('java-version');
  });

  it('测试4b：包装异常不抢占底层空指针', () => {
    const nested = [
      {
        id: 'npe-inner',
        title: '空指针',
        category: 'crash',
        url: '/x',
        fingerprints: ['java.lang.NullPointerException: Cannot invoke "a.B.c()" because "x" is null'],
        aliases: ['cannot invoke "a.b.c()" because "x" is null'],
        keywords: ['nullpointerexception'],
        exceptionClasses: ['NullPointerException'],
      },
      {
        id: 'exec-shell',
        title: 'ExecutionException 外壳',
        category: 'java',
        url: '/y',
        fingerprints: ['java.util.concurrent.ExecutionException: java.lang.NullPointerException'],
        aliases: [],
        keywords: ['executionexception'],
        exceptionClasses: ['ExecutionException'],
      },
    ];
    const r = matchError(
      'java.util.concurrent.ExecutionException: java.lang.NullPointerException: Cannot invoke "a.B.c()" because "x" is null',
      nested
    );
    expect(r[0].entry.id).toBe('npe-inner');
  });

  it('测试4c：短前缀能命中更长指纹', () => {
    const prefix = [
      {
        id: 'sodium-config',
        title: 'Sodium 配置缺失',
        category: 'render',
        url: '/x',
        fingerprints: [
          "java.lang.RuntimeException: Sodium's config could not be found; the game is in a broken state most likely caused by an earlier error from another mod.",
        ],
        aliases: [],
        keywords: ['sodium'],
        exceptionClasses: ['RuntimeException'],
      },
    ];
    const r = matchError("java.lang.RuntimeException: Sodium's config could not be found", prefix);
    expect(r[0].entry.id).toBe('sodium-config');
    expect(r[0].confidence).toBe('high');
  });

  it('测试5：多个独立异常都返回', () => {
    const r = matchError(
      'java.lang.OutOfMemoryError: Java heap space\njava.net.ConnectException: Connection refused',
      entries
    );
    const ids = r.map((x) => x.entry.id);
    expect(ids).toContain('oom');
    expect(ids).toContain('network');
  });

  it('测试6：模糊/无关输入', () => {
    const hit = matchError('java heap space when loading world', entries);
    expect(hit[0].entry.id).toBe('oom');
    const unrelated = matchError('the quick brown fox jumps over the lazy dog', entries);
    expect(unrelated).toEqual([]);
  });

  it('测试7：未收录错误不强行匹配', () => {
    const r = matchError('java.lang.IllegalMonitorStateException: nonsense message', entries);
    expect(r).toEqual([]);
  });

  it('测试8：空输入', () => {
    expect(matchError('', entries)).toEqual([]);
    expect(matchError('   \n  ', entries)).toEqual([]);
  });

  it('测试9：超长日志不崩溃且有上限', () => {
    const long = 'java.lang.OutOfMemoryError: Java heap space\n'.repeat(20000);
    expect(long.length).toBeGreaterThan(CONFIG.MAX_INPUT);
    const r = matchError(long, entries);
    expect(Array.isArray(r)).toBe(true);
    expect(r[0].entry.id).toBe('oom');
  });

  it('测试10：新增条目可被匹配（索引更新）', () => {
    const extra = {
      id: 'zip',
      title: 'ZipException：jar 损坏',
      category: 'file',
      url: '/error/错误码/zip-end-header',
      fingerprints: ['java.util.zip.ZipException: zip END header not found'],
      aliases: ['zip END header not found'],
      keywords: ['zip end header'],
      exceptionClasses: ['ZipException'],
    };
    const r = matchError('java.util.zip.ZipException: zip END header not found', [
      ...entries,
      extra,
    ]);
    expect(r[0].entry.id).toBe('zip');
  });

  it('结果去重且不超过 TopN', () => {
    const r = matchError(
      'java.lang.OutOfMemoryError: Java heap space OutOfMemoryError',
      [...entries, entries[1]]
    );
    const ids = r.map((x) => x.entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(r.length).toBeLessThanOrEqual(CONFIG.MAX_RESULTS);
  });
});
describe('Vulkan 特性/枚举分层', () => {
  it('非已进世界时，崩溃级优先于警告级', () => {
    const local = [
      {
        id: 'vk-warn',
        title: 'Vulkan 设备枚举失败（警告）',
        category: 'vulkan',
        url: '/error/错误码/vulkan-backend-init-warning',
        severity: 'warning',
        fingerprints: ['backend failure message: vk_error_initialization_failed: failed to get number of physical devices'],
        aliases: [],
        exceptionClasses: [],
      },
      {
        id: 'vk-crash',
        title: 'Vulkan 缺少必需特性',
        category: 'vulkan',
        url: '/error/错误码/vulkan-missing-feature',
        severity: 'crash',
        fingerprints: ['device [<...>] does not support required features from featureset [<...>], missing: [<...>]'],
        aliases: ['device missing capabilities', 'does not support required features from featureset'],
        exceptionClasses: [],
      },
    ];
    const text = [
      'Backend failure message: VK_ERROR_INITIALIZATION_FAILED: Failed to get number of physical devices',
      'Device [Mali-G57 MC2] does not support required features from FeatureSet [Minecraft base required], missing: [VkPhysicalDeviceFeatures2.multiDrawIndirect]',
    ].join('\n');
    const r = matchError(text, local);
    expect(r[0].entry.id).toBe('vk-crash');
  });

  it('崩溃报告先出现 NPE 时，Vulkan 后端缺失仍排第一', () => {
    const local = [
      {
        id: 'npe',
        title: '空指针',
        category: 'crash',
        url: '/error/错误码/null-pointer-exception',
        severity: 'crash',
        fingerprints: ['java.lang.nullpointerexception: cannot invoke'],
        aliases: [],
        exceptionClasses: ['NullPointerException'],
      },
      {
        id: 'vulkan-missing-feature',
        title: 'Vulkan 缺少必需特性',
        category: 'vulkan',
        url: '/error/错误码/vulkan-missing-feature',
        severity: 'crash',
        fingerprints: ['device missing capabilities'],
        aliases: [],
        exceptionClasses: [],
      },
    ];
    const text = [
      'java.lang.NullPointerException: Cannot invoke "registration.isValid()"',
      'Backend failure message: Device missing capabilities',
      'Backend failure reason: vulkan_missing_extension',
    ].join('\n');
    expect(matchError(text, local)[0].entry.id).toBe('vulkan-missing-feature');
  });
});
describe('压缩日志保留内存参数', () => {
  it('超出头部窗口的 -Xmx 仍然保留', () => {
    const filler = Array.from({ length: 400 }, (_, i) => `[INFO] mod list ${i}`).join('\n');
    const text = `${filler}\nJava argument: -Xmx2048m\n${'[INFO] x\n'.repeat(6000)}java.lang.OutOfMemoryError: Java heap space`;
    const out = condenseLog(text, 200000);
    expect(out).toContain('-Xmx2048m');
  });
});

describe('匹配依据去重', () => {
  it('已有完全匹配时不再并列相似度百分比', () => {
    const entry = {
      id: 'x',
      title: 'x',
      category: 'c',
      url: '/x',
      fingerprints: ['java.lang.RuntimeException: boom'],
      aliases: [],
      exceptionClasses: ['RuntimeException'],
      keywords: [],
    };
    const r = matchError('java.lang.RuntimeException: boom\nother filler line with some tokens', [entry]);
    expect(r[0].reasons).toContain('指纹完全匹配');
    expect(r[0].reasons.join(' ')).not.toContain('指纹相似度');
  });
});

describe('ModMenu broken implementation 判定', () => {
  it('只有警告时算正常', () => {
    expect(detectLaunchState('Mod appleskin provides a broken implementation of ModMenuApi\nSetting user: A')).toBe('normal');
  });
  it('紧跟缺类时算失败', () => {
    expect(detectLaunchState('Mod music_hud provides a broken implementation of ModMenuApi\njava.lang.NoClassDefFoundError: icyllis/modernui/Fragment')).toBe('failed');
  });
});

describe('超长行保留 JVM 参数', () => {
  it('中间的 -Xmx 不会因为整行过长被截掉', () => {
    const long = `Command Line: ${'x'.repeat(3000)} -Xmx9318M -XX:+AlwaysPreTouch ${'y'.repeat(3000)}`;
    const out = condenseLog(long, 200000);
    expect(out).toContain('-Xmx9318M');
    expect(out).toContain('AlwaysPreTouch');
  });
});

describe('正常启动判断', () => {
  it('正常启动与启动失败分开', () => {
    expect(detectLaunchState('[main/INFO]: Setting user: Steve\n[Render thread/INFO]: Sound engine started')).toBe('normal');
    expect(detectLaunchState('Mod loading has failed')).toBe('failed');
    expect(detectLaunchState('Missing or unsupported mandatory dependencies:\nSetting user: Steve')).toBe('failed');
    expect(detectLaunchState('Crash report saved to crash-reports/x-fml.txt')).toBe('failed');
    expect(detectLaunchState("Could not execute entrypoint stage 'client' due to errors\nSetting user: Steve")).toBe('failed');
    expect(detectLaunchState('java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED')).toBe('unknown');
    expect(detectLaunchState('[Render thread/INFO]: Setting user: Steve\n[Render thread/ERROR]: The game failed to start because the currently installed NVIDIA Graphics Driver is not compatible.')).toBe('failed');
    expect(detectLaunchState('[main/ERROR]: Failed to load mod locator list')).toBe('failed');
    expect(detectLaunchState('Caused by: java.lang.ExceptionInInitializerError: boom')).toBe('failed');
  });
});

describe('通用异常类的定位门槛', () => {
  it('不能只凭 IllegalStateException 把无关日志匹配到具体文章', () => {
    const rows = [
      {
        id: 'duplicate-asm',
        title: 'classpath 里有重复的 ASM',
        category: 'mods',
        url: '/error/duplicate-asm',
        fingerprints: [],
        aliases: [],
        keywords: [],
        exceptionClasses: ['IllegalStateException'],
      },
    ];
    expect(matchError('IllegalStateException: Isolated Vulkan manager failed runtime preflight', rows)).toEqual([]);
  });
});

describe('长日志提取', () => {
  it('保留头、尾和尾部崩溃行，不只截前 N 字符', () => {
    const filler = Array.from({ length: 5000 }, (_, i) => `[INFO] filler ${i} xxxxx`).join('\n');
    const text = `${filler}\nCaused by: com.example.LateException: boom\nGame crashed`;
    const out = condenseLog(text, 5000);
    expect(out.length).toBeLessThanOrEqual(5000);
    expect(out).toContain('LateException');
    expect(out).toContain('Game crashed');
  });
});
describe('超长日志匹配尾部异常', () => {
  it('只截前 200k 会漏掉的尾部异常，现在能匹配', () => {
    const filler = Array.from({ length: 6000 }, (_, i) => `[INFO] filler ${i} xxxxxxxxxxxxxxxxxxxx`).join('\n');
    const text = `${filler}\nCaused by: java.lang.UnsupportedClassVersionError: mod/Foo has been compiled by a more recent version of the Java Runtime (class file version 99.0)`;
    expect(text.length).toBeGreaterThan(200000);
    const r = matchError(text, entries);
    expect(r[0].entry.id).toBe('java-version');
  });
});
describe('长日志锚点上下文', () => {
  it('保留崩溃报告锚点及后续堆栈', () => {
    const filler = Array.from({ length: 6000 }, (_, i) => `[INFO] filler ${i} xxxxxxxxxxxxxxxxxxxx`).join('\n');
    const text = `${filler}\n---- Minecraft Crash Report ----\nDescription: Unexpected error\nCaused by: java.lang.UnsupportedClassVersionError: mod/Foo has been compiled by a more recent version of the Java Runtime\n\tat net.minecraft.Main.main(Main.java:1)\nGame crashed`;
    const out = condenseLog(text, 200000);
    expect(out).toContain('Minecraft Crash Report');
    expect(out).toContain('UnsupportedClassVersionError');
    expect(out).toContain('net.minecraft.Main.main');
    expect(out).toContain('Game crashed');
  });
});
