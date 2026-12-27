import { describe, expect, it } from 'vitest';
import { extractEntities, buildSolution } from './solutions';
import { TYPE_WEIGHT, SIGNALS, applyPriority } from './priority';

const card = (e) => buildSolution({ id: 'x', title: 'x' }, e);

describe('错误优先级权重表', () => {
  it('Mixin 高于 Fabric entrypoint，session.lock 高于着色器', () => {
    expect(TYPE_WEIGHT.mixin).toBeGreaterThan(TYPE_WEIGHT.fabric_entrypoint);
    expect(TYPE_WEIGHT.session_lock).toBeGreaterThan(TYPE_WEIGHT.required_shaders);
    expect(TYPE_WEIGHT.session_lock).toBeGreaterThan(TYPE_WEIGHT.mobile_libc_jna);
    expect(SIGNALS.map((s) => s.id)).toContain('mixin');
    expect(SIGNALS.map((s) => s.id)).toContain('session_lock');
  });

  it('优先级只向上覆盖，低优先级不会抢走已明确的类型', () => {
    const shader = { type: 'required_shaders' };
    applyPriority('Failed to check session lock, aborting', shader);
    expect(shader.type).toBe('session_lock');

    const zip = { type: 'zip_corrupt' };
    applyPriority('Failed to load required shader programs', zip);
    expect(zip.type).toBe('zip_corrupt');
  });

  it('资源模型 JSON 失败归模型解析，非致命 loot 警告不盖过链接错误', () => {
    const model = {};
    applyPriority([
      '[Worker-Main/ERROR] [ModelManager]: Failed to load model artifacts:models/item/aqua.json',
      'com.google.gson.JsonParseException: Invalid rotation -12.5 found',
    ].join('\n'), model);
    expect(model.type).toBe('model_parse');

    const linkage = { type: 'linkage' };
    applyPriority([
      '[Render thread/WARN]: Unable to decode loot conditions',
      'com.google.gson.JsonSyntaxException: Unknown type \'minecraft:alternatives\'',
      '[Render thread/ERROR]: Unreported exception thrown!',
      'java.lang.NoSuchMethodError: incrementCurrentModelPartDepth()',
    ].join('\n'), linkage);
    expect(linkage.type).toBe('linkage');

    const crash = { type: 'linkage' };
    applyPriority([
      '[Render thread/ERROR]: Parsing error loading recipe extradelight:create_mixing/candy_cyan: JsonSyntaxException: Invalid recipe type',
      '[Render thread/ERROR]: Unreported exception thrown!',
      'Description: Unexpected error',
      "java.lang.NoSuchMethodError: 'void traben.entity_texture_features.features.ETFRenderContext.incrementCurrentModelPartDepth()'",
    ].join('\n'), crash);
    expect(crash.type).toBe('linkage');
  });

  it('世界生成非法方块属性高于前置检查 JSON 警告', () => {
    const e = { type: 'config_parse', suspectPage: 'configfiletypehandler-configloadingexception' };
    applyPriority([
      '[Forge Version Check/WARN]: Failed to process update information',
      'com.google.gson.JsonSyntaxException: Expected BEGIN_OBJECT but was STRING at line 9 column 1',
      '---- Minecraft Crash Report ----',
      'Description: Feature placement',
      'java.lang.IllegalArgumentException: Cannot set property DirectionProperty{name=facing} to up on Block{minecraft:chest}, it is not an allowed value',
    ].join('\n'), e);
    expect(e.type).toBe('worldgen_state');
    expect(e.suspectPage).toBeUndefined();

    const warning = {};
    applyPriority([
      '[Forge Version Check/WARN]: Failed to process update information',
      'com.google.gson.JsonSyntaxException: Expected BEGIN_OBJECT but was STRING at line 9 column 1',
      'at net.minecraftforge.fml.VersionChecker$1.process(VersionChecker.java:183)',
    ].join('\n'), warning);
    expect(warning.type).toBeUndefined();
  });
});

describe('9 类失败的最小 Mock 回归', () => {
  it('Fabric HARD_DEP 缺模块：点名模块，不退化成泛化标题', () => {
    const e = extractEntities([
      'Loading Minecraft 26.3 with Fabric Loader 0.20.1',
      'Immediate reason: [HARD_DEP_NO_CANDIDATE void_s_titans_datapack_v2_0 2.0.0 {depends fabric-resource-loader-v0 @ [*]}]',
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('fabric-resource-loader-v0');
    const s = card(e);
    expect(s.fault).toContain('前置');
    expect(s.evidence).toContain('fabric-resource-loader-v0');
  });

  it('Kotlin 语言提供器：点名 kotlinforforge，不写 NeoForge', () => {
    const e = extractEntities([
      'Loading Minecraft 1.20.1 with Forge 47.4.0',
      'Failure message: Mod File libIPN-forge-1.20-4.0.2.jar needs language provider kotlinforforge:4.3 or above to load',
    ].join('\n'));
    expect(e.type).toBe('kotlin_provider');
    const s = card(e);
    expect(s.fault).toContain('Kotlin');
    expect(s.evidence).toContain('kotlinforforge');
    expect(s.fault).not.toContain('NeoForge');
    expect(s.evidence).not.toContain('NeoForge');
  });

  it('Mixin 注入失败优先于 Fabric entrypoint', () => {
    const e = extractEntities([
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'muzzle_guard' at 'cn.blockforge.MuzzleGuardMod'!",
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Redirector x$y in non_identity2_bridge',
    ].join('\n'));
    expect(e.type).toBe('mixin');
    const s = card(e);
    expect(s.fault).toContain('Mixin');
    expect(s.fault).not.toContain('entrypoint');
    expect(s.fault).not.toContain('muzzle_guard');
  });

  it('OSHI setutxent 不误判成移动端 JNA', () => {
    const e = extractEntities([
      'at oshi.software.os.linux.LinuxOperatingSystemFFM.<clinit>(LinuxOperatingSystemFFM.java:105)',
      'Caused by: java.util.NoSuchElementException: Symbol not found: setutxent',
    ].join('\n'));
    expect(e.type).toBe('oshi_ffm');
    const s = card(e);
    expect(s.fault).toContain('OSHI');
    expect(s.fault).not.toContain('JNA');
    expect(s.evidence).toContain('setutxent');
  });

  it('SIGSEGV/libc 卡片包含信号', () => {
    const e = extractEntities([
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x0000007e90876c50, pid=17302, tid=17408',
      '# Problematic frame:',
      '# C  [libc.so+0x7cc49]',
    ].join('\n'));
    expect(e.type).toBe('native_crash');
    const s = card(e);
    expect(`${s.fault} ${s.evidence}`).toContain('SIGSEGV');
  });

  it('Sodium/Iris 冲突：点名两个模组，不退化成泛化标题', () => {
    const e = extractEntities([
      'Immediate reason: [NEG_HARD_DEP sodium 0.9.3+mc26.3 {breaks iris @ [<=1.12.0]}, HARD_DEP iris 1.11.7+mc26.3 {depends sodium @ [0.9.x]}]',
    ].join('\n'));
    expect(e.type).toBe('fabric_version_mismatch');
    const s = card(e);
    expect(s.fault).toContain('sodium');
    expect(s.fault).toContain('iris');
    expect(s.fault).not.toContain('模组与游戏或彼此不兼容（Fabric）');
  });

  it('证书过期优先于 JSON 解析错误', () => {
    const e = extractEntities([
      'Caused by: javax.net.ssl.SSLHandshakeException: PKIX path validation failed: java.security.cert.CertPathValidatorException: validity check failed',
      'Caused by: java.security.cert.CertificateExpiredException: NotAfter: Mon Dec 22 07:48:07 CST 2025',
      'Caused by: com.google.gson.JsonParseException: Expected BEGIN_OBJECT but was STRING',
    ].join('\n'));
    expect(e.type).toBe('auth_cert');
    const s = card(e);
    expect(s.fault).toContain('证书');
    expect(s.fault).not.toContain('IllegalStateException');
    expect(s.evidence).toContain('PKIX');
  });

  it('fabric_loader_dependencies.json 解析失败：点名文件', () => {
    const e = extractEntities([
      'net.fabricmc.loader.impl.FormattedException: Failed to parse E:\\mc\\config\\fabric_loader_dependencies.json',
      'Caused by: net.fabricmc.loader.impl.metadata.ParseMetadataException: Error reading fabric.mod.json file for mod at unknown location: fabricloader is not an allowed dependency key',
    ].join('\n'));
    expect(e.type).toBe('config_parse');
    expect(e.suspectPage).toBe('data-parse-general');
    const s = card(e);
    expect(s.fault).toContain('fabric_loader_dependencies.json');
    expect(s.fault).not.toContain('模组与游戏或彼此不兼容');
  });

  it('session.lock 优先于着色器错误', () => {
    const e = extractEntities([
      'java.lang.RuntimeException: Failed to check session lock, aborting',
      'java.lang.RuntimeException: Failed to load required shader programs:',
    ].join('\n'));
    expect(e.type).toBe('session_lock');
    const s = card(e);
    // 日志里没有出现 session.lock 这个文件名时，不写死文件名
    expect(s.fault).toContain('另一个游戏进程');
    expect(s.fault).not.toContain('session.lock');
    expect(s.fault).not.toContain('着色器');
    const s2 = card(extractEntities('java.lang.RuntimeException: Failed to check session lock, aborting\nsession.lock'));
    expect(s2.fault).toContain('session.lock');
  });

  it('根因类型替换后清掉旧异常留下的 suspectPage', () => {
    const e = { type: 'linkage', suspectPage: 'nosuchmethoderror' };
    applyPriority([
      'java.lang.NoSuchMethodException: old optional warning',
      'Caused by: java.util.ConcurrentModificationException',
      'at TRANSFORMER/create@6.0.8/com.simibubi.create.foundation.data.RuntimeDataGenerator.insertIntoPack(RuntimeDataGenerator.java:54)',
    ].join('\n'), e);
    expect(e.type).toBe('concurrent_mod');
    expect(e.suspectPage).toBeUndefined();
  });
});
