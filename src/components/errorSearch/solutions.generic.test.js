import { describe, expect, it } from 'vitest';
import {
  buildSolution,
  detectBrokenModClass,
  detectClassTransformers,
  detectMissingCoremod,
  detectRequiredJava,
  extractEntities,
  parseModList,
} from './solutions';
import { condenseLog, detectLaunchState, detectOutcome, repairBrokenRedaction } from './matcher';
import { applyPriority } from './priority';
import { ENTITY_LABEL } from './entityLabels';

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
    expect(s.notes.join('\n')).toContain('没有指向相关模组');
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
    expect(e.type).toBe('missing_dep');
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

  it('Cacio 的类缺失只是启动警告，真正 SDL 后端缺类时判旧 LWJGL 并映射 SDL3 页面', () => {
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
    expect(e.suspectPage).toBe('native-link-libsdl3-so');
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
    expect(s.evidence).toContain('版本号被脱敏成占位符');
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

