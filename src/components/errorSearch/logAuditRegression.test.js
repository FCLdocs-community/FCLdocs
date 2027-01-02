import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readBundle } from '../../../scripts/model-experiments/lib/common.mjs';
import { condenseLog, detectLaunchState, detectOutcome } from './matcher.js';
import { alignRootCause, analyzeLog, applyFinalEvidence } from './searchPipeline.js';
import { ENTITY_LABEL } from './entityLabels.js';
import { extractEntities } from './solution/extractor.js';
import { buildSolution } from './solution/templates.js';
import { modIdFromClass, parseFixAdd } from './solution/shared.js';

const entries = [
  { id: '/error/mod-loading-failed', title: 'Forge / NeoForge 模组加载失败', url: '/forge', severity: 'blocking', fingerprints: ['ModLoadingException'], aliases: [], keywords: [], exceptionClasses: [] },
  { id: '/error/forge-install-corrupted', title: '安装损坏', url: '/forge', severity: 'blocking', fingerprints: ['Failed to find required file', 'installation is corrupted'], aliases: [], keywords: [], exceptionClasses: [] },
  { id: '/error/launcher-game-not-found', title: '找不到游戏', url: '/game', severity: 'blocking', fingerprints: ['Failed to find required file'], aliases: [], keywords: [], exceptionClasses: [] },
  { id: '/error/vulkan-missing-feature', title: 'Vulkan 缺特性', url: '/vulkan', severity: 'blocking', fingerprints: ['Device missing capabilities'], aliases: [], keywords: [], exceptionClasses: [] },
];
const model = { dim: 1, ngram: [3], classes: [], labels: [] };
const tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('日志审计第 1 批回归', () => {
  it('hs_err 原生内存 OOM 优先于早期 SQLite/资源错误，且不是正常启动', () => {
    const log = [
      '[Render thread/ERROR]: SQLiteException: database disk image is malformed',
      '[Render thread/INFO]: Sound engine started',
      '# There is insufficient memory for the Java Runtime Environment to continue.',
      '# Native memory allocation (mmap) failed to map 3372220416 bytes for G1 virtual space',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
    expect(c.entities.type).toBe('native_oom');
    expect(c.entities.warningOnly).toBe(false);
    expect(c.rootCause.raw).toContain('Native memory allocation');
  });

  it('hs_err 访问违例不能被后续进世界标记恢复成正常', () => {
    const log = [
      '[Server thread/INFO]: logged in with entity id 1',
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# EXCEPTION_ACCESS_VIOLATION (0xc0000005)',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    expect(detectLaunchState(log)).toBe('failed');
  });

  it('Render thread 最终 OOM 不被拼接的后台 OOM 降级', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: mouseClicked event handler',
      'Thread: Render thread',
      'java.lang.OutOfMemoryError: Java heap space',
      '[Server thread/ERROR]: java.lang.OutOfMemoryError: Java heap space',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    expect(detectLaunchState(log)).toBe('failed');
  });

  it('完整保存并正常停服不判日志截断，压缩后仍保留停服事实', () => {
    const prefix = Array.from({ length: 900 }, (_, i) => `[Server thread/INFO]: tick ${i}`).join('\n');
    const log = `${prefix}\n[Server thread/INFO]: logged in with entity id 1\n[Server thread/INFO]: Stopping server\n[Server thread/INFO]: All chunks are saved\n[Server thread/INFO]: All dimensions are saved\n[Server thread/INFO]: Stopping!`;
    const c = analyzeLog(model, log, entries);
    expect(c.outcome).toBe('launched');
    expect(c.entities.type).not.toBe('log_truncated');
    expect(c.top).toBeNull();
    expect(condenseLog(log, 3000)).toContain('All dimensions are saved');
  });

  it('核心 client jar 缺失优先于级联依赖并回选 required-file 行', () => {
    const log = [
      '[main/INFO]: Loading Minecraft',
      'Failed to find required file client-26.4-1-srg.jar',
      'Your NeoForge installation is corrupted',
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'helper', Requested by: 'demo', Expected range: '[1.0,2.0)', Actual version: '[MISSING]'",
      'OpenJDK exited with code : 1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('core_jar_missing');
    expect(ENTITY_LABEL[c.entities.type]).toBe('launcher-game-not-found');
    expect(c.rootCause.raw).toContain('Failed to find required file');
    const install = analyzeLog(model, log.split('\n').slice(0, 3).join('\n'), entries);
    expect(install.entities.type).toBe('forge_patch_missing');
    expect(ENTITY_LABEL[install.entities.type]).toBe('forge-install-corrupted');
  });

  it('Vulkan 能力缺失的后端创建失败使用具体页面', () => {
    const log = [
      '[Render thread/WARN]: Device missing capabilities: [multiDrawIndirect, VK_EXT_vertex_attribute_divisor]',
      'com.mojang.blaze3d.BackendCreationException: Device missing capabilities',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('vulkan_missing');
    expect(ENTITY_LABEL[c.entities.type]).toBe('vulkan-missing-feature');
    expect(c.entities.missing).toContain('multiDrawIndirect');
  });

  it('无 crash report 时最终 Mixin apply 证据不回选早期 minVersion 警告', () => {
    const evidence = { lineNo: 9, raw: '[main/FATAL]: Mixin apply failed memoryleakfix.mixins.json:client.FooMixin', kind: 'mixin' };
    const root = alignRootCause({ nodes: [evidence], rootCause: evidence, scene: {} }, {
      type: 'mixin', finalEvidence: evidence,
    }, 'early\nwarning\nerror\nwarning\nwarning\nwarning\nwarning\nwarning\nfinal');
    expect(root).toBe(evidence);
  });

  it('依赖结构化节点缺失时回退原始版本要求行，避免 Lundefined', () => {
    const text = 'Mod ID: demo\nslashblade_reclient requires slashblade [1.9.65,1.9.65], found 1.9.67';
    const node = { lineNo: 2, raw: text.split('\n')[1] };
    const root = alignRootCause({ nodes: [], rootCause: node }, {
      type: 'version_mismatch', depIssues: [{ modId: 'slashblade_reclient', id: 'slashblade', range: '[1.9.65,1.9.65]' }],
    }, text);
    expect(root.lineNo).toBe(2);
  });

  it('最终 GPU crash 覆盖早期认证警告并保留设备丢失页面', () => {
    const log = [
      '[Render thread/ERROR]: InvalidCredentialsException: Status: 401',
      '---- Minecraft Crash Report ----',
      'Description: Rendering entity',
      'com.mojang.renderpearl.api.device.GpuDeviceLossException: VK_ERROR_DEVICE_LOST: Failed to present image',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('gpu_device_loss');
    expect(c.entities.warningOnly).toBe(false);
    expect(c.rootCause.raw).toContain('Failed to present image');
  });

  it('最终注册项 NPE 覆盖早期已恢复的 Mixin 加载失败', () => {
    const log = [
      '[main/WARN]: Mixin apply failed old.mixins.json:old.FooMixin',
      '---- Minecraft Crash Report ----',
      'java.lang.NullPointerException: Registry Object not present: demo:item',
      '\tat com.example.demo.SCDataComponents.has(SCDataComponents.java:10)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('registry_object_missing');
    expect(c.rootCause.raw).toContain('Registry Object not present');
  });

  it('compute shader 编译失败不被配置异常或 suspected mod 掩盖', () => {
    const log = [
      'com.google.gson.JsonParseException: early warning',
      '---- Minecraft Crash Report ----',
      'java.lang.IllegalStateException: Shader "demo:core" failed to compile because of the following errors: Compute shader',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('shader');
    expect(c.rootCause.raw).toContain('Compute shader');
  });

  it('明确安装损坏优先于级联缺前置', () => {
    const log = [
      'Your NeoForge installation is corrupted. Please try to reinstall NeoForge.',
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'helper', Requested by: 'demo', Expected range: '[1.0,2.0)', Actual version: '[MISSING]'",
    ].join('\n');
    const e = analyzeLog(model, log, entries);
    expect(e.entities.type).toBe('forge_patch_missing');
    expect(ENTITY_LABEL[e.entities.type]).toBe('forge-install-corrupted');
  });

  it('无 crash report 的最终 Mixin apply 行可从未入选节点回选', () => {
    const text = 'Mixin config radon.mixins.json does not specify "minVersion" property\n[main/FATAL]: Mixin apply failed memoryleakfix.mixins.json:client.FooMixin';
    const root = alignRootCause({ nodes: [], rootCause: null, scene: {} }, { type: 'mixin' }, text);
    expect(root.lineNo).toBe(2);
    expect(root.raw).toContain('memoryleakfix');
  });

  it('旧版 Mixin 的 unknown 所属方可由配置名与模组表唯一印证', () => {
    const e = extractEntities([
      'a_belated_gift-1.1.0 | a_belated_gift | 1.1.0 | FORGE',
      '[Render thread/FATAL]: Mixin apply for mod (unknown) failed a_belated_gift.mixins.json:client.MixinLayerMainBlade from mod (unknown)',
    ].join('\n'));
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('a_belated_gift');
    expect(e.mixinOwnerInferred).toBe(true);
  });

  it('GLFW 驱动错误使用窗口上下文与 OpenGL 页面，不归给业务模组', () => {
    const e = extractEntities([
      'Renderer: Zink',
      'Caused by: com.mojang.blaze3d.platform.Window$WindowInitFailed: GLFW error 65542: WGL: The driver does not appear to support OpenGL',
      '\tat com.mojang.blaze3d.platform.WindowProvider.createWindow(WindowProvider.java:40)',
    ].join('\n'));
    expect(e.type).toBe('window_context_failed');
    expect(e.suspectPage).toBe('opengl-glfw');
    expect(e.windowContextRenderer).toBe('Zink');
    expect(e.modId).toBe('');
    const s = buildSolution({}, e);
    expect(s.fault).toContain('图形窗口上下文');
    expect(s.steps.join(' ')).toContain('图形驱动');
  });

  it('API 提供方未知时不把占位文案当作模组名', () => {
    const e = extractEntities([
      '-- Mod loading issue for: demo --',
      'Caused by 0: java.lang.NoClassDefFoundError: net/minecraftforge/fml/config/IConfigSpec',
      'Exception message: java.lang.ClassNotFoundException: net.minecraftforge.fml.config.IConfigSpec',
      'Failed to create mod instance. ModID: demo: java.lang.NoClassDefFoundError: net/minecraftforge/fml/config/IConfigSpec',
      'Failed to wait for future Mod Construction',
    ].join('\n'));
    expect(e.type).toBe('api_mismatch');
    expect(e.apiDepUnknown).toBe(true);
    expect(buildSolution({}, e).fault).not.toContain('与 所属模组');
  });

  it('URL 下载失败走网络页面，不套用贴图 FileNotFoundException', () => {
    const log = [
      '[Render thread/INFO]: logged in with entity id 1',
      'java.io.FileNotFoundException: https://example.invalid/raw/llibrary_patrons.json',
    ].join('\n');
    const e = analyzeLog(model, log, entries);
    expect(e.entities.type).toBe('download_failed');
    expect(e.entities.suspectPage).toBe('network-general');
    expect(buildSolution({}, e.entities).fault).toContain('可选远程资源');
  });

  it('资源包和版本检查 JSON 不使用 Forge 配置损坏页面', () => {
    const pack = extractEntities("Couldn't load mru pack metadata: com.google.gson.stream.MalformedJsonException: bad JSON");
    expect(pack.suspectPage).toBe('resource-pack-metadata');
    const checker = extractEntities('LunatriusCore Version Check/ERROR]\ncom.google.gson.JsonSyntaxException: java.lang.IllegalStateException: Expected BEGIN_OBJECT but was STRING at line 1 column 1 path $');
    expect(checker.configKind).toBe('versioncheck');
    expect(checker.suspectPage).toBe('data-parse-general');
  });

  it('本体或加载器缺失时不把首个依赖请求方当故障模组', () => {
    const e = extractEntities([
      'Missing or unsupported mandatory dependencies:',
      "Mod ID: 'neoforge', Requested by: 'geckolib', Expected range: '[1.0,)', Actual version: '[MISSING]'",
      "Mod ID: 'minecraft', Requested by: 'geckolib', Expected range: '[1.0,)', Actual version: '[MISSING]'",
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.modId).toBeUndefined();
    expect(e.deps).toHaveLength(2);
  });

  it('多个直接损坏 jar 都进入故障说明', () => {
    const e = extractEntities([
      'File malilib-fabric-1.0.jar is not a jar file',
      'java.util.zip.ZipException: zip file is empty',
      'File tweakeroo-fabric-1.0.jar is not a jar file',
      'java.util.zip.ZipException: zip file is empty',
      'Failed to start FML: net.neoforged.fml.ModLoadingException: Loading errors encountered:',
      '- File mods/tweakeroo-fabric-1.0.jar is not a jar file',
    ].join('\n'));
    const s = buildSolution({}, e);
    const analyzed = analyzeLog(model, [
      'File malilib-fabric-1.0.jar is not a jar file',
      'java.util.zip.ZipException: zip file is empty',
      'File tweakeroo-fabric-1.0.jar is not a jar file',
      'java.util.zip.ZipException: zip file is empty',
      'Failed to start FML: net.neoforged.fml.ModLoadingException: Loading errors encountered:',
      '- File mods/tweakeroo-fabric-1.0.jar is not a jar file',
    ].join('\n'), entries);
    expect(analyzed.rootCause.raw).toContain('tweakeroo-fabric-1.0.jar');
    expect(e.files).toEqual(['malilib-fabric-1.0.jar', 'tweakeroo-fabric-1.0.jar']);
    expect(s.fault).toContain('malilib-fabric-1.0.jar');
    expect(s.fault).toContain('tweakeroo-fabric-1.0.jar');
  });

  it('Mixin attach 区分 Iris 来源与 Sodium 缺失类', () => {
    const e = extractEntities([
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.MixinPreProcessorException: Attach error for mixins.iris.compat.sodium.json:MixinRenderSectionManager from mod iris',
      'Caused by: java.lang.ClassNotFoundException: net.caffeinemc.mods.sodium.client.gui.SodiumGameOptions',
    ].join('\n'));
    const s = buildSolution({}, e);
    expect(e.modId).toBe('iris');
    expect(e.missingClassOwner).toBe('sodium');
    expect(s.fault).toContain('iris');
    expect(s.fault).toContain('sodium');
  });

  it('启动器和 JDK 包不能通过通用包名推断为模组', () => {
    expect(modIdFromClass('com.sun.jna.Native')).toBe('');
    expect(modIdFromClass('com.modrinth.theseus.MinecraftLaunch')).toBe('');
    expect(modIdFromClass('net.caffeinemc.mods.sodium.client.gui.SodiumGameOptions')).toBe('sodium');
  });

  it('bundle 读取优先保留 crash/hs_err/latest，单个 debug.log 不耗尽预算', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fcldocs-audit-'));
    tempDirs.push(root);
    const dir = path.join(root, 'sample');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '00_debug.log'), 'debug\n'.repeat(200000));
    fs.writeFileSync(path.join(dir, '02_latest.log'), `HEAD\n${'tick\n'.repeat(100000)}LATEST_FINAL_MARKER`);
    fs.writeFileSync(path.join(dir, 'crash-client.txt'), 'CRASH_FINAL_MARKER');
    fs.writeFileSync(path.join(dir, 'hs_err_pid1.log'), 'HS_ERR_FINAL_MARKER');
    const text = readBundle('sample', root, 1024 * 1024);
    expect(text).toContain('CRASH_FINAL_MARKER');
    expect(text).toContain('HS_ERR_FINAL_MARKER');
    expect(text).toContain('LATEST_FINAL_MARKER');
    expect(text.length).toBeLessThanOrEqual(1024 * 1024);
  });
});

describe('日志审计第 6 批回归', () => {
  it('最终启动内存要求覆盖早期 Mixin 并清理旧归属', () => {
    const log = [
      '[main/ERROR]: InvalidMixinException: Found a remappable @Shadow annotation on animator',
      '[Worker-ResourceReload-0/FATAL]: The unmet requirement is: "NeedsMoreMemory".',
      'messageBody: requires at least 4GB but you appear to be allocating 3.7GB',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('launch_requirement');
    expect(c.entities.reqNeedGB).toBe(4);
    expect(c.entities.reqHaveGB).toBe(3.7);
    expect(c.entities.mixinConfig).toBeUndefined();
    expect(c.rootCause.lineNo).toBe(2);
    expect(buildSolution({}, c.entities).fault).toContain('分配内存低于整合包要求');
  });

  it('进入世界并保存三个维度后退出，不被早期 ASM 扫描异常覆盖', () => {
    const log = [
      '[main/ERROR]: Unable to read a class file correctly',
      'Caused by: java.lang.NullPointerException: early probe',
      '[Server thread/INFO]: local logged in with entity id 294',
      '[Server thread/INFO]: Stopping server',
      '[Server thread/INFO]: Saving and pausing game...',
      "[Server thread/INFO]: Saving chunks for level 'demo'/Overworld",
      "[Server thread/INFO]: Saving chunks for level 'demo'/Nether",
      "[Server thread/INFO]: Saving chunks for level 'demo'/The End",
      'OpenJDK exited with code : 6',
    ].join('\n');
    expect(detectOutcome(log)).toBe('launched');
    expect(detectLaunchState(log)).toBe('normal');
    expect(analyzeLog(model, log, entries).top).toBeNull();
  });

  it('最终 InjectionError 从 callback 配置提取所属模组', () => {
    const log = [
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: LVT in net/minecraft/client/renderer/LevelRenderer',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: callback mixins.epicfight.json:client.MixinLevelRenderer from mod epicfight',
      '\tat com.modrinth.theseus.MinecraftLaunch.relaunch(MinecraftLaunch.java:1)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('mixin');
    expect(c.entities.modId).toBe('epicfight');
    expect(c.entities.mixinConfig).toBe('mixins.epicfight.json');
    expect(c.entities.finalAttributedMod).toBe('epicfight');
    expect(c.entities.finalAttributedFrame).toBeUndefined();
  });

  it('明确依赖版本冲突优先于下游缺类并回选依赖行', () => {
    const log = [
      "Mod ID: 'compixel', Requested by: 'beyonddimensions', Expected range: '[0.1.12,0.2)', Actual version: '0.2.0'",
      'Caused by: java.lang.NoClassDefFoundError: com.ccr4ft3r.lightspeed.startup.compat.ResourceLocationLookupSupport',
    ].join('\n');
    const extracted = extractEntities(log);
    const chain = { nodes: [], rootCause: null, scene: {} };
    const reconciled = applyFinalEvidence({ ...extracted, type: 'missing_class' }, chain, log, { outcome: 'unknown', launchState: 'unknown' });
    expect(reconciled.type).toBe('version_mismatch');
    expect(reconciled.modId).toBe('beyonddimensions');
    expect(reconciled.depId).toBe('compixel');
    expect(reconciled.missingClass).toBeUndefined();
    expect(alignRootCause(chain, reconciled, log).lineNo).toBe(1);
  });

  it('最终 NPE 保留已确认的按键模组类型与方案', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.client.multiplayer.ClientPacketListener.m_104910_()" because the return value of "net.minecraft.client.Minecraft.m_91403_()" is null',
      '\tat net.mcreator.rusticengineer.init.RusticEngineerModKeyMappings$4.keyPressed(RusticEngineerModKeyMappings.java:20)',
      '\tat net.minecraft.client.KeyMapping.m_90837_(KeyMapping.java:10)',
      '\t\tRustic Engineer 1.0 (rusticengineer)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('keymapping_npe');
    expect(buildSolution({}, c.entities).fault).toContain('Rustic Engineer');
  });

  it('JAVA_11 兼容级别失败保留专用分类', () => {
    const log = [
      'MixinInitialisationError: Error initialising mixin config pixelmon_backport.mixins.json',
      'Caused by: java.lang.IllegalArgumentException: The requested compatibility level JAVA_11 could not be set. Level is not supported by the active JRE or ASM version (Java 1.8, ASM 9.6 (ASM10_EXPERIMENTAL))',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('mixin_compat_java');
    expect(c.entities.suspectPage).toBe('mixin-compatibility-level');
  });

  it('启动要求胜出后不残留早期 JEI 缺类字段', () => {
    const e = extractEntities([
      'Caused by: java.lang.NoClassDefFoundError: mezz.jei.api.search.ISearchStorageFactory',
      'The unmet requirement is: "NeedsMoreMemory".',
      'messageBody: requires at least 4GB but you appear to be allocating 2.5GB',
    ].join('\n'));
    expect(e.type).toBe('launch_requirement');
    expect(e.missingClass).toBeUndefined();
    expect(e.missingCallerMod).toBeUndefined();
  });

  it('依赖类型即使没有结构化节点也回选直接证据行', () => {
    const text = [
      "Mod ID: 'tacz', Requested by: 'taczadditions', Expected range: '[1.2.0,)', Actual version: '1.1.8-hotfix'",
      "Mod ID: 'searchables', Requested by: 'controlling', Expected range: '[1.0.1,)', Actual version: '[MISSING]'",
    ].join('\n');
    expect(alignRootCause({ nodes: [], rootCause: null, scene: {} }, {
      type: 'version_mismatch', depIssues: [{ id: 'tacz', modId: 'taczadditions' }],
    }, text).lineNo).toBe(1);
    expect(alignRootCause({ nodes: [], rootCause: null, scene: {} }, {
      type: 'missing_dep', dependencyIssues: [{ requester: 'controlling', target: 'searchables' }],
    }, text).lineNo).toBe(2);
  });

  it('native 方案使用真实模组 ID 与显示名', () => {
    const e = extractEntities([
      'Caused by: java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
      '\tat knot//com.ishland.fabric.rsls.RSLSInjectorLWJGL.<clinit>(RSLSInjectorLWJGL.java:63)',
      '\t\trsls: Raise Sound Limit Simplified 1.1.15',
    ].join('\n'));
    const s = buildSolution({}, { ...e, finalAttributedMod: 'rsls', nativeCallerName: 'Raise Sound Limit Simplified' });
    expect(s.fault).toContain('rsls（Raise Sound Limit Simplified）');
  });

  it('同次启动的重复 launcher 日志不丢弃更早的 hs_err', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# Time: 2026-01-01 20:15:02',
      '# EXCEPTION_ACCESS_VIOLATION (0xc0000005)',
      'j net.mehvahdjukaar.amendments.events.behaviors.DyeBehavior.appliesToItem(DyeBehavior.java:10) amendments@1.0',
      '===== launcher_log.txt =====',
      '[20:12:36] [main/INFO]: Setting user: demo',
      '[20:13:07] [main/INFO]: Setting user: demo',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    expect(detectLaunchState(log)).toBe('failed');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('native_crash');
    expect(c.entities.finalAttributedMod).toBe('amendments');
    expect(c.rootCause.raw).toContain('DyeBehavior');
  });

  it('Vulkan 设备内存耗尽使用 GPU OOM 方案和直接证据', () => {
    const log = [
      'Caused by: java.lang.IllegalStateException: VK_ERROR_OUT_OF_DEVICE_MEMORY: Failed to create image',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('gpu_oom');
    expect(c.rootCause.raw).toContain('VK_ERROR_OUT_OF_DEVICE_MEMORY');
    expect(buildSolution({}, c.entities).evidence).toContain('VK_ERROR_OUT_OF_DEVICE_MEMORY');
  });

  it('后台下载取消不覆盖已识别的 NoSuchMethodError 根因', () => {
    const log = [
      'Caused by: java.lang.NoSuchMethodError: ConfigNoise.smootherScaling()',
      '[Server thread/INFO]: demo logged in with entity id 1',
      '[Play Thread/INFO]: java.io.InterruptedIOException: Music download cancelled',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.outcome).toBe('launched');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.rootCause.raw).toContain('NoSuchMethodError');
  });

  it('数据解析 root 与方案采用同一条 configError', () => {
    const log = [
      'Failed to parse data from network for GUN_DATA nmw3:renetti_data',
      'com.google.gson.JsonSyntaxException: Expected an int but was 931.5 at path $.burst_data.bpm',
      'Failed to parse data from network for GUN_INDEX nmw3:renetti',
      'com.google.gson.JsonParseException: there is no corresponding data file',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.rootCause.raw).toContain('there is no corresponding data file');
    expect(buildSolution({}, c.entities).evidence).toContain(c.rootCause.raw);
  });

  it('最终 NPE 确认模组后方案不再声称归属未知', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'java.lang.NullPointerException: Initializing game',
      '\tat com.github.tartaricacid.touhoulittlemaid.client.download.InfoGetManager.onResourceReload(InfoGetManager.java:10)',
      '\t- tartaricacid 1.0',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.finalAttributedMod).toBe('tartaricacid');
    expect(c.entities.runtimeModConfirmed).toBe(true);
    expect(buildSolution({}, c.entities).fault).toContain('tartaricacid');
  });

  it('BBS 外部打开程序失败不描述为启动器文件权限', () => {
    const log = [
      '[Render thread/ERROR]: java.io.IOException: Cannot run program "kde-open": (error=13), Permission denied',
      '\tat mchorse.bbs_mod.ui.utils.UIUtils.runSysCommand(UIUtils.java:20)',
      '[Server thread/INFO]: demo logged in with entity id 1',
      '[Server thread/INFO]: Stopping!',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.outcome).toBe('launched');
    expect(c.entities.externalCommandFailed).toBe(true);
    const s = buildSolution({}, c.entities);
    expect(s.fault).toContain('BBS');
    expect(s.evidence).toContain('游戏已经进入世界');
    expect(s.fault).not.toContain('启动器无法访问文件');
  });

  it('注册表 NPE 保留真实注册项、归属和 crash 终态', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'java.lang.NullPointerException: Registry Object not present: xiaoxiang_cultivation:spell_book_void_transfer',
      '\tat xiaoxiang_cultivation.SpellBook.onConstruct(SpellBook.java:20) [xiaoxiang_cultivation:1.0]',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('registry_object_missing');
    expect(c.entities.regObject).toBe('xiaoxiang_cultivation:spell_book_void_transfer');
    expect(c.entities.finalAttributedMod).toBe('xiaoxiang_cultivation');
    expect(c.outcome).toBe('crashed');
    expect(buildSolution({}, c.entities).fault).toContain('spell_book_void_transfer');
  });

  it('兼容层变换 Main 时，缺失自身 API 类不归因 Minecraft', () => {
    const log = [
      '\tUCHIJAAAAAAAAA\tcustomskinloader{14.21.1} [CustomSkinLoader] (customskinloader.jar)',
      'Caused by: java.lang.NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1',
      '\tat TRANSFORMER/minecraft@1.21/net.minecraft.client.main.Main.main(Main.java:217)',
      'Caused by: java.lang.ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V1',
      'Failed to wait for future Mod Construction',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.modId).toBe('customskinloader');
    expect(c.solution.fault).toContain('customskinloader 的自身兼容类');
    expect(c.solution.fault).not.toContain('minecraft 与 customskinloader');
  });

  it('缺失类包段含 Mod ID 时按完整类路径归属，不把 com 当模组', () => {
    const log = [
      'lightspeed-1.20.1-2.0.15.jar | lightspeed | 1.20.1-2.0.15 | FORGE',
      'Caused by: java.lang.NoClassDefFoundError: com/ccr4ft3r/lightspeed/startup/compat/ResourceLocationLookupSupport',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.resources.ResourceLocation.m_135835_(ResourceLocation.java)',
      'Caused by: java.lang.ClassNotFoundException: com.ccr4ft3r.lightspeed.startup.compat.ResourceLocationLookupSupport',
      'Failed to wait for future Mod Construction',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.modId).toBe('lightspeed');
    expect(c.solution.fault).toContain('lightspeed 的自身兼容类');
    expect(c.solution.fault).not.toContain('com 的自身兼容类');
  });

  it("MCEF 的 Can't load library 路径使用 MCEF 专用方案", () => {
    const log = [
      "java.lang.UnsatisfiedLinkError: Can't load library: C:\\instance\\mods\\mcef-libraries\\windows_amd64\\d3dcompiler_47.dll",
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.mcef).toBe(true);
    expect(c.solution.fault).toContain('MCEF');
    expect(c.solution.evidence).toContain('d3dcompiler_47.dll');
  });

  it('hs_err 带模块名的 Java 方法帧优先于裸地址并保留模组', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# EXCEPTION_ACCESS_VIOLATION (0xc0000005)',
      '# Problematic frame:',
      '# j  net.mehvahdjukaar.amendments.events.behaviors.DyeBehavior.appliesToItem(Lnet/minecraft/world/item/Item;)Z+8 amendments@{MINECRAFT_USERNAME}.20',
      'C  0x0000019a05e437e8',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.rootCause.lineNo).toBe(4);
    expect(c.entities.finalAttributedMod).toBe('amendments');
    expect(c.solution.fault).toContain('amendments 的 Java 方法');
    expect(c.solution.evidence).not.toContain('JVM 外的原生代码崩溃');
  });

  it('Problematic frame 只有其它线程帧时保留当前线程信号行', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# SIGSEGV (0xb) at pc=0x71a50fd11c, pid=3267, tid=3716',
      '# Problematic frame:',
      'V[thread 4849 also had an error]',
      'V  [libjvm.so+0xad211c]',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.rootCause.lineNo).toBe(2);
    expect(c.entities.nativeFrameMissing).toBe(true);
    expect(c.solution.fault).toContain('当前线程崩溃帧缺失');
    expect(c.solution.evidence).toContain('不能借用');
  });

  it('GUI 工厂缺类覆盖早期 ASM 警告，本地服务器登录不算客户端启动', () => {
    const log = [
      '[Client thread/ERROR]: Unable to read a class file correctly',
      'java.lang.IllegalArgumentException',
      '\tat org.objectweb.asm.ClassReader.<init>(ClassReader.java:1)',
      '[Sound Library Loader/INFO]: Sound engine started',
      '[Client thread/ERROR]: A critical error occurred instantiating the gui factory for mod ironbackpacks',
      'java.lang.ClassNotFoundException: main.ironbackpacks.client.gui.ConfigGuiFactory',
      '\tat net.minecraft.launchwrapper.LaunchClassLoader.findClass(LaunchClassLoader.java:191)',
      'Caused by: java.lang.NullPointerException',
      '\tat net.minecraft.launchwrapper.LaunchClassLoader.findClass(LaunchClassLoader.java:182)',
      '[Server thread/INFO]: demo logged in with entity id 1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.outcome).toBe('unknown');
    expect(c.launchState).toBe('failed');
    expect(c.entities.type).toBe('missing_class');
    expect(c.entities.modId).toBe('ironbackpacks');
    expect(c.rootCause.raw).toContain('ConfigGuiFactory');
    expect(c.solution.fault).toContain('GUI 工厂类缺失');
  });

  it('单一依赖冲突不虚构多模组互斥，同版本 Fix 不当升级指令', () => {
    const single = buildSolution({}, {
      type: 'dep_version_mismatch', dependencyIssues: [{ requester: 'jei', requesterName: 'jei', target: 'mezz_config', targetName: 'mezz_config', range: '>=0.6.10 <1.0.0', actual: '0.6.8', relation: 'requires' }],
      fixReplace: [{ id: 'mezz_config', from: '0.6.8', want: '0.6.10' }],
    });
    expect(single.fault).toBe('mezz_config 版本不满足 jei 的要求');
    expect(single.notes.join('')).toContain('不能据此虚构多个模组互斥');
    const same = buildSolution({}, {
      type: 'dep_version_mismatch', dependencyIssues: [{ requester: 'sodium', target: 'iris', range: '<=1.11.4', actual: '1.11.4', relation: 'breaks' }],
      fixReplace: [{ id: 'sodium', name: 'Sodium', from: '0.9.4', want: '0.9.4' }],
    });
    expect(same.fault).toContain('同版本替换');
    expect(same.steps.join('') + same.notes.join('')).toContain('不要按原样重装');
  });

  it('计算着色器方案引用真实 ERROR 行和着色器名称', () => {
    const log = [
      'java.lang.IllegalStateException: Shader "acceleratedrendering:core_block_quad_culling" failed to compile because of the following errors: Compute shader failed to compile with the following errors:',
      'ERROR: 0:1: error(#132) Invalid shader version number',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.shaderMod).toBe('acceleratedrendering');
    expect(c.solution.evidence).toContain('Invalid shader version number');
    expect(c.solution.evidence).toContain('acceleratedrendering:core_block_quad_culling');
  });

  it('模型解析方案使用离异常最近的模型资源，不取更早无关模型', () => {
    const log = [
      '[Worker/ERROR]: Failed to load model minecraft:models/grudbone.json',
      '[Worker/ERROR]: com.google.gson.JsonParseException: old unrelated parse failure',
      '[Worker/ERROR]: Failed to load model mowziesmobs:models/block/diamond_grottol.json',
      '[Worker/ERROR]: com.google.gson.JsonParseException: for LLibrary bug not putting particle into textures set is not valid resource location',
      '\tat net.minecraft.client.renderer.block.model.BlockModel$Deserializer.deserialize(BlockModel.java:356)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.modelResource).toBe('mowziesmobs:models/block/diamond_grottol.json');
    expect(c.solution.fault).toContain('mowziesmobs:models/block/diamond_grottol.json');
    expect(c.solution.fault).not.toContain('grudbone');
  });

  it('依赖冲突后仍执行目标启动时只判启动阻塞，不补写崩溃终态', () => {
    const log = [
      "Mod ID: 'compixel', Requested by: 'beyonddimensions', Expected range: '[0.1.12,0.2)', Actual version: '0.2.0'",
      '[main/INFO]: Launching target \'fmlclient\'',
      '[main/INFO]: Transformed ModLauncher target net.minecraft.client.main.Main',
    ].join('\n');
    expect(detectOutcome(log)).toBe('unknown');
    // Launching target 只是加载阶段标记，没有进程退出或致命终止证据。
    expect(detectLaunchState(log)).toBe('unknown');
  });
});

describe('日志审计第 7 批回归', () => {
  it('裸 NPE 可作为最终根因，业务帧归属不依赖异常消息', () => {
    const log = [
      '==================== Mods ====================',
      'transition-1.0.jar | transition | 1.0 | FABRIC',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.util.concurrent.ExecutionException: java.lang.NullPointerException',
      'Caused by: java.lang.NullPointerException',
      '\tat dev.tr7zw.transition.mc.GeneralUtil.getResourceLocation(GeneralUtil.java:10)',
      '\tat dev.tr7zw.transition.mc.GeneralUtil.getResourceLocation(GeneralUtil.java:11)',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.rootCause.lineNo).toBe(6);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.entities.finalAttributedMod).toBe('transition');
    expect(c.solution.evidence).toContain('GeneralUtil.getResourceLocation');
  });

  it('模块重复导出包不保留未点名 jar 的模组归属', () => {
    const log = [
      'curios-1.0.jar | Curios API | curios | 1.0 | NEOFORGED',
      'java.lang.module.ResolutionException: Modules sodium_service and sodium export package net.caffeinemc.mods.sodium.client.platform.unix to module GraphLib3',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('module_split_package');
    expect(c.entities.modId).toBeUndefined();
    expect(c.entities.finalAttributedMod).toBeUndefined();
    expect(c.solution.evidence).toContain('sodium_service');
  });

  it('模块名冲突不能猜测最近加载的渲染模组', () => {
    const log = [
      'fabric_rendering_fluids_v1-1.0.jar | Rendering Fluids | fabric_rendering_fluids_v1 | 1.0 | NEOFORGED',
      'java.lang.module.ResolutionException: Module mixinextras.neoforge reads more than one module named Essential._1.neoforge._1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('module_name_conflict');
    expect(c.entities.modId).toBeUndefined();
    expect(c.solution.fault).toContain('Essential._1.neoforge._1');
  });

  it('ExceptionInInitializerError 中的 liblwjgl 失败归为原生库而非旧 SDL 缺类', () => {
    const log = [
      '[Render thread/ERROR]: java.lang.NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform',
      'Caused by: java.lang.ExceptionInInitializerError: Exception java.lang.UnsatisfiedLinkError: Failed to locate library: liblwjgl.so [in thread "main"]',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('native_lib');
    expect(c.entities.libName).toBe('liblwjgl.so');
    expect(c.rootCause.raw).toContain('liblwjgl.so');
  });

  it('JNA 临时库失败归启动器运行时，不冒充模组', () => {
    const log = [
      'FCL Version Code: 1350',
      '[main/ERROR]: java.lang.UnsatisfiedLinkError: /cache/fclauncher/jna/jna123.tmp: dlopen failed: library "libc.so.6" not found: needed by /cache/fclauncher/jna/jna123.tmp',
      '\tat net.neoforged.fml.startup.Client.main(Client.java:1)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('mobile_libc_jna');
    expect(c.entities.jnaLib).toBe('libc.so.6');
    expect(c.entities.libMod).toBeUndefined();
    expect(c.solution.fault).toContain('JNA');
    expect(c.solution.fault).not.toContain('入口模组');
  });

  it('最终 SDL 缺类不被早期 Cacio premain 缺类覆盖', () => {
    const log = [
      'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
      '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:1)',
      '---- Minecraft Crash Report ----',
      'Caused by: java.lang.ClassNotFoundException: org/lwjgl/sdl/SDL',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('missing_class');
    expect(c.entities.missingClass).toBe('org.lwjgl.sdl.SDL');
    expect(c.entities.finalAttributedMod).toBeUndefined();
    expect(c.rootCause.lineNo).toBe(4);
    expect(c.solution.fault).toContain('LWJGL');
    expect(c.solution.evidence).not.toContain('SurfaceManagerFactory');
    expect(c.solution.notes.join(' ')).toContain('最终报告点名 SDL/SDLPlatform');
  });

  it('最终 Cacio premain 缺类有独立代理不兼容方案', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
      '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:1)',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('jvm_agent_incompatible');
    expect(c.solution.fault).toContain('Cacio');
  });

  it('最终 Unreported exception 的 NPE 覆盖此前字体包装异常', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Caused by: java.lang.IllegalStateException: Default font failed to load',
      '-- System Details --',
      '[Render thread/ERROR]: Unreported exception thrown!',
      'java.lang.NullPointerException: player is null',
      '\tat net.minecraft.client.player.LocalPlayer.m_6117_(LocalPlayer.java:1)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.rootCause.lineNo).toBe(5);
    expect(c.entities.finalAttributedMod).toBeUndefined();
    expect(c.solution.evidence).not.toContain('第 4 行 at ');
  });

  it('解析 fixAdd 时不为缺失前置生成占位版本 1', () => {
    const log = [
      '[main/INFO]: Reason: [HARD_DEP elytraslot 6.4.4+1.20.1 {depends trinkets @ [*]}]',
      '[main/INFO]: Fix: add [add:trinkets 1 ([(,)])], remove [], replace []',
    ].join('\n');
    expect(parseFixAdd(log)).toEqual(['trinkets 任意版本']);
    const c = analyzeLog(model, log, entries);
    expect(c.solution.evidence).not.toContain('trinkets 1');
  });

  it('ModLoadingException 正文优先于同名加载器栈帧', () => {
    const log = [
      '[Render thread/FATAL]: Error during pre-loading phase',
      'net.minecraftforge.fml.ModLoadingException: Failed to create secure jar for "/mods/jei-1.21.1-fabric.jar" - Invalid module-info',
      '\tat net.minecraftforge.fml.ModLoadingException.lambda$fromEarlyException$0(ModLoadingException.java:50) ~[fmlcore.jar:1]',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.rootCause.lineNo).toBe(2);
    expect(c.entities.modJar).toBe('jei-1.21.1-fabric.jar');
    expect(c.solution.evidence).toContain('jei-1.21.1-fabric.jar');
  });

  it('最终原生崩溃清除早期模组残留，并读取无 # 的信号模块', () => {
    const log = [
      'voxelvitality-1.0.jar | Voxel Vitality | voxelvitality | 1.0 | FABRIC',
      '   SIGSEGV: 0x1234 in libjvm.so+14029044, mask=0x0, flags=SA_RESTART',
      '# Problematic frame:',
      '# C  0x000001f776fbf9dc',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.outcome).toBe('crashed');
    expect(c.entities.type).toBe('native_crash');
    expect(c.entities.finalAttributedMod).toBeUndefined();
    expect(c.entities.modId).toBeUndefined();
    expect(c.solution.fault).not.toContain('voxelvitality');
  });

  it('可恢复 shader 编译失败保留 warning 终态', () => {
    const log = [
      '[Render thread/ERROR]: Compute shader minecraft:core/gui is not supported',
      '[Render thread/INFO]: disabling shaders',
      'net.irisshaders.iris.gl.shader.ShaderCompileException: Link failed because of invalid fragment shader.',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.outcome).toBe('launched');
    expect(c.entities.type).toBe('shader');
    expect(c.solution.fault).toContain('回退');
    expect(c.solution.evidence).toContain('ShaderCompileException');
  });

  it('窗口初始化超时保留图形窗口归属', () => {
    const log = [
      '[pool-2-thread-1/ERROR]: ERROR DISPLAY',
      'Failed to initialize graphics window with current settings',
      'Timed out trying to setup the Game Window',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('window_init_timeout');
    expect(c.solution.fault).toContain('窗口初始化超时');
  });

  it('损坏模组资源优先于后续注册表连锁失败', () => {
    const log = [
      '==================== Mods ====================',
      'armorchroma-1.0.jar | armorchroma | 1.0 | FABRIC',
      'Caused by: java.lang.RuntimeException: Missing fallback icons. The mod is damaged',
      '\tat dev.tr7zw.armorchroma.ReloadListener.onReload(ReloadListener.java:10)',
      'Caused by: java.lang.IllegalStateException: Failed to load registries due to errors',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('damaged_mod_assets');
    expect(c.entities.finalAttributedMod).toBe('armorchroma');
    expect(c.solution.evidence).toContain('Missing fallback icons');
  });

  it('render pipeline 缺失回选真实编译诊断', () => {
    const log = [
      "Couldn't compile vertex shader for pipeline (minecraft:core/gui)",
      'Invalid #version directive',
      'java.lang.IllegalStateException: Failed to find or load pipeline minecraft:pipeline/gui_default',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('render_pipeline_missing');
    expect(c.entities.pipelineId).toBe('minecraft:pipeline/gui_default');
    expect(c.solution.evidence).toContain('Invalid #version');
  });

  it('资源包元数据回退是可恢复警告，不因退出码升级为崩溃', () => {
    const log = [
      'com.google.gson.JsonParseException: Pack declares support for version newer than 64, but is missing mandatory fields min_format and max_format',
      'Error reading pack metadata, attempting fallback type',
      'Process exited with status: exit code: 1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('resource_pack_metadata');
    expect(c.solution.evidence).toContain('可恢复');
  });

  it('第 8 批：无最终异常的 authorList 类型错误降为元数据警告', () => {
    const log = [
      'com.google.gson.JsonSyntaxException: java.lang.IllegalStateException: Expected BEGIN_ARRAY but was STRING at path $.authorList',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('mod_metadata');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.solution.fault).toContain('authorList');
    expect(c.solution.notes.join('')).not.toContain(' eating 是崩溃模组');
  });

  it('第 8 批：非最终 NoSuchFieldException 绑定原句并保持 warning', () => {
    const log = [
      '[modloading-worker-0/INFO]: [com.xiris.mountainspoem.init.MountainsPoemModBiomes:<clinit>:43]: java.lang.NoSuchFieldException: parameters',
      '[Render thread/INFO]: Invalid path in pack: mountains_poem:textures/item/broken.png, ignoring',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('linkage');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.rootCause.lineNo).toBe(1);
    expect(c.solution.evidence).toContain('MountainsPoemModBiomes');
    expect(c.solution.evidence).not.toContain('Invalid path');
  });

  it('第 8 批：注册项业务帧优先于通用注册 API 帧', () => {
    const log = [
      'bakery-forge-2.0.3.jar | Bakery | bakery | 2.0.3 | FORGE',
      'architectury-forge-9.2.14.jar | Architectury | architectury | 9.2.14 | FORGE',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: Value missing: bakery:small_cooking_pot@minecraft:block_entity_type',
      '\tat dev.architectury.registry.registries.forge.RegistrarManagerImpl$ForgeBackedRegistryImpl$2.get(RegistrarManagerImpl.java:1)',
      '\tat net.satisfy.bakery.block.entity.SmallCookingPotBlockEntity.<init>(SmallCookingPotBlockEntity.java:1) ~[bakery-forge-2.0.3.jar:?]',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('registry_object_missing');
    expect(c.entities.modId).toBe('bakery');
    expect(c.entities.finalAttributedFrame).toContain('SmallCookingPotBlockEntity');
    expect(c.solution.steps.join('')).not.toContain('先暂时移出 architectury');
  });

  it('第 8 批：无法读取的 coremod jar 优先于加载器包装缺类', () => {
    const log = [
      '[main/ERROR]: Unable to read the jar file CodeChickenLib-1.7.10-1.1.1.99-universal.jar - ignoring',
      'java.io.FileNotFoundException: missing/CodeChickenLib-1.7.10-1.1.1.99-universal.jar (No such file or directory)',
      'java.lang.NoClassDefFoundError: codechicken/lib/asm/ASMInit',
      '\tat codechicken.nei.asm.NEICorePlugin.<init>(NEICorePlugin.java:1) ~[NotEnoughItems-1.7.10.jar:?]',
      '\tat cpw.mods.fml.relauncher.CoreModManager.loadCoreMod(CoreModManager.java:1)',
      'Caused by: java.lang.NullPointerException',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('mod_file_missing');
    expect(c.rootCause.lineNo).toBe(1);
    expect(c.solution.fault).toContain('CodeChickenLib');
    expect(c.solution.steps.join('')).toContain('NEI');
  });

  it('第 8 批：配方 ID 保留完整路径并核对引用提供方', () => {
    const log = [
      'Parsing error loading recipe farmersdelight:cooking/sweet_rice: com.google.gson.JsonParseException: Unknown registry key in ResourceKey[minecraft:root / minecraft:item]: casualnessdelight:sweet_rice',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.recipeId).toBe('farmersdelight:cooking/sweet_rice');
    expect(c.solution.evidence).toContain('farmersdelight:cooking/sweet_rice');
    expect(c.solution.steps[0]).toContain('提供');
  });

  it('第 8 批：instrumentation 保护资源错误不指导重下 jar', () => {
    const log = [
      'Could not execute entrypoint stage main due to an error: provided by \'blockdelta\'',
      'Caused by: java.lang.Throwable: Mod initialization failed',
      'Caused by: java.io.IOException: Protected resources are unavailable with Java instrumentation',
      '\tat com.modrinth.theseus.MinecraftLaunch.relaunch(MinecraftLaunch.java:90) [theseus.jar:?]',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('ioexception');
    expect(c.solution.fault).toContain('instrumentation');
    expect(c.solution.steps.join('')).not.toContain('备份后重新下载');
    expect(c.entities.finalAttributedFrame || '').not.toContain('com.modrinth.theseus');
  });

  it('第 8 批：CoFHCore 版本检查 NPE 使用真实初始化帧', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'Caused by: java.lang.NullPointerException',
      '\tat cofh.asm.LoadingPlugin.versionCheck(LoadingPlugin.java:112) ~[CoFHCore-%5B1.7.10%5D3.1.2-325.jar:?]',
      '\tat cofh.asm.LoadingPlugin.<clinit>(LoadingPlugin.java:76) ~[CoFHCore-%5B1.7.10%5D3.1.2-325.jar:?]',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.entities.modId).toBe('cofh_core');
    expect(c.solution.fault).toContain('版本检查');
    expect(c.solution.evidence).toContain('versionCheck');
  });

  it('第 8 批：最终 Mixin 缺类证据不被 Sodium 配置包装覆盖', () => {
    const log = [
      "Sodium's config could not be found. Using default config.",
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      'MagicConchItemMixin from mod kaleidoscope_cavescookery',
      'Attach error: target class was not found',
      'Exception message: java.lang.ClassNotFoundException: com.github.alexmodguy.alexscaves.server.enchantment.ACEnchantmentHelper',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('mixin');
    expect(c.entities.modId).toBe('kaleidoscope_cavescookery');
    expect(c.rootCause.raw).toContain('ACEnchantmentHelper');
    expect(c.rootCause.lineNo).toBe(7);
  });

  it('第 8 批：Java 环境阻塞优先且不把 Java 版本当作依赖版本', () => {
    const log = [
      '[main/INFO]: Reason: [HARD_DEP balm 1.0 {depends java @ [>=21]}, HARD_DEP fabric-api 1.0 {depends java @ [>=21]}, HARD_DEP ftblibrary 1.0 {depends geckolib @ [>=5.4.5 <6]}, HARD_DEP needsofnature 1.0 {depends geckolib @ [>=5.4.5 <6]}]',
      "模组 'Balm' (balm) 1.0 需要 'OpenJDK 64-Bit Server VM' (java) 的 21 及以上版本，但已经安装了的版本 8 不对！",
      "模组 'FTB Library' (ftblibrary) 1.0 需要 geckolib 的 从 5.4.5（含）到 6（不含）的任意版本，但没有安装它！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('env_version_mismatch');
    expect(e.javaReqs.length).toBeGreaterThan(0);
    const s = buildSolution('', e);
    expect(s.steps.join('')).toContain('geckolib');
    expect(s.steps.join('')).not.toContain('当前版本 8');
  });

  it('第 8 批：实体 tick 并发修改不把实体 ID 当责任模组', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'java.util.ConcurrentModificationException',
      '\tat java.util.LinkedHashMap$LinkedHashIterator.nextNode(LinkedHashMap.java:1)',
      '\tat net.ripples_of_the_past.EntityGoalTicker.tick(EntityGoalTicker.java:1)',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('ticking_entity');
    expect(c.solution.fault).toContain('不能确定责任模组');
    expect(c.solution.steps.join('')).toContain('不要仅凭');
    expect(c.solution.steps.join('')).not.toContain('清理实体。');
  });

  it('第 8 批：声音任务 NPE 使用原版音效帧而非 runGameLoop', () => {
    const log = [
      'Error executing task',
      'java.util.concurrent.ExecutionException: java.lang.NullPointerException',
      '\tat java.util.concurrent.FutureTask.report(Unknown Source)',
      '\tat net.minecraft.client.Minecraft.runGameLoop(Minecraft.java:1)',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'Caused by: java.lang.NullPointerException',
      '\tat net.minecraft.client.audio.PositionedSoundRecord.<init>(SourceFile:34)',
      '\tat net.minecraft.client.WorldClient.playSound(WorldClient.java:1)',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.runtimeFrame).toContain('PositionedSoundRecord.<init>');
    expect(c.solution.fault).toContain('音效');
    expect(c.solution.evidence).not.toContain('runGameLoop');
    expect(c.solution.evidence).not.toContain('；；');
  });

  it('第 8 批：环境要求优先并保留次级依赖处理步骤', () => {
    const e = extractEntities([
      "模组 'Balm' (balm) 需要 'OpenJDK 64-Bit Server VM' (java) 的 21 及以上版本，但已经安装了的版本 8 不对！",
      "模组 'NeedsOfNature' (needsofnature) 需要 geckolib 的 从 5.4.5（含）到 6（不含）的任意版本，但没有安装它！",
    ].join('\n'));
    e.type = 'env_version_mismatch';
    e.reqs = [{ name: 'Balm', id: 'balm', target: 'Java', range: '[21,)', actual: '8' }];
    e.depIssues = [{ id: 'geckolib', modId: 'needsofnature', range: '>=5.4.5 <6', actual: '8', missing: false }];
    const s = buildSolution('', e);
    expect(s.steps.join('')).toContain('Java');
    expect(s.steps.join('')).toContain('geckolib');
    expect(s.steps.join('')).not.toContain('当前版本 8');
  });

  it('第 8 批：单一依赖冲突证据压过后续 shader 错误', () => {
    const log = [
      "Mod ID: 'iris', Requested by: 'sodium', Expected range: '[1.12.1,)', Actual version: '1.11.7+mc26.3'",
      "[main/ERROR]: Missing uniform 'tex' in shader 'GlProgram{color@6}'",
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('version_mismatch');
    expect(c.rootCause.lineNo).toBe(1);
    expect(c.rootCause.raw).toContain("Requested by: 'sodium'");
    const incompatible = analyzeLog(model, [
      'Mod resolution failed',
      'Incompatible mods found!',
      "Mod 'sodium' is incompatible with 'iris', versions: '(,1.12.1)'; Version found: '1.11.7+mc26.3'",
      "Mod sodium is incompatible with iris below 1.12.1",
      "Currently, iris is 1.11.7+mc26.3",
      "[main/ERROR]: Missing uniform 'tex' in shader 'GlProgram{color@6}'",
    ].join('\n'), entries);
    expect(incompatible.rootCause.lineNo).toBe(3);
    expect(incompatible.rootCause.raw).toContain("incompatible with 'iris'");
  });

  it('第 9 批：hs_err arena 原生 OOM 不被后续 Java 缓冲区 OOM 覆盖', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# Out of Memory Error (arena.cpp:211), pid=1, tid=2',
      '# Native memory allocation (mmap) failed to map 4096 bytes',
      'java.lang.OutOfMemoryError: Failed to resize buffer',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('native_oom');
    expect(c.rootCause.raw).toContain('Native memory allocation');
  });

  it('第 9 批：SIGILL 与带行号的 GeckoLib hs_err 帧使用正确页面和归属', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# SIGILL (0x4) at pc=0x1234, pid=1, tid=2',
      '# Problematic frame:',
      '# J 71625 c2 software.bernie.geckolib.cache.object.GeoBone.render()V geckolib@4.8.4 (453 bytes)',
      '# C  [libjvm.so+0x1]',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('native_crash');
    expect(c.entities.suspectPage).toBe('hs-err-sigill');
    expect(c.rootCause.lineNo).toBe(4);
    expect(c.entities.modId).toBe('geckolib');
    expect(c.solution.fault).not.toContain('先查 software');
  });

  it('第 9 批：JaVET 本地库命名空间失败归 native_lib', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'java.lang.ExceptionInInitializerError',
      'Failed to initilize JaVET',
      'libjavet.so is not accessible for the namespace',
      'Caused by: java.lang.NoClassDefFoundError: com.caoccao.javet.interop.Loader',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('native_lib');
    expect(c.entities.libName).toBe('libjavet.so');
    expect(c.rootCause.lineNo).toBe(4);
  });

  it('第 9 批：注册表包装失败优先展示资源命名空间而非加载器包名', () => {
    const log = [
      '> Errors in registry minecraft:worldgen/biome:',
      'Failed to parse sekai:worldgen/biome/wonderland.json from pack fabric',
      '---- Minecraft Crash Report ----',
      'java.lang.IllegalStateException: Failed to load registries due to above errors',
      '\tat org.lwjgl.glfw.GLFWMouseButtonCallbackI.callback(GLFWMouseButtonCallbackI.java:1)',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('registry_parse_fail');
    expect(c.entities.modId).toBe('sekai');
    expect(c.rootCause.lineNo).toBe(2);
    expect(c.entities.finalAttributedFrame).toBeUndefined();
    expect(c.solution.fault).toContain('sekai');
    expect(c.solution.fault).not.toContain('minecraft');
    expect(c.solution.fault).not.toContain('fabric');
  });

  it('第 9 批：OpenGL map buffer 故障不归给启动器 mio 包装类', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'java.lang.IllegalStateException: Can\'t map buffer, opengl error 0',
      '\tat com.mojang.blaze3d.opengl.GlDevice.mapBuffer(GlDevice.java:1)',
      '\tat mio.Wrapper.main(Wrapper.java:12)',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('render_opengl_error');
    expect(c.entities.modId).toBeUndefined();
    expect(c.entities.finalAttributedFrame).toBeUndefined();
    expect(c.solution.notes.join('')).toContain('没有证据把责任归给业务模组');
  });

  it('第 9 批：多个必需依赖按最终请求方归属，可选依赖不覆盖它', () => {
    const log = [
      'Missing or unsupported mandatory dependencies:',
      "\tMod ID: 'vix', Requested by: 'invincible_dmc', Expected range: '[1.3.2,)', Actual version: '1.1.0'",
      'Unsupported installed optional dependencies:',
      "\tMod ID: 'wom', Requested by: 'dmcbp', Expected range: '[2.0.171,)', Actual version: '2.0.15'",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.depIssues).toHaveLength(1);
    expect(e.depIssues[0].modId).toBe('invincible_dmc');
    expect(e.secondaryDepIssues).toHaveLength(1);
    expect(e.secondaryDepIssues[0].id).toBe('wom');
  });

  it('第 9 批：重复必需依赖行去重且 root 请求方不是首条请求方', () => {
    const log = [
      'Missing or unsupported mandatory dependencies:',
      "\tMod ID: 'resourcefulconfig', Requested by: 'sodiumdynamiclights', Expected range: '[1.0,)', Actual version: '[MISSING]'",
      "\tMod ID: 'resourcefulconfig', Requested by: 'creeperoverhaul', Expected range: '[1.0.20,)', Actual version: '[MISSING]'",
      "\tMod ID: 'resourcefulconfig', Requested by: 'creeperoverhaul', Expected range: '[1.0.20,)', Actual version: '[MISSING]'",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.depIssues).toHaveLength(2);
    const root = { lineNo: 3, raw: log.split('\n')[2], kind: 'error', severity: 'error' };
    const reconciled = applyFinalEvidence({ ...e, type: 'version_mismatch' }, { nodes: [root], rootCause: root, scene: {} }, log, { outcome: 'failed', launchState: 'failed' });
    expect(reconciled.modId).toBe('creeperoverhaul');
    expect(alignRootCause({ nodes: [root], rootCause: root, scene: {} }, reconciled, log).lineNo).toBe(4);
  });

  it('第 9 批：Java 环境要求去重并显示当前与要求版本', () => {
    const log = [
      "模组 'C2ME' (c2me) 1.0 需要 'OpenJDK 64-Bit Server VM' (java) 的 25 及以上版本，但已经安装了的版本 21 不对！",
      "模组 'C2ME' (c2me) 1.0 需要 'OpenJDK 64-Bit Server VM' (java) 的 25 及以上版本，但已经安装了的版本 21 不对！",
    ].join('\n');
    const c = analyzeLog(model, log, [...entries, { id: '/error/mod-dependency-missing', title: '依赖缺失', url: '/forge', severity: 'blocking', fingerprints: ['需要'], aliases: [], keywords: [], exceptionClasses: [] }]);
    expect(c.entities.type).toBe('env_version_mismatch');
    expect(c.entities.javaReqs).toHaveLength(1);
    expect(c.top.title).toContain('当前 21');
    expect(c.top.title).toContain('25');
  });

  it('第 9 批：Realms 401 覆盖早期 Vulkan 探测但未确认正常启动', () => {
    const log = [
      '[Vulkan] Device missing capabilities',
      'com.mojang.realmsclient.exception.RealmsServiceException: Realms authentication error HTTP 401 Unauthorized',
      'Failed to parse into SignedJWT',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('auth_401');
    expect(c.entities.authHas401).toBe(true);
    expect(c.entities.signedJwt).toBe(true);
    expect(c.solution.notes.join('')).toContain('未确认游戏已正常启动');
    expect(c.solution.notes.join('')).not.toContain('启动状态正常');
  });

  it('第 9 批：Hyphen 转换初始化失败保留 RuntimeException 方案', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'java.lang.RuntimeException: Hyphen transformation failed',
      'Caused by: dev.notalpha.hyphen.HyphenException: ',
      'Cause: net.minecraft.client.render.model.json.Transformation.<init>(org.joml.Vector3f)',
      '-- System Details --',
      'Process exited with status: exit code: 1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('runtimeexception');
    expect(c.entities.hyphenFailure).toBe(true);
    expect(c.entities.suspectPage).toBe('runtimeexception');
  });

  it('第 9 批：最终 Unknown item 配方错误保留配方命名空间', () => {
    const log = [
      'Parsing error loading recipe example:item/broken',
      '---- Minecraft Crash Report ----',
      "java.lang.IllegalArgumentException: Unknown item 'missing:item'",
      '-- System Details --',
      'Process exited with status: exit code: 1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('recipe_parse');
    expect(c.entities.recipeId).toBe('example:item/broken');
    expect(c.entities.recipeMod).toBe('example');
    expect(c.solution.fault).not.toContain('JSON 语法');
  });

  it('第 9 批：Ticking entity 的 CME 保持实体阶段分类', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'java.util.ConcurrentModificationException',
      '\tat net.ripples_of_the_past.EntityGoalTicker.tick(EntityGoalTicker.java:1)',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('ticking_entity');
    expect(c.solution.fault).toContain('不能确定责任模组');
  });

  it('第 9 批：Embeddium 首帧 NPE 不被 Iris 后续帧覆盖', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: player is null',
      '\tat me.jellysquid.mods.sodium.client.gl.tessellation.TessellationBinding.forVertexBuffer(TessellationBinding.java:13) ~[embeddium-0.3.31+mc1.20.1.jar%23197!/:?] {re:classloading}',
      '\tat net.irisshaders.iris.pipeline.IrisPipeline.render(IrisPipeline.java:1)',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.modId).toBe('embeddium');
    expect(c.entities.finalAttributedFrame).toContain('TessellationBinding');
    expect(c.solution.fault).toContain('embeddium');
  });

  it('第 9 批：tacz 序列化 OOM 不归罪 Gson', () => {
    const log = [
      'java.lang.OutOfMemoryError: Java heap space',
      '\tat com.tacz.client.deserializer.GunDeserializer.deserialize(GunDeserializer.java:1) ~[tacz-1.0.0.jar]',
      '\tat com.google.gson.Gson.fromJson(Gson.java:1)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('oom');
    expect(c.entities.modId).toBe('tacz');
    expect(c.entities.oomContextMod).toBe('tacz');
  });

  it('第 9 批：重映射目录创建失败补充磁盘写入上下文', () => {
    const log = [
      '[main/ERROR]: Error remapping game jars',
      'java.nio.file.FileSystemException: /game/.cache/remapped: No space left on device',
      '\tat sun.nio.fs.UnixFileSystemProvider.createDirectory(UnixFileSystemProvider.java:1)',
      'Process exited with status: exit code: 1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('disk_full');
    expect(c.entities.diskWriteContext).toBe('游戏启动期重映射（remapping）');
  });

  it('第 9 批：Lithium 实体 tick 帧归属不被实体 ID 覆盖', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'java.lang.NullPointerException: Cannot invoke "net.caffeinemc.mods.lithium.common.block.entity.TickingBlockEntityWrapper.lithium$getLastTickTime()" because "lastTickTimeProvider" is null',
      '\tat net.minecraft.world.entity.Entity.handler$lithium$tick(Entity.java:1)',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.modId).toBe('lithium');
    expect(c.entities.finalAttributedMod).toBe('lithium');
  });

  it('第 9 批：Mixin WARN 不被后续模型文件缺失 WARN 覆盖', () => {
    const log = [
      '[Render thread/WARN]: Mixin apply for mod (unknown) failed mixins.epicfight.json:common.MixinCrossbowAttack from mod (unknown)',
      'org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Critical injection failure',
      '[Render thread/WARN]: java.io.FileNotFoundException: relics:models/item/horse_flute_broken.json',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('mixin');
    expect(c.rootCause.lineNo).toBe(2);
    expect(c.rootCause.raw).toContain('InvalidInjectionException');
  });

  it('第 9 批：LWJGL 本地 SDL 缺类不归给启动器包装类', () => {
    const log = [
      'Loading library LWJGL system',
      'Failed to get system info for SDL Platform',
      '---- Minecraft Crash Report ----',
      'Caused by: java.lang.ClassNotFoundException: org.lwjgl.sdl.SDL',
      '\tat com.fabricmc.loader.impl.launch.knot.KnotClient.main(KnotClient.java:1)',
      '\tat mio.Wrapper.main(Wrapper.java:12)',
      '-- System Details --',
    ].join('\n');
    const c = analyzeLog(model, log, [...entries, { id: '/error/missing-class', title: '缺类', url: '/forge', severity: 'blocking', fingerprints: ['ClassNotFoundException'], aliases: [], keywords: [], exceptionClasses: [] }]);
    expect(c.entities.type).toBe('missing_class');
    expect(c.entities.modId).toBeUndefined();
    expect(c.top.title).toBe('LWJGL SDL 本地运行时缺类');
  });

  it('第 9 批：重复 latest.log 不覆盖最终连接异常', () => {
    const log = [
      '[Render thread/ERROR]: java.net.ConnectException: Connection refused',
      'Process exited with status: exit code: 1',
      '[Render thread/ERROR]: java.net.ConnectException: Connection refused',
      'Process exited with status: exit code: 1',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('net_timeout');
    expect(c.rootCause.lineNo).toBe(3);
  });

  it('第 9 批：启动内存要求使用具体标题且配置缺失不误称写入失败', () => {
    const memory = analyzeLog(model, [
      "[Lightspeed/FATAL]: Can't launch the game as a requirement isn't met.",
      '[Lightspeed/INFO]: messageContent: NeedsMoreMemory',
      '[Lightspeed/INFO]: messageBody: Whoops! This pack requires at least 4GB but you appear to be allocating 3.5GB of RAM.',
      '[Lightspeed/FATAL]: The unmet requirement is: "NeedsMoreMemory".',
    ].join('\n'), entries);
    expect(memory.entities.type).toBe('launch_requirement');
    expect(memory.top.title).toContain('要求至少 4GB');
    const config = analyzeLog(model, [
      '[Render thread/INFO]: Sound engine started',
      '[Render thread/ERROR]: D:\\game\\config\\example.json (系统找不到指定的文件。)',
    ].join('\n'), [...entries, { id: '/error/mod-file-missing', title: '文件缺失', url: '/forge', severity: 'blocking', fingerprints: ['系统找不到指定的文件'], aliases: [], keywords: [], exceptionClasses: [] }]);
    expect(config.entities.type).toBe('config_io');
    expect(config.solution.fault).toBe('模组配置文件缺失，读取失败');
    expect(config.solution.notes.join('')).toContain('不能断言写入失败或磁盘已满');
  });

  it('第 9 批：Embeddium 滑杆非法范围不被 FancyMenu 的 Suspected Mod 覆盖', () => {
    const e = extractEntities([
      '---- Minecraft Crash Report ----',
      'java.lang.IllegalArgumentException: maximum value must be greater than the minimum value',
      '\tat me.jellysquid.mods.sodium.client.gui.options.SliderControl.<init>(SliderControl.java:1)',
      '\tat net.caffeinemc.mods.sodium.client.gui.FullscreenResolutionHelper.<init>(FullscreenResolutionHelper.java:1)',
      'Suspected Mods: FancyMenu (fancymenu)',
      '-- System Details --',
    ].join('\n'));
    e.type = 'suspected_mod'; e.modId = 'fancymenu';
    e.finalAttributedFrame = 'me.jellysquid.mods.sodium.client.gui.SliderControl.<init>';
    e.finalEvidence = { raw: 'java.lang.IllegalArgumentException: maximum value must be greater than the minimum value' };
    const s = buildSolution({}, e);
    expect(s.fault).toContain('Embeddium');
    expect(s.steps.join('')).toContain('不能仅凭 Suspected Mod');
  });

  it('第 9 批：最终方块颜色 Mixin 空值使用 Suspected Mod 而不是早期独立 Mixin', () => {
    const e = extractEntities('java.lang.IllegalArgumentException: No delegate exists for value null');
    Object.assign(e, { type: 'illegalargumentexception', modId: 'willow', finalAttributedFrame: 'example.WillowFoliageColorsMixin.getColor', finalEvidence: { raw: 'java.lang.IllegalArgumentException: No delegate exists for value null', severity: 'fatal' } });
    const s = buildSolution({}, e);
    expect(s.fault).toContain('willow');
    expect(s.notes.join('')).toContain('早期独立 Mixin 冲突不能覆盖这次最终归属');
  });

  it('第 9 批：音频 playing NPE 不把早期 OpenAL 失败当根因', () => {
    const e = extractEntities('java.lang.NullPointerException: player is null');
    Object.assign(e, { type: 'runtime_npe', finalAttributedFrame: 'net.minecraft.client.audio.sounds.bpx$a.playing(SourceFile:460)', finalEvidence: { raw: 'java.lang.NullPointerException: player is null' } });
    const s = buildSolution({}, e);
    expect(s.fault).toContain('具体责任模组未确认');
    expect(s.notes.join('')).toContain('Sound engine started');
  });

  it('第 9 批：JLI 与 liblwjgl 使用 Java/LWJGL 运行时方案', () => {
    const jli = extractEntities('java.lang.UnsatisfiedLinkError: no jli in java.library.path');
    Object.assign(jli, { type: 'native_lib', libName: 'libjli.so', finalEvidence: { raw: 'UnsatisfiedLinkError: libjli.so' } });
    expect(buildSolution({}, jli).fault).toContain('JLI');
    const lwjgl = { ...jli, libName: 'liblwjgl.so', libMod: undefined };
    const s = buildSolution({}, lwjgl);
    expect(s.fault).toContain('LWJGL');
    expect(s.steps.join('')).toContain('不要从其它架构包复制');
  });

  it('第 9 批：缓冲区 OOM 与 DFU 通用帧有独立方案', () => {
    const e = extractEntities('java.lang.OutOfMemoryError: Failed to resize buffer');
    Object.assign(e, { type: 'oom', bufferOom: true, finalEvidence: { raw: 'java.lang.OutOfMemoryError: Failed to resize buffer' } });
    const s = buildSolution({}, e);
    expect(s.fault).toContain('渲染缓冲区扩容失败');
    expect(s.notes.join('')).toContain('不能单独证明');
  });

  it('第 9 批：正常暂停保存不再判日志截断', () => {
    const e = extractEntities([
      '[Render thread/INFO]: Saving and pausing game',
      '[Render thread/INFO]: Saving chunks for level: ServerLevel[dimension]',
    ].join('\n'));
    expect(e.type).toBeUndefined();
    expect(e.cleanPause).toBe(true);
  });

  it('第 9 批：认证令牌与同日志 401 分开保留，网络方案引用最终原文', () => {
    const auth = { type: 'auth_warning', authHas401: true };
    const s = buildSolution({}, auth);
    expect(s.evidence).toContain('HTTP 401');
    expect(s.notes.join('')).toContain('分别保留');
    const net = { type: 'net_timeout', netError: 'ConnectException', finalEvidence: { raw: 'java.net.ConnectException: Connection refused: realms' } };
    expect(buildSolution({}, net).evidence).toBe('java.net.ConnectException: Connection refused: realms');
  });

  it('第 9 批：MixinExtras ClassCast 方案不归责 NeoForge 外层加载帧', () => {
    const e = extractEntities('java.lang.ClassCastException: cannot cast AnnotationNode to TypeNode');
    Object.assign(e, { type: 'class_cast', castFrame: 'com.llamalad7.mixinextras.neoforge.FactoryRedirectWrapperMixinTransformer.transform', finalEvidence: { raw: 'java.lang.ClassCastException: cannot cast AnnotationNode to TypeNode' } });
    const s = buildSolution({}, e);
    expect(s.fault).toContain('MixinExtras');
    expect(s.steps.join('')).toContain('mixinextras.neoforge');
    expect(s.steps.join('')).toContain('不能单独证明它是根因');
  });

  it('第 9 批：语言提供方版本要求进入多依赖处理步骤', () => {
    const e = extractEntities("Mod ID: 'kotlinforgefml', Requested by: 'example', Expected range: '[4.0,)', Actual version: '[MISSING]'");
    e.languageNeed = { provider: 'KotlinForForge', minimum: '4.0', actual: '3.12', requester: 'example' };
    e.type = 'version_mismatch';
    e.depIssues = [
      { id: 'kotlinforgefml', modId: 'example', range: '[4.0,)', actual: '3.12', missing: false },
      { id: 'fml', modId: 'other', range: '[47,)', actual: '46', missing: false },
    ];
    const s = buildSolution({}, e);
    expect(s.steps.join('')).toContain('语言提供方 KotlinForForge');
    expect(s.steps.join('')).toContain('当前 3.12');
  });

  it('第 10 批：最终反射崩溃不能被早期可恢复 NoSuchField 警告覆盖', () => {
    const log = [
      '[main/WARN]: java.lang.NoSuchFieldException: old field',
      '---- Minecraft Crash Report ----',
      'java.lang.NullPointerException: final failure',
      '\tat net.minecraft.client.Minecraft.tick(Minecraft.java:10)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.entities.warningOnly).toBe(false);
    expect(c.rootCause.raw).toContain('final failure');
  });

  it('第 10 批：最终异常切换家族时清理旧缺类、配置和模组归属', () => {
    const log = [
      '[main/ERROR]: ClassNotFoundException: old.missing.Class',
      '---- Minecraft Crash Report ----',
      'Caused by: com.google.gson.JsonSyntaxException: Expected name to be an item',
      '\tat com.google.gson.Gson.fromJson(Gson.java:10)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('data_parse_general');
    expect(c.entities.missingClass).toBeUndefined();
    expect(c.entities.modId).toBeUndefined();
    expect(c.solution.evidence).toContain('Expected name to be an item');
    expect(c.solution.evidence).not.toContain('old.missing.Class');
  });

  it('第 10 批：最终缺类采用报告中的类名而不是早期缺类', () => {
    const log = [
      '[main/ERROR]: ClassNotFoundException: early.missing.Class',
      '---- Minecraft Crash Report ----',
      'Caused by: java.lang.ClassNotFoundException: org.lwjgl.sdl.SDL',
      '\tat org.lwjgl.NativeLibrariesBootstrap.load(NativeLibrariesBootstrap.java:10)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('missing_class');
    expect(c.entities.missingClass).toBe('org.lwjgl.sdl.SDL');
    expect(c.solution.evidence).toContain('org.lwjgl.sdl.SDL');
    expect(c.solution.evidence).not.toContain('early.missing.Class');
  });

  it('第 10 批：最终 EGL 建窗失败使用窗口方案而非早期 NPE', () => {
    const log = [
      '[main/ERROR]: java.lang.NullPointerException: early render state',
      '---- Minecraft Crash Report ----',
      'Caused by: java.lang.RuntimeException: Could not create the Display window: unable to create an EGL window surface (call to eglCreateWindowSurface failed)',
      '\tat org.lwjgl.opengl.GL.create(GL.java:10)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('window_context_failed');
    expect(c.entities.npe).toBeUndefined();
    expect(c.solution.fault).toContain('图形窗口');
  });

  it('第 10 批：JVM 退出码后的致命说明不切断具体堆参数证据', () => {
    const c = analyzeLog(model, [
      'Java argument: -Xmx2048m',
      'Invalid maximum heap size: -Xmx2048m',
      'OpenJDK exited with code : 1',
      'Error: Could not create the Java Virtual Machine.',
      'Error: A fatal exception has occurred. Program will exit.',
    ].join('\n'), entries);
    expect(c.evidenceChain.sessions).toHaveLength(1);
    expect(c.entities.type).toBe('jvm_option_invalid');
    expect(c.entities.jvmOption).toBe('-Xmx2048m');
    expect(c.rootCause.raw).toContain('Invalid maximum heap size');
    expect(c.solution.evidence).toContain('-Xmx2048m');
    expect(c.solution.evidence).not.toContain('The specified size exceeds');
  });

  it('第 10 批：进入游戏后的实质网络错误仍展示方案，且超时不判连接被拒', () => {
    const log = [
      '[Render thread/INFO]: Sound engine started',
      'Caused by: java.net.HttpConnectTimeoutException: HTTP connect timed out',
      'Caused by: java.net.ConnectException: HTTP connect timed out',
    ].join('\n');
    const netEntries = [{ id: '/error/错误码/connection-refused', title: '连接被拒', url: '/refused', severity: 'degraded', fingerprints: ['java.net.ConnectException: Connection refused'], aliases: [], keywords: [], exceptionClasses: ['ConnectException', 'SocketException'] }];
    const c = analyzeLog(model, log, netEntries);
    expect(c.top?.id).not.toBe('connection-refused');
    expect(c.solution.fault).not.toBe('');
    expect(c.solution.evidence).toContain('HTTP connect timed out');
  });

  it('第 10 批：RuntimeException 页面标题不能替代真实最终证据', () => {
    const e = extractEntities('Caused by: java.lang.RuntimeException: Unexpected registry state');
    e.type = 'runtimeexception';
    e.finalEvidence = { raw: 'Caused by: java.lang.RuntimeException: Unexpected registry state' };
    const s = buildSolution({ id: 'runtimeexception', title: '启动时必需着色器程序缺失（Failed to load required shader programs）' }, e);
    expect(s.fault).toContain('具体原因');
    expect(s.fault).not.toContain('着色器');
    expect(s.evidence).toContain('Unexpected registry state');
  });

  it('第 10 批：Sodium 配置缺失优先排查更早错误，不把包装异常归责 Sodium', () => {
    const e = extractEntities("Caused by: java.lang.RuntimeException: Sodium's config could not be found");
    e.type = 'runtimeexception';
    e.finalEvidence = { raw: "Caused by: java.lang.RuntimeException: Sodium's config could not be found" };
    const s = buildSolution({ id: 'runtimeexception', title: '启动时必需着色器程序缺失' }, e);
    expect(s.fault).toContain('先排查更早');
    expect(s.fault).not.toContain('着色器');
    expect(s.steps.join('')).toContain('不要直接把这份后续崩溃归责于 Sodium');
  });

  it('第 10 批：最终 LootRule 失败不被更早的配方越界抢占分类和方案', () => {
    const log = [
      '[Render thread/ERROR]: Found a broken recipe, failed to setRecipe with RecipeLayoutBuilder:',
      'java.lang.IndexOutOfBoundsException: Index 0 out of bounds for length 0',
      '[Render thread/ERROR]: Failed to execute LootRule minecraft:diamond_sword/apotheosis:common/STAT/1.0!',
      'java.lang.RuntimeException: Failed to locate any affixes for diamond_sword with category LootCategory[sword]',
    ].join('\n');
    const runtimeEntries = [{ id: '/error/错误码/runtimeexception', title: '运行时异常', url: '/runtime', severity: 'crash', fingerprints: ['java.lang.RuntimeException'], aliases: [], keywords: [], exceptionClasses: ['RuntimeException'] }];
    const c = analyzeLog(model, log, runtimeEntries);
    expect(c.entities.type).toBe('loot_rule');
    expect(c.top?.id).toBe('runtimeexception');
    expect(c.rootCause.raw).toContain('Failed to execute LootRule');
    expect(c.solution.fault).toContain('战利品词缀规则');
    expect(c.solution.evidence).not.toContain('Index 0 out of bounds');
  });

  it('第 10 批：Iris uniform 未知变量按光影表达式处理，不冒充脚本或数据包', () => {
    const log = [
      '[Render thread/WARN] [Iris/]: Failed to resolve uniform endFlashFactor0, reason: Unknown variable: endFlashIntensity',
      'java.lang.RuntimeException: Unknown variable: endFlashIntensity',
      '\\tat TRANSFORMER/iris@1.8.12/kroppeb.stareval.resolver.ExpressionResolver.resolveExpressionInternal(ExpressionResolver.java:225)',
    ].join('\n');
    const c = analyzeLog(model, log, entries);
    expect(c.entities.type).toBe('shader_uniform');
    expect(c.entities.modId).toBe('iris');
    expect(c.solution.fault).toContain('uniform');
    expect(c.solution.fault).toContain('endFlashIntensity');
    expect(c.solution.steps.join('')).toContain('光影包');
    expect(c.solution.steps.join('')).not.toContain('脚本或配置运行时');
    expect(c.solution.steps.join('')).not.toContain('把脚本、数据包');
  });

  it('第 10 批：JNA 专用 libc 实体经过最终异常映射仍保留', () => {
    const nativeEntries = [{ id: '/error/native-link-libc-so', title: 'libc', url: '/native', severity: 'crash', fingerprints: [], aliases: [], keywords: [], exceptionClasses: [] }];
    for (const id of ['UuwjRj', 'IKbKy7']) {
      const c = analyzeLog(model, readBundle(id), nativeEntries);
      expect(c.entities.type).toBe('mobile_libc_jna');
      expect(c.entities.suspectPage).toBe('native-link-libc-so');
      expect(c.top?.id).toBe('native-link-libc-so');
      expect(c.solution.fault).toContain('JNA');
      expect(c.solution.fault).toContain('libc.so.6');
      expect(JSON.stringify(c.solution)).not.toMatch(/日志未确认|日志中的调用组件/);
    }
  });

  it('第 10 批：shaderc 缺函数保留专用方案并选 NPE 页面', () => {
    const npeEntries = [{ id: '/error/null-pointer-exception', title: 'NPE', url: '/npe', severity: 'crash', fingerprints: [], aliases: [], keywords: [], exceptionClasses: [] }];
    const c = analyzeLog(model, readBundle('0xuaq0'), npeEntries);
    expect(c.entities.type).toBe('shaderc_native_api');
    expect(c.entities.shadercMissingFunction).toBe('spvSoftwareVersionString');
    expect(c.top?.id).toBe('null-pointer-exception');
    expect(c.rootCause.raw).toContain('spvSoftwareVersionString');
    expect(c.solution.fault).toContain('shaderc/SPIR-V');
  });

  it('第 10 批：配置 JSON 根节点错误清除早期其他模组归属', () => {
    for (const id of ['GFdH30', 'XOvUsY']) {
      const c = analyzeLog(model, readBundle(id), []);
      expect(c.entities.type).toBe('config_parse');
      expect(c.entities.modId).toBe('alltheleaks');
      expect(c.entities.modId).not.toBe('sodium_extra');
      expect(c.solution.fault).toContain('All The Leaks');
    }
  });

  it('第 10 批：销毁渲染目标按 Voxy 调用光影目标归因，不误责 Embeddium', () => {
    const c = analyzeLog(model, readBundle('Y5cxw6'), []);
    // 超大 bundle 现在完整读取到同次启动的崩溃报告；根因回选报告内重复的最终异常。
    expect(c.rootCause.lineNo).toBe(3633);
    expect(c.entities.frameMod).toBe('voxy');
    expect(c.entities.frameModCallee).toBe('oculus');
    expect(c.solution.fault).toContain('voxy');
    expect(c.solution.fault).toContain('oculus');
    expect(c.solution.fault).not.toContain('embeddium');
  });

  it('第 10 批：同一 Kotlin 依赖按 Fix 合并为一次安装', () => {
    const c = analyzeLog(model, readBundle('A4aYFm'), []);
    const installs = c.solution.steps.filter((step) => /安装\s+fabric-language-kotlin/i.test(step));
    expect(installs).toHaveLength(1);
    expect(installs[0]).toContain('1.13.10+kotlin.2.3.20');
    expect(installs[0]).toContain('全部约束');
    expect(c.solution.evidence).toContain('Inventory Profiles Next');
    expect(c.solution.evidence).toContain('Zoomify');
    expect(c.solution.fault).toContain('多项依赖版本未满足');
    expect(c.solution.fault).not.toContain('约束冲突');
  });

  it('第 10 批：Fix 版本不满足全部依赖约束时不得直接安装', () => {
    const e = {
      type: 'dep_version_mismatch',
      dependencyIssues: [
        { relation: 'requires', requester: 'fabricloader', target: 'fabricloader', actual: '0.16.0', range: '>=0.20.0' },
        { relation: 'requires', requester: 'a', target: 'fabric-language-kotlin', actual: '[MISSING]', range: '>=1.13.10+kotlin.2.3.20' },
      ],
      fixAdd: ['fabric-language-kotlin 1.12.0+kotlin.2.0.0'],
      fixReplace: [{ id: 'fabricloader', from: '0.19.3', want: '0.20.1' }],
    };
    const s = buildSolution({}, e);
    expect(s.steps.join('')).toContain('不满足合并约束');
    expect(s.steps.join('')).not.toContain('按日志 Fix 安装 fabric-language-kotlin 1.12.0');
  });

  it('第 10 批：缺依赖优先于无关 access transformer 归属', () => {
    const c = analyzeLog(model, readBundle('dovyfg'), []);
    expect(c.entities.type).toBe('missing_dep');
    expect(c.entities.modId).not.toBe('wdutils');
    expect(c.entities.modName).not.toBe('wdutils');
    expect(JSON.stringify(c.solution)).toContain('twilightforest');
    expect(JSON.stringify(c.solution)).toContain('alexscaves');
    expect(JSON.stringify(c.solution)).toContain('kaleidoscope_lib');
    expect(JSON.stringify(c.solution)).not.toContain('wdutils');
  });

  it('第 10 批：Forge 内部链接错误不断言模组无责', () => {
    const c = analyzeLog(model, readBundle('MytdPy'), []);
    expect(c.entities.type).toBe('linkage');
    expect(c.solution.fault).toMatch(/forge/i);
    expect(c.solution.fault).toContain('parse');
    expect(JSON.stringify(c.solution)).not.toContain('模组只是被调用链带着崩');
    expect(JSON.stringify(c.solution)).not.toContain('不要先移除模组');
  });

  it('第 10 批：网络超时保留最终消息且不断言崩溃', () => {
    const c = analyzeLog(model, readBundle('mQ5tou'), []);
    expect(c.entities.type).toBe('net_timeout');
    expect(c.entities.netMessage).toBe('HTTP connect timed out');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.launchState).toBe('normal');
    expect(c.rootCause.raw).toContain('HTTP connect timed out');
    expect(c.solution.fault).toContain('HTTP connect timed out');
    expect(c.solution.fault).not.toContain('undefined');
  });

  it('第 10 批：palette mask 恢复完成保持非致命资源警告', () => {
    const c = analyzeLog(model, readBundle('uZTuy7'), []);
    expect(c.entities.type).toBe('data_parse_general');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.outcome).toBe('unknown');
    expect(c.launchState).toBe('unknown');
    expect(c.rootCause.raw).toContain('Palette mask');
    expect(c.rootCause.severity).toBe('warning');
    expect(c.rootCause.role).toBe('secondary');
  });

  it('第 10 批：palette mask 没有恢复标记或随后崩溃时不得降级', () => {
    const palette = '[Render thread/ERROR]: fromAnimatedImage - Palette mask mod:item/a needs the same frame count';
    const incomplete = analyzeLog(model, palette, []);
    expect(incomplete.entities.warningOnly).not.toBe(true);
    const crashed = analyzeLog(model, [palette, 'Finished runtime resources generation', 'Client resource reload complete!', '---- Minecraft Crash Report ----', 'Description: Ticking', 'java.lang.NullPointerException'].join('\n'), []);
    expect(crashed.outcome).toBe('crashed');
    expect(crashed.entities.warningOnly).not.toBe(true);
  });

  it('第 10 批：崩溃后附加日志不覆盖终止状态，JDK Reflect 不归给模组', () => {
    const c = analyzeLog(model, readBundle('vIK581'), []);
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
    expect(c.entities.modId).not.toBe('Reflect');
    expect(c.entities.modName).not.toBe('Reflect');
    expect(JSON.stringify(c.solution)).not.toContain('Reflect 的 Unexpected error');
  });

  it('第 10 批：完整单人世界登出停服不是截断或崩溃', () => {
    const c = analyzeLog(model, readBundle('p1gDpG'), []);
    expect(c.entities.type).toBe('process_exit');
    expect(c.entities.cleanShutdown).toBe(true);
    expect(c.outcome).toBe('launched');
    expect(c.launchState).toBe('normal');
    expect(c.rootCause).toBeNull();
    expect(c.entities.finalEvidence.raw).toContain('Holder lookups applied');
    expect(c.solution.fault).toContain('正常停止');
    expect(c.solution.fault).not.toContain('非正常退出码');
  }, 20000);

  it('第 10 批：崩溃报告后的配置异常不能串入 Biome 崩溃', () => {
    const c = analyzeLog(model, readBundle('0kr2Rd'), []);
    expect(c.entities.type).toBe('array_index_bounds');
    expect(c.rootCause.raw).toContain('IndexOutOfBoundsException');
    expect(c.rootCause.raw).not.toContain('Cannot get config value');
    expect(c.entities.modId).toBe('generatoraccelerator2');
    expect(c.entities.finalAttributedMod).toBe('generatoraccelerator2');
    expect(c.solution.fault).toContain('群系装饰');
    expect(c.solution.fault).toContain('generatoraccelerator2');
    expect(JSON.stringify(c.solution)).not.toContain('winefoxs_spellbooks');
  }, 20000);

  it('第 10 批：crash handler 故障优先于早期网络超时', () => {
    const c = analyzeLog(model, readBundle('r8byoX'), []);
    expect(c.rootCause.raw).toContain('Negative index in crash report handler');
    expect(c.rootCause.raw).not.toContain('WorldMap');
    expect(c.entities.netMessage).toBe('Connection reset');
    expect(c.entities.modId).not.toBe('pride');
    expect(c.entities.finalAttributedMod).not.toBe('pride');
    expect(c.solution.fault).toContain('Connection reset');
  }, 20000);

  it('第 10 批：事实接口不混入前一会话的 401 证据块', () => {
    const c = analyzeLog(model, readBundle('Z6Cwk3'), []);
    const evidence = c.entities.factInterface.evidence;
    expect(JSON.stringify(evidence)).not.toContain('InvalidCredentialsException');
    expect(evidence.filter((row) => row.kind === 'block').every((row) => row.sessionKey !== 'session-1')).toBe(true);
    expect(evidence.every((row) => Object.hasOwn(row, 'sessionKey'))).toBe(true);
  }, 20000);

  it('第 10 批：最终 ShaderInstance NPE 不被早期 CIT 非法标识符覆盖', () => {
    const c = analyzeLog(model, readBundle('HlOOgP'), []);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.rootCause.raw).toContain('ShaderInstance');
    expect(c.solution.fault).not.toContain('资源标识符含非法字符');
  }, 20000);

  it('第 10 批：最终 OOM 不残留早期缺类事实', () => {
    const c = analyzeLog(model, ['java.lang.ClassNotFoundException: example.EarlyOptionalClass', '---- Minecraft Crash Report ----', 'Description: Exception ticking world', 'java.lang.OutOfMemoryError: Java heap space'].join('\n'), []);
    expect(c.entities.type).toBe('oom');
    expect(c.entities.missingClass).toBeUndefined();
    expect(c.rootCause.raw).toContain('OutOfMemoryError');
  });

  it('第 10 批：OpenGL 上下文失败不归因给启动器包名', () => {
    const c = analyzeLog(model, readBundle('3MUsSS'), []);
    expect(c.entities.type).toBe('gl_context_missing');
    expect(c.entities.modId).not.toBe('gtnewhorizons');
    expect(c.entities.finalAttributedMod).not.toBe('gtnewhorizons');
    expect(c.solution.fault).toContain('OpenGL');
  }, 20000);

  it('第 10 批：实体状态包 NPE 不被通用任务异常覆盖', () => {
    const entityEntries = [{ id: '/error/entity-desync-npe', title: '实体数据包空指针', url: '/entity', severity: 'crash', fingerprints: [], aliases: [], keywords: [], exceptionClasses: [] }];
    const c = analyzeLog(model, readBundle('lY5WTD'), entityEntries);
    expect(c.entities.type).toBe('entity_desync_npe');
    expect(c.entities.entityPacket).toBe('SPacketEntityStatus');
    expect(c.entities.entityHandler).toBe('handleEntityStatus');
    expect(c.top?.id).toBe('entity-desync-npe');
    expect(c.rootCause.raw).toContain('Caused by: java.lang.NullPointerException');
    expect(c.solution.fault).toContain('找不到实体');
    expect(JSON.stringify(c.solution)).not.toContain('音效包');
    expect(c.entities.factInterface.version).toBe(1);
  });

  it('第 10 批：最终无关 NPE 不能保留早期实体同步类型', () => {
    const c = analyzeLog(model, [
      'Caused by: java.lang.NullPointerException',
      '\tat net.minecraft.network.play.server.SPacketEntityStatus.getEntity(SourceFile:42)',
      '---- Minecraft Crash Report ----',
      'Description: Error executing task',
      'Caused by: java.lang.NullPointerException',
      '\tat com.example.UnrelatedTask.run(UnrelatedTask.java:10)',
    ].join('\n'), []);
    expect(c.entities.type).not.toBe('entity_desync_npe');
  });

  it('第 10 批：普通任务 NPE 不再误提音效包', () => {
    const e = extractEntities('Description: Error executing task\nCaused by: java.lang.NullPointerException');
    e.type = 'runtime_task_npe';
    const s = buildSolution({}, e);
    expect(s.steps.join('')).not.toContain('音效包');
  });

  it('第 10 批：网络超时方案保留消息且不出现 undefined', () => {
    const e = extractEntities('java.net.SocketTimeoutException: Read timed out');
    Object.assign(e, { type: 'net_timeout', netError: '', netMessage: 'Read timed out', finalEvidence: { raw: 'java.net.SocketTimeoutException: Read timed out' } });
    const s = buildSolution({}, e);
    expect(s.fault).toContain('Read timed out');
    expect(s.fault).not.toContain('undefined');
  });

  it('第 10 批：非法初始堆使用专属方案，不臆造未知 VM 选项', () => {
    const c = analyzeLog(model, readBundle('rpMWj8'), []);
    expect(c.entities.type).toBe('jvm_option_invalid');
    expect(c.entities.jvmOption).toBe('-Xms400m');
    expect(c.entities.jvmHeapInitial).toBe(true);
    expect(c.entities.jvmHeapInvalid).toBeUndefined();
    expect(c.rootCause.raw).toContain('Invalid initial heap size');
    expect(c.solution.evidence).toContain('Invalid initial heap size');
    expect(c.solution.steps.join('')).toContain('-Xms');
    expect(c.solution.steps.join('')).toContain('-Xmx');
    expect(JSON.stringify(c.solution)).not.toContain('Missing +/- setting');
    expect(JSON.stringify(c.solution)).not.toContain('-XX:+');
  });

  it('第 10 批：最终 Mixin 无计数时不串用早先失败计数', () => {
    const e = extractEntities([
      'Critical injection failure: in old.mixins.json:OldMixin failed injection check, (0/1) succeeded.',
      'Critical injection failure: in final.mixins.json:FinalMixin failed injection check, Scanned 0 target(s).',
    ].join('\n'));
    expect(e.type).toBe('mixin');
    expect(e.mixinConfig).toBe('final.mixins.json');
    expect(e.injectionSucceeded).toBeUndefined();
    expect(e.injectionTotal).toBeUndefined();
    expect(e.mixinDetail).toContain('Scanned 0 target(s)');
  });

  it('第 10 批：长签名 Mixin 回调仍抽取真实注入计数', () => {
    const e = extractEntities(readBundle('UdVkGZ'));
    expect(e.type).toBe('mixin');
    expect(e.injectionSucceeded).toBe('0');
    expect(e.injectionTotal).toBe('1');
    expect(e.mixinDetail).toContain('(0/1) succeeded');
    const s = buildSolution({}, e);
    expect(JSON.stringify(s)).toContain('0/1');
    expect(JSON.stringify(s)).not.toContain('0/0');
  }, 20000);

  it('第 10 批：JNA 临时库方案不把启动器当业务模组', () => {
    const e = extractEntities('Caused by: java.lang.UnsatisfiedLinkError: dlopen failed: library "libc.so.6" not found\n\tat com.sun.jna.Native.load(Native.java:10)\n\tat /data/data/com.sun.jna/tmp/jna-1/jnidispatch.so');
    Object.assign(e, { type: 'native_lib', libMod: '启动器 JNA 运行时', libName: 'JNA 临时原生库', libMissing: 'libc.so.6', libDlopenMissing: true, finalEvidence: { raw: 'dlopen failed: library "libc.so.6" not found' } });
    const s = buildSolution({}, e);
    expect(s.fault).toContain('启动器 JNA');
    expect(s.fault).not.toContain('日志中的调用组件');
    expect(s.steps.join('')).not.toContain('更新 启动器 JNA 运行时 到明确支持当前 Minecraft');
  });

  it('第 11 批：最终 Mixin 配置归属优先于生成 handler 名', () => {
    const c = analyzeLog(model, readBundle('qKgZYV'), []);
    expect(c.entities.type).toBe('mixin');
    expect(c.entities.modId).toBe('ldlib2');
    expect(c.entities.finalAttributedMod).toBe('ldlib2');
    expect(c.solution.fault).toContain('ldlib2');
    expect(JSON.stringify(c.solution)).not.toContain('drawHead');
  }, 20000);

  it('第 11 批：同一 Mixin 的 FATAL 行与 Caused by 使用同一事实源', () => {
    for (const [id, lineNo] of [['SL935B', 14491], ['biB56w', 785]]) {
      const c = analyzeLog(model, readBundle(id), []);
      expect(c.entities.modId).toBe('superbwarfare');
      expect(c.rootCause.lineNo).toBe(lineNo);
      expect(c.rootCause.raw).toContain('FATAL');
      expect(c.solution.fault).toContain('superbwarfare');
    }
  }, 60000);

  it('第 11 批：加载器缺类后果 NPE 保留父级 ClassNotFoundException', () => {
    const c = analyzeLog(model, readBundle('LBVQ8H'), []);
    expect(c.entities.type).toBe('missing_class');
    expect(c.rootCause.lineNo).toBe(391);
    expect(c.rootCause.raw).toContain('sexmod.Main');
  }, 20000);

  it('第 11 批：截断 hs_err 原生 OOM 不被后续认证日志覆盖', () => {
    const c = analyzeLog(model, readBundle('Utq58t'), []);
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
    expect(c.rootCause.lineNo).toBe(2);
  }, 20000);

  it('第 11 批：OOM 不把 Guava 分配帧当业务模组', () => {
    const c = analyzeLog(model, readBundle('6VVHSY'), []);
    // 完整读取后可由 jar 映射到真实模组 ID，不把版本号拼进 ID。
    expect(c.entities.modId).toBe('xiaoxiang_cultivation');
    expect(c.entities.oomMod).toBe('xiaoxiang_cultivation');
    expect(JSON.stringify(c.solution)).not.toContain('移出 client');
  }, 20000);

  it('第 11 批：RuntimeException 空外壳采用 suppressed 缺库原因', () => {
    const c = analyzeLog(model, readBundle('N7jEQz'), []);
    expect(c.entities.type).toBe('native_lib');
    expect(c.rootCause.lineNo).toBe(3734);
    expect(c.rootCause.raw).toContain('libm.so.6');
    expect(c.entities.libMod).toBe('controllable');
    expect(c.solution.fault).toContain('controllable');
    expect(c.solution.fault).not.toContain('opus4j');
  }, 20000);

  it('第 11 批：最终 FATAL Mixin 不被早期 CoreMod 字段重定向覆盖', () => {
    const c = analyzeLog(model, readBundle('jUXH46'), []);
    expect(c.entities.type).toBe('mixin');
    expect(c.rootCause.lineNo).toBe(613);
    expect(c.entities.modId).toBe('touhou_little_maid');
    expect(c.solution.fault).toContain('openSound');
  }, 20000);

  it('第 11 批：CoreMod 字段转换器识别独立类型且不猜归属', () => {
    const c = analyzeLog(model, readBundle('xhqTzf'), []);
    expect(c.entities.type).toBe('coremod_redirect');
    expect(c.rootCause.lineNo).toBe(7);
    expect(c.solution.fault).toContain('CoreMod');
    expect(c.entities.modId).toBeUndefined();
  }, 20000);

  it('第 11 批：后台缺类后继续启动不判崩溃，最终类名保留完整内部类', () => {
    const c = analyzeLog(model, readBundle('mmN17i'), []);
    expect(c.outcome).toBe('unknown');
    expect(c.launchState).toBe('normal');
    expect(c.entities.type).toBe('missing_class');
    expect(c.rootCause.lineNo).toBe(2899);
    expect(c.rootCause.raw).toContain('EMFAnimationEntityContext$IterationContext');
    expect(c.solution.fault).toContain('entity_model_features');
  }, 20000);

  it('第 11 批：整合包限制提示不抢占带非零退出的 CoreMod 根因', () => {
    const c = analyzeLog(model, readBundle('Mjx8Iz'), []);
    expect(c.entities.type).toBe('coremod_redirect');
    expect(c.rootCause.lineNo).toBe(1509);
    expect(c.rootCause.raw).toContain('Field f_41589_ is not private');
    expect(c.solution.fault).toContain('CoreMod');
  }, 20000);

  it('第 11 批：最终 FATAL Mixin 保留自身配置与目标类，不被 Sodium 包装覆盖', () => {
    const c = analyzeLog(model, readBundle('zStV0n'), []);
    expect(c.outcome).toBe('crashed');
    expect(c.entities.type).toBe('mixin');
    expect(c.entities.modId).toBe('lotr_skin_compat');
    expect(c.rootCause.lineNo).toBe(693);
    expect(c.rootCause.raw).toContain('LotrCharScreenOwnSkinMixin');
    expect(c.entities.targetClass).toBe('lotr.modern.client.c');
    expect(c.solution.fault).toContain('pW');
  }, 20000);

  it('第 11 批：最终 Mixin 目标类不被早期转换目标污染', () => {
    const c = analyzeLog(model, readBundle('NhULlv'), []);
    expect(c.rootCause.lineNo).toBe(607);
    expect(c.entities.modId).toBe('superbwarfare');
    expect(c.entities.targetClass).toBe('software.bernie.geckolib.model.GeoModel');
    expect(c.solution.fault).toContain('animTime');
  }, 20000);

  it('第 11 批：集合接口 ICC 使用直接业务帧，不套用 final 方法方案', () => {
    const c = analyzeLog(model, readBundle('vLgR7R'), []);
    expect(c.entities.type).toBe('linkage');
    expect(c.entities.modId).toBe('immediatelyfast');
    expect(c.entities.iccInterface).toBe('java.util.Iterator');
    expect(c.rootCause.raw).toContain('Collections$SingletonSet');
    expect(c.solution.fault).toContain('ImmediatelyFast');
    expect(JSON.stringify(c.solution)).not.toContain('覆盖了');
    expect(JSON.stringify(c.solution)).not.toContain('final 方法，初始化失败');
  }, 20000);

  it('第 11 批：static handler 不匹配恢复最终目标类并保留具体语义', () => {
    const c = analyzeLog(model, readBundle('FArSnf'), []);
    expect(c.entities.modId).toBe('appliedenhancements');
    expect(c.entities.targetClass).toBe('com.neuvillette.ae2ct.gui.CraftingTreeWidget');
    expect(c.solution.fault).toContain('CraftingTreeWidget');
    expect(JSON.stringify(c.solution)).toMatch(/static|STATIC/);
    expect(JSON.stringify(c.solution)).not.toContain('更新 appliedenhancements 与目标类所属模组');
  }, 20000);

  it('第 11 批：可恢复 remappable @Shadow 回选自身证据且不声称终止启动', () => {
    const c = analyzeLog(model, readBundle('BWtAbt'), []);
    expect(c.outcome).toBe('launched');
    expect(c.launchState).toBe('normal');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.rootCause.lineNo).toBe(496);
    expect(c.rootCause.raw).toContain('Found a remappable @Shadow');
    expect(c.solution.fault).toContain('liquidbounce');
    expect(c.solution.evidence).toContain('不是启动终止原因');
  }, 20000);

  it('第 11 批：访问器成员保留字段名与完整描述符', () => {
    const c = analyzeLog(model, readBundle('glVJZ0'), []);
    expect(c.entities.modId).toBe('True_POWER_of_Maid');
    expect(c.entities.targetClass).toBe('mods.flammpfeil.slashblade.client.renderer.layers.LayerMainBlade');
    expect(JSON.stringify(c.solution)).toContain('motionPlayer:Lnet/minecraftforge/common/util/LazyOptional;');
  }, 20000);

  it('第 11 批：服务端 tick NPE 使用业务回调而非早期包装异常', () => {
    const c = analyzeLog(model, readBundle('JdplCw'), []);
    expect(c.entities.type).toBe('server_tick_npe');
    expect(c.entities.modId).toBe('eaddons');
    expect(c.entities.stClass).toBe('net.mx.eaddons.item.TotemOfMaliceEventHandler');
    expect(c.solution.fault).toContain('TotemOfMaliceEventHandler.onServerTick');
  }, 20000);

  it('第 11 批：实体转换 NPE 保留直接业务帧', () => {
    const c = analyzeLog(model, readBundle('39fLk2'), []);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.entities.modId).toBe('sophisticatedbackpacks');
    expect(JSON.stringify(c.solution)).toContain('EntityBackpackAdditionHandler');
    expect(c.solution.fault).not.toContain('The-Hordes');
  }, 20000);

  it('第 11 批：最终原版 NPE 不残留早期 Mixin 模组归属', () => {
    const c = analyzeLog(model, readBundle('0k6IuR'), []);
    expect(c.entities.type).toBe('runtime_npe');
    expect(c.entities.modId).toBeUndefined();
    expect(c.entities.mixinConfig).toBeUndefined();
    expect(c.rootCause.raw).toContain('this.minecraft.player');
    expect(c.solution.fault).toContain('日志未能确认具体模组');
  }, 20000);

  it('第 11 批：后台 JSON 空根错误与早期 AT 警告分开并保留归属', () => {
    const c = analyzeLog(model, readBundle('nDU1KA'), []);
    expect(c.launchState).toBe('normal');
    expect(c.entities.type).toBe('config_parse');
    expect(c.entities.warningOnly).toBe(true);
    expect(c.rootCause.lineNo).toBe(1621);
    expect(c.rootCause.raw).toContain('Not a JSON Object: null');
    expect(c.solution.evidence).toContain('millenairecostombuildingblockmapping');
    expect(c.solution.fault).not.toContain('sodium_extra');
  }, 20000);

  it('第 11 批：自身缺类优先于无关 Forge 版本冲突', () => {
    for (const id of ['y74v3d', 'gYjSZ2', 'X1qGX1']) {
      const c = analyzeLog(model, readBundle(id), []);
      expect(c.entities.type).toBe('missing_class');
      expect(c.entities.modId).toBe('customskinloader');
      expect(c.rootCause.raw).toContain('IFakeIResourceManager$V1');
      expect(c.solution.fault).not.toContain('Forge 版本不符合要求');
    }
  }, 30000);

  it('第 11 批：多个必需前置按请求方汇总且不生成占位版本', () => {
    const c = analyzeLog(model, readBundle('m4KWNw'), []);
    expect(c.entities.type).toBe('missing_dep');
    expect(c.entities.modId).toBe('iris');
    expect(c.solution.fault).toContain('sodium');
    expect(c.solution.fault).toContain('geckolib');
    expect(JSON.stringify(c.solution)).not.toContain('fabric 1');
  }, 20000);

  it('第 11 批：Fabric Fix 的整套替换与移除约束全部进入方案', () => {
    const c = analyzeLog(model, readBundle('EQYKfq'), []);
    expect(c.entities.type).toBe('fabric_conflict');
    expect(c.solution.evidence).toContain("Reese's Sodium Options");
    expect(c.solution.evidence).toContain('[0.9.3-,∞)');
    expect(c.solution.steps.join('')).toContain('移除 sodium-extra');
    expect(c.solution.evidence).toContain('整套冲突中的配套约束');
  }, 20000);

  it('第 11 批：原生崩溃不虚构业务模组或确定内存修复', () => {
    for (const id of ['tzzhUZ', 'pJqgbg', '8mPxKM', 'oM52oI', 'YS78GS']) {
      const c = analyzeLog(model, readBundle(id), []);
      expect(c.outcome).toBe('crashed');
      expect(c.entities.type).toBe('native_crash');
      expect(c.rootCause.lineNo).toBeGreaterThan(0);
      if (/jemalloc/i.test(c.solution.fault)) {
        expect(c.solution.steps.join('')).toContain('日志没有内存不足证据');
        expect(c.solution.steps.join('')).not.toMatch(/把实例分配内存从 .*调小/);
      }
    }
  }, 30000);

  it('第 11 批：JNA libc 专用实体与 Fabric 版本过低分别保留', () => {
    const jna = analyzeLog(model, readBundle('bpss82'), []);
    expect(jna.entities.type).toBe('mobile_libc_jna');
    expect(jna.solution.fault).toContain('libc.so.6');
    const loader = analyzeLog(model, readBundle('P73Fe3'), []);
    expect(loader.entities.type).toBe('loader_too_old');
    expect(loader.solution.fault).toContain('Fabric Loader');
  }, 20000);

  it('第 11 批：最终 Sodium 注入失败和 GeoLib 访问器失败保留目标类', () => {
    for (const [id, owner, target] of [['mV5fGh', 'sodium', 'net.minecraft.client.renderer.extract.LevelExtractor'], ['EMc8J0', 'superbwarfare', 'software.bernie.geckolib.model.GeoModel']]) {
      const c = analyzeLog(model, readBundle(id), []);
      expect(c.entities.modId).toBe(owner);
      expect(c.entities.targetClass).toBe(target);
      expect(c.solution.fault).toContain(target);
    }
  }, 30000);

  it('第 11 批：认证与网络超时保持真实启动未知或已启动状态', () => {
    const auth = analyzeLog(model, readBundle('CIrlLM'), []);
    expect(auth.entities.type).toBe('auth_401');
    expect(auth.launchState).not.toBe('normal');
    for (const id of ['iOSLhM']) {
      const c = analyzeLog(model, readBundle(id), []);
      expect(c.entities.type).toBe('net_timeout');
      expect(c.launchState).toBe('normal');
      expect(c.solution.fault).toContain('Read timed out');
    }
    const resources = analyzeLog(model, readBundle('2duY2i'), []);
    expect(resources.entities.type).toBe('model_parse');
    expect(resources.launchState).toBe('unknown');
  }, 30000);

  it('第 11 批：资源包元数据警告不判崩溃', () => {
    const c = analyzeLog(model, readBundle('ig4vSR'), []);
    expect(c.outcome).toBe('launched');
    expect(c.launchState).toBe('normal');
    expect(c.entities.type).toBe('resource_pack_metadata');
    expect(c.entities.warningOnly).toBe(true);
  }, 20000);

  it('第 11 批：配置未注册保留真实配置提供方归属', () => {
    const c = analyzeLog(model, readBundle('76VboC'), []);
    expect(c.entities.type).toBe('runtimeexception');
    expect(c.entities.configReason).toBe('not_registered');
    expect(c.entities.modId).toBe('timeclock');
    expect(c.entities.configClass).toContain('TCConfig');
    expect(c.solution.fault).toContain('Timeclock');
  }, 20000);

  it('第 11 批：后台并发修改后已有启动标记时只确认已启动，不补写进程终态', () => {
    const c = analyzeLog(model, readBundle('78nheE'), []);
    expect(c.outcome).toBe('unknown');
    expect(c.launchState).toBe('normal');
    expect(c.rootCause.lineNo).toBeGreaterThan(0);
    expect(c.solution.fault).not.toContain('正常启动');
  }, 20000);

  it('第 11 批：并发修改无单一归属时不再声称只有原版帧', () => {
    const c = analyzeLog(model, readBundle('SqRy8u'), []);
    expect(c.solution.steps.join('')).toContain('未确认单一业务模组归属');
    expect(c.solution.steps.join('')).not.toContain('只有原版调用帧');
  }, 20000);
});
