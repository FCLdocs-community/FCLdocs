import { describe, expect, it } from 'vitest';
import { alignRootCause, analyzeLog } from './searchPipeline.js';
import { ENTITY_LABEL } from './entityLabels.js';

const entries = [
  { id: '/error/错误码/data-parse-general', title: '数据解析', url: '/data', severity: 'warning', fingerprints: [], aliases: [], keywords: [], exceptionClasses: [] },
  { id: '/error/错误码/http-401', title: '认证', url: '/auth', severity: 'warning', fingerprints: [], aliases: [], keywords: [], exceptionClasses: [] },
];
const model = { dim: 1, ngram: [3], classes: [] };

describe('页面与离线批次共用单向流水线', () => {
  it('正常启动后的数据解析故障保留 warning 方案，不被正常卡隐藏', () => {
    const c = analyzeLog(model, [
      '[Render thread/INFO]: Reloading ResourceManager: vanilla',
      '[Render thread/ERROR]: Failed to parse recipe from pack demo:bettercopper',
      'com.google.gson.stream.MalformedJsonException: Use JsonReader.setStrictness',
      '[Render thread/INFO]: Resource pack reloaded',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n'), entries);
    expect(c.launchState).toBe('normal');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.solution.steps.length).toBeGreaterThan(0);
    expect(c.solution.notes.length).toBeGreaterThan(0);
  });

  it('最终通用 NPE 不覆盖已识别的实体 tick 页面与方案', () => {
    const c = analyzeLog(model, [
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'java.lang.NullPointerException: victim is null',
      '\tat org.example.Mod.tick(Mod.java:10)',
      '-- System Details --',
    ].join('\n'), [
      { id: '/error/ticking-entity', title: '实体 tick', url: '/tick', severity: 'crash', fingerprints: ['Ticking entity'], aliases: [], keywords: ['ticking'], exceptionClasses: ['NullPointerException'] },
    ]);
    expect(c.entities.type).toBe('ticking_entity');
    expect(c.top?.id).toBe('ticking-entity');
    expect(c.solution.fault).toContain('tick');
  });

  it('Could not initialize class 是初始化包装，不能解析成缺少名为 Could 的类', () => {
    const c = analyzeLog(model, [
      'java.lang.UnsatisfiedLinkError: no demo-jni in java.library.path',
      'java.lang.NoClassDefFoundError: Could not initialize class org.lwjgl.stb.STBImage',
    ].join('\n'), [
      { id: '/error/unsatisfied-link-error', title: '原生库', url: '/native', severity: 'crash', fingerprints: [], aliases: [], keywords: ['UnsatisfiedLinkError'], exceptionClasses: ['UnsatisfiedLinkError'] },
    ]);
    expect(c.entities.type).toBe('class_init');
    expect(c.entities.missingClass).not.toBe('Could');
    expect(c.solution.evidence).not.toContain('ClassNotFoundException：Could');
  });

  it('正常启动后的 401 认证故障保留 warning 方案', () => {
    const c = analyzeLog(model, [
      '[Render thread/INFO]: Reloading ResourceManager: vanilla',
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      '[Render thread/INFO]: Resource pack reloaded',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n'), entries);
    expect(c.launchState).toBe('normal');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.solution.steps.length).toBeGreaterThan(0);
  });

  it('最终帧缓冲异常不会被早期 Realms 的同类 RuntimeException 抢走根因', () => {
    const c = analyzeLog(model, [
      '[Realms Notification Availability checker #1/INFO]: Could not authorize you against Realms server: java.lang.RuntimeException: Failed to parse into SignedJWT',
      '---- Minecraft Crash Report ----',
      'Description: Rendering screen',
      'java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.entities.type).toBe('gl_framebuffer');
    expect(c.rootCause.lineNo).toBe(4);
    expect(c.rootCause.raw).toContain('GL_FRAMEBUFFER_UNSUPPORTED');
  });

  it('最终 EOF 使用类文件读取方案，不沿用早期 Invalid paths argument', () => {
    const c = analyzeLog(model, [
      'java.lang.RuntimeException: Invalid paths argument, not a valid Minecraft game directory',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'Caused by: java.io.EOFException',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.entities.type).toBe('ioexception');
    expect(c.rootCause.lineNo).toBe(4);
    expect(c.solution.fault).toContain('EOFException');
    expect(c.solution.fault).not.toContain('Invalid paths argument');
  });

  it('最终 GL 能力不足回选真实异常并保留初始化组件归属', () => {
    const c = analyzeLog(model, [
      '[main/WARN]: Error loading class: example.OptionalTarget (java.lang.ClassNotFoundException: example.OptionalTarget)',
      'java.lang.IllegalStateException: Unable to initialize Quartz GL33Core due to missing GL capability, report this error!',
      'OpenJDK exited with code : 1',
    ].join('\n'), []);
    expect(c.entities.type).toBe('runtimeexception');
    expect(c.entities.modId).toBe('Quartz');
    expect(c.rootCause.lineNo).toBe(2);
    expect(c.solution.fault).toContain('Quartz');
  });

  it('JDK 类加载器转换使用启动器兼容方案，不归属模组接口', () => {
    const c = analyzeLog(model, [
      'Caused by: java.lang.ClassCastException: class jdk.internal.loader.ClassLoaders$AppClassLoader cannot be cast to class java.net.URLClassLoader',
    ].join('\n'), []);
    expect(c.entities.classLoaderCast).toBe(true);
    expect(c.solution.fault).toContain('JDK 类加载器');
    expect(c.solution.steps.join(' ')).not.toContain('移出模组');
  });

  it('Mixin 转换中的深层数组越界保留真实因果与调用方', () => {
    const c = analyzeLog(model, [
      '- jecharacters 4.6.0',
      'net.fabricmc.loader.impl.FormattedException: java.lang.RuntimeException: Mixin transformation of net.minecraft.util.crash.CrashReport failed',
      'Caused by: java.lang.ArrayIndexOutOfBoundsException: Index 12719 out of bounds for length 9540',
      '\tat knot//me.towdium.jecharacters.mixin.MixinTransformerHook.transformClassBytes(MixinTransformerHook.java:99)',
      'OpenJDK exited with code : 1',
    ].join('\n'), []);
    expect(c.entities.type).toBe('array_index_bounds');
    expect(c.entities.arrayOwner).toBe('jecharacters');
    expect(c.rootCause.lineNo).toBe(3);
    expect(c.solution.steps.join(' ')).toContain('jecharacters');
  });

  it('资源加载 NPE 不与早期 LLibrary 模型 JSON 错误串案', () => {
    const c = analyzeLog(model, [
      "com.google.gson.JsonParseException: for LLibrary bug not putting particle into textures set is not valid resource location",
      '[Render thread/ERROR]: java.lang.NullPointerException: Cannot invoke "com.majruszlibrary.modhelper.Resource.load(com.google.gson.Gson, java.io.Reader)" because the return value of "java.util.Map.get(Object)" is null',
    ].join('\n'), []);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.rootCause.lineNo).toBe(2);
    expect(c.solution.fault).not.toContain('LLibrary');
    expect(c.solution.evidence).toContain('Resource.load');
    expect(c.solution.notes.join(' ')).toContain('不足以确认具体模组');
  });

  it('最终帧缓冲附件不完整同时选择专用页面和实体方案', () => {
    const c = analyzeLog(model, [
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.RuntimeException: GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT',
      '\tat net.minecraft.client.renderer.RenderTarget.checkStatus(RenderTarget.java:159)',
      '-- System Details --',
    ].join('\n'), [
      { id: '/error/错误码/loader-entry-class-missing', title: '入口缺类', url: '/entry', severity: 'blocking', fingerprints: ['Could not execute entrypoint'], aliases: [], keywords: [], exceptionClasses: ['ClassNotFoundException'] },
      { id: '/error/错误码/gl-framebuffer-incomplete-attachment', title: '帧缓冲附件不完整', url: '/fb', severity: 'crash', fingerprints: ['GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT'], aliases: [], keywords: [], exceptionClasses: ['RuntimeException'] },
    ]);
    expect(c.entities.type).toBe('gl_framebuffer_attachment');
    expect(c.top?.id).toBe('gl-framebuffer-incomplete-attachment');
    expect(c.solution.fault).toContain('GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT');
  });

  it('正常关服后已捕获的光影编译失败保留 warning，不把早期 401 当最终根因', () => {
    const c = analyzeLog(model, [
      '[16:22:13] [Render thread/ERROR]: Failed to verify authentication',
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      '[16:22:29] [Render thread/INFO]: Loaded 1271 advancements',
      '[16:22:47] [Server thread/INFO]: player logged in with entity id 1',
      '[16:24:59] [Render thread/WARN]: The shaderpack failed to load!',
      '[16:24:59] [Render thread/ERROR]: Failed to create shader rendering pipeline, disabling shaders!',
      'net.coderbot.iris.gl.shader.ShaderCompileException: deferred: Could not pack varying sun_color',
      '[16:30:36] [Render thread/INFO]: Stopping!',
      '[16:30:36] [Sound engine/ERROR]: Stop: Invalid name parameter.',
    ].join('\n'), [
      { id: '/error/错误码/http-401', title: '401', url: '/401', severity: 'warning', fingerprints: ['InvalidCredentialsException'], aliases: [], keywords: [], exceptionClasses: ['InvalidCredentialsException'] },
      { id: '/error/错误码/shader-compile-failed', title: 'Shader', url: '/shader', severity: 'warning', fingerprints: ['ShaderCompileException'], aliases: [], keywords: [], exceptionClasses: ['ShaderCompileException'] },
    ]);
    expect(c.outcome).toBe('launched');
    expect(c.launchState).toBe('normal');
    expect(c.entities.type).toBe('shader');
    expect(c.rootCause.lineNo).toBe(7);
    expect(c.solution.evidence).toContain('Could not pack varying sun_color');
    expect(c.solution.notes.join(' ')).not.toContain('崩溃现场');
  });

  it('最终 RuntimeException 包装真实 shader link 错误时保留 shader 实体', () => {
    const c = analyzeLog(model, [
      '---- Minecraft Crash Report ----',
      'Description: Rendering entity in world',
      'Caused by: java.lang.RuntimeException: Link error: Error: shader version mismatch',
      '\\tat demo.Shaders.createProgram(Shaders.java:10)',
      '-- System Details --',
    ].join('\\n'), [
      { id: '/error/shader-compile-failed', title: 'Shader', url: '/shader', severity: 'crash', fingerprints: ['shader version mismatch'], aliases: [], keywords: [], exceptionClasses: ['RuntimeException'] },
    ]);
    expect(c.entities.type).toBe('shader');
    expect(c.top?.id).toBe('shader-compile-failed');
  });

  it('最终实体位置错误压过早期配方解析，页面与方案保持一致', () => {
    const c = analyzeLog(model, [
      'com.google.gson.JsonSyntaxException: Unknown item demo:missing',
      '[21:59:02] [Worker-Main-1/ERROR]: Hanging entity at invalid position: BlockPos{x=-6, y=-55, z=-35}',
      '[21:59:03] [Render thread/INFO]: Sound engine started',
      '[21:59:04] [Render thread/INFO]: Stopping!',
    ].join('\n'), [
      { id: '/error/数据/json', title: '数据', url: '/data', severity: 'warning', fingerprints: ['Unknown item'], aliases: [], keywords: [], exceptionClasses: ['JsonSyntaxException'] },
    ]);
    expect(c.entities.type).toBe('entity_reference_missing');
    expect(c.solution.fault).toContain('实体');
    expect(c.solution.evidence).toContain('BlockPos');
  });

  it('目标映射命名空间未加载使用映射方案，不断言 architectury 不配套', () => {
    const c = analyzeLog(model, [
      'Caused by: java.lang.IllegalStateException: Requested target namespace intermediary not loaded. To continue without mappings, set the target namespace to \'official\'',
      'OpenJDK exited with code : 1',
    ].join('\n'), [
      { id: '/error/illegalstateexception', title: '状态', url: '/state', severity: 'crash', fingerprints: ['Requested target namespace'], aliases: [], keywords: [], exceptionClasses: ['IllegalStateException'] },
    ]);
    expect(c.entities.type).toBe('mappings_namespace_mismatch');
    expect(c.solution.steps.join(' ')).toContain('映射');
    expect(c.solution.notes.join(' ')).not.toContain('这是模组版本与游戏版本不配套');
  });

  it('模型实体回选资源行后的最终解析异常，不落无关加载器提示', () => {
    const c = analyzeLog(model, [
      '[Render thread/ERROR]: Fabric API detected! This is not a Fabric mod.',
      '[Worker/ERROR]: Failed to load model demo:models/custom/head.json',
      'com.google.gson.JsonSyntaxException: Missing axis, expected to find a string',
    ].join('\n'), []);
    expect(c.entities.type).toBe('model_parse');
    expect(c.rootCause.lineNo).toBe(3);
    expect(c.rootCause.raw).toContain('Missing axis');
  });

  it('依赖实体回选真实请求行，不落外层初始化异常', () => {
    const c = analyzeLog({ ...model, labels: [] }, [
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      "Mod ID: 'demo-api', Requested by: 'demo-addon', Expected range: '(1.0.0,2.0.0)', Actual version: '3.0.0'",
      'java.lang.ExceptionInInitializerError',
    ].join('\n'), []);
    expect(c.entities.type).toBe('version_mismatch');
    expect(c.rootCause.lineNo).toBe(2);
    expect(c.rootCause.raw).toContain('demo-addon');
  });

  it('帧缓冲不支持与附件不完整使用不同页面，不能互相覆盖', () => {
    const pages = [
      { id: '/error/gl-framebuffer-unsupported', title: '不支持', url: '/unsupported', severity: 'crash', fingerprints: ['GL_FRAMEBUFFER_UNSUPPORTED'], aliases: [], keywords: [], exceptionClasses: [] },
      { id: '/error/gl-framebuffer-incomplete-attachment', title: '附件', url: '/attachment', severity: 'crash', fingerprints: ['GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT'], aliases: [], keywords: [], exceptionClasses: [] },
    ];
    const unsupported = analyzeLog(model, 'java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED', pages);
    const attachment = analyzeLog(model, 'java.lang.RuntimeException: GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT', pages);
    expect(unsupported.entities.type).toBe('gl_framebuffer');
    expect(unsupported.top?.url).toBe('/unsupported');
    expect(attachment.entities.type).toBe('gl_framebuffer_attachment');
    expect(attachment.top?.url).toBe('/attachment');
  });

  it('最终原生缺库补全真实调用方与缺失库名，不退回泛化方案', () => {
    const c = analyzeLog(model, [
      'Suppressed: java.lang.UnsatisfiedLinkError: dlopen failed: library "libm.so.6" not found: needed by /cache/fclauncher/jna.tmp',
      '\tat com.sun.jna.Native.open(Native Method) ~[jna.jar:?]',
      '\tat com.mrcrayfish.controllable.Controllable.init(Controllable.java:31) ~[controllable-forge-1.20.1-0.21.9.jar:?]',
      'OpenJDK exited with code : -1',
    ].join('\n'), [
      { id: '/error/unsatisfied-link-error', title: '原生库', url: '/native', severity: 'crash', fingerprints: [], aliases: [], keywords: ['UnsatisfiedLinkError'], exceptionClasses: ['UnsatisfiedLinkError'] },
    ]);
    expect(c.entities.type).toBe('native_lib');
    expect(c.entities.libMissing).toBe('libm.so.6');
    expect(c.entities.libMod).toBe('controllable');
    expect(c.solution.evidence).toContain('libm.so.6');
    expect(c.solution.evidence).toContain('Controllable.init');
    expect(c.solution.fault).toContain('controllable');
  });

  it('明确 OpenGL core profile 失败时只引用真实最终异常，不补造后端异常', () => {
    const c = analyzeLog(model, [
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.RuntimeException: Angelica requires an OpenGL 3.3 core profile context and could not create one.',
      '\tat net.minecraftforge.client.ForgeHooksClient.createDisplay(ForgeHooksClient.java:697)',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.entities.type).toBe('gl_context_missing');
    expect(c.solution.evidence).toContain('requires an OpenGL 3.3 core profile');
    expect(c.solution.evidence).not.toContain('BackendCreationException');
    expect(c.solution.evidence).not.toContain('No GLCapabilities');
  });

  it('最终 core profile 失败清掉早期 GL 字段，只展示最终异常', () => {
    const c = analyzeLog(model, [
      'Failed to create backend OpenGL',
      'java.lang.IllegalStateException: No GLCapabilities instance set for the current thread',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.RuntimeException: DemoRenderer requires an OpenGL 3.3 core profile context and could not create one.',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.solution.evidence).toContain('DemoRenderer requires an OpenGL 3.3 core profile');
    expect(c.solution.evidence).not.toContain('No GLCapabilities');
  });

  it('可恢复驱动探测只引用原文，不补造缺失库和成功资源加载', () => {
    const c = analyzeLog(model, [
      'Failed to launch driver probe: UnsatisfiedLinkError: custom probe library unavailable',
      'Backend library: LWJGL version 3.3.3',
      'Loading 2 mods',
    ].join('\n'), []);
    expect(c.entities.type).toBe('driver_probe_warning');
    expect(c.solution.evidence).toContain('custom probe library unavailable');
    expect(c.solution.evidence).toContain('Backend library: LWJGL version 3.3.3');
    expect(c.solution.evidence).not.toContain('libglfw.so');
    expect(c.solution.evidence).not.toContain('继续加载资源');
    expect(c.solution.notes.join(' ')).toContain('未记录最终退出状态');
  });

  it('最终 hs_err 原生现场覆盖早期 coremod 页面并保留原生崩溃实体', () => {
    const c = analyzeLog(model, [
      '[main/ERROR]: Error occurred applying transform of coremod coremods/field_to_method.js function itemstack',
      '\tat net.minecraftforge.coremod.api.ASMAPI.redirectFieldToMethod(ASMAPI.java:1069)',
      '# A fatal error has been detected by the Java Runtime Environment',
      '# SIGSEGV (0x0) at pc=0x1',
      '# Problematic frame:',
      '# C  [libdemo.so+0x10]  Demo.nativeCrash+0x10',
    ].join('\n'), []);
    expect(c.entities.type).toBe('native_crash');
    expect(c.rootCause.lineNo).toBe(6);
    expect(c.rootCause.raw).toContain('libdemo.so');
  });

  it('最终缺类覆盖早期 Access Transformer 页面并保留真实类名', () => {
    const c = analyzeLog(model, [
      '[main/ERROR]: Missing access transformer file demo_at.cfg',
      'Caused by: java.lang.ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V1',
      'OpenJDK exited with code : 1',
    ].join('\n'), []);
    expect(c.entities.type).toBe('missing_class');
    expect(c.entities.missingClass).toBe('customskinloader.fake.itf.IFakeIResourceManager$V1');
    expect(c.rootCause.lineNo).toBe(2);
  });

  it('最终 crash NPE 覆盖早期配置解析页面', () => {
    const c = analyzeLog(model, [
      'Caused by: java.lang.IllegalStateException: Expected BEGIN_OBJECT but was STRING',
      '---- Minecraft Crash Report ----',
      'Description: Error executing task',
      'java.util.concurrent.ExecutionException: java.lang.NullPointerException: entry is null',
      'Caused by: java.lang.NullPointerException: entry is null',
      '    at chanceCubes.commands.CCubesServerCommands.checkPermission(CCubesServerCommands.java:271)',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.entities.type).toBe('runtime_task_npe');
    expect(c.rootCause.lineNo).toBe(5);
    expect(c.rootCause.raw).toContain('entry is null');
  });

  it('Throwable 打印的 Caused by 异常标题不是噪声，只有打印栈帧被过滤', () => {
    const c = analyzeLog(model, [
      '[Render thread/INFO]: [java.lang.ThreadGroup:uncaughtException:1]: java.lang.reflect.InvocationTargetException',
      '[Render thread/INFO]: [java.lang.Throwable:printEnclosedStackTrace:724]: Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: demo failed injection check',
      '[Render thread/INFO]: [java.lang.Throwable:printEnclosedStackTrace:724]: \tat org.spongepowered.asm.mixin.transformer.MixinProcessor.applyMixins(MixinProcessor.java:1)',
    ].join('\n'), []);
    expect(c.entities.type).toBe('mixin');
    expect(c.rootCause.lineNo).toBe(2);
    expect(c.rootCause.exception).toBe('InjectionError');
  });

  it('最终 Mixin InjectionError 不被 Suppressed 的初始化缺类抢走根因', () => {
    const c = analyzeLog(model, [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.ExceptionInInitializerError: demo init failed',
      '    Suppressed: java.lang.NoClassDefFoundError: Could not initialize class demo.Util',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: demo failed injection check',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.entities.type).toBe('mixin');
    expect(c.rootCause.lineNo).toBe(5);
    expect(c.entities.missingClass).not.toBe('Could');
  });

  it('process_exit 与窗口后端失败定位最终结果行，不引用早期认证', () => {
    const exitRoot = alignRootCause({ nodes: [
      { lineNo: 2, raw: 'InvalidCredentialsException: Status: 401', kind: 'network', role: 'evidence' },
      { lineNo: 3, raw: 'Process exited with status: exit code: 0xcfffffff', kind: 'exit', role: 'result' },
    ] }, { type: 'process_exit' }, '');
    expect(exitRoot.lineNo).toBe(3);

    const window = analyzeLog(model, [
      '[Download-2/ERROR]: Failed to fetch user properties',
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      '[Render thread/WARN]: Failed to create window:',
      'com.mojang.blaze3d.platform.Window$WindowInitFailed: No supported graphics backend was found.',
    ].join('\n'), []);
    expect(window.entities.type).toBe('graphics_backend');
    expect(window.rootCause.lineNo).toBe(4);
  });

  it('尾部未写入正文的 crash header 不抹掉前一份完整报告', () => {
    const c = analyzeLog(model, [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: final failure',
      '-- System Details --',
      '---- Minecraft Crash Report ----',
    ].join('\n'), []);
    expect(c.evidenceChain.scene.crashHeaderLine).toBe(1);
    expect(c.rootCause.lineNo).toBe(3);
  });

  it('早期数据包编码异常不覆盖之后的最终崩溃报告', () => {
    const c = analyzeLog(model, [
      '[Render thread/ERROR]: Encoding packet:',
      "io.netty.handler.codec.EncoderException: Sending unknown packet demo:packet",
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: final failure',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.rootCause.lineNo).toBe(5);
  });

  it('进世界后的可恢复 PNG 回退不盖住真实数据包编码异常，也不覆盖正常关服', () => {
    const c = analyzeLog(model, [
      '[Render thread/INFO]: logged in with entity id: 1',
      '[Render thread/ERROR]: Suppressed ZIP exception loading PNG demo:textures/block/a.png: incorrect data check',
      '[Render thread/INFO]: Exception when loading demo:a texture, using material colour.',
      '[Render thread/ERROR]: Encoding packet:',
      `io.netty.handler.codec.EncoderException: Sending unknown packet 'demo:packet'`,
      '\tat knot//com.replaymod.recording.packet.PacketListener.save(PacketListener.java:184)',
      '[Render thread/INFO]: Sound engine started',
      '[Render thread/INFO]: Stopping!',
    ].join('\n'), []);
    expect(c.outcome).toBe('launched');
    expect(c.launchState).toBe('normal');
    expect(c.entities.type).toBe('network_packet_encode');
    expect(c.rootCause.raw).toContain('EncoderException');
    expect(c.solution.evidence).toContain('demo:packet');
    expect(c.entities.warningOnly).toBe(true);
  });
});

describe('第四十九批：最终证据回选与可恢复终态', () => {
  it('最终 UnsupportedClassVersionError 压过早期 CoreMod 缺类', () => {
    const c = analyzeLog(model, [
      'Caused by: java.lang.ClassNotFoundException: old.CoreMod',
      '---- Minecraft Crash Report ----',
      'Caused by: java.lang.UnsupportedClassVersionError: demo/Addon has class file version 65.0, only supports up to 61.0',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.entities.type).toBe('class_version');
    expect(c.rootCause.lineNo).toBe(3);
    expect(c.solution.evidence).toContain('class file 65');
  });

  it('最终 IndexOutOfBoundsException 覆盖早期 NoSuchField 页面', () => {
    const c = analyzeLog(model, [
      'java.lang.NoSuchFieldException: oldField',
      '---- Minecraft Crash Report ----',
      'java.lang.IndexOutOfBoundsException: Index 0 out of bounds for length 0',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.entities.type).toBe('array_index_bounds');
    expect(c.rootCause.lineNo).toBe(3);
  });

  it('最终 InvalidInjectionException 不被包装栈帧抢占', () => {
    const c = analyzeLog(model, [
      '[main/FATAL]: A mod crashed on startup!',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Critical injection failure',
      '\tat org.spongepowered.asm.mixin.transformer.MixinProcessor.handleMixinApplyError(MixinProcessor.java:1)',
    ].join('\n'), []);
    expect(c.entities.type).toBe('mixin');
    expect(c.rootCause.lineNo).toBe(2);
  });

  it('Fabric 外层 Sodium 入口不覆盖 custom-addon 的真实 Mixin owner', () => {
    const c = analyzeLog(model, [
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [custom-addon.mixins.json:ExampleMixin from mod custom-addon] FAILED during PREPARE',
      "net.fabricmc.loader.impl.FormattedException: Could not execute entrypoint stage 'preLaunch', provided by 'sodium'",
      'OpenJDK exited with code : 1',
    ].join('\n'), []);
    expect(c.entities.type).toBe('mixin');
    expect(c.entities.modId).toBe('custom-addon');
    expect(c.entities.missingClass).not.toBe('The');
    expect(c.rootCause.raw).toContain('from mod custom-addon');
  });

  it('通用最终调用方不能覆盖崩溃报告已锁定的 Suspected Mod', () => {
    const c = analyzeLog(model, [
      '---- Minecraft Crash Report ----',
      'java.lang.IllegalArgumentException: No delegate exists for value null',
      'Suspected Mods:',
      '  The Sift (the_sift), Version: 1.0.0',
      'Stacktrace:',
      '\tat TRANSFORMER/modrinth@1.0.0/mielon.thesift.client.mixin.WillowFoliageColorsMixin.inject(WillowFoliageColorsMixin.java:1)',
    ].join('\n'), []);
    expect(c.entities.type).toBe('suspected_mod');
    expect(c.entities.modId).toBe('the_sift');
    expect(c.solution.fault).toContain('the_sift');
  });

  it('最终 Forge 业务帧纠正运行时异常归属', () => {
    const c = analyzeLog(model, [
      'Mod ID: ftblib',
      '---- Minecraft Crash Report ----',
      'Failed to create mod instance. ModID: ftblib',
      'Caught exception from Minecraft Forge (ftblib)',
      'java.lang.NullPointerException: Ticking memory connection',
      '\tat TRANSFORMER/ftblib@5.4.7/com.feed_the_beast.ftblib.lib.data.ForgePlayer.onLoggedIn(ForgePlayer.java:289)',
      'OpenJDK exited with code : -1',
    ].join('\n'), []);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.entities.runtimeMod).toBe('ftblib');
    expect(c.entities.runtimeFrame).toContain('ForgePlayer.onLoggedIn');
    expect(c.solution.evidence).not.toContain('forge-1.12.2');
  });

  it('网络 timeout 根因取最终超时而不是较早 Realms 认证', () => {
    const c = analyzeLog(model, [
      '[Realms Notification Availability checker #1/INFO]: Could not authorize you against Realms server: java.lang.RuntimeException: Failed to parse into SignedJWT',
      '[Render thread/WARN]: io exception while checking patreon: Read timed out',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n'), []);
    expect(c.entities.type).toBe('net_timeout');
    expect(c.rootCause.lineNo).toBe(2);
  });

  it('网络超时和主动重启实体映射到语义一致的页面', () => {
    expect(ENTITY_LABEL.net_timeout).toBe('network-general');
    expect(ENTITY_LABEL.loader_restart).toBe('loader-restart-required');
  });

  it('后台 Mixin 失败后继续完成加载时不能断言进程崩溃', () => {
    const c = analyzeLog(model, [
      '[REI-ReloadPlugins/ERROR]: Exception while reloading plugin',
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      '\tat java.util.concurrent.ScheduledThreadPoolExecutor$ScheduledFutureTask.run(ScheduledThreadPoolExecutor.java:304)',
      '[Render thread/INFO]: Loaded 1399 advancements',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n'), []);
    expect(c.outcome).toBe('unknown');
    expect(c.launchState).toBe('unknown');
    expect(c.entities.type).toBe('mixin');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.solution.notes.join(' ')).toContain('不能断言客户端进程已经崩溃');
  });

  it('资源重载 OOM 已捕获并恢复时保留 unknown', () => {
    const c = analyzeLog(model, [
      'Caused by: java.lang.OutOfMemoryError: Java heap space',
      'Caught error loading resourcepacks, removing all selected resourcepacks',
      'Reloading ResourceManager: vanilla',
      'bedrock model loading complete',
    ].join('\n'), []);
    expect(c.outcome).toBe('unknown');
    expect(c.launchState).toBe('unknown');
    expect(c.entities.type).toBe('oom');
  });

  it('资源重载 OOM 后完成配方与进度加载仍是正常启动', () => {
    const c = analyzeLog(model, [
      'Caused by: java.lang.OutOfMemoryError: Java heap space',
      'Caught error loading resourcepacks, removing all selected resourcepacks',
      'Reloading ResourceManager: vanilla',
      'Sound engine started',
      'Loaded 1290 recipes',
      'Loaded 1399 advancements',
    ].join('\n'), []);
    expect(c.launchState).toBe('normal');
  });

  it('加载器下载后请求重启不是崩溃', () => {
    const c = analyzeLog(model, [
      '[main/ERROR]: Unable to launch',
      'Caused by: java.lang.reflect.InvocationTargetException',
      '\tat gg.essential.loader.stage2.restart.ForkedNeedsRestartUI.exit(ForkedNeedsRestartUI.java:86)',
      'Caused by: net.minecraftforge.fml.relauncher.FMLSecurityManager$ExitTrappedException',
      '\tat net.minecraftforge.fml.relauncher.FMLSecurityManager.checkPermission(FMLSecurityManager.java:49)',
    ].join('\n'), []);
    expect(c.outcome).toBe('launched');
    expect(c.launchState).toBe('normal');
    expect(c.entities.type).toBe('loader_restart');
    expect(c.rootCause.lineNo).toBe(3);
    expect(c.solution.steps.length).toBeGreaterThan(0);
  });

  it('纯 MISSING 多请求方按目标合并，并保留 Fix 安装版本', () => {
    const c = analyzeLog(model, [
      "[main/ERROR]: Incompatible mods found!",
      "Mod ID: 'farmersdelight', Requested by: 'ends_delight', Expected range: '*', Actual version: '[MISSING]'",
      "Mod ID: 'farmersdelight', Requested by: 'fdjei', Expected range: '>=1.20.1-1.4.0', Actual version: '[MISSING]'",
      "Fix: add [add:farmersdelight 1.20.1-1.4.0], remove [], replace []",
      "[main/ERROR]: Failed to start FML",
    ].join('\n'), []);
    expect(c.entities.type).toBe('missing_dep');
    expect(c.solution.fault).toContain('不是已安装版本互斥');
    expect(c.solution.steps.filter((x) => x.includes('同一前置只保留一个 jar'))).toHaveLength(1);
    expect(c.solution.steps.join(' ')).toContain('1.20.1-1.4.0');
  });

  it('FATAL PREPARE 的源码包缺 Mixin 类不依赖额外 NPE', () => {
    const c = analyzeLog(model, [
      '[main/INFO]: Found mod file "widget-1.2.3-sources.jar" [locator: mods folder]',
      "[main/FATAL]: Mixin prepare for mod widget failed preparing core.WidgetMixin in widget.mixins.json: org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException The specified mixin 'org.demo.core.WidgetMixin' was not found",
      '[main/ERROR]: Failed to start FML',
    ].join('\n'), []);
    expect(c.entities.type).toBe('mixin_class_missing');
    expect(c.entities.mixinSourcesJar).toBe('widget-1.2.3-sources.jar');
    expect(c.solution.fault).toContain('WidgetMixin');
    expect(c.solution.steps.join(' ')).toContain('不带 -sources');
  });

  it('shader 编译证据不吞后续环境探测警告', () => {
    const c = analyzeLog(model, [
      "[Render thread/ERROR]: Couldn't compile vertex shader for pipeline (minecraft:core/gui): ERROR: Invalid #version",
      '[Render thread/WARN]: /etc/os-release',
      '[Render thread/WARN]: /proc/version',
      'java.lang.IllegalStateException: Failed to find or load pipeline minecraft:pipeline/gui_default',
      '[main/ERROR]: Failed to start FML',
    ].join('\n'), []);
    expect(c.entities.type).toBe('render_pipeline_missing');
    expect(c.entities.shaderError).toContain('Invalid #version');
    expect(c.entities.shaderError).not.toContain('/etc/os-release');
  });

  it('进入世界后的外部程序 I/O 失败是可恢复 warning', () => {
    const c = analyzeLog(model, [
      'java.io.IOException: Cannot run program "ibus": error=2',
      '\tat org.demo.InputMethod.start(InputMethod.java:20)',
      '[Render thread/INFO]: Sound engine started',
      '[Render thread/INFO]: logged in with entity id 1',
      '[Render thread/INFO]: Saving chunks for level ServerLevel[world]',
    ].join('\n'), []);
    expect(c.launchState).toBe('normal');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.solution.fault).toContain('ibus');
    expect(c.solution.fault).not.toContain('加载失败');
  });

  it('独立模型缺失不推算 Suppressed 数量', () => {
    const c = analyzeLog(model, [
      'Exception baking demo:cover#inventory: org.embeddedt.modernfix.dynamicresources.ModelMissingException',
      'Exception baking demo:cover#inventory: org.embeddedt.modernfix.dynamicresources.ModelMissingException',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n'), []);
    expect(c.entities.type).toBe('model_missing');
    expect(c.entities.modelSuppressedCount).toBe(0);
    expect(c.solution.evidence).not.toContain('Suppressed additional');
  });

  it('Feature placement 的 NPE 归属真实带标签世界生成帧', () => {
    const c = analyzeLog(model, [
      '---- Minecraft Crash Report ----',
      'Description: Feature placement',
      'java.lang.NullPointerException',
      '\tat com.demo.blocks.ChestTile.setVisibility(ChestTile.java:20) [demo:1.2.3]',
      '\tat net.minecraft.world.level.levelgen.feature.Feature.place(Feature.java:10)',
    ].join('\n'), []);
    expect(c.entities.type).toBe('worldgen_npe');
    expect(c.entities.worldgenMod).toBe('demo');
    expect(c.solution.fault).toContain('demo');
  });

  it('扩展 ZIP 读取失败点名文件且保持运行', () => {
    const c = analyzeLog(model, [
      '[Render thread/ERROR]: Failed to load extension from ZIP Arena Breakout Creator.zip. Error: java.util.zip.ZipException: invalid CEN header (bad entry name)',
      '[Render thread/INFO]: Sound engine started',
      '[Render thread/INFO]: logged in with entity id 1',
    ].join('\n'), []);
    expect(c.entities.type).toBe('zip_corrupt');
    expect(c.entities.file).toBe('Arena Breakout Creator.zip');
    expect(c.solution.fault).toContain('Arena Breakout Creator.zip');
    expect(c.solution.fault).not.toContain('未点名');
  });

  it('最终 hs_err 原生帧压过 Signal Handlers 表，并保留独立 CME', () => {
    const c = analyzeLog(model, [
      '---- Minecraft Crash Report ----',
      'java.util.ConcurrentModificationException',
      '\tat org.demo.TagLoader.load(TagLoader.java:20)',
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# Problematic frame:',
      '# C  [libaudio.so+0x1234]',
      'Native frames: (J=compiled Java code, C=native code)',
      'C  [libaudio.so+0x1234]',
      'Signal Handlers:',
      '  SIGSEGV   C  [libaudio.so+0x1234]',
      '[main/ERROR]: OpenJDK exited with code: 1',
    ].join('\n'), []);
    expect(c.entities.type).toBe('native_crash');
    expect(c.rootCause.lineNo).toBe(8);
    expect(c.evidenceChain.secondaryIssues.some((x) => x.exception === 'ConcurrentModificationException' && x.lineNo === 2)).toBe(true);
    expect(c.solution.evidence).toContain('因果尚未确定');
  });

  it('入口主动更新拒绝原子替换早期 Mixin', () => {
    const c = analyzeLog(model, [
      'Mixin apply failed demo.mixins.json:DemoMixin',
      '[main/ERROR]: A mod crashed on startup!',
      "net.fabricmc.loader.impl.FormattedException: java.lang.RuntimeException: Could not execute entrypoint stage 'preLaunch' due to errors, provided by 'demo-addon' at 'org.demo.PreLaunch'!",
      'Caused by: java.lang.Throwable: Please update!',
    ].join('\n'), []);
    expect(c.entities.type).toBe('entrypoint_abort');
    expect(c.entities.entrypointMod).toBe('demo-addon');
    expect(c.solution.fault).toContain('demo-addon');
  });

  it('Fabric 第三方 Forge 构建缺映射类不指导重下游戏核心', () => {
    const c = analyzeLog(model, [
      'Loading Minecraft 1.20.1 with Fabric Loader 0.18.4',
      'Found mod file "filters-forge-1.1.0+1.20.1.jar" [locator: mods folder]',
      'java.lang.NoClassDefFoundError: net/minecraft/resources/ResourceLocation',
      '\tat ziyue.filters.FiltersApiFabric.init(FiltersApiFabric.java:20)',
      '[main/ERROR]: Failed to start FML',
    ].join('\n'), []);
    expect(c.entities.type).toBe('platform_mapping_mismatch');
    expect(c.solution.steps.join(' ')).not.toContain('重下游戏核心');
    expect(c.solution.steps.join(' ')).toContain('当前加载器对应');
  });
});

describe('class 版本报错的候选消歧与候选排序', () => {
  const classVersionEntries = [
    { id: '/error/错误码/fabric-loader-too-old', title: 'Fabric Loader 或前置版本过低（依赖解析失败）', url: '/loader', severity: 'crash',
      fingerprints: ['java.lang.IllegalArgumentException: Unsupported class file major version', 'org.objectweb.asm.ClassReader.<init>'],
      aliases: ['McVersionLookup.fromAnalyzer', 'net.fabricmc.loader.minecraft.McVersionLookup'], keywords: [], exceptionClasses: ['IllegalArgumentException'] },
    { id: '/error/错误码/java-too-new', title: 'Java 版本过新（Mixin / ASM 无法解析类文件）', url: '/java', severity: 'crash',
      fingerprints: ['Unsupported class file major version 69', 'MixinTransformerError'],
      aliases: ['ClassMetadataNotFoundException', 'Mixin transformation of'], keywords: [], exceptionClasses: [] },
  ];
  const analyze = (text) => analyzeLog(model, text, classVersionEntries);

  it('明确的 Fabric 版本探测上下文给出 Fabric Loader 页面', () => {
    const c = analyze([
      'java.lang.IllegalArgumentException: Unsupported class file major version 69',
      '\tat org.objectweb.asm.ClassReader.<init>(ClassReader.java:251)',
      '\tat net.fabricmc.loader.minecraft.McVersionLookup.fromAnalyzer(McVersionLookup.java:120)',
    ].join('\n'));
    expect(c.top?.id).toBe('fabric-loader-too-old');
    expect(c.top?.confidence).toBe('high');
    expect(c.causes.some((r) => r.id === 'java-too-new')).toBe(true);
  });

  it('明确的 Mixin 类转换上下文给出 Java 版本页面', () => {
    const c = analyze([
      'java.lang.IllegalArgumentException: Unsupported class file major version 69',
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
    ].join('\n'));
    expect(c.top?.id).toBe('java-too-new');
    expect(c.top?.confidence).toBe('high');
  });

  it('只有裸 class 版本报错时不强行确定根因，两个候选均为中等置信', () => {
    const c = analyze('java.lang.IllegalArgumentException: Unsupported class file major version 69');
    const ids = c.causes.map((r) => r.id);
    expect(ids).toContain('fabric-loader-too-old');
    expect(ids).toContain('java-too-new');
    for (const r of c.causes) expect(r.confidence).not.toBe('high');
  });

  it('两种上下文同时出现时保留两个候选及各自证据来源', () => {
    const c = analyze([
      'java.lang.IllegalArgumentException: Unsupported class file major version 69',
      '\tat net.fabricmc.loader.minecraft.McVersionLookup.fromAnalyzer(McVersionLookup.java:120)',
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: unexpected critical error',
    ].join('\n'));
    const ids = c.causes.map((r) => r.id);
    expect(ids).toContain('fabric-loader-too-old');
    expect(ids).toContain('java-too-new');
    // 两个候选都保留各自的匹配证据，没有被消歧逻辑清空或屏蔽
    for (const r of c.causes) expect((r.reasons || []).length).toBeGreaterThan(0);
    const fabric = c.causes.find((r) => r.id === 'fabric-loader-too-old');
    const java = c.causes.find((r) => r.id === 'java-too-new');
    expect(fabric.score).toBeGreaterThan(0);
    expect(java.score).toBeGreaterThan(0);
  });
});

describe('证据忠实度', () => {
  it('日志只有通用 NPE、没有任何模组标识时不得归因到具体模组', () => {
    const c = analyzeLog(model, [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: value is null',
      '\tat net.minecraft.client.renderer.GameRenderer.render(GameRenderer.java:120)',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.entities.modId || '').toBe('');
    expect(c.entities.modName || '').toBe('');
    // 诊断结果只能引用真实存在的日志内容
    expect(c.solution.evidence).toContain('NullPointerException: java.lang.NullPointerException: value is null');
    expect(c.solution.fault).toContain('未能确认具体模组');
  });

  it('模组名只出现在模组列表、与异常栈无关时不得仅凭名称归因', () => {
    const c = analyzeLog(model, [
      'Found mod file "unrelated-mod-1.0.0.jar" of type MOD',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: renderer is null',
      '\tat net.minecraft.client.renderer.GameRenderer.render(GameRenderer.java:120)',
      '-- System Details --',
    ].join('\n'), []);
    expect(c.entities.modId || '').not.toBe('unrelated-mod');
    expect(c.entities.modName || '').not.toBe('unrelated-mod');
    expect(c.solution.fault).not.toContain('unrelated');
    expect(c.solution.evidence).toContain('renderer is null');
  });

  it('多个模组同时出现异常时不得无依据地选择其中一个作为根因', () => {
    const c = analyzeLog(model, [
      '[ModLoadingWorker-1/ERROR]: Failed to create mod instance. ModID: alpha',
      '[ModLoadingWorker-1/ERROR]: java.lang.IllegalStateException: alpha init failure',
      '\tat org.alpha.Alpha.<init>(Alpha.java:10)',
      '[ModLoadingWorker-2/ERROR]: Failed to create mod instance. ModID: beta',
      '[ModLoadingWorker-2/ERROR]: java.lang.IllegalStateException: beta init failure',
      '\tat org.beta.Beta.<init>(Beta.java:10)',
      '[ModLoadingWorker-1/ERROR]: Caused by: java.lang.IllegalArgumentException: alpha cause',
      '[ModLoadingWorker-2/ERROR]: Caused by: java.lang.IllegalArgumentException: beta cause',
      '[main/ERROR]: Failed to start FML',
    ].join('\n'), []);
    // 没有证据表明哪个模组是根因：不归因给任何一方，保留不确定状态
    expect(c.entities.modId || '').toBe('');
    expect(c.solution.fault).toContain('证据不足');
    expect(c.solution.evidence).not.toContain('alpha init failure');
    expect(c.solution.evidence).not.toContain('beta init failure');
    // 根因必须能回溯到真实日志行，不能凭空生成
    expect(c.rootCause.raw).toBe('[main/ERROR]: Failed to start FML');
    // 两条模组异常链的证据仍在关键诊断节点中保留，不丢失
    const raws = (c.evidenceChain.keyNodes || []).map((n) => n.raw || '');
    expect(raws.some((r) => r.includes('alpha init failure'))).toBe(true);
    expect(raws.some((r) => r.includes('beta init failure'))).toBe(true);
  });

  it('证据不足时保留不确定状态，不输出确定性过高的崩溃结论', () => {
    const c = analyzeLog(model, [
      '[Worker-3/INFO]: java.lang.NullPointerException: probe failed, retrying',
      '[Render thread/INFO]: Sound engine started',
      '[Render thread/INFO]: logged in with entity id 1',
    ].join('\n'), [
      { id: '/error/错误码/nullpointerexception', title: 'NPE', url: '/npe', severity: 'crash', fingerprints: [], aliases: [], keywords: [], exceptionClasses: ['NullPointerException'] },
    ]);
    expect(c.outcome).toBe('launched');
    expect(c.launchState).toBe('normal');
    expect(c.entities.warningOnly).toBe(true);
    // 已进世界的探测失败只是 warning，不能继承 crash 严重度
    expect(c.top?.severity).toBe('warning');
  });

  it('没有任何失败证据的日志不生成确定性诊断', () => {
    const c = analyzeLog(model, [
      '[Render thread/INFO]: Reloading ResourceManager: vanilla',
      '[Render thread/WARN]: Something odd happened while loading',
    ].join('\n'), []);
    expect(c.top).toBeNull();
    expect(c.outcome).toBe('unknown');
    expect(c.launchState).toBe('unknown');
  });
});
