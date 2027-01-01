import { describe, expect, it } from 'vitest';
import {
  buildSolution,
  detectBrokenModClass,
  detectClassTransformers,
  detectMissingCoremod,
  detectRequiredJava,
  extractEntities,
  formatRange,
  parseFixReplace,
  parseModList,
} from './solutions';
import { condenseLog, CONFIG, detectLaunchState, detectOutcome, repairBrokenRedaction } from './matcher';
import { applyPriority } from './priority';
import { ENTITY_LABEL } from './entityLabels';
import { modIdFromClass } from './solution/shared';

// 这一组用例锁的是“通用化重构”的行为：
// 模组名、版本、类转换器、Java 要求都必须从日志里抽，不能靠写死的对照表。

describe('通用化：模组列表解析', () => {
  it('Forge 1.12 / 1.8.9 制表符模组表行', () => {
    const log = '\tUCHIJAAAAAAAAA\tcustomskinloader{14.19} [CustomSkinLoader] (customskinloader_ForgeLegacy-14.19.jar) ';
    expect(parseModList(log)).toEqual([
      { id: 'customskinloader', name: 'CustomSkinLoader', version: '14.19', jar: 'customskinloader_ForgeLegacy-14.19.jar' },
    ]);
  });

  it('NeoForge / Forge 1.20+ 的 “名称 版本 (modid)” 行', () => {
    const log = '\t\tSodium 0.6.9 (sodium)\n\t\tIris 1.8.1 (iris)';
    const rows = parseModList(log);
    expect(rows.map((r) => [r.id, r.version])).toEqual([
      ['sodium', '0.6.9'],
      ['iris', '1.8.1'],
    ]);
  });

  it('Fabric 的 “ - modid 版本” 行', () => {
    expect(parseModList(' - fabric-api 0.92.2+1.20.1\n - iris 1.7.2')).toEqual([
      { id: 'fabric-api', name: 'fabric-api', version: '0.92.2+1.20.1', jar: '' },
      { id: 'iris', name: 'iris', version: '1.7.2', jar: '' },
    ]);
  });

  it('Found mod file 的文件名带 mc 后缀 / 多段版本时能拆出模组名和版本', () => {
    const log = [
      'Found mod file embeddium-0.3.31+mc1.20.1.jar of type MOD with provider {mods folder locator}',
      'Found mod file oculus-mc1.20.1-1.8.0.jar of type MOD with provider {mods folder locator}',
    ].join('\n');
    expect(parseModList(log).map((r) => [r.id, r.version])).toEqual([
      ['embeddium', '0.3.31+mc1.20.1'],
      ['oculus', '1.8.0'],
    ]);
  });
});

describe('通用化：类转换器从日志抽', () => {
  it('--tweakClass 的 Tweaker 全限定名', () => {
    expect(detectClassTransformers('--tweakClass, optifine.OptiFineTweaker')).toEqual([
      { name: 'OptiFineTweaker', full: 'optifine.OptiFineTweaker', service: 'optifine.OptiFineTweaker', mod: '' },
    ]);
  });

  it('TransformationService 的显式类名', () => {
    expect(detectClassTransformers('OptiFineTransformationService.transformers').map((x) => x.name)).toEqual([
      'OptiFineTransformationService',
    ]);
  });

  it('启动器环境变量 INST_<X>=1', () => {
    expect(detectClassTransformers('Env: INST_OPTIFINE=1').map((x) => x.name)).toEqual(['OptiFine']);
  });

  it('加载器自身的 INST_FORGE / INST_FABRIC 不算转换器', () => {
    expect(detectClassTransformers('INST_FORGE=1\nINST_FABRIC=1')).toEqual([]);
  });

  it('cpw.mods 的 modlauncher 自己的 TransformationService 不算模组的转换器', () => {
    expect(detectClassTransformers('cpw.mods.modlauncher.TransformationServiceDecorator.onCompleteScan')).toEqual([]);
  });
});

describe('通用化：模组自己的类缺失', () => {
  it('按模组列表里的 id 对上真实模组名', () => {
    const log = [
      '\tUCHIJAAAAAAAAA\tcustomskinloader{14.19} [CustomSkinLoader] (customskinloader.jar) ',
      'Caused by: java.lang.NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1',
    ].join('\n');
    expect(detectBrokenModClass(log)).toMatchObject({ modId: 'customskinloader', modName: 'CustomSkinLoader' });
  });

  it('没有模组列表时按包名猜，且不会把 “10” 这种类名当模组', () => {
    expect(detectBrokenModClass('java.lang.ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V1')).toMatchObject({
      modName: 'customskinloader',
    });
    expect(detectBrokenModClass('java.lang.ClassNotFoundException: 10')).toBeNull();
    expect(detectBrokenModClass('java.lang.NoClassDefFoundError: java/lang/Object')).toBeNull();
  });

  it('只认模组自己的类：lwjgl / minecraft / forge 的缺类不按“模组安装不完整”处理', () => {
    expect(detectBrokenModClass('NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform')).toBeNull();
    expect(detectBrokenModClass('NoClassDefFoundError: net/minecraft/client/main/Main')).toBeNull();
  });
});

describe('通用化：coremod 前置缺类', () => {
  it('缺类被 CoreModManager.loadCoreMod 加载时成立，模组名来自包段', () => {
    const log = [
      'Caused by: java.lang.NoClassDefFoundError: zone/rong/mixinbooter/IEarlyMixinLoader',
      '\tat net.minecraftforge.fml.relauncher.CoreModManager.loadCoreMod(CoreModManager.java:527)',
    ].join('\n');
    expect(detectMissingCoremod(log)).toMatchObject({ mod: 'mixinbooter' });
  });

  it('不在 coremod 加载阶段的普通缺类不算', () => {
    const log = 'Caused by: java.lang.NoClassDefFoundError: net/coderbot/iris/Iris';
    expect(detectMissingCoremod(log)).toBeNull();
  });
});

describe('通用化：Java 要求从日志抽', () => {
  it('识别加载器声明的最低 Java 版本', () => {
    expect(detectRequiredJava('This mod requires Java 17 or above')).toBe(17);
    expect(detectRequiredJava('需要 Java 21 及以上')).toBe(21);
    expect(detectRequiredJava('没有声明 Java 版本')).toBeNull();
  });
});

describe('通用化：退出码 6 不再写死渲染模组清单', () => {
  it('有模组列表时点名日志里的模组；没有列表时给通用描述', () => {
    const withList = buildSolution(
      { id: 'exit-code-6', title: 'exit 6' },
      extractEntities(['Renderer: Krypton Wrapper', 'Found mod file embeddium-0.3.31+mc1.20.1.jar of type MOD', 'OpenJDK exited with code : 6'].join('\n')),
    );
    expect(withList.steps.join('\n')).toContain('embeddium 0.3.31+mc1.20.1');

    const noList = buildSolution({ id: 'exit-code-6', title: 'exit 6' }, extractEntities('Renderer: MobileGlues\nOpenJDK exited with code : 6'));
    expect(noList.steps.join('\n')).toContain('渲染 / 优化类模组');
    expect(noList.steps.join('\n')).not.toMatch(/Sodium、Iris|Embeddium|Oculus/);
  });
});

describe('通用化：Android 启动器 DLOPEN Java 库符号缺失', () => {
  const log = [
    'Java Runtime: Internal-25',
    'Minecraft Info: 26.4, Fabric - 0.20.1',
    '[ERROR] DLOPEN: /data/user/0/x/files/runtimes/Internal-25/lib/libjava.so , failed ( dlopen failed: cannot locate symbol "JVM_InitClassName" )',
    'Error: could not find libjava.so',
    'Error: Could not find Java SE Runtime Environment.',
  ].join('\n');

  it('符号缺失优先于“运行时文件缺失”，并抽到库名和符号', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_broken');
    expect(e.javaNativeMismatch).toBe(true);
    expect(e.javaSeMissing).toBe(false);
    expect(e.javaNativeLib).toBe('libjava.so');
    expect(e.javaNativeSymbol).toContain('JVM_InitClassName');
  });

  it('证据来自日志原文，步骤不提模组', () => {
    const s = buildSolution({ id: 'java-runtime-broken', title: 'java' }, extractEntities(log));
    expect(s.evidence).toContain('dlopen failed: cannot locate symbol');
    expect(s.evidence).toContain('libjava.so');
    expect(s.fault).not.toContain('UnsatisfiedLinkError');
    expect(s.notes.join('\n')).toContain('没有指向涉及模组');
  });

  it('只有 could not find libjava.so 时走文件缺失分支', () => {
    const e = extractEntities('Error: could not find libjava.so\nError: Could not find Java SE Runtime Environment.');
    expect(e.javaSeMissing).toBe(true);
    expect(e.javaNativeMismatch).toBeFalsy();
    const s = buildSolution({ id: 'java-runtime-broken', title: 'java' }, e);
    expect(s.fault).toContain('Java SE Runtime Environment');
  });
});

describe('通用化：Quilt Loader 前置缺失', () => {
  const log = [
    '---- Quilt Loader: Failed to load ----',
    'Quilt Loader Version: 0.26.0',
    '5 mods requires any version of lootintegrations, which is missing!',
    'AmbientSounds requires version [2.13.37, ∞) of creativecore, which is missing!',
    'Towns and Towers requires version [0.18.5, ∞) of fabricloader, which is missing!',
    'Rule 2:',
    'Dependency for  at line 42 column 20 path $.quilt_loader.depends[0].unless on fabric-resource-loader-v0 versions [*] (0 valid options, 0 invalid options)',
  ].join('\n');

  it('抽出每个缺的依赖和区间，并记录 Quilt 版本', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.quiltLoaderVersion).toBe('0.26.0');
    expect(e.deps.map((d) => d.id)).toEqual(expect.arrayContaining(['lootintegrations', 'creativecore', 'fabricloader']));
    const cc = e.deps.find((d) => d.id === 'creativecore');
    expect(cc.range).toBe('[2.13.37, ∞)');
    expect(cc.name).toBe('AmbientSounds');
    expect(e.deps.find((d) => d.id === 'lootintegrations').name).toBe('5 个模组');
    expect(e.quiltMissingModule).toBe('fabric-resource-loader-v0');
  });

  it('加载器类依赖与普通前置分开说，证据不重复同一依赖', () => {
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, extractEntities(log));
    expect(s.fault).toContain('Quilt Loader');
    expect(s.evidence).toContain('Quilt Loader 0.26.0');
    expect(s.evidence).toContain('creativecore');
    expect(s.evidence).toContain('fabric-resource-loader-v0');
    const step = s.steps.join('\n');
    expect(step).toContain('lootintegrations');
    expect(step).toMatch(/fabricloader[^\n]*加载器/);
    expect(step).not.toMatch(/一次装齐/);
  });
});

describe('通用化：解释执行 Java 帧的 hs_err 崩溃', () => {
  const log = [
    '# A fatal error has been detected by the Java Runtime Environment:',
    '#  EXCEPTION_ACCESS_VIOLATION (0xc0000005) at pc=0x00000262af89afb8, pid=4232, tid=10304',
    '# JRE version: OpenJDK Runtime Environment Microsoft-16142590 (21.0.1+2) (build 21.0.1+2-LTS)',
    '# Java VM: OpenJDK 64-Bit Server VM Microsoft-16142590 (21.0.1+2-LTS, mixed mode, tiered, compressed oops, compressed class ptrs, g1 gc, windows-amd64)',
    '# Problematic frame:',
    '# j  com.google.common.collect.Maps$TransformedEntriesMap.entryIterator()Ljava/util/Iterator;+9 com.google.common@31.1-jre',
    'Time: Mon Dec 7 20:39:43 2026  Windows 10 , 64 bit Build 19041 elapsed time: 1010.338844 seconds (0d 0h 16m 50s)',
    'Current thread (0x00000262a4b42950):  JavaThread "Render thread" [_thread_in_Java, id=10304, stack(0x0,0x0)]',
  ].join('\n');

  it('抽取崩溃线程和运行时长', () => {
    const e = extractEntities(log);
    expect(e.javaFrame).toBe(true);
    expect(e.nativeCode).toBe('EXCEPTION_ACCESS_VIOLATION');
    expect(e.hsThread).toBe('Render thread');
    expect(e.hsElapsed).toBe('0d 0h 16m 50s');
  });

  it('证据带信号/线程/时长，不再一律写“还没开始跑游戏”', () => {
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'x' }, extractEntities(log));
    expect(s.fault).toContain('EXCEPTION_ACCESS_VIOLATION');
    expect(s.fault).toContain('0xc0000005');
    expect(s.evidence).toContain('Render thread');
    expect(s.evidence).toContain('16 分');
    expect(s.evidence).not.toContain('还没开始跑游戏');
    expect(s.notes.join('\n')).toContain('hs_err');
  });
});

describe('通用化：NeoForge Mod loading issue 不是互不兼容', () => {
  const log = [
    '---- Minecraft Crash Report ----',
    'Description: Mod loading failures have occurred; consult the issue messages for more details',
    '-- Mod loading issue for: sodiumdynamiclights --',
    'Details:',
    '\tMod file: /E:/Axolotl/Data/profiles/x/mods/sodiumdynamiclights-neoforge-1.0.10-1.21.4.jar',
    '\tFailure message: Sodium Dynamic Lights (sodiumdynamiclights) encountered an error while dispatching the net.neoforged.fml.event.lifecycle.FMLClientSetupEvent event',
    '\t\tjava.lang.UnsupportedOperationException: null',
    '\tMod version: 1.0.9',
    '\tException message: java.lang.UnsupportedOperationException',
    'Stacktrace:',
    '\tat java.base/java.util.Collections$UnmodifiableCollection.add(Collections.java:1091) ~[?:?] {}',
    '\tat TRANSFORMER/minecraft@1.21.4/net.minecraft.server.packs.resources.ReloadableResourceManager.registerReloadListener(ReloadableResourceManager.java:43) ~[client.jar] {}',
    '\tat TRANSFORMER/sodiumdynamiclights@1.0.9/toni.sodiumdynamiclights.SodiumDynamicLights.registerClient(SodiumDynamicLights.java:245) ~[sodiumdynamiclights.jar] {}',
  ].join('\n');

  it('单模组初始化抛异常判 mod_init_crash，崩溃点取模组自己的帧', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('mod_init_crash');
    expect(e.modId).toBe('sodiumdynamiclights');
    expect(e.initCauseKind).toBe('UnsupportedOperationException');
    expect(e.initFrame).toContain('SodiumDynamicLights.registerClient');
    expect(e.modJar).toBe('sodiumdynamiclights-neoforge-1.0.10-1.21.4.jar');
  });

  it('不再出现 ? 占位，证据来自日志原文', () => {
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, extractEntities(log));
    expect(s.fault).toContain('sodiumdynamiclights');
    expect(s.fault).not.toContain('?');
    expect(s.evidence).toContain('encountered an error while dispatching');
    expect(s.evidence).not.toMatch(/↔ \?/);
  });

  it('真正的 incompatible with 仍判 mod_incompatible', () => {
    const e = extractEntities([
      'Description: Mod loading failures have occurred',
      '-- Mod loading issue for: foo --',
      'Failure message: Mod foo is incompatible with bar 1.2.3 or above',
      'The reason is: foo requires bar 1.2.3 or above',
      'Currently, bar is 1.1.0',
    ].join('\n'));
    expect(e.type).toBe('mod_incompatible');
  });
});

describe('通用化：WARN 级“回退/用缓存继续”的联网失败不算启动失败原因', () => {
  it('I18nUpdate 资源管线回退到 V1 时判 process_exit，不判 net_timeout', () => {
    const log = [
      '[22:54:43] [main/INFO]: ModLauncher running: args [--version, 1.20.1]',
      '[22:54:44] [main/INFO]: Detected mod loader Forge 47.4.29',
      '[2026-12-09 22:54:52] [INFO]: I18nUpdate Mod 3.8.0 is loaded in 1.20.1 with Forge',
      '[2026-12-09 22:54:53] [WARNING]: V2 resource pipeline failed; falling back to V1: java.net.UnknownHostException: bmclapi2.bangbang93.com',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    expect(e.type).not.toBe('net_timeout');
    const s = buildSolution({ id: 'process-exit', title: 'exit' }, e);
    expect(s.fault).toContain('异常退出');
    expect(s.evidence).toContain('0xcfffffff');
  });

  it('同样是 WARN 但没有任何异常时的纯联网失败仍判 net_timeout', () => {
    const log = [
      '[12:00:00] [main/INFO]: Loading Minecraft 1.20.1 with Fabric Loader 0.15.0',
      '[12:00:01] [main/ERROR]: java.net.UnknownHostException: files.minecraftforge.net',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('net_timeout');
  });
});

describe('通用化：Fabric 入口点语言适配器缺失（Could not find adapter）', () => {
  const log = [
    '[08:18:39] [main/INFO]: Loading Minecraft 26.2 with Fabric Loader 0.20.1',
    '\t- zoomify 2.17.0+mc26.2',
    '[08:18:39] [main/ERROR]: Uncaught exception in thread "main"',
    'Caused by: java.lang.RuntimeException: Failed to setup mod Zoomify (C:\\Users\\x\\AppData\\Roaming\\x\\profiles\\26.2-Fabric 0.20.1\\mods\\zoomify-2.17.0+mc26.2-universal.jar)',
    '\tat net.fabricmc.loader.impl.FabricLoaderImpl.setupMods(FabricLoaderImpl.java:524)',
    'Caused by: java.lang.Exception: Could not find adapter \'kotlin\' (mod zoomify!)',
    '# Process exited with status: exit code: 1',
  ].join('\n');

  it('判 fabric_adapter_missing，抽到模组名、jar 和 adapter', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_adapter_missing');
    expect(e.adapterName).toBe('kotlin');
    expect(e.modId).toBe('zoomify');
    expect(e.modName).toBe('Zoomify');
    expect(e.modJar).toBe('zoomify-2.17.0+mc26.2-universal.jar');
    expect(e.suspectPage).toBe('kotlin-adapter-missing');
  });

  it('输出带具体模组和原文证据，不出现占位', () => {
    const s = buildSolution({ id: 'kotlin-adapter-missing', title: 'x' }, extractEntities(log));
    expect(s.fault).toContain('Zoomify');
    expect(s.fault).toContain('kotlin');
    expect(s.fault).not.toContain('（zoomify）');
    expect(s.evidence).toContain("Could not find adapter 'kotlin'");
    expect(s.steps.join('\n')).toContain('Kotlin 语言适配器');
    expect(s.steps.join('\n')).not.toContain('fabric-language-kotlin');
  });

  it('非 kotlin 适配器走通用入口点页面', () => {
    const e = extractEntities("Caused by: java.lang.Exception: Could not find adapter 'scala' (mod foo!)");
    expect(e.type).toBe('fabric_adapter_missing');
    expect(e.suspectPage).toBe('fabric-entrypoint');
  });
});

describe('通用化：invalid_module_name（jar 自动模块名非法）', () => {
  const emptyNameLog = [
    '[16:50:35] [main/INFO]: ModLauncher 10.0.9+10.0.9+main.dcd20f30 starting: java version 17.0.15 by Microsoft',
    'Exception in thread "main" java.lang.reflect.InvocationTargetException',
    'Caused by: java.lang.IllegalArgumentException: : Invalid module name: \'\' is not a Java identifier',
    '\tat java.base/jdk.internal.module.Checks.requireModuleName(Checks.java:59)',
    '\tat cpw.mods.securejarhandler/cpw.mods.jarhandling.impl.SimpleJarMetadata.descriptor(SimpleJarMetadata.java:13)',
    '\tat MC-BOOTSTRAP/fmlloader@1.20.1-47.4.21/net.minecraftforge.fml.loading.ModDirTransformerDiscoverer.visitFile(ModDirTransformerDiscoverer.java:78)',
    '\tat MC-BOOTSTRAP/cpw.mods.modlauncher@10.0.9/cpw.mods.modlauncher.Launcher.run(Launcher.java:87)',
    '# Process exited with status: exit code: 1',
  ].join('\n');

  it('模块名为空时判 invalid_module_name，不输出残缺句子', () => {
    const e = extractEntities(emptyNameLog);
    expect(e.type).toBe('invalid_module_name');
    expect(e.invalidModuleName).toBe('');
    expect(e.scanStage).toBe('ModDirTransformerDiscoverer');
    const s = buildSolution({ id: 'invalid-module-name', title: 'x' }, e);
    expect(s.fault).toContain('模块名为空');
    expect(s.fault).not.toContain('（');
    expect(s.evidence).toContain("Invalid module name: '' is not a Java identifier");
    expect(s.evidence).toContain('ModDirTransformerDiscoverer');
    expect(s.evidence).not.toMatch(/加载\s+时/);
    expect(s.evidence).not.toMatch(/``|\?\?|疑似|目标类/);
    const all = [s.fault, s.evidence, ...s.steps, ...(s.notes || [])].join('\n');
    expect(all).not.toMatch(/\?\?|``|疑似|目标类|当前渲染器/);
  });

  it('模块名非空时在标题里点名该名字', () => {
    const e = extractEntities([
      'Caused by: java.lang.IllegalArgumentException: Invalid module name: \'123mod\' is not a Java identifier',
      '\tat cpw.mods.securejarhandler/cpw.mods.jarhandling.impl.SimpleJarMetadata.descriptor(SimpleJarMetadata.java:13)',
      '\tat cpw.mods.securejarhandler/cpw.mods.jarhandling.impl.Jar.computeDescriptor(Jar.java:51)',
    ].join('\n'));
    expect(e.type).toBe('invalid_module_name');
    expect(e.invalidModuleName).toBe('123mod');
    const s = buildSolution({ id: 'invalid-module-name', title: 'x' }, e);
    expect(s.fault).toContain('123mod');
    expect(s.evidence).toContain("Invalid module name: '123mod'");
  });
});

describe('通用化：AbstractMethodError（模组接口版本错位）与后台线程联网噪声', () => {
  const physicsLog = [
    '[18:36:06] [main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.20.1',
    '\t- minecraft 26.3',
    '\t- physicsmod 3.2.5',
    '\t- sodium 0.9.3+mc26.3',
    '[18:36:25] [Worker-Main-1/ERROR]: Failed to fetch iPortal mod info',
    'javax.net.ssl.SSLHandshakeException: Remote host terminated the handshake',
    '\tat java.base/java.util.concurrent.ForkJoinWorkerThread.run(ForkJoinWorkerThread.java:187)',
    'Caused by: javax.net.ssl.SSLHandshakeException: Remote host terminated the handshake',
    '[18:37:08] [Render thread/ERROR]: Unreported exception thrown!',
    'java.lang.AbstractMethodError: Method net/diebuddies/compat/DummyVertexConsumerSodium.sodium$push(Lorg/lwjgl/system/MemoryStack;JILcom/mojang/renderpearl/api/vertex/VertexFormat;)V is abstract',
    '\tat knot//net.diebuddies.compat.DummyVertexConsumerSodium.sodium$push(DummyVertexConsumerSodium.java)',
    '\tat knot//net.caffeinemc.mods.sodium.client.render.immediate.model.EntityRenderer.renderCuboid(EntityRenderer.java:34)',
    '\tat knot//net.minecraft.world.entity.LivingEntity.handler$cbb000$physicsmod$onDeath(LivingEntity.java:12843)',
  ].join('\n');

  it('后台线程的 SSL 联网失败不判 net_timeout', () => {
    const e = extractEntities(physicsLog);
    expect(e.type).not.toBe('net_timeout');
  });

  it('AbstractMethodError 判 linkage，抽取方法/调用方/被调用模组', () => {
    const e = extractEntities(physicsLog);
    expect(e.type).toBe('linkage');
    expect(e.linkKind).toBe('AbstractMethodError');
    expect(e.absOwner).toBe('net.diebuddies.compat.DummyVertexConsumerSodium');
    expect(e.absMethod).toBe('sodium$push');
    expect(e.absImpliedDep).toBe('sodium');
    expect(e.hostMod).toBe('physicsmod');
    expect(e.suspectPage).toBe('nosuchmethoderror');
  });

  it('模板输出点名的模组、原文证据和可执行步骤，不写死模组名', () => {
    const s = buildSolution({ id: 'nosuchmethoderror', title: 'x' }, extractEntities(physicsLog));
    expect(s.fault).toContain('physicsmod');
    expect(s.fault).toContain('sodium');
    expect(s.evidence).toContain('java.lang.AbstractMethodError');
    expect(s.evidence).toContain('DummyVertexConsumerSodium');
    expect(s.steps.join('\n')).toContain('physicsmod');
    expect([s.fault, s.evidence, ...s.steps].join('\n')).not.toMatch(/\?\?|疑似|目标类|当前渲染器/);
  });

  it('Mixin 插件 AbstractMethodError 仍走 mixin_plugin_abstract，不被抢占', () => {
    const e = extractEntities([
      "java.lang.AbstractMethodError: Receiver class xyz.phanta.tconevo.mixin.TconEvoCompatMixinPlugin does not define or inherit an implementation of the resolved method 'abstract void onLoad(java.lang.String)' of interface org.spongepowered.asm.mixin.extensibility.IMixinConfigPlugin.",
      '\tat org.spongepowered.asm.mixin.MixinEnvironment.',
    ].join('\n'));
    expect(e.type).toBe('mixin_plugin_abstract');
  });
});

describe('通用化：env_version_mismatch 的 Fabric Fix 建议与步骤措辞', () => {
  const log = [
    '[09:37:08] [main/INFO]: Loading Minecraft 1.21.3 with Fabric Loader 0.20.1',
    '[09:37:08] [main/INFO]: Fix: add [], remove [], replace [[superflatworldnoslimes 3.7] -> add:superflatworldnoslimes 1 ([(-∞,∞)])]',
    'net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!',
    '确定了一种可能的解决方法，这样做可能会解决你的问题：',
    "\t - 将 模组 'Superflat World No Slimes' (superflatworldnoslimes) 3.7 替换为与这一模组兼容的 任意版本：",
    '\t\t - minecraft 1.21.3',
    '\t\t - java 21',
    '\t\t - collective 7.89',
    '更多信息：',
    "\t - 模组 'Superflat World No Slimes' (superflatworldnoslimes) 3.7 需要 'Minecraft' (minecraft) 的 26.1 及以上版本，但已经安装了的版本 1.21.3 不对！",
    "\t - 模组 'Superflat World No Slimes' (superflatworldnoslimes) 3.7 需要 'OpenJDK 64-Bit Server VM' (java) 的 25 及以上版本，但已经安装了的版本 21 不对！",
    "\t - 模组 'Superflat World No Slimes' (superflatworldnoslimes) 3.7 需要 模组 'Collective' (collective) 的 8.67 及以上版本，但已经安装了的版本 7.89 不对！",
    "\t - 模组 'gugle-carpet-addition' (gca) 2.12.10 需要 'Minecraft' (minecraft) 的 26.4- 及以上版本，但已经安装了的版本 1.21.3 不对！",
    '# Process exited with status: exit code: 1',
  ].join('\n');

  it('抽取 Fabric 的 replace 建议，并按模组去重', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('env_version_mismatch');
    expect(e.reqs).toHaveLength(4);
    expect(Array.isArray(e.fixReplace)).toBe(true);
    const rep = e.fixReplace.find((x) => x.id === 'superflatworldnoslimes');
    expect(rep).toBeTruthy();
    expect(rep.name).toBe('Superflat World No Slimes');
    expect(rep.envs.join(' / ')).toContain('minecraft 1.21.3');
  });

  it('步骤先点名环境版本要求，再给换模组建议，且不重复模组名', () => {
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, extractEntities(log));
    expect(s.fault).toContain('不匹配');
    expect(s.steps[0]).toContain('1.21.3');
    expect(s.steps[0]).toContain('26.1');
    expect(s.steps[1]).toContain('Java');
    expect(s.steps[1]).toContain('25');
    const joined = s.steps.join('\n');
    expect(joined).toContain('Superflat World No Slimes');
    expect(joined).not.toContain('superflatworldnoslimes、superflatworldnoslimes');
    expect(joined).not.toContain('任意版本');
    expect(s.evidence).toContain("需要 模组 'Minecraft' (minecraft) 的 26.1 及以上版本");
  });
});

describe('通用化：进程退出码 143/130（SIGTERM/SIGINT）与长日志压缩', () => {
  it('exit status: 143 且无崩溃证据时判 process_exit，结论是被主动结束而非崩溃', () => {
    const log = [
      '[17:29:35] [main/INFO]: ModLauncher running: args [--username, {MINECRAFT_USERNAME}]',
      '[17:29:50] [main/WARN]: ModernFix stability level is set to BETA',
      '[17:34:45] [Render thread/INFO]: [FANCYMENU] ScreenCustomizationLayer registered: title_screen',
      '[17:35:28] [Render thread/INFO]: [FANCYMENU] ScreenCustomizationLayer registered: options_screen',
      '# Process exited with status: exit status: 143',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    expect(e.exitCodeRaw).toBe('143');
    expect(e.exitCode).toBe(143);
    const s = buildSolution({ id: 'process-exit', title: 'x' }, e);
    expect(s.fault).toContain('143');
    expect(s.fault).toContain('SIGTERM');
    expect(s.fault).toContain('没有崩溃');
    expect(s.evidence).toContain('143');
    expect(s.steps.length).toBeGreaterThanOrEqual(3);
    expect([s.fault, s.evidence, ...s.steps].join('\n')).not.toMatch(/\?\?|疑似|目标类/);
  });

  it('后台线程/可选集成的噪声异常不会挡住 process_exit', () => {
    const log = [
      '[17:29:50] [main/WARN]: ModernFix stability level is set to BETA',
      'java.net.SocketException: 没有那个文件或目录',
      'com.thevortex.allthetweaks.shadow.jdrpc.error.ConnectionException: Not connected',
      '[17:34:45] [Render thread/INFO]: [FANCYMENU] ScreenCustomizationLayer registered: title_screen',
      '# Process exited with status: exit status: 143',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    expect(e.exitCode).toBe(143);
  });

  it('FCL OpenJDK exited with code 143/130 无崩溃证据时同样按主动结束处理，不报崩溃', () => {
    for (const code of [130, 143]) {
      const log = [
        '[17:29:35] [main/INFO]: ModLauncher running',
        '[17:34:45] [Render thread/INFO]: Sound engine started',
        `OpenJDK exited with code : ${code}`,
      ].join('\n');
      const e = extractEntities(log);
      expect(e.type).toBe('process_exit');
      expect(e.exitCodeRaw).toBe(String(code));
      const s = buildSolution({ id: 'process-exit', title: 'x' }, e);
      expect(s.fault).toContain(String(code));
      expect(s.fault).toContain('没有崩溃');
      expect(s.steps.join('\n')).not.toMatch(/\?\?|疑似/);
    }
  });

  it('exit code: 1 仍按普通退出处理（不是 143/130 分支）', () => {
    const log = [
      '[17:29:35] [main/INFO]: ModLauncher running',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    expect(e.exitCode).toBe(1);
    const s = buildSolution({ id: 'process-exit', title: 'x' }, e);
    expect(s.fault).not.toContain('SIGTERM');
  });

  it('condenseLog 在长日志里保留退出码行', () => {
    const lines = [];
    for (let i = 0; i < 8000; i += 1) lines.push(`[17:${String(i % 60).padStart(2, '0')}:00] [Worker-${i % 8}/INFO]: line ${i}`);
    lines.push('# Process exited with status: exit status: 143');
    for (let i = 0; i < 8000; i += 1) lines.push(`[18:${String(i % 60).padStart(2, '0')}:00] [Render thread/INFO]: tail ${i}`);
    const out = condenseLog(lines.join('\n'), 50000);
    expect(out).toContain('Process exited with status: exit status: 143');
  });
});

describe('通用化：JVM C2 编译器崩溃', () => {
  const log = [
    '[14:56:54] [Render thread/INFO]: [Shaders] File: 23 = /shaders/lib/materials/materialHandling/shadowEntityLightMaterials.glsl',
    '#',
    '# A fatal error has been detected by the Java Runtime Environment:',
    '#',
    '#  SIGSEGV (0xb) at pc=0x0000006fd8fa91a0, pid=13803, tid=20019',
    '#',
    '# JRE version: OpenJDK Runtime Environment (17.0.10) (build 17.0.10-internal+0-adhoc.runner.openjdk)',
    '# Java VM: OpenJDK 64-Bit Server VM (17.0.10-internal+0-adhoc.runner.openjdk, mixed mode, tiered, compressed oops, g1 gc, linux-aarch64)',
    '# Problematic frame:',
    '# V  [libjvm.so+0x9611a0]',
    '#',
    '# An error report file with more information is saved as:',
    '# /storage/emulated/0/FCL/.minecraft/versions/1.18-OptiFine/hs_err_pid13803.log',
    'OpenJDK exited with code : 6',
    '---------------  S U M M A R Y ------------',
    'Host: AArch64 Processor rev 2 (aarch64), 8 cores, 7G, Linux',
    'Time: Sun Dec  6 14:57:36 2026 CST elapsed time: 533.437360 seconds (0d 0h 8m 53s)',
    '---------------  T H R E A D  ---------------',
    'Current thread (0x0000006ff00d0000):  JavaThread "C2 CompilerThread0" daemon [_thread_in_native, id=20019, stack(0x0000006fdf5e9000,0x0000006fdf7e7cc0)]',
    'Current CompileTask:',
    'C2: 533439 28977       4       din::a (538 bytes)',
  ].join('\n');

  it('C2 CompilerThread 崩溃判 native_crash 并抽取任务/时长/JRE 版本', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.jitCompiler).toBe('C2');
    expect(e.compileTask).toBe('din::a');
    expect(e.signal).toBe('SIGSEGV');
    expect(e.hsElapsed).toBe('0d 0h 8m 53s');
    expect(e.hsJre).toContain('17.0.10');
    expect(e.hsErrPath).toContain('hs_err_pid13803.log');
  });

  it('模板输出原文证据与可执行步骤，编译任务不足时不武断排除模组', () => {
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'x' }, extractEntities(log));
    expect(s.fault).toContain('C2');
    expect(s.evidence).toContain('SIGSEGV');
    expect(s.evidence).toContain('C2 CompilerThread');
    expect(s.evidence).toContain('din::a');
    expect(s.evidence).toContain('17.0.10');
    expect(s.evidence).toContain('hs_err_pid13803.log');
    expect(s.steps.join('\n')).not.toContain('TieredStopAtLevel=1');
    expect(s.steps.join('\n')).toContain('不能只凭 CompilerThread');
    expect(s.steps.join('\n')).toContain('JIT');
    expect(s.notes.join('\n')).toContain('8 分钟');
    expect([s.fault, s.evidence, ...s.steps].join('\n')).not.toMatch(/\?\?|疑似|目标类/);
  });
});

describe('通用化：启动前要求检查拦截（launch_requirement）', () => {
  const log = [
    '[02:40:25] [Lightspeed-Reload-5/INFO]: detectedLauncher: ForgeDevEnv',
    '[02:40:25] [Lightspeed-Reload-5/INFO]: messageContent: NeedsMoreMemory',
    '[02:40:25] [Lightspeed-Reload-5/INFO]: messageTitle: More allocated RAM required',
    '[02:40:25] [Lightspeed-Reload-5/INFO]: messageBody: Whoops! This pack requires at least 4GB but you appear to be allocating 2.3GB of RAM.',
    '[02:40:25] [Lightspeed-Reload-5/INFO]: guideURL: https://zlepper.github.io/itlt/guide?launcher=ForgeDevEnv&reason=NeedsMoreMemory&type=Needs&desire=More&subject=Memory',
    '[02:40:26] [Lightspeed-Reload-5/INFO]: [dk.zlepper.itlt.client.helpers.ClientUtils:startUIProcess:412]: java.io.IOException: Cannot run program "/data/data/com.tungsten.fcl/app_runtime/java/jre17/bin/java": error=13, Permission denied',
    '[02:40:26] [Lightspeed-Reload-5/INFO]: [java.lang.Throwable:printStackTrace:-1]: Caused by: java.io.IOException: error=13, Permission denied',
    "[02:40:26] [Lightspeed-Reload-5/FATAL]: Can't launch the game as a requirement isn't met. ",
    '[02:40:26] [Lightspeed-Reload-5/FATAL]: The unmet requirement is: "NeedsMoreMemory".',
    '[02:40:26] [Lightspeed-Reload-5/ERROR]: Requirement details: Whoops! This pack requires at least 4GB but you appear to be allocating 2.3GB of RAM.',
    'OpenJDK exited with code : 1',
  ].join('\n');

  it('抽取 unmet requirement、需求 GB 与当前 GB，且不被 Permission denied 抢走', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('launch_requirement');
    expect(e.reqName).toBe('NeedsMoreMemory');
    expect(e.reqNeedGB).toBe(4);
    expect(e.reqHaveGB).toBe(2.3);
    expect(e.reqLauncher).toBe('ForgeDevEnv');
  });

  it('模板点名当前/要求内存并给出可执行步骤', () => {
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, extractEntities(log));
    expect(s.fault).toContain('内存');
    expect(s.fault).toContain('4G');
    expect(s.fault).toContain('2.3G');
    expect(s.evidence).toContain('The unmet requirement is: "NeedsMoreMemory"');
    expect(s.evidence).toContain('at least 4GB');
    expect(s.steps.join('\n')).toContain('2.3G');
    expect(s.steps.join('\n')).toContain('至少 4G');
    expect(s.steps.join('\n')).not.toContain('6G');
    expect([s.fault, s.evidence, ...s.steps].join('\n')).not.toMatch(/\?\?|疑似|目标类/);
  });

  it('非内存类的 requirement 走通用分支，不写死内存步骤', () => {
    const other = [
      "[02:40:26] [main/FATAL]: Can't launch the game as a requirement isn't met. ",
      '[02:40:26] [main/FATAL]: The unmet requirement is: "SomeOtherRequirement".',
      '[02:40:26] [main/ERROR]: Requirement details: see guide.',
    ].join('\n');
    const e = extractEntities(other);
    expect(e.type).toBe('launch_requirement');
    expect(e.reqName).toBe('SomeOtherRequirement');
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, e);
    expect(s.fault).toContain('SomeOtherRequirement');
    expect(s.steps.join('\n')).not.toContain('2.3G');
  });

  it('没有 requirement 拦截时 Permission denied 仍判 access_disk', () => {
    const onlyAd = [
      'java.io.IOException: Cannot run program "/data/data/com.tungsten.fcl/app_runtime/java/jre17/bin/java": error=13, Permission denied',
      'OpenJDK exited with code : 1',
    ].join('\n');
    expect(extractEntities(onlyAd).type).toBe('access_disk');
  });
});

describe('通用化：NeoForge 模组版本区间不兼容（mod_incompatible）', () => {
  const log = [
    '---- Minecraft Crash Report ----',
    'Description: Mod loading failures have occurred; consult the issue messages for more details',
    'net.neoforged.neoforge.logging.CrashReportExtender$ModLoadingCrashException: Mod loading has failed',
    '',
    '-- Mod loading issue for: reeses_sodium_options --',
    'Details:',
    '\tMod file: /D:/.minecraft/mod/k1ngang0rr0ts-sodium-options-neoforge-2.2.4mc1.21.1-k1ng.1.jar',
    '\tFailure message: Mod reeses_sodium_options is incompatible with sodiumoptionsapi 0 or above, and below 1.1.0',
    '\t\tCurrently, sodiumoptionsapi is 1.0.10',
    '\t\tThe reason is: No reason provided',
  ].join('\n');

  it('版本区间不兼容判 mod_incompatible，证据保留原文区间与当前版本', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('mod_incompatible');
    expect(e.modId).toBe('reeses_sodium_options');
    expect(e.otherMod).toBe('sodiumoptionsapi');
    expect(e.otherVersion).toBe('1.0.10');
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, e);
    expect(s.fault).toContain('版本不兼容');
    expect(s.evidence).toContain('and below 1.1.0');
    expect(s.evidence).toContain('1.0.10');
    // 版本区间类不能笼统说成“渲染模组互相排斥”
    expect(s.steps.join('\n')).not.toContain('渲染模组互相排斥');
    expect(s.steps.join('\n')).toContain('sodiumoptionsapi');
    // notes 不写死具体样本原文
    expect(s.notes.join('\n')).not.toContain('Invalid rotation 5.0');
    expect([s.fault, s.evidence, ...s.steps].join('\n')).not.toMatch(/\?\?|疑似|目标类/);
  });
});

describe('通用化：缺前置 + Minecraft 版本区间不匹配同时出现', () => {
  const log = [
    '[22:35:17] [main/INFO]: Loading Minecraft 1.21.1 with Fabric Loader 0.20.1',
    " - 模组 'Animation Director' (animationframework) 1.3.1-port.1 需要 'Minecraft' (minecraft) 的 从 1.20.1（含）到 1.21-（不含）的任意版本，但已经安装了的版本 1.21.1 不对！",
    " - 模组 'Animation Director' (animationframework) 1.3.1-port.1 需要 geckolib 的 4.8.4 及以上版本，但没有安装它！",
    " - 模组 'NeedsOfNature' (needsofnature) 1.3.1-port.1 需要 'Minecraft' (minecraft) 的 从 1.20.1（含）到 1.21-（不含）的任意版本，但已经安装了的版本 1.21.1 不对！",
    'OpenJDK exited with code : 1',
  ].join('\n');

  it('fault 同时点出缺前置与 Minecraft 版本不匹配，步骤同时覆盖两者且语句完整', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('缺少前置模组');
    expect(s.fault).toContain('Animation Director');
    expect(s.fault).toContain('NeedsOfNature');
    expect(s.fault).toContain('Minecraft');
    expect(s.evidence).toContain('geckolib');
    expect(s.evidence).toContain('1.21.1');
    const steps = s.steps.join('\n');
    expect(steps).toContain('geckolib');
    expect(steps).toContain('Animation Director');
    expect(steps).toContain('NeedsOfNature');
    // “的任意版本”不能被替换成“的任意”
    expect(steps).not.toMatch(/的任意\s*再用/);
    expect(steps).toContain('的任意版本');
    expect([s.fault, s.evidence, ...s.steps].join('\n')).not.toMatch(/\?\?|疑似|目标类/);
  });
});

describe('通用化：libinstrument 崩溃栈里带模组帧', () => {
  const log = [
    'Command Line: java -Xmx4096m -javaagent:/data/app/fcl/plugins/DemoPatcher.jar ...',
    'Current thread (0x01):  JavaThread "main" [_thread_in_native]',
    'Problematic frame:',
    '# C  [libinstrument.so+0x7318]',
    'Native frames: (J=compiled Java code, j=interpreted, Vv=VM code, C=native code)',
    'C  [libinstrument.so+0x7318]',
    'j  sun.instrument.InstrumentationImpl.appendToBootstrapClassLoaderSearch(Ljava/util/jar/JarFile;)V+10 java.instrument@**.**.**.**-internal',
    'j  example.pkg.ClassLoaderInjector.injectBootstrap()V+117 samplemod@2.3.4',
    'j  cpw.mods.modlauncher.Launcher.run([Ljava/lang/String;)V+14 cpw.mods.modlauncher@10.0.9',
  ].join('\n');

  it('从栈帧动态提取模组和插桩接口，不再说“不是模组问题”', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.agentCrash).toBe(true);
    expect(e.agentCaller && e.agentCaller.id).toBe('samplemod');
    expect(e.agentCaller.ver).toBe('2.3.4');
    expect(e.agentApi).toBe('appendToBootstrapClassLoaderSearch');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.fault).toContain('samplemod');
    expect(s.fault).toContain('libinstrument.so');
    expect(s.evidence).toContain('samplemod@2.3.4');
    expect(s.evidence).toContain('ClassLoaderInjector.injectBootstrap');
    expect(s.evidence).toContain('appendToBootstrapClassLoaderSearch');
    expect(s.steps.join('\n')).toContain('samplemod');
    expect(s.steps.join('\n')).not.toContain('不是模组');
    expect(s.steps.join('\n')).toContain('DemoPatcher.jar');
  });
});

describe('通用化：Quilt Loader 依赖版本不满足（wrong versions）', () => {
  const log = [
    'Loading Minecraft 26.2 with Quilt Loader 0.30.2',
    'Quilt Loader Version: 0.30.2',
    '2 mods requires any version of fabric-api, which is missing!',
    'The Twilight Forest requires version [0.20.1, ∞) of fabricloader, but only wrong versions are present:',
    '- version 0.19.5 provided by Quilt Loader',
  ].join('\n');

  it('抽出实际版本和提供者，两处依赖都进证据', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    const fl = e.deps.find((d) => d.id === 'fabricloader');
    expect(fl.range).toBe('[0.20.1, ∞)');
    expect(fl.wrong).toEqual([{ version: '0.19.5', provider: 'Quilt Loader' }]);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('Quilt Loader');
    expect(s.fault).toContain('版本不满足');
    expect(s.evidence).toContain('fabric-api');
    expect(s.evidence).toContain('0.19.5（Quilt Loader 提供）');
    const step = s.steps.join('\n');
    expect(step).toContain('fabric-api');
    expect(step).toMatch(/fabricloader[^\n]*Quilt Loader[^\n]*版本/);
    expect(step).not.toMatch(/\?\?|疑似|目标类/);
  });
});

describe('通用化：NeoForge 整合包被 Quilt Loader 启动', () => {
  const log = [
    'Loading Minecraft 1.21.1 with Quilt Loader 0.26.0',
    'Quilt Loader Version: 0.26.0',
    'a-neoforge-mod-1.0.0.jar | a_neoforge_mod | 1.0.0 | NEO_FORGED',
    'b-neoforge-mod-1.0.0.jar | b_neoforge_mod | 1.0.0 | NEO_FORGED',
    'c-neoforge-mod-1.0.0.jar | c_neoforge_mod | 1.0.0 | NEO_FORGED',
    'd-neoforge-mod-1.0.0.jar | creativecore | 2.13.37 | NEO_FORGED',
    'e-neoforge-mod-1.0.0.jar | e_neoforge_mod | 1.0.0 | NEO_FORGED',
    'f-neoforge-mod-1.0.0.jar | f_neoforge_mod | 1.0.0 | NEO_FORGED',
    'g-quilt-mod-1.0.0.jar | g_quilt_mod | 1.0.0 | QUILT',
    '2 mods requires any version of creativecore, which is missing!',
  ].join('\n');

  it('按 Mods 表识别加载器用错，并指出已在表里的前置', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.quiltWrongLoader).toMatchObject({ loader: 'NeoForge', neoCount: 6, forgeCount: 0, quiltCount: 1 });
    expect(e.quiltWrongLoader.present).toContain('creativecore');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('用错了加载器');
    expect(s.fault).toContain('NeoForge');
    expect(s.evidence).toContain('6 个 NEO_FORGED');
    expect(s.evidence).toContain('1 个 QUILT');
    const step = s.steps.join('\n');
    expect(step).toContain('NeoForge');
    expect(step).toContain('creativecore');
  });
});

describe('通用化：hs_err Java 帧按帧类型和指令说明', () => {
  const log = [
    '# A fatal error has been detected by the Java Runtime Environment:',
    '#  EXCEPTION_ACCESS_VIOLATION (0xc0000005) at pc=0x00000262af89afb8, pid=4232, tid=10304',
    '# JRE version: OpenJDK Runtime Environment Microsoft-16142590 (21.0.1+2) (build 21.0.1+2-LTS)',
    '# Java VM: OpenJDK 64-Bit Server VM Microsoft-16142590 (21.0.1+2-LTS, mixed mode, tiered, compressed oops, compressed class ptrs, g1 gc, windows-amd64)',
    '# Problematic frame:',
    '# j  com.google.common.collect.Maps$TransformedEntriesMap.entryIterator()Ljava/util/Iterator;+9 com.google.common@31.1-jre',
    'Native frames: (J=compiled Java code, j=interpreted, Vv=VM code, C=native code)',
    'C  0x00000262af89afb8  (no source info available)',
    'The last pc belongs to invokeinterface (printed below).',
    'Time: Mon Dec 7 20:39:43 2026  Windows 10 , 64 bit Build 19041 elapsed time: 1010.338844 seconds (0d 0h 16m 50s)',
    'Current thread (0x00000262a4b42950):  JavaThread "Render thread" [_thread_in_Java, id=10304, stack(0x0,0x0)]',
  ].join('\n');

  it('notes 说明解释执行帧、Native frames 无调用栈与最后指令', () => {
    const e = extractEntities(log);
    expect(e.javaFrameKind).toBe('j');
    expect(e.javaFrameMod).toBe('com.google.common@31.1-jre');
    expect(e.lastPcInvoke).toBe('invokeinterface');
    expect(e.hsNativeOnlyBare).toBe(true);
    expect(e.hsHasJavaFrames).toBe(false);
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'x' }, e);
    expect(s.fault).toContain('解释执行 Java 帧');
    expect(s.evidence).toContain('invokeinterface');
    const notes = s.notes.join('\n');
    expect(notes).toContain('解释执行的 Java 帧');
    expect(notes).toContain('invokeinterface');
    expect(notes).toContain('Native frames');
    expect(notes).toContain('具体模组');
    expect(notes).not.toContain('这个帧所属类或库的模组');
    expect(notes).not.toContain('??');
  });
});

describe('通用化：Ticking entity 的 NoSuchMethodError 点名调用方与目标模组', () => {
  const log = [
    'java.lang.NoSuchMethodError: earlier.noise.Noise.run()V',
    'Description: Ticking entity',
    '-- Entity being ticked --',
    '\tEntity Type: modemob:maid (com.example.modemob.MaidEntity)',
    "\tEntity's Exact location: 216.03, 165.00, -4869.57",
    "java.lang.NoSuchMethodError: 'java.lang.Object com.example.goety.Util.getStats(net.minecraft.world.entity.LivingEntity)'",
    '\tat TRANSFORMER/caller_mod@**.**.**.**-forge+mc1.20.1/com.modrinth.theseus.LauncherHelper.wrap(LauncherHelper.java:1) ~[launcher.jar%2350!/:1.0]',
    '\tat TRANSFORMER/caller_mod@**.**.**.**-forge+mc1.20.1/com.example.goetyaddon.Provider.getSpellStats(Provider.java:475) ~[caller-mod.jar%23558!/:**.**.**.**-forge+mc1.20.1]',
    '\tcaller-mod.jar | Caller Mod | caller_mod | 1.0.0 | DONE | Manifest: x',
    '\tgoety-2.5.35.1.jar | Goety | goety | 2.5.35.1 | DONE | Manifest: x',
  ].join('\n');

  it('抽取调用方/目标类并生成同时覆盖两边的步骤', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_entity');
    expect(e.tickLinkError).toMatchObject({
      type: 'NoSuchMethodError',
      callerClass: 'com.example.goetyaddon.Provider',
      callerMethod: 'getSpellStats',
      callerId: 'caller_mod',
      callerJar: 'caller-mod.jar',
      callerName: 'Caller Mod',
      targetClass: 'com.example.goety.Util',
      targetMember: 'getStats',
      targetId: 'goety',
      targetName: 'Goety',
      targetJar: 'goety-2.5.35.1.jar',
    });
    expect(e.tickMod).toBe('caller_mod');
    expect(e.tickClass).toBe('com.example.goetyaddon.Provider');
    const s = buildSolution({ id: 'ticking-entity', title: 'x' }, e);
    expect(s.fault).toContain('NoSuchMethodError');
    expect(s.fault).toContain('com.example.goety.Util.getStats');
    expect(s.fault).toContain('Caller Mod');
    expect(s.fault).toContain('Goety');
    expect(s.evidence).toContain('caller-mod.jar');
    expect(s.evidence).toContain('goety-2.5.35.1.jar');
    const step = s.steps.join('\n');
    expect(step).toContain('Caller Mod');
    expect(step).toContain('Goety');
    expect(step).not.toMatch(/\?\?|疑似|目标类/);
  });
});

describe('通用化：三个 Suspected Mod 时按根因和真正抛出模组描述，不臆造调用关系', () => {
  const log = [
    '---- Minecraft Crash Report ----',
    'Description: Rendering overlay',
    '',
    'java.lang.ExceptionInInitializerError: null',
    '\tat net.minecraft.client.renderer.Sheets.handler$abc$gamma_mod_create(Sheets.java:10) ~[client.jar:?]',
    'Caused by: java.lang.IllegalStateException: Registry is already frozen',
    '\tat net.minecraftforge.registries.NamespacedWrapper.freeze(NamespacedWrapper.java:12)',
    '\tat com.example.gamma.ItemModule.init(ItemModule.java:35) ~[gamma.jar:1.0]',
    '-- Head --',
    'Thread: Render thread',
    'Suspected Mods: ',
    '\tAlpha Trigger (alpha_trigger), Version: 1.0',
    '\t\tMixin class: com.example.alpha.MixinFactories',
    '\t\tTarget: net.minecraft.client.renderer.blockentity.BlockEntityRenderers',
    '\t\tat TRANSFORMER/alpha_trigger@1.0/com.example.alpha.Trigger.run(Trigger.java:5)',
    '',
    '\tBeta API (beta_api), Version: 2.0',
    '\t\tat TRANSFORMER/beta_api@2.0/com.example.beta.Registry.get(Registry.java:8)',
    '',
    '\tGamma Mod (gamma_mod), Version: 3.0',
    '\t\tMixin class: com.example.gamma.SheetsMixin',
    '\t\tTarget: net.minecraft.client.renderer.Sheets',
    '\t\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.client.renderer.Sheets.handler$abc$gamma_mod_create(Sheets.java:10)',
    'Stacktrace:',
    '\tat net.minecraft.client.renderer.Sheets.handler$abc$gamma_mod_create(Sheets.java:10) ~[client.jar:?]',
    '\tat com.example.gamma.ItemModule.init(ItemModule.java:35) ~[gamma.jar:1.0]',
  ].join('\n');

  it('不把第一个 Suspected Mod 当成被调用方，并按根因取对应 Mixin', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('suspected_mod');
    expect(e.multiSuspected).toBe(true);
    expect(e.suspectMods).toHaveLength(3);
    expect(e.frameMod).toBe('gamma_mod');
    expect(e.frameModCallee).toBe('');
    expect(e.rootCauseType).toBe('IllegalStateException');
    expect(e.rootCauseMsg).toBe('Registry is already frozen');
    expect(e.mixinClass).toBe('com.example.gamma.SheetsMixin');
    expect(e.targetClass).toBe('net.minecraft.client.renderer.Sheets');
    const s = buildSolution({ id: 'exceptionininitializererror', title: 'x' }, e);
    expect(s.fault).toContain('gamma_mod');
    expect(s.fault).toContain('ExceptionInInitializerError');
    expect(s.fault).toContain('Registry is already frozen');
    expect(s.fault).not.toContain('调用');
    expect(s.evidence).toContain('alpha_trigger');
    expect(s.evidence).toContain('beta_api');
    expect(s.evidence).toContain('gamma_mod');
    expect(s.evidence).toContain('Caused by: java.lang.IllegalStateException: Registry is already frozen');
    expect(s.evidence).toContain('com.example.gamma.SheetsMixin');
    expect(s.evidence).not.toContain('调用了');
    expect(s.steps[0]).toContain('gamma_mod');
  });
});

describe('通用化：minecraft 报 [MISSING] 且找不到游戏本体类时指出客户端 jar 未加载', () => {
  const log = [
    '[main/INFO]: Found mod file "org.sinytra.connector-2.0.0-beta.17+1.21.1-mod.jar" [locator: connector]',
    '[main/INFO]: Sinytra Connector 2.0.0-beta.17+1.21.1 (connector)',
    '[main/ERROR]: Missing or unsupported mandatory dependencies:',
    "Mod ID: 'minecraft', Requested by: 'alpha_mod', Expected range: '[1.21.1,1.21.1]', Actual version: '[MISSING]'",
    "Mod ID: 'minecraft', Requested by: 'beta_mod', Expected range: '[1.21.1,1.22)', Actual version: '[MISSING]'",
    '[main/ERROR]: Skipping early mod setup due to previous error',
    '[main/WARN]: Error loading class: net/minecraft/world/level/block/entity/BlockEntityType (java.lang.ClassNotFoundException: net.minecraft.world.level.block.entity.BlockEntityType)',
    'Caused by: java.lang.NoClassDefFoundError: net/minecraft/client/gui/screens/LoadingOverlay',
    'OpenJDK exited with code : 1',
  ].join('\n');

  it('优先指出 Minecraft 本体没加载，而不是 Connector 问题', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('game_jar_missing');
    expect(e.depLoaderMissing).toBeTruthy();
    expect(e.depGameJarMissing).toBeTruthy();
    expect(e.depGameJarMissing.className).toBe('net.minecraft.client.gui.screens.LoadingOverlay');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('Minecraft 游戏本体');
    expect(s.fault).not.toContain('Connector');
    expect(s.evidence).toContain('net.minecraft.client.gui.screens.LoadingOverlay');
    expect(s.steps.join('\n')).toContain('重新下载游戏本体');
    expect(s.steps.join('\n')).not.toContain('一次装齐');
    expect([s.evidence, ...s.notes].join('\n')).not.toContain('classpath');
  });
});

describe('通用化：旧版 FCL 同时报 Cacio 缺类与 libSDL3 缺失时以真实致命错误为准', () => {
  const log = [
    'FCL Version Code: 1327',
    'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
    '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:52)',
    'Description: Loading library SDL',
    'java.lang.UnsatisfiedLinkError: Failed to locate library: libSDL3.so',
    '\tat org.lwjgl.system.Library.loadNative(Library.java:362)',
    'Caused by: java.lang.ExceptionInInitializerError: Exception java.lang.UnsatisfiedLinkError: Failed to locate library: libSDL3.so',
    'java.lang.NoClassDefFoundError: Could not initialize class org.lwjgl.sdl.SDL',
    '\tSDL Platform: ~~ERROR~~ NoClassDefFoundError: Could not initialize class org.lwjgl.sdl.SDL',
  ].join('\n');

  it('指出找不到 libSDL3.so，不编造 SDLPlatform 的 ClassNotFoundException', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('old_lwjgl_sdl');
    expect(e.missingLib).toBe('libSDL3.so');
    expect(e.sdlUnsatisfied).toBe(true);
    const s = buildSolution({ id: 'no-class-def-sdl-lwjgl', title: 'x' }, e);
    expect(s.fault).toContain('libSDL3.so');
    expect(s.evidence).toContain('UnsatisfiedLinkError: Failed to locate library: libSDL3.so');
    expect(s.evidence).not.toContain('ClassNotFoundException');
    expect(s.steps[0]).toContain('FCL');
  });
});

describe('通用化：Mixin Invalid descriptor 的步骤写出实际注入类，不留“目标模组”占位', () => {
  const log = [
    '[modloading-worker-0/FATAL]: Mixin apply failed alpha.render.mixins.json:LevelRendererMixin -> net.minecraft.client.renderer.LevelRenderer: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException Invalid descriptor',
    'org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor on alpha.render.mixins.json:LevelRendererMixin->@Inject::alpha$evenPoseStack(Lnet/minecraft/client/Camera;)V',
  ].join('\n');

  it('步骤点明 LevelRenderer，不出现“目标模组”', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('alpha');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.steps[0]).toContain('LevelRendererMixin');
    expect(s.steps[0]).toContain('方法签名对不上');
    expect(s.steps.join('\n')).toContain('LevelRenderer');
    expect(s.steps.join('\n')).not.toContain('目标模组');
    expect(s.steps.join('\n')).not.toContain('目标类');
  });
});

describe('通用化：独立测试集暴露的通用规则回归', () => {
  it('Android libc.so.6 ndlerror 自己崩溃时不因 Description: Initializing game 让位，并映射到 libc 页面', () => {
    const log = [
      'FCL Version Code: 1351',
      'Android SDK: 31',
      'java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
      'Description: Initializing game',
      'Game crashed! Crash report saved to: /x/crash',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_lib');
    expect(e.libName).toBe('libc.so.6');
    expect(e.suspectPage).toBe('native-link-libc-so');
  });

  it('Cacio 的类缺失只是启动警告，SDL 后端缺类不凭 FCL 版本断言本地库损坏', () => {
    const log = [
      'FCL Version Code: 1315',
      'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
      '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:52)',
      '[13:22:05] [main/WARN]: Failed to get system info for SDL Platform',
      'java.lang.NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform',
      'Caused by: java.lang.ClassNotFoundException: org.lwjgl.sdl.SDLPlatform',
      'Description: Loading library SDL',
      'java.lang.NoClassDefFoundError: org/lwjgl/sdl/SDL',
      'Caused by: java.lang.ClassNotFoundException: org.lwjgl.sdl.SDL',
      'OpenJDK exited with code : -3',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('old_lwjgl_sdl');
    expect(e.suspectPage).toBeUndefined();
    const sdlSolution = buildSolution({}, e);
    expect(sdlSolution.fault).not.toContain('太旧');
    expect(sdlSolution.evidence).not.toContain('根本没有');
    expect(sdlSolution.evidence).toContain('不能单独区分');

    const nativeLog = log.replace('Description: Loading library SDL', '---- Minecraft Crash Report ----\nDescription: Loading library SDL\njava.lang.UnsatisfiedLinkError: Failed to locate library: libSDL3.so');
    expect(extractEntities(nativeLog).suspectPage).toBe('native-link-libsdl3-so');
  });

  it('已加载转换器不单独证明原版缺类由它导致', () => {
    const log = [
      'Launching AngelicaTweaker',
      'Caused by: java.lang.ClassNotFoundException: net.minecraft.client.gui.inventory.GuiInventory',
      '\tat cofh.asm.CoFHAccessTransformer.transform(CoFHAccessTransformer.java:1)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({}, e);
    expect(s.fault).not.toContain('AngelicaTweaker 改写');
    expect(s.evidence).toContain('不能单独证明');
    expect(s.steps.join(' ')).toContain('单项对照测试');
    expect(s.notes.join(' ')).not.toContain('不是客户端文件坏了');
  });

  it('资源数据 MalformedJson 不抢明确的 shader 链接失败', () => {
    const log = [
      "[04:23:30] [Worker-ResourceReload-5/ERROR]: Couldn't parse data file eos:attachments/sight_eos_rs02 from eos:recipes/attachments/sight_eos_rs02.json: com.google.gson.JsonParseException: com.google.gson.stream.MalformedJsonException: Use JsonReader.setLenient(true)",
      'Caused by: com.google.gson.stream.MalformedJsonException: Use JsonReader.setLenient(true) to accept malformed JSON',
      'Caused by: java.lang.RuntimeException: Link error: Error: shader version mismatch',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shader');
    expect(e.shaderLink).toBe('Error: shader version mismatch');
  });

  it('资源数据 JSON 警告不抢后面的 shader 链接崩溃，并清掉旧的 suspectPage', () => {
    const log = [
      "[15:00:00] [Worker-ResourceReload-0/WARN]: Couldn't parse data file eos:attachments/sight_eos_rs02 from eos:recipes/attachments/sight_eos_rs02.json: com.google.gson.JsonSyntaxException: Expected an int but was 931.5",
      "[15:00:00] [main/WARN]: Parsing error loading recipe parcool:parcool_guide: com.google.gson.JsonSyntaxException: Unknown item 'patchouli:guide_book'",
      '[15:00:00] [main/WARN]: Failed to parse data from network for GUN_DATA',
      '[16:00:00] [Render thread/ERROR]: Unreported exception thrown!',
      'java.lang.ExceptionInInitializerError: null',
      'Caused by: java.lang.RuntimeException: Link error: Error: shader version mismatch',
      '\tat TRANSFORMER/asyncparticles@1.0.0/demo.Shader.<clinit>(Shader.java:1)',
      'Description: Unexpected error',
      'Suspected Mods: AsyncParticles (asyncparticles)',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shader');
    expect(e.shaderLink).toContain('shader version mismatch');
    expect(e.suspectPage).toBeUndefined();
    const s = buildSolution({ id: 'shader-compile-failed', title: 'x' }, e);
    expect(s.fault).toContain('GLSL');
    expect(s.evidence).toContain('shader version mismatch');
  });

  it('原生库 dlopen 缺系统库时点名 libpthread.so.0 并保留原文证据', () => {
    const log = [
      'Android SDK: 33',
      'FCL Version Code: 1351',
      '[23:48:37] [Lightspeed-Startup-2/FATAL]: Distant Horizons had the following error: [Distant Horizons critical setup error: One or more libraries are either in-accessible, corrupted, or overwritten by another mod. Error: [/data/data/com.tungsten.fcl/cache/fclauncher/libzstd-jni_dh-1.6.0-123.so: dlopen failed: library "libpthread.so.0" not found: needed by /data/data/com.tungsten.fcl/cache/fclauncher/libzstd-jni_dh-1.6.0-123.so]]',
      'java.lang.UnsatisfiedLinkError: /data/data/com.tungsten.fcl/cache/fclauncher/libzstd-jni_dh-1.6.0-123.so: dlopen failed: library "libpthread.so.0" not found: needed by /data/data/com.tungsten.fcl/cache/fclauncher/libzstd-jni_dh-1.6.0-123.so',
      'Description: Distant Horizons critical setup error',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_lib');
    expect(e.libMissing).toBe('libpthread.so.0');
    const s = buildSolution({ id: 'unsatisfied-link-error', title: 'x' }, e);
    expect(s.fault).toContain('libpthread.so.0');
    expect(s.evidence).toContain('dlopen failed: library "libpthread.so.0" not found');
    expect(s.steps.join('\n')).toContain('libpthread.so.0');
    expect(s.notes.join('\n')).toContain('libpthread.so.0');
  });

  it('Fabric 单条 HARD_DEP 但中文明确说已装版本不对时判版本不符而不是缺前置', () => {
    const log = [
      '[21:52:25] [main/INFO]: Loading Minecraft 1.21.1 with Fabric Loader 0.20.1',
      '[21:52:25] [main/WARN]: Mod resolution failed',
      '[21:52:25] [main/INFO]: Immediate reason: [HARD_DEP_NO_CANDIDATE reeses-sodium-options 2.2.9+mc1.21.1 {depends sodium @ [=0.8.15+mc1.21.1]}, ROOT_FORCELOAD_SINGLE reeses-sodium-options 2.2.9+mc1.21.1]',
      '[21:52:25] [main/INFO]: Reason: [HARD_DEP reeses-sodium-options 2.2.9+mc1.21.1 {depends sodium @ [=0.8.15+mc1.21.1]}]',
      '[21:52:25] [main/INFO]: Fix: add [], remove [], replace [[sodium 0.8.13+mc1.21.1] -> add:sodium 0.8.15+mc1.21.1 ([[0.8.15+mc1.21.1,0.8.15+mc1.21.1]])]',
      '[21:52:25] [main/ERROR]: Incompatible mods found!',
      "\t - 模组 'Reese's Sodium Options' (reeses-sodium-options) 2.2.9+mc1.21.1 需要 模组 'Sodium' (sodium) 的 0.8.15+mc1.21.1 版本，但已经安装了的版本 0.8.13+mc1.21.1 不对！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    expect(e.modId).toBe('reeses-sodium-options');
    expect(e.target).toBe('sodium');
    expect(e.actual).toBe('0.8.13+mc1.21.1');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('sodium');
    expect(s.evidence).toContain('0.8.13+mc1.21.1');
  });

  it('前面的 SSL/连接重置噪声不覆盖后面的缺类崩溃，suspected_mod 映射到缺类页面', () => {
    const log = [
      'javax.net.ssl.SSLHandshakeException: Remote host terminated the handshake',
      'Caused by: java.net.SocketException: Connection reset',
      '[21:58:32] [Render thread/ERROR]: Reported exception thrown!',
      'net.minecraft.ReportedException: mouseClicked event handler',
      'Caused by: java.lang.NoClassDefFoundError: twilightforest/init/TFDimensionSettings',
      '\tat twilightforest.ASMHooks.seed(ASMHooks.java:76) ~[twilightforest-1.20.1-4.3.2508-universal.jar:4.3.2508]',
      'Caused by: java.lang.ClassNotFoundException: twilightforest.init.TFDimensionSettings',
      'Suspected Mod: ',
      '\tThe Twilight Forest (twilightforest), Version: 4.3.2508',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('suspected_mod');
    expect(e.suspectPage).toBe('classnotfoundexception');
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.evidence).toContain('twilightforest/init/TFDimensionSettings');
  });

  it('调用方自身包内缺类时判 missing_class，不把包名段误认成已装依赖', () => {
    const log = [
      'data_energistics-1.21.1-3.1.3.jar',
      'Description: mouseClicked event handler',
      'java.lang.NoClassDefFoundError: dev/chefe/mcopilot/ui/data/UiDataFeed$WhenMappings',
      '\tat TRANSFORMER/mcopilot@1.0.0/dev.chefe.mcopilot.ui.data.UiDataFeed.invalidate(UiDataFeed.kt:143) ~[mcopilot-neoforge-1.21.1-1.0.0.jar%23622!/:1.0.0]',
      'Caused by: java.lang.ClassNotFoundException: dev.chefe.mcopilot.ui.data.UiDataFeed$WhenMappings',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.apiDep).toBeUndefined();
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).toContain('mcopilot');
    expect(s.evidence).toContain('UiDataFeed$WhenMappings');
  });

  it('启动器重新拉起 JVM 时主类缺失判 bad_main_class 并给出重装版本的步骤', () => {
    const log = [
      'Exception in thread "main" java.lang.ClassNotFoundException: pl.cmpack.Main',
      '\tat java.net.URLClassLoader.findClass(Unknown Source)',
      '\tat java.lang.ClassLoader.loadClass(Unknown Source)',
      '\tat java.lang.Class.forName0(Native Method)',
      '\tat com.modrinth.theseus.MinecraftLaunch.relaunch(MinecraftLaunch.java:60)',
      '\tat com.modrinth.theseus.MinecraftLaunch.main(MinecraftLaunch.java:38)',
      '',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('bad_main_class');
    expect(e.mainClass).toBe('pl.cmpack.Main');
    expect(e.mainLaunchRelay).toBe(true);
    const s = buildSolution({ id: 'launcher-game-not-found', title: 'x' }, e);
    expect(s.fault).toContain('pl.cmpack.Main');
    expect(s.evidence).toContain('MinecraftLaunch.relaunch');
    expect(s.steps.join('\n')).toContain('重新安装');
  });

  it('无 message 的 IndexOutOfBoundsException 证据带上第一条非 JDK 栈帧', () => {
    const log = [
      'java.lang.IndexOutOfBoundsException',
      '\tat java.base/java.nio.Buffer$1.apply(Buffer.java:756)',
      '\tat java.base/jdk.internal.util.Preconditions.checkIndex(Preconditions.java:302)',
      '\tat java.base/java.nio.DirectByteBuffer.get(DirectByteBuffer.java:340)',
      '\tat knot//com.mojang.blaze3d.platform.InputConstants.isKeyDown(InputConstants.java:626)',
      '\tat knot//net.minecraft.client.KeyMapping.setAll(KeyMapping.java:76)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'indexoutofboundsexception', title: 'x' }, e);
    expect(s.evidence).toContain('IndexOutOfBoundsException');
    expect(s.evidence).toContain('com.mojang.blaze3d.platform.InputConstants.isKeyDown');
  });

  it('NoSuchElementException 带 message 时证据保留原文 message', () => {
    const log = [
      'java.util.NoSuchElementException: Can\'t find part dartrix_hisui_bias',
      '\tat knot//MC//net.minecraft.client.model.ModelPart.getChild(ModelPart.java:90)',
      '\tat knot//com.cobblemon.mod.common.client.render.models.blockbench.PosableModel.registerChildWithAllChildren(PosableModel.java:382)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'nosuchelementexception', title: 'x' }, e);
    expect(s.evidence).toContain("Can't find part dartrix_hisui_bias");
  });

  it('Module T contains package P 句式的 Split package 也能识别', () => {
    const log = [
      'Caused by: java.lang.module.ResolutionException: Module SRParasites contains package org.spongepowered.asm.mixin.injection.callback, module org.spongepowered.mixin exports package org.spongepowered.asm.mixin.injection.callback to SRParasites',
      '\tat java.base/java.lang.module.Resolver.resolveFail(Unknown Source)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('module_split_package');
    expect(e.splitTarget).toBe('SRParasites');
    expect(e.splitModB).toBe('org.spongepowered.mixin');
    expect(e.splitPackage).toBe('org.spongepowered.asm.mixin.injection.callback');
    const s = buildSolution({ id: 'resolutionexception', title: 'x' }, e);
    expect(s.evidence).toContain('Module SRParasites contains package');
    expect(s.fault).toContain('SRParasites');
  });

  it('崩溃报告为 tick 类 NPE 时，日志里真正的模型 JSON 解析失败仍保留并带出 Model loader', () => {
    const log = [
      '[11:48:49] [Worker-ResourceReload-7/ERROR]: Failed to load model demo:models/custom/rot.json',
      'com.google.gson.JsonParseException: Invalid rotation 135.0 found, only -45/-22.5/0/22.5/45 allowed',
      '[11:48:48] [Worker-ResourceReload-12/ERROR]: Failed to load model demo:models/block/framed.json',
      "com.google.gson.JsonParseException: Model loader 'demo:framedblock' not found.",
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: Cannot read field "a" because "x.y" is null',
      '\tat some.mod.TickHandler.tick(TickHandler.java:10)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('model_parse');
    expect(e.modelResource).toBe('demo:models/custom/rot.json');
    expect(e.modelId).toBe('demo:framedblock');
    const s = buildSolution({ id: 'modelblockdefinition-missingvariantexception', title: 'x' }, e);
    expect(s.fault).toContain('Model loader');
    expect(s.fault).toContain('demo:framedblock');
  });

  it('崩溃报告是 GL_FRAMEBUFFER_UNSUPPORTED 时，模型 JSON WARN 不会抢主因', () => {
    const log = [
      'Failed to load model demo:models/custom/rot.json',
      'com.google.gson.JsonParseException: Invalid rotation 135.0 found, only -45/-22.5/0/22.5/45 allowed',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED',
      '\tat net.minecraft.client.Minecraft.run(Minecraft.java:10)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).not.toBe('model_parse');
  });

  it('缺类所属模组已经装在模组列表里时按版本不匹配说明，不说成没安装', () => {
    const log = [
      '\t- voicechat 2.6.22+26.2',
      '[20:36:24] [Render thread/ERROR]: [voicechat] Failed to register events for \'flashback\'',
      'java.lang.NoClassDefFoundError: de/maxhenkel/voicechat/api/internal/events/UpdateCameraPositionEvent',
      '\tat knot//com.moulberry.flashback.compat.simple_voice_chat.SimpleVoiceChatPlugin.registerEvents(SimpleVoiceChatPlugin.java:45)',
      'Caused by: java.lang.ClassNotFoundException: de.maxhenkel.voicechat.api.internal.events.UpdateCameraPositionEvent',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.mcInstalledDep).toBe('voicechat');
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).toContain('版本不匹配');
    expect(s.evidence).toContain('voicechat 2.6.22+26.2');
    expect(s.evidence).not.toContain('没有安装');
  });

  it('Forge 1.6.4 FML 报 Minecraft 本体 jar 被改动：判 mc_jar_corrupt 并映射安装损坏页', () => {
    const log = [
      '[ForgeModLoader] The minecraft jar file:/tmp/meta/versions/1.6.4-9.11.1.1345/1.6.4-9.11.1.1345.jar!/net/minecraft/client/ClientBrandRetriever.class appears to be corrupt! There has been CRITICAL TAMPERING WITH MINECRAFT, it is highly unlikely minecraft will work! STOP NOW, get a clean copy and try again!',
      '[ForgeModLoader] For your safety, FML will not launch minecraft. You will need to fetch a clean version of the minecraft jar file',
      '[ForgeModLoader] Technical information: The class net.minecraft.client.ClientBrandRetriever should have been associated with the minecraft jar file, and should have returned us a valid, intact minecraft jar location. If you REALLY want to run minecraft in this configuration, add the flag -Dfml.ignoreInvalidMinecraftCertificates=true',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mc_jar_corrupt');
    expect(e.mcJarName).toBe('1.6.4-9.11.1.1345.jar');
    expect(e.mcJarClass).toBe('net.minecraft.client.ClientBrandRetriever');
    const s = buildSolution({ id: 'forge-install-corrupted', title: 'x' }, e);
    expect(s.fault).toContain('Minecraft 本体 jar');
    expect(s.evidence).toContain('CRITICAL TAMPERING WITH MINECRAFT');
    expect(s.steps.join('\\n')).toContain('ignoreInvalidMinecraftCertificates=true');
    expect(s.steps.join('\n')).toContain('重新安装');
    expect(s.fault).not.toContain('疑似');
  });

  it('服务端 tick 回调 NPE 从栈帧抽模组、版本与调用点，判 server_tick_npe', () => {
    const log = [
      'Description: Exception in server tick loop',
      '',
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.world.entity.Entity.m_20182_()" because "e" is null',
      '\tat com.example.demo.story.ClassicScenes.face(ClassicScenes.java:1942) ~[demomod-1.5.1.jar%23439!/:?] {re:classloading}',
      '\tat com.example.demo.story.ClassicScenes.onServerTick(ClassicScenes.java:3158) ~[demomod-1.5.1.jar%23439!/:?] {re:classloading}',
      '\tat net.minecraftforge.eventbus.ASMEventHandler.invoke(ASMEventHandler.java:55)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('server_tick_npe');
    expect(e.stMod).toBe('demomod');
    expect(e.stVersion).toBe('1.5.1');
    expect(e.stClass).toBe('com.example.demo.story.ClassicScenes');
    expect(e.stMethod).toBe('face');
    expect(e.stJar).toBe('demomod-1.5.1.jar');
    expect(e.stHandler).toContain('onServerTick');
    const s = buildSolution({ id: 'null-pointer-exception', title: 'x' }, e);
    expect(s.fault).toContain('demomod');
    expect(s.evidence).toContain('ClassicScenes.face');
    expect(s.steps.join('\n')).toContain('demomod-1.5.1.jar');
  });

  it('游戏版本不匹配的多个模组各自列出支持范围，不串用第一个范围', () => {
    const log = [
      '[13:42:22] [main] [FabricLoader/Resolution/INFO]: Reason: [HARD_DEP distanthorizons 2.4.5-b {depends minecraft @ [1.20 || 1.20.1]}, HARD_DEP perception 0.1.4 {depends minecraft @ [~1.20.1]}, HARD_DEP perception 0.1.4 {depends octolib @ [>=0.5]}]',
      '\t - 模组 \'Distant Horizons\' (distanthorizons) 2.4.5-b 需要 \'Minecraft\' (minecraft) 的 1.20 版本 或 1.20.1 版本，但已经安装了的版本 26.3 不对！',
      '\t - 模组 \'Perception\' (perception) 0.1.4 需要 \'Minecraft\' (minecraft) 的 从 1.20.1（含）到 1.21-（不含）的任意版本，但已经安装了的版本 26.3 不对！',
      '\t - 模组 \'Perception\' (perception) 0.1.4 需要 octolib 的 0.5 及以上版本，但没有安装它！',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    const steps = s.steps.join('\n');
    expect(steps).toContain('Distant Horizons');
    expect(steps).toContain('1.20.1 版本');
    expect(steps).toContain('Perception');
    expect(steps).toContain('从 1.20.1（含）到 1.21-（不含）');
  });

  it('注册项缺失时不把引用方模组当成提供方', () => {
    const log = [
      'Description: Rendering overlay',
      'java.lang.NullPointerException: Registry Object not present: create:belt_connector',
      '\tat TRANSFORMER/alltheleaks@1.1.3+1.20.1-forge/dev.uncandango.alltheleaks.leaks.IssueManager.lambda$initiateIssues$3(IssueManager.java:40)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('registry_object_missing');
    expect(e.regObject).toBe('create:belt_connector');
    const s = buildSolution({ id: 'npe-registry-object-missing', title: 'x' }, e);
    const text = s.steps.join('\n');
    expect(text).toContain('create 命名空间');
    expect(text).not.toContain('提供它的模组（alltheleaks）');
  });
});

describe('通用化：本轮随机日志回放', () => {
  it('Forge -- MOD 区块只取该模组段内的栈帧、完整异常类名和真实加载器', () => {
    const log = [
      '[12:00:00] [main/INFO]: Loading Minecraft 1.20.1 with Forge 47.4.16',
      '---- Minecraft Crash Report ----',
      'Description: Mod loading error has occurred',
      'java.lang.Exception: Mod Loading has failed',
      '\tat com.example.other.Unrelated.call(Unrelated.java:1)',
      '-- MOD exampleaddon --',
      'Details:',
      '\tMod File: /mods/exampleaddon-2.1.jar',
      '\tFailure message: Example Addon (exampleaddon) encountered an error during the complete event phase',
      '\tMod Version: 2.1',
      '\tException message: java.util.NoSuchElementException: No value present',
      'Stacktrace:',
      '\tat java.util.Optional.orElseThrow(Optional.java:377)',
      '\tat com.example.addon.Thing.init(Thing.java:12) ~[exampleaddon-2.1.jar!/:2.1]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mod_init_crash');
    expect(e.modId).toBe('exampleaddon');
    expect(e.modVersion).toBe('2.1');
    expect(e.initCauseClass).toBe('java.util.NoSuchElementException');
    expect(e.initCauseKind).toBe('NoSuchElementException');
    expect(e.initFrame).toBe('com.example.addon.Thing.init(Thing.java:12)');
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, e);
    expect(s.fault).toContain('Example Addon');
    expect(s.evidence).toContain('java.util.NoSuchElementException: No value present');
    expect(s.steps.join('\n')).toContain('Minecraft / Forge');
    expect(s.steps.join('\n')).not.toContain('NeoForge');
    expect(s.notes.join('\n')).not.toContain('Mixin apply failed');
  });

  it('Ticking player 动态输出描述、异常类型和消息，并去掉重复步骤', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Ticking player',
      'java.lang.IllegalArgumentException: Modifier is already applied on this attribute!',
      '\tat net.minecraft.world.entity.ai.attributes.AttributeInstance.m_22133_(AttributeInstance.java:73)',
      '\tat TRANSFORMER/examplemod@3.2.1/com.example.mod.LivingPatch.recover(LivingPatch.java:265)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_entity');
    expect(e.tickDesc).toBe('Ticking player');
    expect(e.tickMod).toBe('examplemod');
    expect(e.tickModVer).toBe('3.2.1');
    expect(e.tickErrorKind).toBe('IllegalArgumentException');
    expect(e.tickErrorMsg).toBe('Modifier is already applied on this attribute!');
    const s = buildSolution({ id: 'ticking-entity', title: 'x' }, e);
    expect(s.evidence).toContain('日志 Ticking player 时');
    expect(s.evidence).not.toContain('服务端 Ticking entity');
    expect(s.evidence).toContain('IllegalArgumentException: Modifier is already applied on this attribute!');
    const stepText = s.steps.join('\n');
    expect(stepText).toContain('examplemod');
    expect(stepText.match(/更新或暂时移除/g) || []).toHaveLength(1);
  });

  it('JVM 读不出 -jar 文件时输出实际路径和退出码 1 的修复步骤', () => {
    const log = [
      'OpenJDK exited with code : 1',
      'Calling JLI_Launch',
      'Error: Invalid or corrupt jarfile /data/cache/runtime.tar.xz',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('zip_corrupt');
    expect(e.zipJarfile).toBe('/data/cache/runtime.tar.xz');
    expect(e.exitCode).toBe(1);
    const s = buildSolution({ id: 'zip-end-header', title: 'x' }, e);
    expect(s.fault).toContain('runtime.tar.xz');
    expect(s.evidence).toContain('/data/cache/runtime.tar.xz');
    expect(s.evidence).toContain('退出码 1');
    expect(s.steps.join('\n')).toContain('Java 运行时');
    expect(s.steps.join('\n')).toContain('退出码 1');
  });

  it('Invalid class file + IllegalArgumentException 归为 asm_parse，且证据不重复异常类', () => {
    const log = [
      'Invalid class file',
      'java.lang.IllegalArgumentException: Unsupported class file major version 69',
      '\tat org.objectweb.asm.ClassReader.<init>(ClassReader.java:185)',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('asm_parse');
    expect(e.asmInvalidClass).toBe(true);
    const s = buildSolution({ id: 'illegalargumentexception', title: 'x' }, e);
    expect(s.evidence).toContain('Invalid class file');
    expect(s.evidence).toContain('Unsupported class file major version 69');
    expect(s.evidence).not.toContain('IllegalArgumentException（java.lang.IllegalArgumentException');
    expect(s.steps.join('\n')).toContain('日志没点名具体 jar');
  });

  it('VM 初始化报 Failed setting boot class path 判 jvm_broken 并清掉旧配置字段', () => {
    const log = [
      '# Instance: Demo',
      'Error occurred during initialization of VM',
      'java.lang.Error: Failed setting boot class path.',
      'ConfigLoadingException: old noise',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_broken');
    expect(e.bootClassPathFailed).toBe(true);
    expect(e.suspectPage).toBeUndefined();
    const s = buildSolution({ id: 'java-runtime-broken', title: 'x' }, e);
    expect(s.fault).toContain('Failed setting boot class path');
    expect(s.evidence).toContain('Demo');
    expect([...s.steps, ...s.notes].join('\n')).toContain('不要先移除模组');
  });

  it('Forge 缺前置版本不匹配时，后面的模型 JSON 报错不抢主因，仍判启动失败', () => {
    const log = [
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      "\tMod ID: 'libfoo', Requested by: 'examplemod', Expected range: '[2.0,)', Actual version: '1.0'",
      '[Render thread/FATAL]: Error during pre-loading phase',
      'net.minecraftforge.fml.ModLoadingException: Mod examplemod requires libfoo 2.0 or above',
      'Currently, libfoo is 1.0',
      '[Worker/ERROR]: Failed to load model demo:models/x.json',
      "com.google.gson.JsonParseException: Model loader 'demo:foo' not found.",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    expect(e.modId).toBe('examplemod');
    expect(detectOutcome(log)).toBe('crashed');
    expect(detectLaunchState(log)).toBe('failed');
  });

  it('崩溃报告头部有 MixinTransformerError 时，不被 Ticking entity 抢走，仍归为 mixin', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      '\tat org.spongepowered.asm.mixin.transformer.MixinProcessor.applyMixins(MixinProcessor.java:392)',
      'x'.repeat(4500),
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [demo.mixins.json:DemoMixin] from phase [DEFAULT] in config [demo.mixins.json] FAILED during APPLY',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: @At("INVOKE") on net/minecraft/world/item/EnchantmentHelper cannot inject',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('demo');
    expect(e.mixinName).toBe('DemoMixin');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.evidence).toContain('demo');
    expect(s.evidence).toContain('InvalidInjectionException');
    expect(s.evidence).toContain('cannot inject');
  });

  it('Mod loading error 里通用失败信息包裹 ConcurrentModificationException 时归为 concurrent_mod', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Mod loading error has occurred',
      '-- MOD demo --',
      '\tFailure message: Demo (demo) has failed to load correctly',
      '\t\tjava.util.ConcurrentModificationException: null',
      '\tException message: java.util.ConcurrentModificationException',
      '\tat TRANSFORMER/demo@1.0.0/com.example.Demo.clearCaches(Demo.java:44)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('concurrent_mod');
    expect(e.concurrentMod).toBe('demo');
    const s = buildSolution({ id: 'concurrentmodificationexception', title: 'x' }, e);
    expect(s.fault).toContain('demo');
    expect(s.evidence).toContain('clearCaches');
  });

  it('脱敏破坏不限字母 g：能通用推断出被替换成占位符的字母 a', () => {
    const broken = [
      '# Problematic frame:',
      'j  jdk.intern{MINECRAFT_USERNAME}l.foreign.{MINECRAFT_USERNAME}bi.Upc{MINECRAFT_USERNAME}llStub+0x1.invoke',
      '# Java VM: OpenJDK 64-Bit Server VM (mixed mode, sharing)',
      'Command Line: -XX:+Alw{MINECRAFT_USERNAME}ysPreTouch -Xmx2048M',
      'Java frames: (J=compiled Java code, j=interpreted, Vv=VM code, C=native code)',
      'j  jdk.intern{MINECRAFT_USERNAME}l.foreign.{MINECRAFT_USERNAME}bi.Upc{MINECRAFT_USERNAME}llStub.invoke(Ljava/lang/invoke/MethodHandle;)J',
    ].join('\n');
    const fixed = repairBrokenRedaction(broken);
    expect(fixed).toContain('jdk.internal.foreign.abi.UpcallStub');
    expect(fixed).toContain('-XX:+AlwaysPreTouch');
    expect(fixed).not.toContain('{MINECRAFT_USERNAME}');
  });

  it('正常启动到主菜单后以 0xcfffffff 收尾时按正常启动处理，未到主菜单仍算异常退出', () => {
    const normal = [
      '[12:33:50] [Render thread/INFO]: Setting user: Steve',
      '[12:33:55] [Render thread/INFO]: Sound engine started',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    expect(detectLaunchState(normal)).toBe('normal');
    expect(detectOutcome(normal)).toBe('unknown');
    const early = [
      '[main/INFO]: Generating jar with updated Kotlin at C:\\Temp\\demo.jar',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    expect(detectLaunchState(early)).toBe('failed');
    expect(detectOutcome(early)).toBe('crashed');
  });

  it('字段缺失崩溃按模组字段不匹配页处理，并保留 mixin 与宿主模组信息', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'java.lang.NoSuchFieldError: TESSELATION_SHADERS',
      '\tat net.irisshaders.iris.shaderpack.programs.ProgramSet.handler$dnk000$initGBufferFlw(ProgramSet.java:665) ~[oculus-mc1.20.1-1.8.0.jar:?] {re:mixin,pl:mixin:APP:irisflw.mixins.iris.json:ProgramSetMixin,pl:mixin:A}',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('linkage');
    expect(e.suspectPage).toBe('nosuchfieldexception');
    expect(e.mixinConfig).toBe('irisflw');
    expect(e.hostMod).toBe('oculus');
  });

  it('Missing fallback icons 压过后续注册表解析连锁失败，并抽取出损坏的模组', () => {
    const log = [
      'java.util.concurrent.CompletionException: java.lang.RuntimeException: Missing fallback icons. The mod is damaged',
      'Caused by: java.lang.RuntimeException: Missing fallback icons. The mod is damaged',
      '\tat demo.armorchroma.config.IconData.lambda$load$1(IconData.java:96) ~[armorchroma-1.2.6_mapped_srg_1.20.1.jar:?]',
      '[Render thread/ERROR]: Registry loading errors:',
      'java.lang.IllegalStateException: Failed to parse biomesoplenty:trim_material/demo.json from pack demo-pack-1.0.0.jar',
      'java.lang.IllegalStateException: Failed to parse biomesoplenty:worldgen/demo.json from pack demo-pack-1.0.0.jar',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('damaged_mod_assets');
    expect(e.modId).toBe('armorchroma');
    expect(e.suspectPage).toBeUndefined();
    const s = buildSolution({ id: 'damaged-mod-assets', title: 'x' }, e);
    expect(s.evidence).toContain('armorchroma');
    expect(s.evidence).toContain('Missing fallback icons');
  });

  it('大日志压缩仍保留 Missing fallback icons 的根因上下文和栈帧', () => {
    const lines = Array.from({ length: 700 }, (_, i) => `[INFO] filler ${String(i).padStart(4, '0')}`);
    lines[350] = 'Caused by: java.lang.RuntimeException: Missing fallback icons. The mod is damaged';
    lines[351] = '\tat nuck.armorchroma.IconData.load(IconData.java:96) ~[armorchroma-1.2.6.jar:?]';
    for (let i = 520; i < 540; i += 1) lines[i] = `Caused by: java.lang.IllegalStateException: boom ${i}`;
    const raw = lines.join('\n');
    expect(raw.length).toBeGreaterThan(12000);
    const t = condenseLog(raw, 12000);
    expect(t).toContain('Missing fallback icons');
    expect(t).toContain('armorchroma-1.2.6.jar');
  });
});

describe('通用化：Forge 元数据 toml 损坏 / JSON 回退默认配置 / 渲染器缺失 / Fabric 权限', () => {
  it('Forge Mod candidate 的元数据 toml 损坏时判 mod_metadata 并点名 jar，不写死 mods.toml', () => {
    const log = [
      '[main/ERROR]: Mod candidate demo-mod-1.0.0.jar contains a corrupt or misconfigured toml.',
      'Caused by: net.minecraftforge.forgespi.locating.ModFileLoadingException: Mod candidate demo-mod-1.0.0.jar contains a corrupt or misconfigured toml.',
      '\tat MC-BOOTSTRAP/fmlloader@1.20.1-47.4.29/net.minecraftforge.fml.loading.moddiscovery.ModFileParser.modsTomlParser(ModFileParser.java:52)',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mod_metadata');
    expect(e.metaTomlCorrupt).toBe(true);
    expect(e.metaJarName).toBe('demo-mod-1.0.0.jar');
    const s = buildSolution({ id: 'data-parse-general', title: 'x' }, e);
    expect(s.fault).toContain('demo-mod-1.0.0.jar');
    expect(s.evidence).toContain('contains a corrupt or misconfigured toml');
    expect(JSON.stringify(s)).not.toContain('mods.toml');
  });

  it('JSON 解析失败后下一行 Using default configuration 时，不判 config_parse', () => {
    const log = [
      '[bettermineshafts/ERROR]: Error loading variants.json file: com.google.gson.JsonSyntaxException: duplicate key: minecraft:air',
      '[bettermineshafts/ERROR]: Using default configuration...',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBeUndefined();
  });

  it('renderpearl_map 日志里只有 androidx 依赖名、没有渲染器时，不臆测 MobileGlues', () => {
    const log = [
      '|-- androidx_annotation_annotation-jvm 1.9.1',
      'Description: Render Frame',
      'java.lang.IllegalStateException: Failed to map buffer',
      '\tat knot//com.mojang.renderpearl.backend.opengl.GlBuffer$Direct.map(GlBuffer.java:132)',
      '\tat knot//net.minecraft.client.renderer.DynamicGpuDataStorageMapped.resizeBuffers(DynamicGpuDataStorageMapped.java:58)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('renderpearl_map');
    expect(e.mobile).toBe(false);
    expect(e.renderer).toBeUndefined();
    const s = buildSolution({ id: 'illegal-state-render-thread', title: 'x' }, e);
    expect(s.steps.join(' ')).not.toContain('MobileGlues');
  });

  it('Fabric Mod discovery 读取 mods jar 时 Permission denied 归 access_disk', () => {
    const log = [
      'net.fabricmc.loader.impl.discovery.ModResolutionException: Mod discovery failed!',
      'Caused by: java.lang.RuntimeException: Error analyzing [/storage/emulated/0/game/mods/demo-mod-1.0.0.jar]: java.io.FileNotFoundException: /storage/emulated/0/game/mods/demo-mod-1.0.0.jar (Permission denied)',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('access_disk');
    expect(e.accessDiscovery).toBe(true);
    expect(e.accessModJar).toBe('demo-mod-1.0.0.jar');
    const s = buildSolution({ id: 'access-disk', title: 'x' }, e);
    expect(s.fault).toContain('demo-mod-1.0.0.jar');
    expect(s.steps.join(' ')).toContain('demo-mod-1.0.0.jar');
  });
});

describe('通用化：第 1 轮补测（Forge MOD 块 / Fabric 替换 / 噪声 / Mixin / 脱敏版本）', () => {
  it('Set user 后还没到主菜单就以 0xcfffffff 退出时仍算异常退出', () => {
    const early = [
      '[12:33:50] [Render thread/INFO]: Setting user: Steve',
      '[12:33:51] [Render thread/INFO]: Registering CHLORIDE built-in packs',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    expect(detectLaunchState(early)).toBe('failed');
    expect(detectOutcome(early)).toBe('crashed');
  });

  it('Forge -- MOD 块很长时也能取到 Failure message，并按块边界抽取 Caused by 0', () => {
    const filler = Array.from({ length: 40 }, (_, i) => `\tat example.Filler.frame${i}(Filler.java:${i + 1})`).join('\n');
    const log = [
      '[main/INFO]: Loading Minecraft 1.20.1 with Forge 47.4.28',
      'Description: Mod loading error has occurred',
      '-- MOD demo_mod --',
      'Details:',
      '\tCaused by 0: java.lang.NoClassDefFoundError: com/example/helper/MissingHelper',
      filler,
      '\tFailure message: Demo Mod (demo_mod) has failed to load correctly',
      '\t\tMod version: 1.2.3',
      '\t\tCaused by 0: java.lang.NoClassDefFoundError: com/example/helper/MissingHelper',
      '-- MOD other_mod --',
      '\tCaused by 0: java.lang.IllegalStateException: other issue',
      '\tFailure message: Other Mod (other_mod) has failed to load correctly',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mod_init_crash');
    expect(e.modId).toBe('demo_mod');
    expect(e.failureMessage).toContain('Demo Mod');
    expect(e.initCauseClass).toBe('NoClassDefFoundError');
    expect(e.loaderName).toBe('Forge');
    const s = buildSolution({ id: 'mod-init-crash', title: 'x' }, e);
    expect(s.evidence).toContain('Failure message: Demo Mod');
    expect(s.evidence).not.toContain('other_mod');
  });

  it('Fabric 同时提示缺前置和替换已装依赖版本时，判 missing_dep 并输出替换步骤', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 1.21.1 with Fabric Loader 0.16.0',
      '[main/INFO]: Mod resolution failed',
      '[main/INFO]: Fix: add [add:alpha_lib 1.0.0 ([[1.0.0,∞)])], remove [], replace [[beta_core 2.0.0] -> add:beta_core 1.5.0 ([[1.5.0,1.5.0]])]',
      '[main/ERROR]: Incompatible mods found!',
      '\t - 将 模组 \'Beta Core\' (beta_core) 2.0.0 替换为 1.5.0 版本。',
      '\t - 模组 \'Demo Addon\' (demo_addon) 1.0.0 需要 alpha_lib 的 1.0.0 及以上版本，但没有安装它！',
      '\t - 模组 \'Other Addon\' (other_addon) 0.2.0 需要 模组 \'Beta Core\' (beta_core) 的 1.5.0 版本，但已经安装了的版本 2.0.0 不对！',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.fixReplace.find((x) => x.id === 'beta_core')).toMatchObject({ from: '2.0.0', want: '1.5.0' });
    expect(e.depWrong[0]).toMatchObject({ depId: 'beta_core', actual: '2.0.0' });
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('依赖版本不对');
    expect(s.evidence).toContain('beta_core');
    expect(s.steps.join(' ')).toContain('beta_core');
    expect(s.steps.join(' ')).toContain('1.5.0');
  });

  it('WARN 级 Mixin apply failed 和 Couldn\'t parse data file 不把启动判成失败', () => {
    const log = [
      'Loading Minecraft 1.21.1 with Fabric Loader 0.16.0',
      '[10:00:00] [modloading-worker-0/WARN]: Mixin apply failed mixins.demo.json:DemoMixin -> net.minecraft.Demo: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException @Inject target not found',
      '[10:00:01] [Render thread/ERROR]: Couldn\'t parse data file demo:foo from pack demo',
      '[10:00:02] [Render thread/INFO]: Sound engine started',
    ].join('\n');
    expect(detectLaunchState(log)).toBe('normal');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBeUndefined();
  });

  it('Forge EventSubclassTransformer 的缺父类 / 构建事件处理器失败只是噪声', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Forge 47.4.0',
      '[Worker] [net.minecraftforge.eventbus.EventSubclassTransformer/ERROR]: Could not find parent kotlin/jvm/internal/Lambda for class demo/Thing$1 in classloader app',
      '[Worker] [net.minecraftforge.eventbus.EventSubclassTransformer/ERROR]: An error occurred building event handler',
      'java.lang.ClassNotFoundException: kotlin.jvm.internal.Lambda',
      '\tat java.lang.ClassLoader.loadClass(ClassLoader.java:525)',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    expect(detectLaunchState(log)).toBe('normal');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBeUndefined();
  });

  it('Android/FCL 的 libc.so.6 dlopen 失败后跟致命 Mixin 时，主因仍是 Mixin', () => {
    const log = [
      '[main/INFO]: FCL Version Code: 12345',
      'java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = dlopen failed: library "libc.so.6" not found)',
      '[Render thread/FATAL]: Mixin apply failed mixins.demo.json:DemoAccessor -> com.example.DemoModel: org.spongepowered.asm.mixin.injection.throwables.InvalidAccessorException No candidates were found matching demoField:D',
      'Preparing crash report',
      '#@!@# Game crashed! Crash report saved to: C:\\game\\crash-reports\\crash-1.txt',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('demo');
    expect(e.mixinName).toBe('DemoAccessor');
    const s = buildSolution({ id: 'mixin', title: 'x' }, e);
    expect(s.fault).toContain('demo');
    expect(s.evidence).toContain('@Accessor');
    expect(s.evidence).toContain('demoField');
  });

  it('Fabric entrypoint 失败里带 Critical injection failure 时归到 mixin', () => {
    const log = [
      'Loading Minecraft 1.21.1 with Fabric Loader 0.16.0',
      'Could not execute entrypoint stage \'main\' due to errors, provided by \'demo_mod\'!',
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin apply failed mixins.demo.json:DemoMixin -> net.minecraft.Demo',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Critical injection failure: @Inject annotation on onTick could not find any targets matching \'update\' in DemoHost.',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('demo');
    expect(e.mixinName).toBe('DemoMixin');
    const s = buildSolution({ id: 'mixin', title: 'x' }, e);
    expect(s.fault).toContain('demo');
  });

  it('崩溃报告 Description: Unexpected error 带 handler$ 注入帧和 NPE 时判 render_mixin_npe', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'Unreported exception thrown!',
      'java.lang.NullPointerException: Cannot read field "item" because "slot" is null',
      '\tat net.minecraft.client.Mouse.handler$abc123$demo_mod$onMove(Mouse.java:100)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('render_mixin_npe');
    expect(e.suspectPage).toBe('npe-render');
    expect(e.renderMixinMod).toBe('demo_mod');
    const s = buildSolution({ id: 'npe-render', title: 'x' }, e);
    expect(s.fault).toContain('demo_mod');
    expect(s.evidence).toContain('Description: Unexpected error');
    expect(s.evidence).toContain('NullPointerException');
  });

  it('Fabric Fix add 里占位版本 1 在中文建议为任意版本时显示为任意版本', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 1.21.1 with Fabric Loader 0.16.0',
      '[main/INFO]: Mod resolution failed',
      '[main/INFO]: Fix: add [add:alpha_lib 1.0.0 ([[1.0.0,∞)]), add:beta_lib 1 ([[0,∞)])], remove [], replace []',
      '[main/ERROR]: Incompatible mods found!',
      '\t - 安装 alpha_lib，1.0.0 及以上版本。',
      '\t - 安装 beta_lib，任意版本。',
      '\t - 模组 \'Demo\' (demo) 1.0 需要 beta_lib 的 任意版本，但没有安装它！',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.steps.join(' ')).toContain('beta_lib 任意版本');
    expect(s.steps.join(' ')).not.toContain('beta_lib 1、');
  });

  it('依赖版本号被脱敏成 {MINECRAFT_USERNAME} 时说明占位符并给出通用选版步骤', () => {
    const log = [
      '[main/INFO]: Loading Minecraft {MINECRAFT_USERNAME}.20.{MINECRAFT_USERNAME} with Forge 47.4.28',
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      "\tMod ID: 'beta_lib', Requested by: 'demo_mod', Expected range: '[{MINECRAFT_USERNAME}.4.{MINECRAFT_USERNAME}, {MINECRAFT_USERNAME}.4.{MINECRAFT_USERNAME}]', Actual version: '{MINECRAFT_USERNAME}.6.2'",
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('beta_lib');
    expect(s.evidence).toContain('版本号已被遮挡（已脱敏）');
    expect(s.steps.join(' ')).toContain('发布页');
    expect(s.steps.join(' ')).toContain('脱敏');
  });

  it('模组自己缺类同时又缺前置时，fault 里点名缺的前置', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 1.20.1 with NeoForge 21.1.0',
      '\t\tDemo Mod 1.0 (demo)',
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      "\tMod ID: 'dep_lib', Requested by: 'caller_mod', Expected range: '[1.0.0,∞)', Actual version: '[MISSING]'",
      'java.lang.ExceptionInInitializerError',
      'Caused by: java.lang.NoClassDefFoundError: com/example/demo/DemoHelper',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.brokenMod).toBeTruthy();
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('dep_lib');
    expect(s.fault).toContain('caller_mod');
    expect(s.evidence).toContain('NoClassDefFoundError');
  });

  it('Fabric entrypoint 只作外层异常、Vulkan 探测只是 WARN 时，Mixin 冲突仍归到真正失败的 krypton', () => {
    const log = [
      '[main/WARN]: Failed to load Vulkan loader',
      'java.lang.UnsatisfiedLinkError: Failed to locate library: vulkan-1.dll',
      '\tat knot//org.lwjgl.system.Library.loadNative(Library.java:349)',
      '[main] [FabricLoader/Mixin/WARN]: @Redirect conflict. Skipping krypton.mixins.json:shared.network.ServerLoginMixin from mod krypton->@Redirect::onKey(ILjava/security/Key;)Ljavax/crypto/Cipher; with priority 1000, already redirected by e4mc.mixins.json:ServerLoginPacketListenerImplMixin from mod e4mc->@Redirect::getCipher()Ljavax/crypto/Cipher;',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'controlify' at 'dev.isxander.controlify.fabric.ControlifyBootstrap'!",
      'Caused by: java.lang.BootstrapMethodError: java.lang.RuntimeException: Mixin transformation of net.minecraft.server.network.ServerLoginPacketListenerImpl failed',
      '\tat knot//dev.isxander.controlify.server.ControlifyHandshake.setupOnServer(ControlifyHandshake.java:32)',
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Redirector onKey(ILjava/security/Key;)Ljavax/crypto/Cipher; in krypton.mixins.json:shared.network.ServerLoginMixin from mod krypton failed injection check, (0/1) succeeded.',
      '# Process exited with status: exit code: 0xffffffff',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('krypton');
    expect(e.redirectMod).toBe('e4mc');
    expect(e.mixinName).toBe('shared.network.ServerLoginMixin');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.fault).toContain('krypton');
    expect(s.fault).toContain('e4mc');
  });

  it('ZipFile 清理线程 close failed: EIO 归到 access_disk，证据保留原文且不编造空间大小', () => {
    const log = [
      'Build version: 1.3.5.1',
      'Device: Xiaomi 2604FRK1EC',
      'OS version: Android 17 (SDK 37)',
      'java.io.UncheckedIOException: java.io.IOException: close failed: EIO (I/O error)',
      '\tat java.util.zip.ZipFile$CleanableResource.run(ZipFile.java:890)',
      '\tat java.lang.Daemons$FinalizerDaemon.doClean(Daemons.java:407)',
      'Caused by: java.io.IOException: close failed: EIO (I/O error)',
      '\tat libcore.io.IoBridge.closeAndSignalBlockedThreads(IoBridge.java:313)',
      'Caused by: android.system.ErrnoException: close failed: EIO (I/O error)',
      '\tat libcore.io.Linux.close(Native Method)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('access_disk');
    expect(e.accessZipClose).toBe(true);
    const s = buildSolution({ id: 'access-disk', title: 'x' }, e);
    expect(s.evidence).toContain('close failed: EIO (I/O error)');
    expect(s.evidence).toContain('ErrnoException');
    expect(s.steps.join(' ')).not.toMatch(/\d+\s*[GM]/);
  });

  it('glCheckFramebufferStatus 返回 36061 时归到 gl_framebuffer 并从 ~[modid:version] 帧抽取调用方', () => {
    const log = [
      '[19:44:01] [main/FATAL]: Preparing crash report with UUID ********-****-****-****-************',
      '[19:44:01] [main/FATAL]: Unreported exception thrown!',
      'java.lang.RuntimeException: glCheckFramebufferStatus returned unknown status:36061',
      '\tat net.minecraft.client.shader.Framebuffer.func_147611_b(Framebuffer.java:172) ~[?:?]',
      '\tat net.minecraft.client.shader.Framebuffer.enableStencil(Framebuffer.java:307) ~[?:?]',
      '\tat com.simibubi.create.foundation.gui.UIRenderHelper.createFramebuffer(UIRenderHelper.java:48) ~[create:mc1.16.5_v0.3.2g]',
      '\tat com.mojang.blaze3d.systems.RenderSystem.replayQueue(SourceFile:116) ~[?:?]',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('gl_framebuffer');
    expect(e.glStatus).toBe('36061');
    expect(e.glMod).toBe('create');
    expect(e.glCaller).toBe('com.simibubi.create.foundation.gui.UIRenderHelper');
    const s = buildSolution({ id: 'gl-framebuffer-unsupported', title: 'x' }, e);
    expect(s.evidence).toContain('glCheckFramebufferStatus returned unknown status:36061');
    expect(s.evidence).toContain('create');
  });

  it('gl_framebuffer 能从 net.createmod 栈帧归到 create 并抽出调用类', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 1.20.1 with Fabric Loader 0.20.1',
      'create-fabric-0.5.1 | create | 0.5.1 | FABRIC',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED',
      '\tat net.createmod.catnip.platform.FabricClientHooksHelper.enableStencilBuffer(FabricClientHooksHelper.java:73) ~[create:mc1.20.1_v0.5.1]',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('gl_framebuffer');
    expect(e.glMod).toBe('create');
    expect(e.glCaller).toBe('net.createmod.catnip.platform.FabricClientHooksHelper');
    const s = buildSolution({ id: 'gl-framebuffer-unsupported', title: 'x' }, e);
    expect(s.evidence).toContain('create');
    expect(s.steps.join(' ')).toContain('create');
  });

  it('fabric_version_mismatch 只有 pair 冲突时也列出双方 modid 与版本', () => {
    const log = [
      '[02:22:52] [main] [FabricLoader/GameProvider/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.20.1',
      '[02:22:52] [main] [FabricLoader/Resolution/WARN]: Mod resolution failed',
      '[02:22:52] [main] [FabricLoader/Resolution/INFO]: Immediate reason: [HARD_DEP iris 1.11.5+mc26.3 {depends sodium @ [0.9.x]}, NEG_HARD_DEP sodium 0.9.3+mc26.3 {breaks iris @ [<=1.12.0]}, ROOT_FORCELOAD_SINGLE iris 1.11.5+mc26.3]',
      '[02:22:52] [main] [FabricLoader/Resolution/INFO]: Reason: [NEG_HARD_DEP sodium 0.9.3+mc26.3 {breaks iris @ [<=1.12.0]}]',
      '[02:22:52] [main] [FabricLoader/Resolution/INFO]: Fix: add [], remove [], replace [[sodium 0.9.3+mc26.3] -> add:sodium 0.9- ([[0.9-,0.10-)])]',
      '[02:22:52] [main] [FabricLoader/ERROR]: Incompatible mods found!',
      "\t - 模组 'Sodium' (sodium) 0.9.3+mc26.3 与 模组 'Iris' (iris) 的 1.12.0 及以下版本 不兼容，但已经安装了的版本是 1.11.5+mc26.3！",
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('sodium');
    expect(s.fault).toContain('iris');
    expect(s.steps.join(' ')).toContain('sodium');
    expect(s.steps.join(' ')).toContain('iris');
    expect(s.steps.join(' ')).toContain('1.11.5+mc26.3');
    expect(s.steps.join(' ')).not.toMatch(/某个模组|该模组|目标模组|\?/);
  });

  it('Fabric Renderer API 插件未注册时归到 renderer_plugin 并抽出 iris 与 api 版本', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 26.1.1 with Fabric Loader 0.19.5',
      'iris-fabric-1.10.9+mc26.1.1 | iris | 1.10.9+mc26.1.1 | FABRIC',
      '\t|-- fabric-renderer-api-v1 13.0.8+c80601bb4c',
      'java.lang.UnsupportedOperationException: Attempted to retrieve active rendering plug-in before one was registered.',
      '\tat knot//net.fabricmc.fabric.impl.client.renderer.RendererManager.getRenderer(RendererManager.java:29)',
      '\tat knot//net.minecraft.client.renderer.feature.BlockFeatureRenderer.handler$znj000$fabric-renderer-api-v1$beforeInitBlockRenderer(BlockFeatureRenderer.java:605)',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('renderer_plugin');
    expect(e.pluginIris).toBe('iris');
    expect(e.pluginIrisVer).toBe('1.10.9+mc26.1.1');
    expect(e.pluginApi).toBe('fabric-renderer-api-v1');
    expect(e.pluginApiVer).toBe('13.0.8+c80601bb4c');
    expect(e.pluginCallClass).toBe('BlockFeatureRenderer');
    expect(e.pluginCallMethod).toBe('handler$znj000$fabric-renderer-api-v1$beforeInitBlockRenderer');
    expect(e.suspectPage).toBe('unsupportedoperationexception');
    const s = buildSolution({ id: 'unsupportedoperationexception', title: 'x' }, e);
    expect(s.fault).toContain('iris');
    expect(s.evidence).toContain('fabric-renderer-api-v1 13.0.8+c80601bb4c');
    expect(s.evidence).toContain('BlockFeatureRenderer');
    expect(s.steps.join(' ')).toContain('iris');
    expect(s.steps.join(' ')).not.toMatch(/某个模组|该模组|目标模组|\?/);
  });

  it('MixinExtras 缺类归一成 mixinextras 并给出可执行的补装步骤', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 1.20.1 with Forge 47.4.29',
      '[main/INFO]: Found mod file geckolib-forge-1.20.1-4.8.6.jar of type MOD with provider {mods folder locator}',
      '[main/INFO]: Found mod file valentine-1.0.0.jar of type MOD with provider {mods folder locator}',
      '[main/WARN]: Error loading class: com/llamalad7/mixinextras/injector/wrapoperation/Operation (java.lang.ClassNotFoundException: com.llamalad7.mixinextras.injector.wrapoperation.Operation)',
      'org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      'Caused by: org.spongepowered.asm.mixin.throwables.ClassMetadataNotFoundException: com.llamalad7.mixinextras.injector.wrapoperation.Operation',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.metaMissingMod).toBe('mixinextras');
    expect(e.metaInstalled).toBe(false);
    expect(e.missingMetaClass).toBe('com.llamalad7.mixinextras.injector.wrapoperation.Operation');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.fault).toContain('mixinextras');
    expect(s.evidence).toContain('com.llamalad7.mixinextras.injector.wrapoperation.Operation');
    expect(s.steps.join(' ')).toContain('mixinextras');
    expect(s.steps.join(' ')).toContain('Operation');
    expect((s.evidence + s.steps.join(' '))).not.toMatch(/某个模组|该模组|目标模组|\?/);
  });

  it('StackOverflowError 归到 stack_overflow 并保留递归帧与 coremod 证据', () => {
    const log = [
      '[main/ERROR]: Error occurred applying transform of coremod coremods/field_to_method.js function flowing_fluid_block',
      'java.lang.IllegalStateException: Field f_54689_ is not private and an instance field',
      'Caused by: java.lang.StackOverflowError',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.world.item.ItemStack.m_41720_(ItemStack.java:236)',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.world.item.ItemStack.m_41619_(ItemStack.java:205)',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.world.item.ItemStack.m_41720_(ItemStack.java:236)',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.world.item.ItemStack.m_41619_(ItemStack.java:205)',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('stack_overflow');
    expect(e.soCoremod).toBe('coremods/field_to_method.js');
    expect(e.soCycle).toEqual([
      'net.minecraft.world.item.ItemStack.m_41720_',
      'net.minecraft.world.item.ItemStack.m_41619_',
    ]);
    expect(ENTITY_LABEL.stack_overflow).toBe('stackoverflowerror-ticking');
    const s = buildSolution({ id: 'stackoverflowerror-ticking', title: 'x' }, e);
    expect(s.evidence).toContain('coremods/field_to_method.js');
    expect(s.steps.join(' ')).toContain('net.minecraft.world.item.ItemStack.m_41720_');
    expect(s.steps.join(' ')).toContain('coremods/field_to_method.js');
    expect(s.steps.join(' ')).not.toMatch(/某个模组|该模组|目标模组|\?/);
  });

  it('栈帧里的模组 jar 能被 stack_overflow 识别为具体模组', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Rendering entity in world',
      'java.lang.StackOverflowError: Rendering entity in world',
      '\tat java.util.Collections$UnmodifiableCollection.size(Collections.java:1042) ~[?:?]',
      '\tat dev.kosmx.playerAnim.api.layered.AnimationContainer.get3DTransform(AnimationContainer.java:49) ~[player-animation-lib-forge-1.0.2-rc1+1.20.jar%23604!/:?]',
      '\tat dev.kosmx.playerAnim.api.layered.modifier.AbstractFadeModifier.get3DTransform(AbstractFadeModifier.java:61) ~[player-animation-lib-forge-1.0.2-rc1+1.20.jar%23604!/:?]',
      '\tat dev.kosmx.playerAnim.api.layered.AnimationContainer.get3DTransform(AnimationContainer.java:49) ~[player-animation-lib-forge-1.0.2-rc1+1.20.jar%23604!/:?]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('stack_overflow');
    expect(e.soMod).toBe('player-animation-lib');
    const s = buildSolution({ id: 'stackoverflowerror-ticking', title: 'x' }, e);
    expect(s.steps[0]).toContain('player-animation-lib');
  });

  it('Windows 访问违例 0xc0000005 仍按 process_exit 给出 hs_err 排查步骤', () => {
    const log = [
      '# Minecraft launcher log started',
      '[main/INFO]: Loading ImmediateWindowProvider fmlearlywindow',
      '# Process exited with status: exit code: 0xc0000005',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    const s = buildSolution({ id: 'process-exit', title: 'x' }, e);
    expect(s.fault).toContain('0xc0000005');
    expect(s.evidence).toContain('0xc0000005');
    expect(s.steps.length).toBeGreaterThanOrEqual(4);
    expect(s.steps.join(' ')).toContain('hs_err');
  });

  it('loader_too_old 同时有多个 Loader 下界时取最高版本', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 1.20.1 with Fabric Loader 0.14.23',
      '[main] [FabricLoader/Resolution/INFO]: Mod resolution failed',
      "模组 'Alpha' (alpha) 1.0 需要 模组 'Fabric Loader' (fabricloader) 的 0.15.0 及以上版本，但已经安装了的版本 0.14.23 不对",
      "模组 'Beta' (beta) 1.0 需要 模组 'Fabric Loader' (fabricloader) 的 0.16.2 及以上版本，但已经安装了的版本 0.14.23 不对",
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('loader_too_old');
    const s = buildSolution({ id: 'fabric-loader-version', title: 'x' }, e);
    expect(s.evidence).toContain('0.16.2');
    expect(s.steps.join(' ')).toContain('0.16.2');
  });

  it('存档会话锁失效归到 session_lock 并给出退出进程与锁文件步骤', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 1.21.1 with Fabric Loader 0.18.1',
      'java.lang.IllegalStateException: Lock is no longer valid',
      '\tat net.minecraft.world.level.storage.LevelStorage$Session.checkValid(LevelStorage.java:415)',
      '\tat net.minecraft.world.level.storage.LevelStorage$Session.createSaveHandler(LevelStorage.java:420)',
      '\tat net.minecraft.server.MinecraftServer.createLevels(MinecraftServer.java:600)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('session_lock');
    const s = buildSolution({ id: 'session-lock', title: 'x' }, e);
    expect(s.fault).toContain('存档');
    expect(s.evidence).toContain('Lock is no longer valid');
    expect(s.steps.join(' ')).toContain('锁文件');
  });

  it('模组自身缺类同时缺多个前置时，两个问题都输出且前置列表保留', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 1.21.1 with NeoForge 21.1.0',
      '\t\tDrippy Loading Screen 3.1.2 (drippyloadingscreen)',
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      "\tMod ID: 'yungsapi', Requested by: 'yungsextras', Expected range: '[1.21.1-NeoForge-5.1.2,)', Actual version: '[MISSING]'",
      "\tMod ID: 'cupboard', Requested by: 'structureessentials', Expected range: '[1.21-1.4,)', Actual version: '[MISSING]'",
      "\tMod ID: 'cupboard', Requested by: 'connectivity', Expected range: '[1.21-1.4,)', Actual version: '[MISSING]'",
      'java.lang.RuntimeException: Failed to update module reads',
      'Caused by: java.lang.ClassNotFoundException: de.keksuccino.drippyloadingscreen.neoforge.CustomLoadingOverlay',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.brokenMod).toBeTruthy();
    expect(e.brokenMod.modClass).toBe('de.keksuccino.drippyloadingscreen.neoforge.CustomLoadingOverlay');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('Drippy Loading Screen');
    expect(s.fault).toContain('yungsapi');
    expect(s.fault).toContain('cupboard');
    expect(s.evidence).toContain('ClassNotFoundException');
    expect(s.steps.join(' ')).toContain('yungsapi');
    expect(s.steps.join(' ')).toContain('cupboard');
  });
});

describe('第五批真实日志回归：最终崩溃与启动失败', () => {
  it('成功进游戏后的 Realms 401 仍只显示正常启动卡片', () => {
    const log = [
      '[Render thread/INFO]: Sound engine started',
      '[Render thread/INFO]: Created: 1024x512x4 minecraft:textures/atlas/blocks.png-atlas',
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      '[Render thread/INFO]: Logged in with entity id 12345',
    ].join('\n');
    expect(detectOutcome(log)).toBe('launched');
    expect(detectLaunchState(log)).toBe('normal');
    expect(extractEntities(log).type).toBe('auth_401');
  });

  it('JVM 堆预留失败不是普通进程退出', () => {
    const log = 'Java argument: -Xmx1480m\nError occurred during initialization of VM\nCould not reserve enough space for 1515520KB object heap\nOpenJDK exited with code : 1';
    expect(detectOutcome(log)).toBe('crashed');
    expect(detectLaunchState(log)).toBe('failed');
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_option_invalid');
    const s = buildSolution({ id: 'jvm-option-invalid', title: 'x' }, e);
    expect(s.evidence).toContain('1515520KB');
    expect(s.steps.join('\n')).toContain('降低游戏内存');
    expect(s.fault).not.toContain('异常退出');
  });

  it('模块解析异常和 JVM 创建失败即使没有崩溃报告也判启动失败', () => {
    const moduleLog = [
      '[main/ERROR]: Error while resolving modules.',
      'java.lang.module.ResolutionException: Module org.antlr.antlr4.runtime reads another module named org.antlr.antlr4.runtime',
      '\tat cpw.mods.modlauncher.ModuleLayerHandler.buildLayer(ModuleLayerHandler.java:81)',
      '\tat cpw.mods.modlauncher.Launcher.run(Launcher.java:90)',
    ].join('\n');
    expect(detectOutcome(moduleLog)).toBe('crashed');
    expect(detectLaunchState(moduleLog)).toBe('failed');
    const e = extractEntities(moduleLog);
    expect(e.type).toBe('module_name_conflict');
    expect(buildSolution({}, e).evidence).toContain('reads another module named org.antlr.antlr4.runtime');
    const vmLog = 'Error: Could not create the Java Virtual Machine.\nError: A fatal exception has occurred. Program will exit.';
    expect(detectOutcome(vmLog)).toBe('crashed');
    expect(detectLaunchState(vmLog)).toBe('failed');
    expect(extractEntities(vmLog).suspectPage).toBe('jvm-option-invalid');
  });

  it('Fabric 不兼容模组是启动失败，Android framework OOM 是启动器自身问题', () => {
    expect(detectOutcome('[main/ERROR]: Incompatible mods found!')).toBe('crashed');
    expect(detectLaunchState('[main/ERROR]: Incompatible mods found!')).toBe('failed');
    const log = 'Build version: 1.0.5.0\nStack trace:\njava.lang.OutOfMemoryError: Failed to allocate a 24 byte allocation with 1588064 free bytes\n\tat android.view.InsetsSource.<init>(InsetsSource.java:60)\n';
    expect(detectOutcome(log)).toBe('crashed');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'out-of-memory-heap', title: 'x' }, e);
    expect(s.fault).toContain('启动器自身');
    expect(s.evidence).toContain('24 byte allocation');
    expect(s.steps.join('\n')).not.toContain('-Xmx');
  });

  it('最终 Invalid shaders 覆盖早期配置解析与 Suspected Mods 归因', () => {
    const log = [
      'java.lang.RuntimeException: Invalid config.json: bad json',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'net.minecraftforge.fml.ModLoadingException: Chamelemobs（chamelemobs）在done事件阶段遇到错误',
      '§7net.minecraft.server.ChainedJsonException: Invalid shaders/core/rendertype_cloak.json: The call m_166612_ is not cancellable.',
      'Caused by: org.spongepowered.asm.mixin.injection.callback.CancellationException: The call m_166612_ is not cancellable.',
      'Suspected Mods:',
      '\tChamelemobs (chamelemobs), Version: 2.2.0',
      '\tOculus (oculus), Version: 1.8.0',
      'Stacktrace:',
      '\tat TRANSFORMER/chamelemobs@2.2.0/com.awesomehippo.chamelemobs.client.CloakRenderType.register(CloakRenderType.java:63)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.shaderResource).toBe('shaders/core/rendertype_cloak.json');
    expect(e.shaderMod).toBe('chamelemobs');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.evidence).toContain('not cancellable');
    expect(s.steps.join('\n')).toContain('chamelemobs');
  });

  it('任意明确的 Link error 优先于早期配置警告并保留原始文案', () => {
    const log = [
      'ConfigFileTypeException: bad config',
      '[Render thread/ERROR]: Unreported exception thrown!',
      'java.lang.ExceptionInInitializerError: null',
      'Caused by: java.lang.IllegalStateException: Link error: [SFPEW] vertex shaders never write gl_Position',
      '\tat forge.fun.qu_an.minecraft.asyncparticles.client.core.particle.gpu_acceleration.opengl.ShaderCompiler.createShaderProgram(ShaderCompiler.java:48)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shader');
    expect(e.shaderMod).toBe('asyncparticles');
    expect(e.shaderLink).toContain('never write gl_Position');
    const s = buildSolution({ id: 'shader-compile-failed', title: 'x' }, e);
    expect(s.evidence).toContain('never write gl_Position');
  });

  it('最终 server tick NPE 覆盖早期 coremod loaded too early', () => {
    const log = [
      '[main/ERROR]: Critical problem: mixins.stellar_core_forge_asmmodparser.json:MixinASMModParser from owner stellar_core was loaded too early.',
      '---- Minecraft Crash Report ----',
      'Description: Exception in server tick loop',
      'java.lang.NullPointerException: Exception in server tick loop',
      '\tat codechicken.lib.util.ServerUtils.getPlayer(ServerUtils.java:29)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('server_tick_npe');
    expect(e.suspectPage).toBeUndefined();
    const s = buildSolution({ id: 'null-pointer-exception', title: 'x' }, e);
    expect(s.fault).toContain('ServerUtils');
  });

  it('被忽略的 ASM 库不覆盖最终缺类崩溃，且不点名无关 jar', () => {
    const log = [
      '[Client thread/ERROR]: There was a problem reading the entry META-INF/versions/9/module-info.class in the jar /runtime/lwjgl-lwjglx.jar - probably a corrupt zip',
      'java.lang.IllegalArgumentException',
      '---- Minecraft Crash Report ----',
      'Description: There was a severe problem during mod loading that has caused the game to fail',
      'cpw.mods.fml.common.LoaderException: java.lang.NoClassDefFoundError: DummyCore/Events/DummyEvent',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.missingClass).toBe('DummyCore.Events.DummyEvent');
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).not.toContain('lwjgl-lwjglx.jar');
    expect(s.evidence).toContain('DummyCore.Events.DummyEvent');
  });

  it('唯一 Errored 模组的缺类不归因于 mio.Wrapper 或无关 jutils', () => {
    const log = [
      'An error occurred trying to load an EventBusSubscriber com.example.srparasites.handlers.DebugHandler for modid srparasites',
      'java.lang.NoClassDefFoundError: com/example/srparasites/entity/Derived',
      '\tat net.minecraft.launchwrapper.LaunchClassLoader.findClass(LaunchClassLoader.java:191)',
      '\tat mio.Wrapper.main(Wrapper.java:21)',
      '---- Minecraft Crash Report ----',
      'Description: There was a severe problem during mod loading that has caused the game to fail',
      'net.minecraftforge.fml.common.LoaderException: java.lang.NoClassDefFoundError: com/example/srparasites/entity/Derived',
      '| LE    | srparasites | 1.0.0 | SRParasites-1.0.0.jar | None |',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerMod).toBe('srparasites');
    expect(e.mcInstalledDep).toBeUndefined();
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).toContain('srparasites');
    expect(s.evidence).toContain('SRParasites-1.0.0.jar');
    expect(s.fault).not.toContain('Wrapper');
  });

  it('唯一 Errored 模组不证明外部缺类属于它自己', () => {
    const log = [
      'java.lang.NoClassDefFoundError: external/api/Shared',
      '---- Minecraft Crash Report ----',
      'Description: There was a severe problem during mod loading that has caused the game to fail',
      'net.minecraftforge.fml.common.LoaderException: java.lang.NoClassDefFoundError: external/api/Shared',
      '| LE | examplemod | 1.0.0 | ExampleMod-1.0.0.jar | None |',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.missingCallerMod).toBe('examplemod');
    expect(e.ownModIncomplete).toBeUndefined();
  });

  it('崩溃报告后的引用文字不能冒充最终报告', () => {
    const log = [
      '[13:11:50] [Client thread/INFO]: [Bootstrap]: ---- Minecraft Crash Report ----',
      'Description: Exception in server tick loop',
      'java.lang.NullPointerException: Exception in server tick loop',
      '    at codechicken.lib.util.ServerUtils.getPlayer(ServerUtils.java:29)',
      '!!!Scroll up until you see the line with \'---- Minecraft Crash Report ----\'!!!',
      '    Mod List:',
      '    | LCHIJA | codechickenlib | **.**.**.** | CodeChickenLib-1.12.2-3.2.3.358-universal.jar | None |',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('server_tick_npe');
    expect(e.stClass).toBe('codechicken.lib.util.ServerUtils');
    expect(e.stMod).toBe('codechickenlib');
    expect(e.stJar).toBe('CodeChickenLib-1.12.2-3.2.3.358-universal.jar');
    expect(e.stVersion).toBeFalsy();
    const s = buildSolution({ id: 'null-pointer-exception', title: 'x' }, e);
    expect(s.fault).toContain('codechickenlib');
    expect(s.steps.join('\n')).not.toContain('**.**.**.**');
  });

  it('实时渲染崩溃的 Link error 覆盖前面的 JSON 配置警告', () => {
    const log = [
      'ConfigFileTypeException: bad config',
      '[Render thread/ERROR]: Unreported exception thrown!',
      'java.lang.ExceptionInInitializerError: null',
      'Caused by: java.lang.IllegalStateException: Link error: vertex output missing',
      '\tat example.shader.Compiler.create(Compiler.java:48)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shader');
    expect(e.priority).toBeUndefined();
    const s = buildSolution({ id: 'shader-compile-failed', title: 'x' }, e);
    expect(s.evidence).toContain('vertex output missing');
  });

  it('Fabric 未写范围的替换建议从冲突明细补全最低版本', () => {
    const log = [
      'NEG_HARD_DEP xaeroworldmap 1.47.2 {breaks openpartiesandclaims @ [0.32.4]}',
      "\t - 模组 'Combine 1.21.1 implementation' (combine-1-21-1) 0.0.1 需要 'Minecraft' (minecraft) 的 1.21.1 版本，但已经安装了的版本 26.1.2 不对！",
      "\t - 模组 'Xaero's World Map' (xaeroworldmap) 1.47.2 与 模组 'Open Parties and Claims' (openpartiesandclaims) 的 0.32.4 以下任意版本 不兼容，但已经安装了的版本是 0.27.5！",
      '确定了一种可能的解决方法：',
      "\t - 将 模组 'Xaero's World Map' (xaeroworldmap) 1.47.2 替换为与这一模组兼容的 任意版本：",
      '\t\t - openpartiesandclaims 0.27.5',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.fixReplace.want).toBe('0.32.4 及以上');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'x' }, e);
    expect(s.steps.join('\n')).toContain('0.32.4 及以上');
  });
});

describe('第 6 轮真实日志定向回归', () => {
  it('最终 GUI NPE 覆盖早期 JEI 链接错误，并从真实栈取模组', () => {
    const log = [
      'java.lang.NoSuchMethodError: void mezz.jei.api.registration.IRecipeRegistration.addIngredientInfo()',
      '\tat net.exmo.meteor_shower.compat.jei.ExJeiPlugin.registerRecipes(ExJeiPlugin.java:20) ~[eventbus-6.2.33.jar:?]',
      '---- Minecraft Crash Report ----',
      'Description: mouseClicked event handler',
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.world.inventory.Slot.m_7993_()" because "slot" is null',
      '\tat net.minecraft.world.inventory.Slot.m_7993_(Slot.java:1)',
      '\tat net.minecraft.client.gui.screens.inventory.InventoryScreen.handler$fmk000$taczaddon$onClick(InventoryScreen.java:2) ~[client.jar:?] {pl:mixin:APP:taczaddon.mixins.json:InventoryScreenMixin}',
      'Suspected Mods:',
      '\tTACZ-addon (taczaddon), Version: 1.1.6',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('runtime_npe');
    expect(e.runtimeMod).toBe('taczaddon');
    expect(e.runtimeFrame).toContain('InventoryScreen.handler$fmk000$taczaddon$onClick');
    expect(ENTITY_LABEL[e.type]).toBe('null-pointer-exception');
    const s = buildSolution({ id: 'null-pointer-exception', title: 'x' }, e);
    expect(s.evidence).toContain('InventoryScreen.handler$fmk000$taczaddon$onClick');
    expect(s.fault).toContain('TACZ-addon');
  });

  it('无真实模组归属的最终 NPE 不点名或建议移除相关模组', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.client.gl.ShaderProgram.addSampler(String, Object)" because "$$17" is null',
      '\tat net.minecraft.client.render.WorldRenderer.renderLayer(WorldRenderer.java:1629)',
      'Suspected Mods:',
      '\tExample Renderer (example_renderer), Version: 1.0.0',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'null-pointer-exception', title: 'x' }, e);
    expect(s.fault).toContain('未能确认具体模组');
    expect(s.steps.join('\n')).not.toContain('移出 相关模组');
    expect(s.notes.join('\n')).toContain('不能凭空点名模组');
  });

  it('NeoForge 跳过 Fabric jar 且客户端缺类时按加载器版本与混装处理', () => {
    const log = [
      'Loading Minecraft 1.21.1 with NeoForge 21.1.249',
      'Skipping jar. File mods/example-fabric-1.0.jar is a Fabric mod and cannot be loaded',
      'Skipping jar. File mods/other-fabric-2.0.jar is a Fabric mod and cannot be loaded',
      "Mod ID: 'demo', Requested by: 'demo', Expected range: '[21.1.262,)', Actual version: '21.1.249'",
      "Mod ID: 'minecraft', Requested by: 'demo', Expected range: '[1.21.1,)', Actual version: '[MISSING]'",
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      'Caused by: java.lang.NoClassDefFoundError: net.minecraft.client.gui.screens.LoadingOverlay',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    expect(e.skippedWrongLoader).toHaveLength(2);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('NeoForge 版本不满足要求');
    expect(s.fault).toContain('2 个 Fabric jar');
    expect(s.steps.join('\n')).toContain('LoadingOverlay');
    expect(s.steps.join('\n')).not.toContain('安装 minecraft');
  });

  it('模块名重复覆盖早期缺前置', () => {
    const log = [
      "Mod ID: 'create', Requested by: 'gl4esstencilfix', Expected range: '[0.5,)', Actual version: '[MISSING]'",
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      'Caused by: java.lang.module.ResolutionException: Module caffeine.coroutines reads more than one module named Reflect',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('module_name_conflict');
    expect(e.duplicateModuleName).toBe('Reflect');
    expect(ENTITY_LABEL[e.type]).toBe('resolutionexception');
    const s = buildSolution({ id: 'resolutionexception', title: 'x' }, e);
    expect(s.evidence).toContain('reads more than one module named Reflect');
  });

  it('最终 JNA libc 失败优先于早期 SDL 缺类', () => {
    const log = [
      'java.lang.NoClassDefFoundError: org.lwjgl.sdl.SDLPlatform',
      '---- Minecraft Crash Report ----',
      'Description: Loading JNA',
      'java.lang.ExceptionInInitializerError: Exception java.lang.UnsatisfiedLinkError: library "libc.so.6" not found',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mobile_libc_jna');
    expect(e.suspectPage).toBe('native-link-libc-so');
    const s = buildSolution({ id: 'native-link-libc-so', title: 'x' }, e);
    expect(s.evidence).toContain('libc.so.6');
  });

  it('最终致命 Accessor Mixin 覆盖明确不影响主游戏的 JNA 警告', () => {
    const log = [
      '[main/ERROR]: This won\'t cause any issues to the main game process, just Crash Assistant won\'t popup after crash.',
      'Caused by: java.lang.UnsatisfiedLinkError: library "libc.so.6" not found',
      'java.lang.UnsupportedClassVersionError: class file version 69.0',
      '[main/FATAL]: Mixin apply for mod entity_model_features failed entity_model_features.mixins.json:accessor.MinecraftClientAccessor from mod entity_model_features -> net.minecraft.client.Minecraft: org.spongepowered.asm.mixin.gen.throwables.InvalidAccessorException No candidates were found matching deltaTracker:Lnet/minecraft/client/DeltaTracker$Timer; in net/minecraft/client/Minecraft',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('entity_model_features');
    expect(e.accessorField).toBe('deltaTracker');
    expect(e.missingClass).toBeUndefined();
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.evidence).toContain('deltaTracker');
    expect(s.steps.join('\n')).not.toContain('CrashAssistantTransformationService');
    expect(s.notes.join('\n')).toContain('不影响主游戏进程');
  });

  it('最终报告直接 NPE 覆盖早期 Mixin 失败', () => {
    const log = [
      '[main/FATAL]: Mixin apply failed example.mixins.json:demo.Broken',
      'org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: missing value',
      '\tat com.example.Demo.onTick(Demo.java:10) ~[demo:1.0.0]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('runtime_npe');
    expect(e.runtimeMod).toBe('demo');
    expect(e.runtimeModConfirmed).toBe(true);
  });

  it('最终 Vulkan 管线编译失败覆盖早期 401', () => {
    const log = [
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      "java.util.concurrent.CompletionException: java.lang.IllegalStateException: VK_ERROR_UNKNOWN: Can't compile pipeline minecraft:pipeline/oit_test",
      'Caused by: java.lang.IllegalStateException: VK_ERROR_UNKNOWN: Can\'t compile pipeline minecraft:pipeline/oit_test',
      '\tat com.mojang.renderpearl.backend.vulkan.VulkanRenderPipeline.compile(VulkanRenderPipeline.java:290)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('render_pipeline_compile');
    expect(e.pipelineId).toBe('minecraft:pipeline/oit_test');
    const s = buildSolution({ id: 'vulkan', title: 'Vulkan' }, e);
    expect(s.evidence).toContain('oit_test');
    expect(s.evidence).not.toContain('401');
  });

  it('最终配置读取异常覆盖早期 401 和 Mixin 警告', () => {
    const log = [
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      'Mixin apply failed example.mixins.json:Broken',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: Cannot get config value before config is loaded.',
      '\tat TRANSFORMER/minecraft@1.21.1/net.minecraft.client.renderer.texture.TextureAtlas.handler$bdh000$ramization$maybeTrimCache(TextureAtlas.java:2545)',
      '---- Minecraft Crash Report ----',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('config_early');
    expect(e.modId).toBe('ramization');
    expect(e.authError).toBeUndefined();
  });

  it('按键 NPE 证据保留日志里的真实方法名', () => {
    const log = [
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.client.multiplayer.ClientPacketListener.m_6198_()" because the return value of "net.minecraft.client.Minecraft.m_91403_()" is null',
      '\tat net.minecraftforge.network.simple.SimpleChannel.sendToServer(SimpleChannel.java:87)',
      '\tat net.mcreator.demo.init.DemoKeyMappings$5.m_7249_(DemoKeyMappings.java:86)',
      '\tat net.minecraft.client.KeyMapping.m_90837_(KeyMapping.java:54)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'null-pointer-exception', title: 'NPE' }, e);
    expect(s.evidence).toContain('m_6198_()');
    expect(s.evidence).not.toContain('m_104910_()');
  });

  it('Cacio 方案只使用日志确认的 Minecraft 版本', () => {
    const log = [
      'FCL Version Code: 1327',
      'JAVA_HOME=/runtime/jre25',
      'Working directory: /game/versions/26.4-NeoForge',
      'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
      '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:52)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'launcher-launch-failed', title: 'launch' }, e);
    expect(e.mcVersion).toBe('26.4-NeoForge');
    expect(s.steps.join('\n')).toContain('26.4-NeoForge');
    expect(s.steps.join('\n')).not.toContain('26.3');
  });

  it('安装器缓存 Miss 且日志未结束时不判成核心 jar 缺失', () => {
    const log = [
      'MainClass: net.minecraftforge.installertools.ConsoleTool',
      '/cache/client-slim.jar Missing',
      '/cache/client-extra.jar Missing',
      'Slim Cache Miss',
      'Extra Cache Miss',
      'Splitting:',
      '  Data  META-INF/MANIFEST.MF',
      '  Slim  example.class',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.incompleteForgeInstall).toBe(true);
    expect(e.type).toBeUndefined();
  });

  it('javaagent 主类缺失不被误判为渲染器退出码 6', () => {
    const log = [
      'Renderer: Krypton Wrapper',
      'Exception in thread "main" java.lang.ClassNotFoundException: com.mio.libpatcher.MainAgent',
      '*** java.lang.instrument ASSERTION FAILED ***: "success" with message invokeJavaAgentMainMethod failed',
      'FATAL ERROR in native method: processing of -javaagent failed, processJavaStart failed',
      'OpenJDK exited with code : 6',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'jvm-instrument-assert', title: 'agent' }, e);
    expect(e.type).toBe('jvm_instrument');
    expect(s.fault).toContain('com.mio.libpatcher.MainAgent');
    expect(s.steps.join('\n')).toContain('-javaagent');
    expect(s.steps.join('\n')).not.toContain('MobileGlues');
  });

  it('最终注入失败覆盖早期非致命访问器失败', () => {
    const log = [
      '[main/ERROR]: Mixin apply for mod accessories failed accessories-common.mixins.json:GameRulesAccessor from mod accessories -> net.minecraft.world.rule.GameRules: InvalidAccessorException No candidates were found matching register',
      'org.spongepowered.asm.mixin.gen.throwables.InvalidAccessorException: No candidates were found matching register in net/minecraft/world/rule/GameRules for accessories-common.mixins.json:GameRulesAccessor from mod accessories->@Invoker[METHOD_PROXY]::accessories$register',
      'net.fabricmc.loader.impl.FormattedException: java.lang.RuntimeException: Mixin transformation of net.minecraft.client.MinecraftClient failed',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Callback method twilightforest$initMagicPaintingTextureManager in twilightforest.mixins.json:MinecraftMixin from mod twilightforest failed injection check, (0/1) succeeded. Scanned 0 target(s). No refMap loaded.',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'Mixin' }, e);
    expect(e.modId).toBe('twilightforest');
    expect(e.injectionFailed).toBe(true);
    expect(s.fault).toContain('twilightforest');
    expect(s.fault).not.toContain('accessories');
  });

  it('remappable @Shadow 配置错误压过前面的目标类缺失警告', () => {
    const log = [
      '[mixin/WARN]: @Mixin target net.dries007.tfc.common.blocks.wood.TFCLeavesBlock was not found moreculling.neoforge.mixins.json:compat.TFCLeavesBlockMixin from mod moreculling',
      '[mixin/ERROR]: controlify.mixins.json:feature.virtualmouse.snapping.AbstractRecipeBookScreenMixin from mod controlify: Found a remappable @Shadow annotation on getRecipeBookComponent',
      'org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: Found a remappable @Shadow annotation on getRecipeBookComponent',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'Mixin' }, e);
    expect(e.type).toBe('mixin_remappable_shadow');
    expect(e.modId).toBe('controlify');
    expect(s.evidence).toContain('getRecipeBookComponent');
    expect(s.notes.join('\n')).not.toContain('entrypoint');
  });

  it('crash report 汇总字段不覆盖直接缺类，并按包片段纠正模组 id', () => {
    const log = [
      '\t- btw 3.1.1',
      '---- Minecraft Crash Report ----',
      'Description: Updating screen events',
      'java.lang.NoClassDefFoundError: cn/only317/btw/cursed/bootstrap/License',
      '\tat knot//cn.only317.btw.cursed.gate.ActivationScreen.method_1027(ActivationScreen.java:24)',
      '\tSuspicious classes: ~~ERROR~~ NoSuchFieldException: classes',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.missingClass).toBe('cn.only317.btw.cursed.bootstrap.License');
    expect(e.missingCallerMod).toBe('btw');
    expect(e.linkKind).toBeUndefined();
  });

  it('普通 Fabric 的 KnotClassLoader 提示不误判为 Kilt', () => {
    const log = [
      '警告: KnotClassLoader, you fool! Loading me was a grave mistake.',
      'Caused by: java.lang.ClassNotFoundException: cn.only317.btw.cursed.bootstrap.License',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    expect(extractEntities(log).type).not.toBe('kilt_hybrid');
  });

  it('早期坏 jar 不阻止最终 MixinTransformerError 提取注入方', () => {
    const log = [
      'File mods\\aerosoundfix-1.0.0.jar is a Fabric mod and cannot be loaded',
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Redirector redirectHandleCollisions()V in imm_ptl.mixins.json:common.collision.MixinEntity from mod immersive_portals_core failed injection check, (0/1) succeeded.',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'Mixin' }, e);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('immersive_portals_core');
    expect(s.fault).toContain('immersive_portals_core');
  });

  it('实时致命 NPE 不把后面的后台异常栈归给自己', () => {
    const log = [
      '[Render thread] [net.minecraft.client.Minecraft/FATAL]: Unreported exception thrown!',
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.client.player.LocalPlayer.m_6117_()" because "this.f_91074_" is null',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.client.Minecraft.m_91279_(Minecraft.java:1957)',
      '',
      'java.lang.NullPointerException: Cannot invoke "java.lang.ClassLoader.getResourceAsStream(String)" because the return value of "java.lang.Class.getClassLoader()" is null',
      '\tat TRANSFORMER/bagus_lib@1.20.1-5.6.1/bagu_chan.bagus_lib.util.TierHelper.getSuporterContents(TierHelper.java:38)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'null-pointer-exception', title: 'NPE' }, e);
    expect(e.type).toBe('runtime_npe');
    expect(e.runtimeLive).toBe(true);
    expect(e.runtimeModConfirmed).toBeUndefined();
    expect(s.fault).not.toContain('bagus_lib');
    expect(s.evidence).toContain('Unreported exception thrown!');
  });

  it('GLFW 全部配置失败时列出实际尝试版本', () => {
    const log = [
      'Trying GL version 4.6',
      'GLFW: Failed to create window context!',
      'Trying GL version 3.3',
      'GLFW: Failed to create window context!',
      'Failed to find any valid GLFW profile. null',
      'Caused by: java.lang.IllegalStateException: Failed to create a GLFW window with any profile',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'opengl-glfw', title: 'GLFW' }, e);
    expect(e.type).toBe('glfw_profile');
    expect(s.evidence).toContain('4.6、3.3');
  });

  it('同一模组内部类型转换失败不编造第二个模组', () => {
    const log = [
      'java.lang.ClassCastException: class com.yakumosakura.yakumoblade.item.TouHouMaid cannot be cast to class net.minecraft.world.item.crafting.Ingredient (com.yakumosakura.yakumoblade.item.TouHouMaid is in module yakumoblade@10-SST)',
      '\tat TRANSFORMER/yakumoblade@10-SST/com.yakumosakura.yakumoblade.registry.YakumoBladeItemTier.m_6282_(YakumoBladeItemTier.java:54)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'classcastexception', title: 'cast' }, e);
    expect(s.fault).toContain('yakumoblade 内部类型转换失败');
    expect(s.fault).not.toContain('yakumoblade 与 yakumoblade');
  });

  it('早期致命模组元数据错误不被后续 Mixin 覆盖', () => {
    const log = [
      '[Render thread/FATAL] (ModLoader) Failed to initialize mod containers',
      'net.minecraftforge.fml.ModLoadingException: mods.toml missing metadata for modid nodeslib',
      '[Render thread/FATAL] (mixin) Mixin apply failed valkyrienskies-common.mixins.json:mod_compat.create.client.trackOutlines.MixinTrackBlockOutline',
      'org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mod_metadata');
    expect(e.mixinApplyFailed).not.toBe(true);
  });

  it('无效堆参数不断言 32 位 Java，也不生成具体内存建议', () => {
    const log = ['Invalid maximum heap size: -Xmx4500m', 'The specified size exceeds the maximum representable size', 'Could not create the Java Virtual Machine.'].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'jvm-option-invalid', title: 'x' }, e);
    expect(s.evidence).toContain('不能据此断定 Java 位数');
    expect(s.steps.join('\n')).not.toContain('1536M');
    expect(s.notes.join('\n')).not.toContain('32 位 Java 装不下');
  });

  it('GUI 管线失败不硬编码日志未出现的渲染器', () => {
    const log = ['IllegalStateException: Failed to find or load pipeline minecraft:pipeline/gui_default'].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'render-pipeline-missing', title: 'x' }, e);
    expect(s.steps.join('\n')).not.toContain('MobileGlues');
    expect(s.fault).toContain('gui_default');
  });

  it('Touhou Little Maid 缺类识别提供方并从模组表纠正调用方 jar 名', () => {
    const log = [
      'Loading Minecraft 1.20.1 with Forge 47.4.10',
      'huajian-jianzhi-1.0.0.jar | huajian | 1.0.0 | FORGE',
      'Description: Ticking server',
      '\tat TRANSFORMER/huajian@1.0.0/com.huajian.HuajianMod.onServerTick(HuajianMod.java:179)',
      'java.lang.NoClassDefFoundError: com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid',
      '---- Minecraft Crash Report ----',
      'java.lang.NoClassDefFoundError: com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid',
      'Caused by: java.lang.ClassNotFoundException: com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.loaderName).toBe('Forge');
    expect(e.missingCallerMod).toBe('huajian');
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).toContain('Touhou Little Maid');
    expect(s.fault).not.toContain('github 包');
    expect(s.steps.join('\n')).toContain('加载器（Forge）');
    expect(s.steps.join('\n')).not.toContain('加载器（NeoForge）');
    expect(s.steps.join('\n')).toContain('进入世界后的服务端 tick');
  });
});

describe('第十批真实日志回归：最终异常与归属', () => {
  const solve = (log, page = 'runtimeexception') => {
    const e = extractEntities(log);
    return { e, s: buildSolution({ id: page, title: 'x' }, e) };
  };

  it('最终模型层缺失覆盖早期文件锁', () => {
    const { e, s } = solve([
      'WritingException: Another program is using cache.sha256',
      'Reported exception thrown!',
      'net.minecraft.ReportedException: Rendering overlay',
      'Caused by: java.lang.IllegalArgumentException: Failed to create model for minecraft:wandering_trader',
      'Caused by: java.lang.IllegalArgumentException: No model for layer opposing_force:dicer_head#main',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.client.model.geom.EntityModelSet.createMobHeadRenderers(EntityModelSet.java:17)',
      '\tat TRANSFORMER/opposing_force@2.0.3/com.unusualmodding.opposing_force.client.renderer.blocks.MobHeadBlockEntityRenderer.createMobHeadRenderers(MobHeadBlockEntityRenderer.java:64)',
    ].join('\n'), 'modelblockdefinition-missingvariantexception');
    expect(e.type).toBe('model_layer_missing');
    expect(e.modId).toBe('opposing_force');
    expect(s.fault).toContain('dicer_head#main');
    expect(s.steps.join(' ')).not.toContain('sha256');
  });

  it(' Fabric jar 与真实缺前置分开处理', () => {
    const { e, s } = solve([
      'Skipping jar. File mods/Axiom.jar is a Fabric mod and cannot be loaded',
      "Mod ID: 'knightlib', Requested by: 'olympusmythology', Expected range: '[2.0.1,)', Actual version: '[MISSING]'",
    ].join('\n'), 'mod-dependency-missing');
    expect(e.type).toBe('missing_dep');
    expect(s.fault).toContain('knightlib');
    expect(s.steps.join(' ')).toContain('olympusmythology');
    expect(s.steps.join(' ')).not.toContain('通常就不用另装');
  });

  it('三个 NeoForge API 缺失同时列出且不写错异常类型', () => {
    const { e, s } = solve([
      'Failed to create mod instance. ModID: jade',
      'java.lang.NoClassDefFoundError: net/neoforged/neoforge/client/event/CustomizeGuiOverlayEvent$BossEventProgress',
      'Failed to create mod instance. ModID: xaerominimap',
      'java.lang.NoClassDefFoundError: net/neoforged/neoforge/client/event/RegisterGuiLayersEvent',
      'Failed to create mod instance. ModID: xaeroworldmap',
      'java.lang.NoClassDefFoundError: net/neoforged/neoforge/client/gui/GuiLayer',
      'Failed to wait for future Mod Construction',
    ].join('\n'), 'classnotfoundexception');
    expect(e.apiCallers).toEqual(['jade', 'xaerominimap', 'xaeroworldmap']);
    expect(s.evidence).toContain('RegisterGuiLayersEvent');
    expect(s.evidence).not.toContain('ClassNotFoundException');
  });

  it('语言键 fatal 覆盖早期 Mixin target 警告', () => {
    const { e, s } = solve([
      '@Mixin target mezz.jei.api.RenderHelper was not found',
      'Caused by: java.lang.NullPointerException: No language key provided for carpet.rule.lmsElytraRecipe.desc',
      '\tat knot//cn.nm.lms.carpetlmsaddition.Mod.onGameStarted(Mod.java:77)',
    ].join('\n'));
    expect(e.type).toBe('language_key_missing');
    expect(e.modId).toBe('lms');
    expect(s.evidence).toContain('Mod.onGameStarted');
    expect(s.steps.join(' ')).not.toContain('mezz');
  });

  it('最终 Mixin transformation 覆盖早期 ViaBedrock 字段错误', () => {
    const { e, s } = solve([
      "java.lang.NoSuchFieldError: Class com.viaversion.ServerboundPackets26_1 does not have member field 'com.viaversion.ServerboundPackets26_1 DEBUG_SAMPLE_SUBSCRIPTION'",
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.RuntimeException: Mixin transformation of net.minecraft.class_287 failed',
      'Mixin apply for mod litematicapass failed litematicapass.mixins.json:BufferBuilderWidenMixin -> net.minecraft.class_287',
    ].join('\n'), 'mixin-apply-failed');
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('litematicapass');
    expect(s.evidence).toContain('class_287');
    expect(s.evidence).not.toContain('ViaBedrock');
  });

  it('只有可选 Mixin 类探测时不推断模组或前置', () => {
    const { e, s } = solve([
      '[main] [mixin/WARN]: Error loading class: dev/emi/emi/VanillaPlugin (java.lang.ClassNotFoundException: dev.emi.emi.VanillaPlugin)',
      '# Process exited with status: exit code: 0xffffffff',
    ].join('\n'), 'log-truncated');
    expect(e.type).toBe('log_truncated');
    expect(e.modId).toBeUndefined();
    expect(s.steps.join(' ')).not.toContain('portingdeadmods');
  });

  it('着色器失败不把 GL 与 GLES 版本当作已证明不匹配', () => {
    const { e, s } = solve([
      'Renderer: MobileGlues',
      'Failed to load required shader programs',
      'minecraft:pipeline/oit_test',
      'customGLVersion: 3.2.0',
      'OpenGL ES 3.2 (320)',
      '# Process exited with status: exit code: -1',
    ].join('\n'), 'runtimeexception');
    expect(e.type).toBe('required_shaders');
    expect(s.steps.join(' ')).not.toContain('现在是 当前版本');
    expect(s.steps.join(' ')).toContain('不能直接比较');
  });

  it('实时最终 NPE 覆盖配置写入警告并从 TRANSFORMER 取模组', () => {
    const { e, s } = solve([
      'WritingException: config.json is used by another process',
      'Unreported exception thrown!',
      'java.lang.NullPointerException: in is null',
      '\tat TRANSFORMER/iceandfire@2.1.13/com.github.alexthe666.iceandfire.client.model.util.TabulaModelHandlerHelper.getModelJsonStream(TabulaModelHandlerHelper.java:27)',
    ].join('\n'), 'null-pointer-exception');
    expect(e.type).toBe('runtime_npe');
    expect(e.runtimeMod).toBe('iceandfire');
    expect(s.fault).not.toContain('alexthe666');
  });

  it('直接 IncompatibleClassChangeError 不被 Suspected Mod 调用关系覆盖', () => {
    const { e, s } = solve([
      '---- Minecraft Crash Report ----',
      'Description: mouseClicked event handler',
      'java.lang.IncompatibleClassChangeError: null',
      '\tat com.xiaoxiang.cultivation.entity.npc.CultivatorTrades.priceForInvItem(CultivatorTrades.java:357) ~[xiaoxiang_cultivation-0.3.377.jar%23440!/:0.3.377]',
    ].join('\n'), 'incompatibleclasschangeerror');
    expect(e.type).toBe('linkage');
    expect(e.finalAttributedMod).toBe('xiaoxiang_cultivation');
    expect(s.suspectPage).toBeUndefined();
    expect(s.fault).toContain('xiaoxiang_cultivation');
    expect(s.steps.join(' ')).not.toContain('fancymenu');
  });

  it('本体类缺失使用客户端 jar 页面', () => {
    const { e } = solve([
      "Mod ID: 'minecraft', Requested by: 'example', Expected range: '[1.21.1]', Actual version: '[MISSING]'",
      'java.lang.NoClassDefFoundError: net/minecraft/client/gui/screens/LoadingOverlay',
    ].join('\n'), 'classnotfound-vanilla-version');
    expect(e.suspectPage).toBe('classnotfound-vanilla-version');
  });

  it('最终配置早读从真实调用帧提取 tacz', () => {
    const { e, s } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: Cannot get config value before config is loaded.',
      '\tat TRANSFORMER/neoforge@21.1.268/net.neoforged.neoforge.common.ModConfigSpec$ConfigValue.get(ModConfigSpec.java:1222)',
      '\tat TRANSFORMER/tacz@1.2.0/com.tacz.guns.client.input.CrawlKey.onCrawlHoldingInput(CrawlKey.java:51)',
    ].join('\n'), 'illegal-state-config-not-loaded');
    expect(e.type).toBe('config_early');
    expect(e.modId).toBe('tacz');
    expect(s.evidence).toContain('CrawlKey');
  });

  it('Mixin ModifyArg 证据保留期望类型与实际第 0 参类型', () => {
    const { e, s } = solve([
      '[Render thread/FATAL]: Mixin apply for mod diorama failed diorama.mixins.json:ClientPacketListenerMixin from mod diorama -> net.minecraft.client.multiplayer.ClientPacketListener',
      'InvalidInjectionException: Specified index 0 for @ModifyArg is invalid for args (Lnet/minecraft/client/multiplayer/chat/ChatListener;Lnet/minecraft/network/chat/Component;), expected Lnet/minecraft/network/chat/Component; on net/minecraft/client/multiplayer/ClientPacketListener::diorama$linkSharedWaypoint',
    ].join('\n'), 'mixin-apply-failed');
    expect(e.modId).toBe('diorama');
    expect(s.evidence).toContain('Component');
    expect(s.evidence).toContain('实际是 net.minecraft.client.multiplayer.chat.ChatListener');
    expect(s.evidence).toContain('diorama$linkSharedWaypoint');
  });

  it('游戏内 Forge 渲染链接错误带实际版本和 OptiFine 排查', () => {
    const { e, s } = solve([
      'OptiFineTweaker',
      '[Server thread/INFO]: 7891加入了游戏',
      'java.lang.NoSuchMethodError: void net.minecraftforge.client.gui.overlay.ForgeGui.renderSelectedItemName(net.minecraft.client.gui.GuiGraphics, int)',
      '\tat net.minecraftforge.client.gui.overlay.ForgeGui.lambda$render$0(ForgeGui.java:126) ~[forge-1.20.1-47.4.9-universal.jar%23151!/:?]',
    ].join('\n'), 'nosuchmethoderror');
    expect(e.hostVer).toBe('1.20.1-47.4.9');
    expect(s.fault).toContain('47.4.9');
    expect(s.steps.join(' ')).toContain('OptiFine');
    expect(s.steps.join(' ')).not.toContain('注册表扫描');
  });

  it('语言键缺失不指向着色器页面', () => {
    const { e } = solve([
      'Caused by: java.lang.NullPointerException: No language key provided for carpet.rule.demo.desc',
      '\tat knot//cn.example.demo.Mod.onGameStarted(Mod.java:10)',
    ].join('\n'));
    expect(e.type).toBe('language_key_missing');
    expect(ENTITY_LABEL[e.type]).toBe('null-pointer-exception');
  });

  it('Mod Menu 可选更新检查失败不当作进程退出根因', () => {
    const { e, s } = solve([
      '[ModMenu/Update Checker/Fabric Loader] [Mod Menu/Fabric Update Checker/ERROR]: Failed Fabric Loader update check!',
      'javax.net.ssl.SSLHandshakeException: Remote host terminated the handshake',
      '\tat java.net.http/jdk.internal.net.http.HttpClientImpl.send(HttpClientImpl.java:960)',
      '\tat java.base/java.lang.VirtualThread.run(VirtualThread.java:329)',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n'), 'process-exit');
    expect(e.type).toBe('process_exit');
    expect(e.netError).toBeUndefined();
    expect(s.fault).not.toContain('SSLHandshakeException');
  });

  it('merged by 冲突同时提取两个真实模组和注入方法', () => {
    const { e, s } = solve([
      '@Redirect conflict. Skipping imm_ptl.mixins.json:common.collision.MixinEntity from mod immersive_portals_core->@Redirect::handle, already redirected by sable.mixins.json:EntityMixin from mod sable',
      'Mixin apply for mod sable failed sable.mixins.json:player_standup.PlayerMixin from mod sable -> net.minecraft.world.entity.player.Player',
      'InvalidInjectionException @At("INVOKE") on net/minecraft/world/entity/player/Player::sable$move cannot inject into net/minecraft/world/entity/player/Player::canFit(Lnet/minecraft/world/entity/Pose;)Z merged by qouteall.imm_ptl.core.mixin.common.collision.MixinPlayer_Collision with priority 1000',
      '# Process exited with status: exit code: 1',
    ].join('\n'), 'mixin-apply-failed');
    expect(e.modId).toBe('sable');
    expect(e.mergedConflictMod).toBe('immersive_portals_core');
    expect(e.mergedTargetMethod).toBe('canFit');
    expect(s.fault).toContain('sable 与 immersive_portals_core');
    expect(s.steps.join(' ')).toContain('canFit');
    expect(s.steps.join(' ')).toContain('碰撞 Mixin');
  });

  it('本体 jar 未加载使用独立实体而非普通缺前置', () => {
    const { e } = solve([
      "Mod ID: 'minecraft', Requested by: 'example', Expected range: '[1.21.1]', Actual version: '[MISSING]'",
      'java.lang.NoClassDefFoundError: net/minecraft/client/gui/screens/LoadingOverlay',
    ].join('\n'), 'classnotfound-vanilla-version');
    expect(e.type).toBe('game_jar_missing');
    expect(e.suspectPage).toBe('classnotfound-vanilla-version');
    expect(ENTITY_LABEL[e.type]).toBe('classnotfoundexception');
  });

  it('Fabric 多项依赖保留 Minecraft、前置高低范围与全部互斥组合', () => {
    const { e, s } = solve([
      'Immediate reason: [HARD_DEP litematica 0.24.3 {depends minecraft @ [>=1.21.9 <=1.21.10]}]',
      "模组 'Litematica' (litematica) 0.24.3 需要 'Minecraft' (minecraft) 的 从 1.21.9（含）到 1.21.10（含）的任意版本，但已经安装了的版本 1.21.1 不对！",
      "模组 'Harvest with ease' (harvest) 9.4.0 需要 模组 'Cobweb' (cobweb) 的 从 1.4.0（含）到 2-（不含）的任意版本，但已经安装了的版本 2.0.0 不对！",
      "模组 'Litematica Printer' (litematica-printer) 1.2.2-test5 需要 'Minecraft' (minecraft) 的 1.20.4 版本，但已经安装了的版本 1.21.1 不对！",
      "模组 'Fast Noise' (zfastnoise) 1.1.1 与 模组 'Moonrise' (moonrise) 的 任意版本 不兼容，但已经安装了的版本是 1.1.2！",
    ].join('\n'), 'fabric-incompatible');
    expect(e.type).toBe('dep_version_mismatch');
    expect(e.dependencyIssues).toHaveLength(4);
    expect(e.dependencyIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ requester: 'litematica', target: 'minecraft', actual: '1.21.1' }),
      expect.objectContaining({ requester: 'harvest', target: 'cobweb', actual: '2.0.0' }),
    ]));
    expect(e.modIncompatibilities[0]).toMatchObject({ requester: 'zfastnoise', target: 'moonrise', relation: 'breaks' });
    expect(s.steps.join(' ')).toMatch(/降级 harvest/);
    expect(s.steps.join(' ')).toContain('路线互斥');
    expect(s.steps.join(' ')).toContain('litematica-printer');
  });

  it('最终 VerifyError 压过配置警告并从注入方法确认模组', () => {
    const { e, s } = solve([
      '[main/WARN]: Failed to load JSON resource',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'java.lang.VerifyError: Expecting a stack map frame',
      'Location: org.example.sky.Precipitation.reportRGB',
      '\tat net.minecraft.client.Level.redirect$abc$sky$dsurround_skyColor(Level.java:10)',
    ].join('\n'), 'verifyerror');
    expect(e.type).toBe('verify_error');
    expect(e.verifyOwner).toBe('dsurround');
    expect(e.suspectPage).toBeUndefined();
    expect(s.fault).toContain('reportRGB');
    expect(s.evidence).toContain('Precipitation.reportRGB');
  });

  it('语言提供器与明确模组不兼容同时列为致命加载原因', () => {
    const { e, s } = solve([
      'Missing language kotlinforforge version [5.3,) wanted by create-ultimine.jar',
      "Mod 'create_radar' is incompatible with 'cbcatfix', versions: '(,1.1.4]'; Version found: '1.1.0'",
      'File mods\\wrong-loader.jar is a Fabric mod and cannot be loaded',
    ].join('\n'), 'mod-loading-failed');
    expect(e.type).toBe('fatal_mod_combo');
    expect(e.languageNeed).toMatchObject({ provider: 'kotlinforforge', minimum: '5.3' });
    expect(e.explicitConflict).toMatchObject({ a: 'create_radar', b: 'cbcatfix', actual: '1.1.0' });
    expect(e.secondarySkippedJars).toEqual(['wrong-loader.jar']);
    expect(s.evidence).toContain('kotlinforforge');
    expect(s.steps.join(' ')).toContain('cbcatfix');
  });

  it('最终提供器 InternalError 包含完整类型转换与专用页面', () => {
    const { e, s } = solve([
      'java.net.SocketException: Connection reset',
      'java.lang.InternalError: cannot create instance of org.example.crypto.Mappings : ClassCastException: org.example.crypto.Mappings cannot be cast to org.example.crypto.Base',
      '\tat net.minecraft.server.Main.main(Main.java:10)',
    ].join('\n'), 'classcastexception');
    expect(e.type).toBe('provider_internal_cast');
    expect(e.providerCastRaw).toContain('cannot be cast to org.example.crypto.Base');
    expect(ENTITY_LABEL[e.type]).toBe('classcastexception');
    expect(s.steps.length).toBeGreaterThan(2);
  });

  it('Mixin 过早加载提取配置、注入类、目标和加载顺序证据', () => {
    const { e, s } = solve([
      'Mixin prepare failed preparing HermitageRailMixin in xiuxian_ui_compat.mixins.json',
      'Critical problem: xiuxian_ui_compat.mixins.json:HermitageRailMixin target cn.example.hermitage.HermitageScreen was loaded too early.',
    ].join('\n'), 'mixin-apply-failed');
    expect(e.type).toBe('mixin_early_load');
    expect(e.mixinName).toBe('HermitageRailMixin');
    expect(e.modId).toBe('xiuxian_ui_compat');
    expect(e.targetClass).toBe('cn.example.hermitage.HermitageScreen');
    expect(s.evidence).toContain('HermitageRailMixin');
    expect(s.fault).toContain('加载顺序');
  });

  it('多个 jar 权限失败全部进入方案', () => {
    const { e, s } = solve([
      'FileNotFoundException: /mods/alpha.jar (Permission denied)',
      'Error analyzing [mods/alpha.jar] Permission denied',
      'Error analyzing [mods/beta.jar] Permission denied',
      'Incompatible mods found!',
    ].join('\n'), 'access-disk');
    expect(e.accessDeniedJars).toEqual(['alpha.jar', 'beta.jar']);
    expect(s.fault).toContain('多个 jar');
    expect(s.evidence).toContain('beta.jar');
    expect(s.steps.join(' ')).toContain('全部 jar');
  });

  it('NeoForge 已安装前置版本不满足时优先于被跳过的 Fabric jar', () => {
    const { e, s } = solve([
      "Mod ID: 'cobblemon', Requested by: 'cobblesafari', Expected range: '[1.8.0,1.9)', Actual version: '1.7.3+1.21.1'",
      'File mods\\wrong-loader.jar is a Fabric mod and cannot be loaded',
    ].join('\n'), 'fabric-incompatible');
    expect(e.type).toBe('dep_version_mismatch');
    expect(e.deps[0]).toMatchObject({ actual: '1.7.3+1.21.1', missing: false });
    expect(e.secondarySkippedJars).toEqual(['wrong-loader.jar']);
    expect(s.steps.join(' ')).toContain('wrong-loader.jar');
    expect(s.evidence).toContain('1.7.3+1.21.1');
  });

  it('最终配置空指针使用直接栈中的注入模组归属', () => {
    const { e, s } = solve([
      '[main/ERROR]: UnsupportedClassVersionError: unsupported major.minor version',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'java.lang.NullPointerException: Cannot read field "compat" because "example.rain.ConfigManager.config" is null',
      '\tat net.minecraft.client.SpriteLoader.modify$abc$particlerain$register(SpriteLoader.java:10) {mixin from mod particlerain}',
      '\tat net.minecraft.client.SpriteLoader.run(SpriteLoader.java:20)',
    ].join('\n'), 'null-pointer-exception');
    expect(e.type).toBe('config_init_npe');
    expect(e.modId).toBe('particlerain');
    expect(e.runtimeModConfirmed).toBe(true);
    expect(ENTITY_LABEL[e.type]).toBe('null-pointer-exception');
    expect(s.fault).toContain('particlerain');
    expect(s.evidence).toContain('ConfigManager.config');
  });

  it('hs_err 的 LWJGL JIT 顶层帧保留可读模组调用链', () => {
    const { e, s } = solve([
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1234, pid=1, tid=2',
      'Current thread (0x1):  JavaThread "Render thread" [_thread_in_Java]',
      'Native frames: (J=compiled Java code, j=interpreted, Vv=VM code, C=native code)',
      'J 1 c2 org.lwjgl.system.MemoryUtil.memPutInt(JI)V (10 bytes) @ 0x1234',
      '# Problematic frame:',
      '# J 1 c2 org.lwjgl.system.MemoryUtil.memPutInt(JI)V (10 bytes) @ 0x1234',
      'j  com.github.argon4w.acceleratedrendering.core.SimpleMemoryInterface.putInt(JI)V+7',
      'j  com.github.argon4w.acceleratedrendering.core.CoreBuffers.<clinit>()V+7',
      'V  [libjvm.so+0x1]',
    ].join('\n'), 'hs-err-access-violation');
    expect(e.type).toBe('native_crash');
    expect(e.jitFrame).toBe(false);
    expect(e.jitCallerClass).toContain('acceleratedrendering');
    expect(e.hsHasJavaFrames).toBe(true);
    expect(s.evidence).toContain('CoreBuffers');
    expect(s.notes.join(' ')).not.toContain('没有给出可读');
    expect(s.notes.join(' ')).toContain('不能单独当作模组');
  });

  it('原版帧缓冲初始化不点名或建议移除 minecraft', () => {
    const { e, s } = solve([
      'File mods/wrong-loader.jar is a Fabric mod and cannot be loaded',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED (0x8CD6): Unknown error',
      '\tat com.mojang.blaze3d.pipeline.RenderTarget.enableStencil(RenderTarget.java:10)',
    ].join('\n'), 'gl-framebuffer-unsupported');
    expect(e.type).toBe('gl_framebuffer');
    expect(e.fbCallerVanilla).toBe(true);
    expect(e.glMod).toBeUndefined();
    expect(s.evidence).not.toContain('模组 minecraft');
    expect(s.steps.join(' ')).not.toContain('移除 minecraft');
    expect(s.steps.join(' ')).toContain('原版渲染初始化');
  });
});

describe('第十二批真实日志定向回归', () => {
  const solve = (log, page = 'runtimeexception') => {
    const e = extractEntities(log);
    return { e, s: buildSolution({ id: page, title: 'x' }, e) };
  };

  it('最终堆 OOM 覆盖早期资源位置和模型错误，原版分配帧不点名 minecraft', () => {
    const log = [
      'Invalid resource location: broken:model',
      'Failed to load model broken:model JsonParseException: Invalid rotation',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'java.lang.OutOfMemoryError: Java heap space',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.client.model.ModelPart$Vertex.<init>(ModelPart.java:10)',
    ].join('\n');
    const { e, s } = solve(log, 'out-of-memory-heap');
    expect(e.type).toBe('oom');
    expect(e.oomMod).toBeUndefined();
    expect(s.steps.join(' ')).not.toContain('移出 minecraft');
  });

  it('Fabric 明确要求移除 Iris 时不能被冲突描述反向建议替换 Distant Horizons', () => {
    const log = [
      "模组 'Addon' (addon) 1.0 需要 missinglib 的 1.0 及以上版本，但没有安装它！",
      "模组 'Distant Horizons' (distanthorizons) 3.4.0 与 模组 'Iris' (iris) 的 1.11.2 以下任意版本 不兼容，但已经安装了的版本是 1.10.9",
      "确定了一种可能的解决方法：",
      " - 移除 模组 'Iris' (iris) 1.10.9+mc26.1.1",
    ].join('\n');
    const { e, s } = solve(log, 'mod-dependency-missing');
    expect(e.fixRemove[0].id).toBe('iris');
    expect(s.steps.join(' ')).toContain('移除 Iris');
    expect(s.steps.join(' ')).not.toContain('换成与 Iris');
  });

  it('替换建议只有环境约束时保留 Minecraft/Java 目标，不编造版本', () => {
    const log = [
      "模组 'Addon' (addon) 1.0 需要 missinglib 的 1.0 及以上版本，但没有安装它！",
      "模组 'Other' (other) 1.0 需要 anotherlib 的 1.0 及以上版本，但没有安装它！",
      "模组 'Example' (example) 1.0 需要 'Minecraft' (minecraft) 的 1.21.1 版本，但已经安装了的版本 1.20.1 不对！",
      "模组 'Example' (example) 1.0 需要 'Java' (java) 的 21 及以上版本，但已经安装了的版本 17 不对！",
      "将 模组 'Example' (example) 1.0 替换为与这一模组兼容的 任意版本：",
      ' - minecraft 1.20.1',
      ' - java 17',
    ].join('\n');
    const { e, s } = solve(log, 'mod-dependency-missing');
    expect(e.replaceMod.want).toBe('');
    expect(e.replaceMod.envs).toEqual(['minecraft 1.20.1', 'java 17']);
    expect(s.steps.join(' ')).toContain('minecraft 1.20.1 / java 17');
    expect(s.steps.join(' ')).not.toContain('先把 Java 换成 21');
  });

  it('最终配置早读覆盖并发后台异常并保留报告头', () => {
    const log = [
      'java.util.ConcurrentModificationException',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.IllegalStateException: Cannot get config value before config is loaded.',
      '\tat TRANSFORMER/examplemod@1.0/example.Config.read(Config.java:10)',
    ].join('\n');
    const { e, s } = solve(log, 'illegal-state-config-not-loaded');
    expect(e.type).toBe('config_early');
    expect(e.configFrame).toBe('example.Config.read');
    expect(s.fault).toContain('examplemod');
    expect(condenseLog(`${'noise\n'.repeat(10000)}${log}`, 1000)).toContain('Cannot get config value before config is loaded');
  });

  it('shaderc 必需函数缺失压过 OSHI 警告', () => {
    const log = [
      '[main/WARN]: Failed to get system info: setutxent',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.ExceptionInInitializerError',
      'Caused by: java.lang.NullPointerException: A required function is missing: spvSoftwareVersionString',
      '\tat org.lwjgl.util.shaderc.SPV.spvContextCreate(SPV.java:10)',
    ].join('\n');
    const { e, s } = solve(log, 'vulkan-backend-init-warning');
    expect(e.type).toBe('shaderc_native_api');
    expect(s.evidence).toContain('spvSoftwareVersionString');
    expect(s.evidence).toContain('不是 OSHI');
  });

  it('真实调用帧的模组版本从模组表读取，不套用首个 Suspected Mod', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: shader is null',
      '\tat net.raphimc.immediatelyfast.feature.core.BatchableBufferSource.render(BatchableBufferSource.java:10) ~[immediatelyfast-1.5.5.jar:?]',
      'Suspected Mods:',
      '\tEntity Model Features (entity_model_features), Version: 3.3.12',
      '\tImmediatelyFast (immediatelyfast), Version: 1.5.5+1.20.4',
      'Mod List:',
      '\t\tImmediatelyFast 1.5.5+1.20.4 (immediatelyfast)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.runtimeMod).toBe('immediatelyfast');
    expect(e.runtimeVersion).toBe('1.5.5+1.20.4');
    expect(e.runtimeModName).toBe('ImmediatelyFast');
  });

  it('原版 Window 的 NPE 只有 Mixin 类与异常包互相印证才归属 Modern UI', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.NullPointerException: icyllis.modernui.ModernUI.getResources() is null',
      '\tat com.mojang.blaze3d.platform.Window.handler$eof000$onSetGuiScale(Window.java:10)',
      'Suspected Mods:',
      '\tModern UI (modernui), Version: 1.0',
      '\tMixin class: icyllis.modernui.mc.mixin.MixinWindow',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.runtimeMod).toBe('modernui');
    expect(e.runtimeFrame).toContain('onSetGuiScale');
  });

  it('Redirector 零注入点使用实际目标类和运行期阶段', () => {
    const log = [
      'Mixing radar.api.ApiMountYawSpeedMixin from cbc_firepower_components.mixins.json into com.happysg.radar.block.controller.yaw.ApiMountYaw',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.RuntimeException: render failure',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Redirector cbcfpc$useAdjacentShaftInput(Ljava/lang/Object;)F in cbc_firepower_components.mixins.json:radar.api.ApiMountYawSpeedMixin failed injection check, (0/1) succeeded. Scanned 0 target(s).',
      '\tat net.minecraft.client.Minecraft.runTick(Minecraft.java:10)',
    ].join('\n');
    const { e, s } = solve(log, 'mixin-apply-failed');
    expect(e.injectorKind).toBe('Redirector');
    expect(e.targetClass).toBe('com.happysg.radar.block.controller.yaw.ApiMountYaw');
    expect(e.mixinRuntime).toBe(true);
    expect(s.fault).toContain('Redirector');
    expect(s.steps.join(' ')).toContain('不等于目标类缺失');
  });

  it('javafml 版本不足不推荐 Kotlin，NoSuchMethodError 初始化使用正确页面', () => {
    const providerLog = [
      'Mod File gd656killicon-1.0.0RC5-1.20.3-forge.jar needs language provider javafml:49 or above to load',
      'Missing language javafml version [49,), found 47',
    ].join('\n');
    const lang = extractEntities(providerLog);
    expect(lang.type).toBe('language_provider');
    const { e } = solve(providerLog, 'mod-dependency-missing');
    expect(e.languageProvider.actual).toBe('47');
    const init = extractEntities([
      'LoaderExceptionModCrash: Caught exception from Example (example)',
      'Caused by: java.lang.NoSuchMethodError: org.lwjgl.openal.ALC10.alcGetCurrentContext()V',
    ].join('\n'));
    expect(init.suspectPage).toBe('nosuchmethoderror');
  });

  it('致命依赖缺失优先于同时出现的模型解析错误', () => {
    const log = [
      'Failed to load model broken:model JsonParseException: Invalid rotation',
      "Mod ID: 'commonnetworking', Requested by: 'nirvana_lib', Expected range: '[1.0.5]', Actual version: '[MISSING]'",
      'Missing or unsupported mandatory dependencies',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('commonnetworking');
  });

  it('长日志压缩保留空 jar 文件名和完整扫描错误', () => {
    const line = 'Error analyzing [/mods/skinlayers3d-fabric-1.11.2-mc1.21.11.jar]: java.util.zip.ZipException: zip file is empty';
    const prepared = condenseLog(`${'debug line\n'.repeat(10000)}${line}`, 1000);
    expect(prepared).toContain('skinlayers3d-fabric-1.11.2-mc1.21.11.jar');
    const e = extractEntities(prepared);
    expect(e.files).toContain('skinlayers3d-fabric-1.11.2-mc1.21.11.jar');
  });

  it('最终直接 NPE 可纠正错误 tick 归属，但真实同模组 tick 保留实体页面', () => {
    const report = [
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'java.lang.NullPointerException: target is null',
      '\tat TRANSFORMER/examplemod@1.0/example.Ticker.tick(Ticker.java:10)',
    ].join('\n');
    expect(extractEntities(report).type).toBe('ticking_entity');
    const changed = [
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'java.lang.NullPointerException: target is null',
      '\tat othermod.Writer.write(Writer.java:10) ~[othermod-1.0.jar:?]',
      'Suspected Mods: Unbound (unbound)',
    ].join('\n');
    const e = extractEntities(changed);
    expect(e.type).toBe('runtime_npe');
    expect(e.runtimeMod).toBe('othermod');
  });
});

describe('第十三批真实日志定向回归', () => {
  it('被捕获的 WARN 类型转换提示不能升级为致命 ClassCastException', () => {
    const log = [
      '[Render thread/WARN]: Could not apply custom armor: class net.minecraft.client.renderer.entity.ThrownItemRenderer cannot be cast to class net.minecraft.client.renderer.entity.LivingEntityRenderer',
      '[Render thread/INFO]: OpenAL initialized on device OpenAL Soft',
    ].join('\n');
    expect(extractEntities(log).type).toBeUndefined();
    expect(applyPriority(log, extractEntities(log)).type).toBeUndefined();
  });

  it('NeoForge 最终硬冲突压过同时跳过的 Fabric jar', () => {
    const log = [
      'File mods/wrong-loader.jar is a Fabric mod and cannot be loaded',
      '[Render thread/FATAL] [ModLoader/CORE]: Error during pre-loading phase: Mod sodium is incompatible with simplebedrockmodel below 2.6.4',
      'Currently, simplebedrockmodel is 2.6.3-neoforge-mc1.21.1',
      'The reason is: This version of simplebedrockmodel is incompatible with this version of Sodium. Please update simplebedrockmodel.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    expect(e.modId).toBe('sodium');
    expect(e.expected).toBe('[2.6.4,)');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.steps.join(' ')).toContain('simplebedrockmodel');
    expect(s.steps.join(' ')).not.toContain('wrong-loader.jar');
  });

  it('长日志压缩后仍从 from pack 定位损坏数据包', () => {
    const log = [
      'java.lang.IllegalStateException: Failed to parse pleasurecraft:worldgen/structure/girl_village.json from pack sodiunmm',
      'Caused by: com.google.gson.JsonIOException: java.util.zip.ZipException: invalid loc 10472523 for entry reading',
    ].join('\n');
    const prepared = condenseLog(`${'debug line\n'.repeat(10000)}${log}`, 1000);
    const e = extractEntities(prepared);
    expect(e.type).toBe('zip_corrupt');
    expect(e.zipDataPack).toBe('sodiunmm');
    const s = buildSolution({ id: 'zip-end-header', title: 'x' }, e);
    expect(s.fault).toContain('数据包 sodiunmm');
    expect(s.steps.join(' ')).not.toContain('mods 目录');
  });

  it('Fabric API 组成模块归并到完整 Fabric API', () => {
    const log = [
      'Immediate reason: [HARD_DEP_NO_CANDIDATE betteradvancements **.**.**.** {depends fabric-api @ [*]}]',
      'Reason: [HARD_DEP betteradvancements **.**.**.** {depends fabric-api @ [*]}, HARD_DEP lambdynlights_runtime 4.9.1 {depends fabric-resource-conditions-api-v1 @ [>=5.0.35]}]',
      'Fix: add [add:fabric-resource-conditions-api-v1 5.0.35]',
      "模组 'Better Advancements' (betteradvancements) **.**.**.** 需要 fabric-api 的 任意版本，但没有安装它！",
      "模组 'LambDynamicLights (Runtime)' (lambdynlights_runtime) 4.9.1 需要 fabric-resource-conditions-api-v1 的 5.0.35 及以上版本，但没有安装它！",
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.steps.join(' ')).toContain('一次装齐：fabric-api');
    expect(s.steps.join(' ')).toContain('不要分别重复安装');
    expect(s.steps.join(' ')).not.toContain('安装 fabric-resource-conditions-api-v1，');
    expect(s.steps.join(' ')).not.toContain('明确建议 fabric-api');
    expect(s.steps.join(' ')).toContain('包含 fabric-resource-conditions-api-v1 的所需版本');
  });

  it('同一前置的多个约束合并成一个安装区间', () => {
    const log = [
      'Failure message: Mod irons_spellbooks requires irons_lib 1.21.1-2 or above, and below 1.21.1-3',
      'Currently, irons_lib is not installed',
      "Mod ID: 'irons_lib', Requested by: 'irons_spellbooks', Expected range: '[1.21.1-2,1.21.1-3)', Actual version: '[MISSING]'",
      "Mod ID: 'irons_lib', Requested by: 'arcane_mag', Expected range: '[1.21.1-2.1.0-SNAPSHOT,)', Actual version: '[MISSING]'",
      'Failure message: Mod arcane_mag requires irons_lib 1.21.1-2.1.0-SNAPSHOT or above',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.steps.filter((x) => x.startsWith('安装 irons_lib'))).toHaveLength(1);
    expect(s.steps[0]).toContain('1.21.1-2.1.0-SNAPSHOT');
    expect(s.steps[0]).toContain('小于 1.21.1-3');
  });

  it('Fabric 多项依赖全部列出，并分别给出升级或移除路线', () => {
    const log = [
      'Loading Minecraft 26.1.2 with Fabric Loader 0.20.1',
      'Reason: [HARD_DEP reeses-sodium-options 2.2.7 {depends sodium @ [=0.9.4+mc26.1.2]}, HARD_DEP gca 2.12.10 {depends minecraft @ [>=26.4-]}]',
      "模组 'Reese''s Sodium Options' (reeses-sodium-options) 2.2.7 需要 模组 'Sodium' (sodium) 的 0.9.4+mc26.1.2 版本，但已经安装了的版本 0.9.2+mc26.1.2 不对！",
      "模组 'gugle-carpet-addition' (gca) 2.12.10 需要 'Minecraft' (minecraft) 的 26.4- 及以上版本，但已经安装了的版本 26.1.2 不对！",
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(e.depIssues.map((x) => x.id)).toEqual(['sodium', 'minecraft']);
    expect(s.evidence).toContain('gca');
    expect(s.steps.join(' ')).toContain('升级到满足 >=26.4');
    expect(s.steps.join(' ')).toContain('移除要求它的 gca');
    expect(s.steps.join(' ')).toContain('两条路线二选一，不要依次执行');
    expect(s.steps.join(' ')).toContain('不能沿用只支持旧 Minecraft 的版本');
  });

  it('OpenCL 探针退出码不覆盖之后进入世界的正常启动', () => {
    const log = [
      '[Quantified-OpenCL-Probe/INFO]: Launching isolated OpenCL probe',
      '# Process exited with status: exit code: 1',
      '[Server thread/INFO]: 7891加入了游戏',
      '[Server thread/INFO]: System chat: 玩家加入了游戏',
    ].join('\n');
    expect(detectOutcome(log)).toBe('launched');
    expect(detectLaunchState(log)).toBe('normal');
  });

  it('要求上限被遮挡但实际版本已知时，不把实际版本说成脱敏', () => {
    const log = [
      "Mod ID: 'jei', Requested by: 'arcane_anvil_jei_optimization', Expected range: '[15.20.0.100,**.**.**.**)', Actual version: '**.**.**.**'",
      'Mod arcane_anvil_jei_optimization requires jei 15.20.0.100 or above, and below **.**.**.**',
      'Currently, jei is 15.75.0.244',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.evidence).toContain('当前版本为 15.75.0.244');
    expect(s.evidence).toContain('要求的上限版本号已被遮挡（已脱敏）');
    expect(s.evidence).not.toContain('当前版本为 15.75.0.244（日志里版本号被脱敏');
  });

  it('第十四批：最终 Mixin apply 行校正目标类，不借用早期加载太早目标', () => {
    const log = [
      'Critical problem: mixins.old.json:MixinOld from mod old target net.minecraftforge.fml.common.discovery.asm.ASMModParser was loaded too early.',
      '[main/DEBUG]: Mixing client.MinecraftMixin from mixins.alfheim.json into net.minecraft.client.Minecraft',
      '[main/FATAL]: Mixin apply for mod alfheim failed mixins.alfheim.json:client.MinecraftMixin from mod alfheim -> net.minecraft.client.Minecraft: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: @Inject annotation on onRunTick could not find any targets matching runTick',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.targetClass).toBe('net.minecraft.client.Minecraft');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.steps.join(' ')).not.toContain('merged by / already redirected');
    expect(s.steps.join(' ')).toContain('net.minecraft.client.Minecraft');
  });

  it('第十四批：FoodList 直接根因压过 Ticking player 包装', () => {
    const log = [
      'net.minecraft.ReportedException: Ticking player',
      'Caused by: com.cazsius.solcarrot.tracking.FoodList$FoodListNotFoundException: Player must have food capability attached, but none was found.',
      '\tat TRANSFORMER/solcarrot@1.15.1/com.cazsius.solcarrot.tracking.FoodList.get(FoodList.java:1)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'foodlist-foodlistnotfoundexception', title: 'x' }, e);
    expect(e.type).toBe('foodlist_capability');
    expect(s.evidence).toContain('food capability');
    expect(s.steps.join(' ')).not.toContain('清掉该坐标');
  });

  it('第十四批：下划线包段匹配真实模组 jar，不串到其它包片段', () => {
    const log = [
      'Found mod file entity_model_features-3.2.4-1.20.1-forge.jar of type MOD',
      'Found mod file irons_spellbooks-1.20.1-3.16.3.jar of type MOD',
      '\t- irons_spellbooks 1.20.1-3.16.3',
      'java.lang.NoClassDefFoundError: io/redspace/ironsspellbooks/entity/mobs/dead_king_boss/DeadKingMusicManager',
      '\tat dev.uncandango.alltheleaks.leaks.client.mods.irons_spellbooks.UntrackedIssue002.<clinit>(UntrackedIssue002.java:20) ~[alltheleaks-1.1.1+1.20.1-forge.jar]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.mcInstalledDep).toBe('irons_spellbooks');
    expect(e.mcInstalledVersion).toBe('1.20.1-3.16.3');
  });

  it('第十四批：同一前置不同要求方保留各自约束', () => {
    const log = [
      "Mod ID: 'curios', Requested by: 'ars_nouveau', Expected range: '[1.19-5.0.7.1,)', Actual version: '[MISSING]'",
      "Mod ID: 'irons_lib', Requested by: 'irons_spellbooks', Expected range: '[1.20.1-2,1.20.1-3)', Actual version: '[MISSING]'",
      "Mod ID: 'curios', Requested by: 'irons_spellbooks', Expected range: '[5.14.1+1.20.1,)', Actual version: '[MISSING]'",
    ].join('\n');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, extractEntities(log));
    expect(s.evidence).toContain('ars_nouveau 需要 curios 大于等于 1.19-5.0.7.1');
    expect(s.evidence).toContain('irons_spellbooks 需要 curios 大于等于 5.14.1+1.20.1');
  });

  it('第十四批：显示失败后的连带 NPE 使用像素格式根因', () => {
    const log = [
      "Couldn't set pixel format",
      'org.lwjgl.LWJGLException: Failed to create Display window',
      'NullPointerException: Initializing game',
      '\tat net.minecraft.client.renderer.OpenGlHelper.func_77474_a(OpenGlHelper.java:103)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('lwjgl_pixel_format');
    expect(e.suspectPage).toBe('lwjgl-pixel-format');
  });

  it('第十四批：核心 jar 缺失压过级联依赖检查', () => {
    const log = [
      'Failed to find required file E:\\mc\\libraries\\net\\minecraft\\client\\26.1.2-1\\client-26.1.2-1-srg.jar',
      '\t- minecraft [MISSING]',
      'ModLoadingException: Loading errors encountered:',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'launcher-game-not-found', title: 'x' }, e);
    expect(e.type).toBe('core_jar_missing');
    expect(s.evidence).toContain('client-26.1.2-1-srg.jar');
    expect(s.steps.join(' ')).not.toContain('移除不匹配的模组');
  });

  it('第十四批：图形后端全部失败不归 JVM 参数', () => {
    const log = [
      '[Render thread/ERROR]: Failed to create backend OpenGL',
      '[Render thread/ERROR]: Failed to create backend Vulkan',
      'com.mojang.blaze3d.platform.Window$WindowInitFailed: No supported graphics backend was found.',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'opengl-glfw', title: 'x' }, e);
    expect(e.type).toBe('graphics_backend');
    expect(s.evidence).toContain('Failed to create backend Vulkan');
  });

  it('第十四批：没有缺前置报告时不编造连带说明', () => {
    const log = [
      'net.neoforged.neoforgespi.locating.InvalidModFileException: Missing ModLoader in file (Structory_Towers_26.2_v1.0.17.jar)',
      'Structory_Towers_26.2_v1.0.17.jar is not a valid mod file',
    ].join('\n');
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, extractEntities(log));
    expect(s.notes.join(' ')).not.toContain('只是连带结果');
    expect(s.notes.join(' ')).toContain('没有缺少前置');
  });

  it('第十四批：Forge relauncher 接口缺失归属核心安装', () => {
    const log = [
      'java.lang.NoClassDefFoundError: net/minecraftforge/fml/relauncher/IFMLLoadingPlugin',
      '\tat cpw.mods.fml.relauncher.CoreModManager.loadCoreMod(CoreModManager.java:460)',
      '\tat cpw.mods.fml.relauncher.CoreModManager.handleCoreMod(CoreModManager.java:1) ~[forge-1.7.10-10.13.4.1614-1.7.10.jar]',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'classnotfound-vanilla-version', title: 'x' }, e);
    expect(e.type).toBe('core_jar_missing');
    expect(s.evidence).toContain('forge-1.7.10-10.13.4.1614-1.7.10.jar');
    expect(s.steps.join(' ')).not.toContain('重新下载调用方模组');
  });

  it('实时缺类按真实调用方与提供方 jar 归属，不把建议依赖当根因', () => {
    const log = [
      '[main/WARN]: Error loading class: com/tom/cpm/api/ClientApi$PlayerRendererImpl (java.lang.ClassNotFoundException: com/tom/cpm/api/ClientApi$PlayerRendererImpl)',
      'Caused by: java.lang.NoClassDefFoundError: wily/legacy/util/ScreenUtil',
      '\tat knot//io.github.redrain0o0.legacyskins.client.screen.ChangeSkinScreen.renderDefaultBackground(ChangeSkinScreen.java:339) ~[legacyskins-1.6.5.jar:?]',
      '\tat wily.legacy.client.screen.LegacyScreen.renderBackground(LegacyScreen.java:36) ~[Legacy4J-1.21.4-1.9-fabric.jar:?]',
      'Mod List:',
      '\t\tlegacy: Legacy4J 1.9-pre-4-lts',
      '\t\tlegacyskins: Legacy Skins 1.6.5+fabric+1.21.4',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.depMismatch.callerMod).toBe('legacyskins');
    expect(e.depMismatch.providerMod).toBe('legacy');
    const s = buildSolution({ id: 'noclassdeffounderror', title: 'x' }, e);
    expect(s.steps.join(' ')).not.toContain('安装 cpm');
    expect(s.steps.join(' ')).toContain('legacyskins 与 legacy');
  });
});

describe('第十四批真实日志回归：最终致命异常优先于进世界和正常停止', () => {
  it('20290723_gxJd2Y：OpenGL/Vulkan 均失败且窗口初始化异常时，退出码 0 也算失败', () => {
    const log = [
      '[06:36:00] [Render thread/INFO]: Setting user: 12',
      '[06:36:00] [Render thread/ERROR]: Failed to create backend OpenGL',
      'com.mojang.renderpearl.api.device.BackendCreationException: glGetError mismatch',
      '[06:36:00] [Render thread/ERROR]: Failed to create backend Vulkan',
      'com.mojang.renderpearl.api.device.BackendCreationException: vkGetInstanceProcAddr mismatch',
      '[06:36:02] [Render thread/WARN]: Failed to create window:',
      'com.mojang.blaze3d.platform.Window$WindowInitFailed: No supported graphics backend was found.',
      'Java Exit code: 0',
      '▷ 游戏进程结束：退出码 0，信号 false，本次运行 17 秒',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    expect(detectLaunchState(log)).toBe('failed');
    // failed 状态不会再被页面当成“正常启动”隐藏最终方案。
    const s = buildSolution({ id: 'vulkan-backend-init-warning', title: '图形后端' }, extractEntities(log));
    expect(s.steps.length).toBeGreaterThan(0);
  });

  it('20290725_TcpZHa：进世界后的 FATAL Mixin InvalidAccessorException 不被正常进世界掩盖', () => {
    const log = [
      '[05十二月2026 15:49:52.614] [Render thread/INFO]: Sound engine started',
      '[05十二月2026 15:50:05.815] [Server thread/FATAL] [mixin/]: Mixin apply for mod seedrenderer failed seedrenderer.dh.mixins.json:WorldGeneratorInjectorAccessor from mod seedrenderer -> com.seibel.distanthorizons.coreapi.DependencyInjection.WorldGeneratorInjector: org.spongepowered.asm.mixin.gen.throwables.InvalidAccessorException No candidates were found matching worldGeneratorByLevelWrapper:Ljava/util/HashMap;',
      '[05十二月2026 15:50:07.722] [Server thread/INFO]: {MINECRAFT_USERNAME}加入了游戏',
      '[05十二月2026 15:52:42.339] [level shutdown/FATAL] [mixin/]: Mixin apply for mod seedrenderer failed seedrenderer.dh.mixins.json:WorldGeneratorInjectorAccessor from mod seedrenderer -> com.seibel.distanthorizons.coreapi.DependencyInjection.WorldGeneratorInjector: org.spongepowered.asm.mixin.gen.throwables.InvalidAccessorException No candidates were found matching worldGeneratorByLevelWrapper:Ljava/util/HashMap;',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    expect(detectLaunchState(log)).toBe('failed');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'Mixin' }, extractEntities(log));
    expect(s.fault).toContain('seedrenderer');
    expect(s.evidence).toContain('worldGeneratorByLevelWrapper');
    expect(s.steps.join('\n')).toContain('seedrenderer');
  });

  it('20290708_0i9iOu：实时 ReportedException 在 Stopping server 前仍判崩溃', () => {
    const log = [
      '[19:24:49] [Render thread/INFO]: Sound engine started',
      '[19:25:02] [Server thread/INFO]: System chat: {MINECRAFT_USERNAME}加入了游戏',
      '[19:25:04] [Render thread/ERROR]: Reported exception thrown!',
      'net.minecraft.ReportedException: Uploading texture',
      'Caused by: java.lang.IllegalStateException: Close the existing render pass before performing additional commands',
      '[19:25:04] [Server thread/INFO]: Stopping server',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    expect(detectLaunchState(log)).toBe('failed');
    const s = buildSolution({ id: 'illegal-state-render-thread', title: '渲染' }, extractEntities(log));
    expect(s.steps.length).toBeGreaterThan(0);
  });

  it('早期失败退出不能覆盖之后的 ReportedException 或 FATAL Mixin', () => {
    const prefix = [
      '# Process exited with status: exit code: 1',
      '[Server thread/INFO]: Steve加入了游戏',
    ].join('\n');
    expect(detectOutcome(`${prefix}\nnet.minecraft.ReportedException: Uploading texture`)).toBe('crashed');
    expect(detectLaunchState(`${prefix}\nnet.minecraft.ReportedException: Uploading texture`)).toBe('failed');
    const mixin = '[Server thread/FATAL] [mixin/]: Mixin apply for mod demo failed demo.mixins.json:DemoAccessor: InvalidAccessorException';
    expect(detectOutcome(`${prefix}\n${mixin}`)).toBe('crashed');
    expect(detectLaunchState(`${prefix}\n${mixin}`)).toBe('failed');
  });

  it('普通 WARN Mixin、正常启动和正常停服仍保持正常', () => {
    const warnMixin = [
      '[Render thread/INFO]: Sound engine started',
      '[modloading-worker-0/WARN]: Mixin apply for mod optional failed optional.mixins.json:OptionalMixin: InvalidInjectionException',
      '[Server thread/INFO]: Steve加入了游戏',
    ].join('\n');
    expect(detectOutcome(warnMixin)).toBe('launched');
    expect(detectLaunchState(warnMixin)).toBe('normal');
    const cleanShutdown = [
      '[Render thread/INFO]: Sound engine started',
      '[Server thread/INFO]: Steve加入了游戏',
      '[Server thread/INFO]: Saving and pausing game',
      '[Server thread/INFO]: Stopping server',
      'Java Exit code: 0',
    ].join('\n');
    expect(detectOutcome(cleanShutdown)).toBe('launched');
    expect(detectLaunchState(cleanShutdown)).toBe('normal');
    const fallbackOk = [
      '[Render thread/ERROR]: Failed to create backend Vulkan',
      'com.mojang.renderpearl.api.device.BackendCreationException: device missing capabilities',
      '[Render thread/INFO]: Sound engine started',
      'Java Exit code: 0',
    ].join('\n');
    expect(detectOutcome(fallbackOk)).toBe('unknown');
    expect(detectLaunchState(fallbackOk)).toBe('normal');
  });

  it('拒绝事件到 broken mod state 的警告不等于启动失败', () => {
    const log = '[main/INFO]: Setting user: Steve\n[Worker/WARN]: Cowardly refusing to send event to a broken mod state';
    expect(detectLaunchState(log)).toBe('unknown');
    expect(detectOutcome(log)).toBe('unknown');
  });

  it('最终实时成员链接错误覆盖早期注册项和依赖检查', () => {
    const log = [
      'Loading Minecraft 26.3 with Fabric Loader 0.20.1',
      '\t- guardvillagers 2.1.3-26.3',
      "java.lang.IllegalArgumentException: Registry Object not present: minecraft:trade_set",
      '[Server thread/ERROR]: Encountered an unexpected exception',
      'net.minecraft.ReportedException: Exception ticking world',
      'Caused by: java.lang.NoSuchMethodError: \'boolean net.minecraft.world.entity.npc.Villager.assignProfession()\'',
      '\tat knot//dev.sterner.guardvillagers.GuardVillagers.lambda$onInitialize$1(GuardVillagers.java:104)',
    ].join('\n');
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    expect(e.type).toBe('final_member_mismatch');
    expect(e.memberOwner).toBe('guardvillagers');
    expect(e.memberMismatch).toBe(false);
    expect(buildSolution({}, e).steps.join(' ')).toContain('guardvillagers');
    expect(buildSolution({}, e).steps.join(' ')).not.toContain('提供 minecraft');
  });

  it('Tab-Stats 重复统计键使用真实服务端调用方', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Exception in server tick loop',
      'java.lang.IllegalStateException: Duplicate key {UUID} (attempted merging values net.minecraft.stats.ServerStatsCounter@a and net.minecraft.stats.ServerStatsCounter@b)',
      '\tat java.util.stream.Collectors.duplicateKeyException(Collectors.java:135)',
      '\tat com.black_dog20.tabstats.common.events.ServerEvents.getPlayerStats(ServerEvents.java:106) ~[Tab-Stats-1.20-1.0.5.jar:1.0.5]',
    ].join('\n');
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    expect(e.type).toBe('duplicate_player_stats');
    expect(e.statsOwner).toBe('tabstats');
    expect(buildSolution({}, e).fault).toContain('重复合并');
  });

  it('缺少存档调色板条目不会被早期账号 401 覆盖', () => {
    const log = [
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      '[Server thread/ERROR]: Encountered an unexpected exception',
      'net.minecraft.class_148: Getting block state',
      'Caused by: net.minecraft.class_6558: Missing Palette entry for index 117192.',
      '\tat net.minecraft.class_2816.method_12288(class_2816.java:36)',
    ].join('\n');
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    expect(e.type).toBe('chunk_palette_missing');
    expect(buildSolution({}, e).notes.join(' ')).toContain('401');
  });

  it('CustomSkinLoader 自身接口缺类优先于缺失前置', () => {
    const log = [
      "Mod ID: 'create', Requested by: 'gl4esstencilfix', Expected range: '[0.5,)', Actual version: '[MISSING]'",
      "Launching target 'client'",
      'Caused by: java.lang.NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1',
      'Caused by: java.lang.ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V1',
    ].join('\n');
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerMod).toBe('customskinloader');
    expect(e.suspectPage).toBe('classnotfound-customskinloader');
    const installedMismatch = extractEntities(condenseLog([
      "Mod ID: 'neoforge', Requested by: 'sodium', Expected range: '[21.1.262,)', Actual version: '21.1.250'",
      ...log.split('\n').slice(1),
    ].join('\n'), CONFIG.MAX_INPUT));
    expect(installedMismatch.type).toBe('missing_class');
    expect(installedMismatch.secondaryDepIssues.some((x) => x.id === 'neoforge' && x.actual === '21.1.250')).toBe(true);
    expect(buildSolution({}, installedMismatch).steps.join(' ')).toContain('21.1.262');
  });

  it('FCL 视图转换异常不归因于游戏模组', () => {
    const log = [
      'java.lang.ClassCastException: com.google.android.material.textview.MaterialTextView cannot be cast to com.tungsten.fcllibrary.component.view.FCLTextView',
      '\tat com.tungsten.fcllibrary.component.dialog.FCLAlertDialog.<init>(FCLAlertDialog.java:51)',
      '\tat com.tungsten.fcl.ui.multiplayer.MultiplayerUI.onCheckedChanged(MultiplayerUI.java:684)',
    ].join('\n');
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    expect(e.type).toBe('fcl_ui_crash');
    expect(buildSolution({}, e).steps.join(' ')).toContain('默认主题');
    expect(buildSolution({}, e).steps.join(' ')).not.toContain('更新两个');
  });

  it('可选依赖版本建议在无致命异常时只判日志不完整', () => {
    const log = [
      'Unsupported installed optional dependencies:',
      "\tMod ID: 'tacz', Requested by: 'pillagers_gun', Expected range: '[1.2.0,)', Actual version: '1.1.8-hotfix'",
      "Launching target 'forgeclient' with arguments [--version, 1.20.1]",
    ].join('\n');
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    expect(e.type).toBe('optional_dependency_warning');
    expect(buildSolution({}, e).fault).toContain('没有确认的崩溃原因');
  });

  it('正常进入世界后清除图形回退与显存警告的崩溃实体', () => {
    const log = [
      '[Render thread/ERROR]: Failed to create backend Vulkan',
      'Device missing capabilities',
      '[Render thread/INFO]: Connected to a server',
      '[Render thread/ERROR]: GL_OUT_OF_MEMORY Failed to allocate memory for buffer data',
    ].join('\n');
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    expect(e.type).toBeUndefined();
    expect(e.suspectPage).toBeUndefined();
  });
});

describe('第十七批通用回归', () => {
  const solve = (log, page = 'runtimeexception') => {
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    return { e, s: buildSolution({ id: page, title: page }, e) };
  };

  it('后台在线检查超时和普通线程日志不覆盖异常退出结论', () => {
    const log = [
      '[Worker/WARN]: io exception while checking versions: Read timed out',
      '[Render thread/INFO]: Loading World Map - Stage 2/2',
      'Exception in thread "Thread-22" [22:19:41][FINE] harmless diagnostic',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    const { e, s } = solve(log, 'log-truncated');
    expect(e.type).toBe('log_truncated');
    expect(e.suspectPage).toBeUndefined();
    expect(s.fault).not.toContain('网络');
  });

  it('Fabric breaks 保留禁用方向与实际安装版本', () => {
    const log = [
      'Immediate reason: [NEG_HARD_DEP voxy 0.2.20-beta {breaks iris @ [>=1.12-]}, ROOT_FORCELOAD_SINGLE iris 1.12.3+mc26.3]',
      "模组 'Voxy' (voxy) 0.2.20-beta 与 模组 'Iris' (iris) 的 1.12- 及以上版本 不兼容，但已经安装了的版本是 1.12.3+mc26.3！",
    ].join('\n');
    const { s } = solve(log, 'fabric-incompatible');
    expect(s.evidence).toContain('voxy 通过 breaks 声明排除 iris 的 >=1.12-');
    expect(s.evidence).toContain('当前安装 iris 1.12.3+mc26.3');
  });

  it('最终 Accessor 清除早期其它 Mixin 的方法和回调', () => {
    const log = [
      'Mixin apply failed old.mixins.json:OldMixin -> com.example.Old: InvalidInjectionException Critical injection failure: @Redirect annotation on old$callback could not find any targets',
      '[Render thread/FATAL]: Mixin transformation failed',
      'Caused by: org.spongepowered.asm.mixin.gen.throwables.InvalidAccessorException: No candidates were found matching animTime:D in software/bernie/geckolib/model/GeoModel for mixins.superbwarfare.json:GeoModelAccessor->@Accessor[FIELD_GETTER]::getAnimTime()D',
    ].join('\n');
    const { e, s } = solve(log, 'mixin-apply-failed');
    expect(e.modId).toBe('superbwarfare');
    expect(e.accessorField).toBe('animTime');
    expect(e.missingMethod).toBeUndefined();
    expect(e.mixinCallback).toBeUndefined();
    expect(s.evidence).toContain('animTime');
    expect(s.evidence).not.toContain('hurt');
  });

  it('未知 mod 的实时 Mixin apply 从配置名归属并保留完整注入证据', () => {
    const log = [
      '[mixin-booster/INFO]: MixinTransformationService is definitely up to no good',
      '[Render thread/WARN]: Mixin apply for mod (unknown) failed mixins.epicfight.json:common.MixinCrossbowAttack from mod (unknown) -> net.minecraft.world.entity.ai.behavior.CrossbowAttack: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException Critical injection failure: @Redirect annotation on epicfight$crossbowAttack could not find any targets matching \'crossbowAttack\' in net.minecraft.world.entity.ai.behavior.CrossbowAttack.',
    ].join('\n');
    const { e, s } = solve(log, 'mixin-apply-failed');
    expect(e.modId).toBe('epicfight');
    expect(e.mixinCallback).toBe('epicfight$crossbowAttack');
    expect(e.targetClass).toBe('net.minecraft.world.entity.ai.behavior.CrossbowAttack');
    expect(s.evidence).toContain('epicfight$crossbowAttack');
    expect(s.evidence).toContain('crossbowAttack');
    expect(s.steps.join(' ')).not.toContain('先移除 MixinTransformationService');
    expect(s.steps.join(' ')).not.toContain('移除 这个模组');
  });

  it('区块生成失败压过随后停止服务器时的 NPE', () => {
    const log = [
      'net.minecraft.class_148: Exception chunk generation/loading',
      'Caused by: java.lang.IllegalStateException: Chunky is not loaded.',
      '\tat knot//org.popcraft.chunky.ChunkyProvider.get(ChunkyProvider.java:12)',
      '\tat knot//com.seibel.distanthorizons.fabric.wrappers.modAccessor.ChunkyAccessor.bindOnGenerationProgressEvent(ChunkyAccessor.java:55)',
      '[Server thread/ERROR]: Exception stopping the server',
      'java.lang.NullPointerException: secondary cleanup failure',
      '\tat com.tom.cpm.shared.config.ModConfig.getWorldConfig(ModConfig.java:10)',
    ].join('\n');
    const { e, s } = solve(log, 'illegalstateexception');
    expect(e.type).toBe('chunk_generation_crash');
    expect(e.chunkCauseDetail).toBe('Chunky is not loaded.');
    expect(e.chunkCaller).toContain('ChunkyProvider.get');
    expect(s.evidence).toContain('Chunky is not loaded.');
    expect(s.steps.join(' ')).not.toContain('暂时移出 tom');
  });

  it('最终模块 split package 压过早期缺前置', () => {
    const log = [
      "Mod ID: 'geckolib', Requested by: 'example', Expected range: '[4.0,)', Actual version: '[MISSING]'",
      'Caused by: java.lang.module.ResolutionException: Modules jsr305 and java.annotation export package javax.annotation to module io.grpc',
    ].join('\n');
    const { e, s } = solve(log, 'resolutionexception');
    expect(e.type).toBe('module_split_package');
    expect(e.splitModA).toBe('jsr305');
    expect(e.splitModB).toBe('java.annotation');
    expect(s.evidence).toContain('javax.annotation');
  });

  it('模组事件初始化的最内层缺类作为根因', () => {
    const log = [
      '[Worker/WARN]: Failed to load model demo:models/foo.json',
      '[Render thread/ERROR]: Caught exception during event RegisterCapabilitiesEvent dispatch for modid productivebeesgenesis',
      'java.lang.ExceptionInInitializerError: null',
      '\tat TRANSFORMER/productivebeesgenesis@1.2.5/com.example.Bridge.register(Bridge.java:10)',
      'Caused by: java.lang.IllegalStateException: Example BigInteger API unavailable',
      'Caused by: java.lang.ClassNotFoundException: cool.furry.mc.neoforge.projectexpansion.util.IEmcStorageBigInteger',
    ].join('\n');
    const { e, s } = solve(log, 'mod-loading-failed');
    expect(e.type).toBe('mod_init_crash');
    expect(e.initCauseKind).toBe('ClassNotFoundException');
    expect(e.initMissingClass).toBe('cool.furry.mc.neoforge.projectexpansion.util.IEmcStorageBigInteger');
    expect(s.evidence).toContain('IEmcStorageBigInteger');
    expect(s.steps.join(' ')).toContain('集成库');
  });

  it('原生 malloc 失败保留原文，不断言物理内存不足', () => {
    const log = [
      '# Native memory allocation (malloc) failed to allocate 32744 bytes. Error detail: ChunkPool::allocate',
      '[thread 27292 also had an error]',
    ].join('\n');
    const { e, s } = solve(log, 'out-of-memory-native');
    expect(e.type).toBe('native_oom');
    expect(e.nativeAllocRaw).toContain('malloc');
    expect(s.evidence).toContain('ChunkPool::allocate');
    expect(s.fault).toContain('物理内存是否不足未确认');
    expect(s.evidence).not.toContain('mmap/malloc');
  });

  it('OOM 优先记录真实报错线程，不把异常处理器线程当分配线程', () => {
    const log = [
      'Exception in thread "Thread-24" java.lang.OutOfMemoryError: Java heap space',
      '\tat TRANSFORMER/fancymenu@3.8.1/de.keksuccino.fancymenu.util.properties.PropertyContainerSet.getContainersOfType(PropertyContainerSet.java:30)',
      'Exception: java.lang.OutOfMemoryError thrown from the UncaughtExceptionHandler in thread "Thread-21"',
    ].join('\n');
    const { e, s } = solve(log, 'out-of-memory-heap');
    expect(e.oomThreads).toEqual(['Thread-24']);
    expect(e.oomMod).toBe('fancymenu');
    expect(s.evidence).toContain('Thread-24');
    expect(s.evidence).not.toContain('Thread-21');
  });

  it('普通映射栈的通用包段不当成模组 ID', () => {
    const log = [
      'Unreported exception thrown!',
      'java.lang.NullPointerException: owner is null',
      '\tat ddstweak.feature.silentautoeat.SilentAutoEat.captureUse(SilentAutoEat.java:10)',
    ].join('\n');
    const { e, s } = solve(log, 'null-pointer-exception');
    expect(e.runtimeMod).toBe('ddstweak');
    expect(e.runtimeMod).not.toBe('feature');
    expect(s.fault).toContain('ddstweak');
  });

  it('单一 Fabric 互斥附带 Minecraft 约束时不升级成完整组合模板', () => {
    const log = [
      'NEG_HARD_DEP sodium 0.9.4 {breaks iris @ [<=1.11.4]}, ROOT_FORCELOAD_SINGLE iris 1.11.4',
      "模组 'Sodium' (sodium) 0.9.4 与 模组 'Iris' (iris) 的 1.11.4 及以下版本 不兼容，但已经安装了的版本是 1.11.4！",
      "模组 'Sodium' (sodium) 0.9.4 需要 'Minecraft' (minecraft) 的 26.2.x 版本，但已经安装了的版本 26.1.1 不对！",
    ].join('\n');
    const { e } = solve(log, 'fabric-incompatible');
    expect(e.type).toBe('fabric_version_mismatch');
  });

  it('实时实体 tick 的空指针只取 tick 作用域', () => {
    const log = [
      'java.lang.NullPointerException: old background failure',
      '\tat com.example.Background.tick(Background.java:1)',
      'Description: Ticking entity',
      'java.lang.ClassCastException: class net.minecraft.world.entity.projectile.Arrow cannot be cast to class net.minecraft.world.entity.LivingEntity',
      '\tat TRANSFORMER/confluence@0.1.13/com.example.BeeProjectile.m_5790_(BeeProjectile.java:10)',
    ].join('\n');
    const { e, s } = solve(log, 'ticking-entity');
    expect(e.type).toBe('ticking_entity');
    expect(e.tickErrorKind).toBe('ClassCastException');
    expect(e.npe).toBeUndefined();
    expect(s.evidence).toContain('ClassCastException');
    expect(s.evidence).not.toContain('old background failure');
  });
});

describe('第十八批真实日志回归：最终异常、依赖与归属', () => {
  const solve = (log, page = '') => {
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    return { e, s: buildSolution({ id: page, title: 'x' }, e) };
  };

  it('空 Expected range 不断言版本高低，并保留全部已安装依赖', () => {
    const { e, s } = solve([
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'fabric_api', Requested by: 'continuity', Expected range: '', Actual version: '0.92.6+1.20.1'",
      "Mod ID: 'connectormod', Requested by: 'continuity', Expected range: '', Actual version: '1.0.0-beta.48+1.20.1'",
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(s.evidence).toContain('connectormod');
    expect(s.evidence).toContain('Expected range 为空');
    expect(s.steps.join(' ')).not.toContain('版本太低');
    expect(s.steps.join(' ')).not.toContain('升级到');
  });

  it('PhysX JNI 架构错误保留真实库与 ELF 架构', () => {
    const { e, s } = solve('UnsatisfiedLinkError: /cache/libPhysXJniBindings_64.so is for EM_X86_64 (62) instead of EM_AARCH64 (183)');
    expect(e.type).toBe('native_lib');
    expect(e.archMismatch).toBe(true);
    expect(s.evidence).toContain('EM_X86_64 (62)');
    expect(s.evidence).toContain('EM_AARCH64 (183)');
  });

  it('资源重载 NPE 使用共享状态方案，不建议删除 minecraft', () => {
    const { e, s } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.NullPointerException: Initializing game',
      '\tat TRANSFORMER/minecraft@1.21.11/net.minecraft.server.packs.resources.PreparableReloadListener$SharedState.get(PreparableReloadListener.java:44)',
      '\tat TRANSFORMER/minecraft@1.21.11/net.minecraft.client.resources.model.ModelManager.reload(ModelManager.java:110)',
    ].join('\n'), 'null-pointer-exception');
    expect(e.type).toBe('runtime_npe');
    expect(e.runtimeReloadState).toBe(true);
    expect(s.fault).toContain('共享状态');
    expect(s.steps.join(' ')).not.toContain('删除 minecraft');
    expect(s.steps.join(' ')).toContain('不要据此删除 Minecraft 本体');
  });

  it('无调用方的 MixinExtras 失败不点名早期警告模组', () => {
    const { e, s } = solve([
      '[main/WARN]: Mixin apply for mod jei failed jei.mixins.json:EarlyMixin from mod jei -> early.Target: InvalidMixinException',
      'java.lang.ClassCastException: class java.util.ArrayList cannot be cast to class org.objectweb.asm.tree.AnnotationNode (java.util.ArrayList and org.objectweb.asm.tree.AnnotationNode are in module java.base of loader bootstrap)',
      '\tat com.llamalad7.mixinextras.injector.wrapmethod.FactoryRedirectWrapperMixinTransformer.transformMethod(FactoryRedirectWrapperMixinTransformer.java:1)',
      'Mixin transformation of net.minecraft.class_1657 failed',
    ].join('\n'));
    expect(e.castMixinExtras).toBe(true);
    expect(e.modId).toBeUndefined();
    expect(s.steps.join(' ')).toContain('MixinExtras');
    expect(s.steps.join(' ')).not.toContain('移出 jei');
  });

  it('非法包名和 Missing ModLoader 都有独立修复方向', () => {
    const invalid = solve("java.lang.IllegalArgumentException: Invalid package name: 'something mod' is not a Java identifier");
    expect(invalid.e.type).toBe('invalid_package_name');
    expect(invalid.s.evidence).toContain('something mod');
    const missing = solve('net.neoforged.neoforgespi.locating.InvalidModFileException: Missing ModLoader in file (Structory_Towers_26.2_v1.0.17.jar)');
    expect(missing.e.type).toBe('bad_mod_file');
    expect(missing.s.steps.join(' ')).toContain('Structory_Towers_26.2_v1.0.17.jar');
    expect(missing.s.steps.join(' ')).not.toContain('日志不完整');
  });

  it('Redirector 变换 NPE 不借用 handler 注入方法归属', () => {
    const { e, s } = solve([
      'java.lang.NullPointerException: Cannot assign field "index" because "insnNode" is null',
      '\tat com.teampotato.redirector.RedirectorLaunchPluginService.processClass(RedirectorLaunchPluginService.java:10)',
      '\tat TRANSFORMER/arcane_magic@1.4.2/org.example.DuchessDraw.<clinit>(DuchessDraw.java:2)',
      'handler$zzz$coo$example$method',
    ].join('\n'));
    expect(e.type).toBe('transform_npe');
    expect(e.transformTargetMod).toBe('arcane_magic');
    expect(s.evidence).not.toContain('Suspected Mods');
    expect(s.steps.join(' ')).not.toContain('example');
  });

  it('首个初始化数组越界不被后续模组连带失败覆盖', () => {
    const { e, s } = solve([
      'Failed to create mod instance. ModID: xiaoxiang_cultivation',
      'Caused by: java.lang.ArrayIndexOutOfBoundsException: Index 172 out of bounds for length 172',
      '\tat org.example.HarmonyArts.isHarmony(HarmonyArts.java:12)',
      'Failed to create mod instance. ModID: fenjue',
      'Caused by: java.lang.NoSuchFieldException: parameters',
    ].join('\n'));
    expect(e.type).toBe('mod_init_crash');
    expect(e.modId).toBe('xiaoxiang_cultivation');
    expect(s.evidence).toContain('Index 172 out of bounds for length 172');
    expect(s.steps.join(' ')).not.toContain('fenjue');
  });

  it('最终配置早读覆盖早期 401', () => {
    const { e, s } = solve([
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      '[Render thread/ERROR]: Reported exception thrown!',
      'java.lang.IllegalStateException: Cannot get config value before config is loaded.',
      '\tat handler$abc$travelersbackpack$render(Backpack.java:1)',
    ].join('\n'));
    expect(e.type).toBe('config_not_loaded');
    expect(e.configMod).toBe('travelersbackpack');
    expect(s.steps.join(' ')).toContain('travelersbackpack');
  });

  it('非 NeoForge 命名空间的 API 缺类不武断归因加载器', () => {
    const { e, s } = solve([
      'Failed to create mod instance. ModID: firecontrolcompat',
      'NoClassDefFoundError: com/yuushya/modelling/ShowBlock',
      'Failed to wait for future Mod Construction',
    ].join('\n'));
    expect(e.apiCaller).toBe('firecontrolcompat');
    expect(e.apiDepUnknown).toBe(true);
    expect(s.steps.join(' ')).toContain('不要通过升级 NeoForge');
    expect(s.evidence).not.toContain('它属于 NeoForge API');
  });

  it('GL 后端与无上下文压过认证警告，LWJGL 初始化压过 WARN Mixin', () => {
    const gl = solve([
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      'com.mojang.renderpearl.api.device.BackendCreationException: glGetError mismatch',
      'Failed to create backend OpenGL',
      'java.lang.IllegalStateException: No GLCapabilities instance set for the current thread',
    ].join('\n'));
    expect(gl.e.type).toBe('gl_context_missing');
    const lwjgl = solve([
      '[main/WARN]: Mixin apply for mod stagevoice failed stagevoice.mixins.json:Voice: InvalidInjectionException',
      'java.lang.NoClassDefFoundError: Could not initialize class org.lwjgl.system.Library',
      'java.lang.NoClassDefFoundError: Could not initialize class org.lwjgl.glfw.GLFW',
      'Minecraft has crashed!',
    ].join('\n'));
    expect(lwjgl.e.type).toBe('lwjgl_library_init');
  });

  it('JPMS split package 证据和方案不伪造普通模组版本对齐', () => {
    const { s } = solve([
      'java.lang.module.ResolutionException: Module modhost contains package org.spongepowered.mixin, module org.spongepowered.mixin exports package org.spongepowered.mixin to modhost',
    ].join('\n'));
    expect(s.evidence).not.toContain('Error while resolving modules.');
    expect(`${s.steps.join(' ')} ${s.notes.join(' ')}`).toContain('不要试图通过安装或升级一个同名');
    expect(s.steps.join(' ')).not.toContain('统一版本');
  });

  it('WARN 光影变量加原生退出不宣称已确认根因', () => {
    const { e, s } = solve('Unknown variable: shadowMapResolution\nProcess exited with status: exit code: 0xc0000409');
    expect(e.type).toBe('process_exit');
    expect(s.evidence).toContain('Unknown variable');
    expect(s.evidence).toContain('没有对应的致命异常栈');
    expect(s.steps.join(' ')).not.toContain('删除变量');
  });

  it('正常 Stopping! 晚于探测退出码时仍为 launched', () => {
    const log = [
      '# Process exited with status: exit code: 1',
      '[main/INFO]: Sound engine started',
      '[Server thread/INFO]: Loaded 641 advancements',
      '[Server thread/ERROR]: Failed to parse recipe demo:bad',
      '[Server thread/INFO]: Stopping!',
    ].join('\n');
    expect(detectOutcome(log)).toBe('launched');
    expect(detectLaunchState(log)).toBe('normal');
  });

  it('依赖清单保留所有缺失项和 Minecraft 约束', () => {
    const { e, s } = solve([
      "Mod ID: 'quantified', Requested by: 'jeirewired', Expected range: '[2.2.3,)', Actual version: '[MISSING]'",
      "Mod ID: 'fusion', Requested by: 'connectedglass', Expected range: '[1.2.9,)', Actual version: '[MISSING]'",
      "Mod ID: 'supermartijn642corelib', Requested by: 'connectedglass', Expected range: '[1.1.17,1.2.0)', Actual version: '[MISSING]'",
      "Mod ID: 'minecraft', Requested by: 'jeirewired', Expected range: '[1.20.1,1.20.2)', Actual version: '26.3'",
      'Loading Minecraft 26.3 with Fabric Loader 0.20.1',
      '[net.minecraftforge.fml.ModLoader/FATAL]: Error during pre-loading phase',
      'net.minecraftforge.fml.ModLoadingException: Mod jeirewired requires quantified 2.2.3 or above',
    ].join('\n'));
    expect(e.deps.map((x) => x.id)).toEqual(['quantified', 'fusion', 'supermartijn642corelib']);
    expect(s.evidence).toContain('fusion');
    expect(s.evidence).toContain('supermartijn642corelib');
    expect(s.evidence).toContain('Minecraft');
    expect(s.evidence).toContain('26.3');
  });

  it('单一 Fabric 互斥已有整套替换建议时保留成对冲突页面', () => {
    const { e } = solve([
      'Immediate reason: [HARD_DEP iris 1.11.7+mc26.3 {depends sodium @ [0.9.x]}, NEG_HARD_DEP sodium 0.9.3+mc26.3 {breaks iris @ [<=1.12.0]}]',
      'Fix: add [], remove [], replace [[sodium 0.9.3+mc26.3] -> add:sodium 0.9.4-beta.2+mc26.3]',
    ].join('\n'));
    expect(e.type).toBe('fabric_version_mismatch');
    expect(e.conflicts.some((c) => c.kind === 'pair' && c.aId === 'sodium' && c.bId === 'iris')).toBe(true);
  });

  it('Fabric 互斥明细补全对端真实安装版本，不串用声明方版本', () => {
    const { e, s } = solve([
      "模组 'WorldEditCUI' (worldeditcui) 1.21.1+01 与 模组 'WorldEdit' (worldedit) 的 7.3.1 或 7.3.8 版本 不兼容，但已经安装了的版本是 7.3.8+6939-7d32b45！",
      'NEG_HARD_DEP worldeditcui 1.21.1+01 {breaks worldedit @ [7.3.1 || 7.3.8]}, ROOT_FORCELOAD_SINGLE worldedit 7.3.8+6939-7d32b45',
    ].join('\n'));
    expect(e.type).toBe('fabric_conflict');
    expect(e.conflicts[0].installed).toBe('7.3.8+6939-7d32b45');
    expect(s.evidence).toContain('7.3.8+6939-7d32b45');
    expect(s.evidence).not.toContain('当前 worldedit 7.3.8+6939-7d32b45 1.21.1+01');
  });

  it('Fabric 无界替换保留全部条目，不把占位版本 1 当安装目标', () => {
    const e = {
      type: 'fabric_conflict',
      conflicts: [
        { aId: 'projecte', bId: 'minecraft', a: 'projecte', b: 'minecraft', range: '26.1', installed: '1.20.1', kind: 'dep' },
        { aId: 'helper', bId: 'minecraft', a: 'helper', b: 'minecraft', range: '26.1', installed: '1.20.1', kind: 'dep' },
      ],
      dependencyIssues: [
        { requester: 'projecte', target: 'minecraft', range: '26.1', actual: '1.20.1', relation: 'requires' },
        { requester: 'helper', target: 'minecraft', range: '26.1', actual: '1.20.1', relation: 'requires' },
      ],
      fixReplace: [
        { id: 'projecte', from: '1.3.2', want: '任意版本' },
        { id: 'helper', from: '2.0', want: '任意版本' },
      ],
    };
    const s = buildSolution({}, e);
    expect(s.steps.join(' ')).toContain('projecte（projecte）从 1.3.2');
    expect(s.steps.join(' ')).toContain('helper（helper）从 2.0');
    expect(s.steps.join(' ')).toContain('“任意版本”不是可安装的版本号');
    expect(s.steps.join(' ')).not.toContain('替换为 1');
    expect(s.steps.filter((x) => x.includes('把 minecraft'))).toHaveLength(1);
  });

  it('最终 CSL 自身缺类可越过空范围的早期依赖检查', () => {
    const { e } = solve([
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'fabric_api', Requested by: 'continuity', Expected range: '', Actual version: '0.92.6+1.20.1'",
      'Caused by: java.lang.RuntimeException: java.lang.NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1',
      '\tat MC-BOOTSTRAP/fmlloader@1.20.1-47.4.16/net.minecraftforge.fml.loading.targets.CommonClientLaunchHandler.lambda$makeService$0(CommonClientLaunchHandler.java:25)',
      'Caused by: java.lang.ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V1',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerMod).toBe('customskinloader');
  });

  it('LWJGL 初始化失败同时保留独立 libudev 缺失线索', () => {
    const { e, s } = solve([
      'org.hid4java.HidException: Hidapi did not initialise: dlopen failed: library "libudev.so.1" not found',
      '\tat dev.isxander.controlify.hid.ControllerHIDService.start(ControllerHIDService.java:43)',
      'java.lang.NoClassDefFoundError: Could not initialize class org.lwjgl.system.Library',
      'java.lang.NoClassDefFoundError: Could not initialize class org.lwjgl.glfw.GLFW',
      'Minecraft has crashed!',
    ].join('\n'));
    expect(e.type).toBe('lwjgl_library_init');
    expect(e.optionalNativeLib).toBe('libudev.so.1');
    expect(s.steps.join(' ')).toContain('Controlify HID');
    expect(s.notes.join(' ')).toContain('不能互相替代');
  });

  it('Fabric API 直接下限与组成模块分别保留，且不重复推荐组成模块', () => {
    const { s } = solve([
      "Mod ID: 'fabric-api', Requested by: 'gecko', Expected range: '[0.100.0+1.21,)', Actual version: '[MISSING]'",
      "Mod ID: 'fabric-registry-sync-v0', Requested by: 'veil', Expected range: '[0.116.8+1.21.1,)', Actual version: '[MISSING]'",
      'Fix: add [add:fabric-api 0.100.0+1.21, add:fabric-registry-sync-v0 0.116.8+1.21.1]',
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('一次装齐：fabric-api 0.100.0+1.21');
    expect(s.steps.join(' ')).toContain('fabric-registry-sync-v0');
    expect(s.steps.join(' ')).not.toContain('安装 fabric-registry-sync-v0，');
    expect(s.evidence).not.toContain('等 0 组');
  });
});

describe('第十九批真实日志回归：证据边界与最终优先级', () => {
  const solve = (log, page = '') => {
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    return { e, s: buildSolution({ id: page, title: 'x' }, e) };
  };

  it('长日志保留 Missing ModLoader，并优先于崩溃报告另存', () => {
    const noise = Array.from({ length: 2600 }, (_, i) => `[INFO] harmless line ${i} ${'x'.repeat(90)}`).join('\n');
    const log = [
      'Loading Minecraft 26.2 with NeoForge 26.2.0',
      noise,
      '[Render thread/FATAL]: Error during pre-loading phase: File mods\\Structory_Towers.jar is not a valid mod file',
      'InvalidModFileException: Missing ModLoader in file (Structory_Towers.jar)',
      'Crash report saved to crash.txt',
      "java.lang.NullPointerException: later broken mod state",
    ].join('\n');
    const { e, s } = solve(log);
    expect(e.type).toBe('bad_mod_file');
    expect(e.badJars[0].jar).toBe('Structory_Towers.jar');
    expect(s.evidence).toContain('Missing ModLoader in file');
  });

  it('OSMesa 上下文创建崩溃保留原生与 Java 调用链', () => {
    const { e, s } = solve([
      '# A fatal error has been detected by the Java Runtime Environment',
      'SIGSEGV',
      'Problematic frame:',
      '# C [libOSMesa_8.so+0x703288]',
      'C [libOSMesa_8.so+0x703288]',
      'C [libOSMesa_8.so+0x4cec14] OSMesaCreateContextAttribs+0x234',
      'hs_err_pid123.log',
      'j org.lwjgl.glfw.GLFW.glfwCreateWindow(IILjava/lang/CharSequence;JJ)J+2',
      'Java frames:',
      'j org.lwjgl.glfw.GLFW.glfwCreateWindow(GLFW.java:123)',
    ].join('\n'), 'hs-err-access-violation');
    expect(e.osMesaContextCrash).toBe(true);
    expect(s.fault).toContain('创建 OpenGL 上下文');
    expect(s.evidence).toContain('OSMesaCreateContextAttribs');
    expect(s.steps[0]).not.toContain('光影');
  });

  it('配置早读使用 IllegalState 专用页面', () => {
    const { e, s } = solve([
      'Reported exception thrown!',
      'java.lang.IllegalStateException: Cannot get config value before config is loaded.',
      '\tat handler$clp000$travelersbackpack$fireImmune(TravelersBackpack.java:10)',
    ].join('\n'));
    expect(e.type).toBe('config_not_loaded');
    expect(ENTITY_LABEL[e.type]).toBe('illegal-state-config-not-loaded');
    expect(s.evidence).toContain('travelersbackpack');
  });

  it('PhysX 架构错误同时保留第二个模组的原生初始化失败', () => {
    const { e, s } = solve([
      'Failed to create mod instance. ModID: physicsmod',
      'UnsatisfiedLinkError: libPhysXJniBindings_64.so is for EM_X86_64 (62) instead of EM_AARCH64 (183)',
      'Failed to create mod instance. ModID: rsls',
      'UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
    ].join('\n'));
    expect(e.secondaryNativeFailures[0].modId).toBe('rsls');
    expect(s.evidence).toContain('rsls');
    expect(s.steps.join(' ')).toContain('不能替代这项检查');
  });

  it('最终重载 NPE 保留早期独立模组初始化链接错误', () => {
    const { e, s } = solve([
      'Failed to create mod instance. ModID: addon',
      "java.lang.NoSuchFieldError: Class FMLEnvironment does not have member field 'Dist dist'",
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.NullPointerException: Initializing game',
      '\tat net.minecraft.client.resources.model.ModelManager.reload(ModelManager.java:1)',
      '\tat net.minecraft.server.packs.resources.PreparableReloadListener$SharedState.get(PreparableReloadListener.java:1)',
    ].join('\n'));
    expect(e.type).toBe('runtime_npe');
    expect(e.earlierInitFailure.modId).toBe('addon');
    expect(s.evidence).toContain('NoSuchFieldError');
    expect(s.notes.join(' ')).toContain('分别验证');
  });

  it('配置阶段包导致的 gameMode 空指针给出连接流程排查', () => {
    const { e, s } = solve([
      'Failed to handle packet ClientboundStartConfigurationPacket, disconnecting',
      'java.lang.NullPointerException: Cannot invoke "Level.tickRateManager()" because "this.level" is null',
      'Unreported exception thrown!',
      'java.lang.NullPointerException: Cannot invoke "MultiPlayerGameMode.tick()" because "this.gameMode" is null',
    ].join('\n'));
    expect(e.configurationNpe).toBe(true);
    expect(s.steps[0]).toContain('配置阶段');
  });

  it('Fabric 机器 Fix 的移除建议优先于泛化二选一', () => {
    const { e, s } = solve([
      'NEG_HARD_DEP worldeditcui 1.21.1+01 {breaks worldedit @ [7.3.1 || 7.3.8]}',
      'Fix: add [], remove [worldedit 7.3.8+6939-7d32b45], replace []',
    ].join('\n'), 'fabric-incompatible');
    expect(e.fixRemove[0].id).toBe('worldedit');
    expect(s.steps[0]).toContain('按日志 Fix 建议移除 worldedit');
    expect(s.steps.join(' ')).not.toContain('先动兼容补丁');
  });

  it('缺少前置且 Minecraft 约束互斥时先选择环境路线', () => {
    const { s } = solve([
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'quantified', Requested by: 'jeirewired', Expected range: '[2.2.3,)', Actual version: '[MISSING]'",
      "Mod ID: 'fusion', Requested by: 'connectedglass', Expected range: '[1.2.9,)', Actual version: '[MISSING]'",
      "模组 'JEI Rewired' (jeirewired) 需要 'Minecraft' (minecraft) 的 [1.20.1,1.20.2)、[1.21.1,1.21.2)，但已经安装了的版本 26.3 不对",
    ].join('\n'));
    expect(s.steps[0]).toContain('先解决 Minecraft 版本约束');
    expect(s.steps[0]).toContain('二选一');
  });

  it('联合文件系统路径缺失不虚构具体模组或损坏原因', () => {
    const { e, s } = solve('java.io.UncheckedIOException: cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException: /META-INF/versions');
    expect(e.suspectPage).toBe('unionfilesystem-nosuchfileexception');
    expect(s.steps.join(' ')).not.toContain('相关模组');
    expect(s.notes.join(' ')).toContain('不能据此断定下载不全');
  });

  it('多会话日志只按最后一段判断退出结果', () => {
    const prefix = 'Process exited with status: exit code: 0xc0000409\n===== debug.log =====\nLoaded 100 advancements\n';
    expect(detectOutcome(prefix)).toBe('unknown');
    expect(detectOutcome(`${prefix}\nStopping!\n`)).toBe('launched');
  });
});

describe('通用化：第二十一批真实日志回归', () => {
  it('GPU 设备丢失兜底方案不点名日志未出现的渲染器', () => {
    const s = buildSolution({ id: 'gpudevicelossexception', title: 'x' }, {});
    expect(s.steps.join(' ')).not.toMatch(/MobileGlues|Zink/);
  });

  it('最终 GpuOutOfMemoryException 覆盖早期渲染 NPE，并从真实 Sodium 帧归属', () => {
    const log = [
      'java.lang.NullPointerException: old render warning',
      '---- Minecraft Crash Report ----',
      'Description: Render Frame',
      'com.mojang.blaze3d.GpuOutOfMemoryException: Could not allocate buffer of 313331328',
      '\tat knot//com.mojang.blaze3d.opengl.GlDevice.createBuffer(GlDevice.java:221)',
      '\tat knot//net.caffeinemc.mods.sodium.client.gpu.arena.ArenaAggregator.getBufferOfSizeAtLeast(ArenaAggregator.java:395)',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('gpu_oom');
    expect(e.modId).toBe('sodium');
    const s = buildSolution({ id: 'gpu-out-of-memory', title: 'x' }, e);
    expect(s.fault).toContain('sodium');
    expect(s.evidence).toContain('ArenaAggregator');
    expect(s.steps.join(' ')).not.toContain('minecraft');
  });

  it('FATAL accessor 失败不会被进入世界后的退出码覆盖', () => {
    const log = [
      'logged in with entity id 1',
      '[mixin/FATAL]: Mixin apply failed seedrenderer.dh.mixins.json:WorldGeneratorInjectorAccessor -> com.seibel.distanthorizons.coreapi.DependencyInjection.WorldGeneratorInjector: InvalidAccessorException No candidates were found matching worldGeneratorByLevelWrapper:Ljava/util/HashMap; in com/seibel/distanthorizons/coreapi/DependencyInjection/WorldGeneratorInjector for seedrenderer.dh.mixins.json:WorldGeneratorInjectorAccessor->@Accessor[FIELD_GETTER]::seedgen$generatorsByLevel()Ljava/util/HashMap;',
      'Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('seedrenderer');
    expect(e.accessorField).toBe('worldGeneratorByLevelWrapper');
  });

  it('启动完成前的 raid JSON 缺字段错误有具体资源方案，退出不再被判正常', () => {
    const log = [
      '[Render thread/INFO]: Sound engine started',
      '[Render thread] [cobblemonraiddens/ERROR]: Failed to load raid boss cobblemonraiddens:raid/boss/tornadus.json',
      'com.google.gson.JsonSyntaxException: Missing required field: "raid_type"',
      '\tat knot//com.necro.raid.dens.common.data.raid.RaidBoss.applyDefaults(RaidBoss.java:224)',
      'Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    expect(detectLaunchState(log)).toBe('failed');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('resource_data_error');
    const s = buildSolution({ id: 'data-parse-general', title: 'x' }, e);
    expect(s.evidence).toContain('raid_type');
    expect(s.steps.join(' ')).toContain('tornadus.json');
  });

  it('后台 Pack Analytics 连接失败后继续初始化，JNI 警告和退出码不被它覆盖', () => {
    const log = [
      '[pool-1/ERROR]: Pack Analytics: java.net.ConnectException: Connection refused: connect',
      '\tat TRANSFORMER/packanalytics@1.0.4/toni.packanalytics.PackAnalytics.sendKeepAliveRequest(PackAnalytics.java:169)',
      '[Render thread/INFO]: Sound engine started',
      '[LWJGL] [ThreadLocalUtil] Unsupported JNI version detected',
      'Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('process_exit');
    expect(e.netMessage).toBeUndefined();
    expect(detectLaunchState(log)).toBe('failed');
  });

  it('脱敏 Mixin 配置仍提取 from mod 的归属和目标类', () => {
    const log = [
      'java.lang.RuntimeException: Mixin transformation of net.{MINECRAFT_USERNAME}necraft.class_329 failed',
      'Caused by: org.spongepowered.asm.{MINECRAFT_USERNAME}xin.injection.throwables.InjectionError: Critical injection failure: Callback method equals(ZLnet/{MINECRAFT_USERNAME}necraft/class_1799;)Z in timeclock-common.{MINECRAFT_USERNAME}xins.json:client.GuiMixin from mod timeclock failed injection check, (0/1) succeeded. Scanned 0 target(s). No refMap loaded.',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('timeclock');
    expect(e.mixinConfig).toBe('timeclock-common.{MINECRAFT_USERNAME}xins.json');
    expect(e.targetClass).toBe('net.{MINECRAFT_USERNAME}necraft.class_329');
    expect(e.scannedZero).toBe(true);
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.steps.join(' ')).toContain('timeclock');
    expect(s.steps.join(' ')).not.toMatch(/相关模组|这个模组/);
  });

  it('Theseus 包装路径从真实 gdarp 调用帧归属，不让用户改实例名', () => {
    const log = [
      'Found mod file gdarp-1.0.jar',
      '\t- gdarp 1.0',
      'Caused by: java.nio.file.InvalidPathException: Illegal char <:> at index 16: __THESEUS_UTF8__:QzpcVXNlcnM=',
      '\tat net.dark_roleplay.gdarp.CommonClass.<clinit>(CommonClass.java:33)',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('invalid_path');
    expect(e.invalidPathMod).toBe('gdarp');
    const s = buildSolution({ id: 'invalid-path-illegal-char', title: 'x' }, e);
    expect(s.steps.join(' ')).toContain('__THESEUS_UTF8__:');
    expect(s.steps.join(' ')).toContain('gdarp');
    expect(s.steps.join(' ')).not.toContain('实例名称');
  });

  it('mcreator 公共包段不冒充模组 ID，按键 NPE 归属 terramity', () => {
    const log = [
      '\t- terramity 0.9.8',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.client.multiplayer.ClientPacketListener.m_104910_()" because the return value of "net.minecraft.client.Minecraft.m_91403_()" is null',
      '\tat TRANSFORMER/terramity@0.9.8/net.mcreator.terramity.init.TerramityModKeyMappings$3.m_7249_(TerramityModKeyMappings.java:64)',
      '\tat net.minecraft.client.KeyMapping.m_90837_(KeyMapping.java:10)',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('keymapping_npe');
    expect(e.keyModId).toBe('terramity');
    const s = buildSolution({ id: 'null-pointer-exception', title: 'x' }, e);
    expect(s.steps.join(' ')).toContain('terramity');
    expect(s.steps.join(' ')).not.toContain('mcreator');
  });

  it('最终配置注册 NPE 指向缺失的配置目标，不盲删 Suspected Mods', () => {
    const log = [
      '\t- sodium 0.9.0',
      '\t- sodium_extra 1.0',
      'Failure message: productivebeesgenesis encountered an error while dispatching RegisterCapabilitiesEvent',
      '---- Minecraft Crash Report ----',
      'Description: Mod \'sodium_extra\' failed while registering config options.',
      'java.lang.NullPointerException: Mod with id sodium_extra not found in ModList',
      '\tat knot//net.caffeinemc.mods.sodium.neoforge.config.ConfigLoaderForge.lambda$getModMetadata$0(ConfigLoaderForge.java:1)',
      'Suspected Mods: Sodium (sodium), Version: 0.9.0',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('runtime_npe');
    expect(e.configRegistrationMod).toBe('sodium_extra');
    const s = buildSolution({ id: 'null-pointer-exception', title: 'x' }, e);
    expect(s.fault).toContain('sodium_extra');
    expect(s.steps.join(' ')).toContain('sodium_extra');
    expect(s.steps.join(' ')).not.toContain('先暂时移出 sodium');
  });

  it('缺方法证据不再写成同时缺字段', () => {
    const e = { type: 'linkage', linkKind: 'NoSuchMethodException', member: 'demo.Target.call()', hostMod: 'demo' };
    const s = buildSolution({ id: 'nosuchmethoderror', title: 'x' }, e);
    expect(s.evidence).toContain('没有这个方法');
    expect(s.evidence).not.toContain('字段/方法');
  });

  it('NoSuchMethodException 页面使用 nosuchmethoderror', () => {
    const log = 'java.lang.NoSuchMethodException: net.minecraft.world.item.alchemy.PotionBrewing.addMix(net.minecraft.world.item.alchemy.Potion,net.minecraft.world.item.Item,net.minecraft.world.item.alchemy.Potion)\n\tat TRANSFORMER/vintagedelight@0.1.6/net.ribs.vintagedelight.mobEffects.CustomPotionBrewing.addMix(CustomPotionBrewing.java:11)';
    const e = applyPriority(log, extractEntities(log));
    expect(e.suspectPage).toBe('nosuchmethoderror');
  });
});

describe('通用化：第二十二批真实日志回归', () => {
  it('JEI 捕获插件初始化异常并继续运行时不再判启动崩溃', () => {
    const log = [
      'java.lang.ClassNotFoundException: optional.api.Event',
      '[Render thread/ERROR]: Caught an error from mod plugin: class demo.JeiPlugin demo:jei_plugin',
      'java.lang.ExceptionInInitializerError: null',
      'Caused by: java.lang.IllegalStateException: Can not register to a locked registry.',
      '[Render thread/INFO]: Registering recipes took 2.5 seconds',
      ...Array.from({ length: 20 }, (_, i) => `[Render thread/INFO]: normal progress ${i}`),
    ].join('\n');
    expect(detectOutcome(log)).toBe('unknown');
    expect(detectLaunchState(log)).toBe('normal');
  });

  it('最终世界生成负数位集错误覆盖早期权限警告并从 jar 归属', () => {
    const log = [
      'java.nio.file.AccessDeniedException: /sys/devices/system/cpu/cur_freq',
      '---- Minecraft Crash Report ----',
      'Description: Feature placement',
      'java.lang.NegativeArraySizeException: nbits < 0: -1',
      '\tat raccoonman.reterraforged.world.worldgen.feature.template.buffer.BufferBitSet.set(BufferBitSet.java:25) ~[reterraforged-0.0.6-forge-1.20.1.jar!/:?]',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('worldgen_negative_size');
    expect(e.modId).toBe('reterraforged');
    const s = buildSolution({ id: 'runtimeexception', title: 'x' }, e);
    expect(s.fault).toContain('reterraforged');
    expect(s.steps.join(' ')).not.toContain('不要删模组');
  });

  it('联网崩溃不借用日志其它位置的 GitHub 链接当目标主机', () => {
    const log = [
      'Please report Connector issues: https://github.com/Sinytra/Connector/issues',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.net.ConnectException: null',
      '\tat org.groovymc.gml.mappings.MappingsProvider.downloadFile(MappingsProvider.groovy:281) ~[gml-4.0.11-all.jar!/:4.0.11]',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('net_timeout');
    expect(e.netHost).toBeUndefined();
    const s = buildSolution({ id: 'connection-refused', title: 'x' }, e);
    expect(s.evidence).not.toContain('github.com');
    expect(s.notes.join(' ')).not.toContain('移除模组无效');
  });

  it('已有明确进世界标记时，早期已捕获链接异常不再判崩溃', () => {
    const log = [
      'java.lang.NoSuchMethodException: demo.Target.oldMethod()',
      '[Render thread/WARN]: Time from main menu to in-game was 11.7 seconds',
      '[Render thread/INFO]: normal world progress',
    ].join('\n');
    expect(detectOutcome(log)).toBe('launched');
    expect(detectLaunchState(log)).toBe('normal');
  });

  it('加载器版本不足优先于旁边被跳过的 Fabric jar', () => {
    const log = [
      'File mods/demo-fabric.jar is a Fabric mod and cannot be loaded',
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      "\tMod ID: 'neoforge', Requested by: 'demo', Expected range: '[21.1.262,)', Actual version: '21.1.190'",
      '[main/ERROR]: Skipping early mod setup due to previous error',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('version_mismatch');
    expect(e.target).toBe('neoforge');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.steps.join(' ')).toContain('21.1.262');
    expect(s.steps.join(' ')).not.toContain('LoadingOverlay');
  });

  it('实时 ReportedException 的 Caused by NPE 使用 handler 模组归属', () => {
    const log = [
      '[Render thread/ERROR]: Reported exception thrown!',
      'net.minecraft.ReportedException: mouseClicked event handler',
      '\tat net.minecraft.client.gui.screens.Screen.m_96579_(Screen.java:444)',
      'Caused by: java.lang.NullPointerException: Cannot invoke "net.minecraft.world.inventory.Slot.m_7993_()" because "slot" is null',
      '\tat net.minecraft.client.gui.screens.inventory.InventoryScreen.handler$dak000$betterAmmoBox(InventoryScreen.java:1028)',
      '[Render thread/FATAL]: Preparing crash report',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('runtime_npe');
    expect(e.runtimeMod).toBe('betterAmmoBox');
    expect(e.npe).toContain('slot');
    const s = buildSolution({ id: 'null-pointer-exception', title: 'x' }, e);
    expect(s.fault).toContain('betterAmmoBox');
  });

  it('Unreported 实时 OpenGL 根因覆盖早期 401', () => {
    const log = [
      '[Realms/ERROR]: 401 Unauthorized',
      '[Render thread/ERROR]: Unreported exception thrown!',
      "java.lang.RuntimeException: Xaero's World Map has crashed!",
      '\tat knot//xaero.map.MapProcessor.onRenderProcess(MapProcessor.java:616)',
      '\tat net.minecraft.client.render.GameRenderer.handler$ehb002$xaeroworldmap$onRenderEnd(GameRenderer.java:14975)',
      'Caused by: xaero.map.exception.OpenGLException: OpenGL error: 1282',
      '\tat knot//xaero.map.graphics.OpenGlHelper.copyTextureToBGRAPackBuffer(OpenGlHelper.java:155)',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('render_opengl_error');
    expect(e.modId).toBe('xaeroworldmap');
    const s = buildSolution({ id: 'opengl-general', title: 'x' }, e);
    expect(s.fault).toContain('1282');
  });

  it('进世界后服务器抑制的 Container click 不覆盖正常收尾', () => {
    const log = [
      '[Render thread/INFO]: logged in with entity id 1',
      '[Server thread/ERROR]: Failed to handle packet ServerboundContainerClickPacket, suppressing error',
      'net.minecraft.ReportedException: Container click',
      'Caused by: java.lang.UnsupportedOperationException: non-cancelable event',
      '[Render thread/INFO]: Saving and pausing game...',
      '[Render thread/INFO]: Stopping!',
    ].join('\n');
    expect(detectOutcome(log)).toBe('launched');
    expect(detectLaunchState(log)).toBe('normal');
  });

  it('最终原生纹理分配失败覆盖早期 401，且不点名模组', () => {
    const log = [
      '[Realms/ERROR]: 401 Unauthorized',
      '[Render thread/INFO]: logged in with entity id 1',
      '[Render thread/ERROR]: Reported exception thrown!',
      'net.minecraft.ReportedException: Exception on worker thread',
      'Caused by: java.lang.IllegalStateException: Unable to allocate texture of size 64x64 (4 channels)',
      '\tat com.mojang.blaze3d.platform.NativeImage.<init>(NativeImage.java:78)',
      '\tat net.minecraft.client.renderer.GameRenderer.lambda$takeAutoScreenshot$1(GameRenderer.java:605)',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('texture_alloc_failed');
    expect(e.textureScreenshot).toBe(true);
    const s = buildSolution({ id: 'illegalstateexception', title: 'x' }, e);
    expect(s.fault).toContain('64x64');
    expect(s.steps.join(' ')).not.toMatch(/移除\s*\S*模组|删除模组/);
  });
});

describe('通用化：第二十三批真实日志回归', () => {
  it('仅设置用户或创建窗口不能证明正常启动', () => {
    const log = '[main/INFO]: Setting user: Steve\n[Render thread/INFO]: Created window using SDL video driver: windows';
    expect(detectOutcome(log)).toBe('unknown');
    expect(detectLaunchState(log)).toBe('unknown');
  });

  it('认证服务不可用不冒充 HTTP 401', () => {
    const e = extractEntities('java.net.SocketTimeoutException: Read timed out\ncom.mojang.authlib.yggdrasil.YggdrasilAuthenticationException: Services are unavailable\ncom.mojang.authlib.exceptions.AuthenticationUnavailableException');
    expect(e.type).toBe('auth_unavailable');
    expect(buildSolution({}, e).evidence).toContain('不是 HTTP 401');
  });

  it('最终依赖 FATAL 覆盖后台 ZIP 损坏异常', () => {
    const log = [
      '[Worker/ERROR]: java.util.zip.ZipException: zip END header not found',
      "\tMod ID: 'tacz', Requested by: 'demo', Expected range: '[1.2.0,)', Actual version: '1.1.6'",
      '[main/FATAL]: Error during pre-loading phase',
      'net.minecraftforge.fml.ModLoadingException: Mod demo requires tacz 1.2.0 or above',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('version_mismatch');
    expect(e.target).toBe('tacz');
  });

  it('最终多个缺失前置全部进入方案', () => {
    const log = [
      "Mod ID: 'alpha', Requested by: 'demo_a', Expected range: '[2.4,)', Actual version: '[MISSING]'",
      "Mod ID: 'fabric_api', Requested by: 'demo_b', Expected range: '', Actual version: '[MISSING]'",
      '[main/FATAL]: Error during pre-loading phase',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({}, e);
    expect(e.type).toBe('missing_dep');
    expect(s.evidence).toContain('alpha');
    expect(s.evidence).toContain('fabric_api');
  });

  it('任意版本缺前置不伪造脱敏或大于等于约束', () => {
    const e = extractEntities("Mod ID: 'fruit', Requested by: 'demo', Expected range: '*', Actual version: '[MISSING]'");
    const s = buildSolution({}, e);
    expect(s.evidence).not.toContain('脱敏');
    expect(s.steps.join(' ')).not.toContain('大于等于');
  });

  it('最终帧缓冲异常使用真实 Ponder 调用帧覆盖早期权限错误', () => {
    const log = [
      'java.io.IOException: error=13, Permission denied',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED',
      '\tat com.mojang.blaze3d.pipeline.RenderTarget.enableStencil(RenderTarget.java:317) ~[client-1.20.1.jar!/:?]',
      '\tat net.createmod.catnip.gui.UIRenderHelper$CustomRenderTarget.create(UIRenderHelper.java:390) ~[Ponder-Forge-1.20.1-1.0.91.jar!/:1.0.91]',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('gl_framebuffer');
    expect(e.glMod).toBe('ponder');
    expect(buildSolution({}, e).evidence).toContain('ponder');
  });

  it('状态表列名不成为模组，真实 Chameleon 调用帧优先', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NoSuchMethodError: net.minecraft.util.NonNullList.create()Lnet/minecraft/util/NonNullList;',
      '\tat com.jaquadro.minecraft.chameleon.resources.ModelRegistry.registerItemMapping(ModelRegistry.java:135) ~[ModelRegistry.class:?]',
      '| State | U = Unloaded |',
      '[10:00:00] [main/INFO]: | LCH | chameleon | 1.12.2-4.1.3 | Chameleon-1.12.2-4.1.3.jar | None |',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('final_member_mismatch');
    expect(e.memberOwner).toBe('chameleon');
    expect(buildSolution({}, e).fault).not.toContain('State');
  });

  it('只有 Minecraft 版本约束时使用实例版本方案，不生成 undefined 依赖', () => {
    const log = [
      'Loading Minecraft 1.20 with Fabric Loader 0.20.1',
      'Immediate reason: [HARD_DEP sodium 0.5.13 {depends minecraft @ [1.20.1]}]',
      "模组 'Sodium' (sodium) 0.5.13 需要 'Minecraft' (minecraft) 的 1.20.1 版本，但已经安装了的版本 1.20 不对！",
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('fabric_version_mismatch');
    const s = buildSolution({}, e);
    expect(JSON.stringify(s)).not.toContain('undefined');
    expect(s.steps.join(' ')).toContain('支持 Minecraft 1.20');
  });

  it('Fabric 摘要收集全部独立阻塞项并区分当前版本', () => {
    const log = [
      'Loading Minecraft 1.21.11 with Fabric Loader 0.19.5',
      'Immediate reason: [HARD_DEP_NO_CANDIDATE jei **.**.**.** {depends mezz_config @ [>=0.6.10 <1.0.0]}]',
      'Reason: [HARD_DEP jei **.**.**.** {depends mezz_config @ [>=0.6.10 <1.0.0]}, HARD_DEP sodium-extra 0.9.6 {depends fabricloader @ [>=0.20.1]}, HARD_DEP gca 2.12.10 {depends minecraft @ [>=26.4-]}]',
      'net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('dep_version_mismatch');
    expect(e.dependencyIssues.map((x) => x.target)).toEqual(['mezz_config', 'fabricloader', 'minecraft']);
    const s = buildSolution({}, e);
    expect(s.steps.join(' ')).toContain('安装 mezz_config');
    expect(s.steps.join(' ')).toContain('gca');
    expect(s.evidence).not.toContain('当前安装 2.12.10');
  });

  it('单条结构化 Fabric 依赖也生成完整方案，不出现 undefined', () => {
    const log = [
      'Loading Minecraft 1.21.11 with Fabric Loader 0.19.5',
      'Immediate reason: [HARD_DEP demo 1.0 {depends sodium @ [>=0.6.0]}]',
      "模组 'Demo' (demo) 1.0 需要 模组 'Sodium' (sodium) 的 0.6.0 及以上版本，但已经安装了的版本 0.5.0 不对！",
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    const s = buildSolution({}, e);
    expect(e.type).toBe('version_mismatch');
    expect(JSON.stringify(s)).not.toContain('undefined');
    expect(s.steps.join(' ')).toContain('sodium');
  });

  it('仅由摘要推断出的缺前置不把纯互斥升级成通用版本冲突', () => {
    const log = [
      'Immediate reason: [HARD_DEP_NO_CANDIDATE demo-extra 1.0 {depends demo @ [1.0]}]',
      'Reason: [HARD_DEP demo-extra 1.0 {depends demo @ [1.0]}, NEG_HARD_DEP other 1.0 {breaks iris @ [>=1.0]}]',
      'Incompatible mods found!',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_conflict');
    expect(e.dependencyIssues[0].actual).toBe('[MISSING]');
  });

  it('最终 ModLoadingException 的 Caused by NPE 清除早期缺类主题', () => {
    const log = [
      '[main/WARN]: Error loading class: optional.api.Event (java.lang.ClassNotFoundException: optional.api.Event)',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'net.minecraftforge.fml.ModLoadingException: Creeper Expansion (creeperexpansion) encountered an error',
      'Caused by: java.lang.NullPointerException: itemlike is null',
      '\tat net.tonicarter.creeperexpansion.forge.ForgeClient.lambda$init$1(ForgeClient.java:28) ~[creeperexpansion-1.0.2-forge-1.20.1.jar!/:1.0.2]',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('runtime_npe');
    expect(e.runtimeMod).toBe('creeperexpansion');
    expect(e.missingClass).toBeUndefined();
    expect(buildSolution({}, e).evidence).not.toContain('optional.api');
  });

  it('最终 MixinApplyError 采用点名的配置和缺注解根因', () => {
    const log = [
      '[main/WARN]: Error loading class: scalablelux.MixinChunkSystemHooks',
      '[main/FATAL]: A mod crashed on startup!',
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [demo.mixins.json:DemoMixin from mod demo] from phase [DEFAULT] in config [demo.mixins.json] FAILED during PREPARE',
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: The mixin \'demo.MixinDemo\' is missing an @Mixin annotation',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('mixin_annotation_missing');
    expect(e.modId).toBe('demo');
    expect(e.suspectPage).toBe('mixin-class-target-missing');
    expect(e.mixinDetail).toContain('missing an @Mixin annotation');
    expect(buildSolution({}, e).evidence).not.toContain('scalablelux');
  });

  it('只有原版帧的实时下标越界不虚构模组方案', () => {
    const log = [
      '[Render thread/ERROR]: Unreported exception thrown!',
      'java.lang.IndexOutOfBoundsException',
      '\tat java.base/java.nio.Buffer.checkIndex(Buffer.java:767)',
      '\tat knot//com.mojang.blaze3d.platform.InputConstants.isKeyDown(InputConstants.java:626)',
      '\tat knot//net.minecraft.client.MouseHandler.grabMouse(MouseHandler.java:431)',
    ].join('\n');
    const e = applyPriority(log, extractEntities(log));
    expect(e.type).toBe('runtime_index');
    expect(buildSolution({}, e).steps.join(' ')).not.toContain('第一个非原版帧');
  });

  it('最终 MixinApplyError 中的指定类缺失优先于外层包装', () => {
    const log = [
      'Found mod file "demo-1.0-sources.jar" [locator: mods]',
      '[main/FATAL]: A mod crashed on startup!',
      "Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [demo.mixins.json:DemoMixin from mod demo] from phase [DEFAULT] FAILED during PREPARE",
      "Caused by: org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: The specified mixin 'demo.mixin.DemoMixin' was not found",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin_class_missing');
    expect(e.mixinClass).toBe('demo.mixin.DemoMixin');
    expect(e.mixinSourcesJar).toBe('demo-1.0-sources.jar');
    expect(buildSolution({}, e).steps.join(' ')).toContain('不带 -sources');
  });

  it('无完整报告时保留首个模组实例化失败及其真实调用帧', () => {
    const log = [
      'java.lang.IllegalArgumentException: Legacy config parsing produced no usable updates',
      '[modloading-worker-0/ERROR]: Failed to create mod instance. ModID: teams, class demo.Teams',
      'java.lang.ArrayIndexOutOfBoundsException: Index 1 out of bounds for length 0',
      '\tat TRANSFORMER/events@1.0/demo.EventFactory.register(EventFactory.java:20)',
      '\tat TRANSFORMER/teams@2.0/demo.Teams.<init>(Teams.java:10)',
      'Crash report saved to crash-fml.txt',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mod_init_crash');
    expect(e.modId).toBe('teams');
    expect(e.initFrame).toContain('TRANSFORMER/teams@2.0');
    expect(e.initDependencyMod).toBe('events');
  });

  it('长日志压缩保留中段模组实例化失败及调用帧', () => {
    const failure = [
      '[modloading-worker-0/ERROR]: Failed to create mod instance. ModID: teams, class demo.Teams',
      'java.lang.ArrayIndexOutOfBoundsException: Index 1 out of bounds for length 0',
      '\tat TRANSFORMER/teams@2.0/demo.Teams.<init>(Teams.java:10)',
    ].join('\n');
    const raw = `${'ordinary startup line\n'.repeat(1000)}${failure}${'ordinary shutdown line\n'.repeat(5000)}`;
    const prepared = condenseLog(raw, 4000);
    expect(prepared).toContain('Failed to create mod instance');
    const e = extractEntities(prepared);
    expect(e.type).toBe('mod_init_crash');
    expect(e.modId).toBe('teams');
    expect(e.initFrame).toContain('TRANSFORMER/teams@2.0');
  });

  it('FCL 导入控制器配置的 OOM 不归 Android 框架或游戏模组', () => {
    const log = [
      'java.lang.OutOfMemoryError: Failed to allocate a 411679211 byte allocation',
      '\tat dalvik.system.VMRuntime.newNonMovableArray(Native Method)',
      '\tat com.tungsten.fclcore.util.io.FileUtils.readText(FileUtils.java:115)',
      '\tat com.tungsten.fclcore.ui.controller.ControllerManagePage.importController(ControllerManagePage.java:50)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({}, e);
    expect(e.launcherConfigOom).toBe(true);
    expect(e.oomMod).toBeUndefined();
    expect(s.steps.join(' ')).not.toContain('dalvik.system.VMRuntime');
    expect(s.steps.join(' ')).not.toContain('增大游戏');
  });

  it('最终 Optional 取空采用实时 Armortip 帧而非早期包名', () => {
    const log = [
      'java.lang.NullPointerException: early',
      '\tat jeresources.collection.TradeList.addMerchantRecipe(TradeList.java:10)',
      '---- Minecraft Crash Report ----',
      'Description: Rendering screen',
      'java.lang.RuntimeException: Rendering screen',
      'Caused by: java.util.NoSuchElementException: No value present',
      '\tat java.base/java.util.Optional.orElseThrow(Optional.java:377)',
      '\tat knot//net.bmjo.armortip.client.gui.ArmortipRenderer.renderArmorTrim(ArmortipRenderer.java:92) ~[armortip-1.0.jar!/:1.0]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('nosuch_element');
    expect(e.noSuchMod).toBe('armortip');
    expect(buildSolution({}, e).steps.join(' ')).not.toContain('移出 collection');
  });

  it('DataStore 的 ENOSPC 不扩写为游戏存档保存失败', () => {
    const log = [
      'java.io.IOException: write failed: ENOSPC (No space left on device)',
      '\tat androidx.datastore.core.okio.OkioWriteScope.writeData(OkioStorage.kt:252)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.diskWriteContext).toContain('DataStore');
    expect(buildSolution({}, e).evidence).not.toContain('是在保存时');
  });

  it('最终保存实体注册表缺失覆盖早期配置警告', () => {
    const log = [
      'java.lang.IllegalStateException: Cannot get config value before config is loaded.',
      '---- Minecraft Crash Report ----',
      'Description: Saving entity NBT',
      'java.lang.IllegalStateException: Element Reference{ResourceKey[minecraft:enchantment / minecraft:vanishing_curse]=Enchantment} is not valid in current registry set',
      'Error saving [1 minecraft:fishing_rod]. Original cause: java.lang.IllegalStateException',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('save_registry_missing');
    expect(e.saveRegistry).toBe('minecraft:vanishing_curse');
    expect(e.modId).toBeUndefined();
    expect(buildSolution({}, e).steps.join(' ')).not.toContain('patchouli');
  });

  it('无消息异常Initializer根因NPE覆盖早期网络超时', () => {
    const log = [
      'java.net.SocketTimeoutException: Read timed out',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.ExceptionInInitializerError',
      '\toneconfig | OneConfig | oneconfig | 1.0 | FABRIC',
      '\tat org.lwjgl.system.SharedLibraryLoader.load(SharedLibraryLoader.java:70)',
      '\tat cc.polyfrost.oneconfig.internal.renderer.NanoVGHelperImpl.setupAndDraw(NanoVGHelperImpl.java:125)',
      'Caused by: java.lang.NullPointerException',
      '\tat org.lwjgl.Version.<clinit>(Version.java:25)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('runtime_npe');
    expect(e.runtimeMod).toBe('oneconfig');
    expect(e.npeRootClass).toBe('org.lwjgl.Version');
    expect(e.netError).toBeUndefined();
  });

  it('最终 Fabric 入口缺 FTB Library 压过早期 Mixin 警告', () => {
    const log = [
      '[FabricLoader/Mixin/WARN]: Critical injection failure: necronomicon item.AnimatedItemNameMixin',
      '[Render thread] [necronomicon/INFO]: Config initialized',
      '---- Minecraft Crash Report ----',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'create_questing'",
      'Caused by: java.lang.NoClassDefFoundError: dev/ftb/mods/ftblibrary/ui/Theme',
      '\tat knot//elocindev.create_questing.fabric.theme.ThemeSetup.setup(ThemeSetup.java:10)',
      'Caused by: java.lang.ClassNotFoundException: dev.ftb.mods.ftblibrary.ui.Theme',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({}, e);
    expect(e.type).toBe('fabric_entrypoint');
    expect(e.modId).toBe('create_questing');
    expect(e.missingLib).toBe('ftblibrary');
    expect(s.evidence).toContain('ftblibrary/ui/Theme');
    expect(s.steps.join(' ')).toContain('ftblibrary');
    expect(s.fault).not.toContain('necronomicon');
  });

  it('退出码前的 Minecraft 客户端核心 jar 不能建议移出 mods', () => {
    const log = [
      '[main/INFO]: Found mod file client-1.21.1-20240808.144430-srg.jar of type MOD',
      '[Render thread/INFO]: [com.github.tartaricacid.touhoulittlemaid.client.renderer.entity.EntityMaidRenderer.addAdditionMaidLayer:218]',
      '# Process exited with status: exit code: 0xffffffff',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({}, e);
    expect(e.type).toBe('process_exit');
    expect(e.exitModJar).toBeUndefined();
    expect(JSON.stringify(s)).not.toContain('先把 client-');
  });

  it('资源加载中途退出保留真实末行而非启动早期占位', () => {
    const log = [
      'Error loading class: optional/probe/Class (java.lang.ClassNotFoundException: optional.probe.Class)',
      '[Render thread] [net.minecraft.client.renderer.texture.TextureAtlas/INFO]: Created: 1024x512x0 minecraft:textures/atlas/blocks.png-atlas',
      '[Render thread] [ModernUI-MC/INFO]: Reloaded text layout engine, res level: 4 to 4',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({}, e);
    expect(e.logPhase).toBe('resource');
    expect(s.fault).toContain('资源加载阶段');
    expect(s.evidence).toContain('Reloaded text layout engine');
    expect(s.evidence).not.toContain('最后停在「启动早期」');
  });

  it('粒子着色器版本失败只建议直接归属模组', () => {
    const log = [
      'Caused by: java.lang.IllegalStateException: Link error: Error: shader version mismatch',
      '\tat forge.fun.qu_an.minecraft.asyncparticles.client.core.particle.gpu_acceleration.opengl.ParticleTransformFeedbackShader.<init>(ParticleTransformFeedbackShader.java:18) ~[AsyncParticles-20.1.4.8-1.20.1.jar%23162!/:?]',
      '\tembeddium-0.3.31+mc1.20.1.jar | embeddium | 0.3.31+mc1.20.1 | FORGE',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({}, e);
    expect(e.shaderMod).toBe('asyncparticles');
    expect(s.steps.join(' ')).toContain('asyncparticles');
    expect(s.steps.join(' ')).not.toMatch(/(?:关闭|升级|移除) (?:Sodium|Iris)/i);
  });

  it('Fabric Fix 明确替换 Sodium 时不添加冲突的 Iris 升级路线', () => {
    const log = [
      'Immediate reason: [HARD_DEP iris 1.11.4+mc26.2 {depends sodium @ [0.9.x]}, NEG_HARD_DEP sodium 0.9.4+mc26.2 {breaks iris @ [<=1.11.4]}]',
      'Reason: [NEG_HARD_DEP sodium 0.9.4+mc26.2 {breaks iris @ [<=1.11.4]}]',
      'Fix: add [], remove [], replace [[sodium 0.9.4+mc26.2] -> add:sodium 0.9- ([[0.9-,0.10-)])]',
      'Incompatible mods found!',
      'net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!',
      '确定了一种可能的解决方法，这样做可能会解决你的问题：',
      "\t - 将 模组 'Sodium' (sodium) 0.9.4+mc26.2 替换为与这一模组兼容的 任意 0.9.x 版本：",
      '\t\t - iris 1.11.4+mc26.2',
      "\t - 模组 'Sodium' (sodium) 0.9.4+mc26.2 与 模组 'Iris' (iris) 的 1.11.4 及以下版本 不兼容，但已经安装了的版本是 1.11.4+mc26.2！",
    ].join('\n');
    const s = buildSolution({}, extractEntities(log));
    expect(s.steps.join(' ')).toContain('[0.9-,0.10-)');
    expect(s.steps.join(' ')).not.toContain('把 iris 升');
  });

  it('认证证据不把 Java 可执行文件路径写成接口', () => {
    const log = [
      'Env: PATH=/data/user/0/com.tungsten.fcl/app_runtime/java/jre17/bin:/system/bin',
      'Failed to verify authentication',
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
    ].join('\n');
    const s = buildSolution({}, extractEntities(log));
    expect(s.evidence).toContain('InvalidCredentialsException');
    expect(s.evidence).not.toContain('jre17/bin');
  });

  it('ModDirector 联网失败主动退出优先于安全管理器包装', () => {
    const log = [
      'net.jan.moddirector.core.exception.ModDirectorException: Failed to retrieve StopModReposts database',
      'Caused by: java.net.ConnectException: Connection timed out: connect',
      'net.minecraftforge.fml.relauncher.FMLSecurityManager$ExitTrappedException',
      '\tat java.lang.System.exit(System.java:971)',
      '\tat net.jan.moddirector.core.ModDirector.errorExit(ModDirector.java:159)',
    ].join('\n');
    const s = buildSolution({}, extractEntities(log));
    expect(s.fault).toContain('ModDirector');
    expect(s.steps.join(' ')).toContain('网络');
    expect(s.steps.join(' ')).not.toContain('重新安装 Forge');
    expect(s.steps.join(' ')).not.toContain('换 Java 没用');
  });
});

describe('通用化：第二十五批真实日志回归', () => {
  const solve = (log) => {
    const e = extractEntities(log);
    return { e, s: buildSolution({}, e) };
  };

  it('Minecraft 约束与后续 API 缺失分别作为主因和二次检查', () => {
    const { e, s } = solve([
      "Mod ID: 'minecraft', Requested by: 'mezz_config', Expected range: '[1.21.1]', Actual version: '1.21'",
      'NoSuchMethodError: net.minecraft.CrashReport.forThrowable',
    ].join('\n'));
    expect(e.type).toBe('version_mismatch');
    expect(s.evidence).toContain('NoSuchMethodError');
    expect(s.steps.join(' ')).toContain('先解决版本约束');
    expect(s.steps.join(' ')).not.toMatch(/OptiFine|混用/);
  });

  it('NVIDIA 驱动崩溃不排除模组渲染触发', () => {
    const { s } = solve([
      '# A fatal error has been detected',
      '# SIGSEGV',
      '# Problematic frame:',
      '# C  [nvoglv64.dll+0x636781]',
      'Java frames:',
      'j  org.lwjgl.opengl.GL11C.nglDrawElements(Native Method)',
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('仍可能由模组的渲染调用触发');
    expect(s.steps.join(' ')).not.toContain('和存档、模组数据无关');
  });

  it('CONSTRUCT 阶段多个 ASM ClassReader 失败列出所有模组且不误判配置语法', () => {
    const { e, s } = solve([
      'Failed to create mod instance. ModID: spartanfire, class krelox.spartanfire.SpartanFire',
      'java.lang.IllegalArgumentException',
      '\tat org.objectweb.asm@9.9.1/org.objectweb.asm.ClassReader.<init>(ClassReader.java:263)',
      'Failed to create mod instance. ModID: iceandfire_curios, class net.mcreator.iceandfirecurios.IceandfireCuriosMod',
      'java.lang.IllegalArgumentException',
      '\tat org.objectweb.asm@9.9.1/org.objectweb.asm.ClassReader.<init>(ClassReader.java:263)',
      'Failed to complete lifecycle event CONSTRUCT, 2 errors found',
    ].join('\n'));
    expect(e.type).toBe('mod_construct_failed');
    expect(e.constructMods.map((x) => x.id)).toEqual(['spartanfire', 'iceandfire_curios']);
    expect(s.fault).toContain('spartanfire、iceandfire_curios');
    expect(JSON.stringify(s)).not.toContain('键名、引号或不可见字符');
    expect(ENTITY_LABEL[e.type]).toBeTruthy();
  });

  it('服务器 Kotlin 缺类按真实 Cobblemon 调用帧归属', () => {
    const { e, s } = solve([
      'Encountered an unexpected exception',
      'java.lang.NoClassDefFoundError: kotlin/coroutines/jvm/internal/SpillingKt',
      '\tat knot//com.cobblemon.mod.common.api.tms.TMMoveManager$scheduleFullSyncFromStores$iterator$1.invokeSuspend(TMMoveManager.java:83)',
      'Caused by: java.lang.ClassNotFoundException: kotlin.coroutines.jvm.internal.SpillingKt',
      ' - cobblemon 1.8.4+1.21.1',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.runtimeMissingMod).toBe('cobblemon');
    expect(s.fault).toContain('Kotlin');
    expect(s.evidence).toContain('TMMoveManager');
    expect(e.suspectPage).toBe('noclassdeffounderror');
  });

  it('LWJGL 无上下文原生致命错误覆盖早期后台 NPE', () => {
    const { e, s } = solve([
      'Caused by: java.lang.NullPointerException',
      '\tat oshi.hardware.platform.linux.LinuxHardwareAbstractionLayer.<init>',
      'FATAL ERROR in native method: [LWJGL] Thread[#3,Render thread,5,main]: No context is current or a function that is not available in the current context was called. The JVM will abort execution.',
      '\tat org.lwjgl.opengl.GL30C.nglGenFramebuffers',
    ].join('\n'));
    expect(e.type).toBe('gl_context_missing');
    expect(s.evidence).toContain('No context is current');
    expect(s.notes.join(' ')).toContain('不是最终根因');
  });

  it('Java 25 解析失败保留启动器游戏版本并明确 1.20.1 用 Java 17', () => {
    const { e, s } = solve([
      '▷ Minecraft Info: 1.20.1, Forge - 47.3.0',
      'java version 25.0.5.1-internal',
      'Error loading class: net/minecraft/server/MinecraftServer (java.lang.IllegalArgumentException: Unsupported class file major version 69)',
      'Mixin transformation of net.minecraft.server.MinecraftServer failed',
      'Caused by: org.spongepowered.asm.mixin.throwables.ClassMetadataNotFoundException: net.minecraft.client.Minecraft',
    ].join('\n'));
    expect(e.type).toBe('java_too_new');
    expect(e.mcVersion).toBe('1.20.1');
    expect(s.steps.join(' ')).toContain('Java 17');
    expect(ENTITY_LABEL[e.type]).toBe('java-too-new');
    expect(detectLaunchState('MixinTransformerError\nClassMetadataNotFoundException: net.minecraft.client.Minecraft')).toBe('failed');
  });

  it('最终入口缺类不覆盖已有依赖清单或原版映射缺失', () => {
    const { e: dep } = solve([
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'ftblibrary', Requested by: 'create_questing', Expected range: '*', Actual version: '[MISSING]'",
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'create_questing'",
      'Caused by: java.lang.NoClassDefFoundError: dev/ftb/mods/ftblibrary/ui/Theme',
    ].join('\n'));
    expect(dep.type).toBe('missing_dep');
    const { e: mapping } = solve([
      'Incompatible mods found!',
      'NEG_HARD_DEP sodium 0.9.3 {breaks iris @ [<=1.12.0]}',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'sodium'",
      'Caused by: java.lang.NoClassDefFoundError: net/minecraft/class_3302',
    ].join('\n'));
    expect(mapping.type).not.toBe('fabric_entrypoint');
  });

  it('多前置与多替换 Fix 不能只执行第一条 Sodium 替换', () => {
    const { s } = solve([
      'Immediate reason: [HARD_DEP reeses-sodium-options 2.2.7-beta.2+mc26.3 {depends sodium @ [0.9.4-beta.2+mc26.3]}, HARD_DEP sodium-extra 0.9.5+mc26.3 {depends sodium @ [0.9.2+mc26.3]}, NEG_HARD_DEP sodium 0.9.3+mc26.3 {breaks iris @ [<=1.12.0]}, NEG_HARD_DEP sodium 0.9.3+mc26.3 {breaks moreculling @ [<1.9.2]}]',
      'Fix: add [], remove [], replace [[sodium 0.9.3+mc26.3] -> add:sodium 0.9.4-beta.2+mc26.3 ([[0.9.4-beta.2+mc26.3,0.9.4-beta.2+mc26.3]]), [sodium-extra 0.9.5+mc26.3] -> add:sodium-extra 1 ([[0.5.3,∞)]])]',
      "模组 'Sodium' (sodium) 0.9.3+mc26.3 与 模组 'More Culling' (moreculling) 的 1.9.2 以下任意版本 不兼容，但已经安装了的版本是 1.9.1！",
    ].join('\n'));
    expect(s.evidence).toContain('moreculling');
    expect(s.evidence).toContain('reeses-sodium-options');
    expect(s.steps.join(' ')).toContain('0.9.4-beta.2+mc26.3');
    expect(s.steps.join(' ')).toContain('sodium-extra');
    expect(s.steps.join(' ')).toContain('[0.5.3,∞)');
  });
});

describe('通用化：第二十七批真实日志回归', () => {
  const solve = (log) => {
    const e = extractEntities(log);
    return { e, s: buildSolution({ id: 'runtimeexception', title: 'x' }, e) };
  };

  it('jar 文件名方括号导致 URI 路径非法时保留文件和真实发现调用方', () => {
    const { e, s } = solve([
      'Caused by: java.lang.IllegalArgumentException: Illegal character in path at index 70: file:///storage/emulated/0/FCL/.minecraft/mods/[前置]needsofnature-intiface-libs-generated.jar',
      '\tat jdk.zipfs/jdk.nio.zipfs.ZipFileSystemProvider.uriToPath(Unknown Source)',
      '\tat cpw.mods.securejarhandler/cpw.mods.jarhandling.impl.ModuleJarMetadata.<init>(ModuleJarMetadata.java:29)',
      '\tat SECURE-BOOTSTRAP/net.minecraftforge.fmlloader@1.21.11-61.2.5/net.minecraftforge.fml.loading.ModDirTransformerDiscoverer.visitFile(ModDirTransformerDiscoverer.java:89)',
      '\tat java.nio.file.Files.walkFileTree(Files.java:2688)',
      'Caused by: java.net.URISyntaxException: Illegal character in path at index 70: file:///storage/emulated/0/FCL/.minecraft/mods/[前置]needsofnature-intiface-libs-generated.jar',
      '\tat java.net.URI.<init>(URI.java:760)',
      '\t... 40 more',
    ].join('\n'));
    expect(e.type).toBe('invalid_path');
    expect(e.invalidPathJar).toBe('[前置]needsofnature-intiface-libs-generated.jar');
    expect(e.invalidPathCaller).toBe('net.minecraftforge.fml.loading.ModDirTransformerDiscoverer');
    expect(s.evidence).toContain('[前置]needsofnature-intiface-libs-generated.jar');
    expect(s.steps.join(' ')).toContain('字母、数字、点、横线和下划线');
    expect(s.notes.join(' ')).toContain('不等于 jar 内容损坏');
  });

  it('后台 Vulkan 缓存占用可恢复且没有后续致命异常时只判进程退出', () => {
    const { e, s } = solve([
      '[Render thread/ERROR]: preflight failed',
      'java.nio.file.FileSystemException: D:\\MC\\cache\\vulkan.jar: 另一个程序正在使用此文件',
      '[Render thread/WARN]: Vulkan probe cache unavailable; continuing',
      '[main/INFO]: Reloading Resource Manager',
      '[main/INFO]: Process exited with status: exit code: 1',
    ].join('\n'));
    expect(e.type).toBe('process_exit');
    expect(e.file).toBeUndefined();
    expect(s.fault).not.toContain('配置文件被占用');
  });

  it('SIDED_SETUP 最终缺类覆盖资源模型警告并保留真实 API 调用方', () => {
    const { e, s } = solve([
      '[main/WARN]: Unable to load model: minecraft:block/example',
      '[main/ERROR]: Exception caught during firing event: dev/tr7zw/entityculling/versionless/api/EntityCullingAPIVersionless',
      'java.lang.NoClassDefFoundError: dev/tr7zw/entityculling/versionless/api/EntityCullingAPIVersionless',
      '\tat TRANSFORMER/fwa@1.3.10/fr.madu59.fwa.compat.entityculling.EntityCullingCompat.init(EntityCullingCompat.java:15)',
      '\tat TRANSFORMER/fwa@1.3.10/fr.madu59.fwa.FancyWorldAnimationsClient.onClientSetup(FancyWorldAnimationsClient.java:120)',
      '[main/FATAL]: Failed to complete lifecycle event SIDED_SETUP, 1 errors found',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.suspectPage || ENTITY_LABEL[e.type]).toBe('classnotfoundexception');
    expect(e.missingClass).toBe('dev.tr7zw.entityculling.versionless.api.EntityCullingAPIVersionless');
    expect(s.evidence).toContain('EntityCullingCompat.init');
  });

  it('BurningWave 架构矛盾来自真实系统与异常文本，不凭版本推断', () => {
    const { s } = solve([
      'ModLauncher 10.0.9 starting: java version 17.0.10-internal; OS Linux arch aarch64 version Android-16',
      'Caused by: io.github.toolfactory.jvm.util.ObjectProvider$BuildingException: jvm architecture: x64, jvm version: 17',
      '\tat org.burningwave.core.assembler.StaticComponentContainer.<clinit>(StaticComponentContainer.java:374)',
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('aarch64');
    expect(s.steps.join(' ')).not.toContain('反射库对 Android / AArch64 的兼容性差');
  });

  it('初始化期间 GC overhead OOM 保留失败模组但不宣称内存泄漏', () => {
    const { e, s } = solve([
      '-Xmx1126M',
      'net.minecraftforge.fml.common.LoaderExceptionModCrash: Caught exception from Just Enough Items (jei)',
      'Caused by: java.lang.OutOfMemoryError: GC overhead limit exceeded',
      '\tat jdk.internal.misc.Unsafe.allocateUninitializedArray(Unsafe.java:1374)',
    ].join('\n'));
    expect(e.type).toBe('oom');
    expect(e.oomInitMod).toBe('jei');
    expect(s.fault).toContain('jei');
    expect(s.evidence).toContain('GC overhead limit exceeded');
    expect(s.notes.join(' ')).toContain('不等于已证明泄漏源');
  });

  it('Fabric Fix 同时替换 Sodium 并移除配套组件时两项都进入方案', () => {
    const { e, s } = solve([
      'Immediate reason: [NEG_HARD_DEP sodium 0.9.4-beta.2+mc26.3 {breaks iris @ [<=1.12.0]}]',
      'Fix: add [], remove [sodium-extra 0.9.7-beta.2+mc26.3], replace [[sodium 0.9.4-beta.2+mc26.3] -> add:sodium 0.9.3+mc26.3 ([[0.9.3+mc26.3,0.9.3+mc26.3]])]',
      "模组 'Sodium' (sodium) 0.9.4-beta.2+mc26.3 与 模组 'Iris' (iris) 的 1.12.0 及以下版本 不兼容，但已经安装了的版本是 1.11.7！",
    ].join('\n'));
    expect(e.type).toBe('fabric_conflict');
    expect(s.steps.join(' ')).toContain('0.9.3+mc26.3');
    expect(s.steps.join(' ')).toContain('sodium-extra');
    expect(s.evidence).toContain('sodium-extra');
  });

  it('Fix 建议同版本替换时明确指出不能解决已声明的互斥', () => {
    const { s } = solve([
      'Immediate reason: [NEG_HARD_DEP sodium 0.9.4+mc26.2 {breaks iris @ [<=1.11.4]}]',
      "模组 'Sodium' (sodium) 0.9.4+mc26.2 与 模组 'Iris' (iris) 的 1.11.4 及以下版本 不兼容，但已经安装了的版本是 1.11.4+mc26.2！",
      'Fix: add [], remove [], replace [[sodium 0.9.4+mc26.2] -> add:sodium 0.9.4+mc26.2 ([[0.9.4+mc26.2,0.9.4+mc26.2]])]',
    ].join('\n'));
    expect(s.fault).toContain('同版本替换');
    expect(s.steps.join(' ')).toContain('不会改变已声明的互斥关系');
    expect(s.steps.join(' ')).not.toContain('按 Fix 将 sodium');
    expect(s.notes.join(' ')).toContain('不编造正确版本号');
  });

  it('缺失前置使用结构化完整 Maven 区间，不把 Fix 显示值当精确版本', () => {
    const { e, s } = solve([
      'Immediate reason: [HARD_DEP_NO_CANDIDATE litematica 0.29.2 {depends malilib @ [>=0.30.3- <0.31.0-]}, ROOT_FORCELOAD_SINGLE litematica 0.29.2]',
      "模组 'Litematica' (litematica) 0.29.2 需要 malilib 的 从 0.30.3-（含）到 0.31.0-（不含）的任意版本，但没有安装它！",
      'Fix: add [add:malilib 0.30.3- ([[0.30.3-,0.31.0-)])], remove [], replace []',
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(s.steps.join(' ')).toContain('大于等于 0.30.3-、小于 0.31.0-');
    expect(e.depMavenRange).toBe('[>=0.30.3- <0.31.0-]');
    expect(s.evidence).toContain('0.30.3-');
    expect(s.steps.join(' ')).not.toContain('按日志 Fix 建议安装 malilib 0.30.3-');
  });

  it('长日志压缩保留 SIDED_SETUP 生命周期失败及其缺类调用帧', () => {
    const noise = Array.from({ length: 1200 }, (_, i) => `[Worker/INFO]: model cache entry ${i}`).join('\n');
    const prepared = condenseLog([
      noise,
      '[main/WARN]: Unable to load model: minecraft:block/example',
      'java.lang.NoClassDefFoundError: dev/tr7zw/entityculling/versionless/api/EntityCullingAPIVersionless',
      '\tat TRANSFORMER/fwa@1.3.10/fr.madu59.fwa.compat.entityculling.EntityCullingCompat.init(EntityCullingCompat.java:15)',
      '[main/FATAL]: Failed to complete lifecycle event SIDED_SETUP, 1 errors found',
    ].join('\n'), CONFIG.MAX_INPUT);
    expect(prepared).toContain('Failed to complete lifecycle event SIDED_SETUP');
    const { e } = solve(prepared);
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerClass).toContain('EntityCullingCompat.init');
  });

  it('同一模组两个方向的关键注入失败全部进入证据和方案', () => {
    const { e, s } = solve([
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Argument modifier method registerAMSPayloadC2S(Ljava/util/List;)Ljava/util/List; in amscarpet.mixins.json:network.CustomPayloadC2SPacketMixin from mod carpet_ams_addition failed injection check, (0/1) succeeded. Scanned 0 target(s). No refMap loaded.',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Argument modifier method registerAMSPayloadS2C(Ljava/util/List;)Ljava/util/List; in amscarpet.mixins.json:network.CustomPayloadS2CPacketMixin from mod carpet_ams_addition failed injection check, (0/1) succeeded. Scanned 0 target(s). No refMap loaded.',
      'Failed to create mod instance. ModID: commonnetworking',
    ].join('\n'));
    expect(e.mixinFailures).toHaveLength(2);
    expect(s.fault).toContain('2 处');
    expect(s.evidence).toContain('registerAMSPayloadC2S');
    expect(s.evidence).toContain('registerAMSPayloadS2C');
    expect(s.steps.join(' ')).toContain('carpet_ams_addition');
  });

  it('JVM 非法 class file 的内部错误不断言具体模组来源', () => {
    const { s } = solve([
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# Internal Error (generateOopMap.cpp:2165), pid 1234, tid 0x00000001',
      '# Illegal class file encountered ... in method hasNext',
    ].join('\n'));
    expect(s.evidence).toContain('generateOopMap.cpp:2165');
    expect(s.notes.join(' ')).toContain('来源尚未确认');
    expect(s.steps.join(' ')).not.toContain('不要移除模组或换渲染器');
  });

  it('精确依赖版本不满足时不说成低于下限', () => {
    const { s } = solve([
      "模组 'Reese's Sodium Options' (reeses-sodium-options) 2.2.7-beta.2+mc26.3 需要 模组 'Sodium' (sodium) 的 0.9.4-beta.2+mc26.3 版本，但已经安装了的版本 0.9.3+mc26.3 不对！",
    ].join('\n'));
    expect(s.evidence).toContain('不是要求的指定版本');
    expect(s.evidence).not.toContain('低于要求的下限');
  });
  it('实时 Ticking entity 的 Caused by NPE 不被附加的无关缺类改写', () => {
    const { e, s } = solve([
      'java.lang.ClassNotFoundException: net.minecraft.client.gui.components.Button',
      'Encountered an unexpected exception',
      'net.minecraft.ReportedException: Ticking entity',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.world.entity.Entity.tick(Entity.java:100)',
      'Caused by: java.lang.NullPointerException: Cannot invoke "net.minecraft.world.entity.LivingEntity.attack()" because "attacker" is null',
      '\tat TRANSFORMER/revelationfix@3.8/com.mega.revelationfix.common.compat.tetra.effect.DoomEffect.doPostHurt(DoomEffect.java:32)',
      '# Process exited with status: exit code: 0xffffffff',
    ].join('\n'));
    expect(e.type).toBe('ticking_entity');
    expect(e.tickMod).toBe('revelationfix');
    expect(e.npe).toContain('attacker');
    expect(e.missingClass).toBeUndefined();
    expect(e.tickLinkError).toBeUndefined();
    expect(JSON.stringify(s)).not.toContain('ClassNotFoundException');
    expect(JSON.stringify(s)).not.toContain('undefined');
  });

  it('致命 Mixin 后的 Sodium 渲染症状不能改写首因归属', () => {
    const { e } = solve([
      'Mixin apply for mod carpet_ams_addition failed carpet.mixins.json:network.CustomPayloadC2SPacketMixin: Critical injection failure: Argument modifier method registerAMSPayloadC2S(Ljava/util/List;)Ljava/util/List;',
      'Reported exception thrown!',
      'net.minecraft.ReportedException: Rendering overlay',
      '\tat TRANSFORMER/minecraft@1.21.1/net.minecraft.client.renderer.GameRenderer.render(GameRenderer.java:1086) ~[client-1.21.1-20240808.144430-srg.jar%23382!/:?]',
      "Caused by: java.lang.RuntimeException: Sodium's config could not be found; the game is in a broken state most likely caused by an earlier error.",
      '\tat TRANSFORMER/sodium@0.8.13-beta.2+mc1.21.1/net.caffeinemc.mods.sodium.client.config.ConfigManager.registerConfigs(ConfigManager.java:119)',
    ].join('\n'));
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('carpet_ams_addition');
    expect(e.finalAttributedMod).toBeUndefined();
    expect(e.finalExceptionClass).toBeUndefined();
  });

  it('Mixin 首因优先于渲染 NPE 和 Minecraft 客户端核心 jar', () => {
    const { e, s } = solve([
      '@Redirect conflict. Skipping xiaoxiang_staff.mixins.json:BaishePlayerSwimMixin with priority 1000, already redirected by punchy_moves (priority 1000)',
      'Critical injection failure: baisheSwim()V in xiaoxiang_staff.mixins.json:BaishePlayerSwimMixin from mod xiaoxiang_staff failed injection check, (0/1) succeeded',
      'Reported exception thrown!',
      'net.minecraft.ReportedException: Rendering screen',
      '\tat net.minecraft.client.renderer.GameRenderer.m_109093_(GameRenderer.java:978) ~[?:?]',
      'Caused by: java.lang.NullPointerException: Cannot invoke "net.minecraft.client.renderer.ShaderInstance.get(String)" because "shader" is null',
      '\tat com.mojang.blaze3d.vertex.VertexBuffer.modifyExpressionValue(VertexBuffer.java:1037) ~[?:?]',
      '\tat net.minecraft.client.main.Main.main(Main.java:218) ~[1.20.1-47.4.29.jar:?]',
    ].join('\n'));
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('xiaoxiang_staff');
    expect(e.finalAttributedMod).toBeUndefined();
    expect(s.steps.join(' ')).toContain('xiaoxiang_staff');
    expect(s.steps.join(' ')).not.toContain('1.20.1-47.4.29');
  });

  it('下游模组实例化失败不断言其本体无问题', () => {
    const { s } = solve([
      '@Redirect conflict. Skipping patch.mixins.json:TargetMixin->@Redirect::target(Lnet/minecraft/client/player/AbstractClientPlayer;F)F with priority 1000, already redirected by other.mixins.json:TargetMixin->@Redirect::other(Lnet/minecraft/client/player/AbstractClientPlayer;F)F with priority 1000',
      'Critical injection failure: target()V in patch.mixins.json:TargetMixin from mod patch failed injection check, (0/1) succeeded',
      'Failed to create mod instance. ModID: downstream',
    ].join('\n'));
    expect(s.notes.join(' ')).toContain('先解决上述注入冲突');
    expect(s.notes.join(' ')).not.toContain('本体没问题');
    expect(s.steps.join(' ')).not.toContain('移除 downstream');
  });

  it('同版本 Fix 的多条依赖证据之间保留分隔', () => {
    const { s } = solve([
      'Immediate reason: [HARD_DEP iris 1.11.4+mc26.2 {depends sodium @ [0.9.x]}, NEG_HARD_DEP sodium 0.9.4+mc26.2 {breaks iris @ [<=1.11.4]}]',
      "模组 'Sodium' (sodium) 0.9.4+mc26.2 与 模组 'Iris' (iris) 的 1.11.4 及以下版本 不兼容，但已经安装了的版本是 1.11.4+mc26.2！",
      "模组 'Iris' (iris) 1.11.4+mc26.2 需要 模组 'Sodium' (sodium) 的 0.9.x 版本，但已经安装了的版本 0.9.4+mc26.2 不对！",
      'Fix: add [], remove [], replace [[sodium 0.9.4+mc26.2] -> add:sodium 0.9.4+mc26.2 ([[0.9.4+mc26.2,0.9.4+mc26.2]])]',
    ].join('\n'));
    expect(s.evidence).toContain('当前安装 1.11.4+mc26.2；日志 Fix');
    expect(s.evidence).not.toContain('1.11.4+mc26.2iris');
  });

  it('普通多前置 Fix 不冒充 Fabric API 组成模块合并', () => {
    const { s } = solve([
      'Immediate reason: [HARD_DEP iris 1.10.8 {depends sodium @ [0.8.x]}, HARD_DEP pointblank 2.0.1 {depends geckolib @ [>=5.4.4]}]',
      "模组 'Iris' (iris) 1.10.8 需要 sodium 的 任意 0.8.x 版本，但没有安装它！",
      "模组 'Point Blank' (pointblank) 2.0.1 需要 geckolib 的 5.4.4 及以上版本，但没有安装它！",
      'Fix: add [add:sodium 0.8- ([[0.8-,0.9-)]), add:geckolib 5.4.4 ([[5.4.4,∞)])], remove [], replace []',
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('sodium 0.8');
    expect(s.steps.join(' ')).toContain('geckolib 5.4.4');
    expect(s.steps.join(' ')).not.toContain('完整 Fabric API');
  });

  it('tick NPE 的模组归属不冒充实体提供方', () => {
    const { s } = solve([
      'net.minecraft.ReportedException: Ticking entity',
      'Caused by: java.lang.NullPointerException: attacker is null',
      '\tat TRANSFORMER/revelationfix@3.8/com.mega.revelationfix.effect.DoomEffect.doPostHurt(DoomEffect.java:32)',
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('崩溃调用来自模组 revelationfix');
    expect(s.steps.join(' ')).not.toContain('这个实体来自模组');
  });

  it('初始化标记很远的运行时 OOM 不被误归给初始化模组', () => {
    const e = extractEntities([
      'Failed to create mod instance. ModID: jei',
      'x'.repeat(6000),
      'java.lang.OutOfMemoryError: Java heap space',
    ].join('\n'));
    expect(e.oomInitMod).toBeUndefined();
  });

  it('状态表解析不被无右括号的长前缀拖入灾难性回溯', () => {
    const noise = Array.from({ length: 400 }, () => `[${'x'.repeat(80)}`).join('\n');
    const rows = parseModList(`${noise}\n| LCH | demo_mod | 1.2.3 | demo_mod-1.2.3.jar |`);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'demo_mod', version: '1.2.3', jar: 'demo_mod-1.2.3.jar' }),
    ]));
  });
});

describe('通用化：第二十六批真实日志回归', () => {
  it('宿主 AppCompat 主题失败不虚构具体主题类名', () => {
    const log = [
      'Build version: 1.3.2.0',
      'java.lang.RuntimeException: Unable to start activity ComponentInfo{com.example.host/com.example.host.MainActivity}: java.lang.IllegalStateException: You need to use a Theme.AppCompat theme (or descendant) with this activity.',
      '\tat com.tungsten.fcllibrary.component.dialog.FCLAlertDialog.<init>(FCLAlertDialog.java:51)',
      '\tat com.example.host.MainActivity.onCreate(MainActivity.java:12)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({}, e);
    expect(e.type).toBe('launcher_theme_appcompat');
    expect(s.fault).toContain('AppCompat');
    expect(JSON.stringify(s)).not.toContain('MaterialComponents');
    expect(JSON.stringify(s)).not.toContain('DayNight');
    expect(JSON.stringify(s)).not.toContain('FoldCraftLauncher');
  });

  const solve = (log) => {
    const prepared = condenseLog(log, CONFIG.MAX_INPUT);
    const e = extractEntities(prepared);
    return { e, s: buildSolution({}, e) };
  };

  it('最终实时自身缺类归一加载器后缀并进入残缺 jar 方案', () => {
    const { e, s } = solve([
      'Reported exception thrown!',
      'java.lang.NoSuchMethodError: old.api.Method.call',
      '\tat TRANSFORMER/other@1.0/other.Client.init(Client.java:10)',
      'Reported exception thrown!',
      'java.lang.NoClassDefFoundError: xyz/rrtt217/HDRMod/core/camera/DofPresets',
      '\tat TRANSFORMER/hdr_mod-forge@2.5.2-1.20.1/xyz.rrtt217.HDRMod.client.gui.DofPresetSettingsEntry.reloadPresets(DofPresetSettingsEntry.java:40)',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerMod).toBe('hdr_mod');
    expect(e.missingCallerClass).toContain('reloadPresets');
    expect(e.missingCallerClass).not.toContain('undefined');
    expect(e.ownModIncomplete).toBe(true);
    expect(s.fault).toContain('自身类无法加载');
    expect(s.fault).toContain('jar 完整性尚未证实');
  });

  it('最终字段缺失使用字段页，并区分 quickcraft 调用方和 litematica 目标', () => {
    const { e, s } = solve([
      '\t\tlitematica 0.29.2 (litematica)',
      '\t\tquickcraft 1.0.5 (quickcraft)',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'java.lang.NoSuchFieldError: Class fi.dy.masa.litematica.config.Configs$InfoOverlays does not have member field \'fi.dy.masa.malilib.config.options.ConfigDouble VERIFIER_ERROR_HILIGHT_ALPHA\'',
      '\tat com.yiyihehe.quickcraft.litematica.QuickLitematicaContainerHighlight.renderWorld(QuickLitematicaContainerHighlight.java:88)',
    ].join('\n'));
    expect(e.type).toBe('final_member_mismatch');
    expect(e.suspectPage).toBe('nosuchfielderror');
    expect(e.memberOwner).toBe('quickcraft');
    expect(e.memberTargetOwner).toBe('litematica');
    expect(e.memberTargetVersion).toBe('0.29.2');
    expect(s.steps.join(' ')).toContain('优先更新 quickcraft');
    expect(s.steps.join(' ')).toContain('核对 litematica 0.29.2');
  });

  it('反射对象类型不匹配覆盖 companion MixinPlugin 缺类警告', () => {
    const { e, s } = solve([
      '\t- muzzle_guard 1.0.14',
      'Error loading companion plugin class com.zeb.non_additions.mixin.MixinPlugin: ClassNotFoundException',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'muzzle_guard' at 'cn.blockforge.muzzleguard.MuzzleGuardMod'!",
      '\tat net.fabricmc.loader.impl.FabricLoaderImpl.invokeEntrypoints(FabricLoaderImpl.java:411)',
      'Caused by: java.lang.IllegalArgumentException: object is not an instance of declaring class',
      '\tat java.base/jdk.internal.reflect.DirectMethodHandleAccessor.checkReceiver(DirectMethodHandleAccessor.java:197)',
      '\tat knot//cn.blockforge.muzzleguard.MuzzleGuardMod.registerAnimationBlocker(MuzzleGuardMod.java:707)',
    ].join('\n'));
    expect(e.type).toBe('mod_init_crash');
    expect(e.modId).toBe('muzzle_guard');
    expect(e.initReflection).toBe(true);
    expect(s.steps.join(' ')).not.toContain('安装 zeb');
    expect(s.fault).toContain('反射注册失败');
  });

  it('静态初始化 NPE 链不能被最终退出码覆盖', () => {
    const { e, s } = solve([
      '[Render thread] [STDERR/INFO]: [java.lang.Throwable:printStackTrace:682]: Caused by: java.lang.ExceptionInInitializerError',
      '[Render thread] [STDERR/INFO]: [java.lang.Throwable:printStackTrace:682]: \tat TRANSFORMER/fastquit@3.0.1+1.20.1forge/com.kingcontaria.fastquit.FastQuit.<clinit>(FastQuit.java:44)',
      '[Render thread] [STDERR/INFO]: [java.lang.Throwable:printEnclosedStackTrace:724]: Caused by: java.lang.NullPointerException: Cannot invoke "net.minecraftforge.fml.ModList.getModContainerById(String)" because the return value of "net.minecraftforge.fml.ModList.get()" is null',
      '[Render thread] [STDERR/INFO]: [java.lang.Throwable:printEnclosedStackTrace:724]: \tat TRANSFORMER/fastquit@3.0.1+1.20.1forge/com.kingcontaria.fastquit.FastQuitConfig.<clinit>(FastQuitConfig.java:73)',
      'OpenJDK exited with code: -1048576',
    ].join('\n'));
    expect(e.type).toBe('config_init_npe');
    expect(e.modId).toBe('fastquit');
    expect(s.steps.join(' ')).toContain('fastquit');
  });

  it('Connector 已接管的 Fabric jar 跳过警告不是最终坏文件', () => {
    const { e } = solve([
      'Skipping jar. File mods\\cardinal-components-api-6.1.2.jar is a Fabric mod and cannot be loaded',
      'Skipping jar. File mods\\minecells-2.0.3.jar is a Fabric mod and cannot be loaded',
      'Found mod file "cardinal-components-api-6.1.2_mapped_moj_1.21.1.jar" [locator: org.sinytra.connector.locator.ConnectorLocator@123]',
      'Found mod file "minecells-2.0.3_mapped_moj_1.21.1.jar" [locator: org.sinytra.connector.locator.ConnectorLocator@123]',
      'Mod minecells skipped construction timing',
    ].join('\n'));
    expect(e.skippedCompatJars).toHaveLength(2);
    expect(e.type).toBe('log_truncated');
    expect(e.badJars || []).toEqual([]);
  });

  it('Connector 跳过 jar 后若另有最终异常，不能提前改成日志截断', () => {
    const { e } = solve([
      'Skipping jar. File mods\\cardinal-components-api-6.1.2.jar is a Fabric mod and cannot be loaded',
      'Found mod file "cardinal-components-api-6.1.2_mapped_moj_1.21.1.jar" [locator: org.sinytra.connector.locator.ConnectorLocator@123]',
      '---- Minecraft Crash Report ----',
      'Description: Ticking world',
      'java.lang.NullPointerException: Cannot invoke "java.util.List.get(int)" because its return value is null',
      '\tat net.minecraft.world.level.chunk.LevelChunk.getBlockState(LevelChunk.java:100)',
    ].join('\n'));
    expect(e.type).not.toBe('log_truncated');
  });

  it('离散精确版本集合不连续化也不生成列表外版本', () => {
    const { e, s } = solve([
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'tacz', Requested by: 'taczaddon', Expected range: '[1.1.8-hotfix,1.1.8-hotfix],[1.1.8-hotfix2,1.1.8-hotfix2],[1.2.0,1.2.0],[1.2.0-hotfix,1.2.0-hotfix]', Actual version: '1.2.0-hotfix2'",
    ].join('\n'));
    expect(e.type).toBe('version_mismatch');
    expect(s.steps.join(' ')).toContain('1.1.8-hotfix2');
    expect(s.steps.join(' ')).toContain('1.2.0-hotfix');
    expect(s.steps.join(' ')).not.toContain('1.2.0-hotfix2');
    expect(s.steps.join(' ')).not.toContain('1.1.9');
  });

  it('Iris、Sodium、Embeddium 三方互斥与依赖修复进入同一套路线', () => {
    const { e, s } = solve([
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'kaleidoscope_lib', Requested by: 'kaleidoscope_end', Expected range: '[1.0.8,)', Actual version: '[MISSING]'",
      "Mod ID: 'sodium', Requested by: 'sodium_extra', Expected range: '[0.8.13+mc1.21.1,0.8.13+mc1.21.1]', Actual version: '0.8.14-beta.3+mc1.21.1'",
      "Mod 'iris' is incompatible with 'embeddium', versions: '[0.0.1,)'; Version found: '1.0.15+mc1.21.1'",
      "Mod 'embeddium' is incompatible with 'sodium', versions: '[0,)'; Version found: '0.8.14-beta.3+mc1.21.1'",
    ].join('\n'));
    expect(e.secondaryModIncompatibilities.length).toBeGreaterThanOrEqual(2);
    expect(s.steps.join(' ')).toContain('移除 iris、sodium');
    expect(s.steps.join(' ')).toContain('移除 embeddium');
    expect(s.steps.join(' ')).toContain('kaleidoscope_lib');
    expect(s.steps.join(' ')).toContain('0.8.13+mc1.21.1');
  });

  it('插桩库原生崩溃保留模组、Java 运行时和 javaagent 候选', () => {
    const { e, s } = solve([
      'A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1234, pid=17017, tid=18898',
      '# Problematic frame:',
      '# C  [libinstrument.so+0x7318]',
      'Java frames:',
      'j  sun.instrument.InstrumentationImpl.appendToBootstrapClassLoaderSearch(Ljava/util/jar/JarFile;)V+10 java.instrument@17',
      'j  settingdust.lazyyyyy.forge.core.ClassLoaderInjector.injectBootstrap()V+117 lazyyyyy.lexforge.core@0.14.19',
      'Command Line: -javaagent:/runtime/cacio-agent.jar',
    ].join('\n'));
    expect(e.type).toBe('native_crash');
    expect(s.fault).toContain('libinstrument.so');
    expect(s.steps.join(' ')).toContain('Java 运行时');
    expect(s.steps.join(' ')).toContain('javaagent');
    expect(s.steps.join(' ')).not.toContain('触发了这个本地崩溃');
  });

  it('Iris 纹理写入失败不要求玩家检查 ExtendedShader 源码', () => {
    const { e, s } = solve([
      '[net.minecraft.client.Minecraft/FATAL]: Reported exception thrown!',
      'net.minecraft.ReportedException: Uploading texture',
      '\tat knot//net.minecraft.client.Minecraft.runTick(Minecraft.java:1280)',
      'Caused by: java.lang.IllegalStateException: Close the existing render pass before performing additional commands',
      '\tat knot//com.mojang.renderpearl.frontend.FrontendCommandEncoder.writeToTexture(FrontendCommandEncoder.java:307)',
      '\tat knot//net.irisshaders.iris.pipeline.programs.ExtendedShader.getGlintSamplerFor(ExtendedShader.java:182)',
    ].join('\n'));
    expect(e.type).toBe('renderpearl_pass');
    expect(s.steps.join(' ')).not.toContain('ExtendedShader.java');
    expect(s.steps.join(' ')).toContain('关闭或移出 Iris');
    expect(s.steps.join(' ')).toContain('反馈给对应渲染模组作者');
  });

  it('Fabric Fix 的版本替换和配套移除项不能遗漏 worldmap', () => {
    const { e, s } = solve([
      'Loading Minecraft 1.21 with Fabric Loader 0.20.1',
      'Immediate reason: [HARD_DEP_INCOMPATIBLE_PRESELECTED xaerominimap 26.6.0 {depends minecraft @ [1.21.1]}, ROOT_FORCELOAD_SINGLE xaerominimap 26.6.0]',
      " - 模组 'Xaero's Minimap' (xaerominimap) 26.6.0 需要 'Minecraft' (minecraft) 的 1.21.1 版本，但已经安装了的版本 1.21 不对！",
      'Fix: add [], remove [xaeroworldmap 1.47.0], replace [[xaerominimap 26.6.0] -> add:xaerominimap 1 ([(-∞,∞)])]',
    ].join('\n'));
    expect(e.type).toBe('fabric_version_mismatch');
    expect(e.fixRemove.map((x) => x.id)).toContain('xaeroworldmap');
    expect(s.steps.join(' ')).toContain('xaeroworldmap 1.47.0');
  });

  it('核心着色器编译失败保留编译页面，不被通用运行时页面覆盖', () => {
    const { e } = solve([
      'Renderer: MobileGlues',
      'Backend failure message: shader compilation failed',
      'java.lang.RuntimeException: Failed to load required shader programs:',
      "[Render thread/ERROR]: Couldn't compile fragment shader for pipeline (minecraft:core/terrain): 0:209: S0015: Outputs declared as arrays may only be indexed by a constant integral expression.",
      'OpenJDK exited with code: 6',
    ].join('\n'));
    expect(e.type).toBe('required_shaders');
    expect(e.suspectPage).toBe('shader-compile-failed');
  });
});

describe('通用化：第二十八批真实日志回归', () => {
  const solve = (log, page = '') => {
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    return { e, s: buildSolution({ id: page, title: 'x' }, e) };
  };

  it('最终 OpenGL error 1280 覆盖 JVM 参数页且不虚构模组', () => {
    const { e, s } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.IllegalStateException: OpenGL error 1280',
      '\tat TRANSFORMER/minecraft@1.21.11/com.mojang.blaze3d.opengl.GlDevice.createBuffer(GlDevice.java:281)',
      '\tat TRANSFORMER/minecraft@1.21.11/net.minecraft.client.Minecraft.<init>(Minecraft.java:488)',
      'Suspected Mods: NONE',
    ].join('\n'), 'jvm-option-invalid');
    expect(e.type).toBe('render_opengl_error');
    expect(e.modId).toBe('');
    expect(s.fault).toContain('OpenGL error 1280');
    expect(s.steps.join(' ')).not.toContain('JVM 参数');
  });

  it('帧缓冲崩溃取 Ponder 变换帧，不把 Sable 横幅当根因', () => {
    const { e, s } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Rendering screen',
      'java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED',
      '\tat TRANSFORMER/minecraft@1.21.1/com.mojang.blaze3d.pipeline.RenderTarget.checkStatus(RenderTarget.java:167)',
      '\tat TRANSFORMER/ponder@1.0.82/com.creppen.overlayfixture.dirt.DirtRenderTarget.create(DirtRenderTarget.java:12)',
      'Suspected Mods: sable',
    ].join('\n'));
    expect(e.type).toBe('gl_framebuffer');
    expect(e.glMod).toBe('ponder');
    expect(s.steps.join(' ')).toContain('ponder');
    expect(s.steps.join(' ')).not.toContain('MG / Zink');
  });

  it('最终 AE2 重复连接取 ae2cs 调用帧，压过早期 Mixin', () => {
    const { e, s } = solve([
      'Mixin apply for mod polymorph failed',
      '---- Minecraft Crash Report ----',
      'Description: Exception ticking world',
      'java.lang.IllegalStateException: Connection between node [node@1 hosted by ae2lt:controller] and [node@2 hosted by ae2cs:ender_emitter] already exists.',
      '\tat TRANSFORMER/ae2@19.2.18/appeng.me.GridConnection.create(GridConnection.java:211)',
      '\tat TRANSFORMER/ae2cs@1.2.1/io.github.lounode.ae2cs.api.linker.broadcast.FrequencyBandManager.tick(FrequencyBandManager.java:216)',
    ].join('\n'));
    expect(e.type).toBe('server_tick_illegal_state');
    expect(e.tickStateMod).toBe('ae2cs');
    expect(s.fault).toContain('ae2cs');
  });

  it('YesSteveModel 的 Java 版本检查压过早期 Mixin 警告', () => {
    const { e, s } = solve([
      'Mixin apply for mod jojo failed',
      'Failed to create mod instance. ModID: yes_steve_model, class com.elfmcys.yesstevemodel.YesSteveModel',
      'java.lang.RuntimeException: Java runtime version too low: 1.8.0_51',
      '\tat com.elfmcys.yesstevemodel.YesSteveModel.<init>(Unknown Source)',
      'Failed to complete lifecycle event CONSTRUCT, 1 errors found',
    ].join('\n'));
    expect(e.type).toBe('mod_java_too_low');
    expect(s.fault).toContain('yes_steve_model');
    expect(s.steps.join(' ')).not.toContain('jojo');
  });

  it('保存世界的名称缓存 IOException 不被 Invalid paths argument 覆盖', () => {
    const { e, s } = solve([
      'Caused by: java.io.IOException: Invalid paths argument, contained no existing paths: [/games/libraries/fmlcore.jar]',
      'Encountered an unexpected exception',
      'java.lang.RuntimeException: 保存名称缓存失败',
      '\tat TRANSFORMER/avaritia@1.4.4/committee.nova.mods.avaritia.core.name.NameCacheManager.onLevelSave(NameCacheManager.java:72)',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.server.level.ServerLevel.save(ServerLevel.java:750)',
      'Caused by: java.io.IOException: 系统找不到指定的路径。',
      '\tat TRANSFORMER/avaritia@1.4.4/committee.nova.mods.avaritia.core.name.NameCacheManager.save(NameCacheManager.java:113)',
    ].join('\n'));
    expect(e.type).toBe('server_save_io');
    expect(e.saveIoMod).toBe('avaritia');
    expect(s.fault).toContain('保存世界');
  });

  it('Freedreno Vulkan 原生崩溃不无证据建议移除光影和业务模组', () => {
    const { e, s } = solve([
      '# A fatal error has been detected by the Java Runtime Environment',
      '# SIGSEGV (0xb) at pc=0x1234',
      '# Problematic frame:',
      '# C  [libvulkan_freedreno.so+0xa66914]',
      'GL info: Adreno 740 | Vulkan 1.3.128',
    ].join('\n'));
    expect(e.type).toBe('native_crash');
    expect(s.steps.join(' ')).toContain('Vulkan');
    expect(s.steps.join(' ')).not.toContain('先把光影');
    expect(s.steps.join(' ')).not.toContain('移除带本地库');
  });

  it('资源加载后只有退出码时保留未知根因，不把模型警告当致命异常', () => {
    const { e, s } = solve([
      'java.lang.IllegalArgumentException: there is no corresponding model file',
      '[Render thread/INFO]: Registering ingredients...',
      'Process exited with status: exit code: 1',
    ].join('\n'));
    expect(e.type).toBe('process_exit');
    expect(s.fault).toContain('未记录最终 Java 异常');
  });

  it('Fabric Fix 替代版本与剩余 Java 要求分成两条路线', () => {
    const { e, s } = solve([
      'Loading Minecraft 1.21.10 with Fabric Loader 0.18.2',
      'Immediate reason: [HARD_DEP forgeconfigapiport 21.11.1 {depends minecraft @ [>=1.21.11- <1.21.12-]}, HARD_DEP c2me-opts-natives-math 0.3.6 {depends java @ [>=22]}]',
      'Fix: add [], remove [], replace [[forgeconfigapiport 21.11.1] -> add:forgeconfigapiport 21.10.1 ([[21.10.1,∞)])]',
      " - 模组 'Forge Config API Port' (forgeconfigapiport) 21.11.1 需要 'Minecraft' (minecraft) 的 1.21.11 及以上版本，但已经安装了的版本 1.21.10 不对！",
      " - 模组 'Concurrent Chunk Management Engine' (c2me-opts-natives-math) 0.3.6 需要 'OpenJDK 64-Bit Server VM' (java) 的 22 及以上版本，但已经安装了的版本 21 不对！",
    ].join('\n'));
    expect(e.type).toBe('dep_version_mismatch');
    expect(e.dependencyIssues.find((x) => x.target === 'java')?.actual).toBe('21');
    expect(s.steps.join(' ')).toContain('21.10.1');
    expect(s.steps.join(' ')).toContain('Java 从 21');
    expect(s.steps.join(' ')).toContain('二选一');
    expect(s.steps.join(' ')).not.toContain('安装 java');
  });

  it('Fabric 任意版本 Fix 使用兼容构建且空剩余目标不输出占位词', () => {
    const { s } = solve([
      'Loading Minecraft 1.21.1 with Fabric Loader 0.18.4',
      'Immediate reason: [HARD_DEP villagernews_port 0.1.19+fabric.26.2 {depends minecraft @ [26.2]}, HARD_DEP villagernews_port 0.1.19+fabric.26.2 {depends java @ [>=25]}]',
      "模组 'Villager News' (villagernews_port) 0.1.19+fabric.26.2 需要 'Minecraft' (minecraft) 的 26.2 版本，但已经安装了的版本 1.21.1 不对！",
      "模组 'Villager News' (villagernews_port) 0.1.19+fabric.26.2 需要 'OpenJDK 64-Bit Server VM' (java) 的 25 及以上版本，但已经安装了的版本 21 不对！",
      'Fix: add [], remove [], replace [[villagernews_port 0.1.19+fabric.26.2] -> add:villagernews_port 1 ([(-∞,∞)])]',
      " - 将 模组 'Villager News' (villagernews_port) 0.1.19+fabric.26.2 替换为与这一模组兼容的 任意版本：",
      '\t - minecraft 1.21.1',
      '\t - java 21',
    ].join('\n'));
    expect(s.fault).not.toMatch(/undefined|还有\s+不满足/);
    expect([...s.steps, ...s.notes, s.evidence].join(' ')).not.toMatch(/undefined|与这一模组兼容的 任意/);
    expect(s.steps.join(' ')).toContain('同时兼容 minecraft 1.21.1 / java 21 的构建');
  });

  it('Fabric 加载器 Fix 替换步骤保留版本且格式完整', () => {
    const { s } = solve([
      'Loading Minecraft 1.21.11 with Fabric Loader 0.19.4',
      'Reason: [HARD_DEP fabric-language-kotlin 1.14.4+kotlin.2.5.0 {depends fabricloader @ [>=0.19.5]}, HARD_DEP itemscroller 0.30.2 {depends malilib @ [>=0.27.6- <0.28.0-]}, HARD_DEP capes 1.5.10+1.21.11 {depends fabric-language-kotlin @ [*]}]',
      'Fix: add [add:malilib 0.27.7- ([[0.27.7-,0.28.0-)])], remove [], replace [[fabricloader 0.19.4] -> add:fabricloader 0.19.5 ([[0.19.5,∞)])]',
      " - 模组 'Fabric Language Kotlin' (fabric-language-kotlin) 1.14.4+kotlin.2.5.0 需要 模组 'Fabric Loader' (fabricloader) 的 0.19.5 及以上版本，但已经安装了的版本 0.19.4 不对！",
      " - 模组 'Item Scroller' (itemscroller) 0.30.2 需要 malilib 的 从 0.27.6-（含）到 0.28.0-（不含）的任意版本，但没有安装它！",
      " - 模组 'capes' (capes) 1.5.10+1.21.11 需要 fabric-language-kotlin 的 任意版本，但没有安装它！",
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('Fabric Loader（fabricloader）从 0.19.4 换成 0.19.5');
    expect(s.steps.join(' ')).not.toContain('Fabric Loader0.19.5');
  });

  it('Sodium 双 jar 的 Fix 全部保留，并指出 Iris 互斥仍未解决', () => {
    const { e, s } = solve([
      'Loading Minecraft 1.21.11 with Fabric Loader 0.20.1',
      'Immediate reason: [HARD_DEP reeses-sodium-options 2.2.6 {depends sodium @ [=0.8.15-beta.1+mc1.21.11]}, NEG_HARD_DEP sodium 0.8.15-beta.1+mc1.21.11 {breaks iris @ [<=1.10.7]}]',
      'Fix: add [], remove [], replace [[sodium 0.8.15-beta.1+mc1.21.11, sodium 0.8.7+mc1.21.11] -> add:sodium 0.8.15-beta.1+mc1.21.11 ([[0.8.15-beta.1+mc1.21.11,0.8.15-beta.1+mc1.21.11]])]',
      " - 模组 'Sodium' (sodium) 0.8.15-beta.1+mc1.21.11 与 模组 'Iris' (iris) 的 1.10.7 及以下版本 不兼容，但已经安装了的版本是 1.10.7+mc1.21.11！",
    ].join('\n'));
    expect(e.fixReplace[0].from).toContain('0.8.7+mc1.21.11');
    expect(e.dependencyIssues.find((x) => x.target === 'sodium')?.actual).not.toBe('[MISSING]');
    expect(s.fault).toContain('互斥约束仍未解决');
    expect(s.steps.join(' ')).toContain('Iris');
  });

  it('Sandworm 骨骼 NPE 保留直接根因并区分激光束触发方', () => {
    const { e, s } = solve([
      '[Server thread/FATAL]: Unreported exception thrown!',
      'java.lang.NullPointerException: Ticking entity',
      '\tat TRANSFORMER/block_factorys_bosses@2.1.2/net.unusual.block_factorys_bosses.geckolib.ServerAnimationPlayer.getBone(ServerAnimationPlayer.java:200)',
      '\tat TRANSFORMER/block_factorys_bosses@2.1.2/net.unusual.block_factorys_bosses.geckolib.ServerAnimationPlayer.getBone(ServerAnimationPlayer.java:200)',
      '\tat TRANSFORMER/block_factorys_bosses@2.1.2/net.unusual.block_factorys_bosses.entity.boss.sandworm.SandwormEntity.hurt(SandwormEntity.java:615)',
      '\tat TRANSFORMER/dungeons_and_combat@1.2.4/net.mcreator.dungeonsandcombat.entity.LaserBeamEntity.m_5790_(LaserBeamEntity.java:72)',
    ].join('\n'));
    expect(e.type).toBe('runtime_npe');
    expect(e.runtimeMod).toBe('block_factorys_bosses');
    expect(e.runtimeTriggerMod).toBe('dungeons_and_combat');
    expect(s.steps.join(' ')).toContain('不要把它误报成直接根因');
  });

  it('Essential 截图 GL 错误覆盖早期可选缺类，但不声称整个客户端崩溃', () => {
    const { e, s } = solve([
      '[main/WARN]: Error loading class: net/minecraft/class_408 (java.lang.ClassNotFoundException: net/minecraft/class_408)',
      'java.lang.ClassNotFoundException: net.minecraft.class_408',
      'java.lang.IllegalStateException: Couldn\'t perform copyTobuffer for texture Main / Color: GL error 1282',
      '\tat knot//net.minecraft.client.Screenshot.grab(Screenshot.java:39)',
      '\tat knot//gg.essential.network.connectionmanager.media.ScreenshotManager.handleScreenshotKeyPressed(ScreenshotManager.java:621)',
    ].join('\n'));
    expect(e.type).toBe('screenshot_gl_error');
    expect(s.notes.join(' ')).toContain('不能据此断言整个客户端崩溃');
  });
});

describe('第二十九批真实日志回归', () => {
  const solve = (log) => {
    const prepared = condenseLog(log, CONFIG.MAX_INPUT);
    const e = extractEntities(prepared);
    return { e, s: buildSolution({}, e) };
  };

  it('setupMods 缺 Kotlin 适配器判定启动失败和崩溃', () => {
    const log = "Could not find adapter 'kotlin' (mod zoomify!)\nFailed to setup mod zoomify";
    expect(detectLaunchState(log)).toBe('failed');
    expect(detectOutcome(log)).toBe('crashed');
  });

  it('窗口上下文失败从最终异常和启动器渲染器取证', () => {
    const { e, s } = solve([
      'Renderer: Zink',
      'GLFW: Failed to create window context!',
      'java.lang.IllegalArgumentException: No window pointer found: 0',
      '\tat com.mojang.blaze3d.platform.WindowProvider.createWindow(WindowProvider.java:40)',
      '\tat org.lwjgl.glfw.GLFW.glfwGetFramebufferSize(GLFW.java:1)',
    ].join('\n'));
    expect(e.type).toBe('window_context_failed');
    expect(e.windowContextRenderer).toBe('Zink');
    expect(s.evidence).toContain('No window pointer found: 0');
    expect(s.steps.join(' ')).not.toMatch(/先移除|先删除/);
  });

  it('最终 Mixin attach 缺类不被早期 Shadow 校验覆盖', () => {
    const { e, s } = solve([
      '[WARN]: Found a remappable @Shadow annotation on controlify MixinController',
      'Caused by: MixinPreProcessorException: Attach error for flashback_neoforge_fixed.mixins.json:MixinMinecraftReplayInputRecovery from mod flashback_neoforge_fixed',
      'Caused by: java.lang.ClassNotFoundException: com.moulberry.flashback.editor.ui.ReplayUI',
    ].join('\n'));
    expect(e.mixinAttachMissing).toBe(true);
    expect(e.modId).toBe('flashback_neoforge_fixed');
    expect(s.evidence).toContain('ReplayUI');
    expect(s.steps.join(' ')).not.toContain('controlify');
  });

  it('ModLauncher 最终自身缺类优先于早期前置校验', () => {
    const { e, s } = solve([
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'mcef', Requested by: 'qiqi_lucky_dream', Actual version: '[MISSING]'",
      'lightspeed 1.0 (lightspeed)',
      "Launching target 'forgeclient' with arguments",
      'Caused by: java.lang.RuntimeException: java.lang.reflect.InvocationTargetException',
      '\tat MC-BOOTSTRAP/net.minecraftforge.fml.loading.targets.CommonLaunchHandler.runTarget(CommonLaunchHandler.java:111)',
      'Caused by: java.lang.NoClassDefFoundError: com/ccr4ft3r/lightspeed/startup/compat/ResourceLocationLookupSupport',
      'Caused by: java.lang.ClassNotFoundException: com.ccr4ft3r.lightspeed.startup.compat.ResourceLocationLookupSupport',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.suspectPage).toBe('noclassdeffounderror');
    expect(s.fault).toContain('lightspeed');
    expect(s.steps.join(' ')).toContain('不能取代这次最终缺类修复');
  });

  it('最终注册表加载失败覆盖已恢复的资源重载异常', () => {
    const { e, s } = solve([
      'Caught error loading resourcepacks, removing all selected resourcepacks',
      'java.lang.RuntimeException: Missing fallback icons. The mod is damaged',
      '\tat TRANSFORMER/armorchroma@1.2.6/nukeduck.armorchroma.config.IconData.lambda$load$1(IconData.java:96)',
      'Reloading ResourceManager',
      'Registry loading errors:',
      'java.lang.IllegalStateException: Failed to parse biomesoplenty:worldgen/placed_feature/acacia_twiglet_small.json from pack BiomesOPlenty-forge-1.20.1-19.0.0.96.jar',
      'Caused by: java.lang.IllegalStateException: Failed to load registries due to above errors',
    ].join('\n'));
    expect(e.type).toBe('registry_parse_fail');
    expect(s.fault).toContain('BiomesOPlenty');
    expect(s.evidence).not.toContain('armorchroma');
    expect(s.steps.join(' ')).not.toContain('armorchroma');
  });

  it('Mod Sorting 依赖环即使日志截断也不是未知', () => {
    const { e, s } = solve([
      'Mod Sorting failed.',
      'Detected Cycles: [[ModFileInfo@1, ModFileInfo@2], [ModFileInfo@3, ModFileInfo@4]]',
    ].join('\n'));
    expect(e.type).toBe('mod_sort_failed');
    expect(e.sortCycleCount).toBe(2);
    expect(s.evidence).toContain('Detected Cycles');
    expect([...s.steps, ...s.notes].join(' ')).toContain('哈希不是模组 ID');
  });

  it('Kilt 最终注册错误去重且不被 401 覆盖', () => {
    const { e, s } = solve([
      '[ERROR]: Status code: 401',
      'Kilt: Failed to load NeoForge mods!',
      'net.neoforged.fml.ModLoadingException: Loading errors encountered:',
      '\t- FTB Library (ftblibrary) has failed to load correctly\n\t  java.lang.IllegalStateException: Registry is already frozen',
      '\t- FTB Ultimine (ftbultimine) has failed to load correctly\n\t  java.lang.IllegalStateException: GameOptions has already been initialised',
    ].join('\n'));
    expect(e.type).toBe('mod_registration_failed');
    expect(e.loadingErrors).toHaveLength(2);
    expect(s.fault).toContain('ftblibrary');
    expect(s.evidence).toContain('GameOptions has already been initialised');
    expect([...s.steps, ...s.notes].join(' ')).toContain('401');
  });

  it('Fabric 任意版本占位 Fix 不生成可执行版本 1', () => {
    const parsed = parseFixReplace('Fix: add [], remove [], replace [[chloride 2.0.1] -> add:chloride 1 ([(-∞,∞)])]');
    expect(parsed).toEqual([]);
    const { s } = solve([
      'Immediate reason: [NEG_HARD_DEP chloride 2.0.1 {breaks sodium-extra @ [*]}]',
      'Fix: add [], remove [], replace [[chloride 2.0.1] -> add:chloride 1 ([(-∞,∞)])]',
      "模组 'Concurrent Chunk Management Engine' (c2me-opts-natives-math) 0.4.0 需要 'OpenJDK' (java) 的 25 及以上版本，但已经安装了的版本 21 不对！",
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('Java 25');
    expect(s.steps.join(' ')).toContain('sodium-extra');
    expect(s.steps.join(' ')).not.toContain('替换为满足 1');
  });

  it('损坏 jar 路径按实际文件名去重', () => {
    const { e, s } = solve([
      'Error analyzing [/mods/[前置][实体模???特性] entity_model_features-3.2.4.jar]: java.util.zip.ZipException: zip file is empty',
      'Error analyzing [/mods/[前置][实体模型特性] entity_model_features-3.2.4.jar]: java.util.zip.ZipException: zip file is empty',
    ].join('\n'));
    expect(e.files).toEqual(['entity_model_features-3.2.4.jar']);
    expect(s.evidence).toContain('entity_model_features-3.2.4.jar');
    expect(s.evidence).not.toContain('30 个文件');
  });

  it('配置写入权限归因于 Forge/NightConfig 而非启动器读文件', () => {
    const { e, s } = solve([
      'java.nio.file.AccessDeniedException: E:\\game\\config\\fml.toml',
      '\tat com.electronwill.nightconfig.core.io.ConfigWriter.write(ConfigWriter.java:1)',
    ].join('\n'));
    expect(e.accessConfigWrite).toBe(true);
    expect(s.fault).toContain('NightConfig');
    expect(s.notes.join(' ')).toContain('不是启动器读取游戏文件');
  });

  it('Vulkan 必需着色器保留 oit 管线与设备能力证据', () => {
    const { e, s } = solve([
      'Graphics Device: Mali-G52 | Vulkan 1.3',
      'Backend failure message: Device missing capabilities',
      'Backend failure reason: vulkan_device_version_too_low',
      'Backend failure missing capabilities: VULKAN_CORE_1_2, multiDrawIndirect',
      'Failed to load required shader programs:',
      'minecraft:pipeline/oit_transmittance_terrain',
      'minecraft:pipeline/oit_transmittance_entity',
      "Couldn't compile fragment shader for pipeline (minecraft:core/terrain): 0:209: S0015: test error",
    ].join('\n'));
    expect(e.type).toBe('required_shaders');
    expect(e.requiredPipelines).toContain('minecraft:pipeline/oit_transmittance_terrain');
    expect(s.evidence).toContain('oit_transmittance_terrain');
    expect(s.evidence).toContain('VULKAN_CORE_1_2');
    expect(s.evidence).not.toContain('抽样 4 条均属于 minecraft:core');
  });

  it('LAF 只证明 sentinel 的 GTK 主题失败，不点名其它模组或主题', () => {
    const { s } = solve([
      'javax.swing.UnsupportedLookAndFeelException: [GTK look and feel - com.sun.java.swing.plaf.gtk.GTKLookAndFeel] not supported on this platform',
      '\tat io.wispforest.owosentinel.SentinelWindow.show(SentinelWindow.java:1)',
      'Error thrown while opening sentinel! Exiting',
    ].join('\n'));
    expect(s.evidence).toContain('GTKLookAndFeel');
    expect(s.evidence).not.toMatch(/MetalLookAndFeel|amyshield/);
  });

  it('embeddium 注入失败不把 OptiFine 转换器断言为根因', () => {
    const { s } = solve([
      '[main/INFO]: OptiFineTransformationService.transformers',
      'Critical injection failure: Redirector redirectFancyGraphicsVignette()Z in embeddium.mixins.json:features.options.overlays.InGameHudMixin failed injection check, (0/1) succeeded. Scanned 1 target(s)',
    ].join('\n'));
    expect(s.evidence).toContain('redirectFancyGraphicsVignette');
    expect(s.steps.join(' ')).not.toContain('OptiFine');
    expect(s.steps.join(' ')).not.toContain('它会改写原版类');
  });

  it('损坏主类参数使用最终主类加载失败页面', () => {
    const { e, s } = solve([
      '--mainClass corrupted.main.Class',
      'Error: Could not find or load main class corrupted.main.Class',
      'Caused by: java.lang.ClassNotFoundException: corrupted.main.Class',
    ].join('\n'));
    expect(e.type).toBe('bad_main_class');
    expect(e.suspectPage).toBe('classnotfoundexception');
    expect(s.fault).toContain('启动参数');
  });

  it('Kotlin CallableReference 链接错误压过早期可选缺类', () => {
    const { e, s } = solve([
      "Mod ID: 'sodium', Requested by: 'catlean', Actual version: '[MISSING]'",
      "RuntimeException: Could not execute entrypoint stage 'client' due to errors, provided by 'catlean' at 'su.catlean.CatLean'!",
      "Caused by: java.lang.NoSuchMethodError: 'java.lang.Object[] kotlin.jvm.internal.CallableReference.getBoundContextArguments()'",
      '\tat knot//su.catlean.CatLean.onInitializeClient(CatLean.kt)',
      'java.lang.NoClassDefFoundError: Could not initialize class su.catlean.iq',
    ].join('\n'));
    expect(e.type).toBe('kotlin_linkage');
    expect(e.modId).toBe('catlean');
    expect(e.suspectPage).toBe('fabric-entrypoint');
    expect(s.fault).toContain('Kotlin');
    expect(s.steps.join(' ')).not.toContain('catlean 需要 sodium');
  });

  it('重复模组与损坏 ZIP 的致命加载异常不是未知状态', () => {
    expect(detectLaunchState('EarlyLoadingException: Duplicate mods found')).toBe('failed');
    expect(detectOutcome('EarlyLoadingException: Duplicate mods found')).toBe('crashed');
    expect(detectLaunchState('InvocationTargetException\nCaused by: java.util.zip.ZipException: zip END header not found')).toBe('failed');
    expect(detectOutcome('InvocationTargetException\nCaused by: java.util.zip.ZipException: zip END header not found')).toBe('crashed');
  });

  it('GeckoLib 模型版本错误压过声音库警告', () => {
    const { e, s } = solve([
      '[modloading-worker-0/WARN]: DynamicLinkLoader: libc.so.6',
      'software.bernie.geckolib.GeckoLibException: jag_default_armor:geo/armors/tk_lg_geo.json: Error loading model file',
      'Caused by: java.lang.IllegalArgumentException: Unsupported geometry json version. Supported versions: 1.12.0',
      'Suspected Mod:\n\tGeckoLib 4 (geckolib), Version: 4.4.6',
    ].join('\n'));
    expect(e.type).toBe('model_version_unsupported');
    expect(e.modId).toBe('geckolib');
    expect(s.fault).toContain('tk_lg_geo.json');
    expect(s.steps.join(' ')).not.toContain('UnsatisfiedLinkError');
  });

  it('shaderc 最终缺函数不被早期 Vulkan 警告覆盖', () => {
    const { e } = solve([
      'Vulkan 1.1 is not supported',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'org.lwjgl.util.shaderc.SPV.spvContextCreate',
      'Caused by: java.lang.NullPointerException: A required function is missing: spvSoftwareVersionString',
    ].join('\n'));
    expect(e.type).toBe('shaderc_native_api');
    expect(e.suspectPage).toBe('null-pointer-exception');
  });

  it('MixinApplyError 使用原文 APPLY 阶段', () => {
    const { e, s } = solve([
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [fabric-item-api-v1.mixins.json:AbstractFurnaceBlockEntityMixin from mod fabric-item-api-v1] from phase [DEFAULT] in config [fabric-item-api-v1.mixins.json] FAILED during APPLY',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor on AbstractFurnaceBlockEntityMixin->@Inject::copyStack',
    ].join('\n'));
    expect(e.mixinStage).toBe('APPLY');
    expect(s.evidence).toContain('APPLY');
    expect(s.evidence).not.toContain('PREPARE');
  });

  it('前置缺失与 Mods 表中的重复 jar 必须一起修复', () => {
    const { e, s } = solve([
      'MTR-fabric-1.18.2-3.2.2 | mtr | 3.2.2 | FABRIC',
      'MTR-fabric-4.0.0-beta-10 | mtr | 4.0.0-beta-10 | FABRIC',
      "Mod ID: 'fabric-language-kotlin', Requested by: 'lifts', Expected range: '>=1.5.0', Actual version: '[MISSING]'",
      'Lifts 需要 Minecraft 1.17.x，当前 1.18.2',
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.dupMods?.[0].id).toBe('mtr');
    expect(s.steps.join(' ')).toContain('只保留一个');
    expect(s.steps.join(' ')).toContain('fabric-language-kotlin');
  });

  it('最终版本元数据 NPE 覆盖坏 jar 扫描并列出真实文件', () => {
    const { e, s } = solve([
      'geckolib-neoforge-26.3.jar | geckolib | 5.5.7 | NEO_FORGED',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.NullPointerException: Initializing game',
      '\tat net.minecraftforge.fml.common.versioning.ComparableVersion.parseVersion(ComparableVersion.java:371)',
      'U\tsrpcotesia{null} [Cotesia] (srpcotesia-1.12.2.jar)',
      'There was a problem reading the entry geckolib-neoforge-26.3.jar in the jar LoaderException',
      'LoaderException: Unable to parse dependency string after:required-after:geckolib3',
    ].join('\n'));
    expect(e.type).toBe('dependency_version_parse');
    expect(e.versionOwnerJar).toBe('srpcotesia-1.12.2.jar');
    expect(s.steps.join(' ')).toContain('geckolib-neoforge-26.3.jar');
    expect(s.steps.join(' ')).not.toContain('删除并重新下载 net.');
  });

  it('最终保存磁盘异常覆盖早期资源 JSON 错误', () => {
    const { e, s } = solve([
      'Failed to parse JSON file glock_17_geo.json',
      '[Server thread/ERROR]: Failed to save level world',
      'java.io.IOException: No space left on device',
      '[Server thread/FATAL]: Preparing crash report',
      'Stopping server',
    ].join('\n'));
    expect(e.type).toBe('disk_full');
    expect(s.steps.join(' ')).toContain('存储');
    expect(s.fault).not.toContain('JSON');
  });

  it('最终 Distant Horizons 原生库失败覆盖早期 Accessor 警告', () => {
    const { e, s } = solve([
      'MixinApplyError: KettleBlockAccessor MAP No candidates were found',
      '---- Minecraft Crash Report ----',
      'Description: Distant Horizons critical setup error',
      'Error: library details follow',
      'Unsupported OS/arch, cannot find native library',
      'java.lang.UnsatisfiedLinkError: /data/libzstd.so: dlopen failed: library "libpthread.so.0" not found',
      '\tat com.seibel.distanthorizons.core.Initializer.preConfigInit(Initializer.java:97) ~[DistantHorizons.jar%23514!/:?]',
    ].join('\n'));
    expect(e.type).toBe('native_lib');
    expect(e.libMod).toBe('distanthorizons');
    expect(e.libMissing).toBe('libpthread.so.0');
    expect(s.fault).not.toContain('Accessor');
  });

  it('必需着色器后端缺能力使用专门的后端能力页面', () => {
    const { e } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.RuntimeException: Failed to load required shader programs',
      "Couldn't compile fragment shader for pipeline (minecraft:core/terrain): error",
      'Device missing capabilities',
      'OpenJDK exited with code: 1',
    ].join('\n'));
    expect(e.type).toBe('required_shaders');
    expect(e.suspectPage).toBe('required-shader-backend-capability');
  });

  it('Redirect 冲突归属实际抢占的 Mixin 而非调用栈模组', () => {
    const { e, s } = solve([
      '@Redirect conflict. Skipping flesh_symbiote.mixins.json:client.HostCoatingMixin from mod symbiote->@Redirect::noEyesOrAccessories() with priority 1000, already redirected by mixins.legendsmod.json:client.LivingEntityRendererMixin from mod (unknown)->@Redirect::injected() with priority 1000',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Redirector noEyesOrAccessories() in flesh_symbiote.mixins.json:client.HostCoatingMixin from mod symbiote failed injection check',
    ].join('\n'));
    expect(e.mergedConflictMod).toBe('legendsmod');
    expect(s.fault).toContain('legendsmod');
    expect(s.steps.join(' ')).not.toContain('不要删 citadel');
  });

  it('Fix 点名替换 Sodium 时不要求同步降级 Iris', () => {
    const { s } = solve([
      'Immediate reason: [HARD_DEP iris 1.10.7 {depends sodium @ [0.8.x]}, NEG_HARD_DEP sodium 0.8.9 {breaks iris @ [<=1.10.8]}]',
      'Fix: add [], remove [], replace [[sodium 0.8.9] -> add:sodium 0.8- ([[0.8-,0.9-)]',
      "模组 'Sodium' (sodium) 0.8.9 与 模组 'Iris' (iris) 的 1.10.8 及以下版本 不兼容，但已经安装了的版本是 1.10.7!",
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('替换为满足 [0.8-,0.9-');
    expect(s.steps.join(' ')).toContain('保留 Iris');
    expect(s.steps.join(' ')).not.toContain('必须同步调整');
  });

  it('多线程 OOM 不把早期后台帧归责给唯一模组', () => {
    const { e, s } = solve([
      'Exception in thread "HttpClient-2-SelectorManager" java.lang.OutOfMemoryError: Java heap space',
      '\tat me.zz.crowd.ConfigLoader.load(ConfigLoader.java:10)',
      'Exception in thread "Chunk Render Task Executor #4" java.lang.OutOfMemoryError: Java heap space',
      'Description: Ticking entity',
      'Caused by: java.lang.OutOfMemoryError: Java heap space',
    ].join('\n'));
    expect(e.type).toBe('oom');
    expect(e.globalHeapPressure).toBe(true);
    expect(s.evidence).not.toContain('真实分配失败帧属于');
    expect(s.fault).toContain('全局');
  });

  it('已安装 Kotlin For Forge 时建议修复提供器而非重复安装', () => {
    const { e, s } = solve([
      'Found mod file "thedarkcolour.kfflang-5.12.0.jar"',
      'Kotlin For Forge 5.12.0 (kotlinforforge)',
      'Mod File veinminer.jar needs language provider klf:1 or above to load',
      'Missing language klf version [1,) wanted by veinminer.jar',
    ].join('\n'));
    expect(e.type).toBe('kotlin_provider');
    expect(e.kotlinInstalled).toBe(true);
    expect(s.fault).toContain('未成功注册');
    expect(s.steps.join(' ')).toContain('重装');
  });

  it('解决方案始终返回步骤和注意事项数组', () => {
    const { s } = solve(['Found duplicate mods', "Mod ID: 'example' from mod files: a.jar, b.jar"].join('\n'));
    expect(Array.isArray(s.steps)).toBe(true);
    expect(Array.isArray(s.notes)).toBe(true);
  });

  it('Fabric Language Kotlin 是独立前置，不并入 Fabric API 版本', () => {
    const { s } = solve([
      "HARD_DEP arachnomod 1.8.6 {depends fabric-api @ [*]}",
      "HARD_DEP arachnomod 1.8.6 {depends fabric-language-kotlin @ [>=1.13.0]}",
      'Fix: add [add:fabric-api 1 ([(-∞,∞)]), add:fabric-language-kotlin 1.13.0 ([[1.13.0,∞)])], remove [], replace []',
      "模组 'ArachnoMod' (arachnomod) 1.8.6 需要 fabric-api 的 任意版本，但没有安装它！",
      "模组 'ArachnoMod' (arachnomod) 1.8.6 需要 fabric-language-kotlin 的 1.13.0 及以上版本，但没有安装它！",
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('fabric-api');
    expect(s.steps.join(' ')).toContain('fabric-language-kotlin 1.13.0');
    expect(s.steps.join(' ')).not.toContain('fabric-api 1.13.0');
  });

  it('保存时的权限 IOException 不误判为磁盘空间不足', () => {
    const { e } = solve([
      '[Server thread/ERROR]: Failed to save level world',
      'java.io.IOException: Access is denied',
      'Preparing crash report',
      'Stopping server',
    ].join('\n'));
    expect(e.type).not.toBe('disk_full');
  });

  it('Kotlin 提供器方案从日志派生加载器和请求 jar', () => {
    const { e, s } = solve([
      'Found mod file "thedarkcolour.kfflang-5.12.0.jar"',
      'Kotlin For Forge 5.12.0 (kotlinforforge)',
      'Found mod file "example-mod.jar"',
      'Mod File example-mod.jar needs language provider klf:1 or above to load',
      'Missing language klf version [1,) wanted by example-mod.jar',
    ].join('\n'));
    expect(e.kotlinInstalled).toBe(true);
    expect(s.steps.join(' ')).toContain('example-mod.jar');
    expect(s.steps.join(' ')).not.toContain('Veinminer');
  });

  it('Sodium 渲染接口不兼容归因到问题类所属模组', () => {
    const { e, s } = solve([
      'net.minecraft.util.crash.CrashException: Rendering Particle',
      'Caused by: java.lang.IllegalArgumentException: The class com.maxim.resolutionscaler.render.MotionVertexConsumer does not implement interface VertexBufferWriter, which is required for compatibility with Sodium (see: https://github.com/CaffeineMC/sodium-fabric/issues/1620)',
      '\tat net.caffeinemc.mods.sodium.api.vertex.buffer.VertexBufferWriter.createUnsupportedVertexConsumerThrowable(VertexBufferWriter.java:1)',
    ].join('\n'));
    expect(e.type).toBe('render_mod_incompatible');
    expect(e.runtimeMod).toBe('resolutionscaler');
    expect(e.suspectPage).toBe('illegalargumentexception');
    expect(s.fault).toContain('resolutionscaler');
    expect(s.evidence).toContain('MotionVertexConsumer');
    expect(s.steps.join(' ')).toContain('Sodium');
  });

  it('渲染驱动不足的方案不点名移除业务模组', () => {
    const { e, s } = solve([
      'The game failed to start because the currently installed Intel Graphics Driver is not compatible.',
      'Current driver version: 10.18.10.4252',
      'Required driver version: 10.18.10.5161 (or newer)',
    ].join('\n'));
    expect(e.type).toBe('gpu_driver_old');
    expect(s.steps.join(' ')).not.toMatch(/移除|删/);
  });
});

describe('第三十二批真实日志回归', () => {
  const solve = (log) => {
    const prepared = condenseLog(log, CONFIG.MAX_INPUT);
    const e = extractEntities(prepared);
    return { e, s: buildSolution({}, e) };
  };

  it('DH 的 API 提供方与直接调用方分开归属', () => {
    const { e, s } = solve([
      'DistantHorizonsApi-7.3.0 | dh-api | 1.0 | FABRIC',
      'DistantHorizons-3.3.3-1.21.1 | distanthorizons | 3.3.3 | FABRIC',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      "java.lang.NoSuchMethodError: 'void com.seibel.distanthorizons.api.methods.events.sharedParameterObjects.DhApiRenderParam.update(com.seibel.distanthorizons.api.enums.rendering.EDhApiRenderPass)'",
      '\tat TRANSFORMER/distanthorizons@3.3.3/com.seibel.distanthorizons.core.render.RenderParams.update(RenderParams.java:66)',
    ].join('\n'));
    expect(e.memberOwner).toBe('distanthorizons');
    expect(e.memberTargetOwner).toBe('dh-api');
    expect(e.memberTargetVersion).toBe('1.0');
    expect(s.steps.join(' ')).toContain('dh-api 1.0');
    expect(s.fault).not.toBe('distanthorizons 调用了 distanthorizons 3.3.3 中不存在的方法');
  });

  it('整套 Fix 同时保留 Minecraft、ChestGlow、Sodium Extra 和加载器约束', () => {
    const { s } = solve([
      'Immediate reason: [HARD_DEP_INCOMPATIBLE_PRESELECTED animatica 0.6.3+26.3 {depends minecraft @ [~26.3]}, ROOT_FORCELOAD_SINGLE animatica 0.6.3+26.3]',
      'Reason: [HARD_DEP animatica 0.6.3+26.3 {depends minecraft @ [~26.3]}, HARD_DEP sodium-extra 0.9.7+mc26.3 {depends fabricloader @ [>=0.20.1]}, HARD_DEP chestglow 1.3.0 {depends minecraft @ [1.21.8]}]',
      'fabricloader: Fabric Loader 0.19.5',
      "模组 'Animatica Refabricated' (animatica) 0.6.3+26.3 需要 'Minecraft' (minecraft) 的 从 26.3（含）到 26.4-（不含）的任意版本，但已经安装了的版本 26.2 不对！",
      "模组 'Sodium Extra' (sodium-extra) 0.9.7+mc26.3 需要 模组 'Fabric Loader' (fabricloader) 的 0.20.1 及以上版本，但已经安装了的版本 0.19.5 不对！",
      'Fix: add [], remove [], replace [[minecraft 26.2] -> add:minecraft 26.3 ([[26.3,26.3]]), [chestglow 1.3.0] -> add:chestglow 1 ([(-∞,∞)]), [sodium-extra 0.9.7+mc26.3] -> add:sodium-extra 1 ([[0.8.0,∞)])]',
      "\t - 将 模组 'ChestGlow 箱子透视高亮' (chestglow) 1.3.0 替换为与这一模组兼容的 任意版本：",
      "\t - 将 模组 'Sodium Extra' (sodium-extra) 0.9.7+mc26.3 替换为与这一模组兼容的 0.8.0 及以上版本：",
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('Minecraft 26.2 替换为 26.3');
    expect(s.steps.join(' ')).toContain('ChestGlow 箱子透视高亮 1.3.0');
    expect(s.steps.join(' ')).toContain('Sodium Extra 0.9.7+mc26.3');
    expect(s.steps.join(' ')).toContain('0.8.0 及以上');
    expect(s.evidence).toContain('Fabric Loader 0.20.1 及以上版本');
    expect(s.evidence).toContain('当前为 0.19.5');
  });

  it('最终入口缺少 MTR3 类不被早期渲染器警告覆盖', () => {
    const { e, s } = solve([
      '[WARN]: Skipping bad asset: sodiumworldrenderer/missing',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'tjmetro' at 'ziyue.tjmetro.MainFabric'!",
      'Caused by: java.lang.NoClassDefFoundError: mtr/item/ItemBlockEnchanted',
      '\tat ziyue.tjmetro.MainFabric.onInitialize(MainFabric.java:40)',
      'mtr: Minecraft Transit Railway 4.1.0-beta.2',
      'tjmetro: Tianjin Metro - MTR3 Adapted Edition 1.1.3',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingClass).toBe('mtr.item.ItemBlockEnchanted');
    expect(e.missingCallerMod).toBe('tjmetro');
    expect(e.mcInstalledVersion).toBe('4.1.0-beta.2');
    expect(s.fault).toContain('MTR3 Adapted Edition');
    expect(s.steps.join(' ')).toContain('MTR3');
    expect(s.fault).not.toContain('Sodium');
  });

  it('Immersive Portals 最终 GL 查询异常覆盖早期后台 401', () => {
    const { e, s } = solve([
      '[Server thread/ERROR]: Authentication failed: 401',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalArgumentException: The validated expression is false',
      '\tat knot//org.apache.commons.lang3.Validate.isTrue(Validate.java:499)',
      '\tat knot//qouteall.imm_ptl.core.render.GlQueryObject.fetchQueryResult(GlQueryObject.java:53)',
      'immersive_portals | immersive_portals | 6.0.6 | FABRIC',
    ].join('\n'));
    expect(e.type).toBe('render_gl_query_failed');
    expect(e.modId).toBe('immersive_portals');
    expect(s.fault).toContain('immersive_portals');
    expect(s.evidence).toContain('GlQueryObject.fetchQueryResult');
    expect(s.notes.join(' ')).toContain('401');
  });

  it('Twilight Forest 首个缺类覆盖后续注册项级联异常', () => {
    const { e, s } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.NoClassDefFoundError: twilightforest/entity/boss/HydraMortar',
      '\tat TRANSFORMER/kaleidoscope_twilight@1.0.4-forge+mc1.20.1/com.bmt.kaleidoscope_twilight.init.KTEffects.lambda$static$6(KTEffects.java:21)',
      'java.lang.NoClassDefFoundError: twilightforest/entity/boss/HydraMortar',
      '\tat com.bmt.kaleidoscope_twilight.init.KTEffects.lambda$static$6(KTEffects.java:21) ~[kaleidoscope_twilight-1.0.4-forge+mc1.20.1.jar%23193!/:1.0.4-forge+mc1.20.1]',
      'java.lang.NullPointerException: Registry Object not present: kaleidoscope_twilight:fire_breath',
      '\tat com.bmt.kaleidoscope_twilight.init.KTTeacups.lambda$init$3(KTTeacups.java:50)',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingClass).toBe('twilightforest.entity.boss.HydraMortar');
    expect(e.missingCallerClass).toBe('com.bmt.kaleidoscope_twilight.init.KTEffects.lambda$static$6');
    expect(s.fault).toContain('Twilight Forest（暮色森林）');
    expect(s.steps.join(' ')).toContain('twilightforest');
    expect(s.steps.join(' ')).not.toContain('twilightforest 包所属的模组');
  });

  it('重复 gameDir 参数使用专用启动参数实体和页面', () => {
    const { e, s } = solve([
      'Exception in thread "main" joptsimple.MultipleArgumentsForOptionException: Found multiple arguments for option gameDir, but you asked for only one',
      '\tat joptsimple.util.OptionSet.valueOf(OptionSet.java:60)',
      'Minecraft argument: --username',
      'Minecraft argument: --version',
      'Minecraft argument: --gameDir',
      'Minecraft argument: --width',
      'Minecraft argument: --username',
      'Minecraft argument: --version',
      'Minecraft argument: --gameDir',
      'Minecraft argument: --width',
    ].join('\n'));
    expect(e.type).toBe('jvm_option_duplicate');
    expect(e.duplicateOption).toBe('gameDir');
    expect(ENTITY_LABEL[e.type]).toBe('multipleargumentsforoptionexception');
    expect(e.duplicateOptions).toEqual(['--username', '--version', '--gameDir', '--width']);
    expect(s.steps.join(' ')).toContain('不要只删除报错的 --gameDir');
    expect(s.evidence).toContain('整组参数重复生成');
  });

  it('最终 StackOverflow 递归覆盖早期 Vulkan 能力信息', () => {
    const { e, s } = solve([
      '[INFO]: Vulkan device supports required features',
      'java.lang.StackOverflowError',
      '\tat net.minecraft.server.level.ServerPlayer.drop(ServerPlayer.java:520)',
      '\tat net.minecraftforge.common.ForgeHooks.onPlayerTossEvent(ForgeHooks.java:220)',
      '\tat net.minecraft.server.level.ServerPlayer.drop(ServerPlayer.java:520)',
      '\tat net.minecraftforge.common.ForgeHooks.onPlayerTossEvent(ForgeHooks.java:220)',
      '[Forge Version Check/INFO]: [forge] Found status: OUTDATED Current: 66.0.0 Target: 66.1.9',
      'forge-26.3-66.0.0-client.jar |Minecraft |minecraft |26.3 |DONE',
      'forge-26.3-66.0.0-universal.jar |Forge |forge |66.0.0 |DONE',
    ].join('\n'));
    expect(e.type).toBe('stack_overflow');
    expect(e.soCycle).toEqual(['net.minecraft.server.level.ServerPlayer.drop', 'net.minecraftforge.common.ForgeHooks.onPlayerTossEvent']);
    expect(e.soOnlyCore).toBe(true);
    expect(s.fault).toContain('无限递归');
    expect(s.fault).not.toContain('Vulkan');
    expect(s.evidence).toContain('没有第三方模组');
    expect(s.steps.join(' ')).toContain('66.1.9');
    expect(s.steps.join(' ')).not.toContain('先移出');
  });
});

describe('第三十三批真实日志回归', () => {
  const solve = (log) => {
    const raw = condenseLog(log, CONFIG.MAX_INPUT);
    const e = extractEntities(raw);
    return { e, s: buildSolution({}, e), state: detectLaunchState(raw), outcome: detectOutcome(raw) };
  };

  it('Fabric 扫描阶段点名的坏 jar 直接重下，不逐个试包', () => {
    const { e, s } = solve([
      'Caused by: java.lang.RuntimeException: Error analyzing [D:\\Pack\\mods\\fabric-api-0.97.3+1.20.4.jar]: java.util.zip.ZipException: zip END header not found',
      '\tat net.fabricmc.loader.impl.discovery.ModDiscoverer.discoverMods(ModDiscoverer.java:155)',
      'Caused by: java.util.zip.ZipException: zip END header not found',
    ].join('\n'));
    expect(e.file).toContain('fabric-api-0.97.3+1.20.4.jar');
    expect(s.evidence).toContain('fabric-api-0.97.3+1.20.4.jar');
    expect(s.steps[0]).toContain('重新下载');
    expect(s.steps.join(' ')).toContain('相同的版本');
    expect(s.steps.join(' ')).toContain('完整性校验');
    expect(s.steps.join(' ')).not.toContain('逐个放回');
  });

  it('单个 fmlcore 核心 jar 缺失使用 IOException 页面', () => {
    const { e } = solve('Caused by: java.io.IOException: Invalid paths argument, contained no existing paths: [/game/libraries/net/minecraftforge/fmlcore/1.20.1-47.4.20/fmlcore-1.20.1-47.4.20.jar]');
    expect(e.type).toBe('core_jar_missing');
    expect(e.suspectPage).toBe('ioexception');
  });

  it('多个前置同时保留 fusion 下限和 Rechiseled 替换', () => {
    const { e, s } = solve([
      '[main/INFO]: Loading Minecraft 26.4 with Fabric Loader 0.20.1',
      "Immediate reason: [HARD_DEP_NO_CANDIDATE additionallanterns 1.1.2 {depends supermartijn642corelib @ [>=1.1.27 <1.2.0]}, ROOT_FORCELOAD_SINGLE additionallanterns 1.1.2]",
      'Reason: [HARD_DEP additionallanterns 1.1.2 {depends supermartijn642corelib @ [>=1.1.27 <1.2.0]}, HARD_DEP durabilitytooltip 1.2.0 {depends supermartijn642configlib @ [>=1.1.6]}, HARD_DEP formations 1.0.5+b {depends formations @ [>=1.0.0]}, HARD_DEP immersivelanterns 2.0.0 {depends txnilib @ [>=2.0.0]}, HARD_DEP rechiseled 1.2.6 {depends supermartijn642corelib @ [>=1.1.27 <1.2.0]}, HARD_DEP rechiseled 1.2.6 {depends supermartijn642configlib @ [>=1.1.6]}, HARD_DEP rechiseled 1.2.6 {depends fusion @ [>=1.2.12]}]',
      'Fix: add [add:supermartijn642corelib 1.1.27 ([[1.1.27,1.2.0)]), add:supermartijn642configlib 1.1.6 ([[1.1.6,∞)]), add:formations 1.0.0 ([[1.0.0,∞)]), add:txnilib 2.0.0 ([[2.0.0,∞)])], remove [], replace [[rechiseled 1.2.6] -> add:rechiseled 1 ([(-∞,∞)])]',
      '确定了一种可能的解决方法，这样做可能会解决你的问题：',
      '\t - 安装 supermartijn642corelib，从 1.1.27（含）到 1.2.0（不含）的任意版本。',
      '\t - 安装 supermartijn642configlib，1.1.6 及以上版本。',
      '\t - 安装 formations，1.0.0 及以上版本。',
      '\t - 安装 txnilib，2.0.0 及以上版本。',
      "模组 'Rechiseled' (rechiseled) 1.2.6 需要 fusion 的 1.2.12 及以上版本，但没有安装它！",
      "将 模组 'Rechiseled' (rechiseled) 1.2.6 替换为与这一模组兼容的 任意版本：\n\t\t - 其他无法自动确定的限制条件",
      '更多信息：',
      "\t - 模组 'Additional Lanterns' (additionallanterns) 1.1.2 需要 supermartijn642corelib 的 从 1.1.27（含）到 1.2.0（不含）的任意版本，但没有安装它！",
      "\t - 模组 'Durability Tooltip' (durabilitytooltip) 1.2.0 需要 supermartijn642configlib 的 1.1.6 及以上版本，但没有安装它！",
      "\t - 模组 'Formations Nether' (formationsnether) 1.0.5+b 需要 formations 的 1.0.0 及以上版本，但没有安装它！",
      "\t - 模组 'Olive's Immersive Lanterns' (immersivelanterns) 2.0.0+26.4-fabric 需要 txnilib 的 2.0.0 及以上版本，但没有安装它！",
    ].join('\n'));
    expect(e.deps.some((d) => d.id === 'fusion' && d.range.includes('1.2.12'))).toBe(true);
    expect(s.steps.join(' ')).toContain('fusion');
    expect(s.steps.join(' ')).toContain('1.2.12');
    expect(s.steps.join(' ')).toContain('Rechiseled');
    expect(s.steps.join(' ')).toContain('1.2.6');
    expect(s.steps.join(' ')).toContain('supermartijn642corelib');
    expect(s.steps.join(' ')).toContain('备份并移出');
    expect(s.steps.join(' ')).toContain('Minecraft 26.4');
    expect(s.steps.join(' ')).toContain('兼容');
    expect(JSON.stringify(s)).not.toMatch(/undefined|与这一模组兼容的 任意/);
  });

  it('QuickSkin 请求原版 player 模型层时从真实帧归属 QuickSkin', () => {
    const { e, s } = solve([
      'java.lang.IllegalArgumentException: No model for layer minecraft:player#main',
      '\tat net.minecraft.client.render.entity.model.LoadedEntityModels.getModelPart(LoadedEntityModels.java:20)',
      '\tat knot//com.quickskin.mod.client.rendering.PlayerModelRenderer.ensureModelsLoaded(PlayerModelRenderer.java:57)',
    ].join('\n'));
    expect(e.type).toBe('model_layer_missing');
    expect(e.modId).toBe('quickskin');
    expect(e.modelLayer).toBe('minecraft:player#main');
    expect(s.fault).toContain('quickskin');
    expect(s.evidence).toContain('PlayerModelRenderer.ensureModelsLoaded');
    expect(s.evidence).not.toContain('流浪商人');
  });

  it('Cuffed 的 Mixin 模型层缺失压过早期 SSL 错误', () => {
    const { e, s } = solve([
      'javax.net.ssl.SSLHandshakeException: Remote host terminated the handshake',
      '---- Minecraft Crash Report ----',
      'java.lang.IllegalArgumentException: Failed to create player model for default',
      '\tat net.minecraft.client.renderer.entity.EntityRenderers.m_234604_(EntityRenderers.java:171)',
      'Caused by: java.lang.IllegalArgumentException: No model for layer cuffed:handcuffs_layer#main',
      '\tat net.minecraft.client.renderer.entity.player.PlayerRenderer.handler$zzg000$constructor(PlayerRenderer.java:536) {pl:mixin:APP:mixins.cuffed.json:PlayerRendererMixin}',
    ].join('\n'));
    expect(e.type).toBe('model_layer_missing');
    expect(e.modId).toBe('cuffed');
    expect(e.finalAttributedFrame).toContain('PlayerRenderer');
    expect(s.fault).toContain('cuffed:handcuffs_layer#main');
    expect(s.evidence).toContain('mixins.cuffed.json');
    expect(s.evidence).toContain('PlayerRendererMixin');
    expect(s.notes.join(' ')).toContain('SSLHandshakeException');
    expect(s.evidence).not.toContain('SSL');
  });

  it('Minecraft、Java、Jade 的完整 Fix 只有一条路线且无空版本', () => {
    const { e, s } = solve([
      '[main/INFO]: Loading Minecraft 1.20 with Fabric Loader 0.20.1',
      'Immediate reason: [HARD_DEP_INCOMPATIBLE_PRESELECTED entityculling 1.12.2 {depends minecraft @ [1.20.6]}, ROOT_FORCELOAD_SINGLE entityculling 1.12.2]',
      'Reason: [HARD_DEP fabric-api 0.97.8+1.20.6 {depends java @ [>=21]}, HARD_DEP jade 26.3.0+fabric {depends fabric-api @ [>=0.160.3]}, HARD_DEP jade 26.3.0+fabric {depends minecraft @ [>=26.3-]}]',
      'Fix: add [], remove [], replace [[minecraft 1.20] -> add:minecraft 1.20.6 ([[1.20.6,1.20.6]]), [jade 26.3.0+fabric] -> add:jade 1 ([(-∞,∞)]), [java 17] -> add:java 21 ([[21,∞)])]',
      "模组 'Fabric API' (fabric-api) 0.97.8+1.20.6 需要 'OpenJDK 64-Bit Server VM' (java) 的 21 及以上版本，但已经安装了的版本 17 不对！",
      "模组 'Jade' (jade) 26.3.0+fabric 需要 'Minecraft' (minecraft) 的 26.3- 及以上版本，但已经安装了的版本 1.20 不对！",
      "模组 'Jade' (jade) 26.3.0+fabric 需要 'Fabric API' (fabric-api) 的 0.160.3 及以上版本，但已经安装了的版本 0.97.8+1.20.6 不对！",
      "将 'Minecraft' (minecraft) 1.20 替换为 1.20.6 版本。",
      "将 模组 'Jade' (jade) 26.3.0+fabric 替换为与这一模组兼容的 任意版本：\n\t - fabric-api 0.97.8+1.20.6\n\t - minecraft，1.20.6 版本",
      "将 'OpenJDK 64-Bit Server VM' (java) 17 替换为 21 及以上版本。",
    ].join('\n'));
    expect(e.type).toBe('dep_version_mismatch');
    expect(s.steps.join(' ')).toContain('1.20.6');
    expect(s.steps.join(' ')).toContain('21');
    // 旧断言曾把 Fix 的 fabric-api 0.97.8+1.20.6 当作可安装目标；
    // 它低于 Jade 原约束 >=0.160.3，R50 起必须标矛盾而不是照抄安装。
    expect(s.steps.join(' ')).not.toContain('fabric-api 0.97.8+1.20.6');
    expect(s.steps.join(' ')).toContain('矛盾');
    expect(JSON.stringify(s)).not.toMatch(/undefined|从\s+替换|替换为换成|二选一/);
    expect(s.steps.join(' ')).not.toContain('换成 1.20.6');
    expect(s.steps.find((x) => x.includes('Jade'))).toContain('矛盾');
  });

  it('authlib 本机连接超时使用超时页面而不是拒绝连接', () => {
    const { e } = solve([
      'Authentication server: http://localhost:35745',
      '[authlib-injector] [ERROR] Failed to fetch metadata: java.net.ConnectException: Connection timed out',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.type).toBe('net_timeout');
    expect(e.suspectPage).toBe('sockettimeoutexception');
  });

  it('Oculus 注入失败归属 Oculus，不断言 OptiFine 导致', () => {
    const { e, s } = solve([
      'OptiFineTweaker',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Callback method iris$beginClouds() in mixins.oculus.json:MixinLevelRenderer failed injection check, (0/1) succeeded. Scanned 1 target(s).',
    ].join('\n'));
    expect(e.modId).toBe('oculus');
    expect(s.fault).toContain('oculus');
    expect(s.evidence).toContain('iris$beginClouds');
    expect(s.evidence).not.toContain('它会改写');
    expect(s.steps.join(' ')).not.toContain('OptiFine');
    expect(s.steps.join(' ')).not.toContain('mixins 的');
  });

  it('FATAL Mixin 插件 NPE 判失败并保留 fwa 与具体 Mixin', () => {
    const log = [
      '[main/FATAL]: Mixin prepare for mod fwa failed preparing compat.sodium.BlockRendererMixin in fwa.client.mixins.json: org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException java.lang.NullPointerException: Cannot invoke "net.neoforged.fml.ModList.isLoaded(String)" because the return value of "net.neoforged.fml.ModList.get()" is null',
      'Caused by: java.lang.NullPointerException: Cannot invoke "net.neoforged.fml.ModList.isLoaded(String)" because the return value of "net.neoforged.fml.ModList.get()" is null',
      '\tat TRANSFORMER/fwa@1.3.12/fr.madu59.fwa.platform.PlatformHelper.isModLoaded(PlatformHelper.java:13)',
      '\tat TRANSFORMER/fwa@1.3.12/fr.madu59.fwa.compat.ModCompatPlugin.shouldApplyMixin(ModCompatPlugin.java:13)',
      '[main/INFO]: Closing FML Loader',
    ].join('\n');
    const { e, s, state, outcome } = solve(log);
    expect(state).toBe('failed');
    expect(outcome).toBe('crashed');
    expect(e.modId).toBe('fwa');
    expect(e.mixinName).toBe('compat.sodium.BlockRendererMixin');
    expect(e.mixinNpe).toBe(true);
    expect(s.evidence).toContain('ModList.get()');
    expect(s.evidence).toContain('PlatformHelper.isModLoaded');
    expect(s.notes.join(' ')).toContain('ModList.get()');
    expect(JSON.stringify(s)).not.toMatch(/相关模组\s*的|这个模组|undefined/);
  });
});

describe('第三十四批真实日志回归', () => {
  const solve = (log) => {
    const raw = condenseLog(log, CONFIG.MAX_INPUT);
    const e = extractEntities(raw);
    return { e, s: buildSolution({}, e), state: detectLaunchState(raw), outcome: detectOutcome(raw) };
  };

  it('旧 Mixin 子系统版本校验失败覆盖退出包装且不误报磁盘权限', () => {
    const { e, s, state, outcome } = solve([
      '[main/WARN]: Mixin config mixins.dsurround.json requires mixin subsystem version 0.8 but 0.7.5 was found. The mixin config will not be applied.',
      'Caused by: org.spongepowered.asm.launch.MixinInitialisationError: Required mixin config mixins.dsurround.json requires mixin subsystem version 0.8',
      '\tat org.orecruncher.dsurround.launch.DSurroundLoadingPlugin.injectData(DSurroundLoadingPlugin.java:62) [dynamicsurroundings-forge-1.12.2-4.0.1.jar:?]',
      'Exception in thread "main": net.minecraftforge.fml.relauncher.FMLSecurityManager$ExitTrappedException',
      '\tat net.minecraftforge.fml.relauncher.FMLSecurityManager.checkPermission(FMLSecurityManager.java:49)',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(state).toBe('failed');
    expect(outcome).toBe('crashed');
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('dsurround');
    expect(e.mixinVersionRequired).toBe('0.8');
    expect(e.mixinVersionActual).toBe('0.7.5');
    expect(s.evidence).toContain('DSurroundLoadingPlugin.injectData');
    expect(s.evidence).toContain('0.7.5');
    expect(JSON.stringify(s)).not.toMatch(/2～3G|权限或磁盘空间错误|undefined/);
  });

  it('ClassTweaker 与主线程 NoSuchMethodError 都判启动失败并保留嵌套模组版本', () => {
    const ct = solve([
      'Loading Minecraft 1.21.11 with Fabric Loader 0.17.2',
      'Caused by: java.lang.RuntimeException: Failed to read classTweaker file from mod architectury',
      'ClassTweakerFormatException: line 1: Namespace (intermediary) does not match current runtime namespace (official)',
      '   |-- architectury 19.0.1',
    ].join('\n'));
    expect(ct.state).toBe('failed');
    expect(ct.outcome).toBe('crashed');
    expect(ct.e.ctModVersion).toBe('19.0.1');

    const link = solve([
      '[mio.Wrapper:main:23]: java.lang.reflect.InvocationTargetException',
      'Caused by: java.lang.NoSuchMethodError: com.example.lib.api.Entry withWarning()',
      '\tat TRANSFORMER/example_addon@**.**.**.**/com.example.Addon.init(Addon.java:1)',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.Main.main(Main.java:1)',
      'Loading mod: ExampleLib-1.2.3.jar',
    ].join('\n'));
    expect(link.state).toBe('failed');
    expect(link.outcome).toBe('crashed');
    expect(link.e.hostMod).toBe('example_addon');
    expect(link.e.hostLibraryJar).toBe('ExampleLib-1.2.3.jar');
    expect(link.s.steps.join(' ')).toContain('ExampleLib-1.2.3.jar');
    expect(link.s.steps.join(' ')).not.toContain('更新 minecraft');
  });

  it('非法 Java 标识符定位到实际 jar，不误导为文件名空格', () => {
    const { e, s } = solve([
      'Loading mod: tiedup-0.5.6-ALPHA.jar',
      "IllegalArgumentException: Invalid package name: 'tiedup-0' is not a Java identifier",
    ].join('\n'));
    expect(e.type).toBe('invalid_package_name');
    expect(e.invalidPackageJar).toBe('tiedup-0.5.6-ALPHA.jar');
    expect(s.steps.join(' ')).toContain('tiedup-0.5.6-ALPHA.jar');
    expect(s.steps.join(' ')).toContain('连字符');
    expect(s.steps.join(' ')).not.toContain('文件名含空格');
  });

  it('ticex 的 WARN Mixin 注入失败不写成真正致命', () => {
    const { e, s, outcome, state } = solve([
      '[modloading-worker-0/WARN]: Mixin apply failed ticex.slashblade.mixins.json:SummonedSwordMixin -> mods.example.Sword: InvalidInjectionException Critical injection failure: @Inject target not found',
    ].join('\n'));
    expect(e.type).toBe('mixin');
    expect(e.mixinWarningOnly).toBe(true);
    expect(outcome).toBe('unknown');
    expect(state).toBe('unknown');
    expect(s.fault).toContain('WARN');
    expect(JSON.stringify(s)).not.toContain('真正致命');
  });

  it('Mixin WARN 后若保存崩溃报告则不能降级为未崩溃', () => {
    const { e, s } = solve([
      '[modloading-worker-0/WARN]: Mixin apply failed mixins.jojo.json:LivingEntityMixin -> LivingEntity: InvalidMixinException',
      '[Render thread/FATAL]: Crash report saved to ./crash-reports/crash.log',
    ].join('\\n'));
    expect(e.mixinWarningOnly).not.toBe(true);
    expect(s.fault).not.toContain('WARN，未导致进程崩溃');
  });

  it('注册表失败保留所有责任数据包而不只展示首个文件', () => {
    const { e, s } = solve([
      'Failed to load registries due to above errors',
      'Failed to parse biomesoplenty:feature.json from pack BiomesOPlenty.jar',
      'Failed to parse dynamictrees:tree.json from pack DynamicTrees.jar',
      'Failed to parse quark:shroom.json from pack Quark.jar',
    ].join('\n'));
    expect(e.regParsePacks.map((x) => x.pack)).toEqual(['BiomesOPlenty.jar', 'DynamicTrees.jar', 'Quark.jar']);
    expect(s.fault).toContain('DynamicTrees.jar');
    expect(s.fault).toContain('Quark.jar');
    expect(s.steps.join(' ')).toContain('不能只修最先报错的一个包');
  });

  it('carryon 缺 MixinExtrasBootstrap 时直接点名 MixinExtras', () => {
    const { e, s, state } = solve([
      'NoClassDefFoundError: com/llamalad7/mixinextras/MixinExtrasBootstrap',
      '\tat tschipp.carryon.mixin.CarryOnMixinConfigPlugin.onLoad(CarryOnMixinConfigPlugin.java:1)',
    ].join('\n'));
    expect(e.missingCallerMod).toBe('carryon');
    expect(state).toBe('failed');
    expect(s.fault).toContain('MixinExtras');
    expect(JSON.stringify(s)).not.toMatch(/包所属的模组|llamalad7 包/);
  });

  it('Legacy Connector 的 InaccessibleObjectException WARN 保持启动结果未知', () => {
    const { e, s, state, outcome } = solve([
      '[main/WARN]: Legacy Connector: transformers are not applied',
      'java.lang.InaccessibleObjectException: Unable to make protected final java.lang.Class java.lang.ClassLoader.findLoadedClass(java.lang.String) accessible: module java.base does not "opens java.lang" to unnamed module',
      'coremod plugin net.tclproject.mysteriumlib.asm.fixes.MysteriumPatchesFixLoaderH of mysteriumlib',
    ].join('\n'));
    expect(e.type).toBe('reflection_access');
    expect(state).toBe('unknown');
    expect(outcome).toBe('unknown');
    expect(s.fault).toContain('启动结果未知');
    expect(s.steps.join(' ')).toContain('Java 17');
    expect(s.steps.join(' ')).toContain('JVM 参数');
  });

  it('Fabric 互斥声明版本不覆盖 ROOT_FORCELOAD_SINGLE 的安装版本', () => {
    const { e, s } = solve([
      'Loading Minecraft 1.20.4 with Fabric Loader 0.18.4',
      'Immediate reason: [NEG_HARD_DEP xaerominimap 26.6.0 {breaks xaeroworldmap @ [<1.44.0]}, ROOT_FORCELOAD_SINGLE xaeroworldmap 1.41.0]',
      "Mod 'xaerominimap' (xaerominimap) 26.6.0 is incompatible with version <1.44.0 of mod 'xaeroworldmap' (xaeroworldmap), yet a conflicting version is present: 26.6.0",
      'Fix: add [], remove [xaeroworldmap 1.41.0], replace []',
    ].join('\n'));
    expect(e.dependencyIssues.find((x) => x.target === 'xaeroworldmap')?.actual).toBe('1.41.0');
    expect(s.evidence).toContain('当前安装 xaeroworldmap 1.41.0');
    expect(s.evidence).not.toContain('当前安装 xaeroworldmap 26.6.0');
  });

  it('tinyfd 架构错误优先移除或更新 Music Player 并清理错误缓存', () => {
    const e = extractEntities([
      'Caught exception from Music Player (musicplayer)',
      'Caused by: java.lang.UnsatisfiedLinkError: /cache/liblwjgl_tinyfd.so: dlopen failed: "/cache/liblwjgl_tinyfd.so" is for EM_X86_64 (62) instead of EM_AARCH64 (183)',
    ].join('\n'));
    e.type = 'mod_init_crash';
    e.modId = 'musicplayer';
    e.modName = 'Music Player';
    e.modJar = 'music_player-1.12.2-2.1.1.228.jar';
    e.initCauseClass = 'java.lang.UnsatisfiedLinkError';
    e.initCauseDetail = 'Cannot load tinyfd';
    e.initFrame = 'info.u_team.music_player.dependency.TinyFdHelper.load(TinyFdHelper.java:138)';
    e.nativeArch = { actual: 'EM_X86_64', expected: 'EM_AARCH64' };
    e.nativeArchLibrary = '/cache/liblwjgl_tinyfd.so';
    const s = buildSolution({}, e);
    expect(e.nativeArch).toEqual({ actual: 'EM_X86_64', expected: 'EM_AARCH64' });
    expect(s.fault).toContain('Music Player');
    expect(s.steps.join(' ')).toContain('EM_AARCH64');
    expect(s.steps.join(' ')).toContain('liblwjgl_tinyfd.so');
  });

  it('必需依赖失败压过可选依赖建议', () => {
    const { e, s, state, outcome } = solve([
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'tacz', Requested by: 'taczaddon', Expected range: '[1.2.0,1.2.0]', Actual version: '1.2.0-hotfix2'",
      "Mod ID: 'mezz_config', Requested by: 'jei', Expected range: '[0.6.10,1.0.0)', Actual version: '[MISSING]'",
      'Unsupported installed optional dependencies:',
      "Mod ID: 'openpartiesandclaims', Requested by: 'xaerominimap', Expected range: '[0.32.4,)', Actual version: '0.25.8'",
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.requiredDependencyRows).toHaveLength(2);
    expect(state).toBe('failed');
    expect(outcome).toBe('unknown');
    expect(s.steps.join(' ')).toContain('tacz');
    expect(s.steps.join(' ')).toContain('mezz_config');
    expect(s.steps.join(' ')).toContain('可选依赖建议另行处理');
  });

  it('注册表压缩统计保留压缩前的不同文件数', () => {
    const lines = Array.from({ length: 151 }, (_, i) => `Failed to parse biomesoplenty:file${i}.json from pack BiomesOPlenty.jar`);
    const condensed = condenseLog([...lines, 'Failed to load registries due to above errors'].join('\n'), 1000);
    const e = extractEntities(condensed);
    expect(e.regParsePacks).toEqual([expect.objectContaining({ pack: 'BiomesOPlenty.jar', count: 151 })]);
  });

  it('缺失前置与已安装依赖版本不符分开计数', () => {
    const e = extractEntities('Mod resolution failed');
    e.type = 'missing_dep';
    e.deps = Array.from({ length: 10 }, (_, i) => ({ id: `dep${i}`, modId: 'demo', range: '[*]' }));
    e.depWrong = [{ depId: 'fabric-language-kotlin', name: 'Demo', depName: 'Fabric Language Kotlin', range: '>=2.0', actual: '1.0' }];
    const s = buildSolution({}, e);
    expect(s.evidence).toContain('10 个缺失前置，另有 1 个已安装依赖版本不符，共涉及 11 个模组/包');
  });

  it('压缩前的 blockstate 警告总数不被截断样本数替代', () => {
    const line = "[Worker/WARN]: Exception loading blockstate definition: 'demo:blockstates/block.json' missing model for variant: 'demo:block#x=1'";
    const { e, s } = solve([line, ...Array(383).fill(line), 'OutOfMemoryError: Java heap space', 'Current Java heap: 2048M'].join('\n'));
    expect(e.blockstateWarnCount).toBe(384);
    expect(e.blockstateMissingModelWarnCount).toBe(384);
    expect(s.evidence).toContain('384 条 blockstate 定义加载警告，其中 384 条为 missing model');
    expect(s.evidence).toContain('384 条');
  });

  it('前置缺失与 Minecraft 约束必须同时解决，不能写成二选一', () => {
    const { s } = solve([
      '确定了一种可能的解决方法，这样做可能会解决你的问题：',
      ' - 安装 voicechat，1.16.5-2.5.0 及以上版本。',
      " - 模组 'CPM SVC Compat' (cpmsvcc) 1.3.2 需要 voicechat 的 1.16.5-2.5.0 及以上版本，但没有安装它！",
      " - 模组 'gugle-carpet-addition' (gca) 2.12.8-mc26.3-snapshot-9+build.97 需要 'Minecraft' (minecraft) 的 26.3- 及以上版本，但已经安装了的版本 1.21.11 不对！",
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('voicechat');
    expect(s.steps.join(' ')).toContain('gugle-carpet-addition');
    expect(s.steps.join(' ')).toContain('必须同时完成');
    expect(s.steps.join(' ')).not.toContain('二选一');
  });

  it('JAVA_25 Mixin 配置失败保留 appleskin 归属但不否定模组配置问题', () => {
    const { e, s } = solve([
      'Caused by: java.lang.RuntimeException: Error parsing or using Mixin config appleskin.mixins.json for mod appleskin',
      'Caused by: java.lang.IllegalArgumentException: The requested compatibility level JAVA_25 could not be set. Level is not supported by the active JRE or ASM version (Java 17.0, ASM 9.10.1 (ASM10_EXPERIMENTAL))',
    ].join('\n'));
    expect(e.type).toBe('mixin_compat_java');
    expect(JSON.stringify(s)).toContain('appleskin');
    expect(JSON.stringify(s)).not.toContain('与模组内容无关');
    expect(JSON.stringify(s)).not.toContain('class file 25');
    // 第四十七批旧断言修订：JAVA_25 是 Mixin 兼容级别，不是 class file major 25；
    // 20271087 证明应使用 mixin-compatibility-level，避免页面与方案互相矛盾。
    expect(e.suspectPage).toBe('mixin-compatibility-level');
  });

  it('最终 shader reload 压过早期 401，且不再生成重新登录方案', () => {
    const { e, s } = solve([
      'InvalidCredentialsException: Status: 401',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'Reported exception thrown!',
      'net.minecraft.ReportedException: Rendering overlay',
      'Caused by: java.lang.RuntimeException: could not reload shaders',
      '\tat pl:mixin:APP:twodoors_engine.mixins.json:RendererMixin',
    ].join('\n'));
    expect(e.type).toBe('shader');
    expect(e.shaderReload).toBe(true);
    expect(s.fault).toContain('着色器重载失败');
    expect(JSON.stringify(s)).not.toMatch(/重新登录|刷新令牌/);
    expect(s.notes.join(' ')).toContain('401');
  });
});

describe('通用化：第三十五批真实日志回归', () => {
  const solve = (text) => {
    const e = extractEntities(condenseLog(text, CONFIG.MAX_INPUT));
    return { e, s: buildSolution({}, e) };
  };

  it('SoundPhysics 最终成员链接错误压过 Vulkan 与资源包恢复日志', () => {
    const raw = [
      'BackendCreationException: VK_ERROR_INITIALIZATION_FAILED: Failed to get number of physical devices',
      'Created: 1024x1024x0 minecraft:textures/atlas/gui.png-atlas',
      'Caught error loading resourcepacks, removing all selected resourcepacks',
      'Caused by: java.lang.NoSuchMethodError: \'long org.lwjgl.openal.ALC10.alcGetCurrentContext()\'',
      '\tat com.sonicether.soundphysics.SoundPhysics.setupEFX(SoundPhysics.java:1)',
      'Stopping!',
      'EGLBridge: Terminating',
    ].join('\n');
    const { e, s } = solve(raw);
    expect(detectOutcome(raw)).toBe('crashed');
    expect(detectLaunchState(raw)).toBe('failed');
    expect(e.type).toBe('final_member_mismatch');
    expect(s.evidence).toContain('com.sonicether.soundphysics.SoundPhysics.setupEFX');
    expect(s.notes.join(' ')).toContain('Vulkan');
    expect(s.steps.join(' ')).not.toContain('移除渲染模组');
  });

  it('Alien 缺 Satin 类时不再输出 org 包占位模组', () => {
    const { e, s } = solve([
      'Caused by: java.lang.NoClassDefFoundError: org/ladysnake/satin/api/managed/ShaderEffectManager',
      '\tat knot//dev.kizuna.Alien.onInitialize(Alien.java:100)',
      '\talien{1.0} [Alien] (alien.jar)',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerClass).toContain('dev.kizuna.Alien');
    expect(s.fault).toContain('Satin');
    expect(s.evidence).toContain('org.ladysnake.satin.api.managed.ShaderEffectManager');
    expect(JSON.stringify(s)).not.toContain('org 包所属的模组');
  });

  it('voxy 的 libc JNI 符号缺失不被 Dream Displays 命名空间 WARN 污染', () => {
    const { e, s } = solve([
      '[WARN] dlopen failed: library "libdreamdisplays_native.so" is not accessible for the namespace',
      'Caused by: java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
      '\tat org.lwjgl.system.Library.loadSystem(Library.java:1)',
      '\tat me.cortex.voxy.light.ThreadUtils.<clinit>(ThreadUtils.java:2)',
      'FCL Version Code: 1350',
    ].join('\n'));
    expect(e.type).toBe('native_lib');
    expect(e.dlopenNamespace).toBeUndefined();
    expect(e.libSymbol).toContain('Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror');
    expect(s.evidence).toContain('me.cortex.voxy.light.ThreadUtils');
    expect(JSON.stringify(s)).not.toContain('命名空间限制');
  });

  it('CSL 最终自身缺类与 NeoForge 版本阻塞分别进入证据和步骤', () => {
    const { e, s } = solve([
      "Mod ID: 'neoforge', Requested by: 'fabric_api_base', Expected range: '[21.1.262,)', Actual version: '21.1.250'",
      "Launching target 'client'",
      'Exception in thread "main" java.lang.NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1',
      'Caused by: java.lang.ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V1',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(s.evidence).toContain('独立加载阻塞');
    expect(s.steps.join(' ')).toContain('21.1.262');
    expect(s.notes.join(' ')).toContain('不能只修其中一项');
  });

  it('Capes 的 fabric 任意版本前置不被当作加载器自带模块', () => {
    const { e, s } = solve([
      'Quilt Loader 0.31.0-beta.6',
      'Error during pre-loading phase',
      'Capes requires any version of fabric-language-kotlin, which is missing!',
      'Entity Model Features requires version [6.2.1, ∞) of entity_texture_features, which is missing!',
      'Capes requires any version of fabric, which is missing!',
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.deps.map((x) => x.id)).toEqual(['fabric-language-kotlin', 'entity_texture_features', 'fabric']);
    expect(s.steps.join(' ')).toContain('安装 fabric（选与当前 Minecraft 和加载器匹配的版本）');
    expect(s.steps.join(' ')).not.toContain('fabric（1）');
    expect(s.steps.join(' ')).not.toContain('换加载器');
  });

  it('已装 prefix-startup 的 CMN 使用 accessor 页面且不断言未安装', () => {
    const { e, s } = solve([
      'zombierush-startup-1.1.9 | zombierush-startup-1.1.9 |  | UNKNOWN',
      'Loading mod: zombierush-startup-1.1.9.jar',
      'Error loading class: org/merlin204/zb/startup/StartupRuntime (java.lang.ClassNotFoundException)',
      'Caused by: org.spongepowered.asm.mixin.throwables.ClassMetadataNotFoundException: org.merlin204.zb.startup.StartupRuntime',
      '\tat org.spongepowered.asm.mixin.transformer.MixinPreProcessorStandard.transformField(MixinPreProcessorStandard.java:1)',
      'Mixin transformation of net.minecraft.client.main.Main failed',
    ].join('\n'));
    expect(e.metaInstalled).toBe(true);
    expect(e.metaJar).toBe('zombierush-startup-1.1.9.jar');
    expect(e.suspectPage).toBe('mixin-accessor');
    expect(s.fault).toContain('Mixin 引用的类无法加载');
    expect(s.evidence).toContain('ClassNotFoundException');
    expect(JSON.stringify(s)).not.toMatch(/没装|先补装|没有发现 startup 本体/);
  });

  it('32 位 liblwjgl 缓存库优先重建 AARCH64 64 位 natives', () => {
    const lib = '/data/data/com.tungsten.fcl/cache/fclauncher/lwjgl_u0_a401/3.3.3-snapshot+SNAPSHOT/arm64/liblwjgl.so';
    const { e, s } = solve([
      'FCL Version Code: 1325',
      `java.lang.UnsatisfiedLinkError: ${lib}: dlopen failed: ${lib} is 32-bit instead of 64-bit (Possible cause: can't load IA 32 .so on a AARCH64 platform)`,
      '\tat org.lwjgl.system.Library.loadSystem(Library.java:1)',
    ].join('\n'));
    expect(e.libraryBits).toBe(32);
    expect(e.runtimeBits).toBe(64);
    expect(e.runtimePlatform).toBe('AARCH64');
    expect(e.suspectPage).toBe('native-link-liblwjgl-so');
    expect(s.evidence).toContain(lib);
    expect(s.steps.join(' ')).toContain('lwjgl_u0_a401/');
    expect(s.steps.join(' ')).toContain('64 位');
  });

  it('Fabric Seasons 后台连接失败在真实 onGameJoin 后清空故障实体', () => {
    const raw = [
      'java.net.HttpHostConnectException: Connection refused',
      '\tat net.minecraft.client.network.ClientPlayNetworkHandler.onGameJoin(ClientPlayNetworkHandler.java:1)',
    ].join('\n');
    const { e } = solve(raw);
    expect(detectOutcome(raw)).toBe('launched');
    expect(e.worldEntered).toBe(true);
    expect(e.type).toBeUndefined();
    expect(e.suspectPage).toBeUndefined();
    const beforeJoin = extractEntities('Connecting to server\njava.net.ConnectException: Connection refused');
    expect(beforeJoin.worldEntered).toBe(false);
    expect(beforeJoin.type).toBe('net_timeout');
  });

  it('核心 jar 完整路径包含 srg、extra 与 forge client', () => {
    const paths = '/storage/emulated/0/FCL/.minecraft/libraries/net/minecraft/client/1.20.1-20230612.114412/client-1.20.1-20230612.114412-srg.jar, /storage/emulated/0/FCL/.minecraft/libraries/net/minecraft/client/1.20.1-20230612.114412/client-1.20.1-20230612.114412-extra.jar, /storage/emulated/0/FCL/.minecraft/libraries/net/minecraftforge/forge/1.20.1-47.4.23/forge-1.20.1-47.4.23-client.jar';
    const { e, s } = solve([`java.io.IOException: Invalid paths argument, contained no existing paths: [${paths}]`].join('\n'));
    expect(e.type).toBe('core_jar_missing');
    expect(e.corePath).toContain('client-1.20.1-20230612.114412-extra.jar');
    expect(s.evidence).toContain('forge-1.20.1-47.4.23-client.jar');
  });

  it('Timeclock 配置未注册覆盖早期 GTBC 初始化缺类', () => {
    const { e, s } = solve([
      'Failed to create mod instance. ModID: gtbcs_geomancy_plus',
      'java.lang.NoClassDefFoundError: gtbcs.geomancy.EntityFissure',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      "java.lang.RuntimeException: Config 'class io.github.suel_ki.timeclock.core.config.TCConfig$ClientConfigProvider' has not been registered",
      '\tat io.github.suel_ki.timeclock.core.config.TCConfig.client(TCConfig.java:32)',
      '\ttimeclock 4.8.0',
    ].join('\n'));
    expect(e.type).toBe('config_not_loaded');
    expect(e.configReason).toBe('not_registered');
    expect(e.configMod).toBe('Timeclock');
    expect(s.evidence).toContain('TCConfig.client');
    expect(JSON.stringify(s)).not.toContain('EntityFissure');
    expect(s.steps.join(' ')).toContain('早期加载失败项另行修复');
  });

  it('NEI coremod 缺 CodeChickenLib 类不推荐名为 codechicken 的前置', () => {
    const { e, s } = solve([
      'NotEnoughItems-1.7.10-1.0.5.120-universal | NotEnoughItems |  | UNKNOWN',
      'The coremod codechicken.nei.asm.NEICorePlugin does not have a MCVersion annotation',
      'java.lang.NoClassDefFoundError: codechicken/lib/asm/ASMInit',
      '\tat codechicken.nei.asm.NEICorePlugin.<init>(NEICorePlugin.java:18) ~[NotEnoughItems-1.7.10-1.0.5.120-universal.jar:?]',
      '\tat cpw.mods.fml.relauncher.CoreModManager.loadCoreMod(CoreModManager.java:501)',
    ].join('\n'));
    expect(e.type).toBe('coremod_library_missing');
    expect(e.suspectPage).toBe('mod-dependency-missing');
    expect(e.callerMod).toBe('NotEnoughItems');
    expect(e.callerVersion).toBe('1.0.5.120');
    expect(s.steps.join(' ')).toContain('codechicken.lib');
    expect(JSON.stringify(s)).not.toContain('下载与当前 Minecraft 和 Forge 版本匹配的 codechicken');
  });

  it('OOM 保留统计字段但最终证据不混入早期 missing model', () => {
    const line = "[Worker/WARN]: Exception loading blockstate definition: 'butchercraft:blockstates/blood_fluid_block.json' missing model for variant: 'butchercraft:blood_fluid_block#level=1'";
    const { e, s } = solve([
      line, ...Array(15).fill(line),
      'java.util.concurrent.CompletionException: java.lang.OutOfMemoryError: Java heap space',
      '\tat net.minecraft.client.resources.model.WeightedBakedModel$Builder.add(WeightedBakedModel.java:107)',
      '-Xmx2048M',
    ].join('\n'));
    expect(e.blockstateWarnCount).toBe(16);
    expect(e.xmxMB).toBe(2048);
    expect(s.evidence).toContain('WeightedBakedModel$Builder');
    expect(s.evidence).toContain('2048M');
    expect(s.evidence).not.toContain('missing model');
  });

  it('普通模组注册时继承 Minecraft 构造帧不误判 coremod 运行库不配套', () => {
    const { e, s } = solve([
      'Found mod file vzling-0.98.8-1.20.1-forge.jar of type MOD',
      'java.lang.ClassNotFoundException: vzling.lib.entity.BossEntity',
      '\tat com.ankamobs.mod.init.ModEntity.lambda$static$0(ModEntity.java:22) ~[anka_mobs-1.4-all.jar:?]',
      '\tat net.minecraft.client.Minecraft.<init>(Minecraft.java:459) ~[client-1.20.1-srg.jar:?]',
    ].join('\n'));
    expect(e.type).not.toBe('coremod_library_missing');
    expect(JSON.stringify(s)).not.toContain('coremod 找不到配套运行库');
  });

  it('元数据根因覆盖早期类型时仍恢复 nodeslib 与 mods.toml', () => {
    const { e, s } = solve([
      '[Render thread/FATAL] (ModLoader) Failed to initialize mod containers',
      'net.minecraftforge.fml.ModLoadingException: mods.toml missing metadata for modid nodeslib',
      '[Render thread/FATAL] (mixin) Mixin apply failed valkyrienskies-common.mixins.json:mod_compat.create.client.trackOutlines.MixinTrackBlockOutline',
      'org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor',
    ].join('\n'));
    expect(e.type).toBe('mod_metadata');
    expect(e.metaModId).toBe('nodeslib');
    expect(s.fault).toContain('nodeslib');
    expect(JSON.stringify(s)).not.toContain('undefined');
  });

  it('最终 gui_default 管线失败压过 Vulkan 设备枚举背景', () => {
    const { e, s } = solve([
      'BackendCreationException: VK_ERROR_INITIALIZATION_FAILED: Failed to get number of physical devices',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.IllegalStateException: Failed to find or load pipeline minecraft:pipeline/gui_default',
      '\tat com.mojang.blaze3d.systems.RenderSystem.getCompiledPipeline(RenderSystem.java:1)',
    ].join('\n'));
    expect(e.type).toBe('render_pipeline_missing');
    expect(ENTITY_LABEL[e.type]).toBe('render-pipeline-missing');
    expect(s.evidence).toContain('minecraft:pipeline/gui_default');
  });
});


describe('第三十七批真实日志回归：完整修复链与最终因果', () => {
  const solve = (log) => {
    const e = extractEntities(log);
    return { e, s: buildSolution({}, e) };
  };

  it('Iris / Sodium 的 Fix 区间仍包含冲突版本时不能只写保留 Iris', () => {
    const { e, s } = solve([
      'Immediate reason: [HARD_DEP iris 1.8.1+mc1.21.1 {depends sodium @ [0.6.x]}, NEG_HARD_DEP sodium 0.6.13+mc1.21.1 {breaks iris @ [<=1.8.7]}, ROOT_FORCELOAD_SINGLE iris 1.8.1+mc1.21.1]',
      'Fix: add [], remove [], replace [[sodium 0.6.13+mc1.21.1] -> add:sodium 0.6- ([[0.6-,0.7-)])]',
      " - 模组 'Iris' (iris) 1.8.1+mc1.21.1 与 模组 'Sodium' (sodium) 的 1.8.7 以下任意版本 不兼容，但已经安装了的版本是 1.8.1+mc1.21.1！",
    ].join('\n'));
    expect(e.type).toBe('fabric_version_mismatch');
    expect(s.steps.join(' ')).toContain('必须选不再声明这项排除的其它构建');
    expect(s.evidence).toContain('1.8.1+mc1.21.1');
  });

  it('NeoForge 新格式 duplicate_mod 能恢复同一 Mod ID 的两份 jar', () => {
    const log = ['Found duplicate mods:', 'ERROR: fml.modloadingissue.duplicate_mod [iris; iris-neoforge.jar, neoculus.jar]', 'Failed to build unique mod list after mod discovery.'].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    const { e, s } = solve(log);
    expect(e.type).toBe('duplicate_mods');
    expect(e.dupMods[0]).toEqual({ id: 'iris', files: ['iris-neoforge.jar', 'neoculus.jar'] });
    expect(s.evidence).toContain('neoculus.jar');
  });

  it('Java 8 无法启用 JAVA_11 时兼容级别压过普通 Mixin 包装错误', () => {
    const log = ['java version 1.8.0_51', 'MixinInitialisationError: Error initialising mixin config pixelmon_backport.mixins.json', 'token recognition error', 'The requested compatibility level JAVA_11 could not be set. Level is not {MINECRAFT_USERNAME}pported by the active JRE or ASM version (Java 1.8, ASM 9.6 (ASM10_EXPERIMENTAL))'].join('\n');
    const { e, s } = solve(log);
    expect(e.type).toBe('mixin_compat_java');
    expect(ENTITY_LABEL[e.type]).toBe('mixin-compatibility-level');
    expect(s.evidence).toContain('Java 1.8');
    expect(s.evidence).toContain('ASM 9.6');
    expect(s.steps.join(' ')).toContain('Java 11');
  });

  it('Create 最后输出与非零退出不能互相证明因果', () => {
    const log = ['create-1.21.1-6.0.10.jar | create | 6.0.10 | FORGE', '[Worker-ResourceReload-15/INFO] [co.mr.cr.CreateAddition/]: Create Crafts', 'Error loading class: optional/probe/Class (java.lang.ClassNotFoundException: optional.probe.Class)', '# Process exited with status: exit code: 0xcfffffff'].join('\n');
    const { e, s } = solve(log);
    expect(e.type).toBe('process_exit');
    expect(s.evidence).toContain('没有记录足以确认根因');
    expect(s.notes.join(' ')).toContain('不能单独确认根因');
    expect(s.steps.join(' ')).not.toContain('先把 create');
  });

  it('英文 Unmet dependency listing 保留 JEI、Fabric API 与跨版本模组约束', () => {
    const { e, s } = solve([
      'Loading Minecraft 1.20.1 with Fabric Loader 0.14.21',
      'Mod resolution failed',
      'Immediate reason: [HARD_DEP_NO_CANDIDATE jei **.**.**.** {depends fabricloader @ [>=0.19.4]}, ROOT_FORCELOAD_SINGLE jei **.**.**.**]',
      'Incompatible mods found!',
      "Replace mod 'MezzConfig' (mezz_config) 0.7.1 with any version that is compatible with:\n - fabricloader 0.14.21\n - fabric-api 0.86.1+1.20.1",
      "Replace mod 'Just Enough Items' (jei) **.**.**.** with any version that is compatible with:\n - fabricloader 0.14.21\n - fabric-api 0.86.1+1.20.1",
      "Unmet dependency listing:\n - Mod 'JEI' (jei) **.**.**.** requires >=0.19.4 or later of mod 'Fabric Loader' (fabricloader), but only the wrong version is present: 0.14.21!",
      " - Mod 'JEI' (jei) **.**.**.** requires >=0.92.11+1.20.1 or later of mod 'Fabric API' (fabric-api), but only the wrong version is present: 0.86.1+1.20.1!",
      " - Mod 'MezzConfig' (mezz_config) 0.7.1 requires >=0.16.3 or later of mod 'Fabric Loader' (fabricloader), but only the wrong version is present: 0.14.21!",
      " - Mod 'MagicLib' (magiclib-1_14_4) 0.7.342 requires 1.14.x of mod 'Minecraft' (minecraft), but only the wrong version is present: 1.20.1!",
    ].join('\n'));
    expect(e.type).toBe('dep_version_mismatch');
    expect(e.fixReplace.map((x) => x.id)).toEqual(['mezz_config', 'jei']);
    expect(s.evidence).toContain('0.86.1+1.20.1');
    expect(s.steps.join(' ')).toContain('magiclib-1_14_4');
    expect(s.steps.join(' ')).toContain('0.19.4');
    expect(s.steps.join(' ')).toContain('fabric-api 从 0.86.1+1.20.1');
    expect(s.steps.join(' ')).toContain('>=0.92.11+1.20.1');
    expect(s.steps.join(' ')).not.toContain('>=0.19.4、>=0.16.3');
    expect(s.steps.join(' ')).toContain('跨 Minecraft 版本 jar');
  });

  it('MC 26.3 的六项 Fix、XaeroLib 与缺失前置属于同一套修复', () => {
    const { e, s } = solve([
      'Mod resolution failed',
      'Immediate reason: [HARD_DEP_INCOMPATIBLE_PRESELECTED chainvein 5.3.0 {depends minecraft @ [26.2]}, ROOT_FORCELOAD_SINGLE chainvein 5.3.0]',
      'Reason: [HARD_DEP chainvein 5.3.0 {depends minecraft @ [26.2]}, HARD_DEP mezz_config 0.6.6 {depends minecraft @ [26.2]}, HARD_DEP sodium 0.9.2+mc26.2 {depends minecraft @ [~26.2]}, HARD_DEP vixters_freecam 0.1.0-custom.1 {depends minecraft @ [~26.2]}, HARD_DEP waystones **.**.**.** {depends minecraft @ [~26.2-]}, HARD_DEP waystones **.**.**.** {depends balm @ [>=**.**.**.**]}, HARD_DEP waystones **.**.**.** {depends shogi @ [>=**.**.**.**]}, HARD_DEP xaerominimap 26.6.1 {depends minecraft @ [>=26.2 <26.3]}, HARD_DEP xaerolib 1.8.3 {depends minecraft @ [>=26.2 <26.3]}]',
      'Incompatible mods found!',
      " - 将 模组 'Vixter\\'s FreeCam' (vixters_freecam) 0.1.0-custom.1 替换为与这一模组兼容的 任意版本：\n - minecraft，26.3 版本",
      " - 将 模组 'ChainVein' (chainvein) 5.3.0 替换为与这一模组兼容的 任意版本：\n - minecraft，26.3 版本",
      " - 将 模组 'Sodium' (sodium) 0.9.2+mc26.2 替换为与这一模组兼容的 任意版本：\n - minecraft，26.3 版本",
      " - 将 模组 'MezzConfig' (mezz_config) 0.6.6 替换为与这一模组兼容的 任意版本：\n - minecraft，26.3 版本",
      " - 将 模组 'Xaero\\'s Minimap' (xaerominimap) 26.6.1 替换为与这一模组兼容的 任意版本：\n - minecraft，26.3 版本",
      " - 将 模组 'Waystones' (waystones) **.**.**.** 替换为与这一模组兼容的 任意版本：\n - minecraft，26.3 版本",
      " - 模组 'ChainVein' (chainvein) 5.3.0 需要 'Minecraft' (minecraft) 的 26.2 版本，但已经安装了的版本 26.3 不对！",
      " - 模组 'Sodium' (sodium) 0.9.2+mc26.2 需要 'Minecraft' (minecraft) 的 从 26.2（含）到 26.3-（不含）的任意版本，但已经安装了的版本 26.3 不对！",
      " - 模组 'XaeroLib' (xaerolib) 1.8.3 需要 'Minecraft' (minecraft) 的 从 26.2（含）到 26.3（不含）的任意版本，但已经安装了的版本 26.3 不对！",
      " - 模组 'Waystones' (waystones) **.**.**.** 需要 balm 的 **.**.**.** 及以上版本，但没有安装它",
      " - 模组 'Waystones' (waystones) **.**.**.** 需要 shogi 的 **.**.**.** 及以上版本，但没有安装它",
    ].join('\n'));
    expect(e.type).toBe('dep_version_mismatch');
    for (const id of ['vixters_freecam', 'chainvein', 'sodium', 'mezz_config', 'xaerominimap', 'waystones']) expect(s.steps.join(' ')).toContain(id);
    expect(s.steps.join(' ')).toContain('xaerolib');
    expect(s.steps.join(' ')).toContain('安装 balm');
    expect(s.steps.join(' ')).toContain('安装 shogi');
    expect(s.steps.filter((x) => x.includes('若保留当前模组构建'))).toHaveLength(1);
    expect(s.steps.join(' ')).toContain('Minecraft 从 26.3 调整为满足 26.2 的版本');
    expect(JSON.stringify(s)).not.toContain('**.**.**.**');
    expect(s.steps.join(' ')).toContain('日志中的版本号已脱敏');
  });

  it('KubeJS tooltip 越界是进世界后的脚本警告，不是启动 linkage', () => {
    const log = ['UnableToFindFieldException: validBlocks', 'src/localization/xiaoyu.js#1413 java.lang.IndexOutOfBoundsException: Index 2 out of bounds for length 2', '\tat java.util.ArrayList.remove(ArrayList.java:155)', '\tat dev.latrian.midy.kubejs.KubeJSClientEventHandler.itemTooltip(KubeJSClientEventHandler.java:1)', 'Connected to a server with FancyMenu installed', '[Server thread/INFO]: Steve joined the game'].join('\n');
    expect(detectOutcome(log)).toBe('launched');
    const { e, s } = solve(log);
    expect(e.type).toBe('kubejs_script_error');
    expect(e.warningOnly).toBe(true);
    expect(s.fault).toContain('xiaoyu.js');
    expect(s.steps.join(' ')).toContain('索引');
  });

  it('Loader 实际版本取 0.18.4， satisfied 前置不再列成升级', () => {
    const { e, s } = solve([
      'Mod resolution failed',
      'Immediate reason: [HARD_DEP adorablehamsterpets 3.5.0-1.20.1+fabric {depends fzzy_config @ [>=0.7.3+1.20.1]}, HARD_DEP_NO_CANDIDATE fabric-language-kotlin 1.14.4+kotlin.2.5.0 {depends fabricloader @ [>=0.19.5]}, ROOT_FORCELOAD_SINGLE adorablehamsterpets 3.5.0-1.20.1+fabric]',
      'Incompatible mods found!',
      " - 模组 'Fzzy Config' (fzzy_config) 0.7.6+1.20.1 需要 模组 'fabric-language-kotlin' (fabric-language-kotlin) 的 1.10.18+kotlin.1.9.22 及以上版本，但已经安装了的版本 1.14.4+kotlin.2.5.0 不对！",
      " - 模组 'Kotlin' (fabric-language-kotlin) 1.14.4+kotlin.2.5.0 需要 模组 'fabricloader' (fabricloader) 的 0.19.5 及以上版本，但已经安装了的版本 0.18.4 不对！",
      'Fix: add [], remove [], replace [[fabricloader 0.18.4] -> add:fabricloader 0.19.5 ([[0.19.5,∞)])]',
    ].join('\n'));
    expect(e.dependencyIssues.find((x) => x.target === 'fabricloader').actual).toBe('0.18.4');
    expect(s.steps.join(' ')).not.toContain('fzzy_config 从');
    expect(s.steps.join(' ')).toContain('0.18.4');
  });

  it('OSMesa 原生帧优先于早期渲染背景且不虚构上下文创建', () => {
    const { e, s } = solve(['OpenGL library: libOSMesa_2300d.so', 'OSMesaFlushFrontbuffer: undefined symbol', '# A fatal error has been detected', '# SIGSEGV', '# Problematic frame:', '# C [libOSMesa_2300d.so+0x854d54]', 'Cacio / gl4es initialized'].join('\n'));
    expect(e.type).toBe('native_crash');
    expect(s.fault).toContain('OSMesa');
    expect(s.steps.join(' ')).toContain('gl4es/OSMesa');
    expect(s.steps.join(' ')).not.toContain('先把光影');
    expect(JSON.stringify(s)).not.toContain('OSMesa 上下文创建崩溃');
  });

  it('ImmediatelyFast 1.20.4 构建缺原版类时优先检查调用方版本', () => {
    const { e, s } = solve([
      'Minecraft argument: --fml.mcVersion\nMinecraft argument: 1.20.1',
      'ImmediatelyFast-Forge-1.5.5+1.20.4 | immediatelyfast | 1.5.5+1.20.4 | FORGE',
      'Found mod file ImmediatelyFast-Forge-1.5.5+1.20.4.jar of type MOD',
      'java.lang.NoClassDefFoundError: net/minecraft/server/packs/resources/PreparableReloadListener',
      '\tat net.raphimc.immediatelyfast.injection.ImmediatelyFastMixinPlugin.onLoad(ImmediatelyFastMixinPlugin.java:39) ~[ImmediatelyFast-Forge-1.5.5+1.20.4.jar%23180!/:?]',
      '\tat TRANSFORMER/immediatelyfast@1.5.5+1.20.4/net.raphimc.immediatelyfast.injection.ImmediatelyFastMixinPlugin.onLoad(ImmediatelyFastMixinPlugin.java:39)',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerMod).toBe('immediatelyfast');
    expect(s.fault).toContain('1.20.4');
    expect(s.fault).toContain('不兼容');
    expect(s.steps.join(' ')).toContain('Minecraft 1.20.1');
    expect(s.evidence).not.toContain('游戏本体损坏');
  });

  it('最终 DebugOverlayGui NPE 压过早期 JEI ClassCast', () => {
    const { e, s } = solve([
      'java.lang.ClassCastException: TrophyUpgradeRecipe cannot be cast to ICraftingRecipe',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: null',
      '\tat net.minecraft.client.gui.DebugOverlayGui.func_209011_c(DebugOverlayGui.java:1)',
    ].join('\n'));
    expect(e.type).toBe('runtime_npe');
    expect(ENTITY_LABEL[e.type]).toBe('null-pointer-exception');
    expect(s.evidence).toContain('ClassCastException');
    expect(s.evidence).toContain('不是最终 NPE 的根因');
  });

  it('Open Parties 冲突、无界 Fix、同版本替换与缺失前置同时保留', () => {
    const { e, s } = solve([
      'Mod resolution failed',
      'Immediate reason: [HARD_DEP accessorify 2.4.0-beta.5 {depends fzzy_config @ [*]}, HARD_DEP_NO_CANDIDATE fabric-language-kotlin 1.14.4+kotlin.2.5.0 {depends fabricloader @ [>=0.19.5]}, ROOT_FORCELOAD_SINGLE accessorify 2.4.0-beta.5]',
      'Incompatible mods found!',
      'Fix: add [], remove [], replace [[xaerominimap 26.6.0] -> add:xaerominimap 1 ([(-∞,∞)]), [fabricloader 0.19.3] -> add:fabricloader 0.20.1 ([[0.20.1,∞)]), [xaeroworldmap 1.47.0] -> add:xaeroworldmap 1.47.0 ([[1.47.0,1.47.0]])]',
      " - 将 模组 'Xaero's Minimap' (xaerominimap) 26.6.0 替换为与这一模组兼容的 任意版本：\n - openpartiesandclaims，0.25.8 版本",
      " - 模组 'Xaero Minimap' (xaerominimap) 26.6.0 与 模组 'Open Parties and Claims' (openpartiesandclaims) 的 0.32.4 以下任意版本 不兼容，但已经安装了的版本是 0.25.8！",
      " - 模组 'Xaero World Map' (xaeroworldmap) 1.47.0 与 模组 'Open Parties and Claims' (openpartiesandclaims) 的 0.32.4 以下任意版本 不兼容，但已经安装了的版本是 0.25.8！",
      " - 模组 'Hybrid Aquatic' (hybrid_aquatic) 1.7.5 需要 hapi 的 1.2.0 及以上版本，但没有安装它",
      " - 模组 'Statement Vanilla Compatibility' (statement_vanilla_compatibility) 1.0.0 需要 'Minecraft' (minecraft) 的 1.20.1 版本，但已经安装了的版本 26.3 不对！",
    ].join('\n'));
    expect(e.type).toBe('dep_version_mismatch');
    expect(s.steps.join(' ')).toContain('不再声明排除 Open Parties and Claims 0.25.8');
    expect(s.steps.join(' ')).toContain('放弃同版本重装 xaeroworldmap');
    expect(s.evidence).toContain('原样替换为 1.47.0');
    expect(s.steps.join(' ')).toContain('安装 hapi');
    expect(s.steps.join(' ')).not.toContain('fzzy_config 从');
    expect(s.steps.filter((x) => x.includes('xaerominimap') && x.includes('不再声明排除'))).toHaveLength(1);
    expect(s.steps.filter((x) => x.includes('xaeroworldmap') && x.includes('同版本'))).toHaveLength(1);
    expect(s.steps.join(' ')).not.toContain('解除 xaeroworldmap');
  });

  it('Cacio 初始化失败后的 rendererFuture NPE 明确为二次异常', () => {
    const { e, s } = solve(['FCL Version Code: 1322', 'Using jre25/bin/java', 'Java argument: -Dawt.toolkit=com.github.caciocavallosilano.cacio.ctc.CTCToolkit', 'Minecraft argument: --fml.mcVersion\nMinecraft argument: 26.4', 'ClassNotFoundException: sun.java2d.SurfaceManagerFactory', '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:52)', 'java.lang.reflect.InvocationTargetException', 'Caused by: java.lang.NullPointerException: Cannot invoke "java.util.concurrent.Future.get(long, java.util.concurrent.TimeUnit)" because "this.rendererFuture" is null', '\tat net.neoforged.fml.earlydisplay.DisplayWindow.shutdownAutomaticRenderer(DisplayWindow.java:520)', 'OpenJDK exited with code : 1'].join('\n'));
    expect(e.type).toBe('runtime_npe');
    expect(ENTITY_LABEL[e.type]).toBe('null-pointer-exception');
    expect(s.fault).toContain('首个 fatal 的根因尚未由日志确认');
    expect(s.steps.join(' ')).toContain('优先对照更新 FCL/Cacio');
    expect(s.steps.join(' ')).toContain('rendererFuture 状态');
    expect(s.steps.join(' ')).not.toContain('先修复 Cacio');
    expect(s.steps.join(' ')).not.toContain('模组和渲染器不是当前首查对象');
    expect(s.steps.join(' ')).not.toContain('移除模组');
  });

  it('第三十八批：最终自身缺类与 javafml 版本阻塞分别保留', () => {
    const { e, s } = solve([
      'Missing language javafml version [40,) wanted by AmbientSounds_FORGE_v5.3.9_mc1.18.2.jar, found 36.2',
      ' - customskinloader 14.19',
      'Launching target client',
      'OpenJDK exited with code : 1',
      'java.lang.NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1',
      '\tat customskinloader.fake.itf.IFakeIResourceManager.create(IFakeIResourceManager.java:1)',
      'Caused by: java.lang.ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V1',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(s.fault).toContain('IFakeIResourceManager$V1');
    expect(s.fault).toContain('customskinloader');
    expect(s.fault).toContain('jar');
    expect(s.steps.join(' ')).toContain('javafml 40');
    expect(s.steps.join(' ')).toContain('当前 36.2');
    expect(s.steps.join(' ')).not.toContain('日志没有指出其它前置缺失');
    expect(s.notes.join(' ')).toContain('不能只修其中一项');
  });

  it('第三十八批：C1 汇编器内部错误优先于资源解析警告', () => {
    const { e, s } = solve([
      'JsonSyntaxException: Unknown item minecraft:wither_skeleton_wall_skull',
      'Sound engine started',
      '# A fatal error has been detected',
      '# Internal Error (assembler_aarch64.hpp:267)',
      '# guarantee(chk == -1 || chk == 0) failed: Field too big for insn',
      '# Current thread ... C1 CompilerThread0',
      '# Current CompileTask:',
      '# C1: 1234% 4 ! 4 xaero.map.MapWriter::writeChunk @ 791',
      'hs_err_pid1.log',
    ].join('\n'));
    expect(e.type).toBe('native_crash');
    expect(e.jitCompiler).toBe('C1');
    expect(e.compileTask).toContain('xaero.map.MapWriter::writeChunk');
    expect(s.fault).toContain('C1');
    expect(s.evidence).toContain('assembler_aarch64.hpp:267');
    expect(s.steps.join(' ')).toContain('hs_err');
    expect(s.steps.join(' ')).not.toContain('降低内存');
  });

  for (const id of ['20270200', '20270202', '20270212']) {
    it(`第三十八批：${id} 启动后的 Realms 401 保留警告卡`, () => {
      const { e, s } = solve([
        'Sound engine started',
        'Time from main menu: 100 ms',
        'Failed to retrieve profile key pair',
        'MinecraftClientHttpException: Status: 401',
        'InvalidCredentialsException: Status: 401',
        'Disconnected from Realms',
      ].join('\n'));
      expect(e.type).toBe('auth_401');
      expect(e.warningOnly).toBe(true);
      expect(ENTITY_LABEL[e.type]).toBe('http-401');
      expect(s.notes.join(' ')).toContain('不能当成完全无故障');
      expect(s.steps.join(' ')).toContain('重新登录');
    });
  }

  it('第三十八批：带目录的 Mixin 配置与原版目标类准确归属', () => {
    const { e, s } = solve([
      'Loading Minecraft 26.4 with Fabric Loader 0.20.1',
      'Minecraft argument: --fml.mcVersion\nMinecraft argument: 26.4',
      'org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: @Shadow field GSON was not located in the target class net.minecraft.network.codec.ByteBufCodecs$37. No refMap loaded.',
      '[main/ERROR]: Mixin apply for mod nochatreports failed mixins/common/nochatreports.mixins.json:common.MixinJsonByteBufCodec from mod nochatreports -> net.minecraft.network.codec.ByteBufCodecs$37',
      '---- Minecraft Crash Report ----',
      'Description: Mixin apply failed',
      'org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: @Shadow field GSON was not located in the target class net.minecraft.network.codec.ByteBufCodecs$37. No refMap loaded.',
      '[main/ERROR]: Mixin apply for mod nochatreports failed mixins/common/nochatreports.mixins.json:common.MixinJsonByteBufCodec from mod nochatreports -> net.minecraft.network.codec.ByteBufCodecs$37',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('nochatreports');
    expect(e.mixinName).toBe('common.MixinJsonByteBufCodec');
    expect(e.mixinConfig).toBe('mixins/common/nochatreports.mixins.json');
    expect(e.mixinTargetVanilla).toBe(true);
    expect(s.fault).toContain('GSON');
    expect(s.steps.join(' ')).toContain('Minecraft 26.4');
    expect(JSON.stringify(s)).not.toContain('目标类所在模组版本');
  });

  it('第三十八批：libc JNI 符号错误压过 Could not initialize class 包装', () => {
    const { e, s } = solve([
      'Failed to create mod instance. ModID: rsls',
      'UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
      '\tat TRANSFORMER/rsls@1.0/org.lwjgl.system.Library.loadSystem(Library.java:1)',
      'Caused by: java.lang.NoClassDefFoundError: Could not initialize class org.lwjgl.system.Library',
      '---- Minecraft Crash Report ----',
      'Description: Mod initialization failed',
      'java.lang.NoClassDefFoundError: Could not initialize class org.lwjgl.system.Library',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.type).toBe('native_lib');
    expect(e.libMod).toBe('rsls');
    expect(e.libSymbol).toContain('ndlerror');
    expect(e.missingClass).toBeUndefined();
    expect(e.suspectPage).toBe('native-link-libc-so');
    expect(s.evidence).toContain('不是缺少名为 Could 的 API 类');
    expect(s.steps.join(' ')).not.toContain('NeoForge');
  });

  it('第三十八批：进世界后的数据解析与 401 同时保留', () => {
    const { e, s } = solve([
      'Sound engine started',
      'Preparing spawn area',
      "Couldn't parse element loot_tables:champions:champion_loot",
      "JsonSyntaxException: Unknown item 'example:broken'",
      'InvalidCredentialsException: Status: 401',
    ].join('\n'));
    expect(e.type).toBe('config_parse');
    expect(e.warningOnly).toBe(true);
    expect(e.resourceDataWarning).toBe(true);
    expect(e.suspectPage).toBe('data-parse-general');
    expect(s.notes.join(' ')).toContain('认证 HTTP 401');
    expect(s.notes.join(' ')).toContain('不能只当成普通版本检查 JSON');
    expect(s.notes.join(' ')).toContain('保留为警告');
  });

  it('第三十八批：DH 零字节提取缓存优先清理，资源损坏才重装', () => {
    const { e, s } = solve([
      '警告: Failed to open /natives/arm64-v8a/libzstd-jni_dh-1.6.0-1.so',
      'Distant Horizons critical setup error: [/data/data/com.tungsten.fcl/cache/extracted_library/libzstd-jni_dh-1.6.0-1.so: dlopen failed: file offset for the library "/data/data/com.tungsten.fcl/cache/extracted_library/libzstd-jni_dh-1.6.0-1.so" >= file size: 0 >= 0].',
      'java.lang.UnsatisfiedLinkError: /data/data/com.tungsten.fcl/cache/extracted_library/libzstd-jni_dh-1.6.0-1.so: dlopen failed: file offset for the library "/data/data/com.tungsten.fcl/cache/extracted_library/libzstd-jni_dh-1.6.0-1.so" >= file size: 0 >= 0',
      '\tat knot//com.seibel.distanthorizons.core.Initializer.preConfigInit(Initializer.java:85)',
      '---- Minecraft Crash Report ----',
      'Description: Distant Horizons critical setup error',
      'java.lang.UnsatisfiedLinkError: /data/data/com.tungsten.fcl/cache/extracted_library/libzstd-jni_dh-1.6.0-1.so: dlopen failed: file offset for the library "/data/data/com.tungsten.fcl/cache/extracted_library/libzstd-jni_dh-1.6.0-1.so" >= file size: 0 >= 0',
    ].join('\n'));
    expect(e.type).toBe('native_lib');
    expect(e.libZeroSize).toBe(true);
    expect(e.libMod).toBe('distanthorizons');
    expect(s.fault).toContain('0 字节');
    expect(s.steps.join(' ')).toContain('/cache/extracted_library/');
    expect(s.steps.join(' ')).toContain('/natives/arm64-v8a/');
    expect(s.steps.join(' ')).toContain('只有 jar 内资源也缺失或损坏时才需重装模组');
    expect(s.notes.join(' ')).toContain('不是设备架构不匹配');
  });

  it('第三十八批：真实 Mixin 故障不被后续资源 JSON 警告覆盖', () => {
    const { e, s } = solve([
      'Sound engine started',
      'Mixin apply failed mixins.crossbows.json:MixinEntityLivingBase -> net.minecraft.entity.EntityLivingBase: InvalidMixinException @Shadow method func_184607_cu was not located in the target class',
      "JsonSyntaxException: Unknown item 'nb:nether_scrap'",
    ].join('\n'));
    expect(e.type).toBe('mixin');
    expect(e.warningOnly).not.toBe(true);
    expect(s.fault).toContain('Mixin');
  });

  it('第三十八批：模组初始化缺类不被后续 Realms 401 覆盖', () => {
    const { e, s } = solve([
      'Sound engine started',
      'java.lang.NoClassDefFoundError: de/maxhenkel/voicechat/api/internal/events/UpdateCameraPositionEvent',
      '\tat knot//com.moulberry.flashback.compat.simple_voice_chat.SimpleVoiceChatPlugin.registerEvents(SimpleVoiceChatPlugin.java:45)',
      'Caused by: java.lang.ClassNotFoundException: de.maxhenkel.voicechat.api.internal.events.UpdateCameraPositionEvent',
      'NotAuthorizedException: HTTP 401 Unauthorized',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.warningOnly).not.toBe(true);
    expect(s.evidence).toContain('UpdateCameraPositionEvent');
  });

  it('第三十九批：正常退出后的 401 仍保留为启动后警告', () => {
    const { e, s } = solve([
      'Sound engine started',
      'Loaded 2 advancements',
      'InvalidCredentialsException: Status: 401',
      'OpenJDK exited with code : 0',
    ].join('\n'));
    expect(e.type).toBe('auth_401');
    expect(e.warningOnly).toBe(true);
    expect(s.fault).toContain('401');
  });

  it('第三十九批：图形后端警告与好友认证失败并存时保留认证故障', () => {
    const { e, s } = solve([
      'Loaded 5 advancements',
      'Device [Adreno] does not support required features',
      'InvalidCredentialsException: Status: 401',
      'Friends service unauthorized (401) — Invalid token',
    ].join('\n'));
    expect(e.type).toBe('auth_401');
    expect(e.friendsUnauthorized).toBe(true);
    expect(s.fault).toContain('401');
  });

  it('第三十九批：已点名坏 jar 的 notes 不再说未点名', () => {
    const { e, s } = solve([
      'Error analyzing [/mods/example-broken.jar]: java.util.zip.ZipException: zip file is empty',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.type).toBe('zip_corrupt');
    expect(s.fault).toContain('example-broken.jar');
    expect(s.notes.join(' ')).toContain('已点名 example-broken.jar');
    expect(s.notes.join(' ')).not.toContain('未点名');
  });

  it('第三十九批：必需着色器加载失败不断言模组无责', () => {
    const { e, s } = solve([
      'Graphics Drivers: 1.0 (MobileGlues 2.0.1·Dev1)',
      'java.lang.RuntimeException: Failed to load required shader programs:',
      '  - minecraft:core/example',
      'OpenJDK exited with code : -1',
    ].join('\n'));
    expect(e.type).toBe('required_shaders');
    expect(s.fault).not.toContain('编不出来');
    expect(s.notes.join(' ')).toContain('不能据此绝对排除模组');
  });

  it('第三十九批：X11 证据区分外层栈顶与直接抛出点', () => {
    const { e, s } = solve([
      'java.lang.ExceptionInInitializerError: null',
      'Caused by: java.lang.UnsupportedOperationException: Not implemented',
      '\tat EnglishStateImpl.lambda$static$4(EnglishStateImpl.java:1)',
      '\tat org.lwjgl.glfw.GLFWNativeX11.glfwGetX11Window(GLFWNativeX11.java:1)',
      '\tat io.github.reserveword.imblocker.common.IMManager.<clinit>(IMManager.java:153)',
    ].join('\n'));
    expect(e.type).toBe('mobile_x11_api');
    expect(e.x11OuterStackTop).toBe('EnglishStateImpl');
    expect(s.evidence).toContain('外层栈顶为 EnglishStateImpl');
    expect(s.evidence).toContain('直接抛出点');
  });

  it('第三十九批：入口原生库格式错误压过早期 Mixin 故障', () => {
    const { e, s } = solve([
      'Mixin apply failed necronomicon.mixins.json:AnimatedItemNameMixin -> net.minecraft.item.ItemStack: Critical injection failure',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'client' due to errors, provided by 'veil'",
      'Caused by: java.lang.UnsatisfiedLinkError: /cache/imgui/libimgui-javaarm64.dylib: dlopen failed: "libimgui-javaarm64.dylib" has bad ELF magic: cffaedfe',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.type).toBe('native_lib');
    expect(e.libMod).toBe('veil');
    expect(s.fault).toContain('文件格式不兼容');
    expect(s.fault).not.toContain('Mixin');
  });

  it('第四十批：All The Leaks 配置 JSON 根节点错误保留具体调用帧', () => {
    const { e, s } = solve([
      '\t\tAll The Leaks 1.1.16+1.21.1-neoforge (alltheleaks)',
      'Caused by: com.google.gson.JsonSyntaxException: Expected a com.google.gson.JsonObject but was com.google.gson.JsonPrimitive; at path $',
      '\tat TRANSFORMER/alltheleaks@1.1.16+1.21.1-neoforge/dev.uncandango.alltheleaks.mixin.core.plugin.DebugThreadsStuck.isDebugEnabled(DebugThreadsStuck.java:50)',
      '\tat TRANSFORMER/alltheleaks@1.1.16+1.21.1-neoforge/dev.uncandango.alltheleaks.mixin.core.plugin.DebugThreadsStuck.<clinit>(DebugThreadsStuck.java:22)',
    ].join('\n'));
    expect(e.type).toBe('config_parse');
    expect(s.fault).toContain('All The Leaks');
    expect(s.evidence).toContain('JsonObject');
    expect(s.evidence).toContain('JsonPrimitive');
  });

  it('第四十批：启动器主类 mio.Wrapper 缺失不套用模组前置方案', () => {
    const { e, s } = solve([
      'classpath: plugins/MioLaunchWrapper.jar',
      'MainClass: mio.Wrapper',
      '错误: 找不到或无法加载主类 mio.Wrapper',
      '原因: java.lang.ClassNotFoundException: mio.Wrapper',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.type).toBe('launcher_wrapper');
    expect(s.steps.join(' ')).toContain('MioLaunchWrapper');
    expect(s.steps.join(' ')).not.toContain('前置模组');
  });

  it('第四十批：最终窗口尺寸越界压过早期 401', () => {
    const { e, s } = solve([
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.IllegalArgumentException: Window 8400x5520 size out of bounds (max. size: 8192)',
      '\tat knot//io.wispforest.owo.ui.renderstate.BlurQuadElementRenderState.initialize(BlurQuadElementRenderState.java:49)',
    ].join('\n'));
    expect(e.type).toBe('window_size_oob');
    expect(s.fault).toContain('8400x5520');
    expect(s.fault).toContain('8192');
  });

  it('第四十批：最终资源包缓存越界压过早期原生库错误', () => {
    const { e, s } = solve([
      'Caused by: java.lang.UnsatisfiedLinkError: /cache/imgui/libimgui.so: dlopen failed: library not found',
      '\t\tModernFix 5.28.9+mc1.20.1 (modernfix)',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'net.minecraft.ReportedException: Rendering overlay',
      'Caused by: java.lang.ArrayIndexOutOfBoundsException: Index 1 out of bounds for length 1',
      '\tat org.embeddedt.modernfix.resources.PackResourcesCacheEngine$Node.collectResources(PackResourcesCacheEngine.java:56) ~[modernfix-forge-5.28.9+mc1.20.1.jar%23180!/:5.28.9+mc1.20.1]',
      '\tat net.minecraftforge.resource.PathPackResources.handler$zil000$fastGetResources(PathPackResources.java:605) ~[forge-1.20.1-47.4.29-universal.jar%23197!/:?]',
      '\tat foundry.veil.impl.resource.VeilResourceManager.loadPack(VeilResourceManager.java:66) ~[Veil-forge-1.20.1-1.0.0.9.jar%23214!/:**.**.**.**]',
    ].join('\n'));
    expect(e.type).toBe('resource_pack_aioobe');
    expect(s.fault).toContain('ModernFix');
  });

  it('第四十批：连接重置后的正常 Stopping 收尾仍归网络断连', () => {
    const { e, s } = solve([
      '[Server thread]: Stopping server',
      'Client disconnected with reason: Internal Exception: java.net.SocketException: Connection reset',
      '[Render thread]: Stopping!',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n'));
    expect(e.type).toBe('net_timeout');
    expect(s.fault).toContain('Connection reset');
    expect(s.evidence).not.toContain('没有 Stopping');
  });

  it('第四十批：Byte Buddy 自附加失败展开到直接根因', () => {
    const { e, s } = solve([
      '\t\tPreloading Tricks 3.7.3 (preloading_tricks)',
      'Caused by: java.lang.ExceptionInInitializerError',
      'Caused by: java.lang.IllegalStateException: Could not self-attach to current VM using external process - set a property net.bytebuddy.agent.attacher.dump to dump the process output to a file at the specified location',
      '\tat knot//settingdust.preloading_tricks.fabric.PreloadingTricksLanguageAdapter.<clinit>(PreloadingTricksLanguageAdapter.java:26)',
    ].join('\n'));
    expect(e.type).toBe('jvm_instrument');
    expect(s.evidence).toContain('self-attach');
    expect(s.evidence).toContain('Preloading Tricks');
  });

  it('第四十批：依赖方案采用日志明确给出的 NeoForge 最低版本', () => {
    const { e, s } = solve([
      "Mod ID: 'neoforge', Requested by: 'mca_ev_compat', Expected range: '[**.**.**.**,)', Actual version: '**.**.**.**'",
      '[main/ERROR]: Mod mca_ev_compat requires neoforge 26.1.2.130 or above',
      'Currently, neoforge is 26.1.2.122',
    ].join('\n'));
    expect(e.type).toBe('version_mismatch');
    expect(s.steps.join(' ')).toContain('26.1.2.130');
    expect(s.steps.join(' ')).not.toContain('具体版本号被遮挡');
  });

  it('第四十批：Mixin 目标过早加载压过后续线程集合异常', () => {
    const { e, s } = solve([
      '[main/FATAL]: Mixin prepare failed preparing MixinAttackManager in truepower.mixins.json: MixinTargetAlreadyLoadedException Critical problem: truepower.mixins.json:MixinAttackManager target mods.flammpfeil.slashblade.util.AttackManager was loaded too early.',
      'Exception in thread "Thread-0" java.util.ConcurrentModificationException',
      '\tat MC-BOOTSTRAP/cpw.mods.modlauncher@10.0.9/cpw.mods.modlauncher.LaunchPluginHandler.computeLaunchPluginTransformerSet(LaunchPluginHandler.java:68)',
    ].join('\n'));
    expect(e.type).toBe('mixin_early_load');
    expect(s.fault).toContain('truepower');
    expect(s.evidence).toContain('次要异常');
    expect(detectLaunchState('[main/FATAL]: Mixin prepare failed preparing MixinAttackManager in truepower.mixins.json: MixinTargetAlreadyLoadedException')).toBe('failed');
    expect(detectOutcome('[main/FATAL]: Mixin prepare failed preparing MixinAttackManager in truepower.mixins.json: MixinTargetAlreadyLoadedException')).toBe('crashed');
  });

  it('第四十批：Mixin 兼容级别与模组游戏版本错配时优先换构建', () => {
    const { e, s } = solve([
      'Loading Minecraft 1.21.1 with Fabric Loader 0.19.3',
      '\t\tappleskin 3.0.10+mc26.3 (appleskin)',
      'Caused by: org.spongepowered.asm.launch.MixinInitialisationError: Error initialising mixin config appleskin.mixins.json',
      'Caused by: java.lang.IllegalArgumentException: The requested compatibility level JAVA_25 could not be set. Level is not supported by the active JRE or ASM version (Java 21.0, ASM 9.10.1 (ASM10_EXPERIMENTAL))',
    ].join('\n'));
    expect(e.type).toBe('mixin_compat_java');
    expect(e.modGameMismatch?.modGame).toBe('26.3');
    expect(e.suspectPage).toBe('illegalargumentexception');
    expect(s.steps.join(' ')).toContain('Minecraft 1.21.1');
    expect(s.steps.join(' ')).not.toContain('Java 25');
  });

  it('第四十批：Fabric 加载器与 Minecraft 版本冲突同时进入方案', () => {
    const { e, s } = solve([
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.2',
      " - 模组 'Fabric Language Kotlin' (fabric-language-kotlin) 1.14.2+kotlin.2.4.21 需要 模组 'Fabric Loader' (fabricloader) 的 0.19.5 及以上版本，但已经安装了的版本 0.19.2 不对！",
      " - 模组 'Litematica Printer' (litematica-printer) 1.3-beta.4 需要 'Minecraft' (minecraft) 的 1.18.2 版本，但已经安装了的版本 1.20.1 不对！",
    ].join('\n'));
    expect(e.type).toBe('loader_too_old');
    expect(e.suspectPage).toBe('fabric-incompatible');
    expect(s.steps.join(' ')).toContain('0.19.5');
    expect(s.steps.join(' ')).toContain('Litematica Printer');
    expect(s.steps.join(' ')).toContain('1.18.2');
  });

  it('第四十批：服务端 tick 异常压过后续渲染器强退现象', () => {
    const { e, s } = solve([
      'java.lang.UnsupportedOperationException',
      '---- Minecraft Crash Report ----',
      'Description: Exception in server tick loop',
      'java.lang.UnsupportedOperationException: null',
      '\tat me.jellysquid.mods.lithium.common.util.collections.BlockEntityList.get(BlockEntityList.java:264)',
      '\tat nonamecrackers2.witherstormmod.common.event.FormidibombContainerUpdater.onWorldTick(FormidibombContainerUpdater.java:23)',
      'FORTIFY: pthread_mutex_lock called on a destroyed mutex (0x6f0b12f190)',
      'OpenJDK exited with code : 6',
    ].join('\n'));
    expect(e.type).toBe('server_tick_uoe');
    expect(s.fault).toContain('FormidibombContainerUpdater');
    expect(s.fault).not.toContain('退出码 6');
  });

  it('第四十批：Fabric 日志的 JNI 缺符号不假设 NeoForge 串装', () => {
    const { e, s } = solve([
      'Loading Minecraft 1.21.11 with Fabric Loader 0.19.5',
      'Caused by: java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
      '\tat knot//com.ishland.fabric.rsls.RSLSInjectorLWJGL.<clinit>(RSLSInjectorLWJGL.java:63)',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'client' due to errors, provided by 'rsls'",
      'Caused by: java.lang.ExceptionInInitializerError',
      'Caused by: java.lang.NoClassDefFoundError: Could not initialize class com.ishland.fabric.rsls.RSLSInjectorLWJGL',
    ].join('\n'));
    expect(e.type).toBe('native_lib');
    expect(e.libMod).toBe('rsls');
    expect(s.fault).toContain('JNI 符号');
    expect(s.steps.join(' ')).not.toContain('NeoForge');
  });

  it('第三十九批：FML 模块启动失败不是未知状态', () => {
    expect(detectLaunchState('[main/ERROR]: Failed to start FML: java.lang.module.ResolutionException')).toBe('failed');
  });

  it('第三十九批：把 instance.cfg 当 -jar 目标使用启动目标页', () => {
    const { e, s } = solve([
      'Jar Executor argument: /cache/fclauncher/instance.cfg',
      'OpenJDK exited with code : 1',
      'Error: Invalid or corrupt jarfile /cache/fclauncher/instance.cfg',
    ].join('\n'));
    expect(e.type).toBe('zip_corrupt');
    expect(e.suspectPage).toBe('launcher-game-not-found');
    expect(s.fault).toContain('instance.cfg');
  });

  it('第三十九批：MISSING 不证明本体版本已经安装但不匹配', () => {
    const { e, s } = solve([
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'minecraft', Requested by: 'example', Expected range: '[1.21.1,1.21.1]', Actual version: '[MISSING]'",
      "Mod ID: 'neoforge', Requested by: 'example', Expected range: '[21.1.228,)', Actual version: '[MISSING]'",
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(s.notes.join(' ')).toContain('不能断言已经装着');
    expect(s.evidence).not.toContain('实例里装着');
  });

  it('第四十一批：最终 ClassFormatError 压过 JVM 与 Log4j 噪声', () => {
    const { e, s } = solve([
      'java.lang.ClassCastException: class org.apache.logging.log4j.core.lookup.DateLookup',
      '---- Minecraft Crash Report ----',
      'Description: Bootstrap',
      'java.lang.RuntimeException: java.lang.ClassFormatError: Duplicate method name "putBulkData" with signature "(Lcom/mojang/blaze3d/vertex/PoseStack$Pose;)V" in class file com/mojang/blaze3d/vertex/VertexConsumer',
      '\tat SECURE-BOOTSTRAP/optifine@1.21.11_HD_U_J8_pre1/optifine.OptiFineTransformer.<init>(OptiFineTransformer.java:81)',
    ].join('\n'));
    expect(e.type).toBe('class_format_error');
    expect(s.evidence).toContain('putBulkData');
    expect(s.steps.join(' ')).toContain('OptiFine');
  });

  it('第四十一批：模组自身顶点着色器初始化失败保留调用类', () => {
    const { e, s } = solve([
      '\t\tModern-Warfare-Cubed-0.2-Dev-8 | mwc | 0.2-Dev-8 | FORGE',
      '---- Minecraft Crash Report ----',
      'Description: Rendering world',
      'java.lang.ExceptionInInitializerError: null',
      'Caused by: java.lang.RuntimeException: Error creating vertex shader: mwc:shaders/shells',
      '\tat com.paneedah.weaponlib.shader.ShaderLoader.loadShader(ShaderLoader.java:44)',
    ].join('\n'));
    expect(e.type).toBe('mod_shader_init');
    expect(s.fault).toContain('mwc');
    expect(s.evidence).toContain('ShaderLoader.loadShader');
  });

  it('第四十一批：Mio 的 LaunchWrapper 依赖缺失不归因客户端 jar', () => {
    const { e, s } = solve([
      'java.lang.ClassNotFoundException: net.minecraft.launchwrapper.Launch',
      '\tat mio.Wrapper.main(Wrapper.java:12)',
    ].join('\n'));
    expect(e.type).toBe('launcher_dependency_missing');
    expect(s.notes.join(' ')).toContain('不能仅凭');
    expect(detectOutcome('java.lang.ClassNotFoundException: net.minecraft.launchwrapper.Launch\n\tat mio.Wrapper.main(Wrapper.java:12)')).toBe('unknown');
  });

  it('第四十一批：Realms 500 超时不是 401', () => {
    const { e, s } = solve([
      '[Render thread/INFO]: Created: 1024x1024x0 minecraft:textures/atlas/gui.png-atlas',
      "[Download-1/ERROR]: Failed to fetch Realms feature flags",
      "net.minecraft.client.realms.exception.RealmsServiceException: Realms service error (500) with message '无法连接至Realm：Connect timed out'",
    ].join('\n'));
    expect(e.type).toBe('net_timeout');
    expect(e.warningOnly).toBe(true);
    expect(s.fault).toContain('超时');
    expect(s.fault).not.toContain('401');
  });

  it('第四十一批：最终 FWA 缺类压过早期 Realms 401', () => {
    const { e, s } = solve([
      '[Download-1/INFO]: Could not authorize you against Realms server: javax.ws.rs.NotAuthorizedException: HTTP 401 Unauthorized',
      '[Render thread/ERROR]: Minecraft has crashed!',
      'net.fabricmc.loader.impl.FormattedException: java.lang.NoClassDefFoundError: dev/tr7zw/entityculling/versionless/api/EntityCullingAPIVersionless',
      'Caused by: java.lang.NoClassDefFoundError: dev/tr7zw/entityculling/versionless/api/EntityCullingAPIVersionless',
      '\tat knot//fr.madu59.fwa.compat.entityculling.EntityCullingCompat.init(EntityCullingCompat.java:15)',
      '\t\tfwa 1.3.12 (fwa)',
      '\t\tentityculling 1.11.1 (entityculling)',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerMod).toBe('fwa');
    expect(e.warningOnly).toBeUndefined();
    expect(s.fault).toContain('fwa');
  });

  it('第四十一批：渲染插件未注册不断言 Iris 版本或加载顺序根因', () => {
    const { s } = solve([
      'java.lang.UnsupportedOperationException: Attempted to retrieve active rendering plug-in before one was registered.',
      '\tat knot//net.minecraft.client.renderer.feature.BlockFeatureRenderer.handler$zoc000$fabric-renderer-api-v1$beforeInitBlockRenderer(BlockFeatureRenderer.java:605)',
      '\tat knot//net.minecraft.client.renderer.GameRenderer.redirect$bfa000$iris$disableVanillaHandRendering(GameRenderer.java:2506)',
    ].join('\n'));
    expect(s.fault).not.toContain('版本/加载顺序');
    expect(s.notes.join(' ')).toContain('没有证明');
  });

  it('第四十一批：access 包段不冒充 EntityCulling API 提供方', () => {
    const { e, s } = solve([
      'Found mod file entityculling-forge-1.12.2-mc1.20.1.jar of type MOD',
      'Found mod file fabric-transitive-access-wideners-v1-4.3.2.jar of type MOD',
      'org.spongepowered.asm.mixin.throwables.ClassMetadataNotFoundException: dev.tr7zw.entityculling.versionless.access.Cullable',
      '\tat TRANSFORMER/changed@0.15.7/net.ltxprogramer.changed.client.ChangedShaders.<clinit>(ChangedShaders.java:180)',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.metaMissingMod).toBe('entityculling');
    expect(s.steps.join(' ')).not.toContain('已装 access');
    expect(s.evidence).not.toContain('fabric-transitive-access-wideners');
  });

  it('第四十一批：带 FCL 前缀的后台 OOM 识别真实贴图调用方且不断言进程崩溃', () => {
    const log = [
      '[18:48:51] [Vettura vehicle mipmaps/INFO]: [java.lang.ThreadGroup:uncaughtException:1077]: java.lang.OutOfMemoryError',
      '[18:48:51] [Vettura vehicle mipmaps/INFO]: [java.lang.ThreadGroup:uncaughtException:1077]: \tat MC-BOOTSTRAP/org.lwjgl@3.3.1/org.lwjgl.system.MemoryUtil.memRealloc(MemoryUtil.java:529)',
      '[18:48:51] [Vettura vehicle mipmaps/INFO]: [java.lang.ThreadGroup:uncaughtException:1077]: \tat TRANSFORMER/vettura@1.2.6/com.antaurora.vettura.client.render.VehicleTexture.decode(VehicleTexture.java:179)',
    ].join('\n');
    const { e, s } = solve(log);
    expect(e.oomCaller).toBe('com.antaurora.vettura.client.render.VehicleTexture');
    expect(e.oomMod).toBe('vettura');
    expect(detectOutcome(log)).toBe('unknown');
    expect(s.fault).toContain('vettura');
    expect(s.fault).toContain('未记录最终进程状态');
  });

  it('第四十一批：未绑定结构注册表压过早期资源 JSON 警告', () => {
    const { e, s } = solve([
      'com.google.gson.JsonSyntaxException: Missing vector, expected to find a JsonArray',
      '---- Minecraft Crash Report ----',
      'java.lang.IllegalStateException: Unbound values in registry ResourceKey[minecraft:root / minecraft:worldgen/structure]: [guzhenren:temple_a, guzhenren:temple_b]',
      '\tat net.minecraft.core.MappedRegistry.freeze(MappedRegistry.java:360)',
      'Failed to load registries',
    ].join('\n'));
    expect(e.type).toBe('registry_unbound_structure');
    expect(e.regMod).toBe('guzhenren');
    expect(s.fault).toContain('结构注册表加载失败');
    expect(s.notes.join(' ')).toContain('不能预设为结构或生物群系');
  });

  it('第四十一批：最终 Argument modifier 注入回调压过早期 LivingEntity 回调', () => {
    const { e, s } = solve([
      '[main/FATAL]: A mod crashed on startup!',
      'Critical injection failure: Callback method sa_combat$scopedTacticalCrossbow(Lnet/minecraft/world/entity/LivingEntity;)V in sona.mixins.json:sa_combat.ScopedTacticalCrossbowMixin failed injection check',
      '---- Minecraft Crash Report ----',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Argument modifier method sona$useCamouflageRenderType(Lnet/minecraft/client/renderer/RenderType;)Lnet/minecraft/client/renderer/RenderType; in sona.mixins.json:tacz.TACZGunItemRendererWrapperMixin failed injection check, (0/1) succeeded. Scanned 1 target(s). Using refmap sona.refmap.json',
    ].join('\n'));
    expect(e.mixinCallback).toBe('sona$useCamouflageRenderType');
    expect(e.mixinName).toBe('tacz.TACZGunItemRendererWrapperMixin');
    expect(s.evidence).toContain('sona$useCamouflageRenderType');
  });

  it('第四十一批：缺少 @Mixin 注解使用目标缺失页且不虚构注入目标', () => {
    const { e, s } = solve([
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [demo.mixins.json:DemoMixin from mod demo] from phase [DEFAULT] in config [demo.mixins.json] FAILED during PREPARE',
      "Caused by: org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: The mixin 'demo.MixinDemo' is missing an @Mixin annotation",
    ].join('\n'));
    expect(e.type).toBe('mixin_annotation_missing');
    expect(e.suspectPage).toBe('mixin-class-target-missing');
    expect(e.targetClass).toBeUndefined();
    expect(s.fault).toContain('@Mixin');
  });
});

describe('第四十二批真实日志定向回归', () => {
  const solve = (log, page = '') => {
    const e = extractEntities(log);
    const top = page || e.suspectPage || ENTITY_LABEL[e.type] || 'unknown';
    return { e, s: buildSolution({ id: top, title: top }, e) };
  };

  it('shader 注册回调失败不属于 GLSL 编译失败', () => {
    const { e, s } = solve([
      'Invalid shaders/core/rendertype_cloak.json: The call m_166612_ is not cancellable.',
      'dispatch for modid chamelemobs',
      '---- Minecraft Crash Report ----',
      'java.util.concurrent.CancellationException',
    ].join('\n'));
    expect(e.type).toBe('shader_registration_mixin');
    expect(e.modId).toBe('chamelemobs');
    expect(s.fault).toContain('注册');
    expect(s.fault).not.toContain('GLSL 编译失败');
  });

  it('最终原生库加载失败压过早期被跳过的 Fabric jar', () => {
    const { e, s } = solve([
      'Skipping jar dannys-aot-2.6.0.jar because it is for Fabric',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = dlopen failed: library "libc.so.6" not found)',
      '\tat TRANSFORMER/voxy@0.4.3-beta.1/me.cortex.voxy.common.util.ThreadUtils.<clinit>(ThreadUtils.java:30)',
    ].join('\n'));
    expect(e.type).toBe('native_lib');
    expect(e.suspectPage).toBeUndefined();
    expect(s.fault).toContain('libc.so.6');
    expect(s.evidence).toContain('dlopen failed');
  });

  it('最终 IllegalAccessError 按真实调用方与 API 提供方归属，不套用 NPE 页面', () => {
    const { e, s } = solve([
      '[IO-Worker-1/WARN]: Could not authorize you against Realms server: HTTP 401 Unauthorized',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      "java.lang.IllegalAccessError: class net.beryl.render.shader.ComputePipeline tried to access method 'long net.vulkanmod.vulkan.shader.Pipeline.createShaderModule(java.nio.ByteBuffer)' (net.beryl.render.shader.ComputePipeline and net.vulkanmod.vulkan.shader.Pipeline are in unnamed module of loader 'knot')",
      '\tat knot//net.beryl.render.shader.ComputePipeline.<init>(ComputePipeline.java:35)',
    ].join('\n'));
    expect(e.type).toBe('illegal_access');
    expect(e.suspectPage).toBe('illegalaccesserror');
    expect(e.modId).toBe('beryl');
    expect(e.illegalAccessOther).toBe('vulkanmod');
    expect(s.evidence).toContain('createShaderModule(java.nio.ByteBuffer)');
    expect(s.steps.join(' ')).toContain('beryl');
  });

  it('继续运行后的可选原生警告与已捕获插件错误保留 warning 方案', () => {
    const optional = extractEntities([
      '[modloading-worker/ERROR]: Failed to set ALSOFT_CONF, sound limit may not increase',
      'java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n'));
    expect(optional.warningOnly).toBe(true);
    const caught = extractEntities([
      '[Render thread/INFO]: Loaded 10 advancements',
      '[Render thread/ERROR]: Caught an error from mod plugin: class demo.Plugin demo:jei_plugin',
      "java.lang.NoSuchMethodError: 'void demo.Api.check(java.lang.Object)'",
      '[Render thread/INFO]: Saving and pausing game...',
    ].join('\n'));
    expect(caught.warningOnly).toBe(true);
    expect(caught.suspectPage).toBe('nosuchmethoderror');
  });

  it('崩溃报告 Recovery reason 中的旧原生失败不覆盖最终 NPE', () => {
    const { e } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: player is null',
      '\tat net.minecraft.client.Minecraft.tick(Minecraft.java:1957)',
      '-- Head --',
      'Recovery reason: java.lang.UnsatisfiedLinkError: Can\'t load library: /mods/mcef/libjcef.dylib',
      '\tat TRANSFORMER/mcef@2.1.6/org.cef.CefApp.startup(CefApp.java:449)',
    ].join('\n'));
    expect(e.type).toBe('runtime_npe');
    expect(ENTITY_LABEL[e.type]).toBe('null-pointer-exception');
  });

  it('Fabric 入口引用外部模组命名空间且提供方缺失时按 missing_dep 归属', () => {
    const { e, s } = solve([
      '---- Minecraft Crash Report ----',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'create_questing' at 'elocindev.create_questing.fabric.CreateQuesting'!",
      '\tat net.fabricmc.loader.impl.FabricLoaderImpl.invokeEntrypoints(FabricLoaderImpl.java:411)',
      'Caused by: java.lang.NoClassDefFoundError: dev/ftb/mods/ftblibrary/ui/Theme',
      '\tat knot//elocindev.create_questing.fabric.CreateQuesting.onInitialize(CreateQuesting.java:29)',
      'Fabric Mods:',
      '  create_questing: Create Questing 1.21.1',
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('ftblibrary');
    expect(e.suspectPage).toBe('noclassdeffounderror');
    expect(s.evidence).toContain('ftblibrary');
  });

  it('最终 libc JNI 缺符号使用 libc 专属页面', () => {
    const { e } = solve([
      '---- Minecraft Crash Report ----',
      'java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
      '\tat TRANSFORMER/voxy@0.4.3/me.cortex.voxy.common.util.ThreadUtils.<clinit>(ThreadUtils.java:30)',
    ].join('\n'));
    expect(e.type).toBe('native_lib');
    expect(e.suspectPage).toBe('native-link-libc-so');
  });

  it('入口缺类保留日志中的真实异常类型，不按包名伪造 NoClassDefFoundError', () => {
    const { e } = solve([
      '---- Minecraft Crash Report ----',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'smfsgs' at 'com.dls.smfsgs.SmfsGs'!",
      '\tat net.fabricmc.loader.impl.FabricLoaderImpl.invokeEntrypoints(FabricLoaderImpl.java:411)',
      'Caused by: java.lang.ClassNotFoundException: com.xie.smfs.manager.GhostDomainManager$GhostDomainExtension',
      '\tat net.fabricmc.loader.impl.FabricLoaderImpl.invokeEntrypoints(FabricLoaderImpl.java:411)',
      'Fabric Mods:',
      '  smfs: 我是丧尸 1.21.1',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingClassError).toBe('ClassNotFoundException');
    expect(e.suspectPage).toBe('classnotfoundexception');
  });

  it('JavaFX 入口缺类保留专用入口页，不当作普通模组前置', () => {
    const { e } = solve([
      '---- Minecraft Crash Report ----',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'javafx_test' at 'example.JavaFxMod'!",
      '\tat net.fabricmc.loader.impl.FabricLoaderImpl.invokeEntrypoints(FabricLoaderImpl.java:411)',
      'Caused by: java.lang.NoClassDefFoundError: javafx/application/Application',
      '\tat knot//example.JavaFxMod.onInitialize(JavaFxMod.java:9)',
    ].join('\n'));
    expect(e.type).toBe('fabric_entrypoint');
    expect(e.depId).toBeUndefined();
    expect(ENTITY_LABEL[e.type]).toBe('fabric-entrypoint');
  });

  it('CompletionException 包装的必需 shader 明确缺后端能力时使用能力页', () => {
    const { e } = solve([
      '[Render thread/INFO]: Reloading ResourceManager: vanilla',
      "[Render thread/ERROR]: Couldn't compile fragment shader for pipeline (minecraft:core/terrain): S0015",
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.util.concurrent.CompletionException: java.lang.RuntimeException: Failed to load required shader programs',
      'Caused by: java.lang.RuntimeException: Failed to load required shader programs:',
      '  minecraft:core/terrain',
      '-- Head --',
      'Backend failure message: Device missing capabilities',
      'Backend failure reason: vulkan_missing_extension',
    ].join('\n'));
    expect(e.type).toBe('required_shaders');
    expect(e.suspectPage).toBe('required-shader-backend-capability');
  });

  it('早期已恢复的 shader 编译错误不能给最终 reload 定编译页', () => {
    const { e } = solve([
      '[Render thread/INFO]: Reloading ResourceManager: early',
      "[Render thread/ERROR]: Couldn't compile fragment shader for pipeline (minecraft:core/terrain): old S0015",
      '[Render thread/INFO]: Resource pack reloaded',
      '[Render thread/INFO]: Reloading ResourceManager: final',
      'java.lang.RuntimeException: Failed to load required shader programs:',
      '  minecraft:core/terrain',
    ].join('\n'));
    expect(e.type).toBe('required_shaders');
    expect(e.shaderCompileCount).toBe(0);
    expect(e.suspectPage).toBe('runtimeexception');
  });

  it('lifecycle 捕获后继续运行的 ALSOFT_CONF 原生错误保留 warning', () => {
    const e = extractEntities([
      '[modloading-worker/ERROR]: Failed to set ALSOFT_CONF, sound limit may not increase',
      'java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
      '[Forge/ERROR]: Failed to complete lifecycle event MOD_LIFECYCLE',
      '[Forge/ERROR]: Cowardly refusing to send event demo to a broken mod state',
    ].join('\n'));
    expect(e.warningOnly).toBe(true);
  });

  it('最终附件不完整帧缓冲压过早期配置错误', () => {
    const { e, s } = solve([
      'Failed loading config file config/demo.toml of type SERVER for modid demo',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.RuntimeException: GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT',
      '\tat net.minecraft.client.Minecraft.run(Minecraft.java:100)',
    ].join('\n'));
    expect(e.type).toBe('gl_framebuffer_attachment');
    expect(e.suspectPage).toBe('gl-framebuffer-incomplete-attachment');
    expect(s.fault).toContain('帧缓冲');
  });

  it('最终必需 shader 失败压过早期 Cacio 缺类', () => {
    const { e, s } = solve([
      'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
      '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:52)',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.RuntimeException: Failed to load required shader programs:',
      '  minecraft:core/terrain: Error encountered when linking program containing VS minecraft:core/terrain',
      '\tat net.minecraft.client.renderer.ShaderManager.apply(ShaderManager.java:198)',
      'Backend failure message: Device missing capabilities: [required]',
    ].join('\n'));
    expect(e.type).toBe('required_shaders');
    expect(e.suspectPage).toBe('required-shader-backend-capability');
    expect(s.evidence).toContain('Device missing capabilities');
    expect(s.steps.join(' ')).not.toContain('更新 FCL');
  });

  it('原生致命错误不能被可选 appleskin 集成错误覆盖', () => {
    const { e, s } = solve([
      'java.lang.RuntimeException: cloth-config not loaded',
      '\tat knot//squeek.appleskin.gui.ModMenuIntegration.getModConfigScreenFactory(ModMenuIntegration.java:20)',
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# SIGSEGV (0xb) at pc=0x1234',
      '# Problematic frame:',
      '# C [libvulkan_freedreno.so+0x5f5a1c]',
    ].join('\n'));
    expect(e.type).toBe('native_crash');
    expect(s.fault).toContain('libvulkan_freedreno.so');
  });

  it('入口最终缺类按真实提供方和类名归属，不虚构 xie 前置', () => {
    const { e, s } = solve([
      ' - smfs 1.5.0',
      ' - smfs-gs 1.32',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'smfs-gs' at 'com.dls.smfsgs.SmfsGs'!",
      '\tat net.fabricmc.loader.impl.FabricLoaderImpl.invokeEntrypoints(FabricLoaderImpl.java:416)',
      'Caused by: java.lang.ClassNotFoundException: com.xie.smfs.manager.GhostDomainManager$GhostDomainExtension',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerMod).toBe('smfs-gs');
    expect(e.missingClass).toContain('GhostDomainManager');
    expect(e.depId).toBeUndefined();
    expect(s.steps.join(' ')).not.toContain('xie 的发布页');
  });

  it('CallbackInfo 签名证据保留完整 Expected 与 found', () => {
    const { e, s } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor on demo.mixins.json:DemoMixin from mod demo->@Inject::demo$cb(Lnet/minecraft/core/BlockPos;Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;)V! Expected (Lnet/minecraft/core/BlockPos;Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;)V but found (Lnet/minecraft/core/BlockPos;Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;)V',
    ].join('\n'));
    expect(e.type).toBe('mixin');
    expect(s.evidence).toContain('Expected (Lnet/minecraft/core/BlockPos;Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;)V');
    expect(s.evidence).toContain('found (Lnet/minecraft/core/BlockPos;Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;)V');
  });

  it('缺少正负号的 JVM 选项点名 DisableExplicitGC 而非判定 Java 损坏', () => {
    const { e, s } = solve([
      'Java argument: -XX:DisableExplicitGC',
      "Missing +/- setting for VM option 'DisableExplicitGC'",
      'Error: Could not create the Java Virtual Machine.',
    ].join('\n'));
    expect(e.type).toBe('jvm_option_invalid');
    expect(e.jvmOption).toBe('DisableExplicitGC');
    expect(s.evidence).toContain('DisableExplicitGC');
    expect(s.fault).not.toContain('Java 运行时损坏');
  });

  it('coremod 自身类缺失保留真实 MixinBooter 调用帧，不归属启动器', () => {
    const { e, s } = solve([
      'Caused by: java.lang.ClassNotFoundException: de.curlybracket.eyeofdragons.EyeOfDragonsPlugin',
      '\tat zone.rong.mixinbooter.service.ModDiscoverer.flushCrashes(ModDiscoverer.java:395) ~[!mixinbooter-12.6.jar:?]',
      '\tat zone.rong.mixinbooter.MixinBooterPlugin.injectData(MixinBooterPlugin.java:73) ~[!mixinbooter-12.6.jar:?]',
      '[main/ERROR]: Unable to launch',
      'java.lang.NullPointerException: null',
      '\tat zone.rong.mixinbooter.service.ModDiscoverer.flushCrashes(ModDiscoverer.java:395)',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerClass).toBe('zone.rong.mixinbooter.service.ModDiscoverer.flushCrashes');
    expect(e.missingCallerMod).toBe('mixinbooter');
    expect(s.evidence).toContain('de.curlybracket.eyeofdragons.EyeOfDragonsPlugin');
    expect(s.steps.join(' ')).not.toContain('NeoForge');
  });

  it('coremod 声明的类缺失归属自身 jar，不误判成 NoClassDefFoundError 或启动器故障', () => {
    const { e, s } = solve([
      'Found FMLCorePluginContainsFMLMod marker in eyeofdragons-0.0.2.jar.',
      'Coremod EyeOfDragonsPlugin: Unable to class load the plugin de.curlybracket.eyeofdragons.EyeOfDragonsPlugin',
      'java.lang.ClassNotFoundException: de.curlybracket.eyeofdragons.EyeOfDragonsPlugin',
      '\tat net.minecraftforge.fml.relauncher.CoreModManager.loadCoreMod(CoreModManager.java:527)',
      '\tat com.modrinth.theseus.MinecraftLaunch.relaunch(MinecraftLaunch.java:90)',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingClassError).toBe('ClassNotFoundException');
    expect(e.ownModIncomplete).toBe(true);
    expect(e.missingCallerJar).toBe('eyeofdragons-0.0.2.jar');
    expect(s.fault).toContain('eyeofdragons');
    expect(s.steps.join(' ')).not.toContain('重装启动器');
  });

  it('后台 OOM 没有最终退出证据时保持 unknown/unknown', () => {
    const log = [
      '[UniLib/ERROR]: java.lang.OutOfMemoryError: Java heap space',
      '\tat com.example.diet.common.data.DietSuite.load(DietSuite.java:20)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('oom');
    expect(detectOutcome(log)).toBe('unknown');
    expect(detectLaunchState(log)).toBe('unknown');
  });

  it('依赖提供方未安装时，入口内部缺类不改写成已安装自身 jar 缺类', () => {
    const { e } = solve([
      "Mod ID: 'ftblibrary', Requested by: 'ftbquests', Expected range: '[2001.4.0,)', Actual version: '[MISSING]'",
      '---- Minecraft Crash Report ----',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main', provided by 'ftbquests' at 'demo.QuestEntrypoint'!",
      'Caused by: java.lang.NoClassDefFoundError: dev.ftb.mods.ftblibrary.ui.Theme',
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('ftblibrary');
  });

  it('Fabric 入口内部失败保留入口实体，不按内部类名改页', () => {
    const { e } = solve([
      '---- Minecraft Crash Report ----',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main', provided by 'musichud' at 'demo.MusicEntrypoint'!",
      'Caused by: java.lang.NoClassDefFoundError: demo.TimeInterpolator',
    ].join('\n'));
    expect(e.type).toBe('fabric_entrypoint');
  });

  it('专用 MixinBooter 前置缺失不被通用自身 jar 归属覆盖', () => {
    const { e } = solve([
      'Found FMLCorePluginContainsFMLMod marker in example-1.0.jar.',
      'Caused by: java.lang.NoClassDefFoundError: zone/rong/mixinbooter/IEarlyMixinLoader',
      '\tat net.minecraftforge.fml.relauncher.CoreModManager.loadCoreMod(CoreModManager.java:10)',
    ].join('\n'));
    expect(e.type).toBe('missing_mixinbooter');
    expect(ENTITY_LABEL[e.type]).toBe('classnotfoundexception');
  });

  it('必需 shader 区分普通编译失败与直接后端能力缺失', () => {
    const ordinary = solve([
      '[Render thread/ERROR]: Couldn\'t compile fragment shader for pipeline (minecraft:core/terrain): undeclared variable',
      '---- Minecraft Crash Report ----',
      'Caused by: java.lang.RuntimeException: Failed to load required shader programs:',
      '  minecraft:core/terrain',
    ].join('\n'));
    expect(ordinary.e.suspectPage).toBe('shader-compile-failed');
    expect(ordinary.s.evidence).toContain('undeclared variable');
    const backend = solve([
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.RuntimeException: Failed to load required shader programs:',
      '  minecraft:core/terrain: Error encountered when linking program containing VS minecraft:core/terrain',
      'Backend failure message: Device missing capabilities: [required]',
    ].join('\n'));
    expect(backend.e.suspectPage).toBe('required-shader-backend-capability');
    expect(backend.s.evidence).toContain('Device missing capabilities');
  });

  it('Iris 附件组异常没有帧缓冲错误码时仍按参数异常展示', () => {
    const { e } = solve([
      'java.lang.IllegalArgumentException: no attachment group for hand_cutout',
      '\tat net.irisshaders.iris.pipeline.transform.TransformPatcher.apply(TransformPatcher.java:20)',
    ].join('\n'));
    expect(e.type).toBe('iris_attachment');
    expect(e.suspectPage).toBeUndefined();
  });

  it('最终 SDL 类缺失保留既有 LWJGL 分类，本地库失败才走 native 页', () => {
    const { e } = solve([
      'java.lang.NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform',
      '\tat org.lwjgl.sdl.SDLPlatform.<clinit>(SDLPlatform.java:20)',
    ].join('\n'));
    expect(e.type).toBe('old_lwjgl_sdl');
    expect(ENTITY_LABEL[e.type]).toBe('no-class-def-sdl-lwjgl');
  });

  it('多个必需 shader 清单块去重统计并允许空行', () => {
    const { e } = solve([
      '[Render thread/ERROR]: Failed to load required shader programs:',
      '  minecraft:core/terrain',
      '',
      '  minecraft:core/clouds',
      '[Render thread/ERROR]: Failed to load required shader programs:',
      '  minecraft:core/terrain',
      '  minecraft:core/entity',
    ].join('\n'));
    expect(e.type).toBe('required_shaders');
    expect(e.requiredPipelines).toEqual(['minecraft:core/terrain', 'minecraft:core/clouds', 'minecraft:core/entity']);
  });

  it('直接 GLSL 编译诊断使用编译页，不能只写泛泛管线缺失', () => {
    const e = extractEntities([
      'Loading Minecraft 26.3 with Fabric 0.20.1',
      "Couldn't compile vertex shader for pipeline (minecraft:core/gui): 0:1: P0007: Language version '330' unknown, this compiler only supports up to version '320 es'",
      'java.lang.IllegalStateException: Failed to find or load pipeline minecraft:pipeline/gui_default',
    ].join('\n'));
    const s = buildSolution({ id: 'shader-compile-failed', title: 'x' }, e);
    expect(e.suspectPage).toBe('shader-compile-failed');
    expect(s.evidence).toContain("Language version '330' unknown");
    expect(s.steps[0]).toContain('更新当前渲染器');
    expect(s.steps[0]).not.toContain('关闭光影');
  });

  it('SIGILL 使用非法指令页面，不被访问违例指纹覆盖', () => {
    const e = extractEntities([
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGILL (0x4) at pc=0x1234, pid=1, tid=2',
      '# Problematic frame:',
      '# j  java.lang.System.registerNatives()V+0 java.base',
    ].join('\n'));
    expect(e.type).toBe('native_crash');
    expect(e.suspectPage).toBe('hs-err-sigill');
    const s = buildSolution({ id: 'hs-err-sigill', title: 'x' }, e);
    expect(s.fault).toContain('SIGILL');
    expect(s.evidence).toContain('不是访问越界');
  });

  it('坏 jar 的 error reading 路径使用文件名，不误称 java -jar 目标错误', () => {
    const e = extractEntities([
      'Caused by: java.io.IOException: error reading /libraries/it/unimi/dsi/fastutil/8.5.18/fastutil-8.5.18.jar',
      'Caused by: java.util.zip.ZipException: zip END header not found',
    ].join('\n'));
    const s = buildSolution({ id: 'zip-end-header', title: 'x' }, e);
    expect(e.zipReadFailure).toBe(true);
    expect(s.fault).toContain('fastutil-8.5.18.jar');
    expect(s.steps.join(' ')).toContain('fastutil-8.5.18.jar');
    expect(s.steps.join(' ')).not.toContain('日志没打出');
    expect(s.steps.join(' ')).not.toContain('主 jar');
  });

  it('Maven 区间容忍脱敏产生的多余逗号并保留开区间边界', () => {
    expect(formatRange('[1.20-2.16.26,]')).toBe('大于等于 1.20-2.16.26');
    expect(formatRange('(,1.20-2.13.71]')).toBe('小于等于 1.20-2.13.71');
    expect(formatRange('[0.30.3,1.0)')).toBe('大于等于 0.30.3、小于 1.0');
    expect(formatRange('[**.**.**.**,)')).toBe('大于等于 日志里被遮挡的版本');
  });

  it('正常进世界后的资源包元数据警告保留 warning 方案', () => {
    const e = extractEntities([
      '[Render thread/INFO]: Time from main menu to in-game was 2 seconds',
      '[Render thread/WARN]: Error reading pack metadata, attempting fallback type',
      'com.google.gson.JsonParseException: Pack declares support for version newer than 64, but is missing mandatory fields min_format and max_format',
    ].join('\n'));
    expect(e.type).toBe('resource_pack_metadata');
    expect(e.warningOnly).toBe(true);
    const s = buildSolution({ id: 'resource-pack-metadata', title: 'x' }, e);
    expect(s.steps.length).toBeGreaterThan(0);
    expect(s.evidence).toContain('min_format');
  });

  it('正常启动后的配方 JSON 错误不会被后台认证或正常卡隐藏', () => {
    const e = extractEntities([
      '[Render thread/INFO]: Sound engine started',
      '[Render thread/INFO]: Time from main menu to in-game was 2 seconds',
      "[Render thread/ERROR]: Parsing error loading recipe example:broken",
      "com.google.gson.JsonSyntaxException: Unknown item 'example:missing'",
      '[Realms Notification Availability checker #1/INFO]: Could not authorize you against Realms server: Failed to parse into SignedJWT',
    ].join('\n'));
    expect(e.type).toBe('config_parse');
    expect(e.resourceDataWarning).toBe(true);
    expect(e.warningOnly).toBe(true);
    const s = buildSolution({ id: 'data-parse-general', title: 'x' }, e);
    expect(s.fault).toContain('example:broken');
    expect(s.notes.join(' ')).toContain('保留为警告');
  });

  it('最终崩溃报告中的 shader 链接错误压过早期认证和资源 JSON', () => {
    const e = extractEntities([
      '[Render thread/ERROR]: Parsing error loading recipe example:broken',
      "com.google.gson.JsonSyntaxException: Unknown item 'example:missing'",
      '[Realms Notification Availability checker #1/INFO]: Could not authorize you against Realms server: Failed to parse into SignedJWT',
      '---- Minecraft Crash Report ----',
      'Description: Rendering entity',
      'java.lang.ExceptionInInitializerError: null',
      'Caused by: java.lang.IllegalStateException: Link error: Error: shader version mismatch',
      '-- System Details --',
    ].join('\n'));
    expect(e.type).toBe('shader');
    expect(e.shaderLink).toContain('shader version mismatch');
    expect(e.warningOnly).not.toBe(true);
  });

  it('最终缺类崩溃不会被早期 Realms 令牌警告隐藏', () => {
    const e = extractEntities([
      '[Realms Notification Availability checker #1/INFO]: Could not authorize you against Realms server: java.lang.RuntimeException: Failed to parse into SignedJWT: x',
      '---- Minecraft Crash Report ----',
      'Description: mouseClicked event handler',
      'java.lang.NoClassDefFoundError: twilightforest/init/TFDimensionSettings',
      'Caused by: java.lang.ClassNotFoundException: twilightforest.init.TFDimensionSettings',
      '-- System Details --',
    ].join('\n'));
    expect(e.type).not.toBe('auth_warning');
    expect(e.type).toBe('missing_class');
    expect(e.missingClass).toBe('twilightforest.init.TFDimensionSettings');
  });

  it('模型缺失证据只引用日志实际给出的异常，不补造类名', () => {
    const e = extractEntities('[Worker/ERROR]: Exception baking example:item: org.embeddedt.modernfix.dynamicresources.ModelMissingException');
    const s = buildSolution({ id: 'modelblockdefinition-missingvariantexception', title: 'x' }, e);
    expect(s.evidence).toContain('ModelMissingException');
    expect(s.evidence).not.toContain('ModelBlockDefinition$MissingVariantException');
  });

  it('资源包元数据步骤不引用日志未出现的字段名', () => {
    const e = extractEntities('com.google.gson.JsonParseException: Pack declares support for version newer than 64, but is missing mandatory fields min_format and max_format');
    const s = buildSolution({ id: 'resource-pack-metadata', title: 'x' }, e);
    expect(s.steps.join(' ')).toContain('min_format');
    expect(s.steps.join(' ')).not.toContain('pack_format');
  });

  it('无异常栈的进程退出步骤不声称日志已经给出具体报告文件名', () => {
    const e = extractEntities('# Process exited with status: exit code: 1');
    const s = buildSolution({ id: 'process-exit', title: 'x' }, e);
    expect(s.steps.join(' ')).not.toContain('latest.log');
    expect(s.steps.join(' ')).not.toContain('crash-reports');
  });

  it('ClassCast 的公共库与 JDK 调用帧不会被当成模组归属', () => {
    const e = extractEntities([
      '---- Minecraft Crash Report ----',
      'Description: Rendering entity',
      'java.lang.ClassCastException: class java.util.ArrayList cannot be cast to class org.objectweb.asm.tree.AnnotationNode',
      '\tat java.util.ArrayList.forEach(ArrayList.java:1)',
      '-- System Details --',
    ].join('\n'));
    expect(e.type).toBe('class_cast');
    expect(e.castMod).toBeUndefined();
    expect(e.castFrame).toBe('java.util.ArrayList.forEach');
  });

  it('JVM 清单失败压过早期缺类，且不虚构 Forge 版本', () => {
    const e = extractEntities([
      '[main/WARN]: Error loading class: example.OptionalTarget (java.lang.ClassNotFoundException: example.OptionalTarget)',
      'no main manifest attribute, in /instance/plugin-paper-2.2.1.jar',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    expect(e.type).toBe('bad_main_class');
    expect(e.suspectPage).toBe('launcher-invalid-executable-jar');
    const s = buildSolution({ id: e.suspectPage, title: 'x' }, e);
    expect(s.steps.join(' ')).not.toContain('1.12.2');
    expect(s.evidence).toContain('plugin-paper-2.2.1.jar');
  });

  it('后端能力不足仍保留同次重载的 GLSL 诊断', () => {
    const e = extractEntities([
      "Couldn't compile fragment shader for pipeline (minecraft:core/terrain): 0:209: S0015: invalid array index.",
      'Caused by: java.lang.RuntimeException: Failed to load required shader programs:',
      ' - minecraft:pipeline/terrain',
      'Backend failure message: Device missing capabilities',
    ].join('\n'));
    const s = buildSolution({ id: 'required-shader-backend-capability', title: 'x' }, e);
    expect(s.evidence).toContain('S0015');
    expect(s.evidence).toContain('minecraft:pipeline/terrain');
  });

  it('正常游玩的 dex 添加失败保留具体功能警告方案', () => {
    const e = extractEntities([
      'logged in with entity id: 1',
      '[Render thread/ERROR]: Unable to apply dex addition cobblemon:mega_z as the sub-dex cobblemon:mega_z does not exist',
    ].join('\n'));
    const s = buildSolution({ id: 'data-parse-general', title: 'x' }, e);
    expect(e.warningOnly).toBe(true);
    expect(s.evidence).toContain('cobblemon:mega_z');
    expect(s.steps.join(' ')).toContain('sub-dex');
  });

  it('窗口上下文方案只引用日志真实存在的调用帧', () => {
    const e = extractEntities([
      'GLFW: Failed to create window context!',
      'java.lang.IllegalArgumentException: No window pointer found: 0',
      '\tat org.lwjgl.glfw.GLFW.glfwGetFramebufferSize(GLFW.java:1578)',
    ].join('\n'));
    const s = buildSolution({ id: 'opengl-glfw', title: 'x' }, e);
    expect(s.evidence).toContain('glfwGetFramebufferSize');
    expect(s.evidence).not.toContain('WindowProvider');
  });

  it('任务执行器捕获异常并正常停止时不是进程崩溃', () => {
    const log = [
      'logged in with entity id: 1',
      'Sound engine started',
      '[Render thread/ERROR]: Failed to process task example.Task@1',
      'java.util.NoSuchElementException: No value present',
      '[Server thread/INFO]: Stopping server',
      '[Render thread/INFO]: Stopping!',
    ].join('\n');
    expect(detectOutcome(log)).toBe('launched');
  });

  it('原生音频帧优先建议检查 OpenAL 与音频驱动', () => {
    const e = extractEntities([
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x1234, pid=1, tid=2',
      '# Problematic frame:',
      '# C  [libopenal.so+0x1234]',
    ].join('\n'));
    const s = buildSolution({ id: 'sigsegv-sigabrt', title: 'x' }, e);
    expect(s.steps[0]).toContain('OpenAL');
    expect(s.steps[0]).not.toContain('光影');
  });

  it('Recovery reason 附录中的旧 shader 清单不覆盖最终 ModernUI 资源缺失', () => {
    const e = extractEntities([
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      "Couldn't preload shader modernui:shaders/core/rendertype_modern_text.vsh",
      'java.io.FileNotFoundException: modernui:shaders/core/rendertype_modern_text.vsh',
      'java.lang.IllegalStateException: Failed to find or load pipeline modernui:pipeline/modern_text_gui_normal',
      'Recovery reason: java.lang.RuntimeException: Failed to load required shader programs:',
      '  minecraft:pipeline/old_terrain',
      '-- System Details --',
    ].join('\n'));
    expect(e.type).toBe('required_shaders');
    expect(e.shaderResourceMissing).toBe('modernui:shaders/core/rendertype_modern_text.vsh');
    expect(e.requiredPipelines).toEqual([]);
    const s = buildSolution({ id: 'runtimeexception', title: 'x' }, e);
    expect(s.evidence).toContain('rendertype_modern_text.vsh');
    expect(s.evidence).not.toContain('old_terrain');
  });

  it('rt.jar 初始化失败引用原始错误，不虚构 java.lang.Object 缺失', () => {
    const e = extractEntities([
      'Error occurred during initialization of VM',
      'java/lang/ClassNotFoundException: error in opening JAR file /runtime/jre8/lib/rt.jar',
      'OpenJDK exited with code : 1',
    ].join('\n'));
    const s = buildSolution({ id: 'java-runtime-broken', title: 'x' }, e);
    expect(e.type).toBe('jvm_broken');
    expect(s.evidence).toContain('rt.jar');
    expect(s.evidence).not.toContain('java.lang.Object');
    expect(s.fault).not.toContain('Java 运行时损坏');
  });

  it('EGL 后端创建失败只引用日志实际异常，不补造 IllegalArgumentException 包装', () => {
    const e = extractEntities([
      '[Render thread/ERROR]: Failed to create backend OpenGL',
      'com.mojang.renderpearl.api.device.BackendCreationException: Failed to create window for OpenGL after creating context: Couldn\'t find matching EGL config (call to eglChooseConfig failed, reporting an error of EGL_BAD_DISPLAY)',
    ].join('\n'));
    const s = buildSolution({ id: 'opengl-glfw', title: 'x' }, e);
    expect(e.type).toBe('window_context_failed');
    expect(s.evidence).toContain('EGL_BAD_DISPLAY');
    expect(s.evidence).not.toContain('IllegalArgumentException');
    expect(s.evidence).not.toContain('GLFW: Failed to create window context');
  });

  it('companion 插件缺类不覆盖已识别的类版本或必需 shader 根因', () => {
    const plugin = 'Error loading companion plugin class [demo.Plugin] for demo.mixins.json';
    const version = extractEntities(['java.lang.UnsupportedClassVersionError: class file version 65.0 cannot read, class file versions up to 61.0 supported', plugin].join('\n'));
    expect(version.type).toBe('class_version');
    const shader = extractEntities(['java.lang.RuntimeException: Failed to load required shader programs:', '  minecraft:core/terrain', plugin].join('\n'));
    expect(shader.type).toBe('required_shaders');
    const versionThenShader = extractEntities([
      'java.lang.UnsupportedClassVersionError: class file version 65.0 cannot read, class file versions up to 61.0 supported',
      'java.io.FileNotFoundException: demo:shaders/post/test.json',
    ].join('\n'));
    expect(versionThenShader.type).toBe('class_version');
  });

  it('NeoForge 日志只有 Fabric 命名 jar 时不编造 Connector 因果', () => {
    const { e, s } = solve([
      '- fabric_block_view_api_v2 1.0.0',
      'Found mod file "fabric_block_view_api_v2-1.0.0.jar"',
      "Mod ID: 'neoforge', Requested by: 'fabric_block_view_api_v2', Expected range: '[21.1,)', Actual version: '[MISSING]'",
      "Mod ID: 'minecraft', Requested by: 'fabric_block_view_api_v2', Expected range: '[1.21.1]', Actual version: '[MISSING]'",
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.depLoaderIsFabric).toBeFalsy();
    expect(s.fault).not.toContain('Connector');
    expect(s.evidence).not.toContain('Connector');
    expect(s.steps.join(' ')).not.toContain('更新到最新测试版');
  });

  it('最终 EOF 方案保留类文件读取语义，不指向游戏核心 jar 路径', () => {
    const e = extractEntities('Caused by: java.io.EOFException');
    e.finalEvidence = { raw: 'Caused by: java.io.EOFException', exception: 'EOFException' };
    const s = buildSolution({ id: 'ioexception', title: 'x' }, e);
    expect(s.fault).toContain('EOFException');
    expect(s.steps.join(' ')).toContain('校验 ZIP 完整性');
    expect(s.steps.join(' ')).not.toContain('Invalid paths argument');
  });

  it('第四十六批：MobileGlues 的 ignoreError 设置与伪 crash 行不形成失败证据', () => {
    const text = [
      '[MobileGlues] Setting: ignoreError = 2',
      '[MobileGlues] Setting: multidrawMode = 2',
      '---- Minecraft Crash Report ----',
      'THIS IS NOT A ERROR',
      '[Forge/INFO]: OpenAL initialized',
    ].join('\n');
    const e = extractEntities(text);
    expect(e.type).toBeUndefined();
    expect(e.finalEvidence).toBeUndefined();
  });

  it('第四十六批：入口缺类保留清单中真实提供方与调用方版本名称', () => {
    const { e } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'tjmetro' at 'ziyue.tjmetro.MainFabric'!",
      'Caused by: java.lang.NoClassDefFoundError: mtr/item/ItemBlockEnchanted',
      '\tat ziyue.tjmetro.MainFabric.onInitialize(MainFabric.java:40)',
      'mtr: Minecraft Transit Railway 4.1.0-beta.2',
      'tjmetro: Tianjin Metro - MTR3 Adapted Edition 1.1.3',
    ].join('\n'));
    expect(e.mcInstalledVersion).toBe('4.1.0-beta.2');
    expect(e.missingCallerName).toBe('Tianjin Metro - MTR3 Adapted Edition');
  });

  it('第四十六批：Mixin 配置资源无法读取按真实配置归属，不落泛化非法参数', () => {
    const { e, s } = solve("Caused by: java.lang.IllegalArgumentException: The specified resource 'mixins.avaritia.json' was invalid or could not be read");
    expect(e.type).toBe('mixin');
    expect(e.mixinConfig).toBe('mixins.avaritia.json');
    expect(s.fault).toContain('Mixin 配置');
  });

  it('第四十六批：Mixin 类元数据失败不臆断 ASM 转换器破坏类', () => {
    const { s } = solve([
      'Error loading class: net/minecraftforge/fml/loading/FMLConfig$ConfigValue (java.lang.ClassNotFoundException: net.minecraftforge.fml.loading.FMLConfig$ConfigValue)',
      'MixinTransformerError: An unexpected critical error was encountered',
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.ClassMetadataNotFoundException: net.minecraftforge.fml.loading.FMLConfig$ConfigValue',
    ].join('\n'));
    expect(s.notes.join(' ')).toContain('不能仅凭这条异常断言');
    expect(s.steps.join(' ')).not.toContain('把类改坏了');
  });

  it('第四十六批：最后一条模型缺文件证据覆盖较早的同域 JSON 错误', () => {
    const { e, s } = solve([
      "Failed to load model demo:models/block/a.json: com.google.gson.JsonParseException: Invalid rotation 25.0 found",
      "[Worker/WARN]: Unable to load model: 'demo:fake_hands#inventory' referenced from: demo:fake_hands#inventory: java.io.FileNotFoundException: demo:models/item/fake_hands.json",
    ].join('\n'));
    expect(e.modelResource).toBe('demo:models/item/fake_hands.json');
    expect(s.fault).toContain('文件缺失');
    expect(s.evidence).toContain('FileNotFoundException');
  });

  it('第四十六批：注册表同步失败保留最终根因，缺类只作为独立线索', () => {
    const { e, s } = solve([
      'ClassNotFoundException: twilightforest.entity.boss.HydraMortar',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.RuntimeException: One of more entry values did not copy to the correct id. Check log for details!',
    ].join('\n'));
    expect(e.type).toBe('registry_entry_mismatch');
    expect(s.fault).toContain('注册表');
    expect(s.notes.join(' ')).toContain('不能把它当作');
  });

  it('第四十六批：着色器注册中的取消异常按真实调用方与 Mixin 配置归属', () => {
    const { e, s } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'Caused by: net.minecraft.server.ChainedJsonException: Invalid shaders/core/rendertype_cloak.json: The call m_166612_ is not cancellable.',
      '\tat com.awesomehippo.chamelemobs.client.CloakRenderType.register(CloakRenderType.java:63) ~[chamelemobs-forge-1.20.1-2.2.0.jar:?]',
      'Caused by: org.spongepowered.asm.mixin.injection.callback.CancellationException: The call m_166612_ is not cancellable.',
      '\tat com.mojang.blaze3d.shaders.Program.handler$iris(Program.java:535) {pl:mixin:APP:mixins.oculus.json:MixinProgram}',
      'Found mod file chamelemobs-forge-1.20.1-2.2.0.jar of type MOD',
      'chamelemobs | Chamelemobs | 2.2.0 | FORGE',
    ].join('\n'));
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('chamelemobs');
    expect(s.evidence).toContain('rendertype_cloak.json');
    expect(s.notes.join(' ')).toContain('不能把它说成普通 GLSL 编译失败');
  });

  it('第四十六批：实体模型重复创建证据不跨行吞入后续日志', () => {
    const { e, s } = solve([
      '[Render thread/INFO]: Sound engine started',
      '[Render thread/ERROR]: [EMF]: model attempted creation more than 64 times {cataclysm:draugr_head_model#main]. EMF is now ignoring this model.',
      '[Render thread/INFO]: Loaded 1244 advancements',
    ].join('\n'));
    expect(e.type).toBe('entity_model_recreation');
    expect(e.entityModel).toBe('cataclysm:draugr_head_model#main');
    expect(s.evidence).not.toContain('Loaded 1244');
  });

  it('第四十六批：descriptor 的 from mod 归属不吞掉箭头前的连字符', () => {
    const { e, s } = solve('Mixin apply failed stagevoice.mixins.json:ClientAnimationRuntimeMixin -> Target\nInvalid descriptor on stagevoice.mixins.json:ClientAnimationRuntimeMixin from mod stagevoice->@Inject::demo()V! Expected (Ljava/lang/String;)V but found ()V');
    expect(e.modId).toBe('stagevoice');
    expect(s.fault).not.toContain('stagevoice-');
  });

  it('第四十六批：同一入口汇总多个 preLaunch 错误时取最终 SLF4J 缺类，不猜 google 前置', () => {
    const { e, s } = solve([
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'preLaunch' due to errors, provided by 'jasione'",
      'Caused by: java.lang.NoClassDefFoundError: com/google/common/collect/Multimap',
      'Suppressed: java.lang.NoClassDefFoundError: org/slf4j/LoggerFactory',
      'Caused by: java.lang.ClassNotFoundException: org.slf4j.LoggerFactory',
      'net.fabricmc.loader.impl.FormattedException: java.lang.RuntimeException: Could not execute entrypoint stage main',
      'EntrypointException: demo',
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(e.missingClass).toBe('org.slf4j.LoggerFactory');
    expect(e.depId).toBeUndefined();
    expect(s.evidence).not.toContain('google 的发布页');
  });
});

describe('第四十七批：最终因果与通用抽取回归', () => {
  it('Fabric 入口缺类按真实调用方归属，不把 minecraft 包段当模组', () => {
    const e = extractEntities([
      ' - c2me 1.0',
      ' - asyncparticles 1.0',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'preLaunch' due to errors, provided by 'c2me' at 'com.ishland.c2me.PreLaunchHandler'!",
      'Caused by: java.lang.RuntimeException: inner',
      '\tat knot//fun.qu_an.minecraft.asyncparticles.client.neoforge.NeoForgePlatform.isClient(NeoForgePlatform.java:15)',
      '\tat knot//fun.qu_an.minecraft.asyncparticles.client.coremod.AsyncParticlesMixinPlugin.onLoad(AsyncParticlesMixinPlugin.java:31)',
      'Caused by: java.lang.ClassNotFoundException: net.neoforged.neoforgespi.language.IModFileInfo',
    ].join('\n'));
    expect(modIdFromClass('fun.qu_an.minecraft.asyncparticles.client.NeoForgePlatform')).not.toBe('minecraft');
    expect(e.type).toBe('missing_class');
    expect(e.modId).toBe('asyncparticles');
    expect(e.missingCallerClass).toContain('asyncparticles');
  });

  it('最终缺文件从真实模组帧恢复归属，不输出 ?:?', () => {
    const e = extractEntities([
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.io.FileNotFoundException: /instance/essential/Essential.jar (No such file or directory)',
      '\tat java.io.FileInputStream.open0(Native Method) ~[?:?]',
      '\tat gg.essential.util.HelpersKt.findCodeSource(helpers.kt:175) ~[Essential.jar%2393!/:?]',
    ].join('\n'));
    expect(e.type).toBe('mod_file_missing');
    expect(e.modId).toBe('essential');
    expect(buildSolution({}, e).evidence).not.toContain('?:?');
  });

  it('完整日志中的并列坏 jar 全部进入修复清单', () => {
    const e = extractEntities([
      'Failed to open file system from path /instance/mods/cloth-config-1.0.jar',
      'Exception message: java.util.zip.ZipException: zip END header not found',
      'Failed to open file system from path /instance/mods/iris-1.0.jar',
      'Exception message: java.util.zip.ZipException: zip END header not found',
    ].join('\n'));
    const s = buildSolution({}, e);
    expect(e.files).toEqual(['cloth-config-1.0.jar', 'iris-1.0.jar']);
    expect(s.steps.join(' ')).toContain('cloth-config-1.0.jar');
    expect(s.steps.join(' ')).toContain('iris-1.0.jar');
  });

  it('PNG 的 ZIP 校验失败使用损坏页，不虚构 pack_format', () => {
    const e = extractEntities([
      'Missing metadata in pack: min_format',
      'Suppressed ZIP exception loading PNG demo:assets/demo/textures/block/x.png: incorrect data check',
      '[Render thread/INFO]: Resource pack reloaded',
    ].join('\n'));
    const s = buildSolution({}, e);
    expect(e.type).toBe('zip_corrupt');
    expect(e.suspectPage).toBe('zip-end-header');
    expect(s.evidence).toContain('incorrect data check');
    expect(JSON.stringify(s)).not.toContain('pack_format');
  });

  it('共享调用帧证明原生初始化因果时保留 dlopen 命名空间归属', () => {
    const e = extractEntities([
      'java.lang.UnsatisfiedLinkError: /instance/.sable/natives/sable_rapier.so: dlopen failed: library "/instance/.sable/natives/sable_rapier.so" is not accessible for the namespace "clns-9"',
      '\tat TRANSFORMER/sable_rapier@1.0/dev.ryanhcode.sable.physics.impl.rapier.Rapier3D.loadLibrary(Rapier3D.java:91)',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.ExceptionInInitializerError: null',
      '\tat TRANSFORMER/sable_rapier@1.0/dev.ryanhcode.sable.physics.impl.rapier.RapierPhysicsPipeline.init(RapierPhysicsPipeline.java:121)',
    ].join('\n'));
    expect(e.type).toBe('native_lib');
    expect(e.nativeInitializer).toBe(true);
    expect(e.libMod).toBe('sable_rapier');
    expect(e.dlopenNamespace).toBe('clns-9');
    expect(buildSolution({}, e).fault).toContain('命名空间');
  });

  it('崩溃报告 Head 重复栈不能被误判为递归环', () => {
    const e = extractEntities([
      'java.lang.StackOverflowError',
      '\tat org.lwjgl.system.JNI.callV(JNI.java:1)',
      '\tat org.lwjgl.glfw.GLFW.glfwPollEvents(GLFW.java:2)',
      '-- Head --',
      'Stacktrace:',
      '\tat org.lwjgl.system.JNI.callV(JNI.java:1)',
      '\tat org.lwjgl.glfw.GLFW.glfwPollEvents(GLFW.java:2)',
    ].join('\n'));
    expect(e.type).toBe('stack_overflow');
    expect(e.soCycle).toBeUndefined();
    expect(buildSolution({}, e).evidence).not.toContain('之间递归');
  });

  it('崩溃报告附录中的配置历史不能覆盖最终渲染异常', () => {
    const e = extractEntities([
      '---- Minecraft Crash Report ----',
      'Description: Rendering error',
      'java.lang.NullPointerException: final render failure',
      '\tat org.example.Renderer.render(Renderer.java:10)',
      '-- Head --',
      'Stacktrace:',
      'java.lang.IllegalStateException: Cannot get config value before config is loaded.',
      '\tat TRANSFORMER/demo@1.0/demo.Config.read(Config.java:2)',
    ].join('\n'));
    expect(e.type).not.toBe('config_early');
    expect(buildSolution({}, e).evidence).not.toContain('Cannot get config value');
  });

  it('入口多个缺类以最后原因为准，且无清单时不把 API 包段当模组', () => {
    const e = extractEntities([
      '---- Minecraft Crash Report ----',
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main', provided by 'demo' at 'example.DemoEntrypoint'!",
      'Caused by: java.lang.NoClassDefFoundError: net/neoforged/neoforgespi/language/IModFileInfo',
      '\tat net.neoforged.neoforgespi.language.ModuleLoader.load(ModuleLoader.java:1)',
      'Caused by: java.lang.ClassNotFoundException: org/slf4j/LoggerFactory',
      '\tat net.neoforged.neoforgespi.language.ModuleLoader.load(ModuleLoader.java:1)',
    ].join('\n'));
    expect(e.modId).not.toBe('neoforgespi');
    expect(buildSolution({}, e).evidence).not.toContain('neoforgespi 的发布页');
  });

  it('多项缺失依赖的脱敏占位符不能变成可安装版本', () => {
    const e = extractEntities([
      "Mod ID: 'alpha', Requested by: 'demo', Expected range: '[1.0,)', Actual version: '[MISSING]'",
      "Mod ID: 'beta', Requested by: 'demo', Expected range: '[{MINECRAFT_USERNAME}.4.{MINECRAFT_USERNAME},)', Actual version: '[MISSING]'",
    ].join('\n'));
    const s = buildSolution({}, e);
    expect(s.evidence).toContain('已脱敏');
    expect(s.steps.join(' ')).toContain('已脱敏');
    expect(JSON.stringify(s)).not.toContain('玩家.4.玩家');
  });

  it('多项缺失依赖的脱敏区间不残留半截版本', () => {
    const e = extractEntities([
      "Mod ID: 'alpha', Requested by: 'demo', Expected range: '[1.0,)', Actual version: '[MISSING]'",
      "Mod ID: 'beta', Requested by: 'demo', Expected range: '[**.**.**.**.6,)', Actual version: '[MISSING]'",
    ].join('\n'));
    const s = buildSolution({}, e);
    expect(s.evidence).toContain('已脱敏');
    expect(s.evidence).not.toContain('版本号已遮挡（已脱敏）.6');
    expect(s.steps.join(' ')).toContain('已脱敏');
  });

  it('Fabric 同一请求方与对端不重复输出冲突行，也不把请求方版本当 actual', () => {
    const e = {
      type: 'fabric_conflict',
      dependencyIssues: [{ requester: 'projecte', requesterName: 'ProjectE', target: 'minecraft', targetName: 'Minecraft', range: '26.1', actual: '1.20.1', relation: 'requires' }],
      conflicts: [{ kind: 'breaks', a: 'ProjectE', aId: 'projecte', b: 'Minecraft', bId: 'minecraft', range: '26.1', installed: '1.3.2' }],
    };
    const s = buildSolution({}, e);
    expect(e.type).toBe('fabric_conflict');
    expect(s.evidence).toContain('当前安装 1.20.1');
    expect(s.evidence).not.toContain('当前是 1.3.2');
    expect(s.evidence.match(/ProjectE 需要 Minecraft 26\.1/gi)?.length).toBe(1);
  });

  it('Fabric 波浪号范围按真实实例版本判定，不借用冲突行版本', () => {
    const e = extractEntities([
      'Loading Minecraft 1.20.1 with Fabric Loader 0.20.1',
      'Immediate reason: [HARD_DEP_INCOMPATIBLE_PRESELECTED twilightforest 4.10.845 {depends minecraft @ [~26.2]}, ROOT_FORCELOAD_SINGLE twilightforest 4.10.845]',
      'Reason: [HARD_DEP twilightforest 4.10.845 {depends minecraft @ [~26.2]}, HARD_DEP fabric-permissions-api-v0 0.7.2 {depends minecraft @ [>=26.1]}]',
    ].join('\n'));
    const s = buildSolution({}, e);
    const issue = e.dependencyIssues.find((x) => x.requester === 'twilightforest' && x.target === 'minecraft');
    expect(issue).toMatchObject({ actual: '1.20.1', range: '~26.2' });
    expect(s.evidence).toContain('当前安装 1.20.1');
    expect(s.evidence).not.toContain('当前是 0.7.2');
  });

  it('坏 jar 文案只引用真实扫描阶段，不硬编码 scanMods 或 mods 目录', () => {
    const e = extractEntities([
      'Failed to open file system from path /instance/mods/demo.jar',
      'java.util.zip.ZipException: zip END header not found',
      '\tat net.fabricmc.loader.impl.discovery.ModDiscoverer.discoverMods(ModDiscoverer.java:155)',
    ].join('\n'));
    const s = buildSolution({}, e);
    expect(e.type).toBe('zip_corrupt');
    expect(s.evidence).toContain('ModDiscoverer.discoverMods');
    expect(s.evidence).not.toContain('scanMods');
    expect(s.evidence).not.toContain('mods 目录');
  });

  it('Mixin JAVA_21 兼容级别不凭空升级为 Java 25', () => {
    const e = extractEntities([
      'java.lang.IllegalArgumentException: The requested compatibility level JAVA_21 could not be set. Level is not supported by the active JRE or ASM version (Java 17.0.9, ASM 9.5)',
    ].join('\n'));
    const s = buildSolution({}, e);
    expect(e.type).toBe('mixin_compat_java');
    expect(s.steps.join(' ')).toContain('Java 21');
    expect(s.steps.join(' ')).not.toContain('Java 25');
  });

  it('hs_err 原生帧方案不补造日志没有的 UnsatisfiedLinkError', () => {
    const s = buildSolution({}, {
      type: 'native_lib', android: true,
      nativeFrame: 'libvulkan_freedreno.so+0x5f5a1c',
      logHasUnsatisfiedLinkError: false,
    });
    expect(s.evidence).toContain('libvulkan_freedreno.so');
    expect(s.evidence).not.toContain('UnsatisfiedLinkError');
  });

  it('hs_err Agent 方案没有线程证据时不声称 main 线程', () => {
    const s = buildSolution({}, {
      type: 'native_crash', agentCrash: true,
      nativeModule: 'libinstrument.so', nativeOffset: '0x10',
    });
    expect(s.evidence).toContain('libinstrument.so');
    expect(s.evidence).not.toContain('main 线程');
  });
});

describe('第四十九批：归属与约束完整性', () => {
  const solve = (log) => {
    const e = extractEntities(condenseLog(log, CONFIG.MAX_INPUT));
    return { e, s: buildSolution({}, e) };
  };

  it('X11 支持 TRANSFORMER 帧且不把 LWJGL 当调用方', () => {
    const { e, s } = solve([
      'Caused by: java.lang.UnsupportedOperationException: Not implemented',
      '\tat MC-BOOTSTRAP/lwjgl@3.3.3/org.lwjgl.glfw.GLFWNativeX11.glfwGetX11Window(GLFWNativeX11.java:27) ~[lwjgl-3.3.3-merged-modules.jar%2392!/:?]',
      '\tat TRANSFORMER/imblocker@5.6.1/io.github.reserveword.imblocker.common.IMManager.<clinit>(IMManager.java:153) ~[IMBlocker-5.6.1-neoforge.jar%2392!/:?]',
    ].join('\n'));
    expect(e.x11Mod).toBe('imblocker');
    expect(e.x11Jar).toBe('IMBlocker-5.6.1-neoforge.jar');
    expect(s.steps.join(' ')).toContain('IMBlocker-5.6.1-neoforge.jar');
    expect(s.steps.join(' ')).not.toContain('先移出 lwjgl');
  });

  it('Create 缺类使用真实业务帧，实例目录不覆盖归属', () => {
    const { e } = solve([
      '- create-1.20.1-6.0.8.jar | create | 6.0.8 | FORGE',
      '- Technological Ascent.jar | technological_ascent | 1.0 | FORGE',
      'Caused by: java.lang.ClassNotFoundException: com.simibubi.create.foundation.gui.ScreenWithStencils',
      '\tat com.simibubi.create.AllMenuTypes.lambda$static$10(AllMenuTypes.java:10) ~[Technological%20Ascent.jar:?]',
    ].join('\n'));
    expect(e.missingCallerMod).toBe('simibubi');
    expect(e.missingCallerClass).toContain('com.simibubi.create');
  });

  it('自身缺类文案不把 ClassNotFound 当作 jar 损坏证明', () => {
    const { e, s } = solve([
      'NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1',
      'ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V1',
      "Launching target 'client'",
    ].join('\n'));
    expect(e.type).toBe('missing_class');
    expect(s.fault).toContain('jar 完整性尚未证实');
    expect(s.fault).not.toContain('jar 缺少自己的类');
  });

  it('最终注册表解析失败压过早期未绑定 biome，类型不泛称 structure', () => {
    const { e, s } = solve([
      'java.lang.IllegalStateException: Unbound values in registry ResourceKey[minecraft:root / minecraft:worldgen/biome]: [demo:old]',
      '---- Minecraft Crash Report ----',
      'Description: Failed to load registries',
      'java.lang.IllegalStateException: Failed to load registries',
      'Failed to parse demo:dimension_type from pack mod:demo_datapack',
      'Caused by: com.google.gson.JsonSyntaxException: bad value',
    ].join('\n'));
    expect(e.type).toBe('registry_parse_fail');
    expect(e.regParseItems).toHaveLength(1);
    expect(s.fault).not.toContain('结构注册表');
  });

  it('Fabric 成对互斥即使未进入依赖摘要也保留 breaks 方向', () => {
    const s = buildSolution({}, {
      type: 'fabric_version_mismatch', dependencyIssues: [],
      conflicts: [{ aId: 'chloride', a: 'Chloride', bId: 'enhancedblockentities', b: 'Enhanced Block Entities', installed: '0.10.2+1.21', range: '*' }],
    });
    expect(s.evidence).toContain('Enhanced Block Entities');
    expect(s.steps.join(' ')).toContain('互相兼容');
  });

  it('JDK 运行时模块冲突不移出 java.annotation', () => {
    const { s } = solve([
      'Error while resolving modules.',
      'java.lang.module.ResolutionException: Module java.annotation reads more than one module named org.jspecify',
      '\tat cpw.mods.modlauncher.ModuleLayerHandler.buildLayer(ModuleLayerHandler.java:81)',
    ].join('\n'));
    expect(s.steps.join(' ')).toContain('不要把它当成 mods 中的 jar');
    expect(s.steps.join(' ')).not.toContain('移出 java.annotation');
  });
});
