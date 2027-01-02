import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildSolution, cleanVersion, extractEntities, formatRange } from './solutions';
import { getFact } from './factInterface';
import { ENTITY_LABEL } from './entityLabels';
import { condenseLog, detectLaunchState, detectOutcome, matchError, repairBrokenRedaction } from './matcher';

describe('第 15 轮日志回归', () => {
  it('Fabric breaks 冲突优先于同时缺失的前置', () => {
    const log = [
      'Mod resolution failed',
      'Immediate reason: [HARD_DEP demo 1.0 {depends helper @ [1.0]}, NEG_HARD_DEP sodium 0.9.4 {breaks demo @ [<=1.0]}]',
      " - 模组 'Demo' (demo) 1.0 需要 helper 的 1.0 及以上版本，但没有安装它！",
      " - 模组 'Demo' (demo) 1.0 需要 模组 'Helper' (helper) 的 1.0 及以上版本，但已经安装了的版本 0.9 不对！",
      " - 模组 'Sodium' (sodium) 0.9.4 与 模组 'Demo' (demo) 的 1.0 及以下版本 不兼容，但已经安装了的版本是 1.0！",
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('dep_version_mismatch');
    expect(ENTITY_LABEL[e.type]).toBe('fabric-incompatible');
    expect(e.modIncompatibilities.some((c) => c.requester === 'sodium' && c.target === 'demo')).toBe(true);
    const s = buildSolution({ id: ENTITY_LABEL[e.type], title: 'Fabric 不兼容' }, e);
    expect(s.fault).toContain('冲突');
    expect(s.evidence).toContain('sodium');
    expect(s.evidence).toContain('demo');
  });

  it('损坏的主类参数使用 JVM 参数页，不误报找不到游戏', () => {
    const e = extractEntities([
      'Java argument: 123456',
      'Error: Could not find or load main class 123456',
      'Caused by: java.lang.ClassNotFoundException: 123456',
    ].join('\n'));
    expect(e.type).toBe('bad_main_class');
    expect(e.mainClass).toBe('123456');
    expect(e.suspectPage).toBe('jvm-option-invalid');
    const s = buildSolution({ id: e.suspectPage, title: 'JVM 启动失败' }, e);
    expect(s.fault).toContain('123456');
  });

  it('Vulkan 缺特性后成功回退 OpenGL 并进入游戏时不判崩溃', () => {
    const log = [
      '[Render thread/WARN]: Device [Example GPU] does not support required extensions from FeatureSet [Minecraft base required], missing: [VK_KHR_dynamic_rendering]',
      '[Render thread/INFO]: Using graphics backend OpenGL, using drivers: Example GL driver',
      '[Render thread/INFO]: Sound engine started',
      '[Server thread/INFO]: logged in with entity id 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBeUndefined();
    expect(e.gpu).toBe('Example GPU');
    expect(e.missing).toBe('VK_KHR_dynamic_rendering');
  });

  it('Vulkan 缺特性导致后端失败时仍保留崩溃实体', () => {
    const log = [
      '[Render thread/WARN]: Device [Example GPU] does not support required extensions, missing: [VK_KHR_dynamic_rendering]',
      'Backend failure reason: vulkan_missing_extension',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('vulkan_missing');
    expect(ENTITY_LABEL[e.type]).toBe('vulkan-missing-feature');
  });

  it('Forge/Fabric 空版本范围不串行，保留每个依赖的真实要求方', () => {
    const log = [
      'Missing or unsupported mandatory dependencies:',
      "\tMod ID: 'connectormod', Requested by: 'continuity', Expected range: '', Actual version: '[MISSING]'",
      "\tMod ID: 'ftblibrary', Requested by: 'ftbultimine', Expected range: '[2001.2.1,)', Actual version: '[MISSING]'",
      "\tMod ID: 'fabric_api', Requested by: 'continuity', Expected range: '', Actual version: '0.92.6+1.11.14+1.20.1'",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.depIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'connectormod', modId: 'continuity', range: '', missing: true }),
      expect.objectContaining({ id: 'ftblibrary', modId: 'ftbultimine', range: '[2001.2.1,)', missing: true }),
      expect.objectContaining({ id: 'fabric_api', modId: 'continuity', range: '', missing: false }),
    ]));
    expect(e.deps).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'connectormod', modId: 'continuity', range: '' }),
      expect.objectContaining({ id: 'ftblibrary', modId: 'ftbultimine', range: '[2001.2.1,)' }),
    ]));
    expect(e.deps.find((d) => d.id === 'connectormod')?.range).toBe('');
    expect(e.type).toBe('missing_dep');
    expect(e.deps.map((d) => d.id)).not.toContain('fabric_api');
    expect(buildSolution({}, e).steps.join(' ')).not.toContain('Fabric Loader 的发布页');
  });

  it('Fabric 本地化依赖清单保留撇号模组名、缺失前置和 Fix 替换', () => {
    const log = [
      "Immediate reason: [HARD_DEP sodium 0.9.4 {depends sodium-extra @ [>=0.9.5]}]",
      "Reason: [HARD_DEP demo 1.0 {depends mint_lib @ [>=0.5.1]}]",
      "Fix: add [add:mint_lib 0.5.1 ([[0.5.1,∞)])], remove [], replace [[sodium 0.9.4] -> add:sodium 0.9.2 ([[0.9.2,0.9.2]])]",
      " - 模组 'Reese's Sodium Options' (reeses-sodium-options) 2.2.6 需要 模组 'Sodium' (sodium) 的 0.9.2 版本，但已经安装了的版本 0.9.4 不对！",
      ' - 模组 \'Demo\' (demo) 1.0 需要 mint_lib 的 0.5.1 及以上版本，但没有安装它！',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.dependencyIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ requester: 'reeses-sodium-options', target: 'sodium' }),
      expect.objectContaining({ requester: 'demo', target: 'mint_lib', actual: '[MISSING]' }),
    ]));
    const s = buildSolution({}, e);
    expect(s.steps.join(' ')).toContain('安装 mint_lib 0.5.1');
    expect(s.steps.join(' ')).toContain('Sodium（sodium）从 0.9.4 换成 0.9.2');
    expect(s.steps.filter((x) => x.includes('Sodium（sodium）'))).toHaveLength(1);
  });
});

describe('版本区间格式化', () => {
  it('左闭右开区间改成大于小于', () => {
    expect(formatRange('[1.20.1,1.21)')).toBe('大于等于 1.20.1、小于 1.21');
    expect(formatRange('(1.20.1,1.21]')).toBe('大于 1.20.1、小于等于 1.21');
    expect(formatRange('[>=26.4 <27.1]')).toBe('大于等于 26.4、小于 27.1');
    expect(formatRange('0.30.3- ~ 0.31.0-')).toBe('大于等于 0.30.3、小于 0.31.0');
    expect(formatRange('[47.4.0,)')).toBe('大于等于 47.4.0');
    expect(formatRange('(,1.0]')).toBe('小于等于 1.0');
    expect(cleanVersion('0.30.3-')).toBe('0.30.3');
  });
});

describe('solutionEngine 实体抽取', () => {
  it('识别缺失前置模组', () => {
    const e = extractEntities(
      "- mod 'Trender' (trender) 1.0.17 requires any version of fabric-api, which is missing!"
    );
    expect(e.type).toBe('missing_dep');
    expect(e.modId).toBe('trender');
    expect(e.depId).toBe('fabric-api');
    const s = buildSolution({ id: 'mod-dependency-missing', title: '缺前置' }, e);
    expect(s.steps.join('\n')).toContain('fabric-api');
    expect(s.steps[0]).toContain('fabric-api');
    expect(s.steps[0]).toContain('Minecraft');
  });

  it('识别 Forge 崩溃报告的 Failure message 缺前置', () => {
    const e = extractEntities([
      '-- MOD jei --',
      '\tFailure message: Mod jei requires mezz_config 0.6.10 or above, and below 1.0.0',
      '\t\tCurrently, mezz_config is not installed',
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.fmRows).toHaveLength(1);
    expect(e.fmRows[0]).toMatchObject({
      mod: 'jei',
      dep: 'mezz_config',
      range: '[0.6.10,1.0.0)',
      missing: true,
    });
    const s = buildSolution({ id: 'mod-dependency-missing', title: '缺前置' }, e);
    expect(s.fault).toBe('缺少前置模组');
    expect(s.evidence).toContain('jei 需要 mezz_config');
    expect(s.evidence).toContain('当前没有安装');
  });

  it('识别 Forge Failure message 的依赖版本不满足', () => {
    const e = extractEntities([
      '\tFailure message: Mod planetsplus requires ad_astra 1.15.19 or above, and below 1.16.6,',
      '\t\tCurrently, ad_astra is 1.15.5',
    ].join('\n'));
    expect(e.type).toBe('version_mismatch');
    expect(e.target).toBe('ad_astra');
    expect(e.expected).toBe('[1.15.19,1.16.6)');
    expect(e.actual).toBe('1.15.5');
    const s = buildSolution({ id: 'mod-dependency-missing', title: '版本' }, e);
    expect(s.fault).toContain('ad_astra');
    expect(s.fault).toContain('版本不符合要求');
    expect(s.evidence).toContain('1.15.5');
  });

  it('版本不满足的 fault 不回显 [object Set]', () => {
    const e = extractEntities([
      'Mod Loading has failed',
      'Failure message: Mod xiaoxiang_cultivation requires minecraft 1.20.1 or above, and below 1.21,',
      '\tCurrently, minecraft is 26.4',
    ].join('\n'));
    expect(e.type).toBe('version_mismatch');
    const s = buildSolution({ id: 'mod-dependency-missing', title: '版本' }, e);
    expect(s.fault).toContain('minecraft');
    expect(s.fault).toContain('版本不符合要求');
    expect(s.fault).not.toContain('[object Set]');
    expect(s.evidence).toBe('xiaoxiang_cultivation 需要 minecraft 大于等于 1.20.1、小于 1.21，当前是 26.4');
    expect(s.steps.join('\n')).not.toContain('[object Set]');
  });

  it('Forge 重复模组列表点名 Mod ID 和文件', () => {
    const e = extractEntities([
      "[main/ERROR]: Found duplicate mods:",
      "\tMod ID: 'rubidium' from mod files: rubidium-mc1.20.1-0.7.1a.jar, embeddium-0.3.31+mc1.20.1.jar",
      'net.minecraftforge.fml.loading.EarlyLoadingException: Duplicate mods found',
    ].join('\n'));
    expect(e.type).toBe('duplicate_mods');
    expect(e.suspectPage).toBeUndefined();
    expect(ENTITY_LABEL[e.type]).toBe('earlyloadingexception');
    const s = buildSolution({ id: 'earlyloadingexception', title: 'x' }, e);
    expect(s.fault).toContain('rubidium');
    expect(s.evidence).toContain('embeddium-0.3.31+mc1.20.1.jar');
    expect(s.steps[0]).toContain('只保留一个');
  });

  it('交叉 jar 的重复 Mod ID 不因文件数量改判成两端模组列表不一致', () => {
    const manyMods = Array.from({ length: 45 }, (_, i) => `Found mod file sample-${i}.jar`).join('\n');
    const e = extractEntities([
      manyMods,
      'Found duplicate mods:',
      "\tMod ID: 'sampleapi' from mod files: sampleapi-base.jar, sampleapi-extra.jar",
      'EarlyLoadingException: Duplicate mods found',
    ].join('\n'));
    expect(e.type).toBe('duplicate_mods');
    expect(e.suspectPage).toBeUndefined();
    expect(ENTITY_LABEL[e.type]).toBe('earlyloadingexception');
    const s = buildSolution({ id: 'earlyloadingexception', title: 'x' }, e);
    expect(s.fault).not.toContain('客户端');
    expect(s.steps[0]).toContain('只保留一个');
  });

  it('最终反射访问崩溃优先于早期入口 AbstractMethodError 警告', () => {
    const e = extractEntities([
      'Failed to run compatibility entrypoint',
      'java.lang.AbstractMethodError: Method example.Entrypoint.initialize()V is abstract',
      '---- Minecraft Crash Report ----',
      'Description: Exception in server tick loop',
      'com.google.gson.JsonIOException: Failed making field accessible',
      'Caused by: java.lang.reflect.InaccessibleObjectException: Unable to make field private final java.lang.String java.io.File.path accessible: module java.base does not "opens java.io" to unnamed module',
      '\tat example.storage.Storage.save(Storage.java:42)',
    ].join('\n'));
    expect(e.type).toBe('reflection_access');
    expect(e.reflectionOpens).toBe('java.io');
    const s = buildSolution({ id: 'runtimeexception', title: 'x' }, e);
    expect(s.fault).toContain('java.io');
    expect(s.evidence).toContain('InaccessibleObjectException');
    expect(s.steps.join('\n')).not.toContain('前置');
  });

  it('最终崩溃的世界生成 AbstractMethodError 使用接口实现证据而非 Suspect Mod 因果', () => {
    const e = extractEntities([
      'java.lang.IllegalArgumentException: unrelated command argument',
      '---- Minecraft Crash Report ----',
      'Description: Exception initializing level',
      "java.lang.AbstractMethodError: Receiver class example.world.Generator$$Lambda$1 does not define or inherit an implementation of the resolved method 'abstract example.world.FluidStatus sampleMethod(int, int, int)' of interface example.world.FluidPicker.",
      '\tat example.world.Generator.sample(Generator.java:12) ~[client.jar] {pl:mixin:APP:sample.mixins.json:world.GeneratorMixin from mod sample_world}',
      'Suspected Mods:',
      '\tSample Addon (sample_addon), Version: 1.0',
      'Stacktrace:',
    ].join('\n'));
    expect(e.type).toBe('linkage');
    expect(e.absWorldgen).toBe(true);
    expect(e.absOwner).toBe('example.world.FluidPicker');
    expect(e.absAffectedMods).toContain('sample_world');
    const s = buildSolution({ id: 'abstractmethoderror', title: 'x' }, e);
    expect(s.fault).toContain('抽象方法');
    expect(s.evidence).toContain('resolved method');
    expect(s.evidence).toContain('sample_world');
    expect(s.fault).not.toContain('sample_addon');
    expect(s.steps.join('\n')).not.toContain('IllegalArgumentException');
  });

  it('原生库 ELF 架构错误优先于辅助进程权限错误', () => {
    const e = extractEntities([
      'java.io.IOException: error=13, Permission denied',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.UnsatisfiedLinkError: /data/app/example/lib/native/sample-render.so: dlopen failed: is for EM_X86_64 (62) instead of EM_AARCH64 (183)',
    ].join('\n'));
    expect(e.type).toBe('native_lib');
    expect(e.archMismatch).toBe(true);
    expect(e.haveArch).toBe('EM_X86_64 (62)');
    expect(e.needArch).toBe('EM_AARCH64 (183)');
    const s = buildSolution({ id: 'unsatisfied-link-error', title: 'x' }, e);
    expect(s.fault).toContain('sample-render.so');
    expect(s.evidence).toContain('EM_AARCH64 (183)');
    expect(s.steps.join('\n')).not.toContain('Permission denied');
    expect(s.steps.join('\n')).not.toContain('启动器 / Java');
  });

  it('boot layer 的非法路径不误判成 Java 运行时损坏', () => {
    const e = extractEntities('Error occurred during initialization of boot layer\njava.nio.file.InvalidPathException: Illegal char');
    expect(e.type).toBe('invalid_path');
    expect(ENTITY_LABEL[e.type]).toBe('invalid-path-illegal-char');
    const s = buildSolution({ id: 'invalid-path-illegal-char', title: 'x' }, e);
    expect(s.fault).toContain('路径');
    expect(s.evidence).toContain('InvalidPathException');
    expect(s.fault + s.steps.join('\n')).not.toContain('损坏');
  });

  it('多个模组需要同一个前置时全部点名', () => {
    const e = extractEntities([
      'Failure message: Mod createdeco requires create any',
      '\tCurrently, create is not installed',
      'Failure message: Mod create_structures requires create 0.5.1.a or above',
      '\tCurrently, create is not installed',
      'Failure message: Mod interiors requires create 6 or above',
      '\tCurrently, create is not installed',
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.fmRows).toHaveLength(3);
    const s = buildSolution({ id: 'mod-dependency-missing', title: '缺前置' }, e);
    expect(s.fault).toBe('缺少前置模组');
    expect(s.evidence).toContain('createdeco');
    expect(s.evidence).toContain('create_structures');
    expect(s.evidence).toContain('interiors');
  });

  it('多个不同前置缺失时按多个前置处理', () => {
    const e = extractEntities([
      'Failure message: Mod alpha requires beta 1.0 or above',
      '\tCurrently, beta is not installed',
      'Failure message: Mod alpha requires gamma any',
      '\tCurrently, gamma is not installed',
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    const s = buildSolution({ id: 'mod-dependency-missing', title: '缺前置' }, e);
    expect(s.fault).toBe('缺少多个前置模组');
    expect(s.evidence).toContain('beta');
    expect(s.evidence).toContain('gamma');
  });

  it('多前置缺失时同时保留“替换不兼容模组”的建议', () => {
    const log = [
      'net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!',
      '\t - 安装 fabric-api，0.155.0+26.2 及以上版本。',
      '\t - 安装 forgeconfigapiport，26.2.0 及以上版本。',
      "\t - 将 模组 'Sodium' (sodium) 0.9.4+mc26.2 替换为与这一模组兼容的 任意 0.9.x 版本：",
      '\t\t - iris 1.11.4+mc26.2',
      "\t - 模组 'AppleSkin' (appleskin) 3.0.10+mc26.2 需要 fabric-api 的 任意版本，但没有安装它！",
      "\t - 模组 'Open Parties and Claims' (openpartiesandclaims) 0.34.1 需要 forgeconfigapiport 的 26.2.0 及以上版本，但没有安装它！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.deps.length).toBe(2);
    expect(e.replaceMod && e.replaceMod.id).toBe('sodium');
    expect(e.replaceMod.peer).toBe('iris');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'dep' }, e);
    expect(s.evidence).toContain('Sodium');
    expect(s.evidence).toContain('iris');
    expect(s.steps.join(' ')).toContain('Sodium');
  });

  it('识别版本区间不满足并保留完整区间', () => {
    const e = extractEntities(
      "Mod ID: 'minecraft', Requested by: 'xiaoxiang_cultivation', Expected range: '[1.20.1,1.21)', Actual version: '26.4'"
    );
    expect(e.type).toBe('version_mismatch');
    expect(e.expected).toBe('[1.20.1,1.21)');
    expect(e.actual).toBe('26.4');
    const s = buildSolution({ id: 'x', title: '版本' }, e);
    expect(s.steps[0]).toContain('xiaoxiang_cultivation');
  });

  it('依赖完全缺失时按缺前置处理', () => {
    const e = extractEntities(
      "Mod ID: 'banira_codex', Requested by: 'aotake_sweep', Expected range: '[2.0.0,3.0.0)', Actual version: '[MISSING]'"
    );
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('banira_codex');
  });

  it('识别 FerriteCore / Radium 冲突', () => {
    const e = extractEntities(
      'CrashNeighborTable.crashOnAccess ... FastImmutableTable ... populateNeighborTable'
    );
    expect(e.type).toBe('ferrite_radium');
    const s = buildSolution({ id: 'unsupported-operation', title: '不支持的操作' }, e);
    expect(s.fault).toContain('FerriteCore');
    expect(s.steps.join('\n')).toContain('populateNeighborTable');
  });

  it('识别 Forge 补丁 jar 缺失', () => {
    const e = extractEntities(
      'Caused by: java.lang.IllegalStateException: Could not find .forge_patched_minecraft in classloader SecureModuleClassLoader[SECURE-BOOTSTRAP]@1'
    );
    expect(e.type).toBe('forge_patch_missing');
    const s = buildSolution({ id: 'forge-install-corrupted', title: 'Forge 安装损坏' }, e);
    expect(s.fault).toContain('Forge');
    expect(s.steps.join('\n')).toContain('重新安装');
  });

  it('识别 ASM 模块路径冲突', () => {
    const e = extractEntities(
      "Caused by: java.lang.IllegalStateException: Module named org.objectweb.asm was already on the JVM's module path"
    );
    expect(e.type).toBe('asm_module_conflict');
  });

  it('识别退出码 137 并给出内存处理', () => {
    const e = extractEntities('OpenJDK exited with code : 137');
    expect(e.exitCode).toBe(137);
    const s = buildSolution({ id: 'exit-code-137', title: 'exit 137' }, e);
    expect(s.steps.join('\n')).toContain('内存');
  });

  it('识别 Metaspace / 区块 NBT / ID 冲突', () => {
    expect(extractEntities('java.lang.OutOfMemoryError: Metaspace').type).toBe('metaspace');
    expect(extractEntities('java.io.IOException: Chunk NBT read error').type).toBe('chunk_nbt');
    const e = extractEntities('java.lang.IllegalArgumentException: ID already registered: foo:bar');
    expect(e.type).toBe('id_conflict');
    expect(e.regId).toBe('foo:bar');
  });

  it('识别 ticking entity 坐标', () => {
    const e = extractEntities('Description: Ticking entity\n at BlockPos{x=12, y=64, z=-3}');
    expect(e.type).toBe('ticking_entity');
    expect(e.coords).toContain('12');
  });

  it('识别 ticking entity 的实体类型和精确坐标', () => {
    const log = [
      'Description: Ticking entity',
      '-- Entity being ticked --',
      '\tEntity Type: xiaoxiang_cultivation:qingxiao_yulin (com.xiaoxiang.cultivation.entity.QingxiaoYulinEntity)',
      "\tEntity's Exact location: -577.51, 62.00, -97.00",
      'Caused by: java.lang.NullPointerException: Cannot invoke "LivingEntity.m_20182_()" because "victim" is null',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_entity');
    expect(e.entityType).toBe('xiaoxiang_cultivation:qingxiao_yulin');
    expect(e.coords).toBe('-577.51,62.00,-97.00');
    const s = buildSolution({ id: 'ticking-entity', title: 'tick' }, e);
    expect(s.fault).toContain('xiaoxiang_cultivation:qingxiao_yulin');
    expect(s.evidence).toContain('-577.51');
    expect(s.steps.join('\n')).toContain('xiaoxiang_cultivation');
    expect(s.steps.join('\n')).toContain('单独处理');
    expect(s.steps.join('\n')).not.toContain('/kill @e[type=');
  });

  it('exit 6 根据当前渲染器给不同的第一步', () => {
    const kw = buildSolution({ id: 'exit-code-6', title: 'exit 6' }, extractEntities('Renderer: Krypton Wrapper\nOpenJDK exited with code : 6'));
    expect(kw.steps[0]).toContain('MobileGlues');
    expect(kw.steps.join('\n')).toContain('shaderpacks');
    expect(kw.steps.join('\n')).toContain('渲染');
    const mg = buildSolution({ id: 'exit-code-6', title: 'exit 6' }, extractEntities('Renderer: MobileGlues\nOpenJDK exited with code : 6'));
    expect(mg.steps[0]).toContain('MobileGlues');
    expect(mg.steps[0]).not.toContain('换成 MobileGlues');
  });

  it('401 只在认证上下文里成立', () => {
    // 内存统计、对象地址里的 401 不是认证失败
    expect(extractEntities('Memory (non-head): used: 401MiB, committed: 411MiB').type).toBeUndefined();
    expect(extractEntities('Lambda/0x00000008013ee000@401aab79').type).toBeUndefined();
    // 真正的 401 仍然要识别
    expect(extractEntities('HTTP 401 Unauthorized from sessionserver').type).toBe('auth_401');
    expect(extractEntities('Server returned HTTP response code: 401 for URL').type).toBe('auth_401');
    expect(extractEntities('com.mojang.realmsclient.exception.RealmsServiceException: (401)').type).toBe('auth_401');
  });

  it('401 认证失败带上接口路径和 SignedJWT 细节', () => {
    const log = [
      'InvalidCredentialsException: Status: 401',
      'ErrorResponse[path=/player/attributes, error=Unauthorized]',
      'RealmsServiceException: Failed to parse into SignedJWT',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('auth_401');
    expect(e.authPath).toBe('/player/attributes');
    expect(e.signedJwt).toBe(true);
    const s = buildSolution({ id: 'http-401', title: '401' }, e);
    expect(s.evidence).toContain('/player/attributes');
    expect(s.evidence).toContain('SignedJWT');
  });

  it('识别客户端 payload 方向错误并给出模组名', () => {
    const log = [
      'Caused by: java.lang.UnsupportedOperationException: Payload frozenlib:customize_cape may not be sent to the server!',
      'Caused by: java.lang.UnsupportedOperationException: Payload tacz:client_player_draw_gun may not be sent to the server!',
      'Memory (non-head): used: 401MiB, committed: 411MiB',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('payload_side');
    expect(e.payloadMods).toEqual(['frozenlib', 'tacz']);
    const s = buildSolution({ id: 'unsupportedoperationexception', title: 'unsupported' }, e);
    expect(s.fault).toContain('网络包方向');
    expect(s.steps.join('\n')).toContain('frozenlib');
    expect(s.steps.join('\n')).toContain('tacz');
    expect(s.steps.join('\n')).not.toContain('Forbric');
    expect(s.steps.join('\n')).toContain('Connector');
  });

  it('Forbric 日志优先归到融合加载器问题', () => {    const e = extractEntities('forbric-kernel-0.3.1-beta2\nPayload tacz:client_player_draw_gun may not be sent to the server!');
    expect(e.type).toBe('payload_side');
    expect(e.forbric).toBe(true);
    const s = buildSolution({ id: 'unsupportedoperationexception', title: 'unsupported' }, e);
    expect(s.fault).toContain('Forbric');
    expect(s.steps[0]).toContain('换回纯 Fabric');
  });

  it('识别 ResourceLocation 非法字符并点名模组', () => {
    const log = [
      'java.util.concurrent.ExecutionException: net.minecraft.ResourceLocationException: Non [a-z0-9/._-] character in path of location: arcanevortex:auto_vanilla_淬炼金核',
      '  at com.erchien.arcanevortex.ArcaneVortex.rl(ArcaneVortex.java:34)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('invalid_rl');
    expect(e.rlNamespace).toBe('arcanevortex');
    expect(e.rlMod).toBe('ArcaneVortex');
    const s = buildSolution({ id: 'resource-location-invalid-char', title: 'rl' }, e);
    expect(s.steps[0]).toContain('ArcaneVortex');
  });

  it('MobileGlues 的 maxGlslCacheSize 不会触发着色器实体', () => {
    expect(extractEntities('[MobileGlues] Setting: maxGlslCacheSize = 200').type).toBeUndefined();
  });

  it('识别 Vulkan 缺特性，且不被 401 警告覆盖', () => {
    const log = [
      'Device [Mali-G57 MC2] does not support required features from FeatureSet [Minecraft base required], missing: [A.vertexAttributeInstanceRateDivisor, B.multiDrawIndirect]',
      'Friends service unauthorized (401) — Invalid token',
      'RealmsServiceException: HTTP 401 Unauthorized',
      'Description: Render Frame',
      '---- Minecraft Crash Report ----',
      'java.lang.IllegalStateException: Failed to wait for frame completion',
      'Backend failure message: Device missing capabilities',
      'Backend failure reason: vulkan_missing_extension',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('vulkan_missing');
    expect(e.gpu).toBe('Mali-G57 MC2');
    expect(e.missing).toContain('multiDrawIndirect');
    const s = buildSolution({ id: 'vulkan-missing-feature', title: 'vulkan' }, e);
    expect(s.steps.join('\n')).toContain('opengl');
  });

  it('有崩溃报告时不再把 401 警告当成账号认证实体', () => {
    const log = 'Friends service unauthorized (401)\n---- Minecraft Crash Report ----\nReportedException: boom';
    expect(extractEntities(log).type).toBeUndefined();
  });

  it('退出游戏时 vulkan.adreno.so SIGSEGV 归为退出崩溃', () => {
    const log = [
      'Stopping!',
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x0000007a9c55ae8c, pid=26468, tid=22828',
      '# Problematic frame:',
      '# C  [vulkan.adreno.so+0x159e8c]',
      'OpenJDK exited with code : 6',
      'UnsatisfiedLinkError: /x/libopus4j.so: dlopen failed: library "libm.so.6" not found',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('vulkan_exit_crash');
    expect(e.driver).toBe('vulkan.adreno.so');
    expect(e.exitCode).toBe(6);
    const s = buildSolution({ id: 'sigsegv-sigabrt', title: 'sig' }, e);
    expect(s.steps.join('\n')).toContain('OpenGL');
    expect(s.steps.join('\n')).toContain('存档');
  });

  it('voicechat 的 libm.so.6 不会当成缺本地库', () => {
    const log = 'UnsatisfiedLinkError: /x/libopus4j.so: dlopen failed: library "libm.so.6" not found: needed by /x/libopus4j.so';
    expect(extractEntities(log).type).toBeUndefined();
  });

  it('旧版 LWJGL 缺 SDL 与 liblwjgl 时提示更新启动器', () => {
    const log = [
      'Failed to locate library: liblwjgl.so',
      'NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform',
      'Backend library: LWJGL version: 3.3.6-snapshot',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('old_lwjgl');
    expect(e.lwjgl).toBe('3.3.6-snapshot');
    const s = buildSolution({ id: 'no-class-def-sdl-lwjgl', title: 'sdl' }, e);
    expect(s.evidence).toContain('3.3.6');
    expect(s.steps[0]).toContain('启动器');
  });

  it('识别装错游戏版本的 Fabric 模组', () => {
    const log = [
      "- 模组 'MaLiLib' (malilib) 0.31.0 需要 'Minecraft' (minecraft) 的 从 26.4（含）到 27.1（不含）的任意版本，但已经安装了的版本 1.21.1 不对！",
      "- 模组 'Tweakeroo' (tweakeroo) 0.31.0 需要 'Minecraft' (minecraft) 的 从 26.4（含）到 27.1（不含）的任意版本，但已经安装了的版本 1.21.1 不对！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    expect(e.badMods.length).toBe(2);
    expect(e.actualMc).toBe('1.21.1');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'fabric' }, e);
    expect(s.evidence).toContain('MaLiLib');
    expect(s.steps[0]).toContain('MaLiLib');
  });

  it('识别接口 Mixin 注入冲突并点名冲突模组', () => {
    const log = [
      'Mixin apply for mod createcraftedbeginning failed createcraftedbeginning.mixins.json:compat.sable.BlockGetterMixin',
      'InvalidInterfaceMixinException: @WrapOperation::ccb$clip is not supported in interface mixin',
      'cannot inject into net/minecraft/world/level/BlockGetter::clip',
      'merged by net.sable.aeronautics.scaling.mixin.FallbackClipMixin with priority 2200',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('createcraftedbeginning');
    expect(e.conflictMixin).toContain('FallbackClipMixin');
    expect(e.targetClass).toBe('BlockGetter');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.evidence).toContain('FallbackClipMixin');
    expect(s.steps.join('\n')).toContain('createcraftedbeginning');
  });

  it('识别目标方法找不到并点名模组', () => {
    const log = [
      'Mixin apply failed ticex.slashblade.mixins.json:SummonedSwordMixin -> mods.flammpfeil.slashblade.entity.EntityAbstractSummonedSword',
      "Critical injection failure: @Inject annotation on onHitEntity could not find any targets matching 'onHitEntity'",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('ticex');
    expect(e.mixinName).toBe('SummonedSwordMixin');
    expect(e.targetClass).toBe('EntityAbstractSummonedSword');
    expect(e.missingMethod).toBe('onHitEntity');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.evidence).toContain('onHitEntity');
    expect(s.steps[0]).toContain('onHitEntity');
    expect(s.steps[1]).toContain('ticex');
  });

  it('识别中文缺前置（Cobblemon）', () => {
    const e = extractEntities('安装 cobblemon，1.8.4+1.21.1 版本。');
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('cobblemon');
    expect(e.depRange).toBe('1.8.4+1.21.1');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'fabric' }, e);
    expect(s.evidence).toContain('cobblemon');
    expect(s.steps[0]).toContain('1.8.4+1.21.1');
  });

  it('识别 ClassCastException 并定位不匹配的模组', () => {
    const log = [
      'java.lang.ClassCastException: class mods.flammpfeil.slashblade.compat.playerAnim.VmdAnimation cannot be cast to class java.util.function.Supplier (mods.flammpfeil.slashblade.compat.playerAnim.VmdAnimation is in module slashblade@2.2.2-1.21.1 of loader \'TRANSFORMER\')',
      '\tat TRANSFORMER/sbr_core@1.7.0/net.mrqx.sbr_core.compat.playeranim.PlayerAnimCompatBridge.populateFromPlayerAnimOverrider(PlayerAnimCompatBridge.java:31)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('class_cast');
    expect(e.castMod).toBe('sbr_core');
    expect(e.castTarget).toBe('slashblade');
    const s = buildSolution({ id: 'classcastexception', title: 'cc' }, e);
    expect(s.evidence).toContain('sbr_core');
    expect(s.steps[0]).toContain('sbr_core');
    expect(s.steps.length).toBe(3);
  });

  it('识别 Java 版本过低并算出需要的 Java', () => {
    const log = 'java.lang.UnsupportedClassVersionError: net/minecraft/client/main/Main has been compiled by a more recent version of the Java Runtime (class file version 69.0), this version of the Java Runtime only recognizes class file versions up to 65.0';
    const e = extractEntities(log);
    expect(e.type).toBe('class_version');
    expect(e.requiredClass).toBe(69);
    expect(e.currentClass).toBe(65);
    const s = buildSolution({ id: 'unsupported-class-version', title: 'java' }, e);
    expect(s.fault).toContain('Java 25');
    expect(s.steps[0]).toContain('Java 25');
  });

  it('识别 fabric.mod.json 元数据损坏并点名 jar', () => {
    const e = extractEntities([
      'Caused by: net.fabricmc.loader.impl.metadata.ParseMetadataException: Error reading fabric.mod.json file for mod at /x/mods/optieliteplusz-1.3.8.jar: net.fabricmc.loader.impl.lib.gson.MalformedJsonException: Unterminated object',
    ].join('\n'));
    expect(e.type).toBe('mod_metadata');
    expect(e.metaFile).toBe('fabric.mod.json');
    expect(e.metaJarName).toBe('optieliteplusz-1.3.8.jar');
    const s = buildSolution({ id: 'data-parse-general', title: 'x' }, e);
    expect(s.fault).toContain('fabric.mod.json');
    expect(s.evidence).toContain('optieliteplusz-1.3.8.jar');
    expect(s.steps[0]).toContain('optieliteplusz-1.3.8.jar');
  });

  it('识别 Forge mods.toml 元数据损坏', () => {
    const e = extractEntities(
      'Failed to parse metadata META-INF/mods.toml in /x/mods/foo-1.0.jar: com.electronwill.nightconfig.core.io.ParsingException: Invalid bare key'
    );
    expect(e.type).toBe('mod_metadata');
    expect(e.metaFile).toBe('META-INF/mods.toml');
    expect(e.metaJarName).toBe('foo-1.0.jar');
    const s = buildSolution({ id: 'data-parse-general', title: 'x' }, e);
    expect(s.evidence).toContain('foo-1.0.jar');
  });

  it('识别 Fabric Loader 版本要求并归为 Loader 过低', () => {    const log = [
      'Loading Minecraft 1.21.11 with Fabric Loader 0.18.4',
      " - 模组 'Throwable Discs' (throwablediscs) 1.0.0 需要 模组 'Fabric Loader' (fabricloader) 的 0.20.0 及以上版本，但已经安装了的版本 0.18.4 不对！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('loader_too_old');
    expect(e.loaderReqs[0]).toMatchObject({ target: 'Fabric Loader', range: '[0.20.0,)' });
    const s = buildSolution({ id: 'fabric-loader-too-old', title: 'x' }, e);
    expect(s.fault).toContain('Fabric Loader');
    expect(s.evidence).toContain('0.20.0');
    expect(s.steps[0]).toContain('0.20.0');
  });

  it('识别 Forge ConfigLoadingException 并点名配置文件', () => {    const e = extractEntities([
      'net.minecraftforge.fml.config.ConfigFileTypeHandler$ConfigLoadingException: Failed loading config file modernfix-common.toml of type COMMON for modid modernfix',
      '\tat net.minecraftforge.fml.config.ConfigFileTypeHandler.lambda$reader$1(ConfigFileTypeHandler.java:47)',
    ].join('\n'));
    expect(e.type).toBe('config_parse');
    expect(e.configFile).toBe('modernfix-common.toml');
    expect(e.configMod).toBe('modernfix');
    const s = buildSolution({ id: 'configfiletypehandler-configloadingexception', title: 'x' }, e);
    expect(s.fault).toContain('modernfix-common.toml');
    expect(s.evidence).toContain('modernfix');
  });

  it('识别 fml.toml 的 TOML 解析失败', () => {
    const e = extractEntities([
      'Caused by: java.lang.RuntimeException: Failed to load FML config from /x/config/fml.toml',
      'Caused by: com.electronwill.nightconfig.core.io.ParsingException: Invalid bare key:\tat MC-BOOTSTRAP/TomlParser.parse(TomlParser.java:44)',
    ].join('\n'));
    expect(e.type).toBe('config_parse');
    expect(e.configFile).toContain('fml.toml');
    expect(e.configError).toBe('Invalid bare key:');
    const s = buildSolution({ id: 'configfiletypehandler-configloadingexception', title: 'x' }, e);
    expect(s.fault).toContain('fml.toml');
    expect(s.notes.join('')).toContain('TOML 的键名');
  });

  it('JSON 配置文件解析失败时提示 JSON 的引号/逗号而不是 TOML', () => {
    const e = extractEntities([
      'ConfigFileTypeHandler$ConfigLoadingException: Failed loading config file lightning.json of type COMMON for modid apotheosis',
      'Caused by: com.google.gson.stream.MalformedJsonException: Unterminated array at line 25 column 4 path $.bonuses[1]',
    ].join('\n'));
    expect(e.type).toBe('config_parse');
    expect(e.configFile).toBe('lightning.json');
    const s = buildSolution({ id: 'configfiletypehandler-configloadingexception', title: 'x' }, e);
    expect(s.notes.join('')).toContain('JSON 的引号');
    expect(s.notes.join('')).not.toContain('TOML 的键名');
    expect(s.steps.join('')).toContain('lightning.json');
  });

  it('客户端 SPacketEntity.getEntity 空指针判为实体数据包不同步', () => {
    const log = [
      'Time: 2026-12-06 16:13:45 CST',
      'Description: Error executing task',
      'java.util.concurrent.ExecutionException: java.lang.NullPointerException',
      '\tat java.util.concurrent.FutureTask.report(FutureTask.java:122)',
      'Caused by: java.lang.NullPointerException',
      '\tat net.minecraft.network.play.server.SPacketEntity.getEntity(SourceFile:161)',
      '\tat net.minecraft.client.network.NetHandlerPlayClient.handleEntityMovement(NetHandlerPlayClient.java:620)',
      '\tat net.minecraft.network.play.server.SPacketEntity$S15PacketEntityRelMove.processPacket(SourceFile:67)',
      '  Minecraft Version: 1.12.2',
      '  Suspected Mods: Unknown',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('entity_desync_npe');
    expect(e.entityPacket).toBe('SPacketEntity');
    expect(e.entityHandler).toBe('handleEntityMovement');
    const s = buildSolution({ id: 'entity-desync-npe', title: 'npe' }, e);
    expect(s.fault).toContain('找不到实体');
    expect(s.evidence).toContain('SPacketEntity');
    expect(s.steps.join(' ')).toContain('剔除');
  });

  it('不带 getEntity 的实体包空指针也用日志里的真实类名与方法名', () => {
    const log = [
      'Description: Ticking screen',
      'Caused by: java.lang.NullPointerException',
      '\tat net.minecraft.client.network.NetHandlerPlayClient.handleEntityProperties(NetHandlerPlayClient.java:2084)',
      '\tat net.minecraft.network.play.server.SPacketEntityProperties.processPacket(SourceFile:70)',
      '\tat net.minecraft.network.play.server.SPacketEntityProperties.processPacket(SourceFile:15)',
      '  Minecraft Version: 1.12.2',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('entity_desync_npe');
    expect(e.entityHandler).toBe('handleEntityProperties');
    expect(e.entityPacket).toBe('SPacketEntityProperties');
    const s = buildSolution({ id: 'entity-desync-npe', title: 'npe' }, e);
    expect(s.evidence).toContain('SPacketEntityProperties.processPacket');
    expect(s.evidence).toContain('handleEntityProperties');
    expect(s.evidence).not.toContain('SPacketEntity.getEntity');
  });

  it('坏 jar 的 ASM 警告后面还有崩溃报告时以崩溃报告为准', () => {
    const log = [
      'There was a problem reading the entry module-info.class in the jar C:\\Users\\u\\.minecraft\\mods\\joml-1.10.5.jar - probably a corrupt zip',
      'Unable to read a class file correctly',
      'java.lang.IllegalArgumentException: null',
      '\tat org.objectweb.asm.ClassReader.<init>(ClassReader.java:185)',
      '---- Minecraft Crash Report ----',
      'Description: Error executing task',
      'Caused by: java.lang.NullPointerException',
      '\tat net.minecraft.client.network.NetHandlerPlayClient.handleEntityMovement(NetHandlerPlayClient.java:620)',
      '\tat net.minecraft.network.play.server.SPacketEntity.getEntity(SourceFile:161)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('entity_desync_npe');
    expect(e.entityPacket).toBe('SPacketEntity');
  });

  it('只有坏 jar 的 ASM 警告时才按 jar 损坏处理', () => {
    const log = [
      'Unable to read a class file correctly',
      'java.lang.IllegalArgumentException: null',
      '\tat org.objectweb.asm.ClassReader.<init>(ClassReader.java:185)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('asm_parse');
    const s = buildSolution({ id: 'illegalargumentexception', title: 'asm' }, e);
    expect(s.fault).toContain('无法解析的 class');
  });

  it('Fabric entrypoint 的 NoSuchMethodError 判为游戏版本不匹配并点名编译版本', () => {
    const log = [
      "java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'shooting_star_ss21' at 'dev.ss21.quasar.QuasarAddon'!",
      '\tat net.fabricmc.loader.impl.FabricLoaderImpl.invokeEntrypoints(FabricLoaderImpl.java:416)',
      "Caused by: java.lang.NoSuchMethodError: 'net.minecraft.server.world.ChunkTicketType net.minecraft.server.world.ChunkTicketType.method_14291(java.lang.String, java.util.Comparator)'",
      '\tat knot//dev.ss21.quasar.QuasarTicket.<clinit>(QuasarTicket.java:9)',
      '\tat knot//dev.ss21.quasar.QuasarSounds.init(QuasarSounds.java:29)',
      '   - shooting_star_ss21_multi 1.8.0',
      '      \\-- shooting_star_ss21 1.8.0+mc1.21.1',
      '--version fabric-loader-0.20.1-1.21.11',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_entrypoint');
    expect(e.modId).toBe('shooting_star_ss21');
    expect(e.entryNoSuchMethod).toContain('method_14291');
    expect(e.entryFrameClass).toBe('dev.ss21.quasar.QuasarTicket');
    expect(e.modMcTarget).toBe('1.21.1');
    expect(e.mcVersion).toBe('1.21.11');
    const s = buildSolution({ id: 'fabric-entrypoint', title: 'ep' }, e);
    expect(s.fault).toContain('版本不匹配');
    expect(s.evidence).toContain('method_14291');
    expect(s.evidence).toContain('1.21.1');
    expect(s.notes.join(' ')).toContain('不是缺前置');
  });

  it('BurningWave / TIL 反射库初始化失败单列，不当缺前置', () => {
    const log = [
      'ModLauncher 10.0.9+10.0.9+main.dcd20f30 starting: java version 17.0.21.1-internal by N/A; OS Linux arch aarch64 version Android-17',
      "[12:59:37] [main/INFO]: I see you are running Java 9+ so I'll be using burningwave to break its strong encapsulation",
      'io.github.toolfactory.jvm.util.ObjectProvider$BuildingException: Exception occurred while retrieving the implementation of class io.github.toolfactory.jvm.function.catalog.GetDeclaredFieldsFunction (jvm architecture: x64, jvm version: 17, jvm vendor: N/A)',
      '\tat LAYER SERVICE/theimpossiblelibrary@0.4.7/org.burningwave.core.assembler.StaticComponentContainer.<clinit>(StaticComponentContainer.java:374)',
      'Caused by: io.github.toolfactory.jvm.util.ObjectProvider$BuildingException: Exception occurred while retrieving the implementation of class org.burningwave.jvm.function.catalog.ConsulterSupplyFunction$Native (jvm architecture: x64, jvm version: 17, jvm vendor: N/A)',
      '[12:59:37] [main/ERROR]: Failed to load mod locator list',
      'java.util.ServiceConfigurationError: net.minecraftforge.forgespi.locating.IModLocator: Provider mods.thecomputerizer.theimpossiblelibrary.forge.core.bootstrap.TILServiceLauncherForge could not be instantiated',
      '\tat cpw.mods.modlauncher.util.ServiceLoaderUtils.lambda$streamWithErrorHandling$0(ServiceLoaderUtils.java:39)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('burningwave_init');
    expect(e.bwModule).toBe('theimpossiblelibrary');
    expect(e.bwArch).toBe('x64');
    expect(e.logArch).toBe('aarch64');
    expect(e.bwLocatorFailed).toBe(true);
    const s = buildSolution({ id: 'til-burningwave-init', title: 'bw' }, e);
    expect(s.fault).toContain('theimpossiblelibrary');
    expect(s.evidence).toContain('x64');
    expect(s.evidence).toContain('aarch64');
    expect(s.notes.join(' ')).toContain('不是缺前置');
  });

  it('Fabric 读版本 JSON 时 pack_version 字段类型不对按版本 JSON 处理', () => {
    const log = [
      '[MioLibPatcher/INFO]: MioPatcher is running!',
      'java.lang.reflect.InvocationTargetException',
      'Caused by: com.google.gson.JsonSyntaxException: java.lang.IllegalStateException: Expected an int but was BEGIN_OBJECT at line 7 column 22 path $.pack_version',
      '\tat net.fabricmc.loader.game.MinecraftGameProvider.locateGame(MinecraftGameProvider.java:142)',
      '\tat net.fabricmc.loader.launch.knot.Knot.init(Knot.java:79)',
      'Caused by: java.lang.IllegalStateException: Expected an int but was BEGIN_OBJECT at line 7 column 22 path $.pack_version',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('config_parse');
    expect(e.configFile).toContain('版本 JSON');
    expect(e.configPath).toBe('$.pack_version');
    const s = buildSolution({ id: 'configfiletypehandler-configloadingexception', title: 'x' }, e);
    expect(s.fault).toContain('pack_version');
    expect(s.evidence).toContain('pack_version');
    expect(s.steps.join(' ')).toContain('version.json');
    expect(s.notes.join(' ')).toContain('移除模组无效');
  });

  it('配置解析优先于 tick 等次级错误', () => {
    const e = extractEntities([
      'Description: Exception in server tick loop',
      'net.minecraftforge.fml.config.ConfigFileTypeHandler$ConfigLoadingException: Failed loading config file forge-client.toml of type CLIENT for modid forge',
    ].join('\n'));
    expect(e.type).toBe('config_parse');
  });

  it('mods.toml 元数据解析失败不按运行时配置处理', () => {
    const e = extractEntities([
      'Failed to parse metadata META-INF/mods.toml in /x/foo.jar',
      'Caused by: com.electronwill.nightconfig.core.io.ParsingException: Invalid bare key',
    ].join('\n'));
    expect(e.type).not.toBe('config_parse');
  });

  it('普通 ParsingException 不单独当成配置错误', () => {
    expect(extractEntities('ParsingException: Invalid bare key').type).toBeUndefined();
  });

  it('识别配置文件被占用', () => {
    const log = [
      'com.electronwill.nightconfig.core.io.WritingException: An I/O error occured',
      'Caused by: java.nio.file.FileSystemException: D:\\game\\profiles\\Duelcraft\\config\\ares_hud-client.toml: 另一个程序正在使用此文件，进程无法访问。',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('file_locked');
    expect(e.file).toContain('ares_hud-client.toml');
    const s = buildSolution({ id: 'writingexception', title: 'write' }, e);
    expect(s.evidence).toContain('ares_hud-client.toml');
    expect(s.steps[1]).toContain('ares_hud-client.toml');
  });

  it('加载器版本过低同时检出 CustomSkinLoader 缺类', () => {
    const log = [
      "Mod ID: 'neoforge', Requested by: 'sodium', Expected range: '[21.1.262,)', Actual version: '21.1.250'",
      'Caused by: java.lang.NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    expect(e.brokenMod).toBeTruthy();
    expect(e.brokenMod.modName).toBe('customskinloader');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('customskinloader');
    expect(s.steps.join('\n')).toContain('customskinloader');
  });

  it('Forge 版本要求单独说明是加载器', () => {
    const log = "Mod ID: 'forge', Requested by: 'irons_spells_js', Expected range: '[47.4.0,)', Actual version: '47.3.22'";
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    expect(e.target).toBe('forge');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'deps' }, e);
    expect(s.fault).toContain('Forge');
    expect(s.evidence).toContain('47.4.0');
    expect(s.steps[0]).toContain('47.4.0');
    expect(s.steps[0]).toContain('Forge');
  });

  it('合并“及以上”和“从…到…”两种 Minecraft 要求', () => {
    const log = [
      " - 模组 'Carry On' (carryon) 2.12.2 需要 'Minecraft' (minecraft) 的 从 26.3（含）到 27（不含）的任意版本，但已经安装了的版本 26.2 不对！",
      " - 模组 'gca' (gca) 2.12.9 需要 'Minecraft' (minecraft) 的 26.4- 及以上版本，但已经安装了的版本 26.2 不对！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('env_version_mismatch');
    expect(e.reqs.map((r) => r.id).sort()).toEqual(['carryon', 'gca']);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.evidence).toContain('carryon');
    expect(s.evidence).toContain('gca');
  });

  it('识别右闭的 Minecraft 区间', () => {
    const log = " - 模组 'ViaFabric for 26.1' (viafabric-mc26-1) 0.4.22+188-26.x 需要 'Minecraft' (minecraft) 的 从 26.1（含）到 26.1.2（含）的任意版本，但已经安装了的版本 26.3 不对！";
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    expect(e.badMods[0].range).toBe('[26.1,26.1.2]');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'f' }, e);
    expect(s.evidence).toContain('小于等于 26.1.2');
  });

  it('识别“任意 26.2.x”与成对不兼容', () => {
    const log = [
      " - 模组 'Fabric API' (fabric-api) 0.161.1+26.2 需要 'Minecraft' (minecraft) 的 任意 26.2.x 版本，但已经安装了的版本 26.1.1 不对！",
      " - 模组 'Sodium' (sodium) 0.9.4-beta.1+mc26.2 需要 'Minecraft' (minecraft) 的 从 26.2（含）到 26.3-（不含）的任意版本，但已经安装了的版本 26.1.1 不对！",
      " - 模组 'Sodium' (sodium) 0.9.4-beta.1+mc26.2 与 模组 'Iris' (iris) 的 1.11.4 及以下版本 不兼容，但已经安装了的版本是 1.11.4+mc26.2！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    expect(e.badMods.map((m) => m.id).sort()).toEqual(['fabric-api', 'sodium']);
    expect(e.pairConflict.aId).toBe('sodium');
    expect(e.pairConflict.bId).toBe('iris');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'f' }, e);
    expect(s.evidence).toContain('Fabric API');
    expect(s.steps.join('\n')).toContain('Iris');
  });

  it('识别 NeoForge Loading errors 列表里的多个 Minecraft 版本要求', () => {
    const log = [
      'Failed to start FML: net.neoforged.fml.ModLoadingException: Loading errors encountered:',
      '\t- Mod farmersdelight requires minecraft 1.21.1',
      '\t  Currently, minecraft is 26.3',
      '\t- Mod citadel requires minecraft 1.21 or above, and below 1.22',
      '\t  Currently, minecraft is 26.3',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('env_version_mismatch');
    expect(e.reqs).toHaveLength(2);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.evidence).toContain('farmersdelight 需要 Minecraft 1.21.1');
    expect(s.evidence).toContain('citadel 需要 Minecraft 大于等于 1.21、小于 1.22');
    expect(s.steps[0]).toContain('farmersdelight、citadel');
  });

  it('同时识别 Loader 和 Minecraft 的“及以上版本”要求', () => {
    const log = [
      " - 模组 'Sodium Extra' (sodium-extra) 0.9.6+mc26.3 需要 模组 'Fabric Loader' (fabricloader) 的 0.20.1 及以上版本，但已经安装了的版本 0.19.5 不对！",
      " - 模组 'gugle-carpet-addition' (gca) 2.12.10-mc26.4-snapshot-5+build.105 需要 'Minecraft' (minecraft) 的 26.4- 及以上版本，但已经安装了的版本 26.3 不对！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('env_version_mismatch');
    expect(e.reqs).toHaveLength(2);
    const s = buildSolution({ id: 'fabric-incompatible', title: 'fabric' }, e);
    expect(s.evidence).toContain('Fabric Loader');
    expect(s.evidence).toContain('Minecraft');
    expect(s.steps[0]).toContain('0.20.1');
    expect(s.steps[1]).toContain('26.4');
  });

  it('识别英文依赖树里的 between 区间', () => {
    const log = [
      "- Mod '宵夜的简易挠痒触手' (xiaoyes-simple-tk-tentacle) 5.4.4 requires any version between 26.2 (inclusive) and 26.3- (exclusive) of 'Minecraft' (minecraft), but only the wrong version is present: 26.1.2!",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    expect(e.badMods[0].id).toBe('xiaoyes-simple-tk-tentacle');
    expect(e.actualMc).toBe('26.1.2');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'fabric' }, e);
    expect(s.evidence).toContain('大于等于 26.2、小于 26.3');
    expect(s.steps[0]).toContain('宵夜的简易挠痒触手');
  });

  it('识别 Critical injection failure 的模组与 0 目标', () => {
    const log = [
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Callback method punchymoves$guiPress(Lnet/minecraft/client/gui/screens/Screen;)Z in punchy_moves.mixins.json:client.MouseHandlerMixin failed injection check, (0/1) succeeded. Scanned 0 target(s). No refMap loaded.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('punchy_moves');
    expect(e.mixinName).toBe('client.MouseHandlerMixin');
    expect(e.scannedZero).toBe(true);
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.fault).toContain('punchy_moves');
    expect(s.evidence).toContain('Scanned 0 target');
    expect(s.steps[0]).toContain('punchy_moves');
  });

  it('原生内存不足按系统剩余内存和 Xmx 给建议', () => {
    const log = [
      'Native memory allocation (mmap) failed to map 941621248 bytes. Error detail: G1 virtual space',
      'Command Line: java ... -Xmx3891M ...',
      'Memory: 4k page, system-wide physical 32598M (4521M free)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_oom');
    expect(e.totalMB).toBe(32598);
    expect(e.freeMB).toBe(4521);
    expect(e.xmxMB).toBe(3891);
    const s = buildSolution({ id: 'out-of-memory-native', title: 'oom' }, e);
    expect(s.evidence).toContain('system-wide physical 32598M (4521M free)');
    expect(s.evidence).toContain('941621248 bytes');
    expect(s.steps[1]).toContain('3891M');
  });

  it('手机端 OOM 按实际分配内存给建议', () => {
    const log = [
      'Renderer: Krypton Wrapper',
      'Device: Xiaomi uke 2410CRP4CC',
      'Android SDK: 36',
      'Java argument: -Xmx2048m',
      'java.lang.OutOfMemoryError: Java heap space',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('oom');
    expect(e.xmxMB).toBe(2048);
    expect(e.mobile).toBe(true);
    const s = buildSolution({ id: 'out-of-memory-heap', title: 'oom' }, e);
    expect(s.evidence).toContain('2048M');
    expect(s.steps[0]).toContain('2048M');
    expect(s.steps.join('\n')).toContain('系统仍有可用内存');
    expect(s.steps.join('\n')).not.toContain('64 位 Java');
  });

  it('同一模组缺多个前置时全部列出', () => {
    const log = [
      " - 模组 'Elite X Quality Guns' (elitex) 6.1 需要 forgeconfigapiport 的 26.3.0 及以上版本，但没有安装它！",
      " - 模组 'Elite X Quality Guns' (elitex) 6.1 需要 tacz 的 任意版本，但没有安装它！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.deps).toHaveLength(2);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('多个前置');
    expect(s.evidence).toContain('tacz');
    expect(s.steps[0]).toContain('forgeconfigapiport');
  });

  it('识别“建议安装”型缺前置', () => {
    const log = [
      " - 模组 'Music HUD' (music_hud) **.**.**.**+1.21.11 建议安装 modernui 的 任意版本，但没有安装它！",
      'java.lang.NoClassDefFoundError: icyllis/modernui/fragment/Fragment',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.modId).toBe('music_hud');
    expect(e.depId).toBe('modernui');
  });

  it('Fabric entrypoint 缺普通依赖类时点名类名', () => {
    const e = extractEntities([
      "java.lang.RuntimeException: Could not execute entrypoint stage 'client' due to errors, provided by 'mc-armor-hud' at 'com.armor.hud.mc.McarmorhudClient'!",
      'Caused by: java.lang.NoClassDefFoundError: javafx/application/Application',
      'Caused by: java.lang.ClassNotFoundException: javafx.application.Application',
    ].join('\n'));
    expect(e.type).toBe('fabric_entrypoint');
    expect(e.missingClass).toBe('javafx/application/Application');
    const s = buildSolution({ id: 'fabric-entrypoint', title: 'ep' }, e);
    expect(s.fault).toContain('mc-armor-hud');
    expect(s.evidence).toContain('javafx/application/Application');
    expect(s.steps[0]).toContain('javafx/application/Application');
  });

  it('Fabric entrypoint 撞上 ModernUI 缺类时点名前置', () => {    const log = [
      "java.lang.RuntimeException: Could not execute entrypoint stage 'client' due to errors, provided by 'music_hud' at 'indi.etern.musichud.fabric.config.ConfigRegister'!",
      'Caused by: java.lang.NoClassDefFoundError: icyllis/modernui/animation/TimeInterpolator',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_entrypoint');
    expect(e.modId).toBe('music_hud');
    expect(e.missingLib).toBe('ModernUI');
    const s = buildSolution({ id: 'fabric-entrypoint', title: 'ep' }, e);
    expect(s.fault).toContain('ModernUI');
    expect(s.steps[0]).toContain('ModernUI');
  });

  it('帧缓冲错误按 enableStencil 的调用方找模组', () => {
    const log = [
      'Suppressed: java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED',
      '\tat com.mojang.blaze3d.pipeline.RenderTarget.m_83949_(RenderTarget.java:170)',
      '\tat com.mojang.blaze3d.pipeline.RenderTarget.enableStencil(RenderTarget.java:317)',
      '\tat net.tkg.ModernMayhem.client.thermal.render.ThermalRenderer.init(ThermalRenderer.java:182) ~[modern-mayhem-1.20.1-2.0.1.jar%23258!/:1.20.1-2.0.1]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('gl_framebuffer');
    expect(e.glMod).toBe('modern-mayhem');
    expect(e.glClass).toBe('ThermalRenderer');
    const s = buildSolution({ id: 'gl-framebuffer-unsupported', title: 'fb' }, e);
    expect(s.evidence).toContain('modern-mayhem');
  });

  it('没有 enableStencil 锚点时按帧缓冲后的首个模组栈帧找调用方', () => {
    const log = [
      'java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED',
      '\tat net.minecraft.client.gl.Framebuffer.enableStencil(Framebuffer.java:605)',
      '\tat com.simibubi.create.foundation.gui.UIRenderHelper$CustomRenderTarget.create(UIRenderHelper.java:287)',
      '\tat com.mojang.blaze3d.systems.RenderSystem.replayQueue(RenderSystem.java:211)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('gl_framebuffer');
    expect(e.glMod).toBe('create');
    expect(e.glCaller).toContain('UIRenderHelper');
    const s = buildSolution({ id: 'gl-framebuffer-unsupported', title: 'fb' }, e);
    expect(s.evidence).toContain('UIRenderHelper');
    expect(s.evidence).toContain('create');
  });

  it('识别材质图集过大并点名材质命名空间', () => {
    const log = 'Caused by: net.minecraft.client.renderer.texture.StitcherException: Unable to fit: time_slow:item/savior_guardian - size: 3200x3200 - Maybe try a lower resolution resourcepack?';
    const e = extractEntities(log);
    expect(e.type).toBe('stitcher');
    expect(e.texture).toBe('time_slow:item/savior_guardian');
    expect(e.textureSize).toBe('3200x3200');
    const s = buildSolution({ id: 'stitcher-texture-too-large', title: 'st' }, e);
    expect(s.evidence).toContain('3200x3200');
    expect(s.steps[0]).toContain('time_slow');
  });

  it('NoSuchFieldError 能指出 mixin 模组和宿主模组', () => {
    const log = [
      'java.lang.NoSuchFieldError: TESSELATION_SHADERS',
      '\tat net.irisshaders.iris.shaderpack.programs.ProgramSet.handler$dnk000$initGBufferFlw(ProgramSet.java:665) ~[oculus-mc1.20.1-1.8.0.jar%23715!/:?] {re:mixin,pl:mixin:APP:irisflw.mixins.iris.json:ProgramSetMixin,pl:mixin:A}',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('linkage');
    expect(e.member).toBe('TESSELATION_SHADERS');
    expect(e.mixinConfig).toBe('irisflw');
    expect(e.hostMod).toBe('oculus');
    expect(e.suspectPage).toBe('nosuchfieldexception');
    const s = buildSolution({ id: 'nosuchfieldexception', title: 'x' }, e);
    expect(s.fault).toContain('irisflw');
    expect(s.evidence).toContain('oculus');
  });

  it('识别 Java 运行时损坏（java.lang.Object 缺失）', () => {
    const log = [
      '# Instance: RLCraft',
      'Error occurred during initialization of VM',
      'java/lang/NoClassDefFoundError: java/lang/Object',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_broken');
    expect(e.instance).toBe('RLCraft');
    const s = buildSolution({ id: 'java-runtime-broken', title: 'java' }, e);
    expect(s.evidence).toContain('RLCraft');
    expect(s.steps.join('\n')).toContain('Java 版本');
  });

  it('识别 Fabric Loader 太旧读不了 Java 25 类', () => {
    const log = [
      'java.lang.IllegalArgumentException: Unsupported class file major version 69',
      '\tat org.objectweb.asm.ClassReader.<init>(ClassReader.java:196)',
      '\tat net.fabricmc.loader.minecraft.McVersionLookup.fromAnalyzer(McVersionLookup.java:150)',
      'libraries/net/fabricmc/fabric-loader/0.9.3+build.207/fabric-loader-0.9.3+build.207.jar',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('loader_too_old');
    expect(e.classMajor).toBe('69');
    expect(e.loaderVersion).toBe('0.9.3');
    const s = buildSolution({ id: 'fabric-loader-too-old', title: 'x' }, e);
    expect(s.evidence).toContain('0.9.3');
    expect(s.steps[0]).toContain('Fabric Loader');
    expect(s.steps[0]).toContain('Minecraft');
  });

  it('必需着色器失败优先于 Vulkan 检查警告', () => {
    const log = [
      'Renderer: Krypton Wrapper',
      'Device missing capabilities',
      'Caused by: java.lang.RuntimeException: Failed to load required shader programs:',
      ' - minecraft:pipeline/oit_transmittance_terrain_multidraw',
      ' - minecraft:pipeline/oit_transmittance_terrain',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('required_shaders');
    expect(e.pipelines).toHaveLength(2);
    const s = buildSolution({ id: 'runtimeexception', title: 'x' }, e);
    expect(s.fault).toContain('着色器');
    expect(s.steps[0]).not.toContain('MobileGlues');
    expect(s.steps[0]).toContain('支持更高 GL 版本');
    expect(s.notes.join(' ')).toContain('移除模组');
  });

  it('已经是 MobileGlues 时不再让换成 MobileGlues', () => {
    const log = [
      'Renderer: MobileGlues',
      'Caused by: java.lang.RuntimeException: Failed to load required shader programs:',
      ' - minecraft:pipeline/terrain_solid_improved_fog',
      ' - minecraft:pipeline/terrain_cutout_improved_fog',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('required_shaders');
    const s = buildSolution({ id: 'runtimeexception', title: 'x' }, e);
    expect(s.steps.join(' ')).not.toMatch(/换成 MobileGlues/);
    expect(s.steps[0]).toContain('更新');
    expect(s.notes.join(' ')).toContain('移除模组');
  });

  it('识别不存在的启动目标', () => {
    const log = [
      '[main/ERROR]: Cannot find launch target fmlclient, unable to launch',
      'Caused by: java.lang.RuntimeException: Cannot find launch target',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('bad_launch_target');
    expect(e.launchTarget).toBe('fmlclient');
    const s = buildSolution({ id: 'launcher-game-not-found', title: 'x' }, e);
    expect(s.fault).toContain('fmlclient');
    expect(s.steps[0]).toContain('重新安装');
  });

  it('识别 NeoForge 模组间不兼容', () => {
    const log = [
      '-- Mod loading issue for: boogaloo_core --',
      'Mod boogaloo_core is incompatible with replication_rs2_bridge 0 or above',
      'Currently, replication_rs2_bridge is 1.2.7',
      'The reason is: The Matter Bridge is built in',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mod_incompatible');
    expect(e.modId).toBe('boogaloo_core');
    expect(e.otherMod).toBe('replication_rs2_bridge');
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, e);
    expect(s.fault).toContain('boogaloo_core');
    expect(s.steps[1]).toContain('优先移除 replication_rs2_bridge');
  });

  it('识别 NeoForge 对端版本下限并给出通用升级建议', () => {
    const log = [
      '[net.neoforged.fml.loading.ModSorter/ERROR]: Incompatibilities between mods:',
      "Mod 'sodium' is incompatible with 'iris', versions: '(,1.11.5)'; Version found: '1.11.4+mc26.1.2'",
      '[main/ERROR]: Failed to start FML: Loading errors encountered:',
      '- Mod sodium is incompatible with iris below 1.11.5',
      '  Currently, iris is 1.11.4+mc26.1.2',
      '  The reason is: This version of Iris is incompatible with this version of Sodium. Please update Iris.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    expect(e.modId).toBe('sodium');
    expect(e.target).toBe('iris');
    expect(e.expected).toBe('[1.11.5,)');
    expect(e.actual).toBe('1.11.4+mc26.1.2');
    const s = buildSolution({ id: 'mod-dependency-missing', title: '版本' }, e);
    expect(s.evidence).toContain('iris 大于等于 1.11.5');
    expect(s.steps.join('\n')).toContain('iris');
  });

  it('可选 Mixin 类探测不当作缺失渲染前置，并识别 ImGui 断言调用方', () => {
    const log = [
      '[FabricLoader/Mixin/WARN]: Error loading class: me/jellysquid/mods/sodium/client/render/chunk/DefaultChunkRenderer (java.lang.ClassNotFoundException: me/jellysquid/mods/sodium/client/render/chunk/DefaultChunkRenderer)',
      '[FabricLoader/Mixin/WARN]: @Mixin target me.jellysquid.mods.sodium.client.render.chunk.DefaultChunkRenderer was not found in optional.mixins.json',
      '[Render thread/INFO]: Dear ImGui Assertion Failed: 0',
      '[Render thread/INFO]: Assertion Located At: /tmp/imgui/jni/imstb_truetype.h:1590',
      '[Render thread/INFO]: at knot//imgui.moulberry92.ImFontAtlas.build(ImFontAtlas.java:540)',
      '[Render thread/INFO]: at knot//com.moulberry.axiom.editor.EditorUI.initFonts(EditorUI.java:378)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('imgui_assert');
    expect(e.depId).toBeUndefined();
    expect(e.imguiCaller).toBe('com.moulberry.axiom.editor.EditorUI');
    const s = buildSolution({ id: 'imgui-assertion', title: 'ImGui' }, e);
    expect(s.fault).toContain('字体图集');
    expect(s.steps[0]).toContain('com.moulberry.axiom.editor.EditorUI');
  });

  it('识别世界生成非法方块状态，并忽略前置版本检查的 JSON 警告', () => {
    const log = [
      '[Forge Version Check/WARN]: Failed to process update information',
      'com.google.gson.JsonSyntaxException: java.lang.IllegalStateException: Expected BEGIN_OBJECT but was STRING at line 9 column 1 path $',
      'at net.minecraftforge.fml.VersionChecker$1.process(VersionChecker.java:183)',
      '---- Minecraft Crash Report ----',
      'Description: Feature placement',
      'java.lang.IllegalArgumentException: Cannot set property DirectionProperty{name=facing, clazz=class net.minecraft.core.Direction, values=[north, south, west, east]} to up on Block{minecraft:chest}, it is not an allowed value',
      'at TRANSFORMER/minecraft@1.18.2/net.minecraft.world.level.levelgen.feature.MonsterRoomFeature.place(MonsterRoomFeature.java:109)',
      'ResourceKey[minecraft:worldgen/placed_feature / minecraft:monster_room_deep]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('worldgen_state');
    expect(e.worldFeature).toBe('minecraft:monster_room_deep');
    expect(e.worldgenBlock).toBe('minecraft:chest');
    expect(e.worldgenProperty).toBe('facing');
    expect(e.worldgenValue).toBe('up');
    expect(e.worldgenMod).toBeUndefined();
    const s = buildSolution({ id: 'illegalargumentexception', title: '非法参数' }, e);
    expect(s.fault).toContain('世界生成');
    expect(s.evidence).toContain('facing=up');
    expect(s.steps.join('\n')).not.toContain('config/fml.toml');
  });

  it('JSON 解析器未给出文件名时不猜测 TOML 路径', () => {
    const s = buildSolution({ id: 'configfiletypehandler-configloadingexception', title: '配置' }, {
      type: 'config_parse',
      configError: 'JsonSyntaxException: Expected BEGIN_OBJECT but was STRING at line 9 column 1 path $',
    });
    expect(s.steps[0]).toContain('JSON 来源');
    expect(s.steps.join('\n')).not.toContain('config/fml.toml');
  });

  it('识别方块实体 tick 崩溃的类型和坐标', () => {
    const log = [
      'Description: Ticking block entity',
      '-- Block entity being ticked --',
      '\tName: cobblemon:pasture // com.cobblemon.mod.common.block.entity.PokemonPastureBlockEntity',
      '\tBlock location: World: (-495,64,64), Section: (at 1,0,0 in -31,4,4)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_entity');
    expect(e.blockEntityType).toBe('cobblemon:pasture');
    expect(e.coords).toBe('-495,64,64');
    const s = buildSolution({ id: 'ticking-entity', title: 'x' }, e);
    expect(s.fault).toContain('cobblemon:pasture');
    expect(s.steps[1]).toContain('-495,64,64');
  });

  it('识别 classpath 里重复的 ASM', () => {
    const log = 'Caused by: java.lang.IllegalStateException: duplicate ASM classes found on classpath: jar:file:/x/asm/9.10.1/asm-9.10.1.jar!/org/objectweb/asm/ClassReader.class, jar:file:/x/asm-all/5.0.4/asm-all-5.0.4.jar!/org/objectweb/asm/ClassReader.class';
    const e = extractEntities(log);
    expect(e.type).toBe('duplicate_asm');
    expect(e.asmJars).toContain('asm-all-5.0.4.jar');
    const s = buildSolution({ id: 'duplicate-asm-classes', title: 'x' }, e);
    expect(s.fault).toContain('ASM');
    expect(s.steps[0]).toContain('asm-all-5.0.4');
  });

  it('识别 Iris 与 renderpearl 的 render pass 冲突', () => {
    const log = [
      'java.lang.IllegalStateException: Close the existing render pass before performing additional commands',
      '\tat com.mojang.renderpearl.frontend.FrontendCommandEncoder.writeToTexture(FrontendCommandEncoder.java:307)',
      '\tat net.irisshaders.iris.pipeline.programs.ExtendedShader.getGlintSamplerFor(ExtendedShader.java:182)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('renderpearl_pass');
    expect(e.iris).toBe(true);
    const s = buildSolution({ id: 'illegal-state-render-thread', title: 'x' }, e);
    expect(s.fault).toContain('Iris');
    expect(s.steps[0]).toContain('Iris');
  });

  it('识别旧版 FCL Cacio 在 Java 25 下的失败', () => {
    const log = [
      'FCL Version Code: 1315',
      'JAVA_HOME=/runtime/jre25',
      'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
      '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:52)',
      'Caused by: java.lang.NullPointerException: Cannot invoke "java.util.concurrent.Future.get(long, java.util.concurrent.TimeUnit)" because "this.rendererFuture" is null',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('old_fcl_cacio');
    expect(e.fclVersionCode).toBe('1315');
    const s = buildSolution({ id: 'launcher-launch-failed', title: 'x' }, e);
    expect(s.fault).toContain('Java 25');
    expect(s.steps[0]).toContain('更新 FCL');
  });

  it('旧版 Cacio 撞上 SDL Platform 时证据带真实 token 与加载器版本', () => {
    const log = [
      'FCL Version Code: 1322',
      'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
      '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:52)',
      'java.lang.NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform',
      'Caused by: java.lang.ClassNotFoundException: org.lwjgl.sdl.SDLPlatform',
      '[ERROR]: ~~ERROR~~ 26.3-Forge',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('old_fcl_cacio');
    expect(e.cacioCascade).toContain('org/lwjgl/sdl/SDLPlatform');
    expect(e.cacioCascade).toContain('26.3-Forge');
  });

  it('进入加载器后的 shader 链接崩溃不再判成 Cacio', () => {
    const log = [
      'FCL Version Code: 1315',
      'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
      '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:52)',
      'Loading Minecraft 26.1.2 with Fabric Loader 0.19.0',
      'java.lang.IllegalStateException: Link error: L0001 Shader languages do not match.',
      '\tat fun.qu_an.minecraft.asyncparticles.client.core.particle.render.GlTfParticleRenderer.compute(GlTfParticleRenderer.java:40)',
      '\tat net.minecraft.client.renderer.ShaderInstance.<init>(ShaderInstance.java:120)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shader');
    expect(e.shaderLink).toBe('L0001 Shader languages do not match.');
    expect(e.shaderMod).toBe('asyncparticles');
    const s = buildSolution({ id: 'shader-compile-failed', title: 'x' }, e);
    expect(s.fault).toContain('GLSL 程序链接失败');
    expect(s.evidence).toContain('Link error');
    expect(s.steps.join('\n')).toContain('asyncparticles');
  });

  it('识别模组 shader json 的 GLSL 编译错误', () => {
    const log = "net.minecraft.server.ChainedJsonException: Invalid shaders/core/soft_body_surface.json: Couldn't compile fragment program (mod_resources, arcanevortex:soft_body_surface) : ERROR: 0:226: 'float' : overloaded functions must have the same return type";
    const e = extractEntities(log);
    expect(e.type).toBe('shader');
    expect(e.shaderFile).toBe('shaders/core/soft_body_surface.json');
    expect(e.shaderMod).toBe('arcanevortex');
    const s = buildSolution({ id: 'shader-compile-failed', title: 'x' }, e);
    expect(s.fault).toContain('arcanevortex');
    expect(s.evidence).toContain('ERROR: 0:226');
  });

  it('大写的 Ticking entity 没有实体名时点名模组崩溃帧', () => {
    const log = [
      'net.minecraft.ReportedException: Ticking entity',
      'Caused by: java.lang.NullPointerException: Cannot invoke "net.minecraft.world.entity.Entity.m_20189_()" because "TargettedPlayer" is null',
      '\tat TRANSFORMER/glitchmanv@1.0.0/net.mcreator.glitchmanv.procedures.AppearStage3Procedure.execute(AppearStage3Procedure.java:28)',
      '\tat net.mcreator.glitchmanv.procedures.AppearStage3Procedure.execute(AppearStage3Procedure.java:28) ~[Error404-1.3.8-forge-1.20.1.jar%23201!/:?]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_entity');
    expect(e.tickMod).toBe('glitchmanv');
    expect(e.tickJar).toBe('Error404-1.3.8-forge-1.20.1.jar');
    const s = buildSolution({ id: 'ticking-entity', title: 'x' }, e);
    expect(s.fault).toContain('AppearStage3Procedure');
    expect(s.evidence).toContain('Error404-1.3.8-forge-1.20.1.jar');
  });

  it('识别 MixinExtras 预转换的 AnnotationNode 类型错误', () => {
    const log = [
      'Caused by: java.lang.RuntimeException: Mixin transformation of net.minecraft.item.ItemStack failed',
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      '\tat me.towdium.jecharacters.mixin.MixinTransformerHook.transformClassBytes(MixinTransformerHook.java:45) ~[jecharacters-1.20.1-fabric-4.6.3.jar:?]',
      'Initializing MixinExtras via com.llamalad7.mixinextras.service.MixinExtrasServiceImpl(version=0.5.0).',
      'Caused by: java.lang.ClassCastException: class java.util.ArrayList cannot be cast to class org.objectweb.asm.tree.AnnotationNode',
      '\tat com.llamalad7.mixinextras.wrapper.factory.FactoryRedirectWrapperMixinTransformer.transform(FactoryRedirectWrapperMixinTransformer.java:18) ~[mixinextras-0.5.0-1f6627383f457848.jar:?]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.castMixinExtras).toBe(true);
    expect(e.mixinJar).toBe('jecharacters-1.20.1-fabric-4.6.3.jar');
    expect(e.suspectPage).toBeUndefined();
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.fault).toContain('MixinExtras');
    expect(s.evidence).toContain('FactoryRedirectWrapperMixinTransformer');
  });

  it('带乱码引号的裸 ModLoadingException 仍判版本不满足', () => {
    const q = '\uFFFD\uFFFD';
    const log = [
      `net.minecraftforge.fml.ModLoadingException: Mod ${q}ejecharacters${q}r requires ${q}6forge${q}r ${q}o36.2.41 or above${q}r`,
      `${q}7Currently, ${q}6forge${q}r${q}7 is ${q}o36.2.34`,
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    expect(e.modId).toBe('jecharacters');
    expect(e.target).toBe('forge');
    expect(e.actual).toBe('36.2.34');
  });

  it('JIT 编译日志不会被误判成配置解析失败', () => {
    const lines = ['version 2', 'JvmtiExport can_access_local_variables 0'];
    for (let i = 0; i < 60; i += 1) lines.push(`instanceKlass com/example/Class${i}`);
    lines.push('MalformedJsonException');
    const e = extractEntities(lines.join('\n'));
    expect(e.type).toBe('jit_log');
    expect(e.jitClass).toBe('com.example.Class0');
    const s = buildSolution({ id: 'jit-log', title: 'x' }, e);
    expect(s.fault).toContain('JIT');
  });

  it('识别带空格路径的 MCEF 本地库失败', () => {
    const log = "java.lang.UnsatisfiedLinkError: Can't load library: /Users/me/Library/Application Support/red.ghs.axolotl/mods/mcef-libraries/macos_arm64/jcef_app.app/Contents/Java/libjcef.dylib";
    const e = extractEntities(log);
    expect(e.type).toBe('native_lib');
    expect(e.mcef).toBe(true);
    expect(e.lib).toContain('Application Support');
    const s = buildSolution({ id: 'unsatisfied-link-error', title: 'x' }, e);
    expect(s.fault).toContain('MCEF');
    expect(s.steps[0]).toContain('MCEF');
  });

  it('识别 CoreMod 启动时下载依赖失败', () => {
    const log = [
      '\tat net.minecraftforge.fml.relauncher.CoreModManager.loadCoreMod(CoreModManager.java:594)',
      'Caused by: java.io.FileNotFoundException: https://repo1.maven.org/maven2/me/nallar/whocalled/WhoCalled/1.1/WhoCalled-1.1.jar',
      '[main/ERROR]: Unable to launch',
      'Caused by: net.minecraftforge.fml.relauncher.FMLSecurityManager$ExitTrappedException',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('download_failed');
    expect(e.downloadKind).toBe('dependency');
    expect(e.suspectPage).toBe('network-general');
    expect(e.fileName).toBe('WhoCalled-1.1.jar');
    const s = buildSolution({ id: 'network-general', title: 'x' }, e);
    expect(s.fault).toContain('下载');
    expect(s.evidence).toContain('WhoCalled-1.1.jar');
    expect(s.steps[0]).toContain('repo1.maven.org');
  });

  it('普通更新检查 404 不按启动失败处理', () => {
    const log = '[Thread/INFO]: java.io.FileNotFoundException: https://example.com/update.json';
    expect(extractEntities(log).type).toBeUndefined();
  });

  it('识别 liblwjgl.dylib 的架构不匹配', () => {    const log = [
      'Caused by: java.lang.UnsatisfiedLinkError: /Users/me/Library/Application Support/red.ghs.axolotl/meta/natives/1.12.2-14.23.5.2859/liblwjgl.dylib: dlopen(/Users/me/Library/Application Support/red.ghs.axolotl/meta/natives/1.12.2-14.23.5.2859/liblwjgl.dylib, 0x0001): tried:',
      "  '/Users/me/Library/Application Support/red.ghs.axolotl/meta/natives/1.12.2-14.23.5.2859/liblwjgl.dylib' (fat file, but missing compatible architecture (have 'i386,x86_64', need 'arm64e' or 'arm64e.v1' or 'arm64' or 'arm64'))",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_lib');
    expect(e.libName).toBe('liblwjgl.dylib');
    expect(e.archMismatch).toBe(true);
    expect(e.haveArch).toBe('i386,x86_64');
    expect(e.needArch).toContain('arm64');
    const s = buildSolution({ id: 'unsatisfied-link-error', title: 'x' }, e);
    expect(s.fault).toContain('架构不匹配');
    expect(s.evidence).toContain('liblwjgl.dylib');
    expect(s.evidence).toContain('arm64');
  });

  it('识别窗口最小化导致的 SurfaceException', () => {
    const log = 'com.mojang.renderpearl.api.device.SurfaceException: Cannot acquire minimized window';
    const e = extractEntities(log);
    expect(e.type).toBe('surface_minimized');
    const s = buildSolution({ id: 'surfaceexception', title: 'x' }, e);
    expect(s.fault).toContain('最小化');
    expect(s.steps[1]).toContain('最小化');
  });

  it('识别把 +neoforge 语言提供器放进 Forge 实例', () => {
    const log = [
      'KotlinLangForge-2.20.1-k2.5.0-3.1+neoforge | klf | 2.20.1-k2.5.0-3.1+neoforge | NEO_FORGED',
      'Minecraft argument: --fml.forgeVersion',
      'Caused by: java.util.ServiceConfigurationError: net.minecraftforge.forgespi.language.IModLanguageProvider: Provider dev.nyon.klf.KotlinLanguageProvider not found',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('wrong_loader_variant');
    expect(e.modId).toBe('klf');
    const s = buildSolution({ id: 'kotlin-adapter-missing', title: 'x' }, e);
    expect(s.fault).toContain('NeoForge');
    expect(s.steps[0]).toContain('Forge 1.20.1');
  });

  it('识别 Missing fallback icons 的损坏模组', () => {
    const log = [
      'Caused by: java.lang.RuntimeException: Missing fallback icons. The mod is damaged',
      '\tat TRANSFORMER/armorchroma@1.2.6/nukeduck.armorchroma.config.IconData.lambda$load$1(IconData.java:96)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('damaged_mod_assets');
    expect(e.modId).toBe('armorchroma');
    const s = buildSolution({ id: 'damaged-mod-assets', title: 'x' }, e);
    expect(s.fault).toContain('armorchroma');
    expect(s.evidence).toContain('Missing fallback icons');
  });

  it('识别 Mixin 硬引用未安装模组', () => {
    const log = [
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.MixinPreProcessorException: Attach error for c6c.mixins.json:EnderCityTweaks.EndCityPieceMixin from mod c6c during activity: [...]',
      'Caused by: java.lang.RuntimeException: java.lang.ClassNotFoundException: com.github.tartaricacid.touhoulittlemaid.init.InitItems',
      'Caused by: java.lang.ClassNotFoundException: com.github.tartaricacid.touhoulittlemaid.init.InitItems',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin_missing_mod');
    expect(e.modId).toBe('c6c');
    expect(e.missingMod).toBe('touhoulittlemaid');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('c6c');
    expect(s.steps[0]).toContain('touhoulittlemaid');
  });

  it('识别主类名被拆坏的启动参数', () => {
    const log = [
      'Minecraft argument: 10',
      'Error: Could not find or load main class 10',
      'Caused by: java.lang.ClassNotFoundException: 10',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('bad_main_class');
    expect(e.mainClass).toBe('10');
    const s = buildSolution({ id: 'jvm-option-invalid', title: 'x' }, e);
    expect(s.fault).toContain('10');
    expect(s.evidence).toContain('启动参数');
  });

  it('旧版 FCL 缺 libSDL3 时给出具体库和版本', () => {
    const log = [
      'FCL Version Code: 1327',
      'java.lang.UnsatisfiedLinkError: Failed to locate library: libSDL3.so',
      'java.lang.NoClassDefFoundError: Could not initialize class org.lwjgl.sdl.SDL',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('old_lwjgl_sdl');
    expect(e.missingLib).toBe('libSDL3.so');
    expect(e.fclVersionCode).toBe('1327');
    const s = buildSolution({ id: 'no-class-def-sdl-lwjgl', title: 'sdl' }, e);
    expect(s.evidence).toContain('libSDL3.so');
    expect(s.evidence).toContain('UnsatisfiedLinkError');
    expect(s.fault).toContain('libSDL3.so');
    expect(s.fault).not.toContain('NoClassDefFoundError');
    expect(s.steps[0]).toContain('natives');
  });

  it('识别 Oculus/Iris 阴影渲染空指针', () => {
    const log = [
      'java.lang.NullPointerException: Cannot invoke "com.mojang.blaze3d.pipeline.RenderTarget.m_83947_(boolean)" because the return value of "net.minecraft.client.renderer.LevelRenderer.m_109828_()" is null',
      '\tat net.coderbot.iris.pipeline.ShadowRenderer.renderShadows(ShadowRenderer.java:527)',
      '\tat net.minecraft.client.renderer.LevelRenderer.handler$bnf000$iris$renderTerrainShadows(LevelRenderer.java:11170)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('iris_shadow_npe');
    const s = buildSolution({ id: 'npe-render', title: 'npe' }, e);
    expect(s.fault).toContain('Iris');
    expect(s.steps[0]).toContain('退出世界');
  });

  it('识别 Kilt 混合加载器环境', () => {
    const log = [
      '[main/ERROR]: KnotClassLoader, you fool! You fell victim to one of the classic blunders!',
      '[main/INFO]: Injecting loaded Knit mods into Fabric...',
      '[main/INFO]: Found Forge mod Forge (forge) version 47.4.28 (loaded by kilt)',
      'java.lang.ExceptionInInitializerError',
      'Caused by: java.lang.NoClassDefFoundError: Could not initialize class com.mojang.blaze3d.systems.RenderSystem',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('kilt_hybrid');
    const s = buildSolution({ id: 'kilt-hybrid-loader', title: 'kilt' }, e);
    expect(s.fault).toContain('Kilt');
    expect(s.steps[0]).toContain('纯 Fabric');
  });

  it('“建议安装”没有缺类佐证时不当成缺前置', () => {
    const log = [
      " - 模组 'Forge Config API Port' (forgeconfigapiport) 21.11.1 建议安装 modmenu 的 任意版本，但没有安装它！",
      ' - 为了最佳体验，您应该安装 modmenu 的 任意版本。',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).not.toBe('missing_dep');
  });

  it('识别 MobileGlues 的 libllvm-glnext 崩溃', () => {
    const log = [
      'Env: LIBGL_EGL = libmobileglues.so',
      'Problematic frame:',
      '# C  [libllvm-glnext.so+0xb4d4d8]',
      'Couldn\'t compile program for pipeline modernui:pipeline/modern_text_sdf_fill_smart',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.mobileGlues).toBe(true);
    expect(e.modernui).toBe(true);
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.fault).toContain('MobileGlues');
    expect(s.evidence).toContain('ModernUI');
    expect(s.steps[1]).toContain('ModernUI');
  });

  it('识别 ModernFix 动态资源 NPE', () => {
    const log = [
      'Description: Extracting render state for an entity in world',
      'Caused by: java.lang.NullPointerException',
      '\tat java.base/java.util.Optional.of(Optional.java:113)',
      '\tat org.embeddedt.modernfix.dynresources.DynamicModelSystem$1.load(DynamicModelSystem.java:73)',
      '-- Entity being extracted --',
      '\tEntity Type: minecraft:item_display (net.minecraft.world.entity.Display.ItemDisplay)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('modernfix_dynamic');
    expect(e.entityType).toBe('minecraft:item_display');
    const s = buildSolution({ id: 'npe-render', title: 'npe' }, e);
    expect(s.fault).toContain('ModernFix');
    expect(s.steps[1]).toContain('动态资源');
  });

  it('识别配置加载前读取配置的模组', () => {
    const log = [
      'Caused by: java.lang.IllegalStateException: Cannot get config value before config is loaded.',
      '\tat net.neoforged.neoforge.common.ModConfigSpec$ConfigValue.get(ModConfigSpec.java:1222)',
      '\tat TRANSFORMER/createefficientvisuals@0.2.0/io.github.sssxks.createefficientvisuals.compat.Features.beds(Features.java:30)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('config_early');
    expect(e.modId).toBe('createefficientvisuals');
    expect(e.cls).toBe('Features');
    expect(e.method).toBe('beds');
    const s = buildSolution({ id: 'illegal-state-config-not-loaded', title: 'cfg' }, e);
    expect(s.fault).toContain('createefficientvisuals');
    expect(s.steps[0]).toContain('createefficientvisuals');
  });

  it('识别转换器打断类加载导致的缺类', () => {
    const log = [
      'java.lang.NoClassDefFoundError: net/coderbot/iris/Iris',
      '\tat net.minecraft.client.settings.GameSettings.handler$zfe000$angelica$InitializeShaders(GameSettings.java:1736)',
      'Caused by: java.lang.ClassNotFoundException: net.coderbot.iris.Iris',
      'Caused by: java.lang.IllegalArgumentException',
      '\tat dev.galacticshaders.loader.UniformTransformer$1.<init>(UniformTransformer.java:12)',
      '\tat dev.galacticshaders.loader.UniformTransformer.transform(UniformTransformer.java:12)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('transformer_conflict');
    expect(e.transformerMod).toBe('galacticshaders');
    expect(e.brokenClass).toBe('net.coderbot.iris.Iris');
    expect(e.angelica).toBe(true);
    const s = buildSolution({ id: 'class-transform-conflict', title: 'x' }, e);
    expect(s.fault).toContain('galacticshaders');
    expect(s.evidence).toContain('IllegalArgumentException');
    expect(s.steps[0]).toContain('galacticshaders');
  });

  it('识别 FCL 启动器自身的 Surface 崩溃', () => {
    const log = [
      'Stack trace:',
      'java.lang.NoSuchMethodError: No virtual method clearFrameRate()V in class Landroid/view/Surface; or its super classes',
      '\tat com.mio.util.DisplayUtil$0.m(D8$$SyntheticClass:0)',
      '\tat com.tungsten.fcl.activity.JVMActivity.clearSurfaceFrameRate(JVMActivity.java:246)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fcl_launcher_crash');
    expect(e.method).toBe('clearFrameRate');
    const s = buildSolution({ id: 'fcl-launcher-crash', title: 'fcl' }, e);
    expect(s.fault).toContain('FCL');
    expect(s.steps.join('\n')).not.toContain('不要移除模组');
    expect(s.notes.join('\n')).toContain('不要移除模组');
  });

  it('识别启动器 unable to launch 且无 Java 异常', () => {
    const log = [
      'FCL Version Code: 1304',
      'Java Version: 8',
      'Renderer: Holy-GL4ES',
      'Summarize: Application error, unable to launch, exit code = 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('launcher_abort');
    expect(e.exitCode).toBe(1);
    expect(e.javaVersion).toBe('8');
    const s = buildSolution({ id: 'launcher-launch-failed', title: 'launch' }, e);
    expect(s.evidence).toContain('Java 8');
    expect(s.steps.join('\n')).toContain('核对当前 Minecraft 和加载器要求的 Java 版本');
  });

  it('unable to launch 摘要后面还有 hs_err 时按真实原生崩溃处理', () => {
    const log = [
      'FCL Version Code: 1227',
      'Java Version: 21',
      'Renderer: Holy-GL4ES',
      'Summarize: Application error, unable to launch, exit code = 6',
      '==================== Start Minecraft ====================',
      '- sodium 0.5.11+mc1.20.6',
      '- iris 1.7.2+mc1.20.6',
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x000000775567ee08, pid=23146, tid=23400',
      '# Problematic frame:',
      '# C  [libgl4es_114.so+0x197b70]',
      'OpenJDK exited with code : 6',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.renderer).toBe('Holy-GL4ES');
    expect(e.nativeModule).toBe('libgl4es_114.so');
    expect(e.signal).toBe('SIGSEGV');
    expect(e.suspectPage).toBe('holy-gl4es-native-crash');
    const s = buildSolution({ id: 'holy-gl4es-native-crash', title: 'Holy-GL4ES' }, e);
    expect(s.fault).toContain('Holy-GL4ES');
    expect(s.evidence).toContain('SIGSEGV');
    expect(s.evidence).toContain('libgl4es_114.so+0x197b70');
    expect(s.steps.join('\n')).not.toContain('MobileGlues');
    expect(s.steps.join('\n')).toContain('另一个渲染器');
    expect(s.steps.join('\n')).toContain('检查系统更新和渲染器兼容性');
    expect(s.steps.join('\n')).toContain('sodium 0.5.11+mc1.20.6');
    expect(s.steps.join('\n')).toContain('iris 1.7.2+mc1.20.6');
    expect(s.notes.join('\n')).not.toContain('补完整的 latest.log');
  });

  it('识别关闭游戏时的看门狗超时', () => {
    const log = [
      'Description: Client shutdown from post-main',
      'java.lang.Error: Watchdog',
      '\tat com.mojang.blaze3d.platform.ClientShutdownWatchdog.lambda$startShutdownWatchdog$0(ClientShutdownWatchdog.java:27)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shutdown_watchdog');
    const s = buildSolution({ id: 'watchdog-shutdown', title: 'watchdog' }, e);
    expect(s.fault).toContain('关闭游戏超时');
    expect(s.steps.join(' ')).not.toContain('强制关闭');
    expect(s.notes.join(' ')).toContain('强制关闭');
  });

  it('Client shutdown watchdog 的 FATAL 日志也识别为关闭超时', () => {
    const log = [
      'Saving chunks for level \'ServerLevel[world]\'/minecraft:the_end',
      '[20:51:16] [Client shutdown watchdog #2/FATAL]: Preparing crash report with UUID 8e71f3e7',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shutdown_watchdog');
    expect(e.lastDimension).toBe('minecraft:the_end');
    const s = buildSolution({ id: 'watchdog-shutdown', title: 'watchdog' }, e);
    expect(s.evidence).toContain('minecraft:the_end');
    expect(s.evidence).toContain('Client shutdown watchdog');
  });

  it('Suspected Mod 是事件库时改用堆栈里的模组', () => {
    const log = [
      'Description: Load world',
      'java.lang.IllegalStateException: Failed to initialize EffekseerManager',
      '\tat mod.chloeprime.aaaparticles.api.client.EffectDefinition.initGlobalManagers(EffectDefinition.java:399) ~[aaa_particles-forge-1.20.1-2.2.1.jar%23266!/:2.2.1]',
      'Suspected Mod:',
      '\tArchitectury (architectury), Version: 9.2.14',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('suspected_mod');
    expect(e.modId).toBe('architectury');
    expect(e.frameMod).toBe('aaa_particles');
    const s = buildSolution({ id: 'illegalstateexception', title: 'x' }, e);
    expect(s.fault).toContain('aaa_particles');
    expect(s.evidence).toContain('事件分发');
  });

  it('识别 Crash Report 的 Suspected Mod', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      '',
      'java.lang.IllegalArgumentException: No delegate exists for value null',
      'Suspected Mod:',
      "\tMielon's The Sift (the_sift), Version: 2.0.6",
      '\t\tMixin class: mielon.thesift.client.mixin.WillowFoliageColorsMixin',
      '\t\tTarget: net.minecraft.client.color.block.BlockColors',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('suspected_mod');
    expect(e.modId).toBe('the_sift');
    expect(e.modVersion).toBe('2.0.6');
    expect(e.exceptionMsg).toBe('No delegate exists for value null');
    const s = buildSolution({ id: 'illegalargumentexception', title: 'IAE' }, e);
    expect(s.fault).toContain('the_sift');
    expect(s.evidence).toContain('No delegate exists');
    expect(s.steps[0]).toContain('the_sift');
  });

  it('Mixin 注入失败时若是 OptiFine 实例要单独提醒', () => {
    const log = [
      'Env: INST_OPTIFINE=1',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Callback method tacz$drawVanillaScopeLenses(...)V in tacz.mixins.json:client.GameRendererMixin failed injection check, (0/1) succeeded. Scanned 1 target(s).',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('tacz');
    expect(e.classTransformers.some((x) => x.name === 'OptiFine')).toBe(true);
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.evidence).toContain('OptiFine');
    expect(s.steps[0]).toContain('tacz');
    expect(s.steps.join(' ')).not.toContain('移除 OptiFine');
  });

  it('Redirect 冲突取失败一方的模组，而不是无关警告里的模组', () => {
    const log = [
      'Static binding violation: PRIVATE @Overwrite method m_216202_ in modernfix-modernfix.mixins.json:perf.tag_id_caching.TagOrElementLocationMixin cannot reduce visibiliy of PUBLIC target method',
      '@Redirect conflict. Skipping dontgoout.mixins.json:client.DeathScreenMixin->@Redirect::dontgoout$noRedWash with priority 1000, already redirected by visceral.mixins.json:client.DeathScreenMixin->@Redirect::visceral$black with priority 1000',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Redirector dontgoout$noRedWash in dontgoout.mixins.json:client.DeathScreenMixin failed injection check',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('dontgoout');
    expect(e.redirectMod).toBe('visceral');
    expect(e.mixinName).toBe('client.DeathScreenMixin');
  });

  it('Redirect 冲突证据用日志里的真实优先级，不写死', () => {
    const log = [
      '@Redirect conflict. Skipping imm_ptl.mixins.json:common.collision.MixinEntity->@Redirect::redirectHandleCollisions(Lnet/minecraft/world/entity/Entity;Lnet/minecraft/world/phys/Vec3;)Lnet/minecraft/world/phys/Vec3; with priority 1000, already redirected by sable.mixins.json:entity.entity_sublevel_collision.EntityMixin->@Redirect::sable$collideRedirect with priority 1100',
      'org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Redirector redirectHandleCollisions(Lnet/minecraft/world/entity/Entity;Lnet/minecraft/world/phys/Vec3;)Lnet/minecraft/world/phys/Vec3; in imm_ptl.mixins.json:common.collision.MixinEntity from mod immersive_portals_core failed injection check, (0/1) succeeded. Scanned 0 target(s). No refMap loaded.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('imm_ptl');
    expect(e.redirectMod).toBe('sable');
    expect(e.injectConflictPriority).toBe('1000');
    expect(e.redirectPriority).toBe('1100');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'm' }, e);
    expect(s.evidence).toContain('priority 1000');
    expect(s.evidence).toContain('priority 1100');
    expect(s.evidence).not.toContain('priority 1500');
  });

  it('Ticking entity 里夹着致命 Mixin 时优先报 Mixin', () => {
    const log = [
      'Description: Ticking entity',
      'org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [spears.mixins.json:EnchantmentHelperMixin] from phase [DEFAULT] FAILED during APPLY',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: @At("INVOKE") on net/minecraft/world/item/enchantment/EnchantmentHelper::x cannot inject into net/minecraft/world/item/enchantment/EnchantmentHelper::y, merged by dev.shadowsoffire.apotheosis.mixin.EnchantmentHelperMixin with priority 1000',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('spears');
    expect(e.mixinName).toBe('EnchantmentHelperMixin');
    expect(e.conflictMixin).toContain('apotheosis');
  });

  it('原版实体的 tick 崩溃不再建议更新 minecraft 模组', () => {
    const log = [
      'Description: Ticking entity',
      '-- Entity being ticked --',
      '\tEntity Type: minecraft:horse (net.minecraft.world.entity.animal.horse.Horse)',
      "\tEntity's Exact location: 1.0, 2.0, 3.0",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_entity');
    const s = buildSolution({ id: 'ticking-entity', title: 'tick' }, e);
    expect(s.notes.join('\n')).toContain('原版实体');
    expect(s.steps.join('\n')).not.toContain('更新或暂时移除该模组');
    expect(s.steps.join('\n')).not.toContain('更新或暂时移除对应模组');
  });

  it('识别 @Redirect 冲突的双方模组', () => {
    const log = [
      '@Redirect conflict. Skipping xiaoxiang_staff.mixins.json:BaishePlayerSwimMixin->@Redirect::cultivation$halfSwimSrg with priority 1000, already redirected by punchy_moves.mixins.json:client.PlayerRendererMixin->@Redirect::punchymoves$swim with priority 1000',
      'Mixin apply failed xiaoxiang_staff.mixins.json:BaishePlayerSwimMixin -> net.minecraft.client.renderer.entity.player.PlayerRenderer: Critical injection failure',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('xiaoxiang_staff');
    expect(e.redirectMod).toBe('punchy_moves');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.evidence).toContain('punchy_moves');
    expect(s.steps.join('\n')).toContain('二选一');
  });

  it('Redirect 冲突导致注入失败时优先二选一删除并点名双方模组', () => {
    const log = [
      '@Redirect conflict. Skipping create_aviate.mixins.json:WingSublevelColliderMixin from mod create_aviate->@Redirect::aviate$useWingCollision with priority 1000, already redirected by create_aeronautics_toolgun.mixins.json:compat.sable.RapierVoxelColliderBakeryMixin from mod create_aeronautics_toolgun with priority 1000',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Redirector aviate$useWingCollision in create_aviate.mixins.json:WingSublevelColliderMixin from mod create_aviate failed injection check, (0/1) succeeded. Scanned 0 target(s). No refMap loaded.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.injectionFailed).toBe(true);
    expect(e.redirectMod).toBe('create_aeronautics_toolgun');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.fault).toContain('create_aviate');
    expect(s.fault).toContain('create_aeronautics_toolgun');
    expect(s.steps.join('\n')).toContain('先试试删掉');
    expect(s.steps[0]).toContain('create_aviate');
    expect(s.steps[0]).toContain('create_aeronautics_toolgun');
    expect(s.steps.join('\n')).not.toContain('Scanned 0 target(s)');
    expect(s.notes.join('\n')).toContain('不是 Java/内存问题');
  });

  it('Mixin 异常保留完整配置名与异常类型', () => {
    const log = [
      '@Redirect conflict. Skipping mixins.tweakeroo.json:block.MixinStructureBlockBlockEntity->@Redirect::overrideMaxSize(I)I with priority 999, already redirected by carpet.mixins.json:block.MixinStructureBlockBlockEntity->@Redirect::overrideMaxSize(I)I',
      'Mixin apply for mod physicsmod failed physicsmod.mixins.json:item.MixinItemRenderer from mod physicsmod -> net.minecraft.client.renderer.entity.ItemRenderer: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException Invalid descriptor on physicsmod.mixins.json:item.MixinItemRenderer',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.mixinConfig).toBe('physicsmod.mixins.json');
    expect(e.mixinException).toBe('InvalidInjectionException');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.evidence).toContain('physicsmod.mixins.json');
    expect(s.evidence).toContain('InvalidInjectionException');
    expect(s.evidence).not.toContain('同时修改');
  });

  it('linkage 只是次要证据时仍按 Mixin 应用失败归类', () => {
    const log = [
      'java.lang.NoSuchMethodException: traben.entity_model_features.EMFAnimationApi.registerPauseCondition(java.util.function.Function)',
      'Mixin apply for mod physicsmod failed physicsmod.mixins.json:item.MixinItemRenderer from mod physicsmod -> net.minecraft.client.renderer.entity.ItemRenderer: InvalidInjectionException Invalid descriptor',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('physicsmod');
    expect(e.mixinName).toBe('item.MixinItemRenderer');
  });

  it('识别 libinstrument / Java Agent 崩溃', () => {
    const log = [
      'Command Line: java -Xmx5069m -javaagent:/data/app/fcl/plugins/MioLibPatcher.jar ...',
      'Current thread: JavaThread "main"',
      'Problematic frame:',
      '# C  [libinstrument.so+0x7318]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.agentCrash).toBe(true);
    expect(e.agents).toContain('MioLibPatcher.jar');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.fault).toContain('Agent');
    expect(s.steps.join('\n')).toContain('MioLibPatcher');
  });

  it('识别 C2 编译器线程崩溃', () => {
    const log = [
      'Current thread (0x01): JavaThread "C2 CompilerThread6" daemon [_thread_in_native]',
      'Current CompileTask:',
      'C2:6249 9345 4 jdk.internal.classfile.impl.StackCounter::<init> (2420 bytes)',
      'Problematic frame:',
      '# V  [jvm.dll+0x9ba187]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.jitCompiler).toBe('C2');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.fault).toContain('C2');
    expect(s.steps.join('\n')).not.toContain('TieredStopAtLevel');
    expect(s.steps.join('\n')).toContain('JIT');
  });

  it('C2 编译任务指向模组类时先追查模组，不断言与模组无关', () => {
    const log = [
      'Current thread (0x01): JavaThread "C2 CompilerThread1" daemon [_thread_in_native]',
      'Current CompileTask:',
      'C2:6249 9345 4 dev.engineered.cogwork.TickDriver::update (128 bytes)',
      'Problematic frame:',
      '# V  [libjvm.so+0x9611a0]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.compileTaskScope).toBe('mod');
    expect(e.compileTaskClass).toBe('dev.engineered.cogwork.TickDriver');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.steps[0]).toContain('dev.engineered.cogwork.TickDriver');
    expect(s.steps[0]).toContain('模组或依赖');
    expect(s.steps.join('\n')).not.toContain('不是模组');
  });

  it('C2 编译 JDK 内部类时优先查 Java，但不把线程名当作根因证明', () => {
    const log = [
      'Current thread (0x01): JavaThread "C2 CompilerThread1" daemon [_thread_in_native]',
      'Current CompileTask:',
      'C2:6249 9345 4 jdk.internal.classfile.impl.StackCounter::<init> (2420 bytes)',
      'Problematic frame:',
      '# V  [jvm.dll+0x9ba187]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.compileTaskScope).toBe('jdk');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.steps[0]).toContain('JDK 内部类');
    expect(s.steps[0]).toContain('更新 Java');
    expect(s.notes.join('\n')).not.toContain('不是相关模组');
  });

  it('C2 编译原版类时保留 Mixin 与渲染改写的排查方向', () => {
    const log = [
      'Current thread (0x01): JavaThread "C2 CompilerThread1" daemon [_thread_in_native]',
      'Current CompileTask:',
      'C2:6249 9345 4 net.minecraft.client.renderer.GameRenderer::render (512 bytes)',
      'Problematic frame:',
      '# V  [libjvm.so+0x9611a0]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.compileTaskScope).toBe('vanilla');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.steps[0]).toContain('原版类');
    expect(s.steps[0]).toContain('Mixin');
    expect(s.steps[0]).not.toContain('不属于任何模组');
  });

  it('C2 编译任务被混淆时不猜模组，改为隔离最近改动', () => {
    const log = [
      'Current thread (0x01): JavaThread "C2 CompilerThread1" daemon [_thread_in_native]',
      'Current CompileTask:',
      'C2:6249 9345 4 din::a (538 bytes)',
      'Problematic frame:',
      '# V  [libjvm.so+0x9611a0]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.compileTaskScope).toBe('unknown');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.steps[0]).toContain('不能只凭 CompilerThread');
    expect(s.steps[0]).toContain('回退最近新增/更新的模组');
    expect(s.steps.join('\n')).not.toContain('不是模组');
  });

  it('崩溃帧落在 libjvm 时不把库名当作排除模组的证据', () => {
    const log = [
      'Problematic frame:',
      '# C  [libjvm.so+0x9611a0]',
      'Java frames:',
      'j  dev.engineered.cogwork.TickDriver.update(TickDriver.java:42)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.evidence).toContain('不能仅凭库名排除');
    expect(s.steps.join('\n')).toContain('hs_err 里崩溃前的 Java 帧');
  });

  it('识别 hs_err 的 Problematic frame 与分配内存', () => {
    const log = [
      'JRE version: OpenJDK Runtime Environment (17.0.15+6)',
      'Command Line: java ... -Xmx9318M -XX:+AlwaysPreTouch ...',
      'Problematic frame:',
      '# C  [jemalloc.dll+0x7cf0]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.nativeModule).toBe('jemalloc.dll');
    expect(e.xmxMB).toBe(9318);
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs_err' }, e);
    expect(s.fault).toContain('jemalloc');
    expect(s.evidence).toContain('jemalloc.dll');
    expect(s.steps.join('\n')).toContain('AlwaysPreTouch');
  });

  it('日志没有 TieredStopAtLevel 时不写死该参数，没有 AlwaysPreTouch 时用通用措辞', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  EXCEPTION_ACCESS_VIOLATION (0xc0000005) at pc=0x00007ff8a1b2c3d4, pid=4242',
      '# Problematic frame:',
      '# V  [jvm.dll+0x9ba187]',
      '# Current thread (0x000001) is JavaThread "C2 CompilerThread0" daemon',
      'Command Line: java -Xmx4G',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(getFact(e, 'logHasTieredStop', false)).toBe(false);
    expect(getFact(e, 'logHasAlwaysPreTouch', false)).toBe(false);
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.steps.join('\n')).not.toContain('TieredStopAtLevel');
    expect(s.steps.join('\n')).not.toContain('replay_pid');
    expect(s.steps.join('\n')).not.toContain('hs_err_pid');
    expect(s.steps.join('\n')).not.toContain('AlwaysPreTouch');
  });

  it('识别创建模组实例时缺前置库', () => {
    const log = [
      '[modloading-worker-0/ERROR]: Failed to create mod instance. ModID: sras, class net.mcreator.sras.SrasMod',
      'java.lang.NoClassDefFoundError: software/bernie/geckolib/animatable/GeoItem',
      'Caused by: java.lang.ClassNotFoundException: software.bernie.geckolib.animatable.GeoItem',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_library');
    expect(e.modId).toBe('sras');
    expect(e.libName).toBe('GeckoLib');
    const s = buildSolution({ id: 'mod-dependency-missing', title: '缺少前置' }, e);
    expect(s.evidence).toContain('GeckoLib');
    expect(s.steps[0]).toContain('GeckoLib');
  });

  it('识别前置版本不匹配', () => {
    const log = "模组 'Tweakeroo' (tweakeroo) 0.30.2 需要 模组 'MaLiLib' (malilib) 的 从 0.30.3-（含）到 0.31.0-（不含）的任意版本，但已经安装了的版本 0.30.2 不对！";
    const e = extractEntities(log);
    expect(e.type).toBe('dep_version_mismatch');
    expect(e.depId).toBe('malilib');
    expect(e.current).toBe('0.30.2');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'fabric' }, e);
    expect(s.evidence).toContain('malilib');
    expect(s.steps[0]).toContain('0.30.3');
  });

  it('tick 崩溃里是 OOM 时按内存不足处理，并写出堆上限', () => {
    const log = [
      'Description: Exception in server tick loop',
      'java.lang.OutOfMemoryError: Java heap space',
      'Memory: 4319712 bytes (4 MiB) / 3865051136 bytes (3686 MiB) up to 3865051136 bytes (3686 MiB)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('oom');
    expect(e.xmxMB).toBe(3686);
    const s = buildSolution({ id: 'out-of-memory-heap', title: 'OOM' }, e);
    expect(s.evidence).toContain('3686M');
  });

  it('启动日志截断时提示日志不完整而不是套用分类器页面', () => {
    const log = [
      '[11:06:42] [main/INFO]: ModLauncher running: args [--version, 1.20.1]',
      '[11:06:43] [main/INFO]: Trying GL version 4.6',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('log_truncated');
    expect(e.lastStage).toContain('Trying GL version 4.6');
    const s = buildSolution({ id: 'unsupportedoperationexception', title: '不支持的操作' }, e);
    expect(s.fault).toContain('日志不完整');
    expect(s.evidence).toContain('4.6');
  });

  it('只有关闭收尾段的日志归 log_truncated 的 stop 阶段', () => {
    const log = [
      '[17:17:35] [Server thread/INFO]: Saving and pausing game...',
      '[17:17:36] [Render thread/INFO]: Stopping [1] Worker Daemon threads',
      '[17:17:36] [Server thread/INFO]: Stopping server',
      '[17:17:36] [C2ME Storage #47/INFO]: Storage thread Thread[#19620,C2ME Storage #47,4,main] stopped',
      '[17:17:36] [Server thread/INFO]: Dispatching unloading event for config pickupnotifier-server.toml',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('log_truncated');
    expect(e.logPhase).toBe('stop');
    const s = buildSolution({ id: 'log-truncated', title: '截断' }, e);
    expect(s.fault).toContain('关闭收尾');
    expect(s.notes.join('')).toContain('正常关闭');
  });

  it('只有 Error loading class 警告时算日志截断', () => {
    const log = [
      "Launching target 'forgeclient' with arguments [--version, 1.20.1]",
      '[main/WARN]: Error loading class: a/b/C (java.lang.ClassNotFoundException: a.b.C)',
    ].join('\n');
    expect(extractEntities(log).type).toBe('log_truncated');
  });

  it('日志里有 Crash report saved 时给出报告路径', () => {
    const log = 'Crash report saved to D:\\mc\\crash-reports\\crash-2026-12-06_09.52.57-fml.txt';
    const e = extractEntities(log);
    expect(e.type).toBe('crash_saved');
    const s = buildSolution({ id: 'mod-loading-failed', title: '加载失败' }, e);
    expect(s.evidence).toContain('crash-2026-12-06_09.52.57-fml.txt');
  });

  it('SocketTimeout 卡片带异常、主机和下载文件名', () => {
    const log = [
      'Downloading: http://downloader1.example.com:22943/Language-Modpack-1-20.zip -> C:\\x\\pack.zip',
      '[WARNING]: Error while downloading: java.net.SocketTimeoutException: Read timed out',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('net_timeout');
    expect(e.suspectPage).toBe('sockettimeoutexception');
    const s = buildSolution({ id: 'sockettimeoutexception', title: '超时' }, e);
    expect(s.evidence).toContain('SocketTimeoutException');
    expect(s.evidence).toContain('downloader1.example.com');
    expect(s.evidence).toContain('Language-Modpack-1-20.zip');
    expect(s.notes.join('')).toContain('不要盲目删除模组');
  });

  it('hs_err 的裸地址崩溃帧也能识别', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x0000006df1632e30',
      '# Problematic frame:',
      '# C  0x0000006df1632e30',
      '# An error report file with more information is saved as:',
      '# /storage/emulated/0/hs_err_pid28770.log',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.signal).toBe('SIGSEGV');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs_err' }, e);
    expect(s.evidence).toContain('0x0000006df1632e30');
    expect(s.evidence).toContain('hs_err_pid28770.log');
    expect(s.fault).not.toContain('0x');
  });

  it('hs_err 裸地址但有 Java 帧时给出可核对的方法帧', () => {
    const log = [
      '# EXCEPTION_ACCESS_VIOLATION (0xc0000005) at pc=0x000001fc96b7f95a',
      '# Java VM: OpenJDK 64-Bit Server VM Microsoft-16142590 (mixed mode, windows-amd64)',
      '# Problematic frame:',
      '# C  0x000001fc96b7f95a',
      'Java frames: (J=compiled Java code, j=interpreted, Vv=VM code, C=native code)',
      'J 51617  org.lwjgl.opengl.GL32C.nglMultiDrawElementsBaseVertex(IJIJIJ)V',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.javaStackTop).toContain('nglMultiDrawElementsBaseVertex');
    expect(e.nativePlatform).toBe('windows-amd64');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs_err' }, e);
    expect(s.evidence).toContain('nglMultiDrawElementsBaseVertex');
    expect(s.evidence).toContain('windows-amd64');
    expect(s.evidence).toContain('JIT');
  });

  it('NoSuchMethodError 保留完整成员签名', () => {
    const log = "java.lang.NoSuchMethodError: 'net.minecraft.resources.ResourceLocation net.minecraft.resources.ResourceLocation.parse(java.lang.String)'";
    const e = extractEntities(log);
    expect(e.type).toBe('linkage');
    expect(e.member).toContain('ResourceLocation.parse(java.lang.String)');
    expect(e.suspectPage).toBe('nosuchmethoderror');
  });

  it('JVM 不认识参数时给出参数名和 Java 版本', () => {
    const log = [
      'JVM identified as Microsoft OpenJDK 64-Bit Server VM 21.0.7+6-LTS',
      'OpenJDK exited with code : 1',
      'Unrecognized option: --enable-native-access=ALL-UNNAMED',
      'Error: Could not create the Java Virtual Machine.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_option_invalid');
    expect(e.jvmOption).toBe('--enable-native-access=ALL-UNNAMED');
    const s = buildSolution({ id: 'jvm-option-invalid', title: 'JVM' }, e);
    expect(s.evidence).toContain('--enable-native-access=ALL-UNNAMED');
    expect(s.evidence).toContain('21.0.7');
  });

  it('JVM 参数拼错时保留原文和拼写建议', () => {
    const log = [
      'Unrecognized VM option \'UnlockExperimentalVM0ptions\'',
      "Did you mean '(+/-)UnlockExperimentalVMOptions'?",
      'Error: Could not create the Java Virtual Machine.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_option_invalid');
    expect(e.jvmOption).toBe('UnlockExperimentalVM0ptions');
    expect(e.jvmSuggestion).toBe('(+/-)UnlockExperimentalVMOptions');
    const s = buildSolution({ id: 'jvm-option-invalid', title: 'JVM' }, e);
    expect(s.evidence).toContain("'UnlockExperimentalVM0ptions'");
    expect(s.evidence).toContain("Did you mean");
  });

  it('Invalid paths argument 给出缺失的核心 jar 路径', () => {
    const log = 'Caused by: java.io.IOException: Invalid paths argument, contained no existing paths: [/storage/emulated/0/FCL/.minecraft/libraries/net/minecraftforge/fmlcore/1.20.1-47.4.10/fmlcore-1.20.1-47.4.10.jar]';
    const e = extractEntities(log);
    expect(e.type).toBe('core_jar_missing');
    expect(e.suspectPage).toBe('ioexception');
    const s = buildSolution({ id: 'ioexception', title: 'io' }, e);
    expect(s.evidence).toContain('fmlcore-1.20.1-47.4.10.jar');
  });

  it('Quilt 错误界面通信失败给出 Loader 版本和报告路径', () => {
    const log = [
      'Quilt Loader Version: 0.30.2',
      'Caused by: java.lang.Error: Failed to open the error gui - please see the original crash report D:\\mc\\crash-reports\\crash-1-quilt_loader.txt',
      'Caused by: org.quiltmc.loader.api.gui.LoaderGuiException: Forked communication failure; check the log for details!',
      'Caused by: java.util.concurrent.TimeoutException',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('quilt_gui_crash');
    expect(e.quiltVersion).toBe('0.30.2');
    expect(e.suspectPage).toBe('quilt-loader-crash');
    const s = buildSolution({ id: 'quilt-loader-crash', title: 'quilt' }, e);
    expect(s.evidence).toContain('crash-1-quilt_loader.txt');
    expect(s.evidence).toContain('LoaderGuiException');
  });

  it('有退出码但没有异常时按进程异常退出处理，并取退出前的阶段', () => {
    const log = [
      '[main/INFO]: Generating jar with updated Kotlin at C:\\Temp\\kff-updated-kotlin-1.jar',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    const s = buildSolution({ id: 'process-exit', title: 'exit' }, e);
    expect(s.evidence).toContain('0xcfffffff');
    expect(s.evidence).toContain('kff-updated-kotlin-1.jar');
  });

  it('exit 6 证据带最后阶段与着色器报错', () => {
    const log = [
      'GL version 3.1 Krypton Wrapper Release 0.4.5',
      'Compatibility level set to JAVA_25',
      "Missing uniform 'tex' in shader 'gui'",
      'OpenJDK exited with code : 6',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.exitCode).toBe(6);
    const s = buildSolution({ id: 'exit-code-6', title: 'exit 6' }, e);
    expect(s.evidence).toContain('JAVA_25');
    expect(s.evidence).toContain("shader 'gui'");
  });

  it('1.7.10 只有 Magic cookie 的日志算截断并带版本', () => {
    const log = [
      '[main/INFO]: Forge Mod Loader version 7.99.40.1614 for Minecraft 1.7.10 loading',
      '[main/INFO]: Java is OpenJDK 64-Bit Server VM',
      '[main/INFO]: Magic cookie: 1234',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('log_truncated');
    expect(e.mcVersion).toBe('1.7.10');
    const s = buildSolution({ id: 'log-truncated', title: 'truncated' }, e);
    expect(s.evidence).toContain('1.7.10');
  });

  it('OSHI 被 MioLibPatcher 修补但补丁类缺失时点名补丁类', () => {
    const log = [
      '-javaagent:/x/MioLibPatcher.jar',
      '[MioLibPatcher/INFO]: Patch target class: oshi/software/os/linux/LinuxOperatingSystemFFM',
      'java.lang.NoClassDefFoundError: com/mio/libpatcher/transformer/oshi/OshiLibcFunctionsStub',
      "Caused by: java.lang.ClassNotFoundException: can't load class com.mio.libpatcher.transformer.oshi.OshiLibcFunctionsStub",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('oshi_ffm');
    expect(e.oshiStub).toContain('OshiLibcFunctionsStub');
    const s = buildSolution({ id: 'no-class-def-oshi', title: 'oshi' }, e);
    expect(s.fault).toContain('MioLibPatcher');
    expect(s.evidence).toContain('OshiLibcFunctionsStub');
    expect(s.steps[0]).toContain('启动器');
  });

  it('注册表对象缺失点名缺失对象和引用模组', () => {
    const log = [
      'java.lang.NullPointerException: Registry Object not present: minecraft:item.bucket.fill_milk',
      '\tat net.minecraftforge.eventbus.EventBus.post(EventBus.java:312)',
      '\tat com.ntmspace.registry.LeftoverContent.lambda$static$4(LeftoverContent.java:105) ~[ntmspace-forge-1.0.4-1.20.1.jar%23223!/:?]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('registry_object_missing');
    expect(e.regObject).toBe('minecraft:item.bucket.fill_milk');
    const s = buildSolution({ id: 'npe-registry-object-missing', title: 'reg' }, e);
    expect(s.fault).toContain('minecraft:item.bucket.fill_milk');
    expect(s.evidence).toContain('com.ntmspace.registry.LeftoverContent');
    expect(s.evidence).toContain('ntmspace-forge-1.0.4-1.20.1.jar');
    expect(s.steps[0]).toContain('命名空间');
  });

  it('JNA libc 证据同时给出渲染器和 dlopen 的库名', () => {
    const log = [
      'Description: Loading JNA',
      'Renderer: Krypton Wrapper',
      'java.lang.UnsatisfiedLinkError: /x/jna.tmp: dlopen failed: library "libc.so.6" not found',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mobile_libc_jna');
    expect(e.renderer).toBe('KW');
    const s = buildSolution({ id: 'native-link-libc-so', title: 'jna' }, e);
    expect(s.evidence).toContain('libc.so.6');
    expect(s.evidence).toContain('Krypton Wrapper');
  });

  it('renderpearl 的 bufferView 空指针单独归类', () => {
    const log = [
      'java.lang.ReportedException: Render Frame',
      'Caused by: java.lang.NullPointerException: Cannot invoke "com.mojang.renderpearl.api.buffers.GpuBufferSlice.buffer()" because "bufferView" is null',
      '\tat knot//com.mojang.renderpearl.backend.opengl.GlCommandEncoder.setupDraw(GlCommandEncoder.java:484)',
      '\tat knot//net.mehvahdjukaar.polytone.content.shaders.PostChainsManager.runChainsAfterHand(PostChainsManager.java:275)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('renderpearl_npe');
    expect(e.postChainCaller).toContain('PostChainsManager');
    const s = buildSolution({ id: 'npe-render', title: 'render' }, e);
    expect(s.evidence).toContain('bufferView');
    expect(s.evidence).toContain('GlCommandEncoder.setupDraw');
  });

  it('资源包 JSON 损坏按资源包归类并带行号', () => {
    const log =
      '[Render thread/WARN]: Punchy: a punchy/compat file in the resource pack file/Fresh Food for Hyper Punchy.zip could not be read (JsonSyntaxException: com.google.gson.stream.MalformedJsonException: Expected name at line 19 column 2 path $.default_animations';
    const e = extractEntities(log);
    expect(e.type).toBe('config_parse');
    expect(e.configKind).toBe('resourcepack');
    expect(e.configError).toContain('line 19');
    const s = buildSolution({ id: 'configfiletypehandler-configloadingexception', title: 'json' }, e);
    expect(s.fault).toContain('资源包');
    expect(s.evidence).toContain('MalformedJsonException');
    expect(s.evidence).toContain('Fresh Food for Hyper Punchy.zip');
  });

  it('语言文件与模型 JSON 警告不抢占模组依赖缺失', () => {
    const log = [
      '[Render thread/WARN]: Failed to load model foo:models/block/x.json',
      'com.google.gson.JsonSyntaxException: com.google.gson.stream.MalformedJsonException: Unterminated object at line 7 column 10 path $.textures.side',
      '[Render thread/WARN]: Skipped language file: a:lang/zh_cn.json (com.google.gson.JsonSyntaxException: Expected a.b to be a string, was an array (["x"]))',
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      "\tMod ID: 'collective', Requested by: 'bouncierbeds', Expected range: '[8.40,)', Actual version: '7.92'",
    ].join('\n');
    const e = extractEntities(log);
    expect(['missing_dep', 'version_mismatch']).toContain(e.type);
    expect(e.suspectPage || '').not.toContain('configfiletypehandler');
  });

  it('只有语言文件 JSON 警告时不判配置解析失败', () => {
    const log = [
      '[Render thread/WARN]: Skipped language file: a:lang/zh_cn.json (com.google.gson.JsonSyntaxException: Expected a.b to be a string, was an array (["x"]))',
      '[Render thread/WARN]: Skipped language file: b:lang/zh_cn.json (com.google.gson.JsonSyntaxException: Expected c.d to be a number, was "exists")',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).not.toBe('config_parse');
  });

  it('只有 Could not create the Java Virtual Machine 时也按 JVM 失败归类', () => {
    const log = [
      '▷ Java Runtime: Internal-8',
      '▷ Minecraft Info: 1.12.2, Forge - 14.23.5.2855',
      'Error: Could not create the Java Virtual Machine.',
      'Error: A fatal exception has occurred. Program will exit.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_broken');
    expect(e.javaRuntime).toContain('Internal-8');
    const s = buildSolution({ id: 'java-runtime-broken', title: 'jvm' }, e);
    expect(s.fault).toContain('Could not create the Java Virtual Machine');
    expect(s.evidence).toContain('Internal-8');
  });

  it('模块 FindException 点名缺失模块和声明方', () => {
    const log = [
      'Caused by: java.lang.module.FindException: Module org.apache.logging.log4j.core not found, required by cpw.mods.modlauncher',
      '\tat java.base/java.lang.module.Resolver.findFail(Unknown Source)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('module_missing');
    expect(e.moduleName).toBe('org.apache.logging.log4j.core');
    expect(e.moduleRequiredBy).toBe('cpw.mods.modlauncher');
    const s = buildSolution({ id: 'resolutionexception', title: 'module' }, e);
    expect(s.fault).toContain('org.apache.logging.log4j.core');
    expect(s.evidence).toContain('cpw.mods.modlauncher');
  });

  it('启动器 BadTokenException 点名发起弹窗的 FCL 页面', () => {
    const log = [
      'android.view.WindowManager$BadTokenException: Unable to add window -- token android.os.BinderProxy@95d476f is not valid; is your activity running?',
      '\tat android.app.Dialog.show(Dialog.java:370)',
      '\tat com.tungsten.fcl.ui.download.version.VersionInstallInfoPage.alertFailureMessage(VersionInstallInfoPage.java:333)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('launcher_ui_token');
    expect(e.uiFrame).toContain('VersionInstallInfoPage');
    const s = buildSolution({ id: 'launcher-badtoken-window', title: 'ui' }, e);
    expect(s.fault).toContain('BadTokenException');
    expect(s.evidence).toContain('VersionInstallInfoPage');
  });

  it('宿主 Activity 缺 AppCompat 主题时按内嵌 FCL 库处理', () => {
    const log = [
      'Build version: 1.3.2.0',
      'Device: Xiaomi MI 6',
      'OS version: Android 9 (SDK 28)',
      'Stack trace:',
      'java.lang.RuntimeException: Unable to start activity ComponentInfo{com.example.host/com.example.host.MicPermissionActivity}: java.lang.IllegalStateException: You need to use a Theme.AppCompat theme (or descendant) with this activity.',
      '\tat android.app.ActivityThread.performLaunchActivity(ActivityThread.java:2985)',
      'Caused by: java.lang.IllegalStateException: You need to use a Theme.AppCompat theme (or descendant) with this activity.',
      '\tat androidx.appcompat.app.AppCompatDelegateImpl.createSubDecor(AppCompatDelegateImpl.java:902)',
      '\tat androidx.appcompat.app.AppCompatDialog.setContentView(AppCompatDialog.java:99)',
      '\tat com.tungsten.fcllibrary.component.dialog.FCLAlertDialog.<init>(FCLAlertDialog.java:51)',
      '\tat com.example.host.MicPermissionActivity.showMicrophoneDialog(Unknown Source:2)',
      '\tat com.example.host.MicPermissionActivity.onCreate(Unknown Source:52)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('launcher_theme_appcompat');
    expect(e.hostActivity).toBe('com.example.host.MicPermissionActivity');
    expect(e.hostPackage).toBe('com.example.host');
    expect(e.fclDialog).toBe('com.tungsten.fcllibrary.component.dialog.FCLAlertDialog');
    const s = buildSolution({ id: 'launcher-theme-appcompat', title: 'theme' }, e);
    expect(s.fault).toContain('AppCompat');
    expect(s.steps.join(' ')).not.toContain('Theme.MaterialComponents.DayNight.NoActionBar');
    expect(s.steps.join(' ')).not.toContain('Theme.FoldCraftLauncher');
    expect(s.steps.join(' ')).toContain('内嵌');
    // FCL 本体宿主时不说第三方 App
    const own = [
      'java.lang.RuntimeException: Unable to start activity ComponentInfo{com.tungsten.fcl/com.tungsten.fcl.activity.MainActivity}: java.lang.IllegalStateException: You need to use a Theme.AppCompat theme (or descendant) with this activity.',
      '\tat com.tungsten.fcllibrary.component.dialog.FCLDialog.<init>(FCLDialog.kt:8)',
    ].join('\n');
    const e2 = extractEntities(own);
    expect(e2.type).toBe('launcher_theme_appcompat');
    const s2 = buildSolution({ id: 'launcher-theme-appcompat', title: 'theme' }, e2);
    expect(s2.steps.join(' ')).not.toContain('内嵌的 FCL 库');
    expect(s2.fault).toContain('AppCompat');
  });

  it('Vulkan 物理设备枚举失败并带出 pipeline 连带错误', () => {
    const log = [
      'com.mojang.renderpearl.api.device.BackendCreationException: VK_ERROR_INITIALIZATION_FAILED: Failed to get number of physical devices',
      '\tat com.mojang.renderpearl.backend.vulkan.VulkanBackend.findPhysicalDevice(VulkanBackend.java:226)',
      'java.lang.IllegalStateException: Failed to find or load pipeline minecraft:pipeline/gui_default',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('vulkan_device_init');
    expect(e.vkFrame).toContain('findPhysicalDevice');
    expect(e.pipelineId).toBe('minecraft:pipeline/gui_default');
    const s = buildSolution({ id: 'vulkan-backend-init-warning', title: 'vk' }, e);
    expect(s.fault).toContain('Failed to get number of physical devices');
    expect(s.evidence).toContain('minecraft:pipeline/gui_default');
  });

  it('Lock is no longer valid 归到存档会话锁并给检查点', () => {
    const log = [
      'Description: Starting integrated server',
      'java.lang.IllegalStateException: Lock is no longer valid',
      '\tat net.minecraft.world.level.storage.LevelStorageSource$LevelStorageAccess.checkLock(LevelStorageSource.java:467)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('session_lock');
    expect(getFact(e, 'sessionLockInvalid', false)).toBe(true);
    const s = buildSolution({ id: 'ioexception', title: 'lock' }, e);
    expect(s.fault).toContain('Lock is no longer valid');
    expect(s.evidence).toContain('LevelStorageAccess.checkLock');
    expect(s.notes.join('')).toContain('存档');
  });

  it('invalid LOC header 归到损坏 jar 并点名文件', () => {
    const log = [
      '[Client thread/ERROR]: There was a problem reading the entry software/bernie/example/block/BotariumBlock.class in the jar /storage/emulated/0/FCL/.minecraft/mods/Jennymod 1.12.2 v1.1.jar - probably a corrupt zip',
      'java.util.zip.ZipException: invalid LOC header (bad signature)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('zip_corrupt');
    expect(e.file).toContain('Jennymod');
    expect(e.zipError).toContain('invalid LOC header');
    const s = buildSolution({ id: 'zip-end-header', title: 'zip' }, e);
    expect(s.fault).toContain('Jennymod');
    expect(s.evidence).toContain('invalid LOC header');
  });

  it('前面的 WARN JSON 不抢崩溃报告里的真实异常', () => {
    const log = [
      'com.google.gson.stream.MalformedJsonException: Use JsonReader.setStrictness(Strictness.LENIENT) to accept malformed JSON at line 259 column 2 path $',
      '---- Minecraft Crash Report ----',
      'Description: Starting integrated server',
      'java.lang.IllegalStateException: Lock is no longer valid',
      '\tat net.minecraft.world.level.storage.LevelStorageSource$LevelStorageAccess.checkLock(LevelStorageSource.java:467)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('session_lock');
    expect(getFact(e, 'sessionLockInvalid', false)).toBe(true);
  });

  it('游戏加载途中结束的日志按 play 阶段截断', () => {
    const log = [
      '[Render thread/INFO]: TitleScreen opened, checking for warning...',
      '[Render thread/INFO]: Injecting existing registry data into this CLIENT instance',
      '[Render thread/INFO]: Using path as content location for registry worlds_together:worldgen/betterx/biome',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('log_truncated');
    expect(e.logPhase).toBe('play');
    const s = buildSolution({ id: 'log-truncated', title: 'cut' }, e);
    expect(s.fault).toContain('游戏加载途中');
    expect(s.evidence).toContain('worlds_together:worldgen/betterx/biome');
  });

  it('Distant Horizons 的 render pass 冲突点名调用方', () => {
    const log = [
      'java.lang.IllegalStateException: Close the existing render pass before performing additional commands',
      '\tat com.mojang.renderpearl.frontend.FrontendCommandEncoder.writeToTexture(FrontendCommandEncoder.java:338)',
      '\tat com.seibel.distanthorizons.core.render.RenderThreadTaskHandler$QueuedRunnable.run(RenderThreadTaskHandler.java:376)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('renderpearl_pass');
    expect(e.passCaller).toContain('RenderThreadTaskHandler');
    const s = buildSolution({ id: 'illegal-state-render-thread', title: 'pass' }, e);
    expect(s.fault).toContain('Distant Horizons');
    expect(s.evidence).toContain('FrontendCommandEncoder.writeToTexture');
  });

  it('启动器 SQLite 数据库 I/O 错误单独归类', () => {
    const log = [
      'Device: Vivo V2559A',
      'OS version: Android 16 (SDK 36)',
      'android.database.sqlite.SQLiteDiskIOException: disk I/O error (code 4874 SQLITE_IOERR_SHMSIZE): , while compiling: PRAGMA journal_mode',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('launcher_sqlite_io');
    expect(e.dbError).toBe('android.database.sqlite.SQLiteDiskIOException');
    expect(e.device).toBe('Vivo V2559A');
    const s = buildSolution({ id: 'launcher-sqlite-io', title: 'sqlite' }, e);
    expect(s.evidence).toContain('SQLITE_IOERR_SHMSIZE');
    expect(s.evidence).toContain('Vivo V2559A');
    expect(s.notes.join('')).toContain('移除模组无效');
  });
});

describe('第二轮通用缺陷回归', () => {
  it('JNI 符号缺失按模组原生库归类并点名符号', () => {
    const log = [
      '[Render thread/ERROR]: Unreported exception thrown!',
      "java.lang.UnsatisfiedLinkError: 'int physx.physics.PxHitFlagEnum._geteANY_HIT()'",
      '\tat knot/physx.physics.PxHitFlagEnum._geteANY_HIT(Native Method) ~[physics-mod-pro-v181e-fabric-1.21.9+1.21.10.jar:?]',
      '\tat knot/net.diebuddies.physics.PhysicsWorld.grabObject(PhysicsWorld.java:680) ~[physics-mod-pro-v181e-fabric-1.21.9+1.21.10.jar:?]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_lib');
    expect(e.jniSymbol).toContain('_geteANY_HIT');
    expect(e.jniMod).toBe('physics-mod-pro');
    const s = buildSolution({ id: 'unsatisfied-link-error', title: 'jni' }, e);
    expect(s.evidence).toContain("UnsatisfiedLinkError: 'int physx.physics.PxHitFlagEnum._geteANY_HIT()'");
    expect(s.fault).toContain('physics-mod-pro');
    expect(s.notes.join('')).toContain('不是 Java 版本');
  });

  it('模组 ShaderProgram 编译失败按 shader 归类并取调用帧模组', () => {
    const log = [
      'java.lang.RuntimeException: Failed to compile shader: 0',
      '\tat team.cqr.cqrepoured.client.render.shader.ShaderProgram.<init>(ShaderProgram.java:50)',
      '\tat team.cqr.cqrepoured.client.util.SphereRenderer.init(SphereRenderer.java:140) [Chocolate_Quest_Repoured-1.12.2-2.8.0B.jar:?]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shader');
    expect(e.shaderCompile).toContain('Failed to compile shader');
    expect(e.shaderMod).toBe('Chocolate_Quest_Repoured');
    const s = buildSolution({ id: 'shader-compile-failed', title: 'shader' }, e);
    expect(s.evidence).toContain('Failed to compile shader: 0');
    expect(s.evidence).toContain('ShaderProgram');
    expect(s.fault).toContain('Chocolate_Quest_Repoured');
  });

  it('tick 中类加载遇到坏 LOC 头按损坏 jar 归类并保留模组', () => {
    const log = [
      '[Server thread/ERROR]: Encountered an unexpected exception',
      'net.minecraft.ReportedException: Ticking player',
      "Caused by: java.lang.RuntimeException: Failed to load class file for 'aenyrag.endless_archipelago.core.impl.player.EASpecies'!",
      'Caused by: java.util.zip.ZipException: ZipFile invalid LOC header (bad signature)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('zip_corrupt');
    expect(e.zipBadClass).toBe('aenyrag.endless_archipelago.core.impl.player.EASpecies');
    expect(e.zipMod).toBe('aenyrag');
    const s = buildSolution({ id: 'zip-end-header', title: 'zip' }, e);
    expect(s.evidence).toContain('invalid LOC header');
    expect(s.evidence).toContain('EASpecies');
    expect(s.fault).toContain('aenyrag');
  });

  it('Exception ticking world 单独归类并带 LootModifierManager 证据', () => {
    const log = [
      'net.minecraft.ReportedException: Exception ticking world',
      'Caused by: java.lang.IllegalStateException: Can not retrieve LootModifierManager until resources have loaded once.',
      '\tat TRANSFORMER/net.minecraftforge.forge@66.1.9/net.minecraftforge.common.ForgeHooks.modifyLoot(ForgeHooks.java:761)',
      '\tat TRANSFORMER/minecraft@26.3/net.minecraft.world.level.material.WaterFluid.beforeDestroyingBlock(WaterFluid.java:73)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_world');
    expect(e.worldCause).toContain('LootModifierManager');
    expect(e.worldFluid).toBe(true);
    expect(ENTITY_LABEL.ticking_world).toBe('ticking-world');
    const s = buildSolution({ id: 'ticking-world', title: 'world' }, e);
    expect(s.evidence).toContain('LootModifierManager');
    expect(s.evidence).toContain('流水 tick');
    expect(s.fault).toContain('世界 tick');
  });

  it('只剩崩溃报告尾部时给出路径、坐标和退出码', () => {
    const log = [
      '[23:05:26] [Render thread/INFO]: Stopping worker threads',
      '-- Affected level --',
      "Details: All players: 1 total; [net/minecraft/client/network/ClientPlayerEntity['lhy'/1, l='ClientLevel', x=5.72, y=-54.00, z=5.29]]",
      'Level dimension: minecraft:overworld',
      '#@!@# Game crashed! Crash report saved to: #@!@# /storage/emulated/0/FCL/.minecraft/crash-reports/crash-2026-12-05_23.05.27-client.txt',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('crash_saved');
    expect(e.crashTail).toBe(true);
    expect(e.crashPath).toContain('crash-2026-12-05_23.05.27-client.txt');
    expect(e.crashPath.startsWith('#')).toBe(false);
    expect(e.exitCode).toBe(-1);
    const s = buildSolution({ id: 'crash-saved', title: 'crash' }, e);
    expect(s.evidence).toContain('退出码 -1');
  });

  it('日志退出码与阶段要能回查（引号 token）', () => {
    const log = [
      '[16:50:15] [main] [IMixinConfigPlugin/WARN]: Inventory Profiles Next: Doing our own dependency resolving!',
      'Compatibility level set to JAVA_17',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    const s = buildSolution({ id: 'process-exit', title: 'exit' }, e);
    expect(s.evidence).toContain('0xcfffffff');
    expect(s.evidence).toContain('"Compatibility level set to JAVA_17"');
  });

  it('Forge 1.12 普通栈帧的实体 tick 要带类名和模组', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Exception in server tick loop',
      'java.lang.NullPointerException: Cannot invoke method',
      '    at net.mx.eaddons.item.TotemOfMaliceEventHandler.onServerTick(TotemOfMaliceEventHandler.java:135)',
      '    at net.minecraftforge.fml.common.eventhandler.EventBus.post(EventBus.java:130)',
      '  Suspected Mods: Enigmatic Addons Legacy (eaddons), Forge Mod Loader (FML)',
      '  Mod List:',
      '       | LCHIJA | eaddons                             | 1.0                           | enigmatic-addons-legacy-1.1.jar                      | None',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_entity');
    expect(e.tickClass).toBe('net.mx.eaddons.item.TotemOfMaliceEventHandler');
    expect(e.tickMod).toBe('eaddons');
    expect(e.tickJar).toBe('enigmatic-addons-legacy-1.1.jar');
    const s = buildSolution({ id: 'ticking-entity', title: 'tick' }, e);
    expect(s.fault).toContain('TotemOfMaliceEventHandler');
    expect(s.evidence).toContain('enigmatic-addons-legacy-1.1.jar');
  });

  it('启动器无权执行 java 归 access_disk 并带路径与 error=13', () => {
    const log = [
      'java.io.IOException: Cannot run program "/data/user/0/com.movtery.zalithlauncher.v2/files/games/runtimes/Internal-17/bin/java": error=13, Permission denied',
      'Caused by: java.io.IOException: error=13, Permission denied',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('access_disk');
    expect(e.accessPath).toContain('Internal-17/bin/java');
    expect(e.accessErr).toContain('Permission denied');
    expect(ENTITY_LABEL.access_disk).toBe('access-disk');
    const s = buildSolution({ id: 'access-disk', title: 'disk' }, e);
    expect(s.fault).toContain('权限');
    expect(s.evidence).toContain('error=13, Permission denied');
    expect(s.evidence).toContain('Internal-17/bin/java');
  });

  it('Cleanroom 写 releases 缓存被拒时归 access_disk 并说明来源', () => {
    const log = [
      'java.nio.file.AccessDeniedException: C:\\Users\\eli',
      '    at com.cleanroommc.relauncher.CleanroomEntrypoint.writeCache(CleanroomEntrypoint.java:61)',
      '[ERROR]: Unable to save releases to cache',
      'Caused by: java.lang.SecurityException: FMLSecurityManager$ExitTrappedException',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('access_disk');
    expect(e.accessPath).toBe('C:\\Users\\eli');
    expect(e.accessErr).toContain('AccessDeniedException');
    expect(e.accessBy).toContain('releases 缓存');
    const s = buildSolution({ id: 'access-disk', title: 'disk' }, e);
    expect(s.fault).toContain('权限');
    expect(s.evidence).toContain('C:\\Users\\eli');
    expect(s.notes.join('')).toContain('ExitTrappedException');
  });

  it('Mixin 找不到接口类时取同包栈帧 jar 与兼容包并使用 accessor 页面', () => {
    const log = [
      'Caused by: org.spongepowered.asm.mixin.throwables.ClassMetadataNotFoundException: com.talhanation.recruits.compat.IWeapon',
      '\tat com.talhanation.recruits.compat.WeaponCompat.<clinit>(WeaponCompat.java:21) ~[recruits-1.20.1-1.15.1.jar:?]',
      '[09:38:19] [Render thread/ERROR]: Caught exception during event RegisterEvent dispatch for modid recruits',
      'Mod List:',
      '       | LCHIJA | recruits | 1.15.1 | recruits-1.20.1-1.15.1.jar | None',
      '       recruitswr-0.1173.jar                             |Recruits Warium               |recruitswr                    |0.1173              |COMMON_SET|Manifest: NOSIGNATURE',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.missingMetaClass).toBe('com.talhanation.recruits.compat.IWeapon');
    expect(e.mixinJar).toBe('recruits-1.20.1-1.15.1.jar');
    expect(e.compatJar).toBe('recruitswr-0.1173.jar');
    expect(e.suspectPage).toBe('mixin-accessor');
  });

  it('Iris samplers 为空时归 iris_sampler_npe 而不是普通 NPE', () => {
    const log = [
      'java.lang.NullPointerException: Cannot load from int array because "net.irisshaders.iris.gl.IrisRenderSystem.samplers" is null',
      '\tat me.cortex.voxy.client.core.rendering.IrisUtil.clearIrisSamplers0(IrisUtil.java:88)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('iris_sampler_npe');
    expect(e.irisCaller).toContain('IrisUtil.clearIrisSamplers0');
  });

  it('render type 缺 OIT 管线时归 render_type_oit 并取类型名', () => {
    const log = [
      'java.lang.IllegalStateException: Render type trimmed_armor_glint does not have OIT pipelines set up',
      '\tat net.irisshaders.iris.pipeline.IrisRenderingPipeline.<init>(IrisRenderingPipeline.java:220)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('render_type_oit');
    expect(e.renderType).toBe('trimmed_armor_glint');
  });

  it('启动目标找不到要带 RuntimeException 与目标名', () => {
    const log = [
      'java.lang.RuntimeException: Cannot find launch target forgeclient',
      '    at cpw.mods.bootstraplauncher.BootstrapLauncher.main(BootstrapLauncher.java:140)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('bad_launch_target');
    expect(e.launchTarget).toBe('forgeclient');
    const s = buildSolution({ id: 'launcher-game-not-found', title: 'target' }, e);
    expect(s.evidence).toContain('forgeclient');
    expect(s.evidence).toContain('java.lang.RuntimeException');
  });

  it('Mod X only supports Y 也要生成版本范围', () => {
    const log = [
      'Failure message: Mod modernfix only supports jei 11.8.1.1033 or above',
      '	Currently, jei is 11.6.0.1019',
      '	Mod File: /E:/mods/modernfix-forge-5.18.1+mc1.19.2.jar',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    expect(e.modId).toBe('modernfix');
    expect(e.target).toBe('jei');
    expect(e.actual).toBe('11.6.0.1019');
    const s = buildSolution({ id: 'version-mismatch', title: 'ver' }, e);
    expect(s.evidence).toContain('11.8.1.1033');
    expect(s.evidence).toContain('11.6.0.1019');
  });

  it('NeoForge 安装损坏或客户端 srg jar 缺失归 forge_patch_missing 并保留路径', () => {
    const log = [
      '[main/ERROR]: Failed to find required file F:\\MC\\.minecraft\\libraries\\net\\minecraft\\client\\26.3-1\\client-26.3-1-srg.jar',
      '[main/ERROR]: Your NeoForge installation is corrupted. Please try to reinstall NeoForge.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('forge_patch_missing');
    expect(e.patchMissingFile).toContain('client-26.3-1-srg.jar');
    const s = buildSolution({ id: 'forge-patch-missing', title: 'patch' }, e);
    expect(s.evidence).toContain('client-26.3-1-srg.jar');
  });

  it('客户端扩展重复注册归 id_conflict 并带新旧类', () => {
    const log = [
      'java.lang.IllegalStateException: Duplicate client extensions registration for create:cardboard_helmet (old: com.simibubi.create.content.equipment.armor.CardboardArmorStealthOverlay@4cf11591, new: com.simibubi.create.content.equipment.armor.CardboardArmorStealthOverlay@ad43c8d)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('id_conflict');
    expect(e.regKind).toBe('client_extensions');
    expect(e.regId).toBe('create:cardboard_helmet');
    const s = buildSolution({ id: 'id-already-registered', title: 'id' }, e);
    expect(s.fault).toContain('create:cardboard_helmet');
    expect(s.evidence).toContain('CardboardArmorStealthOverlay');
  });

  it('MixinTransformerError 里有真实 OOM 时按内存不足归类', () => {
    const log = [
      'org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      '	at org.spongepowered.asm.mixin.transformer.MixinProcessor.applyMixins(MixinProcessor.java:392)',
      'Caused by: java.lang.OutOfMemoryError: Java heap space',
      'Caused by: java.lang.OutOfMemoryError: Java heap space',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('oom');
    const s = buildSolution({ id: 'oom', title: 'oom' }, e);
    expect(s.evidence).toContain('OutOfMemoryError');
  });

  it('重复模组优先于 Failed to find system mod minecraft', () => {
    const log = [
      '[main/ERROR]: Found duplicate mods:',
      "\tMod ID: 'rubidium' from mod files: rubidium-mc1.20.1-0.7.1a.jar, embeddium-0.3.31+mc1.20.1.jar",
      '[main/ERROR]: Failed to build unique mod list after mod discovery.',
      '[main/ERROR]: Failed to find system mod: minecraft',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('duplicate_mods');
    expect(e.dupMods[0].id).toBe('rubidium');
    expect(e.dupMods[0].files).toContain('embeddium-0.3.31+mc1.20.1.jar');
    const s = buildSolution({ id: 'duplicate-mods', title: 'dup' }, e);
    expect(s.evidence).toContain('Found duplicate mods');
    expect(s.evidence).toContain('embeddium-0.3.31+mc1.20.1.jar');
  });

  it('Coremod 前置缺失（not present / too old）归 missing_dep 并引 jar', () => {
    const log = [
      '[main/ERROR]: Unable to launch',
      'java.lang.IllegalStateException: OpenModsLib not present, not yet loaded or too old (needs at least 0.7.1)',
      '\tat openblocks.OpenBlocksCorePlugin.getASMTransformerClass(OpenBlocksCorePlugin.java:15) ~[OpenBlocks-1.7.10-1.6.jar:?]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('OpenModsLib');
    expect(e.depRange).toBe('0.7.1');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'dep' }, e);
    expect(s.evidence).toContain('OpenModsLib');
    expect(s.evidence).toContain('OpenBlocks-1.7.10-1.6.jar');
  });

  it('两个模组同名 Mixin 配置时归 mixin_config_conflict 并带版本', () => {
    const log = [
      'Caused by: java.lang.RuntimeException: Non-unique Mixin config name xaerohud.mixins.json used by the mods xaerominimap and xaerominimapfair',
      '\tat net.fabricmc.loader.impl.launch.FabricMixinBootstrap.init(FabricMixinBootstrap.java:90)',
      'Mod List:',
      '\t- xaerominimap 26.6.0',
      '\t- xaerominimapfair 24.2.0',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin_config_conflict');
    expect(e.mixinConfig).toBe('xaerohud.mixins.json');
    expect(e.conflictMods).toEqual(['xaerominimap', 'xaerominimapfair']);
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.fault).toContain('同名 Mixin');
    expect(s.evidence).toContain('xaerohud.mixins.json');
    expect(s.evidence).toContain('26.6.0');
  });

  it('CreateProcess error=2 的 Java 路径缺失不被当成权限不足', () => {
    const log = [
      'java.io.IOException: Cannot run program "D:\\JAVA\\jdk-25.0.1\\bin\\javaw.exe" (in directory "D:\\profiles\\world"): CreateProcess error=2, 系统找不到指定的文件',
      '\tat com.cleanroommc.relauncher.Relauncher.<init>(Relauncher.java:48)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('java_path_missing');
    expect(e.javaPath).toContain('javaw.exe');
    expect(e.viaRelauncher).toBe(true);
    const s = buildSolution({ id: 'java-path-not-found', title: 'java' }, e);
    expect(s.fault).toContain('Java 路径不存在');
    expect(s.evidence).toContain('CreateProcess error=2');
  });

  it('模组 classTweaker 命名空间不匹配时带模组与目标 MC 版本', () => {
    const log = [
      'Caused by: net.fabricmc.loader.impl.lib.classtweaker.reader.ClassTweakerFormatException: line 1: Namespace (intermediary) does not match current runtime namespace (official)',
      'Caused by: java.lang.RuntimeException: Failed to read classTweaker file from mod sodiumdynamiclights',
      '[main/INFO]: Loading Minecraft 26.1 with Fabric Loader 0.20.1',
      'sodiumdynamiclights-fabric-1.0.3-1.21.1 | sodiumdynamiclights | 1.0.1 | FABRIC',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('classtweaker_namespace');
    expect(e.ctMod).toBe('sodiumdynamiclights');
    expect(e.ctModVersion).toBe('1.0.1');
    const s = buildSolution({ id: 'classtweakerformatexception', title: 'ct' }, e);
    expect(s.evidence).toContain('ClassTweakerFormatException');
    expect(s.evidence).toContain('26.1');
    expect(s.evidence).toContain('sodiumdynamiclights-fabric-1.0.3-1.21.1');
  });

  it('解释性结论放在注意事项，不占用步骤', () => {
    const oit = extractEntities([
      'java.lang.IllegalStateException: Render type trimmed_armor_glint does not have OIT pipelines set up',
    ].join('\n'));
    const so = buildSolution({ id: 'render-pipeline-missing', title: 'oit' }, oit);
    expect(so.steps.join(' ')).not.toContain('不是资源包或存档问题');
    expect(so.notes.join(' ')).toContain('不是资源包或存档问题');

    const vk = extractEntities('[Render thread/ERROR]: Device missing capabilities\nmissing: [VK_KHR_fragment_shading_rate]');
    const sv = buildSolution({ id: 'vulkan', title: 'vk' }, vk);
    expect(sv.steps.join(' ')).not.toContain('移除模组通常无效');
    expect(sv.notes.join(' ')).toContain('移除模组通常无效');
  });

  it('Minecraft 版本比模组要求新时提示降级，而不是升级', () => {
    const log = [
      '[main/ERROR]: Failure message: Mod xiaoxiang_cultivation requires minecraft 1.20.1 or above, and below 1.21,',
      '\tCurrently, minecraft is 26.4',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, e);
    expect(s.fault).toContain('minecraft');
    expect(s.steps.join(' ')).toContain('降级');
    expect(s.steps.join(' ')).not.toContain('升级到满足');
    expect(s.notes.join(' ')).toContain('版本号');
  });

  it('Minecraft 版本低于模组要求时提示升级', () => {
    const log = [
      '[main/ERROR]: Failure message: Mod xiaoxiang_cultivation requires minecraft 1.20.1 or above, and below 1.21,',
      '\tCurrently, minecraft is 1.19.2',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, e);
    expect(s.steps.join(' ')).toContain('升级');
    expect(s.steps.join(' ')).not.toContain('降级');
  });

  it('FerriteCore/Radium 冲突要标明是模组问题并带版本', () => {
    const log = [
      'CrashNeighborTable.crashOnAccess: Radium accessed block state neighbor table directly',
      'ferritecore-fabric-6.0.0.jar | ferritecore | 6.0.0 | FABRIC',
      'radium-fabric-0.11.0.jar | radium | 0.11.0 | FABRIC',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ferrite_radium');
    expect(e.ferriteVer).toBe('6.0.0');
    expect(e.radiumVer).toBe('0.11.0');
    const s = buildSolution({ id: 'runtimeexception', title: 'x' }, e);
    expect(s.fault).toContain('模组兼容');
    expect(s.evidence).toContain('CrashNeighborTable');
    expect(s.evidence).toContain('6.0.0');
    expect(s.notes.join(' ')).toContain('属于模组问题');
  });

  it('兜底证据也要带日志原文，而不是只说某类失败', () => {
    const sh = extractEntities('[Render thread/ERROR]: GLSL compile failed in terrain shader');
    expect(sh.type).toBe('shader');
    const ss = buildSolution({ id: 'shader', title: 'shader' }, sh);
    expect(ss.evidence).toContain('GLSL compile failed in terrain shader');

    const cn = extractEntities('java.lang.RuntimeException: Chunk NBT Read Error: Corrupted NBT at chunk 3,4');
    expect(cn.type).toBe('chunk_nbt');
    const sc = buildSolution({ id: 'chunk-nbt', title: 'nbt' }, cn);
    expect(sc.evidence).toContain('Chunk NBT Read Error');

    const mm = extractEntities(['Mismatched mod list', 'Client: create 0.5.1', 'Server: create 0.5.0'].join('\n'));
    expect(mm.type).toBe('mismatched_mods');
    const sm = buildSolution({ id: 'mismatched', title: 'mm' }, mm);
    expect(sm.evidence).toContain('Client: create 0.5.1');
  });

  it('加密 zip 条目要引 ZipError 而不是笼统的 ZipException', () => {
    const log = [
      'java.util.zip.ZipError: invalid CEN header (encrypted entry)',
      '\tat com.tungsten.fclcore.util.io.CompressingUtils.createZipFileSystem(CompressingUtils.java:259)',
      '\tat com.tungsten.fcl.game.ModpackHelper.readModpackManifest(ModpackHelper.java:120)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('zip_corrupt');
    expect(e.zipEncrypted).toBe(true);
    const s = buildSolution({ id: 'zip-end-header', title: 'zip' }, e);
    expect(s.fault).toContain('加密');
    expect(s.evidence).toContain('java.util.zip.ZipError: invalid CEN header (encrypted entry)');
  });
});

describe('浏览器兼容', () => {
  it('errorSearch 模块不能引用浏览器里不存在的 process', () => {
    const dir = 'src/components/errorSearch';
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.js') || f.endsWith('.test.js')) continue;
      const src = readFileSync(`${dir}/${f}`, 'utf8');
      expect(src, f).not.toMatch(/\bprocess\.(?:env|argv|platform|version|exit|stdout|stderr)\b/);
    }
  });

  it('InvalidAccessorException 抽出具体字段与目标类', () => {
    const log = [
      '[19:42:13] [Render thread/FATAL]: Mixin apply failed gfbs_main.mixins.json:PlBufferSourceAccessor -> net.minecraft.client.renderer.MultiBufferSource$BufferSource: org.spongepowered.asm.mixin.gen.throwables.InvalidAccessorException No candidates were found matching f_109906_:Ljava/util/Optional; in net/minecraft/client/renderer/MultiBufferSource$BufferSource for gfbs_main.mixins.json:PlBufferSourceAccessor->@Accessor[FIELD_GETTER]::gfbs$lastState()Ljava/util/Optional;',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.accessorField).toBe('f_109906_');
    expect(e.accessorTarget).toContain('MultiBufferSource$BufferSource');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'm' }, e);
    expect(s.fault).toContain('f_109906_');
    expect(s.evidence).toContain('No candidates were found matching');
  });

  it('InvalidAccessorException 的 @Invoker 按方法描述并保留失败 Mod', () => {
    const log = [
      'Mixin apply for mod foo-bridge failed foo.mixins.json:BarInvoker from mod foo-bridge -> com.example.Bar: org.spongepowered.asm.mixin.gen.throwables.InvalidAccessorException No candidates were found matching beginRequest(Lnet/minecraft/server/Server;Z) in com/example/Bar for foo.mixins.json:BarInvoker from mod foo-bridge->@Invoker[METHOD_PROXY]::foo$beginRequest(Lnet/minecraft/server/Server;Z)Z',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.accessorField).toBe('beginRequest');
    expect(e.accessorKind).toBe('METHOD_PROXY');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'm' }, e);
    expect(s.fault).toContain('@Invoker');
    expect(s.fault).toContain('foo-bridge');
  });

  it('ConfigSpecWrapper 的配置加载异常也带文件与 modid', () => {
    const log = [
      'java.lang.ExceptionInInitializerError: null',
      'Caused by: net.mehvahdjukaar.moonlight.api.platform.configs.forge.ConfigSpecWrapper$ConfigLoadingException: Failed loading config file dummmmmmy-common.toml of type COMMON for modid dummmmmmy. Try deleting it',
      'Caused by: com.electronwill.nightconfig.core.io.ParsingException: Not enough data available',
    ].join('\\n');
    const e = extractEntities(log);
    expect(e.type).toBe('config_parse');
    expect(e.configFile).toBe('dummmmmmy-common.toml');
    expect(e.configMod).toBe('dummmmmmy');
    const s = buildSolution({ id: 'config-parse', title: 'c' }, e);
    expect(s.fault).toContain('dummmmmmy-common.toml');
    expect(s.notes.join(' ')).toContain('TOML');
  });

  it('Fabric 重映射缺 jar 文件系统单列，不落通用兜底', () => {
    const log = [
      '[INFO] [FabricLoader/GameProvider]: Loading Minecraft 1.21.1 with Fabric Loader 0.16.9',
      'java.lang.reflect.InvocationTargetException',
      'Caused by: java.nio.file.ProviderNotFoundException: Provider "jar" not found',
      '\tat net.fabricmc.loader.impl.lib.tinyremapper.FileSystemReference.open(FileSystemReference.java:71)',
    ].join('\\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_remap_fs');
    expect(e.fsMcVersion).toBe('1.21.1');
    const s = buildSolution({ id: 'fabric-loader-not-initialized', title: 'f' }, e);
    expect(s.fault).toContain('jar');
    expect(s.evidence).toContain('ProviderNotFoundException');
    expect(s.steps.join(' ')).toContain('remappedJars');
  });

  it('no main manifest attribute 指出被当成主 jar 的模组文件', () => {
    const log = [
      'OpenJDK exited with code : 1',
      'no main manifest attribute, in /storage/emulated/0/1/Jenny-Mod-Forge-1.12.2-v1.8.0.jar',
    ].join('\\n');
    const e = extractEntities(log);
    expect(e.type).toBe('bad_main_class');
    expect(e.mainJarName).toBe('Jenny-Mod-Forge-1.12.2-v1.8.0.jar');
    const s = buildSolution({ id: 'launcher-game-not-found', title: 'g' }, e);
    expect(s.fault).toContain('Jenny-Mod-Forge');
    expect(s.steps.join(' ')).toContain('mods');
  });

  it('Failed to create fence object 按渲染后端处理并带 ANGLE 线索', () => {
    const log = [
      '[ANGLE] Vulkan error -4 at ../../src/libANGLE/renderer/vulkan/CommandQueue.cpp:733',
      '[Render thread/ERROR]: Unreported exception thrown!',
      'java.lang.RuntimeException: Failed to create fence object',
      '\tat net.minecraft.client.MinecraftClient.handler$boe000$sodium$postRender(MinecraftClient.java:7178)',
    ].join('\\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fence_object');
    expect(e.fenceMod).toBe('sodium');
    const s = buildSolution({ id: 'gl-framebuffer-unsupported', title: 'f' }, e);
    expect(s.fault).toContain('fence');
    expect(s.evidence).toContain('ANGLE');
    expect(s.steps[0]).toContain('渲染器');
  });

  it('dlopen 命名空间拦截不被后面的 ticking entity 吞掉', () => {
    const log = [
      'java.lang.UnsatisfiedLinkError: /storage/emulated/0/FCL/.minecraft/versions/x/.sable/natives/sable_rapier_aarch64_linux.so: dlopen failed: library "x/sable_rapier_aarch64_linux.so" needed or dlopened by "libjvm.so" is not accessible for the namespace "clns-9"',
      'java.lang.ExceptionInInitializerError: null',
      'java.lang.RuntimeException: Ticking entity',
      '\tat TRANSFORMER/sable@1.2.0/com.sable.Sable.tick(Sable.java:10)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_lib');
    expect(e.dlopenNamespace).toBe(true);
    expect(e.libMod).toBe('sable');
    const s = buildSolution({ id: 'unsatisfied-link-error', title: 'u' }, e);
    expect(s.fault).toContain('Android 链接器');
  });

  it('Improperly specified VM option 按参数格式不对处理', () => {
    const log = [
      'Env: JAVA_HOME=/data/user/0/com.tungsten.fcl/app_runtime/java/jre17',
      'Java argument: -XX:UseSVE=0',
      '',
      "Improperly specified VM option 'UseSVE=0",
      "'",
      'Error: Could not create the Java Virtual Machine.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_option_invalid');
    expect(e.jvmOption).toBe('UseSVE=0');
    expect(e.jvmOptionMalformed).toBe(true);
    expect(e.javaVersion).toBe('17');
    const s = buildSolution({ id: 'jvm-option-invalid', title: 'j' }, e);
    expect(s.fault).toContain('格式不对');
    expect(s.evidence).toContain('Improperly specified VM option');
    expect(s.evidence).toContain('当前 Java 是 17');
    // 不能说成换行/空格问题，也不能只给 -Xmx 建议
    expect(s.evidence).not.toContain('换行');
    expect(s.steps.join(' ')).not.toContain('-Xmx');
    expect(s.steps.join(' ')).toContain('UseSVE=0');
  });

  it('参数名乱码时只说参数非法，不把整行当参数名', () => {
    const log = [
      "Unrecognized VM option 'UseSV、、、、、E、=0471、、74！、、…、、、",
      'Error: Could not create the Java Virtual Machine.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_option_invalid');
    expect(e.jvmOptionGarbled).toBe(true);
    expect(e.jvmOptionRaw).toBe('UseSV');
    const s = buildSolution({ id: 'jvm-option-invalid', title: 'j' }, e);
    expect(s.fault).toContain('已损坏');
    expect(s.evidence.length).toBeLessThan(200);
  });

  it('Forge 自身配置项为 null 时归加载器配置读取失败', () => {
    const log = [
      '[main/WARN]: Error loading class: net/caffeinemc/mods/sodium/client/render/chunk/compile/pipeline/DefaultFluidRenderer (java.lang.ClassNotFoundException: net.caffeinemc.mods.sodium.client.render.chunk.compile.pipeline.DefaultFluidRenderer)',
      'Description: Initializing game',
      'java.lang.RuntimeException: java.util.concurrent.ExecutionException: java.lang.NullPointerException: Cannot invoke "java.lang.Boolean.booleanValue()" because the return value of "net.minecraftforge.fml.loading.FMLConfig$ConfigValue.getConfigValue(com.electronwill.nightconfig.core.file.CommentedFileConfig)" is null',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('loader_config_null');
    const s = buildSolution({ id: 'illegal-state-config-not-loaded', title: 'c' }, e);
    expect(s.fault).toContain('加载器自身配置');
    expect(s.steps.join(' ')).toContain('forge-common.toml');
    expect(s.notes.join(' ')).toContain('警告');
  });

  it('session_lock 证据按实际栈帧描述', () => {
    const log = [
      'java.lang.IllegalStateException: Lock is no longer valid',
      '\tat knot//net.minecraft.world.level.storage.LevelStorage$Session.checkValid(LevelStorage.java:415)',
      '\tat knot//net.minecraft.world.level.storage.LevelStorage$Session.createBackup(LevelStorage.java:546)',
      '\tat knot//net.minecraft.client.gui.screen.world.EditWorldScreen.backupLevel(EditWorldScreen.java:197)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('session_lock');
    expect(getFact(e, 'sessionLockBackup', false)).toBe(true);
    const s = buildSolution({ id: 'ioexception', title: 'i' }, e);
    expect(s.evidence).toContain('LevelStorage$Session.createBackup');
    expect(s.evidence).not.toContain('LevelStorageAccess');
  });

  it('崩溃报告里的 SDL Platform: Android 不算 SDLPlatform 缺失', () => {
    const log = [
      'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
      '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:52)',
      '\tSDL Platform: Android',
      '\tFML: 67.0.2',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('old_fcl_cacio');
    expect(e.cacioCascade).toBeUndefined();
    const s = buildSolution({ id: 'launcher-launch-failed', title: 'l' }, e);
    expect(s.evidence).not.toContain('SDLPlatform');
  });
});

describe('日志建议的边界情况', () => {
  it('类初始化失败时追查更早的异常', () => {
    const e = extractEntities('java.lang.NoClassDefFoundError: Could not initialize class com.example.Foo');
    const s = buildSolution({ id: 'noclassdeffounderror', title: '类初始化' }, e);
    expect(e.type).toBe('class_init');
    expect(e.initClass).toBe('com.example.Foo');
    expect(s.steps[0]).toContain('ExceptionInInitializerError');
  });

  it('缺类错误保留实际异常名称', () => {
    const e = extractEntities('java.lang.NoClassDefFoundError: com/example/Foo');
    const s = buildSolution({ id: 'classnotfoundexception', title: '缺类' }, e);
    expect(e.type).toBe('missing_class');
    expect(s.evidence).toContain('NoClassDefFoundError');
  });

  it('后续出现明确前置缺失时优先采用加载器提示', () => {
    const e = extractEntities([
      'Caused by: java.lang.ClassNotFoundException: com.example.library.Widget',
      "Mod 'Example' (example) requires any version of library, which is missing!",
    ].join('\n'));
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('library');
  });

  it('只有类缺失时先确认来源', () => {
    const e = extractEntities('Caused by: java.lang.ClassNotFoundException: com.example.library.Widget');
    const s = buildSolution({ id: 'classnotfoundexception', title: '类缺失' }, e);
    expect(e.type).toBe('missing_class');
    expect(s.steps[0]).toContain('调用');
    expect(s.steps.join('\n')).not.toContain('先把前置补齐');
  });

  it('Krypton 的 libng_gl4es 崩溃不会指向 Holy-GL4ES', () => {
    const e = extractEntities([
      'Renderer: Krypton Wrapper',
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# SIGSEGV (0xb) at pc=0x1234',
      '# Problematic frame:',
      '# C  [libng_gl4es.so+0x1234]',
    ].join('\n'));
    expect(e.type).toBe('native_crash');
    expect(e.suspectPage).not.toBe('holy-gl4es-native-crash');
  });

  it('Vulkan 本地库缺失时给出驱动检查建议', () => {
    const e = extractEntities("java.lang.UnsatisfiedLinkError: Failed to locate library: vulkan-1.dll");
    const s = buildSolution({ id: 'native-lib', title: '本地库' }, e);
    expect(e.libName).toBe('vulkan-1.dll');
    expect(s.steps.join('\n')).toContain('Vulkan');
    expect(s.steps.join('\n')).toContain('避免从不明来源下载动态库或复制到系统目录');
  });

  it('版本上限不满足时不将问题描述为版本过低', () => {
    const s = buildSolution({ id: 'fabric-incompatible', title: '版本' }, {
      type: 'dep_version', modId: 'example', depId: 'library', target: 'library',
      depRange: '[1.0,2.0)', actual: '3.0',
    });
    expect(s.fault).toContain('不符合要求');
    expect(s.steps.join('\n')).toContain('1.0');
  });

  it('崩溃前的资源包元数据报错不会覆盖着色器链接异常', () => {
    const e = extractEntities([
      "Reference map 'example.mixins.refmap.json' could not be read",
      "Couldn't load example pack metadata: com.google.gson.stream.MalformedJsonException: Expected name at line 4 column 24 path $.pack.pack_format",
      'Caused by: java.lang.IllegalStateException: Link error: Error: shader version mismatch',
      'Game crashed! Crash report saved to crash-reports/crash.txt',
    ].join('\n'));
    expect(e.type).toBe('shader');
    expect(e.shaderLink).toContain('shader version mismatch');
    expect(e.configFile).toBeUndefined();
  });

  it('资源包元数据错误不指向无关的配置文件', () => {
    const e = extractEntities([
      "Reference map 'example.mixins.refmap.json' could not be read",
      "Couldn't load example pack metadata: com.google.gson.stream.MalformedJsonException: Expected name at line 4 column 24 path $.pack.pack_format",
    ].join('\n'));
    expect(e.type).toBe('config_parse');
    expect(e.configKind).toBe('resourcepack');
    expect(e.configFile).toBe('example');
    const s = buildSolution({ id: 'configfiletypehandler-configloadingexception', title: '配置' }, e);
    expect(s.steps[0]).toContain('example');
    expect(s.steps[0]).toContain('若可单独停用');
    expect(s.steps.join('\n')).not.toContain('删除');
  });

  it('按 class file 版本说明 ASM 无法读取的 Java 版本', () => {
    const e = extractEntities('Unsupported class file major version 61\nat org.objectweb.asm.ClassReader.<init>(ClassReader.java:196)\nfabric-loader/0.9.3');
    const s = buildSolution({ id: 'fabric-loader-too-old', title: 'loader' }, e);
    expect(e.type).toBe('loader_too_old');
    expect(s.evidence).toContain('Java 17');
    expect(s.evidence).not.toContain('Java 25');
  });

  it('用模组 ID 合并重复的游戏版本要求', () => {
    const s = buildSolution({ id: 'fabric-incompatible', title: 'fabric' }, {
      type: 'fabric_version_mismatch',
      actualMc: '26.1.2',
      badMods: [
        { id: 'combine', name: 'Combine 26.3 implementation 0.0.1', range: '[26.3,26.4)', actual: '26.1.2' },
        { id: 'combine', name: 'Combine 26.4 implementation 0.0.1', range: '[26.3,26.4)', actual: '26.1.2' },
        { id: 'combine-26-4', name: 'Combine 26.4 implementation', range: '[26.4,26.5)', actual: '26.1.2' },
      ],
    });
    expect(s.steps[0]).toContain('Combine');
    expect(s.steps[0].match(/Combine/g)).toHaveLength(1);
    expect(s.steps.join('\n')).not.toContain('implementation');
    expect(s.evidence).toContain('26.3');
  });

  it('通配符依赖不显示为版本号', () => {
    const s = buildSolution({ id: 'mod-dependency-missing', title: '依赖' }, {
      type: 'missing_dep', modId: 'example', depId: 'library', depRange: '*',
    });
    expect(s.steps[0]).toContain('library');
    expect(s.steps.join('\n')).not.toContain('*');
    expect(s.steps[0]).toContain('Minecraft');
  });
});

describe('logshare 抽样暴露的根因误分类', () => {
  it('模型 JSON 的旋转字段错误给模型资源建议，不误指 TOML', () => {
    const e = extractEntities([
      '[Worker-Main/ERROR] [ModelManager]: Failed to load model artifacts:models/item/aqua_dashers_3d.json',
      'com.google.gson.JsonParseException: Invalid rotation -12.5 found, only -45/-22.5/0/22.5/45 allowed',
      '\tat net.minecraft.client.renderer.block.model.BlockElement$Deserializer.getAngle(BlockElement.java:115)',
    ].join('\n'));
    expect(e.type).toBe('model_parse');
    expect(e.modelResource).toBe('artifacts:models/item/aqua_dashers_3d.json');
    const s = buildSolution({ id: 'modelblockdefinition-missingvariantexception', title: 'model' }, e);
    expect(s.fault).toContain('artifacts:models/item/aqua_dashers_3d.json');
    expect(s.steps.join('\n')).toContain('资源包');
    expect(s.steps.join('\n')).not.toContain('config/fml.toml');
  });

  it('缓存回退公告失败不压过 Create 传送带空指针', () => {
    const e = extractEntities([
      '[ForkJoinPool.commonPool-worker-3/WARN] [adorablehamsterpets/]: [Announcements] Exception while fetching manifest: java.util.concurrent.CompletionException: java.net.ConnectException. Using cached version or offline fallback.',
      'Description: Unexpected error',
      'java.lang.NullPointerException: Cannot invoke "com.simibubi.create.content.kinetics.belt.transport.BeltInventory.getTransportedItems()" because the return value of "com.simibubi.create.content.kinetics.belt.BeltBlockEntity.getInventory()" is null',
      '\tat com.simibubi.create.content.kinetics.belt.transport.BeltInventory.getTransportedItems(BeltInventory.java:1)',
      '[Render thread/DEBUG] Mixing kinetics.BeltInventoryMixin from fluidlogistics.mixins.json into com.simibubi.create.content.kinetics.belt.transport.BeltInventory',
    ].join('\n'));
    expect(e.type).toBe('create_belt_npe');
    expect(e.createBeltAddon).toBe('fluidlogistics');
    const s = buildSolution({ id: 'null-pointer-exception', title: 'NPE' }, e);
    expect(s.fault).toContain('Create 传送带');
    expect(s.steps.join('\n')).toContain('fluidlogistics');
  });

  it('SDL 初始化时忽略读取 sysfs 的可选权限警告', () => {
    const e = extractEntities([
      '[main/WARN]: Failed retrieving info for group processor',
      'java.nio.file.AccessDeniedException: /sys/devices/system/cpu/core_ctl/cluster2/max_cpus',
      '[main/WARN]: Failed to get system info for SDL Platform',
      'java.lang.NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform',
      'Description: Loading library SDL',
      'Caused by: java.lang.ClassNotFoundException: org.lwjgl.sdl.SDL',
    ].join('\n'));
    expect(e.type).toBe('old_lwjgl_sdl');
    const s = buildSolution({ id: 'no-class-def-sdl-lwjgl', title: 'SDL' }, e);
    expect(s.steps.join('\n')).toContain('更新 FCL');
  });

  it('FCL Core 下载页空指针归到启动器内部错误', () => {
    const e = extractEntities([
      'java.lang.NullPointerException: RemoteModRepository is null',
      '\tat com.tungsten.fcl.ui.download.common.RemoteModInfoPage.<init>(RemoteModInfoPage.java:106)',
    ].join('\n'));
    expect(e.type).toBe('fcl_internal_crash');
    const s = buildSolution({ id: 'fcl-launcher-crash', title: 'FCL' }, e);
    expect(s.fault).toContain('FCL 启动器内部');
    expect(s.steps.join('\n')).toContain('完整堆栈');
    expect(s.steps.join('\n')).not.toContain('launcher_log');
  });
});

describe('第二批抽样的通用回归', () => {
  it('加载器启动入口类缺失时按加载器安装损坏处理', () => {
    for (const [loader, missingClass] of [
      ['Forge', 'cpw.mods.bootstraplauncher.BootstrapLauncher'],
      ['Fabric', 'net.fabricmc.loader.impl.launch.knot.KnotClient'],
    ]) {
      const e = extractEntities(`java.lang.ClassNotFoundException: ${missingClass}`);
      expect(e.type).toBe('loader_class_missing');
      expect(e.loaderName).toBe(loader);
      expect(ENTITY_LABEL[e.type]).toBe('loader-entry-class-missing');
      const s = buildSolution({ id: 'loader-entry-class-missing', title: 'loader' }, e);
      expect(s.fault).toContain(loader);
      expect(s.evidence).toContain(missingClass);
      expect(s.steps.join('\n')).not.toContain('安装缺失前置');
    }
  });

  it('Java 依赖目标显示为 Java，不使用 JVM 实现名称', () => {
    const e = extractEntities(" - 模组 'Fabric API' (fabric-api) 0.181 需要 'OpenJDK 64-Bit Server VM' (java) 的 21 及以上版本，但已经安装了的版本 8 不对！");
    expect(e.type).toBe('env_version_mismatch');
    expect(e.reqs[0].target).toBe('Java');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'Java' }, e);
    expect(s.evidence).toContain('需要 Java');
    expect(s.evidence).not.toContain('OpenJDK 64-Bit Server VM');
  });

  it('JDK 内部 native 方法缺失时不误报成模组本地库', () => {
    const e = extractEntities([
      'Error occurred during initialization of boot layer',
      "java.lang.UnsatisfiedLinkError: 'void sun.nio.fs.WindowsNativeDispatcher.initIDs()'",
      '# Process exited with status: exit code: 1',
    ].join('\n'));
    expect(e.type).toBe('jvm_broken');
    expect(e.javaNativeMismatch).toBe(true);
    expect(e.javaNativeClass).toBe('sun.nio.fs.WindowsNativeDispatcher');
    const s = buildSolution({ id: 'java-runtime-broken', title: 'Java' }, e);
    expect(s.fault).toContain('Java 运行时');
    expect(s.evidence).toContain('WindowsNativeDispatcher.initIDs');
    expect(s.steps.join('\n')).toContain('native 库混用');
  });

  it('认证服务返回错误 JSON 时仍以随后真正的非法资源 ID 为根因', () => {
    const log = [
      'com.mojang.authlib.exceptions.MinecraftClientException: Failed to read value Bad Gateway',
      'Caused by: javax.net.ssl.SSLHandshakeException: Remote host terminated the handshake',
      'Caused by: com.google.gson.JsonSyntaxException: java.lang.IllegalStateException: Expected BEGIN_OBJECT but was STRING at line 1 column 1 path $',
      "RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'wings'!",
      'Caused by: net.minecraft.util.InvalidIdentifierException: Non [a-z0-9/._-] character in path of location: minecraft:wings:control_flying',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('invalid_rl');
    expect(e.rlException).toBe('InvalidIdentifierException');
    expect(e.rl).toBe('minecraft:wings:control_flying');
    expect(e.rlMod).toBe('wings');
    const s = buildSolution({ id: 'resource-location-invalid-char', title: 'identifier' }, e);
    expect(s.evidence).toContain('minecraft:wings:control_flying');
    expect(s.steps[0]).toContain('wings');
    expect(s.steps.join('\n')).not.toContain('JSON 来源');
  });

  it('并发修改异常按堆栈中明确的模组调用帧生成解决方案', () => {
    const e = extractEntities([
      'java.util.concurrent.ConcurrentModificationException: null',
      'at MC-BOOTSTRAP/com.google.common@31.1-jre/com.google.common.collect.HashBiMap$Itr.hasNext(HashBiMap.java:443)',
      'at TRANSFORMER/create@6.0.8/com.simibubi.create.foundation.data.RuntimeDataGenerator.insertIntoPack(RuntimeDataGenerator.java:54)',
      'at TRANSFORMER/create@6.0.8/com.simibubi.create.foundation.events.CommonEvents.addPackFinders(CommonEvents.java:217)',
    ].join('\n'));
    expect(e.type).toBe('concurrent_mod');
    expect(e.concurrentMod).toBe('create');
    expect(e.concurrentVersion).toBe('6.0.8');
    expect(e.concurrentMethod).toBe('insertIntoPack');
    const s = buildSolution({ id: 'concurrentmodificationexception', title: 'concurrent' }, e);
    expect(s.fault).toContain('create');
    expect(s.evidence).toContain('RuntimeDataGenerator.insertIntoPack');
    expect(s.steps.join('\n')).toContain('create');
    expect(s.steps.join('\n')).not.toContain('声音、实体优化');
  });

  it('FCL 的 0xffffffff 保存退出不生成无栈崩溃方案', () => {
    const e = extractEntities([
      '[Render thread/INFO]: Sound engine started',
      '[Server thread/INFO]: Saving and pausing game...',
      '[Server thread/INFO]: Saving chunks for level',
      '[Server thread/INFO]: Stopping server',
      '# Process exited with status: exit code: 0xffffffff',
    ].join('\n'));
    expect(e.type).not.toBe('process_exit');
  });
});

describe('第 1 轮随机抽样回归（渲染 Mixin NPE / 非致命模型 JSON / 原生 OOM）', () => {
  it('渲染线程 Mixin 注入帧 NPE 按日志抽出的模组和版本给方案', () => {
    const log = [
      '[12:39:08] [Render thread/ERROR]: Failed to handle packet ClientboundLevelChunkWithLightPacket',
      'java.lang.NullPointerException: Cannot invoke "it.unimi.dsi.fastutil.longs.LongOpenHashSet.isEmpty()" because "this.sampleboost$deferred" is null',
      '\tat knot//net.caffeinemc.mods.sodium.client.render.chunk.RenderSectionManager.handler$fdn000$sampleboost$onScheduleRebuild(RenderSectionManager.java:2674)',
      '\tat knot//net.minecraft.client.Minecraft.runTick(Minecraft.java:1280)',
      '[12:39:09] [Render thread/ERROR]: Reported exception thrown!',
      'net.minecraft.ReportedException: Render Frame',
      ' - sampleboost 1.2.3-26.3',
      ' - sodium 0.9.3-alpha.1+mc26.3',
      '[12:38:31] [Worker-ResourceReload-18/ERROR]: Failed to load model minecraft:models/item/item_rpo/enchanted_shield_thick_dynamic.json',
      'com.google.gson.JsonSyntaxException: com.google.gson.stream.MalformedJsonException: Use JsonReader.setStrictness(Strictness.LENIENT) to accept malformed JSON at line 51 column 20 path $.display.firstperson_righthand.rotation[1]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('render_mixin_npe');
    expect(e.suspectPage).toBe('npe-render');
    expect(e.renderMixinMod).toBe('sampleboost');
    expect(e.renderHostMod).toBe('sodium');
    expect(e.renderHostClass).toContain('RenderSectionManager');
    const s = buildSolution({ id: 'npe-render', title: 'npe-render' }, e);
    expect(s.fault).toContain('sampleboost');
    expect(s.fault).toContain('sodium');
    expect(s.evidence).toContain('handler$fdn000$sampleboost$onScheduleRebuild');
    expect(s.evidence).toContain('sampleboost 1.2.3-26.3');
    expect(s.evidence).toContain('sodium 0.9.3-alpha.1+mc26.3');
    expect(s.steps[0]).toContain('sampleboost');
    expect(s.notes.join('')).toContain('MalformedJsonException');
  });

  it('非渲染栈里的 Mixin handler NPE 不当作渲染注入问题', () => {
    const e = extractEntities([
      'Description: Unexpected error',
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.client.player.LocalPlayer.m_6117_()" because "this.f_91074_" is null',
      '\tat net.minecraft.client.Minecraft.m_91279_(Minecraft.java:1957)',
      '\tat TRANSFORMER/mcef@2.1.6-1.20.1/org.cef.CefApp.startup(CefApp.java:449)',
    ].join('\n'));
    expect(e.type).not.toBe('render_mixin_npe');
  });

  it('hs_err 的原生 OOM 优先于同时出现的配置 JSON 警告', () => {
    const log = [
      '# There is insufficient memory for the Java Runtime Environment to continue.',
      '# Native memory allocation (mmap) failed to map 1904214016 bytes for G1 virtual space',
      '#  Out of Memory Error (os_windows.cpp:3548)',
      'Command Line: java -Xmx8000M -XX:+UseG1GC',
      'Memory: 4k page, system-wide physical 8025M (833M free)',
      '[12:15:06] [Render thread/INFO]: [dev.latvian.mods.kubejs.client.GeneratedClientResourcePack:generate:129]: com.google.gson.JsonSyntaxException: com.google.gson.stream.MalformedJsonException: Expected name at line 3 column 3 path $.cwtips.tips.tip1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_oom');
    expect(e.totalMB).toBe(8025);
    expect(e.xmxMB).toBe(8000);
    expect(e.oomOverAlloc).toBe(true);
    const s = buildSolution({ id: 'out-of-memory-native', title: 'oom' }, e);
    expect(s.fault).toContain('8025M');
    expect(s.steps[0]).toMatch(/从 \d+M 调小/);
    expect(s.steps[0]).toContain('8000M');
  });
});

describe('第 2 轮同类日志回归（显卡驱动崩溃 / JIT 帧 / 注册事件 / 加载顺序 / 更新检查噪声）', () => {
  it('hs_err 的 JIT 编译帧崩溃点名类并给模组更新建议', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  EXCEPTION_ACCESS_VIOLATION (0xc0000005) at pc=0x00000218e72b2553, pid=7808',
      '# Problematic frame:',
      '# J 78924 c2 somepkg.client.state.Machine.tick(Lnet/minecraft/class_310;)V (902 bytes) @ 0x00000218e72b2553',
      '#',
      'java.net.ConnectException: Connection timed out: connect',
      '[12:00:00] [ForkJoinPool-1-worker-1/WARN]: [Iris Update Check] Failed to get update info!',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.jitFrame).toBe(true);
    expect(e.jitClass).toContain('somepkg.client.state.Machine');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.fault).toContain('somepkg.client.state.Machine');
    expect(s.steps.join('\n')).toContain('somepkg');
    expect(s.steps.join('\n')).not.toContain('TieredStopAtLevel=1');
    expect(s.steps.join('\n')).toContain('JIT');
  });

  it('hs_err 的小写 j 帧（JVM 启动期 registerNatives）仍按 Java 帧崩溃处理', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGILL',
      '# Problematic frame:',
      '# j  java.lang.System.registerNatives()V+0 java.base',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.jitFrame).toBeFalsy();
  });

  it('显卡驱动 DLL 的原生崩溃给出驱动更新方案', () => {
    for (const [dll, vendor] of [['igxelpicd64.dll', 'Intel'], ['atio6axx.dll', 'AMD'], ['nvoglv64.dll', 'NVIDIA']]) {
      const log = [
        '# A fatal error has been detected by the Java Runtime Environment:',
        '#  EXCEPTION_ACCESS_VIOLATION (0xc0000005) at pc=0x00007ff932133247',
        '# Problematic frame:',
        `# C  [${dll}+0x283247]`,
      ].join('\n');
      const e = extractEntities(log);
      expect(e.type).toBe('native_crash');
      const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
      expect(s.fault).toContain(dll);
      expect(s.evidence).toContain(vendor);
      expect(s.steps[0]).toContain('驱动');
    }
  });

  it('注册事件里的 unbound value 按注册表对象缺失处理并点名引用模组', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Mod loading failures have occurred; consult the issue messages for more details',
      'Mod loading issue for: sampleaddon',
      'Mod file: /x/mods/sampleaddon-0.0.2.jar',
      'java.lang.NullPointerException: Trying to access unbound value: ResourceKey[minecraft:item / corelib:empty_bottle]',
      '\tat TRANSFORMER/neoforge@21.1.268/net.neoforged.neoforge.registries.DeferredHolder.value(DeferredHolder.java:103)',
      '\tat TRANSFORMER/sampleaddon@1.0.0/com.example.orchard.register.ItemRegister.lambda$static$36(ItemRegister.java:163)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('registry_object_missing');
    expect(e.regObject).toBe('corelib:empty_bottle');
    const s = buildSolution({ id: 'npe-registry-object-missing', title: 'reg' }, e);
    expect(s.evidence).toContain('sampleaddon');
    expect(s.evidence).toContain('corelib:empty_bottle');
    expect(s.steps[0]).toContain('corelib');
  });

  it('target ... was loaded too early 按模组加载顺序冲突处理，不按缺前置', () => {
    const log = [
      '[16:14:15] [main/ERROR]: Critical problem: samplemix.mixins.json:main.LootrMixin from mod samplemix target some.mods.lootr.Lootr was loaded too early.',
      '---- Minecraft Crash Report ----',
      'Description: Mod loading failures have occurred',
      'java.lang.NullPointerException: Trying to access unbound value: ResourceKey[minecraft:item / otherlib:thing]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin_early_load');
    expect(e.modId).toBe('samplemix');
    expect(e.targetClass).toBe('some.mods.lootr.Lootr');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.fault).toContain('samplemix');
    expect(s.fault).toContain('Lootr');
    expect(s.evidence).toContain('was loaded too early');
    expect(s.steps[0]).toContain('samplemix');
  });

  it('加载器更新检查失败（Failed to process update information）不判成网络启动失败', () => {
    const log = [
      '[16:16:04] [NeoForge Version Check/WARN]: Failed to process update information',
      'java.net.ConnectException: null',
      '\tat java.net.http/jdk.internal.net.http.HttpClientImpl.send(HttpClientImpl.java:952)',
      '\tat net.neoforged.fml.VersionChecker$1.process(VersionChecker.java:162)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).not.toBe('net_timeout');
  });

  it('资源包 metadata / sounds.json 的 JSON 报错按非致命跳过', () => {
    const log = [
      '[19:00:59] [Worker-ResourceReload-10/ERROR]: Unable to parse metadata from samplepack:item/wanou/test',
      'com.google.gson.JsonParseException: com.google.gson.stream.MalformedJsonException: Use JsonReader.setStrictness(Strictness.LENIENT) to accept malformed JSON at line 1 column 1 path $',
      '\tat com.google.gson.stream.JsonReader.syntaxError(JsonReader.java:1657)',
      'Caused by: com.google.gson.stream.MalformedJsonException: Use JsonReader.setStrictness(Strictness.LENIENT) to accept malformed JSON at line 1 column 1 path $',
      '\tat java.base/java.util.concurrent.ForkJoinWorkerThread.run(ForkJoinWorkerThread.java:188)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).not.toBe('config_parse');
  });
});

describe('第 3 轮随机抽样回归（着色器编译失败）', () => {
  it('渲染器编译游戏核心着色器失败时证据引用 S0015 原文，而不是编造 GL 版本', () => {
    const log = [
      'Renderer: Krypton Wrapper',
      'Targeting OpenGL 3.1',
      "[10:02:55] [Render thread/ERROR]: Couldn't compile fragment shader for pipeline (minecraft:core/terrain): 0:209: S0015: Outputs declared as arrays may only be indexed by a constant integral expression.",
      "[10:02:56] [Render thread/ERROR]: Couldn't compile fragment shader for pipeline (minecraft:core/clouds): 0:123: S0015: Outputs declared as arrays may only be indexed by a constant integral expression.",
      "[10:02:49] [Download-2/ERROR]: Failed to fetch user properties",
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      'java.lang.RuntimeException: Failed to load required shader programs:',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('required_shaders');
    expect(e.shaderCompileErrors.length).toBeGreaterThan(0);
    const s = buildSolution({ id: 'runtimeexception', title: 'shader' }, e);
    expect(s.evidence).toContain('S0015');
    expect(s.evidence).toContain('minecraft:core/terrain');
    expect(s.evidence).toContain('Krypton Wrapper');
    expect(s.evidence).toContain('GL 3.1');
    expect(s.steps[0]).toContain('Krypton Wrapper');
    expect(s.steps.join('\n')).not.toContain('OIT 着色器需要 GL 4');
    expect(s.notes.join('\n')).toContain('401');
  });
});

describe('第 4 轮随机抽样回归（认证元数据服务）', () => {
  it('authlib-injector 拉元数据超时按远程认证元数据失败处理', () => {
    const log = [
      'Java argument: -javaagent:/x/fcl/files/plugins/authlib-injector.jar=http://localhost:38199',
      '[authlib-injector] [INFO] Version: 1.2.8',
      '[authlib-injector] [INFO] Authentication server: http://localhost:38199',
      '[authlib-injector] [ERROR] Failed to fetch metadata: java.net.ConnectException: Connection timed out',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('net_timeout');
    expect(e.authlibProxy).toBe(true);
    const s = buildSolution({ id: 'connection-refused', title: 'net' }, e);
    expect(s.fault).toContain('元数据拉取失败');
    expect(s.evidence).toContain('Failed to fetch metadata');
    expect(s.evidence).toContain('http://localhost:38199');
    expect(s.notes.join(' ')).toContain('不能归因于 FCL 本机登录服务');
  });
});

describe('第 5 轮随机抽样回归（mods 里的坏 jar）', () => {
  it('非法模组文件 / 加载器不对的 jar 优先于“缺少前置”并列出全部致命项', () => {
    const log = [
      'Loading Minecraft 1.21.1 with NeoForge 21.1.268',
      'Failure message: File mods\\somelib-26.1.2-2.4.0.jar is not a valid mod file',
      'Exception message: net.neoforged.neoforgespi.locating.InvalidModFileException: Missing ModLoader in file (somelib-26.1.2-2.4.0.jar)',
      'Skipping jar. File mods\\【Fabric 旗帜】playeranim-lib-fabric-2.0.5+1.21.4.jar is a Fabric mod and cannot be loaded',
      "Mod ID: 'playeranimator', Requested by: 'spellmod', Expected range: '[2.0.1+1.21.1,)', Actual version: '[MISSING]'",
      "Mod ID: 'somelib', Requested by: 'spellmod', Expected range: '[1.21.1-2,1.21.1-3)', Actual version: '[MISSING]'",
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('bad_mod_file');
    expect(e.badJars.length).toBe(2);
    expect(e.badJars.map((j) => j.kind).sort()).toEqual(['invalid', 'wrongLoader']);
    expect(e.deps.map((d) => d.id).sort()).toEqual(['playeranimator', 'somelib']);
    const s = buildSolution({ id: 'mod-loading-failed', title: 'mods' }, e);
    expect(s.fault).toContain('somelib-26.1.2-2.4.0.jar');
    expect(s.fault).toContain('playeranim-lib-fabric-2.0.5+1.21.4.jar');
    expect(s.evidence).toContain('Missing ModLoader in file');
    expect(s.evidence).toContain('is a Fabric mod and cannot be loaded');
    expect(s.steps.join('\n')).toContain('NeoForge');
    expect(s.notes.join('\n')).toContain('连带结果');
  });

  it('只有缺前置、没有坏 jar 时仍判缺少前置模组', () => {
    const log = [
      "Mod ID: 'playeranimator', Requested by: 'spellmod', Expected range: '[2.0.1,)', Actual version: '[MISSING]'",
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      'com.example.Mod loading has failed',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'dep' }, e);
    expect(s.fault).not.toContain('加载不了的模组文件');
  });
});

describe('第 6 轮随机抽样回归（正常退出 143 不判认证失败）', () => {
  it('游戏跑了几分钟后 SIGTERM 退出且只有 401 / Realms 噪声时，不判 auth_401', () => {
    const log = [
      '[09:40:32] [Download-2] [net.minecraft.client.Minecraft/ERROR]: Failed to fetch user properties',
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      '[09:41:00] [Download-1/INFO]: [Realms] Failed to fetch Realms feature flags',
      'com.mojang.realmsclient.exception.RealmsServiceException: Status: 401',
      '# Process exited with status: exit status: 143',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBeFalsy();
  });
});

describe('第 7 轮随机抽样回归（缺前置 + CustomSkinLoader 缺类）', () => {
  it('同时缺前置和 CustomSkinLoader 缺类时，两个问题都要说并优先处理 CSL', () => {
    const log = [
      "[21:35:17] [main] [net.neoforged.fml.loading.ModSorter/ERROR]: Missing or unsupported mandatory dependencies:",
      "\tMod ID: 'compixel', Requested by: 'beyonddimensions', Expected range: '[0.2.0,0.3)', Actual version: '[MISSING]'",
      'Caused by: java.lang.NoClassDefFoundError: customskinloader/fake/itf/IFakeIResourceManager$V1',
      'Caused by: java.lang.ClassNotFoundException: customskinloader.fake.itf.IFakeIResourceManager$V1',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.brokenMod).toBeTruthy();
    expect(e.brokenMod.modName).toBe('customskinloader');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'dep' }, e);
    expect(s.fault).toContain('customskinloader');
    expect(s.evidence).toContain('IFakeIResourceManager$V1');
    expect(s.evidence).toContain('compixel');
    expect(s.steps.join('\n')).toContain('customskinloader');
    expect(s.steps.join('\n')).toContain('compixel');
  });
});

describe('第 8 轮随机抽样回归（Redirect 冲突 + 真正加载失败的模组）', () => {
  it('Redirect 冲突时证据带 Failed to create mod instance 原文，步骤是口语化的二选一', () => {
    const log = [
      '[21:57:44] [modloading-worker-0/WARN]: @Redirect conflict. Skipping samplemod.mixins.json:PillMixin->@Redirect::sample$pair with priority 1000, already redirected by othermod.mixins.json:practice.PillMixin->@Redirect::practice$drink with priority 1000',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Redirector sample$pair in samplemod.mixins.json:PillMixin failed injection check, (0/1) succeeded. Scanned 1 target(s).',
      '[21:57:44] [modloading-worker-0/ERROR]: Failed to create mod instance. ModID: victimmod, class com.example.Victim',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.failedMod).toBe('victimmod');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.evidence).toContain('Failed to create mod instance. ModID: victimmod');
    expect(s.steps[0]).toContain('victimmod');
    expect(s.steps[0]).toContain('samplemod');
    expect(s.steps[0]).toContain('othermod');
    expect(s.notes.join('\n')).toContain('victimmod');
  });
});

describe('第 9 轮随机抽样回归（堆 OOM 证据引用原文）', () => {
  it('Java heap space 时证据包含 OOM 原文、-Xmx 与崩溃类', () => {
    const log = [
      'Java argument: -Xmx2048m',
      "Exception loading blockstate definition: 'somemod:blockstates/thing.json' missing model for variant: 'somemod:thing#bites=4'",
      'Caused by: java.lang.OutOfMemoryError: Java heap space',
      '\tat it.unimi.dsi.fastutil.objects.Object2IntOpenHashMap.rehash(Object2IntOpenHashMap.java:1381)',
      '\tat net.minecraft.client.resources.model.ModelBakery.m_119254_(ModelBakery.java:482)',
      'Description: Rendering overlay',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('oom');
    expect(e.xmxMB).toBe(2048);
    const s = buildSolution({ id: 'out-of-memory-heap', title: 'oom' }, e);
    expect(s.evidence).toContain('OutOfMemoryError: Java heap space');
    expect(s.evidence).toContain('2048M');
    expect(s.evidence).toContain('ModelBakery');
    expect(s.evidence).toContain('somemod:blockstates/thing.json');
    expect(s.steps.join('\n')).toContain('2048M');
  });
});

describe('第 10 轮随机抽样回归（Fabric 前置版本不匹配 + 移除建议）', () => {
  it('证据引用日志原文，步骤带上日志给出的“移除某个模组”建议', () => {
    const log = [
      "确定了一种可能的解决方法，这样做可能会解决你的问题：",
      "\t - 移除 模组 'Some's Extra Options' (some-extra-options) 2.2.5+mc26.3 (D:\\mods\\some-extra-options.jar)。",
      "\t - 将 模组 'Sodium' (sodium) 0.9.2+mc26.3 替换为 0.9.3- 及以上版本。",
      "更多信息：",
      "\t - 模组 'Iris' (iris) 1.12.3+mc26.3 需要 模组 'Sodium' (sodium) 的 0.9.3- 及以上版本，但已经安装了的版本 0.9.2+mc26.3 不对！",
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('env_version_mismatch');
    expect(e.fixRemove.map((r) => r.id)).toEqual(['some-extra-options']);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'dep' }, e);
    expect(s.evidence).toContain("模组 'Iris' (iris) 需要 模组 'Sodium' (sodium) 的 0.9.3- 及以上版本");
    expect(s.evidence).toContain('some-extra-options');
    expect(s.steps.join('\n')).toContain('some-extra-options');
    expect(s.steps[0]).toContain('Sodium');
  });
});

describe('@Shadow 找不到字段（was not located 写法）', () => {
  it('解析 InvalidMixinException @Shadow field X was not located in the target class Y', () => {
    const log = [
      'Mixin apply for mod fwa failed fwa.client.mixins.json:compat.entityculling.CullTaskMixin from mod fwa -> dev.tr7zw.entityculling.CullTask: org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException @Shadow field culling was not located in the target class dev.tr7zw.entityculling.CullTask. No refMap loaded.',
      'org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: @Shadow field culling was not located in the target class dev.tr7zw.entityculling.CullTask. No refMap loaded.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.shadowKind).toBe('field');
    expect(e.missingMethod).toBe('culling');
    expect(e.targetClass).toBe('dev.tr7zw.entityculling.CullTask');
    expect(e.modId).toBe('fwa');
    expect(e.mixinName).toBe('compat.entityculling.CullTaskMixin');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.fault).toContain('@Shadow field culling');
    expect(s.fault).toContain('fwa');
    expect(s.evidence).toContain('dev.tr7zw.entityculling.CullTask');
    expect(s.steps.join('\n')).toContain('fwa');
    expect(s.steps.join('\n')).toContain('culling');
  });
});

describe('旧 LWJGL 缺 SDL 类（没有 libSDL3 字样）', () => {
  it('只出现 NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform 时不编造 libSDL3.so', () => {
    const log = [
      '[17:03:42] [main/WARN]: Failed to get system info for SDL Platform',
      'java.lang.NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform',
      'Caused by: java.lang.ClassNotFoundException: org.lwjgl.sdl.SDLPlatform',
      'Description: Loading library SDL',
      'java.lang.NoClassDefFoundError: org/lwjgl/sdl/SDL',
      'Caused by: java.lang.ClassNotFoundException: org.lwjgl.sdl.SDL',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('old_lwjgl_sdl');
    expect(e.sdlUnsatisfied).toBe(false);
    const s = buildSolution({ id: 'native-link-libsdl3-so', title: 'x' }, e);
    expect(s.fault).toContain('LWJGL');
    expect(s.evidence).toContain('org/lwjgl/sdl/SDLPlatform');
    expect(s.evidence).toContain('org/lwjgl/sdl/SDL');
    expect(s.evidence).not.toContain('libSDL3');
    expect(s.steps.join('\n')).not.toContain('libSDL3');
    expect(s.evidence).not.toContain('Failed to locate library');
  });

  it('真有 Failed to locate library: libSDL3.so 时保留库名', () => {
    const log = [
      'java.lang.UnsatisfiedLinkError: Failed to locate library: libSDL3.so',
      '[main/WARN]: Failed to get system info for SDL Platform',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('old_lwjgl_sdl');
    expect(e.sdlUnsatisfied).toBe(true);
    expect(e.missingLib).toBe('libSDL3.so');
    const s = buildSolution({ id: 'native-link-libsdl3-so', title: 'x' }, e);
    expect(s.evidence).toContain('libSDL3.so');
  });
});

describe('Fabric 多模组与 OptiFabric 不兼容 + Java 版本要求', () => {
  it('把 Java 要求单列，不混进“模组不兼容”列表，并指出公敌模组', () => {
    const log = [
      "[15:17:11] [main] [FabricLoader/ERROR]: Incompatible mods found!",
      "\t - 模组 'Create' (create) **.**.**.**+build.1744-mc1.20.1 与 模组 'OptiFabric' (optifabric) 的 任意版本 不兼容，但已经安装了的版本是 1.14.3！",
      "\t - 模组 'Sodium' (sodium) 0.5.13+mc1.20.1 与 模组 'OptiFabric' (optifabric) 的 任意版本 不兼容，但已经安装了的版本是 1.14.3！",
      "\t - 模组 'Kaleidoscope Tavern Refabricated' (kaleidoscope_tavern) **.**.**.**-fabric+mc1.20.1 需要 'OpenJDK 64-Bit Server VM' (java) 的 21 及以上版本，但已经安装了的版本 17 不对！",
      "\t - 模组 'Create: Better Storages' (create_bs) 1.0b.Release 需要 模组 'Create' (create) 的 0.5.1-j-build.1631+mc1.20.1 版本，但已经安装了的版本 **.**.**.**+build.1744-mc1.20.1 不对！",
      'Reason: [NEG_HARD_DEP create **.**.**.**+build.1744-mc1.20.1 {breaks optifabric @ [*]}, HARD_DEP create_bs 1.0b.Release {depends create @ [0.5.1-j-build.1631+mc1.20.1]}, NEG_HARD_DEP sodium 0.5.13+mc1.20.1 {breaks optifabric @ [*]}]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    expect((e.javaReqs || []).map((r) => r.id)).toEqual(['kaleidoscope_tavern']);
    expect(e.conflicts.some((c) => c.bId === 'java')).toBe(false);
    const s = buildSolution({ id: 'fabric-incompatible', title: 'x' }, e);
    expect(s.fault).toContain('optifabric');
    expect(s.fault).toContain('Java');
    expect(s.evidence).toContain('kaleidoscope_tavern 需要 Java 21，当前是 17');
    expect(s.evidence).toContain('1.14.3');
    expect(s.evidence).not.toContain('**.**.**.**');
    expect(s.steps[0]).toContain('Java');
    expect(s.steps.join('\n')).toContain('optifabric');
  });
});

describe('Mixin 注入目标被别的 Mixin merged by', () => {
  it('证据引用 @At("INVOKE") cannot inject into ... merged by 原文', () => {
    const log = [
      'Mixin apply for mod createimp failed createimp.mixins.json:MixinPackagerArrivalDedup from mod createimp -> com.simibubi.create.content.logistics.packager.PackagerBlockEntity: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException @At("INVOKE") on com/simibubi/create/content/logistics/packager/PackagerBlockEntity::createimp$submitNewArrivalsDeduped with priority 1000 cannot inject into com/simibubi/create/content/logistics/packager/PackagerBlockEntity::getAvailableItems()Lcom/simibubi/create/content/logistics/packager/InventorySummary; merged by ru.zznty.create_factory_logistics.mixin.logistics.packager.GenericPackagerBlockEntityMixin',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.conflictMixin).toContain('GenericPackagerBlockEntityMixin');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.evidence).toContain('@At("INVOKE")');
    expect(s.evidence).toContain('getAvailableItems()');
    expect(s.evidence).toContain('merged by ru.zznty.create_factory_logistics.mixin.logistics.packager.GenericPackagerBlockEntityMixin');
    expect(s.steps.join('\n')).toContain('createimp');
  });
});

describe('Loading JNA 崩在 libc.so.6，OSHI setutxent 只是 WARN', () => {
  it('真因判 mobile_libc_jna，不判 oshi_ffm', () => {
    const log = [
      'Renderer: Krypton Wrapper',
      '[22:09:55] [main/WARN]: Failed retrieving info for group processor',
      'java.lang.ExceptionInInitializerError',
      '\tat oshi.software.os.linux.LinuxOperatingSystemFFM.<clinit>(LinuxOperatingSystemFFM.java:105)',
      'Caused by: java.util.NoSuchElementException: Symbol not found: setutxent',
      '---- Minecraft Crash Report ----',
      'Description: Loading JNA',
      'java.lang.UnsatisfiedLinkError: /data/data/com.tungsten.fcl/cache/fclauncher/jna/jna1.tmp: dlopen failed: library "libc.so.6" not found: needed by /data/data/com.tungsten.fcl/cache/fclauncher/jna/jna1.tmp in namespace clns',
      '\tat com.sun.jna.Native.<clinit>(Native.java:231)',
      'OpenJDK exited with code : -3',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mobile_libc_jna');
    const s = buildSolution({ id: 'exceptionininitializererror', title: 'x' }, e);
    expect(s.fault).toContain('libc.so.6');
    expect(s.evidence).toContain('dlopen 失败');
    expect(s.evidence).toContain('libc.so.6');
    expect(s.evidence).toContain('not found');
  });

  it('没有 Loading JNA 崩溃时仍判 oshi_ffm', () => {
    const log = [
      '[main/WARN]: Failed retrieving info for group processor',
      'Caused by: java.util.NoSuchElementException: Symbol not found: setutxent',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('oshi_ffm');
  });
});

describe('Renderer 行带前缀符号（▷ Renderer: X）', () => {
  it('提取到真实渲染器名，且换成别的渲染器时不推荐自己', () => {
    const log = [
      '▷ Renderer: MobileGlues',
      'java.lang.RuntimeException: Failed to load required shader programs:',
      "Couldn't compile fragment shader for pipeline (minecraft:core/terrain): 0:209: S0015: Outputs declared as arrays may only be indexed by a constant integral expression.",
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('required_shaders');
    expect(e.renderer).toBe('MobileGlues');
    const s = buildSolution({ id: 'runtimeexception', title: 'x' }, e);
    expect(s.fault).toContain('MobileGlues');
    expect(s.evidence).toContain('MobileGlues');
    expect(s.evidence).toContain('S0015');
    expect(s.steps[0]).toContain('MobileGlues');
    expect(s.steps[1]).not.toContain('例如 MobileGlues');
  });
});

describe('ModLoadingException + Registry entry not present', () => {
  it('Create 在 common_setup 找不到自己的注册项，判 registry_object_missing 且不报 create.jar', () => {
    const log = [
      'net.minecraftforge.fml.ModLoadingException: Create (create) encountered an error during the common_setup event phase',
      'java.lang.NullPointerException: Registry entry not present: create:potato_cannon',
      '\tat java.base/java.util.Objects.requireNonNull(Objects.java:336)',
      '\tat com.simibubi.create.foundation.events.ClientEvents$ModBusEvents.registerItemDecorations(ClientEvents.java:379) ~[create-1.20.1-6.0.6.jar%23534!/:6.0.6]',
      '[Thread-22/INFO]: [java.lang.ThreadGroup:uncaughtException:1531]: java.util.ConcurrentModificationException',
      '\tat com.example.SideThread.run(SideThread.java:10)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('registry_object_missing');
    expect(e.regObject).toBe('create:potato_cannon');
    expect(e.regJar).toBe('create-1.20.1-6.0.6.jar');
    const s = buildSolution({ id: 'npe-registry-object-missing', title: 'x' }, e);
    expect(s.fault).toContain('create:potato_cannon');
    expect(s.evidence).toContain('create-1.20.1-6.0.6.jar');
    expect(s.evidence).not.toContain('create.jar');
  });
});

describe('移动端模组调用 GLFW 的 X11 接口', () => {
  it('UnsupportedOperationException: Not implemented + GLFWNativeX11 判 mobile_x11_api，且不误判缺 sodium', () => {
    const log = [
      '[main/WARN]: Error loading class: net/caffeinemc/mods/sodium/client/render/chunk/compile/pipeline/DefaultFluidRenderer (java.lang.ClassNotFoundException: net.caffeinemc.mods.sodium.client.render.chunk.compile.pipeline.DefaultFluidRenderer)',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.ExceptionInInitializerError: null',
      '\tat io.github.reserveword.imblocker.common.EnglishStateImpl.lambda$static$4(EnglishStateImpl.java:32) ~[%5B输入法冲突修复%5D%20IMBlocker-5.6.2.1-forge+1.17-1.20.4.jar%23410!/:x]',
      'Caused by: java.lang.UnsupportedOperationException: Not implemented',
      '\tat org.lwjgl.glfw.GLFWNativeX11.glfwGetX11Window(GLFWNativeX11.java:27) ~[lwjgl-3.3.3-merged-modules.jar%2372!/:?]',
      '\tat io.github.reserveword.imblocker.common.IMManager.<clinit>(IMManager.java:153)',
      'Is Modded: Definitely; Client brand changed to \'forge\'',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mobile_x11_api');
    expect(e.x11Jar).toBe('[输入法冲突修复] IMBlocker-5.6.2.1-forge+1.17-1.20.4.jar');
    const s = buildSolution({ id: 'unsupportedoperationexception', title: 'x' }, e);
    expect(s.fault).toContain('X11');
    expect(s.evidence).toContain('GLFWNativeX11.glfwGetX11Window');
    expect(s.evidence).toContain('Not implemented');
    expect(s.steps[0]).toContain('IMBlocker');
  });

  it('单独的 WARN Error loading class（无崩溃）不再判缺前置模组', () => {
    const log = [
      '[main/WARN]: Error loading class: net/caffeinemc/mods/sodium/client/render/chunk/compile/pipeline/DefaultFluidRenderer (java.lang.ClassNotFoundException: net.caffeinemc.mods.sodium.client.render.chunk.compile.pipeline.DefaultFluidRenderer)',
      'Is Modded: Definitely; Client brand changed to \'forge\'',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).not.toBe('missing_dep');
  });
});

describe('崩溃报告是 AccessDeniedException(/sys/...)，Mixin 只是 WARN', () => {
  it('判 access_disk 且说明是读系统内核文件，不被 mixin 抢占', () => {
    const log = [
      '[modloading-worker-0/WARN]: Mixin apply for mod (unknown) failed esoteric_spell_compat.mixins.json:AbstractSpellImbuedCompatMixin from mod (unknown) -> io.redspace.ironsspellbooks.api.spells.AbstractSpell: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException @At("INVOKE") cannot inject into x',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.ExceptionInInitializerError: null',
      '\tat net.minecraft.client.Minecraft.handler$hjj000$onPreTick(Minecraft.java:29952)',
      '\tat net.minecraft.client.Minecraft.m_91383_(Minecraft.java:1112)',
      'Caused by: java.io.UncheckedIOException: java.nio.file.AccessDeniedException: /sys/devices/system/cpu/bus_dcvs/DDR/soc:qcom,memlat:ddr:prime/freqvote_ms',
      '\tat java.nio.file.FileTreeIterator.fetchNextIfNeeded(Unknown Source)',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('access_disk');
    expect(e.accessPath).toBe('/sys/devices/system/cpu/bus_dcvs/DDR/soc:qcom,memlat:ddr:prime/freqvote_ms');
    const s = buildSolution({ id: 'access-disk', title: 'x' }, e);
    expect(s.fault).toContain('/sys/');
    expect(s.evidence).toContain('AccessDeniedException');
    expect(s.evidence).toContain('tick');
    expect(s.evidence).not.toContain('游戏还没进入');
  });

  it('普通 mods 目录权限拒绝仍按原来的说法', () => {
    const log = [
      'java.nio.file.AccessDeniedException: /storage/emulated/0/.minecraft/mods/foo.jar',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('access_disk');
    const s = buildSolution({ id: 'access-disk', title: 'x' }, e);
    expect(s.evidence).toContain('游戏还没进入');
  });
});

describe('hs_err 路径含空格', () => {
  it('保留完整路径而不是截成 /hs_err_pid1.log', () => {
    const log = [
      '#  SIGSEGV (0xb) at pc=0x00000072e531a40c, pid=17619, tid=17716',
      '# JRE version: OpenJDK Android Runtime Environment (**.**.**.**)',
      '# Problematic frame:',
      '# C  [libc.so+0x8240c]  je_huge_salloc+0x18',
      '# /storage/emulated/0/Android/data/com.movtery.zalithlauncher.v2/files/.minecraft/versions/机械动力 航空学/hs_err_pid17619.log',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.hsErrPath).toBe('/storage/emulated/0/Android/data/com.movtery.zalithlauncher.v2/files/.minecraft/versions/机械动力 航空学/hs_err_pid17619.log');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'x' }, e);
    expect(s.evidence).toContain('hs_err_pid17619.log');
    expect(s.evidence).toContain('libc.so');
    expect(s.evidence).toContain('SIGSEGV');
  });
});

describe('Mixin 注入失败 + 更新检查里的 "(-> mc26.3)"', () => {
  it('目标类取 Mixin transformation of X，Scanned 0 照原文，不把版本号当类名', () => {
    const log = [
      "[Download-3] [Mod Menu/Update Checker/INFO]: Update available for 'sodium@0.9.3+mc26.3', (-> mc26.3-0.9.4-fabric)",
      'Caused by: java.lang.RuntimeException: Mixin transformation of net.minecraft.world.level.ServerExplosion failed',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Redirector shelter(Lnet/minecraft/world/entity/Entity;Lnet/minecraft/world/phys/Vec3;)V in wheelchairtools.mixins.json:PowerExplosionMixin from mod wheelchairtools failed injection check, (0/1) succeeded. Scanned 0 target(s). No refMap loaded.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.targetClass).toBe('net.minecraft.world.level.ServerExplosion');
    expect(e.scannedCount).toBe(0);
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.evidence).toContain('Scanned 0 target(s)');
    expect(s.evidence).not.toContain('Scanned 1 target(s)');
    expect(s.steps.join('\n')).not.toContain('mc26.3');
  });
});

describe('OpenJDK exited with code : 0 是正常退出', () => {
  it('正常进档游玩后退出，不判崩溃，也不因 WARN 级 ClassNotFound 出故障页', () => {
    const log = [
      '[20:27:18] [main/WARN]: Error loading class: dev/isxander/controlify/virtualmouse/VirtualMouseHandler (java.lang.ClassNotFoundException: dev/isxander/controlify/virtualmouse/VirtualMouseHandler)',
      '[20:27:45] [Render thread/INFO]: Setting user: HAT',
      '[20:28:01] [Render thread/INFO]: Sound engine started',
      '[20:28:04] [Render thread/INFO]: HAT 加入了游戏',
      '[20:51:17] [Server thread/INFO]: Stopping singleplayer server as player logged out',
      'OpenJDK exited with code : 0',
    ].join('\n');
    expect(detectLaunchState(log)).toBe('normal');
    expect(detectOutcome(log)).toBe('launched');
  });

  it('退出码非 0 仍判失败', () => {
    expect(detectLaunchState('OpenJDK exited with code : -1')).toBe('failed');
    expect(detectLaunchState('OpenJDK exited with code : 1')).toBe('failed');
  });
});

describe('Critical injection failure 没有 from mod 的写法', () => {
  it('从 xxx.mixins.json 推出模组名，证据引用回调方法', () => {
    const log = [
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Callback method tacz$drawVanillaScopeLenses(Lcom/mojang/blaze3d/vertex/PoseStack;Lnet/minecraft/client/Camera;FLorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;)V in tacz.mixins.json:client.GameRendererMixin failed injection check, (0/1) succeeded. Scanned 1 target(s). Using refmap tacz.refmap.json',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('tacz');
    expect(e.mixinName).toBe('client.GameRendererMixin');
    expect(e.mixinCallback).toBe('tacz$drawVanillaScopeLenses');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.evidence).toContain('tacz$drawVanillaScopeLenses');
    expect(s.evidence).toContain('failed injection check');
    expect(s.evidence).not.toContain('目标类');
    expect(s.steps[0]).toContain('tacz');
  });
});

describe('Mod loading failures have occurred + 模型 JSON 警告', () => {
  it('判 mod_incompatible，列全所有不兼容，不把 Invalid rotation 当主因', () => {
    const log = [
      '[Worker-Main-13/ERROR] [net.minecraft.client.resources.model.ModelManager/]: Failed to load model minecraft:models/item/waxed_copper_golem_statue_running.json',
      'com.google.gson.JsonParseException: Invalid rotation 5.0 found, only -45/-22.5/0/22.5/45 allowed',
      '---- Minecraft Crash Report ----',
      'Description: Mod loading failures have occurred; consult the issue messages for more details',
      'net.neoforged.neoforge.logging.CrashReportExtender$ModLoadingCrashException: Mod loading has failed',
      '-- Mod loading issue for: sodium --',
      'Failure message: Mod sodium is incompatible with iceberg below 1.3.3',
      '	Currently, iceberg is 1.3.2',
      '	The reason is: This version of Iceberg is incompatible with this version of Sodium. Please update Iceberg.',
      '-- Mod loading issue for: embeddium --',
      'Failure message: Mod embeddium is incompatible with sodium 0 or above',
      '	Currently, sodium is 0.8.14+mc1.21.1',
      '	The reason is: Embeddium cannot be used if Sodium is present. If you want to use Embeddium you will have to remove Sodium.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mod_incompatible');
    expect((e.incompatibleIssues || []).length).toBe(2);
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, e);
    expect(s.fault).toContain('embeddium');
    expect(s.evidence).toContain('Mod loading failures have occurred');
    expect(s.evidence).toContain('当前 iceberg 是 1.3.2');
    expect(s.evidence).toContain('cannot be used if Sodium is present');
    expect(s.steps.join('\n')).toContain('iceberg');
    expect(s.steps.join('\n')).not.toContain('embeddium 和 sodium 更新');
  });
});

describe('Vulkan 设备枚举失败 + OSHI 补丁类缺失只是 WARN', () => {
  it('判 vulkan_device_init，证据带 spvSoftwareVersionString，不判 oshi_ffm', () => {
    const log = [
      'java.lang.NoClassDefFoundError: com/mio/libpatcher/transformer/oshi/OshiLibcFunctionsStub',
      'Caused by: java.lang.ClassNotFoundException: can\'t load class com.mio.libpatcher.transformer.oshi.OshiLibcFunctionsStub',
      '[Render thread/ERROR]: Failed to create backend Vulkan',
      'com.mojang.renderpearl.api.device.BackendCreationException: VK_ERROR_INITIALIZATION_FAILED: Failed to get number of physical devices',
      '\tat knot//com.mojang.renderpearl.backend.vulkan.VulkanBackend.findPhysicalDevice(VulkanBackend.java:226)',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.ExceptionInInitializerError',
      '\tat knot//org.lwjgl.util.shaderc.SPV.spvContextCreate(SPV.java:438)',
      'Caused by: java.lang.NullPointerException: A required function is missing: spvSoftwareVersionString',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('vulkan_device_init');
    expect(e.vkSpvMissing).toBe('spvSoftwareVersionString');
    const s = buildSolution({ id: 'vulkan-backend-init-warning', title: 'x' }, e);
    expect(s.fault).toContain('VK_ERROR_INITIALIZATION_FAILED');
    expect(s.evidence).toContain('VulkanBackend.findPhysicalDevice');
    expect(s.evidence).toContain('spvSoftwareVersionString');
    expect(s.steps[0]).toContain('OpenGL');
    expect(s.notes[0]).toContain('spvSoftwareVersionString');
  });
});

describe('OptiFine 改写原版类导致原版方法找不到', () => {
  it('原版 CrashReport.forThrowable NoSuchMethodError + 装了 OptiFine，不判“minecraft 模组版本不匹配”', () => {
    const log = [
      'OptiFineTransformationService.initialize',
      'Launching target \'forge_client\' with arguments [--version, 1.21-Forge-OptiFine, --gameDir, /storage/emulated/0/FCL/.minecraft/versions/1.21-Forge-OptiFine]',
      'Caused by: java.lang.NoSuchMethodError: \'net.minecraft.CrashReport net.minecraft.CrashReport.forThrowable(java.lang.Throwable, java.lang.String)\'',
      '\tat TRANSFORMER/minecraft@1.21/net.minecraft.client.main.Main.main(Main.java:184)',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('linkage');
    expect(e.classTransformers[0].name).toBe('OptiFineTransformationService');
    expect(e.hostMod).toBe('minecraft');
    const s = buildSolution({ id: 'nosuchmethoderror', title: 'x' }, e);
    expect(s.fault).toContain('OptiFine');
    expect(s.fault).not.toContain('模组 minecraft');
    expect(s.evidence).toContain('forThrowable');
    expect(s.evidence).toContain('OptiFineTransformationService');
    expect(s.steps[0]).toContain('OptiFine');
    expect(s.notes.join('\n')).toContain('游戏本体');
  });
});

describe('移动端 X11 崩溃 + Mixin WARN 不抢主因（Fabric 精简栈）', () => {
  it('判 mobile_x11_api，模组名取自 Mods 列表，步骤点名 IMBlocker', () => {
    const log = [
      '==================== Mods ====================',
      '[火花] spark-1.10.53-fabric | spark | 1.10.53 | FABRIC',
      '[输入法冲突修复] IMBlocker-5.6.3-fabric-1.17-1.21.8 | imblocker | 5.6.3 | FABRIC',
      '[20:31:46] [main/WARN]: Mixin apply for mod mod_05f9d40b failed mod_05f9d40b.mixins.json:GhostPactGhostMixin from mod mod_05f9d40b -> com.xie.smfs.entity.GhostEntity: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException',
      'Caused by: org.spongepowered.asm.mixin.injection.modify.InvalidImplicitDiscriminatorException: Found 0 candidate variables but exactly 1 is required.',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.ExceptionInInitializerError',
      '\tat knot//io.github.reserveword.imblocker.common.EnglishStateImpl.lambda$static$0(EnglishStateImpl.java:11)',
      'Caused by: java.lang.UnsupportedOperationException: Not implemented',
      '\tat knot//org.lwjgl.glfw.GLFWNativeX11.glfwGetX11Window(GLFWNativeX11.java:27)',
      '\tat knot//io.github.reserveword.imblocker.common.IMManager.<clinit>(IMManager.java:165)',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mobile_x11_api');
    expect(e.x11Class).toBe('io.github.reserveword.imblocker.common.IMManager');
    expect(e.x11Call).toBe('GLFWNativeX11.glfwGetX11Window');
    expect(e.x11Jar).toBe('[输入法冲突修复] IMBlocker-5.6.3-fabric-1.17-1.21.8');
    const s = buildSolution({ id: 'unsupportedoperationexception', title: 'x' }, e);
    expect(s.fault).toContain('IMBlocker-5.6.3');
    expect(s.evidence).toContain('imblocker.common.IMManager');
    expect(s.steps[0]).toContain('IMBlocker-5.6.3-fabric-1.17-1.21.8');
  });
});

describe('PC 端写 fml.toml 被拒绝（AccessDeniedException）', () => {
  it('给 PC 可执行步骤，不出现移动端“应用双开”，notes 不编造 ExitTrappedException', () => {
    const log = [
      'Exception in thread "main" java.lang.reflect.InvocationTargetException',
      'Caused by: com.electronwill.nightconfig.core.io.WritingException: An I/O error occured',
      'Caused by: java.nio.file.AccessDeniedException: E:\\pcl\\profiles\\Better MC [FORGE] BMC4 (1)\\config\\fml.toml',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('access_disk');
    expect(e.accessPath).toContain('fml.toml');
    const s = buildSolution({ id: 'access-disk', title: 'x' }, e);
    const steps = s.steps.join('\n');
    expect(steps).toContain('管理员身份');
    expect(steps).not.toContain('应用双开');
    expect(s.notes.join('\n')).not.toContain('ExitTrappedException');
  });
});

describe('注册表数据文件解析失败（Failed to parse ... from pack）', () => {
  it('判 registry_parse_fail，证据列出具体 json 和 jar，不判 crash_saved', () => {
    const log = [
      '[22:12:34] [modloading-worker-0/ERROR]: Failed to create mod instance. ModID: physicsmod, class net.diebuddies.physics.ModExecutor',
      'Caused by: java.lang.IllegalStateException: Failed loading native PhysX libraries for platform LINUX',
      '[22:13:42] [Render thread/ERROR]: Registry loading errors:',
      '> Errors in registry minecraft:trim_material:',
      '>> Errors in element biomesoplenty:glowworm_silk:',
      'java.lang.IllegalStateException: Failed to parse biomesoplenty:trim_material/glowworm_silk.json from pack BiomesOPlenty-forge-1.20.1-19.0.0.96.jar',
      '>> Errors in element biomesoplenty:rooted_stump:',
      'java.lang.IllegalStateException: Failed to parse biomesoplenty:worldgen/configured_feature/rooted_stump.json from pack BiomesOPlenty-forge-1.20.1-19.0.0.96.jar',
      '---- Minecraft Crash Report ----',
      'Description: mouseClicked event handler',
      'java.lang.IllegalStateException: Failed to load registries due to above errors',
      'Crash report saved to: /storage/emulated/0/FCL/.minecraft/versions/X/crash-reports/crash-2026-12-08_22.13.44-client.txt',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('registry_parse_fail');
    expect((e.regParseItems || []).length).toBe(2);
    const s = buildSolution({ id: 'data-parse-general', title: 'x' }, e);
    expect(s.fault).toContain('BiomesOPlenty-forge-1.20.1-19.0.0.96.jar');
    expect(s.evidence).toContain('biomesoplenty:trim_material/glowworm_silk.json');
    expect(s.evidence).toContain('Failed to load registries due to above errors');
    expect(s.steps.join('\n')).toContain('BiomesOPlenty-forge-1.20.1-19.0.0.96.jar');
    expect(s.notes.join('\n')).toContain('Failed to create mod instance');
  });
});

describe('区块生成崩溃（Exception generating new chunk）', () => {
  it('判 chunk_gen_fail，点名写坏地形规则的模组，不判前面的 mixin WARN', () => {
    const log = [
      '[21:37:41.267] [Render thread/WARN] [mixin/]: Mixin apply for mod quickskin failed quickskin-ears.mixins.json:EtfPlayerTextureMixin from mod quickskin -> traben.entity_texture_features.features.player.ETFPlayerTexture',
      'org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: @Shadow method checkTexture in quickskin-ears.mixins.json:EtfPlayerTextureMixin from mod quickskin was not located in the target class traben.entity_texture_features.features.player.ETFPlayerTexture',
      '[21:44:18] [Worker-Main-7/FATAL]: Preparing crash report',
      '---- Minecraft Crash Report ----',
      'Description: Exception generating new chunk',
      'java.lang.IllegalArgumentException: Need at least 1 rule for a sequence',
      '\tat TRANSFORMER/minecraft@1.21.1/net.minecraft.world.level.levelgen.SurfaceRules.sequence(SurfaceRules.java:403) ~[client-1.21.1-20240808.144430-srg.jar%23408!/:?]',
      '\tat TRANSFORMER/villagernews_port@0.1.19/local.villagernews.worldgen.JavaSulfurSurfaceRules.adapt(JavaSulfurSurfaceRules.java:19) ~[villagernews_port-0.1.19-neoforge-1.21.1.jar%23620!/:?]',
      '\tat TRANSFORMER/minecraft@1.21.1/net.minecraft.world.level.levelgen.NoiseBasedChunkGenerator.buildSurface(NoiseBasedChunkGenerator.java:249) ~[client-1.21.1-20240808.144430-srg.jar%23408!/:?]',
      'Caused by: java.net.ConnectException: HTTP connect timed out',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('chunk_gen_fail');
    expect(e.chunkGenMod).toBe('villagernews_port');
    expect(e.chunkGenClass).toContain('local.villagernews.worldgen.JavaSulfurSurfaceRules');
    expect(e.chunkGenJar).toBe('villagernews_port-0.1.19-neoforge-1.21.1.jar');
    const s = buildSolution({ id: 'data-parse-general', title: 'x' }, e);
    expect(s.fault).toContain('villagernews_port');
    expect(s.fault).not.toContain('minecraft 的地形');
    expect(s.evidence).toContain('Exception generating new chunk');
    expect(s.evidence).toContain('JavaSulfurSurfaceRules');
    expect(s.steps[0]).toContain('villagernews_port');
    expect(s.notes.join('\n')).toContain('WARN');
  });
});

describe('磁盘空间不足（中文 IOException）', () => {
  it('判 disk_full，不判“启动器找不到游戏核心 jar”，证据引用原文', () => {
    const log = [
      'Caused by: java.lang.NullPointerException: Cannot invoke "com.simibubi.create.content.contraptions.Contraption.readNBT(net.minecraft.world.level.Level, net.minecraft.nbt.CompoundTag, boolean)" because "contraption" is null',
      'Caused by: java.io.IOException: 磁盘空间不足。',
      '\tat java.base/sun.nio.ch.FileDispatcherImpl.pwrite0(Native Method)',
      '\tat TRANSFORMER/minecraft@1.21.1/net.minecraft.world.level.chunk.storage.RegionFile.write(RegionFile.java:423)',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('disk_full');
    const s = buildSolution({ id: 'access-disk', title: 'x' }, e);
    expect(s.fault).toContain('存储空间不足');
    expect(s.evidence).toContain('java.io.IOException: 磁盘空间不足。');
    expect(s.steps.join('\n')).toContain('清理');
    expect(s.fault).not.toContain('核心 jar');
  });
});

describe('Fabric 模组互不兼容（sodium breaks iris）', () => {
  it('判 fabric_version_mismatch，证据引用中文原文，开头没有多余分号', () => {
    const log = [
      '[12:56:17] [main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.20.1',
      '[12:56:17] [main/INFO]: Immediate reason: [HARD_DEP iris 1.11.7+mc26.3 {depends sodium @ [0.9.x]}, NEG_HARD_DEP sodium 0.9.3+mc26.3 {breaks iris @ [<=1.12.0]}, ROOT_FORCELOAD_SINGLE iris 1.11.7+mc26.3]',
      '[12:56:17] [main/ERROR]: Incompatible mods found!',
      'net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!',
      "	 - 移除 模组 'Iris' (iris) 1.11.7+mc26.3 (D:\\Huawei Share\\profiles\\26.3-Fabric 0.20.1\\mods\\iris-fabric-1.11.7+mc26.3.jar)。",
      "	 - 模组 'Sodium' (sodium) 0.9.3+mc26.3 与 模组 'Iris' (iris) 的 1.12.0 及以下版本 不兼容，但已经安装了的版本是 1.11.7+mc26.3！",
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'x' }, e);
    expect(s.fault).toContain('iris');
    expect(s.evidence).toContain('原文明细：');
    expect(s.evidence).toContain('0.9.3+mc26.3');
    expect(s.evidence.startsWith('；')).toBe(false);
    expect(s.steps.join('\n')).toContain('兼容');
  });
});

describe('Fabric Loader 过旧（fabric-api 子模块要求更高）', () => {
  it('判 loader_too_old，fabric-* 子模块合并成一条，不逐条列 46 行', () => {
    const log = [
      '[02:15:55] [main/INFO]: Loading Minecraft 26.4 with Fabric Loader 0.19.5',
      '[02:15:55] [main/ERROR]: Incompatible mods found!',
      'net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!',
      "	 - 将 模组 'Fabric Loader' (fabricloader) 0.19.5 替换为 0.20.0 及以上版本。",
      "	 - 模组 'Fabric API' (fabric-api) 0.169.3+26.4 需要 模组 'Fabric Loader' (fabricloader) 的 0.20.0 及以上版本，但已经安装了的版本 0.19.5 不对！",
      "	 - 模组 'Fabric API Base' (fabric-api-base) 2.1.2+59cb0b3b72 需要 模组 'Fabric Loader' (fabricloader) 的 0.20.0 及以上版本，但已经安装了的版本 0.19.5 不对！",
      "	 - 模组 'Fabric Resource Loader (v1)' (fabric-resource-loader-v1) 3.1.8+3a27814372 需要 模组 'Fabric Loader' (fabricloader) 的 0.20.0 及以上版本，但已经安装了的版本 0.19.5 不对！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('loader_too_old');
    const s = buildSolution({ id: 'fabric-loader-too-old', title: 'x' }, e);
    expect(s.fault).toContain('Fabric Loader');
    expect(s.evidence).toContain('Fabric API 及其 2 个子模块');
    expect(s.evidence).toContain('0.20.0');
    expect(s.evidence).toContain('0.19.5');
    expect(s.evidence.split('fabric-api-base').length).toBe(1);
    expect(s.steps.join('\n')).toContain('0.20.0');
  });
});

describe('贴图集放不下（TextureStitcherCannotFitException）', () => {
  it('判 stitcher，不判资源包元数据 config_parse；被捕获时措辞为移除资源包继续运行', () => {
    const log = [
      '[21:24:13] [Render thread/ERROR]: Couldn\'t load mru pack metadata: com.google.gson.stream.MalformedJsonException: Use JsonReader.setStrictness(Strictness.LENIENT) to accept malformed JSON at line 4 column 24 path $.pack.pack_format',
      '[21:24:58] [Render thread/INFO]: Caught error loading resourcepacks, removing all selected resourcepacks',
      'java.util.concurrent.CompletionException: net.minecraft.util.crash.CrashException: Stitching',
      'Caused by: net.minecraft.util.crash.CrashException: Stitching',
      '\tat net.minecraft.client.texture.SpriteLoader.stitch(SpriteLoader.java:90)',
      'Caused by: net.minecraft.client.texture.TextureStitcherCannotFitException: Unable to fit: java_mobgirls:pigy - size: 4093x4093 - Maybe try a lower resolution resourcepack?',
      '\tat net.minecraft.client.texture.TextureStitcher.stitch(TextureStitcher.java:55)',
      '[21:21:56] [Render thread/INFO]: Setting user: abc',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('stitcher');
    expect(e.texture).toBe('java_mobgirls:pigy');
    expect(e.textureSize).toBe('4093x4093');
    expect(e.stitcherRecovered).toBe(true);
    const s = buildSolution({ id: 'stitcher-texture-too-large', title: 'x' }, e);
    expect(s.fault).toContain('TextureStitcherCannotFitException');
    expect(s.evidence).toContain('java_mobgirls:pigy');
    expect(s.evidence).toContain('4093x4093');
    expect(s.evidence).toContain('移除了所有资源包');
    expect(s.steps.join('\n')).toContain('java_mobgirls');
  });
});

describe('模组主类缺少无参构造函数（NoSuchMethodException: X.<init>()）', () => {
  it('判 mod_no_ctor，不判 KubeJS 脚本里的 Registry entry not present', () => {
    const log = [
      '[18:58:14] [modloading-worker-0/ERROR]: CustomJEI/common/gui/3d/renderer/create/register.js#9: Wrapped java.lang.NullPointerException: Registry entry not present: create:andesite_encased_shaft',
      '[18:58:14] [modloading-worker-0/ERROR]: java.lang.NullPointerException: Registry entry not present: create:andesite_encased_shaft',
      'Caused by: java.lang.NullPointerException: Registry entry not present: create:large_cogwheel',
      '\tat com.simibubi.create.foundation.config.ui.ConfigScreen.<clinit>(ConfigScreen.java:48)',
      '---- Minecraft Crash Report ----',
      'Description: Mod loading error has occurred',
      '-- MOD generaltools --',
      'Details:',
      '\tMod File: /D:/Minecraft/.minecraft/versions/X/mods/generaltoolsV1.5.4_1.20.1Forge.jar',
      '\tFailure message: General Tools (generaltools) has failed to load correctly',
      '\t\tjava.lang.NoSuchMethodException: com.c09nat.generaltools.GeneralTools.<init>()',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mod_no_ctor');
    expect(e.modId).toBe('generaltools');
    expect(e.noCtorClass).toBe('com.c09nat.generaltools.GeneralTools');
    expect(e.modJar).toBe('generaltoolsV1.5.4_1.20.1Forge.jar');
    const s = buildSolution({ id: 'mod-loading-failed', title: 'x' }, e);
    expect(s.fault).toContain('generaltools');
    expect(s.evidence).toContain('generaltoolsV1.5.4_1.20.1Forge.jar');
    expect(s.evidence).toContain('NoSuchMethodException');
    expect(s.steps[0]).toContain('generaltoolsV1.5.4_1.20.1Forge.jar');
    expect(s.fault).not.toContain('large_cogwheel');
  });
});

describe('Fabric Fix 列表同时要求前置 / Java / 换游戏版本', () => {
  it('缺前置 + Java 25 + HeroBot 与 26.3 不匹配，三项都要说，且 herobot 不重复', () => {
    const log = [
      '[04:16:03] [main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.20.1',
      '[04:16:03] [main/WARN]: Mod resolution failed',
      '[04:16:03] [main/ERROR]: Incompatible mods found!',
      'net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!',
      '确定了一种可能的解决方法，这样做可能会解决你的问题：',
      '\t - 安装 sodium，0.9.4+mc26.3 版本。',
      "\t - 将 'OpenJDK 64-Bit Server VM' (java) 21 替换为 25 及以上版本。",
      "\t - 将 模组 'HeroBot' (herobot) 1.21.11-1.4.3+v260315 替换为与这一模组兼容的 任意版本：",
      '\t\t - minecraft 26.3',
      '更多信息：',
      "\t - 模组 'Fabric API' (fabric-api) 0.169.0+26.3 需要 'OpenJDK 64-Bit Server VM' (java) 的 25 及以上版本，但已经安装了的版本 21 不对！",
      "\t - 模组 'HeroBot' (herobot) 1.21.11-1.4.3+v260315 需要 'Minecraft' (minecraft) 的 1.21.11 版本，但已经安装了的版本 26.3 不对！",
      "\t - 模组 'Iris' (iris) 1.12.3+mc26.3 需要 sodium 的 0.9.3- 及以上版本，但没有安装它！",
      "\t - 模组 'Sodium Extra' (sodium-extra) 0.9.7+mc26.3 需要 sodium 的 0.9.4+mc26.3 版本，但没有安装它！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('sodium');
    expect(Array.isArray(e.javaReqs) && e.javaReqs.length).toBeGreaterThan(0);
    expect(Array.isArray(e.mcMismatch) && e.mcMismatch.length).toBeGreaterThan(0);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.evidence).toContain('sodium');
    expect(s.evidence).toContain('Java 25');
    expect(s.evidence).toContain('HeroBot');
    expect(s.evidence).toContain('1.21.11');
    // herobot 在 Fix 段和更多信息段各出现一次，不能重复列
    expect(s.evidence.split('HeroBot').length).toBe(2);
    expect(s.steps.join('\n')).toContain('Java');
    expect(s.steps.join('\n')).toContain('1.21.11');
  });
});

describe('补丁模组缺前置类（Failed to register automatic subscribers）', () => {
  const log = [
    '[21:46:05] [main/INFO]: Found mod file [SBW] Suppressing-1.0.jar of type MOD with provider {mods folder locator at C:\\Users\\x\\mods}',
    '[21:46:14] [modloading-worker-0/ERROR]: Failed to register automatic subscribers. ModID: suppressingsbw, class ru.pi.suppressingsbw.SuppressingSBW',
    'java.lang.NoClassDefFoundError: com/atsuishio/superbwarfare/api/event/ProjectileHitEvent',
    '\tat net.minecraftforge.eventbus.EventBus.registerClass(EventBus.java:72)',
    'Caused by: java.lang.ClassNotFoundException: com.atsuishio.superbwarfare.api.event.ProjectileHitEvent',
    '---- Minecraft Crash Report ----',
    'Description: Mod loading error has occurred',
    '-- MOD suppressingsbw --',
    'Details:',
    '\tCaused by 0: java.lang.NoClassDefFoundError: com/atsuishio/superbwarfare/api/event/ProjectileHitEvent',
    '\t\tat java.lang.Class.getDeclaredMethods0(Native Method)',
    '\tMod File: /C:/Users/x/AppData/Roaming/red.ghs.axolotl/profiles/1.20.1-Forge 47.4.29/mods/[SBW] Suppressing-1.0.jar',
    '\tFailure message: SuppressingSBW (suppressingsbw) has failed to load correctly',
    '\tMod Version: 1.0',
    'OpenJDK exited with code : 1',
  ].join('\n');

  it('判 missing_class，并点名引用方模组与 jar，指出前置包没装', () => {
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.mcOwner).toBe('suppressingsbw');
    expect(e.mcOwnerJar).toBe('[SBW] Suppressing-1.0.jar');
    expect(e.mcPkgOnlyInError).toBe(true);
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).toContain('suppressingsbw');
    expect(s.evidence).toContain('Failed to register automatic subscribers');
    expect(s.evidence).toContain('ProjectileHitEvent');
    expect(s.steps[0]).toContain('[SBW] Suppressing-1.0.jar');
  });

  it('PC 日志里的 “initialized on device:” 不会被当成移动端', () => {
    const pc = [
      '[21:46:20] [Quantified-Vulkan-Isolated/INFO]: Vulkan initialized on device: Intel(R) Iris(R) Xe Graphics',
      'Operating System: Windows 11 (amd64) version 10.0',
      '[21:46:02] [main/INFO]: Loading Minecraft 1.20.1 with Forge 47.4.29',
    ].join('\n');
    expect(extractEntities(pc).mobile).toBe(false);
    const mob = [
      'Device: Xiaomi vermeer 23113RKC6C',
      'Android SDK: 36',
      'FCL Version Code: 1333',
    ].join('\n');
    expect(extractEntities(mob).mobile).toBe(true);
  });
});

describe('世界 tick 崩溃（ticking_world）不编造 LootModifierManager', () => {
  it('Fabric 客户端 Biome.shouldFreeze NPE：按真实 Caused by 与栈顶说明，不提 LootModifierManager', () => {
    const log = [
      '[17:02:08] [main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.20.1',
      '[17:06:25] [Server thread/ERROR]: Encountered an unexpected exception',
      'net.minecraft.ReportedException: Exception ticking world',
      '\tat knot//net.minecraft.server.MinecraftServer.tickChildren(MinecraftServer.java:1120)',
      'Caused by: java.lang.NullPointerException: Cannot invoke "net.minecraft.core.BlockPos.getY()" because "pos" is null',
      '\tat knot//net.minecraft.world.level.biome.Biome.shouldFreeze(Biome.java:217)',
      '\tat knot//net.minecraft.server.level.ServerLevel.tickPrecipitation(ServerLevel.java:596)',
      '\tat knot//net.minecraft.server.level.ServerLevel.tickChunk(ServerLevel.java:523)',
      '[17:06:25] [Render thread/ERROR]: Reported exception thrown!',
      'Caused by: java.lang.IllegalStateException: Close the existing render pass before performing additional commands',
      '\tat com.mojang.renderpearl.frontend.FrontendCommandEncoder.writeToTexture(FrontendCommandEncoder.java:338)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_world');
    expect(e.worldCause).toContain('NullPointerException');
    expect(e.worldCause).not.toContain('render pass');
    expect(e.worldFrame).toContain('Biome.shouldFreeze');
    const s = buildSolution({ id: 'ticking-world', title: 'x' }, e);
    expect(s.fault).not.toContain('LootModifierManager');
    expect(s.evidence).toContain('NullPointerException');
    expect(s.evidence).toContain('Biome.shouldFreeze');
    expect(s.evidence).not.toContain('LootModifierManager');
    expect(s.steps.join('\n')).not.toContain('Forge');
    expect(s.steps.join('\n')).toContain('Fabric Loader');
  });
});

describe('依赖版本高于上限（需要降级）', () => {
  it('tacztweaks 需要 tacz [1.1.8,1.1.9)，当前 1.2.0-hotfix：步骤要写降级', () => {
    const log = [
      '[15:46:27] [Render thread/FATAL] [net.neoforged.fml.ModLoader/CORE]: Error during pre-loading phase: Mod tacztweaks requires tacz 1.1.8 or above, and below 1.1.9',
      'Currently, tacz is 1.2.0-hotfix',
      '-- Mod loading issue for: tacztweaks --',
      '\tMod file: /D:/mods/tacz-tweaks-3.0.0-alpha.10+1.21.1-neoforge.jar',
      '\tFailure message: Mod tacztweaks requires tacz 1.1.8 or above, and below 1.1.9',
      '\t\tCurrently, tacz is 1.2.0-hotfix',
      "\tMod ID: 'tacz', Requested by: 'tacztweaks', Expected range: '[1.1.8,1.1.9)', Actual version: '1.2.0-hotfix'",
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    const all = s.steps.join('\n');
    expect(all).toContain('降级');
    expect(all).not.toContain('升级到同时满足');
    expect(s.evidence).toContain('1.1.8');
    expect(s.evidence).toContain('1.2.0-hotfix');
  });
});

describe('多处 Mixin 失败（同一模组两处）', () => {
  it('逐条列出 @Redirect 与 @Invoker 两处失败，不只讲最后一处', () => {
    const log = [
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [taczexpands.common.mixins.json:MixinAbstractGunItem] from phase [DEFAULT] in config [taczexpands.common.mixins.json] FAILED during APPLY',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Critical injection failure: @Redirect annotation on taczexpands$allowAttachmentType$redirect could not find any targets matching',
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [taczexpands.client.mixins.json:accessor.IAccessorFirstPersonRenderHandler] from phase [DEFAULT] in config [taczexpands.client.mixins.json] FAILED during APPLY',
      'Caused by: org.spongepowered.asm.mixin.gen.throwables.InvalidAccessorException: No candidates were found matching onItemChangedInSameSlot(Lnet/minecraft/world/item/ItemStack;)V in com/github/mcmodderanchor/simplebedrockmodel/v1/client/handler/FirstPersonRenderHandler for taczexpands$onItemChangedInSameSlot',
      '---- Minecraft Crash Report ----',
      '-- MOD tacz --',
      '-- MOD simplebedrockmodel --',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(Array.isArray(e.mixinFailures)).toBe(true);
    expect(e.mixinFailures.length).toBe(2);
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.fault).toContain('taczexpands');
    expect(s.fault).toContain('2 处');
    expect(s.evidence).toContain('allowAttachmentType');
    expect(s.evidence).toContain('onItemChangedInSameSlot');
    expect(s.steps.join('\n')).toContain('taczexpands');
  });
});

describe('原生库架构不匹配优先于 was loaded too early', () => {
  it('macOS arm64 跑 1.8.9：判 native_lib 而不是 mixin_early_load', () => {
    const log = [
      '[17:20:57] [main/ERROR]: Critical problem: mixins.oneconfig.json:VigilantMixin target gg.essential.vigilance.Vigilant was loaded too early.',
      '[17:20:59] [main/ERROR]: Unable to launch',
      "Caused by: java.lang.UnsatisfiedLinkError: /Users/x/Library/Application Support/red.ghs.axolotl/meta/natives/1.8.9-11.15.1.2318/liblwjgl.dylib: dlopen(/Users/x/Library/Application Support/red.ghs.axolotl/meta/natives/1.8.9-11.15.1.2318/liblwjgl.dylib, 0x0001): tried: '/Users/x/liblwjgl.dylib' (fat file, but missing compatible architecture (have 'i386,x86_64', need 'arm64e' or 'arm64e.v1' or 'arm64' or 'arm64'))",
      '\tat java.lang.ClassLoader$NativeLibrary.load(Native Method)',
      '\tat org.lwjgl.Sys.<clinit>(Sys.java:112)',
      '\tat net.minecraft.client.Minecraft.func_71386_F(Minecraft.java:2756)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_lib');
    expect(e.archMismatch).toBe(true);
    expect(e.libName).toBe('liblwjgl.dylib');
    const s = buildSolution({ id: 'unsatisfied-link-error', title: 'x' }, e);
    expect(s.fault).toContain('架构');
    expect(s.evidence).toContain('liblwjgl.dylib');
    expect(s.evidence).toContain('arm64');
    expect(s.steps.join('\n')).toContain('arm64');
  });

  it('只有 was loaded too early 时仍判 mixin_early_load，并带出 config/类名', () => {
    const log = '[17:20:57] [main] [mixin/ERROR]: Critical problem: mixins.oneconfig.json:VigilantMixin target gg.essential.vigilance.Vigilant was loaded too early.';
    const e = extractEntities(log);
    expect(e.type).toBe('mixin_early_load');
    expect(e.mixinConfig).toBe('mixins.oneconfig.json');
    expect(e.mixinName).toBe('VigilantMixin');
    expect(e.modId).toBe('oneconfig');
    expect(e.targetClass).toBe('gg.essential.vigilance.Vigilant');
  });
});

describe('companion plugin 缺类是非致命噪声（不能当成 missing_class）', () => {
  it('只有 Error loading companion plugin 的 ClassNotFoundException + 退出码 1：按 Mixin 插件失败处理，并保留最后输出的 jar', () => {
    const log = [
      '[21:53:43] [main/INFO]: Found mod file EuphoriaPatcher-1.10.5-r5.9.3-forge.jar of type MOD with provider {mods folder locator at D:\\MC\\mods}',
      '[21:53:51] [main/ERROR]: Error loading companion plugin class [com.bmt.kaleidoscope_world_liquor.mixins.smc.SMCMixinConfigPlugin] for mixin config [mixins.kaleidoscope_world_liquor.smc.json]. The plugin may be out of date:',
      'java.lang.ClassNotFoundException: com.bmt.kaleidoscope_world_liquor.mixins.smc.SMCMixinConfigPlugin',
      '\tat cpw.mods.cl.ModuleClassLoader.loadClass(ModuleClassLoader.java:141)',
      '[21:53:55] [main/INFO]: Initializing MixinExtras via com.llamalad7.mixinextras.service.MixinExtrasServiceImpl(version=0.5.5).',
      '[21:53:56] [main/INFO]: [com.euphoriapatches.euphoria_patcher.EuphoriaPatcher:<init>:58]: ',
      'Euphoria Patcher:',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.type).not.toBe('missing_class');
    expect(e.modId).toBe('kaleidoscope_world_liquor');
    expect(e.companionPlugin).toContain('SMCMixinConfigPlugin');
    expect(e.exitModJar).toBe('EuphoriaPatcher-1.10.5-r5.9.3-forge.jar');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.fault).toContain('kaleidoscope_world_liquor');
    expect(s.evidence).toContain('SMCMixinConfigPlugin');
    expect(s.steps.join(' ')).toContain('kaleidoscope_world_liquor');
  });

  it('真正 Caused by 的 ClassNotFoundException 仍判 missing_class', () => {
    const log = [
      '[18:58:08] [modloading-worker-0/ERROR]: Failed to register automatic subscribers. ModID: suppressingsbw, class ru.pi.suppressingsbw.SuppressingSBW',
      'java.lang.NoClassDefFoundError: com/atsuishio/superbwarfare/api/event/ProjectileHitEvent',
      'Caused by: java.lang.ClassNotFoundException: com.atsuishio.superbwarfare.api.event.ProjectileHitEvent',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
  });
});

describe('Mixin 找不到目标方法（目标类写成斜杠形式）', () => {
  it('目标类从 in net/caffeinemc/... 取全，并点名 Found mod file 里的目标模组 jar', () => {
    const log = [
      '[19:46:41] [main/INFO]: Found mod file "sodium-neoforge-0.6.13+mc1.21.1.jar" [locator: {mods folder locator at D:\\MC\\mods}]',
      '[19:48:42] [Render thread/FATAL] [mixin/]: Mixin apply for mod eclipticseasons failed eclipticseasons.mixins.json:compat.sodium.Mixin_ColorSource from mod eclipticseasons -> net.caffeinemc.mods.sodium.client.model.color.DefaultColorProviders$VanillaAdapter: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException Critical injection failure: @DirectInject annotation on eclipticseasons$getColorsForESLeaves could not find any targets matching \'getColors(Lnet/caffeinemc/mods/sodium/client/world/LevelSlice;Lnet/minecraft/core/BlockPos;)V\' in net/caffeinemc/mods/sodium/client/model/color/DefaultColorProviders$VanillaAdapter. No refMap loaded.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('eclipticseasons');
    expect(e.targetClass).toBe('net.caffeinemc.mods.sodium.client.model.color.DefaultColorProviders$VanillaAdapter');
    expect(e.mixinTargetJar).toBe('sodium-neoforge-0.6.13+mc1.21.1.jar');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.fault).toContain('sodium-neoforge-0.6.13+mc1.21.1.jar');
    expect(s.fault).toContain('getColors(…)');
    expect(s.fault).not.toContain('LevelSlice');
    expect(s.steps.join('\n')).toContain('sodium-neoforge-0.6.13+mc1.21.1.jar');
  });
});

describe('联网检查噪声不算启动失败原因', () => {
  it('退出码在 00_launcher_log.txt 中段（多文件拼接），日志只有 PKIX/更新检查噪声：判 process_exit', () => {
    // 真实日志有几千行正常输出：联网检查失败之后游戏仍在继续加载
    const filler = Array.from({ length: 200 }, (_, i) => `[1112月2026 18:46:${String(i % 60).padStart(2, '0')}.000] [Render thread/INFO] [EMI/]: [EMI] Baking recipes ${i}`).join('\n');
    const log = [
      '[2026-12-11 18:44:33] [WARNING]: Error while downloading: java.net.SocketTimeoutException: Read timed out',
      '# Process exited with status: exit code: 0xcfffffff',
      '[1112月2026 18:44:55.807] [Thread-4/INFO] [STDERR/]: [java.lang.Throwable:printStackTrace:651]: javax.net.ssl.SSLHandshakeException: PKIX path building failed: sun.security.provider.certpath.SunCertPathBuilderException: unable to find valid certification path to requested target',
      '[1112月2026 18:44:55.812] [Thread-4/INFO] [STDERR/]: [java.lang.Throwable:printStackTrace:651]: \tat java.base/sun.security.ssl.Alert.createSSLException(Alert.java:130)',
      '[1112月2026 18:44:55.900] [Quark Contributor Loading Thread/ERROR] [quark/]: Failed to load patreon information',
      'Caused by: sun.security.validator.ValidatorException: PKIX path building failed: sun.security.provider.certpath.SunCertPathBuilderException: unable to find valid certification path to requested target',
      '\tat java.base/sun.security.validator.PKIXValidator.doBuild(PKIXValidator.java:388)',
      filler,
      '[1112月2026 18:46:24.186] [Render thread/WARN] [Sodium-VertexConsumerTracker/]: Class com.mojang.blaze3d.vertex.VertexMultiConsumer$Double does not support optimized vertex writing code paths',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    expect(e.type).not.toBe('net_timeout');
    expect(e.exitCodeRaw).toBe('0xcfffffff');
  });

  it('多文件拼接时 condenseLog 保留中段的退出码行', () => {
    const filler = Array.from({ length: 3000 }, (_, i) => `[12:00:${String(i % 60).padStart(2, '0')}] [main/INFO]: filler line ${i}`).join('\n');
    const log = `head line\n# Process exited with status: exit code: 1\n${filler}`;
    const t = condenseLog(log, 20000);
    expect(t).toContain('# Process exited with status: exit code: 1');
  });
});

describe('NoSuchMethodError 点名调用方与目标模组的 jar', () => {
  it('Forge 1.12 栈帧无 jar 名时，从模组列表按 modid 找到两个 jar', () => {
    const log = [
      '\t| LCH   | hbm         | **.**.**.**           | NTM-CE-1.12.2-2.6.1.0.jar        | None      |',
      '\t| LCH   | hbmspace    | 0.9.2             | NTM-Space-1.12.2-0.9.2.jar       | None      |',
      'Description: Initializing game',
      '',
      'java.lang.NoSuchMethodError: com.hbm.render.model.BakedModelTransforms.forDeco(Lnet/minecraft/client/renderer/block/model/ItemCameraTransforms;)Lnet/minecraft/client/renderer/block/model/ItemCameraTransforms;',
      '\tat com.hbmspace.render.model.BlockAlgaeBakedModel.<init>(BlockAlgaeBakedModel.java:32)',
      '\tat com.hbmspace.main.ModEventHandlerClient.modelBaking(ModEventHandlerClient.java:84)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('linkage');
    expect(e.linkHostJar).toBe('NTM-Space-1.12.2-0.9.2.jar');
    expect(e.linkTargetJar).toBe('NTM-CE-1.12.2-2.6.1.0.jar');
    const s = buildSolution({ id: 'nosuchmethoderror', title: 'x' }, e);
    expect(s.fault).toContain('NTM-Space-1.12.2-0.9.2.jar');
    expect(s.fault).toContain('NTM-CE-1.12.2-2.6.1.0.jar');
    expect(s.evidence).toContain('forDeco(…)');
    expect(s.evidence).not.toContain('ItemCameraTransforms;)');
    expect(s.steps.join('\n')).toContain('NTM-Space-1.12.2-0.9.2.jar');
  });

  it('找不到 jar 时退回通用文案，不出现占位词', () => {
    const log = [
      'java.lang.NoSuchMethodError: some.mod.Api.run(I)V',
      '\tat some.caller.Impl.call(Impl.java:10)',
    ].join('\n');
    const e = extractEntities(log);
    const s = buildSolution({ id: 'nosuchmethoderror', title: 'x' }, e);
    expect(s.evidence).toContain('NoSuchMethodError');
    expect(s.evidence).not.toContain('目标类/');
    expect(s.fault).not.toContain('目标类');
  });
});

describe('游戏内点击 UI 时取不到注册项（Missing key in ResourceKey）', () => {
  it('取冒号后最内层 ResourceKey，并按崩溃阶段写成“当前数据包里不存在”', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: mouseClicked event handler',
      '',
      'java.lang.IllegalStateException: Missing key in ResourceKey[minecraft:root / minecraft:banner_pattern]: ResourceKey[minecraft:banner_pattern / hundred_years_war:english_sail_cross]',
      '\tat net.minecraft.core.Registry.m_257106_(Registry.java:151)',
      '\tat ydmsama.hundred_years_war.client.freecam.ui.BannerEditorUI.createPatternOptions(BannerEditorUI.java:660)',
      '\tat ydmsama.hundred_years_war.client.freecam.ui.BannerEditorUI.<init>(BannerEditorUI.java:68)',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('registry_object_missing');
    expect(e.regObject).toBe('hundred_years_war:english_sail_cross');
    expect(e.regInGame).toBe(true);
    const s = buildSolution({ id: 'npe-registry-object-missing', title: 'x' }, e);
    expect(s.fault).toContain('hundred_years_war:english_sail_cross');
    expect(s.fault).not.toContain('minecraft:banner_pattern');
    expect(s.fault).not.toContain('初始化');
    expect(s.evidence).toContain('mouseClicked event handler');
    expect(s.steps.join('\n')).not.toContain('命名空间 minecraft 是哪个模组');
  });

  it('启动期初始化里取不到时仍写“版本不配套”', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      '',
      'java.lang.IllegalStateException: Missing key in ResourceKey[minecraft:root / minecraft:block]: mymod:missing_block',
      '\tat mymod.core.Setup.init(Setup.java:40)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('registry_object_missing');
    expect(e.regObject).toBe('mymod:missing_block');
    expect(e.regInGame).toBe(false);
  });
});

describe('显卡驱动版本过低（Sodium 直接拒绝启动）', () => {
  it('识别 NVIDIA 驱动不兼容并给出更新驱动的步骤', () => {
    const log = [
      '[21:37:41] [main/INFO]: Found graphics adapter: AdapterInfo{vendor=NVIDIA, description=\'NVIDIA GeForce RTX 2060 with Max-Q Design\', adapterType=0x0000030B}',
      '[21:37:41] [main/ERROR]: The game failed to start because the currently installed NVIDIA Graphics Driver is not compatible.',
      '',
      'Installed version: 31.0.15.2756',
      'Required version: 536.23 (or newer)',
      '',
      'You must update your graphics card driver in order to continue.',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('gpu_driver_old');
    expect(e.gpuVendor).toBe('NVIDIA');
    expect(e.gpuDriverInstalled).toBe('31.0.15.2756');
    expect(e.gpuDriverRequired).toContain('536.23');
    expect(e.gpuName).toBe('NVIDIA GeForce RTX 2060 with Max-Q Design');
    const s = buildSolution({ id: 'opengl-general', title: 'x' }, e);
    expect(s.fault).toContain('驱动');
    expect(s.evidence).toContain('31.0.15.2756');
    expect(s.evidence).toContain('536.23');
    expect(s.steps.join('\n')).toContain('536.23');
    expect(s.steps.join('\n')).not.toContain('目标类');
  });

  it('没有 Installed/Required 行时不编造版本', () => {
    const log = '[main/ERROR]: The game failed to start because the currently installed AMD Graphics Driver is not compatible.';
    const e = extractEntities(log);
    expect(e.type).toBe('gpu_driver_old');
    expect(e.gpuVendor).toBe('AMD');
    const s = buildSolution({ id: 'opengl-general', title: 'x' }, e);
    expect(s.evidence).not.toContain('当前驱动版本');
    expect(s.steps.join('\n')).toContain('AMD');
  });
});

describe('ModLauncher 并发加载竞态（多个模组同时创建实例失败）', () => {
  it('Caused by 指向 LaunchPluginHandler 时不归咎单个模组，列出全部失败模组', () => {
    const log = [
      '[23:47:24] [modloading-worker-0/ERROR]: Failed to create mod instance. ModID: toms_storage, class com.tom.storagemod.StorageMod',
      'java.lang.BootstrapMethodError: java.util.ConcurrentModificationException',
      '\tat com.tom.storagemod.Content.<clinit>(Content.java:61)',
      'Caused by: java.util.ConcurrentModificationException',
      '\tat java.util.HashMap$HashIterator.nextNode(HashMap.java:1597)',
      '\tat cpw.mods.modlauncher.LaunchPluginHandler.computeLaunchPluginTransformerSet(LaunchPluginHandler.java:68)',
      '[23:47:24] [modloading-worker-0/ERROR]: Failed to create mod instance. ModID: dynamic_fps, class net.lostluma.dynamic_fps.impl.forge.DynamicFPSForgeMod',
      'java.lang.NoClassDefFoundError: Could not initialize class dynamic_fps.impl.config.DynamicFPSConfig',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('concurrent_mod');
    expect(e.concurrentLoaderRace).toBe(true);
    expect(e.concurrentFailedMods).toContain('toms_storage');
    expect(e.concurrentFailedMods).toContain('dynamic_fps');
    const s = buildSolution({ id: 'concurrentmodificationexception', title: 'x' }, e);
    expect(s.fault).toContain('ConcurrentModificationException');
    expect(s.evidence).toContain('LaunchPluginHandler');
    expect(s.evidence).toContain('dynamic_fps');
    expect(s.steps.join('\n')).toContain('二分法');
    expect(s.steps.join('\n')).not.toContain('只');
  });

  it('没有 LaunchPluginHandler 栈帧时仍按单个模组处理', () => {
    const log = [
      'java.util.ConcurrentModificationException',
      '\tat TRANSFORMER/examplemod@1.0.0/com.example.Worker.tick(Worker.java:10)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.concurrentLoaderRace).toBeFalsy();
    expect(e.concurrentMod).toBe('examplemod');
    const s = buildSolution({ id: 'concurrentmodificationexception', title: 'x' }, e);
    expect(s.fault).toContain('examplemod');
  });
});

describe('Mixin 回调签名不匹配（Invalid descriptor）', () => {
  it('优先取 InvalidInjectionException 而不是外层 MixinApplyError，并给出回调方法名', () => {
    const log = [
      'Mixin apply failed ldlib2.mixins.json:emi.RecipeScreenMixin -> dev.emi.emi.screen.RecipeScreen: org.spongepowered.asm.mixin.throwables.MixinApplyError',
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [ldlib2.mixins.json:emi.RecipeScreenMixin] from phase [DEFAULT] in config [ldlib2.mixins.json] FAILED during APPLY',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor on ldlib2.mixins.json:emi.RecipeScreenMixin->@Inject::ldlib2$mouseScrolled(DDDDLorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;)V',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.mixinException).toBe('InvalidInjectionException');
    expect(e.invalidDescriptor).toBe(true);
    expect(e.mixinCallback).toBe('ldlib2$mouseScrolled');
    expect(e.mixinDetail).toContain('Invalid descriptor');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.evidence).toContain('InvalidInjectionException');
    expect(s.evidence).toContain('ldlib2$mouseScrolled');
    expect(s.evidence).not.toContain('CallbackInfoReturnable;');
  });
});

describe('MobileGlues + ANGLE 原生崩溃（hs_err 覆盖模型解析错误）', () => {
  it('有 hs_err SIGSEGV 时模型 JSON 解析失败不抢主因，且从交错日志里找到真实崩溃帧', () => {
    const log = [
      '[23:32:09] [Worker-ResourceReload-3/ERROR]: Failed to load model bobsoriginiumdream:models/custom/rover3.json',
      'com.google.gson.JsonParseException: Invalid rotation 12.5 found, only -45/-22.5/0/22.5/45 allowed',
      '#  SIGSEGV (0xb) at pc=0x0000007775cc3710, pid=18204, tid=20829',
      '# Java VM: OpenJDK 64-Bit Server VM (17.0.10-internal+0-adhoc.runner.openjdk, mixed mode, linux-aarch64)',
      '# Problematic frame:',
      '# C[23:34:25] [Thread-26/INFO]: [EMI] Reloaded plugin from emiffect in 384ms',
      '# Problematic frame:',
      '# C  [libGLESv2_angle.so+0x268710]',
      'OpenJDK exited with code : 6',
      'Native frames: (J=compiled Java code, j=interpreted, Vv=VM code, C=native code)',
      'C  [libGLESv2_angle.so+0x268710]',
      'C  [libGLESv2_angle.so+0x103ee4]  GL_GetTexLevelParameteriv+0xd8',
      'C  [libmobileglues.so+0x330628]  glRenderbufferStorage+0x6c',
      'j  org.lwjgl.opengl.GL30C.glRenderbufferStorage(IIII)V+0 org.lwjgl',
      'j  xaero.common.graphics.ImprovedFramebuffer.renderbufferStorage(IIIII)V+25 xaerominimap@26.4.2',
      'Renderer: MobileGlues',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.mobileGlues).toBe(true);
    expect(e.nativeModule).toBe('libGLESv2_angle.so');
    expect(e.nativeOffset).toBe('0x268710');
    expect(e.angleCallerJar).toBe('xaerominimap');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'x' }, e);
    expect(s.fault).toContain('MobileGlues');
    expect(s.evidence).toContain('libGLESv2_angle.so');
    expect(s.evidence).toContain('xaerominimap');
    expect(s.steps.join('\n')).toContain('xaerominimap');
    expect(s.steps.join('\n')).not.toContain('模型');
  });

  it('没有 hs_err 时模型解析失败仍按 model_parse 处理', () => {
    const log = [
      '[23:32:09] [Worker-ResourceReload-3/ERROR]: Failed to load model example:models/a.json',
      'com.google.gson.JsonParseException: Invalid rotation 12.5 found, only -45/-22.5/0/22.5/45 allowed',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('model_parse');
  });
});

describe('缺类调用方与缺类同属一个模组（Exception in server tick loop 不是实体 tick）', () => {
  it('没有实体 tick 上下文时不判 ticking_entity，改判 missing_class 并点名调用方 jar', () => {
    const log = [
      'Description: Exception in server tick loop',
      'java.lang.ExceptionInInitializerError',
      '\tat knot//org.mtr.libraries.org.msgpack.core.MessageUnpacker.<clinit>(MessageUnpacker.java:151)',
      '\tat knot//org.mtr.core.simulation.FileLoader.readFile(FileLoader.java:159)',
      'Caused by: java.lang.RuntimeException: java.lang.ClassNotFoundException: org.mtr.libraries.org.msgpack.core.buffer.MessageBufferU',
      '\tat knot//org.mtr.libraries.org.msgpack.core.buffer.MessageBuffer.<clinit>(MessageBuffer.java:158)',
      '\t... 27 more',
      'Caused by: java.lang.ClassNotFoundException: org.mtr.libraries.org.msgpack.core.buffer.MessageBufferU',
      '\tat net.fabricmc.loader.impl.launch.knot.KnotClassDelegate.loadClass(KnotClassDelegate.java:240)',
      'OpenJDK exited with code : -1',
      'Found mod file "MTR-fabric-4.0.5+1.19.2.jar"',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.missingCallerPkg).toBe('org.mtr');
    expect(e.missingCallerMod).toBe('MTR-fabric-4.0.5+1.19.2');
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).toContain('MTR-fabric-4.0.5+1.19.2');
    expect(s.fault).toContain('MessageBufferU');
    expect(s.evidence).toContain('MessageUnpacker');
    expect(s.steps.join('\n')).toContain('MTR-fabric-4.0.5+1.19.2');
    expect(s.steps.join('\n')).not.toContain('前置模组');
  });

  it('有 Ticking entity 上下文时仍判 ticking_entity', () => {
    const log = [
      'Description: Ticking entity',
      '-- Entity being ticked --',
      'Entity Type: minecraft:pig',
      'at TRANSFORMER/examplemod@1.0.0/com.example.Pig.tick(Pig.java:10)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_entity');
  });
});

describe('Android/FCL 的 libc.so.6 ndlerror 警告不抢 Mixin 访问器失败', () => {
  it('后面有致命 Mixin 崩溃时，@Accessor 缺字段仍是主因并点名模组', () => {
    const log = [
      'Android SDK: 37',
      'FCL Version Code: 1336',
      'java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
      '[09:17:57] [Render thread/FATAL]: Mixin apply failed mixins.superbwarfare.json:GeoModelAccessor -> software.bernie.geckolib.model.GeoModel: org.spongepowered.asm.mixin.gen.throwables.InvalidAccessorException No candidates were found matching animTime:D in software/bernie/geckolib/model/GeoModel for mixins.superbwarfare.json:GeoModelAccessor->@Accessor[FIELD_GETTER]::getAnimTime()D',
      'Description: Initializing game',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('superbwarfare');
    expect(e.accessorField).toBe('animTime');
    expect(e.accessorTarget).toBe('software.bernie.geckolib.model.GeoModel');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.fault).toContain('superbwarfare');
    expect(s.fault).toContain('animTime');
    expect(s.evidence).toContain('GeoModel');
    expect(s.steps.join('\n')).toContain('superbwarfare');
  });

  it('没有后续致命崩溃时仍按 native_lib 处理', () => {
    const log = [
      'Android SDK: 37',
      'FCL Version Code: 1336',
      'java.lang.UnsatisfiedLinkError: Failed to dynamically load library: libc.so.6(error = undefined symbol: Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_lib');
    expect(e.libName).toBe('libc.so.6');
  });
});

describe('模组着色器编译失败压过启动期 was loaded too early', () => {
  it('was loaded too early（from owner）只是 WARN，最终崩溃是模组 ShaderProgram 编译失败', () => {
    const log = [
      '[22:28:02] [main/ERROR]: Critical problem: mixins.stellar_core_forge_asmmodparser.json:MixinASMModParser from owner stellar_core target net.minecraftforge.fml.common.discovery.asm.ASMModParser was loaded too early.',
      'Description: Initializing game',
      'java.lang.RuntimeException: Failed to compile shader: 0',
      '\tat team.cqr.cqrepoured.client.render.shader.ShaderProgram.<init>(ShaderProgram.java:50)',
      '\tat team.cqr.cqrepoured.client.init.CQRItemModels.registerItemModels(CQRItemModels.java:53)',
      'Suspected Mods: Chocolate Quest Repoured (cqrepoured)',
      '       | LCH   | cqrepoured                    | 2.8.0B                        | Chocolate_Quest_Repoured-1.12.2-2.8.0B.jar        | None',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shader');
    expect(e.shaderMod).toBe('cqrepoured');
    expect(e.shaderJar).toContain('Chocolate_Quest_Repoured');
    const s = buildSolution({ id: 'shader-compile-failed', title: 'x' }, e);
    expect(s.fault).toContain('cqrepoured');
    expect(s.evidence).toContain('Failed to compile shader');
  });

  it('没有着色器失败时 was loaded too early 仍按 mixin_early_load 并带模组名（from owner）', () => {
    const log = [
      'Critical problem: mixins.example.json:MixinFoo from owner examplemod target net.minecraft.Foo was loaded too early.',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin_early_load');
    expect(e.modId).toBe('examplemod');
    expect(e.targetClass).toBe('net.minecraft.Foo');
  });
});

describe('着色器编译失败：模组列表两种布局都能定位模组', () => {
  it('Forge 1.12 的 | 状态 | modid | 版本 | jar | 布局', () => {
    const log = [
      'Description: Initializing game',
      'java.lang.RuntimeException: Failed to compile shader: 0',
      '\tat team.cqr.cqrepoured.client.render.shader.ShaderProgram.<init>(ShaderProgram.java:50)',
      '\tat mio.Wrapper.main(Wrapper.java:21) [MioLaunchWrapper.jar:?]',
      '       | LCH   | cqrepoured                    | 2.8.0B                        | Chocolate_Quest_Repoured-1.12.2-2.8.0B.jar        | None',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shader');
    expect(e.shaderMod).toBe('cqrepoured');
    expect(e.shaderJar).toBe('Chocolate_Quest_Repoured-1.12.2-2.8.0B.jar');
    const s = buildSolution({ id: 'shader-compile-failed', title: 'x' }, e);
    expect(s.fault).toContain('cqrepoured');
  });

  it('启动器 jar 不会被当成模组', () => {
    const log = [
      'Description: Initializing game',
      'java.lang.RuntimeException: Failed to compile shader: 0',
      '\tat mio.Wrapper.main(Wrapper.java:21) [MioLaunchWrapper.jar:?]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('shader');
    expect(e.shaderMod || '').not.toContain('MioLaunchWrapper');
  });
});

describe('hs_err 的 JIT 帧是原版类时不把包名前缀当模组', () => {
  it('LightTexture 是 net.minecraft 原版类：文案点名原版并给驱动/渲染模组方案', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  EXCEPTION_ACCESS_VIOLATION (0xc0000005) at pc=0x00000202c60a9a53, pid=23456',
      '# Problematic frame:',
      '# J 74423 c2 net.minecraft.client.renderer.LightTexture.m_109881_(F)V minecraft@1.20.1 (831 bytes) @ 0x00000202c60a9a53',
      'Found mod file embeddium-0.3.31+mc1.20.1.jar of type MOD with provider {mods folder locator}',
      'Found mod file oculus-mc1.20.1-1.8.0.jar of type MOD with provider {mods folder locator}',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.jitFrame).toBe(true);
    expect(e.jitVanilla).toBe(true);
    expect(e.jitClass).toContain('net.minecraft.client.renderer.LightTexture');
    expect(e.jitTopPackage).toBeUndefined();
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.fault).toContain('原版');
    expect(s.fault).toContain('LightTexture');
    expect(s.evidence).toContain('原版类');
    expect(s.steps.join('\n')).not.toContain('先查 net 是哪个模组');
    expect(s.steps.join('\n')).toContain('不用去 mods 里找它');
    expect(s.steps.join('\n')).toContain('embeddium');
    expect(s.steps.join('\n')).toContain('oculus');
    expect(s.notes.join('\n')).toContain('原版 Minecraft');
  });

  it('模组类的 JIT 帧仍按模组给建议', () => {
    const log = [
      '# Problematic frame:',
      '# J 78924 c2 somepkg.client.state.Machine.tick(Lnet/minecraft/class_310;)V (902 bytes)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.jitVanilla).toBeUndefined();
    expect(e.jitTopPackage).toBe('somepkg');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'hs' }, e);
    expect(s.steps.join('\n')).toContain('somepkg 是哪个模组');
  });
});

describe('退出码 0xc0000005（Windows 访问违例）与“最后输出自 X”的准确性', () => {
  it('0xc0000005 按原生访问违例处理，不把加载器 jar 当模组', () => {
    const log = [
      '[01:40:34] [Render thread/INFO]: Created: 1024x512x0 minecraft:textures/atlas/shield_patterns.png-atlas',
      '[01:40:34] [Render thread/INFO]: Created: 8192x4096x4 minecraft:textures/atlas/blocks.png-atlas',
      '# Process exited with status: exit code: 0xc0000005',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    expect(e.exitModJar).toBeFalsy();
    const s = buildSolution({ id: 'process-exit', title: 'x' }, e);
    expect(s.fault).toContain('0xc0000005');
    expect(s.fault).toContain('Windows');
    expect(s.steps.join('\n')).toContain('hs_err');
    expect(s.steps.join('\n')).not.toContain('移出 mods');
    expect(s.notes.join('\n')).toContain('访问违例');
  });

  it('最后输出自 X 只认收尾的最后几行，且跳过 neoforge/forge/minecraft 等加载器 jar', () => {
    const log = [
      'Found mod file neoforge-26.1.2.130-universal.jar of type MOD with provider {mods folder locator}',
      'Found mod file examplemod-1.2.3.jar of type MOD with provider {mods folder locator}',
      '[01:40:33] [Worker-Main-17/WARN]: Missing texture references in model examplemod:item/foo:',
      '[01:40:33] [Worker-Main-17/WARN]: Missing texture references in model examplemod:item/bar:',
      '[01:40:34] [Render thread/INFO]: OpenAL initialized',
      '[01:40:34] [Render thread/INFO]: Sound engine started',
      '[01:40:34] [Render thread/INFO]: Created: 8192x4096x4 minecraft:textures/atlas/blocks.png-atlas',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    // examplemod 只出现在收尾行之前，不在最后几行里，不能被说成“最后输出自”
    expect(e.exitModJar || '').not.toContain('neoforge');
    expect(e.exitModJar || '').not.toContain('examplemod');
  });

  it('最后一行确实来自模组 jar 时仍然点名它', () => {
    const log = [
      'Found mod file EuphoriaPatcher-1.10.5-r5.9.3-forge.jar of type MOD with provider {mods folder locator}',
      '[21:53:56] [main/INFO]: [com.euphoriapatches.euphoria_patcher.EuphoriaPatcher:<init>:58]:',
      'Euphoria Patcher:',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    expect(e.exitModJar).toContain('EuphoriaPatcher');
  });
});

describe('本体/加载器被报成 [MISSING]（Sinytra Connector 场景）', () => {
  it('缺的是 minecraft/neoforge 时不建议安装本体，而是指 Connector', () => {
    const log = [
      '[01:21:31] [main/INFO]: Found mod file "org.sinytra.connector-2.0.0-beta.17+1.21.1-mod.jar" [locator: connector]',
      '[01:21:31] [main/ERROR]: Missing or unsupported mandatory dependencies:',
      "Mod ID: 'minecraft', Requested by: 'entityculling', Expected range: '[1.21.1,1.21.1]', Actual version: '[MISSING]'",
      "Mod ID: 'neoforge', Requested by: 'iceberg', Expected range: '[21.1.54,)', Actual version: '[MISSING]'",
      "Mod ID: 'minecraft', Requested by: 'ftblibrary', Expected range: '[1.21.1,)', Actual version: '[MISSING]'",
      '[01:21:31] [WARN] [FabricLoader/Resolution]: Mod resolution failed',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.depLoaderMissing).toBeTruthy();
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('Connector');
    expect(s.steps.join('\n')).not.toMatch(/一次装齐.*minecraft/);
    expect(s.steps.join('\n')).toContain('这不是真的缺前置');
    expect(s.steps.join('\n')).not.toContain('没用');
    expect(s.notes.join('\n')).toContain('不是真实缺失');
  });

  it('真实缺前置（缺的是普通模组）仍然给出安装清单', () => {
    const log = [
      '[main/ERROR]: Missing or unsupported mandatory dependencies:',
      "Mod ID: 'geckolib', Requested by: 'foo', Expected range: '[4.4,)', Actual version: '[MISSING]'",
      "Mod ID: 'architectury', Requested by: 'bar', Expected range: '[9,)', Actual version: '[MISSING]'",
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.depLoaderMissing).toBeFalsy();
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.steps.join('\n')).toMatch(/一次装齐：/);
    expect(s.steps.join('\n')).toContain('geckolib');
  });
});

describe('Fabric 中文缺前置（Fix 段 + 更多信息段）', () => {
  it('证据列出要求方，步骤用 Fix 给出的确切版本', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.20.1',
      '[main/INFO]: Fix: add [add:sodium 0.9.3+mc26.3 ([[0.9.3+mc26.3,0.9.3+mc26.3]])], remove [], replace []',
      '[main/ERROR]: Incompatible mods found!',
      '确定了一种可能的解决方法，这样做可能会解决你的问题：',
      '	 - 安装 sodium，0.9.3+mc26.3 版本。',
      '更多信息：',
      "	 - 模组 'Better Snow Coverage' (better-snow-coverage) 0.4.2+mc26.2 需要 sodium 的 任意版本，但没有安装它！",
      "	 - 模组 'Iris' (iris) 1.11.7+mc26.3 需要 sodium 的 任意 0.9.x 版本，但没有安装它！",
      "	 - 模组 'Reese's Sodium Options' (reeses-sodium-options) 2.2.6+mc26.3 需要 sodium 的 0.9.3+mc26.3 版本，但没有安装它！",
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('sodium');
    expect(Array.isArray(e.fixAdd) && e.fixAdd.join(' ')).toContain('sodium 0.9.3+mc26.3');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.steps[0]).toBe('一次装齐：sodium 0.9.3+mc26.3');
    expect(s.evidence).toContain('Better Snow Coverage');
    expect(s.evidence).toContain('Iris');
    expect(s.evidence).not.toContain('sodium 0.9.3+mc26.3）需要');
  });
});

describe('Fabric 模组同时要求更高 Loader 和更高 Fabric API', () => {
  it('两项都写进 fault 和 steps，evidence 来自日志原文', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 26.3 with Fabric Loader 0.19.5',
      '[main/WARN]: Mod resolution failed',
      '[main/ERROR]: Incompatible mods found!',
      'net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!',
      '确定了一种可能的解决方法，这样做可能会解决你的问题：',
      '	 - 将 模组 \'Rotten Flesh Smelt To Leather\' (rottenfleshtoleather) 1.7.9 替换为与这一模组兼容的 任意版本：',
      '		 - fabric-api 0.165.2+26.3',
      '		 - fabricloader 0.19.5',
      '更多信息：',
      '	 - 模组 \'Rotten Flesh Smelt To Leather\' (rottenfleshtoleather) 1.7.9 需要 模组 \'Fabric API\' (fabric-api) 的 0.169.0+26.3 及以上版本，但已经安装了的版本 0.165.2+26.3 不对！',
      '	 - 模组 \'Rotten Flesh Smelt To Leather\' (rottenfleshtoleather) 1.7.9 需要 模组 \'Fabric Loader\' (fabricloader) 的 0.20.1 及以上版本，但已经安装了的版本 0.19.5 不对！',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('loader_too_old');
    expect(e.loaderReqs.length).toBe(1);
    const s = buildSolution({ id: 'fabric-loader-too-old', title: 'x' }, e);
    expect(s.fault).toContain('0.20.1');
    expect(s.fault).toContain('0.169.0+26.3');
    expect(s.steps.join('\n')).toContain('Fabric API');
    expect(s.steps.join('\n')).toContain('rottenfleshtoleather');
    expect(s.evidence).toContain('0.165.2+26.3');
    expect(s.evidence).toContain('0.19.5');
  });
});

describe('模组自带库缺类（调用方与缺类同包）', () => {
  it('不猜测 jar 损坏或下载中断，只说日志能确认的事实', () => {
    const log = [
      '[21:43:30] [main/INFO]: Found mod file "MTR-fabric-4.0.5+1.20.1.jar" [locator: {mods folder locator at mods}, reader: mod manifest]',
      '\t- mtr 4.0.5',
      '[21:44:37] [Server thread/INFO]: [STDERR]: java.lang.ClassNotFoundException: org.mtr.libraries.org.msgpack.core.buffer.MessageBufferU',
      '[21:44:38] [Server thread/ERROR]: This crash report has been saved to: /storage/emulated/0/FCL/.minecraft/versions/1.20.1-Fabric/crash-reports/crash-2026-12-09_21.44.38-server.txt',
      '---- Minecraft Crash Report ----',
      'Description: Exception in server tick loop',
      'java.lang.ExceptionInInitializerError',
      '\tat knot//org.mtr.libraries.org.msgpack.core.MessageUnpacker.<clinit>(MessageUnpacker.java:151) ~[MTR-fabric-4.0.5+1.20.1.jar:?]',
      'Caused by: java.lang.RuntimeException: java.lang.ClassNotFoundException: org.mtr.libraries.org.msgpack.core.buffer.MessageBufferU',
      '\tat org.mtr.libraries.org.msgpack.core.buffer.MessageBuffer.<clinit>(MessageBuffer.java:158) ~[MTR-fabric-4.0.5+1.20.1.jar:?]',
      'Caused by: java.lang.ClassNotFoundException: org.mtr.libraries.org.msgpack.core.buffer.MessageBufferU',
      '\tat jdk.internal.loader.BuiltinClassLoader.loadClass(Unknown Source) ~[?:?]',
      '\tat org.mtr.libraries.org.msgpack.core.buffer.MessageBuffer.<clinit>(MessageBuffer.java:144) ~[MTR-fabric-4.0.5+1.20.1.jar:?]',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).toContain('MessageBufferU');
    expect(s.fault).toMatch(/mtr/i);
    expect(s.steps[0]).toContain('从 mods 移出去');
    expect(s.steps.join('\n')).toContain('重新下载');
    expect(s.notes.join('\n')).not.toMatch(/下载中断|旧版本残留|版本对不上/);
  });
});

describe('OptiFine 已加载时出现 net.minecraft 类找不到', () => {
  it('指向转换器链并保留因果不确定性，不排他判成客户端损坏', () => {
    const log = [
      '[12:05:13] [main/INFO]: OptiFineTransformationService.transformers',
      "[12:05:16] [main/INFO]: Launching target 'forgeclient' with arguments [--version, 1.20.1-Forge-OptiFine, --gameDir, /storage/emulated/0/FCL/.minecraft/versions/1.20.1-Forge-OptiFine]",
      '[12:05:16] [main/FATAL]: Failed to find class net/minecraft/server/packs/resources/ResourceManagerReloadListener',
      'java.lang.ClassNotFoundException: net.minecraft.server.packs.resources.ResourceManagerReloadListener',
      '\tat cpw.mods.cl.ModuleClassLoader.loadClass(ModuleClassLoader.java:141) ~[securejarhandler-2.1.10.jar:?]',
      '[12:05:16] [main/FATAL]: Failed to find class net/minecraft/world/level/LevelHeightAccessor',
      '[12:05:16] [main/FATAL]: Failed to find class net/minecraft/world/entity/Display',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.classTransformers[0].name).toBe('OptiFineTransformationService');
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).toContain('ResourceManagerReloadListener');
    expect(s.fault).not.toContain('OptiFineTransformationService');
    expect(s.evidence).toContain('OptiFineTransformationService');
    expect(s.evidence).toContain('不能单独证明');
    expect(s.evidence).toContain('3 处');
    expect(s.steps.join('\n')).toContain('OptiFine');
    expect(s.steps.join('\n')).toContain('1.20.1');
    expect(s.notes.join('\n')).toContain('不等于因果');
    expect(s.fault).not.toContain('客户端 jar 不完整');
  });
});

describe('启动时帧缓冲不完整（GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT）', () => {
  it('指出渲染器问题而不是说日志没有异常正文', () => {
    const log = [
      '[12:06:54] [Render thread/INFO]: OpenGL debug message: id=82, source=API, type=ERROR, severity=HIGH, message=\'Error:glTexImage2D::<format>, <type> and <internalformat> are not a valid combination\'',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.RuntimeException: GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT',
      '\tat com.mojang.blaze3d.pipeline.RenderTarget.m_83949_(RenderTarget.java:162) ~[client-1.20.1.jar:?] {re:classloading}',
      '\tat com.mojang.blaze3d.pipeline.MainTarget.<init>(MainTarget.java:25) ~[client-1.20.1.jar:?] {re:classloading}',
      'Backend API: Mali-G68 MC4 (SFPEW 26.08-dev) GL version 4.5 SFPEW 26.08-dev (OpenGL ES 3.2), ARM (SFPEW: MobileGL-Dev)',
      '#@!@# Game crashed! Crash report saved to: #@!@# /storage/emulated/0/FCL/.minecraft/versions/MTR/crash-reports/crash-2026-12-05_12.06.55-client.txt',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('gl_framebuffer_attachment');
    expect(e.glFbIncomplete).toBe(true);
    const s = buildSolution({ id: 'gl-framebuffer-incomplete-attachment', title: 'x' }, e);
    expect(s.fault).toContain('GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT');
    expect(s.evidence).toContain('SFPEW');
    expect(s.evidence).toContain('Initializing game');
    expect(s.steps[0]).toContain('Krypton');
    expect(s.fault).not.toContain('详细原因写在崩溃报告里');
  });
});

describe('原生内存分配失败（native_oom）', () => {
  it('建议的内存必须明显小于当前 -Xmx，且按平台给改法', () => {
    const log = [
      '# Native memory allocation (mmap) failed to map 1447034880 bytes. Error detail: G1 virtual space',
      '#   Decrease Java heap size (-Xmx/-Xms)',
      'Command Line: -Djava.library.path=C:\\Users\\abc\\AppData\\Roaming\\red.ghs.axolotl\\meta\\natives\\1.21.1-0.19.1',
      'jvm_args: -Xmx7884M -Xms256M',
      'Memory: system-wide physical 15740M (2088M free)',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_oom');
    expect(e.totalMB).toBe(15740);
    expect(e.xmxMB).toBe(7884);
    const s = buildSolution({ id: 'out-of-memory-native', title: 'x' }, e);
    const m = s.steps[0].match(/从 (\d+)M 调小/);
    expect(m).toBeTruthy();
    expect(Number(m[1])).toBe(7884);
    expect(s.steps[0]).toContain('总内存的一半');
    expect(s.steps[0]).toContain('-Xmx');
  });
});

describe('Mixin 插件没实现 IMixinConfigPlugin 接口方法（AbstractMethodError）', () => {
  it('指出模组与当前 Mixin API 不兼容，并带上同一日志里缺的前置类', () => {
    const log = [
      '[09:26:51] [main/INFO]: Calling tweak TconEvoCoreMod',
      '[09:26:51] [main/ERROR]: Error registering transformer class $wrapper.xyz.phanta.tconevo.coremod.TconEvoClassTransformer',
      'java.lang.reflect.InvocationTargetException',
      '\tat top.outlands.foundation.TransformerDelegate.lambda$fillTransformerHolder$2(TransformerDelegate.java:182)',
      'Caused by: java.lang.NoClassDefFoundError: st/evening/mc/prelude/asm/SafeClassWriter',
      '\tat $wrapper.xyz.phanta.tconevo.coremod.TconEvoClassTransformer.<init>(Unknown Source)',
      'Caused by: java.lang.ClassNotFoundException: st.evening.mc.prelude.asm.SafeClassWriter',
      '[09:26:51] [main/FATAL]: Unable to launch',
      "java.lang.AbstractMethodError: Receiver class xyz.phanta.tconevo.mixin.TconEvoCompatMixinPlugin does not define or inherit an implementation of the resolved method 'abstract void onLoad(java.lang.String)' of interface org.spongepowered.asm.mixin.extensibility.IMixinConfigPlugin.",
      '\tat org.spongepowered.asm.mixin.transformer.PluginHandle.onLoad(PluginHandle.java:119)',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin_plugin_abstract');
    expect(e.absPluginMod).toBe('tconevo');
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).toContain('tconevo');
    expect(s.fault).toContain('onLoad');
    expect(s.fault).not.toContain('abstract void');
    expect(s.evidence).toContain('IMixinConfigPlugin');
    expect(s.evidence).toContain('SafeClassWriter');
    expect(s.steps[0]).toContain('tconevo');
    expect(s.steps.join('\n')).toContain('prelude');
  });
});

describe('按键回调在未进世界时发送网络包触发 NPE', () => {
  it('从 KeyMapping 栈帧找到发按键的模组并给出可执行步骤', () => {
    const log = [
      'Description: Unexpected error',
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.client.multiplayer.ClientPacketListener.m_104910_()" because the return value of "net.minecraft.client.Minecraft.m_91403_()" is null',
      '\tat net.minecraftforge.network.simple.SimpleChannel.sendToServer(SimpleChannel.java:87)',
      '\tat net.pasterdream.init.PasterdreamModKeyMappings$2.m_7249_(PasterdreamModKeyMappings.java:44)',
      '\tat net.minecraft.client.KeyMapping.m_90837_(KeyMapping.java:54)',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('keymapping_npe');
    expect(e.keyModId).toBe('pasterdream');
    const s = buildSolution({ id: 'null-pointer-exception', title: 'x' }, e);
    expect(s.fault).toContain('pasterdream');
    expect(s.evidence).toContain('m_91403_()');
    expect(s.steps[0]).toContain('mods');
  });
});

describe('Invalid maximum heap size（JVM 拒绝堆上限参数）', () => {
  it('指出 JVM 拒绝参数，不无依据断言 32 位 Java，并给出降内存和核对运行时两条路', () => {
    const log = [
      '# Minecraft launcher log started at 2026-12-08 11:08:52',
      '# Instance: Mirasites-BrokenMemories v1.4.1',
      '',
      'Invalid maximum heap size: -Xmx8396M',
      'The specified size exceeds the maximum representable size.',
      '',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_option_invalid');
    expect(e.jvmHeapInvalid).toBe(true);
    const s = buildSolution({ id: 'jvm-option-invalid', title: 'x' }, e);
    expect(s.fault).toContain('JVM 拒绝内存上限参数');
    expect(s.fault).not.toContain('32 位');
    expect(s.evidence).toContain('Invalid maximum heap size');
    expect(s.evidence).toContain('不能据此断定 Java 位数');
    expect(s.steps[0]).toContain('临时降到较小值');
    expect(s.steps[1]).toContain('运行时');
  });
});

describe('Suspected Mods 有多个（调用方 + 被调用方）', () => {
  it('指向栈里真正发起调用的那个模组，并用 Suspected Mods 里的 modid', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Time: 2026-12-05 16:11:22',
      'Description: Rendering entity in world',
      '',
      'java.lang.IndexOutOfBoundsException: null',
      '\tat it.unimi.dsi.fastutil.objects.ObjectLists$EmptyList.get(ObjectLists.java:66) ~[fastutil-8.5.9.jar%23110!/:?] {}',
      '\tat com.github.tartaricacid.touhoulittlemaid.geckolib3.util.RenderUtils.prepMatrixForLocator(RenderUtils.java:72) ~[touhoulittlemaid-1.5.3-forge+mc1.20.1.jar%23812!/:1.5.3-forge+mc1.20.1]',
      '\tat org.heike233.chapterofyuusha3.comm.compat.touhoulittlemaid.client.layer.MaidHaloGeckoLayer.render(MaidHaloGeckoLayer.java:51) ~[chapter-of-yuusha-3-core-1.3.10.3-fix8-SNAPSHOT.jar%23566!/:**.**.**.**-fix8-SNAPSHOT]',
      '-- Head --',
      'Thread: Render thread',
      'Suspected Mods: ',
      '\tTouhou Little Maid (touhou_little_maid), Version: 1.5.3-forge+mc1.20.1',
      '\t\tat TRANSFORMER/touhou_little_maid@1.5.3-forge+mc1.20.1/com.github.tartaricacid.touhoulittlemaid.geckolib3.util.RenderUtils.prepMatrixForLocator(RenderUtils.java:72)',
      '',
      '\tChapter of Yuusha 3 Core (chapter_of_yuusha_3_core), Version: **.**.**.**-fix8-SNAPSHOT',
      '\t\tat TRANSFORMER/chapter_of_yuusha_3_core@**.**.**.**-fix8-SNAPSHOT/org.heike233.chapterofyuusha3.comm.compat.touhoulittlemaid.client.layer.MaidHaloGeckoLayer.render(MaidHaloGeckoLayer.java:51)',
      'Stacktrace:',
      '\tat it.unimi.dsi.fastutil.objects.ObjectLists$EmptyList.get(ObjectLists.java:66) ~[fastutil-8.5.9.jar%23110!/:?] {}',
      '\tat com.github.tartaricacid.touhoulittlemaid.geckolib3.util.RenderUtils.prepMatrixForLocator(RenderUtils.java:72) ~[touhoulittlemaid-1.5.3-forge+mc1.20.1.jar%23812!/:1.5.3-forge+mc1.20.1]',
      '\tat org.heike233.chapterofyuusha3.comm.compat.touhoulittlemaid.client.layer.MaidHaloGeckoLayer.render(MaidHaloGeckoLayer.java:51) ~[chapter-of-yuusha-3-core-1.3.10.3-fix8-SNAPSHOT.jar%23566!/:**.**.**.**-fix8-SNAPSHOT]',
      '-- System Details --',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('suspected_mod');
    expect(e.multiSuspected).toBe(true);
    expect(e.frameMod).toBe('chapter_of_yuusha_3_core');
    expect(e.frameModCallee).toBe('touhou_little_maid');
    expect(e.frameModClass).toContain('MaidHaloGeckoLayer');
    const s = buildSolution({ id: 'illegalargumentexception', title: 'x' }, e);
    expect(s.fault).toContain('chapter_of_yuusha_3_core');
    expect(s.fault).not.toContain('chapter-of-yuusha');
    expect(s.evidence).toContain('IndexOutOfBoundsException');
    expect(s.evidence).not.toContain('异常：null');
    expect(s.evidence).not.toContain('代码');
    expect(s.steps[0]).toContain('chapter_of_yuusha_3_core');
  });
});

describe('zip_corrupt 在 scanMods 阶段抛出', () => {
  it('证据带上扫描阶段和退出码，步骤给出逐个 jar 定位的方法', () => {
    const log = [
      'java.lang.reflect.InvocationTargetException',
      '\tat java.base/jdk.internal.reflect.NativeMethodAccessorImpl.invoke0(Native Method)',
      '\tat mio.Wrapper.main(Wrapper.java:21)',
      'Caused by: cpw.mods.niofs.union.UnionFileSystem$UncheckedIOException: java.util.zip.ZipException: zip END header not found',
      'Caused by: java.util.zip.ZipException: zip END header not found',
      '\tat jdk.zipfs/jdk.nio.zipfs.ZipFileSystem.findEND(Unknown Source)',
      '\tat MC-BOOTSTRAP/fmlloader@1.19.2-43.5.2/net.minecraftforge.fml.loading.moddiscovery.AbstractJarFileModLocator.scanMods(AbstractJarFileModLocator.java:19)',
      '\tat MC-BOOTSTRAP/fmlloader@1.19.2-43.5.2/net.minecraftforge.fml.loading.FMLLoader.beginModScan(FMLLoader.java:175)',
      '',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('zip_corrupt');
    expect(e.zipScan).toBe(true);
    expect(e.exitCode).toBe(1);
    const s = buildSolution({ id: 'zip-end-header', title: 'x' }, e);
    expect(s.evidence).toContain('scanMods');
    expect(s.evidence).toContain('退出码 1');
    expect(s.steps.join(' ')).toContain('分批移出 jar');
  });
});

describe('资源包/数据包单个 JSON 文件解析失败不应判 config_parse', () => {
  it('动画文件与数据包文件解析失败、游戏继续运行时，不输出 config_parse', () => {
    const log = [
      '[15:32:27] [Render thread/ERROR]: [NoN Animation] Failed to load sound cues animationframework:geckolib/animations/afw/reverse_cowgirl/reverse_cowgirl.p1_player1_top.animation.json',
      'com.google.gson.JsonSyntaxException: com.google.gson.stream.MalformedJsonException: Use JsonReader.setStrictness(Strictness.LENIENT) to accept malformed JSON at line 259 column 2 path $',
      '\tat com.google.gson.internal.Streams.parse(Streams.java:58)',
      '\tat java.base/java.lang.reflect.Method.invoke(Unknown Source)',
      '\tat mio.Wrapper.main(Wrapper.java:21)',
      'Caused by: com.google.gson.stream.MalformedJsonException: Use JsonReader.setStrictness(Strictness.LENIENT) to accept malformed JSON at line 259 column 2 path $',
      '\tat com.google.gson.stream.JsonReader.syntaxError(JsonReader.java:1564)',
      '[15:32:16] [Worker-ResourceReload-3/INFO]: [STDERR]: com.google.gson.JsonSyntaxException: java.lang.IllegalStateException: Not a JSON Object: [{"effect":"reactiveimpact"}]',
      "[15:35:39] [Worker-ResourceReload-0/ERROR]: Couldn't parse data file 'ngp:recipes/misc/gender_tonic_female' from 'ngp:advancement/recipes/misc/gender_tonic_female.json': DataResult.Error['Failed to parse']",
      '[15:35:39] [Render thread/INFO]: Loaded 1698 recipes',
      '[15:35:39] [Render thread/INFO]: Loaded 1746 advancements',
      '[15:36:00] [Render thread/INFO]: Starting integrated minecraft server version 1.20.1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).not.toBe('config_parse');
    expect(e.type).toBeUndefined();
  });

  it('真正的 ConfigLoadingException 仍然判 config_parse', () => {
    const log = [
      'cpw.mods.modlauncher.api.LaunchHandlerService$ServiceException: Failed to load config',
      'Caused by: net.minecraftforge.fml.config.ConfigFileTypeHandler$ConfigLoadingException: Failed loading config file mymod-common.toml of type COMMON for modid mymod',
      '\tat net.minecraftforge.fml.config.ConfigFileTypeHandler.lambda$reader$1(ConfigFileTypeHandler.java:58)',
      'Caused by: java.lang.IllegalArgumentException: Invalid TOML',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('config_parse');
  });
});

describe('gpu_driver_old 字段补全', () => {
  it('e.type 先被设成 native_lib 时，驱动不兼容仍要覆盖类型并提取厂商/型号/版本', () => {
    const log = [
      '[13:56:38] [main/INFO]: Found graphics adapter: AdapterInfo{vendor=INTEL, description=\'Intel(R) HD Graphics 2500\', adapterType=0x0000000B, openglIcdFilePath=\'ig7icd64.dll\', openglIcdVersion=10.18.10.5059}',
      '[13:57:23] [Render thread/ERROR]: The game failed to start because the currently installed Intel Graphics Driver is not compatible.',
      'Installed version: 10.18.10.5059',
      'Required version: 10.18.10.5161 (or newer)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('gpu_driver_old');
    expect(e.gpuVendor).toBe('Intel');
    expect(e.gpuName).toBe('Intel(R) HD Graphics 2500');
    expect(e.gpuDriverInstalled).toBe('10.18.10.5059');
    expect(e.gpuDriverRequired).toBe('10.18.10.5161 (or newer)');
    const s = buildSolution({ id: 'opengl-general', title: 'x' }, e);
    expect(s.fault).toContain('Intel 显卡驱动版本过低');
    expect(s.fault).not.toContain('显卡 显卡驱动');
    expect(s.steps.join(' ')).toContain('10.18.10.5161');
  });
});

describe('Invalid descriptor 且带 from mod 的 mixin 描述', () => {
  it('能提取回调方法并说明签名不匹配', () => {
    const log = [
      '[18:10:03] [Render thread/ERROR]: Mixin apply for mod voicechat-names failed voicechat-names.mixins.json:GroupChatManagerMixin from mod voicechat-names -> de.maxhenkel.voicechat.voice.client.GroupChatManager: org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException Invalid descriptor',
      'org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: Invalid descriptor on voicechat-names.mixins.json:GroupChatManagerMixin from mod voicechat-names->@Inject::voicechatNames$sortSpeakingFirst(ZLorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;)V! Expected',
      '\tat org.spongepowered.asm.mixin.injection.callback.CallbackInjector.inject(CallbackInjector.java:563)',
      'Caused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [voicechat-names.mixins.json:GroupChatManagerMixin from mod voicechat-names] from phase [DEFAULT] in config [voicechat-names.mixins.json]',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('voicechat-names');
    expect(e.invalidDescriptor).toBe(true);
    expect(e.mixinCallback).toBe('voicechatNames$sortSpeakingFirst');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.steps[0]).toContain('方法签名对不上');
    expect(s.steps[0]).not.toMatch(/^voicechat-names 的 GroupChatManagerMixin（目标/);
  });
});

describe('loader_class_missing 带 Unknown module 证据', () => {
  it('指出模块路径上的 jar 缺失，并给出 libraries 定位步骤', () => {
    const log = [
      'Java argument: -p',
      'Java argument: /storage/emulated/0/FCL/.minecraft/libraries/cpw/mods/bootstraplauncher/1.1.2/bootstraplauncher-1.1.2.jar:/storage/emulated/0/FCL/.minecraft/libraries/cpw/mods/securejarhandler/2.1.10/securejarhandler-2.1.10.jar',
      'WARNING: Unknown module: cpw.mods.bootstraplauncher specified to --add-exports',
      'WARNING: Unknown module: cpw.mods.securejarhandler specified to --add-exports',
      'java.lang.ClassNotFoundException: cpw.mods.bootstraplauncher.BootstrapLauncher',
      '\tat java.base/jdk.internal.loader.BuiltinClassLoader.loadClass(BuiltinClassLoader.java:580)',
      '\tat mio.Wrapper.main(Wrapper.java:12)',
      'Java argument: -Djava.library.path=/data/user/0/com.tungsten.fcl/app_runtime/java/jre25/lib',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('loader_class_missing');
    expect(e.loaderModuleMissing).toBe('cpw.mods.bootstraplauncher');
    expect(e.loaderModuleJar).toBe('bootstraplauncher-1.1.2.jar');
    expect(e.loaderJre).toBe('jre25');
    const s = buildSolution({ id: 'loader-entry-class-missing', title: 'x' }, e);
    expect(s.evidence).toContain('bootstraplauncher-1.1.2.jar');
    expect(s.evidence).toContain('Unknown module');
    expect(s.steps.join(' ')).toContain('bootstraplauncher-1.1.2.jar');
  });
});

describe('env_version_mismatch 多条依赖要求', () => {
  it('已安装版本带 / 时也能匹配，并列出全部要求', () => {
    const log = [
      '[07:49:06] [main/ERROR]: Incompatible mods found!',
      '更多信息：',
      " - 模组 'NaturesHeir' (naturesheir) 0.5.2 需要 模组 'NeedsOfNature' (needsofnature) 的 1.5.2 及以上版本，但已经安装了的版本 1.3.1 不对！",
      " - 模组 'Natural Relationships' (noncreatureaffinity) 1.4.19+1.21.11 需要 模组 'Fabric API' (fabric-api) 的 0.141.6 及以上版本，但已经安装了的版本 0.141.4+1.21.11/0.141.3+1.21.11 不对！",
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('env_version_mismatch');
    expect(e.reqs.length).toBe(2);
    expect(e.reqs[1].targetId).toBe('fabric-api');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.evidence).toContain('noncreatureaffinity');
    expect(s.evidence).toContain('0.141.4+1.21.11/0.141.3+1.21.11');
    expect(s.steps.join(' ')).toContain('Fabric API');
  });
});

describe('MixinPreProcessorException Attach error（兼容补丁引用目标模组已删除的类）', () => {
  it('定位到真正的失败 Mixin，而不是 WARN 里的 target not found', () => {
    const log = [
      '[16:22:34] [main/WARN]: @Mixin target net.dries007.tfc.common.blocks.wood.TFCLeavesBlock was not found moreculling.neoforge.mixins.json:compat.TFCLeavesBlockMixin from mod moreculling',
      '[16:23:23] [Render thread/ERROR] [net.minecraft.client.Minecraft/FATAL]: Unreported exception thrown!',
      'org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered',
      '\tat org.spongepowered.asm.mixin.transformer.MixinProcessor.applyMixins(MixinProcessor.java:381)',
      'Caused by: org.spongepowered.asm.mixin.transformer.throwables.MixinPreProcessorException: Attach error for mixins.iris.compat.sodium.json:MixinRenderSectionManager from mod iris during activity: [Transform -> Method iris$disableFogOcclusion(Lnet/caffeinemc/mods/sodium/client/gui/SodiumGameOptions$PerformanceSettings;)Z]',
      '\tat org.spongepowered.asm.mixin.transformer.MixinPreProcessorStandard.attach(MixinPreProcessorStandard.java:313)',
      'Caused by: java.lang.ClassNotFoundException: net.caffeinemc.mods.sodium.client.gui.SodiumGameOptions$PerformanceSettings',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('iris');
    expect(e.mixinName).toBe('MixinRenderSectionManager');
    expect(e.mixinMissingRefClass).toBe('net.caffeinemc.mods.sodium.client.gui.SodiumGameOptions$PerformanceSettings');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.fault).toContain('iris');
    expect(s.fault).toContain('sodium');
    expect(s.fault).not.toContain('caffeinemc');
    expect(s.evidence).toContain('SodiumGameOptions$PerformanceSettings');
    expect(s.evidence).not.toContain('TFCLeavesBlockMixin');
    expect(s.steps.join(' ')).toContain('更新到与当前 sodium 版本配套');
  });
});

describe('Forge Failure message 同时有缺失和版本不符', () => {
  it('fault 同时提到缺失依赖，版本段带 Minecraft 前缀也能解析', () => {
    const log = [
      'Description: Mod loading error has occurred',
      'java.lang.Exception: Mod Loading has failed',
      '-- MOD irons_spellbooks --',
      'Details:',
      '\tFailure message: Mod irons_spellbooks requires geckolib 1.20.1:4.8.2 or above',
      '\t\tCurrently, geckolib is not installed',
      '-- MOD irons_spellbooks --',
      'Details:',
      '\tFailure message: Mod irons_spellbooks requires irons_lib 1.20.1-2 or above, and below 1.20.1-3',
      '\t\tCurrently, irons_lib is not installed',
      '-- MOD flywheel --',
      'Details:',
      '\tFailure message: Mod flywheel requires sodium 0.6.0-beta.2 or above',
      '\t\tCurrently, sodium is 0.5.3',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    expect(e.fmRows.length).toBe(3);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('sodium');
    expect(s.fault).toContain('geckolib');
    expect(s.fault).toContain('irons_lib');
    expect(s.evidence).toContain('大于等于 1.20.1:4.8.2');
    expect(s.steps.join(' ')).toContain('安装 geckolib');
    expect(s.steps.join(' ')).toContain('安装 irons_lib');
  });
});

describe('Fabric NEG_HARD_DEP 带 conflicting version', () => {
  it('证据用真正安装的版本，步骤采用日志给出的 replace 方案', () => {
    const log = [
      '[21:09:59] [main/INFO]: Immediate reason: [HARD_DEP iris 1.11.7+mc26.3 {depends sodium @ [0.9.x]}, NEG_HARD_DEP sodium 0.9.3+mc26.3 {breaks iris @ [<=1.12.0]}, ROOT_FORCELOAD_SINGLE iris 1.11.7+mc26.3]',
      '[21:09:59] [main/ERROR]: Incompatible mods found!',
      'A potential solution has been determined, this may resolve your problem:',
      "\t - Replace mod 'Sodium' (sodium) 0.9.3+mc26.3 with any 0.9.x version that is compatible with:",
      '\t\t - iris 1.11.7+mc26.3',
      'More details:',
      "\t - Mod 'Sodium' (sodium) 0.9.3+mc26.3 is incompatible with version 1.12.0 or earlier of mod 'Iris' (iris), yet a conflicting version is present: 1.11.7+mc26.3!",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    expect(e.fixReplace && e.fixReplace.id).toBe('sodium');
    expect(e.fixReplace.want).toBe('0.9.x');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'x' }, e);
    expect(s.evidence).toContain('1.11.7+mc26.3');
    expect(s.evidence).not.toMatch(/当前装的是 iris 0\.9\.3/);
    expect(s.steps.join(' ')).toContain('0.9.x');
  });
});

describe('缺前置且版本被脱敏', () => {
  it('证据保留“大于等于”，步骤用可执行说法而不是“满足 日志里被遮挡的版本”', () => {
    const log = [
      '[22:31:38] [main/INFO]: Loading Minecraft 26.2 with Fabric Loader 0.20.0',
      '[22:31:40] [main/INFO]: Immediate reason: [HARD_DEP_NO_CANDIDATE ftbultimine **.**.**.** {depends ftblibrary @ [>=**.**.**.**]}, ROOT_FORCELOAD_SINGLE ftbultimine **.**.**.**]',
      '[22:31:40] [main/ERROR]: Incompatible mods found!',
      '更多信息：',
      ' - 模组 \'FTB Ultimine\' (ftbultimine) **.**.**.** 需要 ftblibrary 的 **.**.**.** 及以上版本，但没有安装它',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.evidence).toContain('大于等于');
    expect(s.evidence).toContain('脱敏');
    expect(s.steps[0]).toContain('安装 ftblibrary');
    expect(s.steps.join(' ')).not.toContain('满足 大于等于');
  });
});

describe('系统 GPU 驱动库原生崩溃', () => {
  it('libGLESv2_mtk.so 指向 GPU 驱动，而不是笼统的原生崩溃', () => {
    const log = [
      'Renderer: MobileGlues',
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x0000007b7232cd3c, pid=13969, tid=14037',
      '# Problematic frame:',
      '# C  [libGLESv2_mtk.so+0x15d3c]',
      '# /storage/emulated/0/Android/data/com.cubiq.app/files/.minecraft/versions/26.3 Fabric 0.20.1/hs_err_pid13969.log',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.nativeModule).toBe('libGLESv2_mtk.so');
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'x' }, e);
    expect(s.fault).toContain('GPU 驱动');
    expect(s.fault).toContain('libGLESv2_mtk.so');
    expect(s.evidence).toContain('OpenGL ES 驱动库');
  });
});

describe('Mixin 类缺失 + 加载的是 sources 包', () => {
  it('指出 mods 里放的是 -sources.jar，并让玩家换正式构建', () => {
    const log = [
      'Found mod file "forgematica-0.4.3+mc1.21.1-sources.jar" [locator: {mods folder locator}]',
      '[15:48:25] [main/FATAL]: Mixin prepare for mod forgematica failed preparing block.IMixinAbstractBlock in mixins.litematica.json: InvalidMixinException',
      "org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: The specified mixin 'fi.dy.masa.litematica.mixin.block.IMixinAbstractBlock' was not found",
      'Caused by: java.lang.RuntimeException: MixinApplyError: Mixin [mixins.litematica.json:block.IMixinAbstractBlock from mod forgematica] from phase [DEFAULT] FAILED during PREPARE',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin_class_missing');
    expect(e.mixinSourcesJar).toBe('forgematica-0.4.3+mc1.21.1-sources.jar');
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'x' }, e);
    expect(s.evidence).toContain('-sources.jar');
    expect(s.steps[0]).toContain('forgematica-0.4.3+mc1.21.1-sources.jar');
  });
});

describe('Forge Failure message 多个前置都没装', () => {
  it('每条缺失分别说明，步骤逐条可执行', () => {
    const log = [
      'Description: Mod loading failures have occurred',
      '-- Mod loading issue for: food --',
      '\tFailure message: Mod food requires geckolib 4.8.2 or above, and below 4.92',
      '\t\tCurrently, geckolib is not installed',
      '-- Mod loading issue for: biomesoplenty --',
      '\tFailure message: Mod biomesoplenty requires glitchcore **.**.**.** or above',
      '\t\tCurrently, glitchcore is not installed',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toBe('缺少多个前置模组');
    expect(s.evidence.split('；').length).toBe(2);
    expect(s.evidence.split('；').every((x) => x.endsWith('，但当前没有安装'))).toBe(true);
    expect(s.steps[0]).toBe('安装 geckolib 大于等于 4.8.2、小于 4.92');
    expect(s.steps.join(' ')).toContain('安装 glitchcore');
    expect(s.steps.join(' ')).toContain('遮挡');
  });
});

describe('缺前置但版本要求是任意', () => {
  it('步骤告诉玩家按需要它的模组配套版本选', () => {
    const log = [
      '-- MOD forgematica --',
      'Details:',
      '\tFailure message: Mod forgematica requires mafglib any',
      '\t\tCurrently, mafglib is not installed',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toBe('缺少前置模组');
    expect(s.steps[0]).toContain('安装 mafglib');
    expect(s.steps[0]).toContain('forgematica');
    expect(s.steps[0]).not.toContain('任意版本）');
  });
});

describe('Fabric 一个模组与多个模组互斥', () => {
  it('证据指向真正冲突的双方，不再把已满足的 HARD_DEP 当问题', () => {
    const log = [
      '[12:14:29] [main] [FabricLoader/Resolution/INFO]: Immediate reason: [HARD_DEP litematica 0.29.1 {depends malilib @ [>=0.30.2- <0.31.0-]}, NEG_HARD_DEP malilib 0.30.3 {breaks litematica @ [<0.29.2-]}, ROOT_FORCELOAD_SINGLE litematica 0.29.1]',
      '[12:14:29] [main] [FabricLoader/Resolution/INFO]: Reason: [NEG_HARD_DEP malilib 0.30.3 {breaks litematica @ [<0.29.2-]}, NEG_HARD_DEP malilib 0.30.3 {breaks minihud @ [<0.41.3-]}]',
      '[12:14:29] [main] [FabricLoader/ERROR]: Incompatible mods found!',
      '确定了一种可能的解决方法，这样做可能会解决你的问题：',
      "\t - 将 模组 'MaLiLib' (malilib) 0.30.3 替换为与这一模组兼容的 从 0.30.3-（含）到 0.31.0-（不含）的任意版本：",
      '\t\t - litematica 0.29.1',
      '\t\t - minihud 0.41.2',
      '更多信息：',
      "\t - 模组 'MaLiLib' (malilib) 0.30.3 与 模组 'Litematica' (litematica) 的 0.29.2- 以下任意版本 不兼容，但已经安装了的版本是 0.29.1！",
      "\t - 模组 'MaLiLib' (malilib) 0.30.3 与 模组 'MiniHUD' (minihud) 的 0.41.3- 以下任意版本 不兼容，但已经安装了的版本是 0.41.2！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    expect(e.fixReplace && e.fixReplace.peers.length).toBe(2);
    const s = buildSolution({ id: 'fabric-incompatible', title: 'x' }, e);
    expect(s.evidence).toContain('litematica 是 0.29.1');
    expect(s.evidence).toContain('minihud 是 0.41.2');
    expect(s.evidence).not.toContain('任何版本都不兼容');
    expect(s.evidence).not.toMatch(/litematica 需要 malilib/);
    expect(s.steps[0]).toContain('malilib');
    expect(s.steps[0]).toContain('0.30.3- 到 0.31.0-');
    expect(s.steps.join(' ')).not.toContain('移出');
  });
});

describe('加载器版本要求 + 同时缺前置', () => {
  it('加载器版本被脱敏时用真实版本说明，缺的前置一并列出', () => {
    const log = [
      "[16:30:45] [ForkJoinPool.commonPool-worker-10/ERROR]: Missing or unsupported mandatory dependencies:",
      "\tMod ID: 'ae2', Requested by: 'ultimateavaritiaadditions', Expected range: '[26.1.0,)', Actual version: '[MISSING]'",
      "\tMod ID: 'neoforge', Requested by: 'ultimateavaritiaadditions', Expected range: '[**.**.**.**,)', Actual version: '**.**.**.**'",
      "\tMod ID: 'avaritia', Requested by: 'ultimateavaritiaadditions', Expected range: '[1.4.0,)', Actual version: '[MISSING]'",
      "[16:30:45] [main/ERROR]: Mod §eultimateavaritiaadditions§r requires §6neoforge§r §o26.1.2.97 or above§r",
      '§7Currently, §6neoforge§r§7 is §o26.1.2.74§r',
      'Failed to start FML: net.neoforged.fml.ModLoadingException: Loading errors encountered:',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('version_mismatch');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('NeoForge');
    expect(s.fault).toContain('ae2');
    expect(s.fault).toContain('avaritia');
    expect(s.evidence).toContain('26.1.2.74');
    expect(s.evidence).not.toMatch(/当前实例是 \*\*/);
    expect(s.steps.join(' ')).not.toMatch(/满足 大于等于 日志里被遮挡/);
    expect(s.steps.join(' ')).toContain('安装 ae2');
    expect(s.steps.join(' ')).toContain('安装 avaritia');
  });
});

describe('26.x 必需着色器加载失败', () => {
  it('把设备显卡、GL 版本、渲染器版本和 ANGLE 开关都写进证据', () => {
    const log = [
      '==================== Start Minecraft ====================',
      'Renderer: MobileGlues',
      'Device: Huawei BTKR-W00 BTKR-W00',
      'Env: DRIVER_GPU=adreno',
      '[MobileGlues] Setting: enableAngle                 = false',
      '[MobileGlues] Setting: customGLVersion             = 4.0.0',
      'Graphics Device: Mali-G610 | OpenGL ES 3.2 (SFPEW 26.11-dev)',
      'Graphics Drivers: 4.0.0 MobileGlues 2.0.1·Dev1',
      'Not Detected GL_EXT_multi_draw_indirect!',
      'Caused by: java.lang.RuntimeException: Failed to load required shader programs:',
      ' - minecraft:pipeline/oit_transmittance_terrain_multidraw',
      ' - minecraft:pipeline/oit_transmittance_flat_clouds',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('required_shaders');
    const s = buildSolution({ id: 'runtimeexception', title: 'x' }, e);
    expect(s.evidence).toContain('Mali-G610');
    expect(s.evidence).toContain('OpenGL ES 3.2');
    expect(s.evidence).toContain('MobileGlues 2.0.1·Dev1');
    expect(s.evidence).toContain('enableAngle=false');
    expect(s.evidence).not.toContain('SFPEW 26.11-dev');
    expect(s.steps.join(' ')).toContain('ANGLE');
  });
});

describe('macOS OpenGL 框架（GLEngine）原生崩溃', () => {
  it('认出是系统 OpenGL 框架而不是普通本地库，并给出芯片/GL 版本/光影建议', () => {
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '#  SIGSEGV (0xb) at pc=0x00000001e77912a0',
      '# Problematic frame:',
      '# C  [GLEngine+0xd22a0]  gleUpdateCtxDirtyStateForBufStampChange+0x1c8',
      'x5 =0x00000001e76fde58: glBufferData_Exec+0 in /System/Library/Frameworks/OpenGL.framework/Versions/A/Resources/GLEngine.bundle/GLEngine at 0x00000001e76bf000',
      'OS:',
      'uname: Darwin 27.3.0 Darwin Kernel Version 27.3.0: Tue Nov 17 19:12:58 PST 2026; root:xnu-13432.61.2~18/RELEASE_ARM64_T8142 arm64',
      'machdep.cpu.brand_string:Apple M5',
      'Host: "Mac17,2" arm64, 10 cores, 16G, Darwin 27.3.0, macOS 27.3 (26C5056a)',
      '[11:24:54] [Render thread] [Sodium-GlSurface/INFO]: OpenGL Renderer: Apple M5',
      '[11:24:54] [Render thread] [Sodium-GlSurface/INFO]: OpenGL Version: 4.1 Metal - 91.7',
      'Java frames: (J=compiled Java code, j=interpreted, Vv=VM code)',
      'J 31693  org.lwjgl.opengl.GL15C.nglBufferData(IJJI)V',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.macGlFramework).toBe(true);
    const s = buildSolution({ id: 'hs-err-access-violation', title: 'x' }, e);
    expect(s.fault).toContain('macOS');
    expect(s.fault).toContain('GLEngine');
    expect(s.evidence).toContain('Apple M5');
    expect(s.evidence).toContain('4.1 Metal - 91.7');
    expect(s.steps.join(' ')).toContain('光影');
    expect(s.steps.join(' ')).not.toContain('移出模组');
  });
});

describe('Forge 模组初始化崩溃（LoaderExceptionModCrash）', () => {
  it('把 init 阶段的 Caused by 当主因，WARN 级 Mixin apply failed 和模型报错只当噪声', () => {
    const log = [
      '[21:22:37] [Client thread/WARN]: Mixin apply for mod nocubesrptweaks failed mixins.nocubesrptweaks.mods.json:nocubessrparmory.MixinEntityParasiteBase from mod nocubesrptweaks->nocubessrparmory.entity.EntityParasiteBase: java.lang.RuntimeException: java.lang.NoSuchMethodError: net.minecraft.entity.Entity.setSize(FF)V',
      '[21:22:56] [Client thread/ERROR]: Exception loading model for variant eextra:red_bunker_gate#facing=east',
      'net.minecraftforge.client.model.ModelLoaderRegistry$LoaderException: Exception loading model eextra:red_bunker_gate#facing=east with loader VariantLoader.INSTANCE',
      'Caused by: net.minecraftforge.client.model.ModelLoaderRegistry$MissingVariantException',
      ' ---- Minecraft Crash Report ----',
      'Description: There was a severe problem during mod loading that has caused the game to fail',
      '',
      'net.minecraftforge.fml.common.LoaderExceptionModCrash: Caught exception from Scape and Run: Dimension (eextra)',
      'Caused by: java.lang.NoSuchFieldError: biomeWaterColor',
      '\tat energon.eextra.world.biomes.BiomeWasteland.<init>(BiomeWasteland.java:43)',
      '\tat energon.eextra.init.BiomeInit.<clinit>(BiomeInit.java:16)',
      '	| LCHE  | eextra             | 0.5.2        | SRDimension(eextra)-0.5.2.jar        | None',
      'OpenJDK exited with code : -1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mod_init_crash');
    expect(e.modId).toBe('eextra');
    expect(e.modName).toBe('Scape and Run: Dimension');
    expect(e.modJar).toBe('SRDimension(eextra)-0.5.2.jar');
    expect(e.initCauseKind).toBe('NoSuchFieldError');
    expect(e.initCauseDetail).toBe('biomeWaterColor');
    expect(e.initFrame).toContain('BiomeWasteland');
    const s = buildSolution({ id: 'mod-loading-failed', title: 'Forge / NeoForge 模组加载失败' }, e);
    expect(s.fault).toContain('eextra');
    expect(s.fault).toContain('NoSuchFieldError');
    expect(s.evidence).toContain('Caught exception from Scape and Run: Dimension (eextra)');
    expect(s.evidence).toContain('biomeWaterColor');
    expect(s.steps.join(' ')).toContain('SRDimension(eextra)-0.5.2.jar');
    expect(s.steps.join(' ')).toContain('eextra');
    expect(s.notes.join(' ')).toContain('Mixin');
  });
});

describe('正常关服后进程被结束（0xcfffffff）', () => {
  it('日志里有大量 skipping 模型缺失时，不按 model_parse 判，而是 process_exit + 正常关服说明', () => {
    const log = [
      '[21:20:04] [Client thread/ERROR]: Exception loading model for variant twilightforest:mangrove_door#inventory, blockstate location exception:',
      'net.minecraftforge.client.model.ModelLoaderRegistry$LoaderException: Exception loading model twilightforest:mangrove_door#inventory with loader VariantLoader.INSTANCE, skipping',
      '\tat net.minecraftforge.client.model.ModelLoaderRegistry.getModel(ModelLoaderRegistry.java:161)',
      'Caused by: net.minecraft.client.renderer.block.model.ModelBlockDefinition$MissingVariantException',
      '\tat net.minecraft.client.renderer.block.model.ModelBlockDefinition.func_188004_c(ModelBlockDefinition.java:83)',
      'Caused by: java.io.FileNotFoundException: twilightforest:models/item/mangrove_door.json',
      '[21:20:04] [Client thread] [FML/FATAL]: Suppressed additional 3 model loading errors for domain twilightforest',
      '[22:00:34] [Netty Local Client IO #0/INFO]: deleting server options',
      '[22:00:34] [Server thread/INFO]: {MINECRAFT_USERNAME} lost connection: disconnected',
      '[22:00:34] [Server thread/INFO]: Stopping singleplayer server as player logged out',
      '[22:00:34] [Server thread/INFO]: Stopping server',
      '[22:00:34] [Server thread/INFO]: Saving chunks for level \'NEWWWWWWW\'/overworld',
      '[22:00:34] [Server thread/INFO]: Unloading dimension 0',
      '[22:00:35] [Server thread/INFO]: Holder lookups applied',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    expect(e.exitAfterStop).toBe(true);
    const s = buildSolution({ id: 'process-exit', title: 'x' }, e);
    expect(s.fault).toContain('正常关服');
    expect(s.fault).toContain('0xcfffffff');
    expect(s.evidence).toContain('正常关服序列');
    expect(s.steps.join(' ')).toContain('正常关服流程');
  });
});

describe('Forge Bootstrap 模块解析失败（exit code 1）', () => {
  it('日志被截断只留下 Bootstrap.moduleMain 栈帧时，仍判为 Forge 启动早期模块解析失败', () => {
    const log = [
      '# Minecraft launcher log started at 2026-12-08 20:39:19',
      '# Instance: 1.21.6-Forge 56.0.9 ',
      '',
      '',
      '(Configuration.java:139)',
      '\tat java.base/java.lang.module.Configuration.resolveAndBind(Configuration.java:493)',
      '\tat java.base/java.lang.module.Configuration.resolveAndBind(Configuration.java:297)',
      '\tat net.minecraftforge.bootstrap@2.1.7/net.minecraftforge.bootstrap.Bootstrap.moduleMain(Bootstrap.java:166)',
      '\tat java.base/jdk.internal.reflect.DirectMethodHandleAccessor.invoke(DirectMethodHandleAccessor.java:103)',
      '\t... 8 more',
      '',
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('forge_bootstrap_module');
    expect(e.bootstrapVersion).toBe('2.1.7');
    expect(e.instanceVersion).toBe('1.21.6-Forge 56.0.9');
    const s = buildSolution({ id: 'launcher-launch-failed', title: 'x' }, e);
    expect(s.fault).toContain('模块');
    expect(s.fault).toContain('退出码 1');
    expect(s.evidence).toContain('2.1.7');
    expect(s.evidence).toContain('1.21.6-Forge 56.0.9');
    expect(s.evidence).toContain('resolveAndBind');
    expect(s.steps.join(' ')).toContain('Java 版本');
    expect(s.notes.join(' ')).toContain('还没加载 Minecraft');
  });
});

describe('前置版本不匹配 + 版本号被脱敏', () => {
  it('证据与步骤说清被要求的版本被遮挡，不出现“jei 日志里被遮挡的版本 需要”', () => {
    const log = [
      '# Instance: 26.3-Fabric 0.19.5',
      '[10:42:34] [main/ERROR]: Incompatible mods found!',
      '更多信息：',
      "\t - 模组 'Just Enough Items' (jei) **.**.**.** 需要 模组 'MezzConfig' (mezz_config) 的 从 0.6.10（含）到 1.0.0（不含）的任意版本，但已经安装了的版本 0.6.5 不对！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('dep_version_mismatch');
    expect(e.modName).toBe('Just Enough Items');
    expect(e.depId).toBe('mezz_config');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'x' }, e);
    expect(s.evidence).toContain('Just Enough Items（日志里版本号被遮挡）需要');
    expect(s.evidence).toContain('大于等于 0.6.10');
    expect(s.evidence).not.toContain('日志里被遮挡的版本');
    expect(s.steps[0]).toContain('mezz_config');
    expect(s.steps[0]).toContain('0.6.10');
  });
});

describe('OOM 只有 UncaughtExceptionHandler 行（没有 Java heap space 原文）', () => {
  it('证据引用日志原文里的那一行和报错线程，不编造 Java heap space', () => {
    const log = [
      '# Instance: 方可梦大乱斗',
      '[12:26:06] [Render thread/INFO]: Mod compatibility check results: {cobblepedia=false}',
      'Exception: java.lang.OutOfMemoryError thrown from the UncaughtExceptionHandler in thread "WaterConfig-Worker"',
      'Exception: java.lang.OutOfMemoryError thrown from the UncaughtExceptionHandler in thread "JNA Cleaner"',
      'Exception: java.lang.OutOfMemoryError thrown from the UncaughtExceptionHandler in thread "Worker-ResourceReload-27"',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('oom');
    expect(e.oomLine).toContain('OutOfMemoryError thrown from the UncaughtExceptionHandler');
    expect(e.oomThreads).toEqual(['WaterConfig-Worker', 'JNA Cleaner', 'Worker-ResourceReload-27']);
    const s = buildSolution({ id: 'out-of-memory-heap', title: 'oom' }, e);
    expect(s.evidence).toContain('OutOfMemoryError thrown from the UncaughtExceptionHandler');
    expect(s.evidence).toContain('WaterConfig-Worker');
    expect(s.evidence).not.toContain('Java heap space');
    expect(s.steps.join(' ')).toContain('资源重载');
  });
});

describe('服务端启动缺前置（NeoForge NoClassDefFoundError + TRANSFORMER 帧）', () => {
  it('崩溃报告是 NoClassDefFoundError: mezz/jei/api/IModPlugin 时，点名缺少 JEI 与调用方，不被 WARN 级 Mixin 抢走', () => {
    const log = [
      '[1112月2026 20:20:43.247] [modloading-worker-0/WARN] [mixin/]: Mixin apply for mod maidsoulkitchen failed maidsoulkitchen-compat.mixins.json:drinkbeer.BeerBarrelBlockMixin from mod maidsoulkitchen -> lekavar.lma.drinkbeer.blockentities.BeerBarrelBlockEntity: org.spongepowered.asm.mixin.transformer.throwables.InvalidMixinException: @Shadow method canBrew in maidsoulkitchen-compat.mixins.json:drinkbeer.BeerBarrelBlockMixin from mod maidsoulkitchen was not located in the target class lekavar.lma.drinkbeer.blockentities.BeerBarrelBlockEntity.',
      '---- Minecraft Crash Report ----',
      'Time: 2026-12-11 20:22:16',
      'Description: Exception in server tick loop',
      '',
      'java.lang.NoClassDefFoundError: mezz/jei/api/IModPlugin',
      '\tat java.base/java.lang.ClassLoader.defineClass1(Native Method) ~[?:?] {}',
      '\tat TRANSFORMER/gimers_quest@1.0.0/dev.skilltree.lists.ItemLists.refreshQuestCaches(ItemLists.java:152) ~[gimers_quest-1.21.1-0.1.jar!/:?]',
      '\tat TRANSFORMER/gimers_quest@1.0.0/dev.skilltree.SkillTreeMod.onServerStarting(SkillTreeMod.java:48) ~[gimers_quest-1.21.1-0.1.jar!/:?]',
      'Caused by: java.lang.ClassNotFoundException: mezz.jei.api.IModPlugin',
      '\tat java.base/jdk.internal.loader.BuiltinClassLoader.loadClass(BuiltinClassLoader.java:641) ~[?:?] {}',
      '-- System Details --',
      '\tMinecraft Version: 1.21.1',
      '\t| LCHE  | gimers_quest | 1.0.0 | gimers_quest-1.21.1-0.1.jar | None |',
      '\t| LCHE  | ftbjeiextras | 21.1.7 | ftb-jei-extras-21.1.7.jar | None |',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.missingClass).toBe('mezz.jei.api.IModPlugin');
    expect(e.missingCallerMod).toBe('gimers_quest');
    const s = buildSolution({ id: 'classnotfoundexception', title: 'x' }, e);
    expect(s.fault).toContain('gimers_quest');
    expect(s.fault).toContain('JEI');
    expect(s.fault).not.toContain('疑似');
    expect(s.evidence).toContain('NoClassDefFoundError: mezz.jei.api.IModPlugin');
    expect(s.evidence).toContain('refreshQuestCaches');
    expect(s.steps.join(' ')).toContain('jei');
  });
});

describe('26.x renderpearl 的 Failed to map buffer（区块渲染缓冲映射失败）', () => {
  it('崩溃报告是 IllegalStateException: Failed to map buffer 时，判为渲染缓冲映射失败而不是网络超时', () => {
    const log = [
      '[16:16:55] [OkHttp https://api.liquidbounce.net/.../ERROR]: Failed to execute request GET https://api.liquidbounce.net/api/v3/marketplace?page=1&limit=50&type=Script&featured=false&sort=score)',
      'java.net.SocketTimeoutException: timeout',
      '\tat knot//okhttp3.internal.http2.Http2Stream$StreamTimeout.newTimeoutException(Http2Stream.kt:731)',
      '\tat knot//okhttp3.internal.connection.RealCall$Timeout.timedOut(RealCall.kt:76)',
      'Env: POJAV_RENDERER=opengles3_mobileglues',
      '[16:17:23] [Render thread/INFO]: Resizing Dynamic Transforms UBO, capacity limit of 16 reached during a single frame. New capacity will be 32.',
      '[16:17:27] [Render thread/ERROR]: Reported exception thrown!',
      'net.minecraft.ReportedException: Render Frame',
      '\tat knot//net.minecraft.client.Minecraft.runTick(Minecraft.java:1280)',
      'Caused by: java.lang.IllegalStateException: Failed to map buffer',
      '\tat knot//com.mojang.renderpearl.backend.opengl.GlBuffer$Direct.map(GlBuffer.java:132)',
      '\tat knot//com.mojang.renderpearl.backend.opengl.GlBuffer$Direct.<init>(GlBuffer.java:74)',
      '\tat knot//com.mojang.renderpearl.backend.opengl.BufferStorage$Immutable.createBuffer(BufferStorage.java:44)',
      '\tat knot//com.mojang.renderpearl.backend.opengl.GlDevice.createBuffer(GlDevice.java:256)',
      '\tat knot//com.mojang.renderpearl.frontend.FrontendGpuDevice.createBuffer(FrontendGpuDevice.java:149)',
      '\tat knot//net.minecraft.client.renderer.MappableRingBuffer.<init>(MappableRingBuffer.java:29)',
      '\tat knot//net.minecraft.client.renderer.DynamicGpuDataStorageMapped.resizeBuffers(DynamicGpuDataStorageMapped.java:58)',
      '\tat knot//net.minecraft.client.renderer.LevelRenderer.prepareChunkRenders(LevelRenderer.java:808)',
      '---- Minecraft Crash Report ----',
      'Description: Render Frame',
      '',
      'java.lang.IllegalStateException: Failed to map buffer',
      '\tat knot//com.mojang.renderpearl.backend.opengl.GlBuffer$Direct.map(GlBuffer.java:132)',
      '\tat knot//net.minecraft.client.renderer.DynamicGpuDataStorageMapped.resizeBuffers(DynamicGpuDataStorageMapped.java:58)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('renderpearl_map');
    expect(e.mapError).toContain('Failed to map buffer');
    expect(e.renderer).toBe('MobileGlues');
    expect(e.mapResized).toBe(true);
    expect(e.mapCallerMod).toBeUndefined();
    expect(e.suspectPage).toBeUndefined();
    const s = buildSolution({ id: 'illegal-state-render-thread', title: 'x' }, e);
    expect(s.fault).toContain('Failed to map buffer');
    expect(s.evidence).toContain('java.lang.IllegalStateException: Failed to map buffer');
    expect(s.evidence).toContain('Description: Render Frame');
    expect(s.steps.join(' ')).toContain('Krypton Wrapper');
    expect(s.steps.join(' ')).not.toContain('internal');
  });
});

describe('上传端脱敏误把字母 g 替换成占位符', () => {
  it('repairBrokenRedaction 把整份日志里的 {MINECRAFT_USERNAME} 还原为 g，不误伤正常的用户名脱敏', () => {
    const broken = [
      '[19:35:48] [main/ERROR]: Missin{MINECRAFT_USERNAME} or unsupported mandatory dependencies:',
      "\tMod ID: 'mezz_confi{MINECRAFT_USERNAME}', Requested by: 'jei', Expected ran{MINECRAFT_USERNAME}e: '[0.6.10,1.0.0)', Actual version: '[MISSING]'",
      '[19:36:01] [Render thread/FATAL]: Error durin{MINECRAFT_USERNAME} pre-loadin{MINECRAFT_USERNAME} phase',
      'net.minecraftfor{MINECRAFT_USERNAME}e.fml.ModLoadin{MINECRAFT_USERNAME}Exception: Mod §ejei§r requires §6mezz_confi{MINECRAFT_USERNAME}§r §o0.6.10 or above, and below 1.0.0§r',
      '\t§7Currently, §6mezz_confi{MINECRAFT_USERNAME}§r§7 is §o§nnot installed',
      '[19:35:46] [main/INFO]: Found mod file jei-1.20.1-for{MINECRAFT_USERNAME}e-15.75.0.244.jar of type MOD',
    ].join('\n');
    const fixed = repairBrokenRedaction(broken);
    expect(fixed).toContain('Missing or unsupported mandatory dependencies');
    expect(fixed).toContain("'mezz_config'");
    expect(fixed).toContain('ModLoadingException');
    expect(fixed).not.toContain('{MINECRAFT_USERNAME}');
    // 只有一次用户名出现时，不应改动（这是正常的脱敏）
    const normal = '[19:36:00] [Render thread/INFO]: Setting user: {MINECRAFT_USERNAME}\n[19:36:01] [main/INFO]: Backend library: LWJGL version 3.3.1';
    expect(repairBrokenRedaction(normal)).toBe(normal);
  });

  it('完整日志走 condenseLog 时还原脱敏，并识别为缺少 mezz_config 前置', () => {
    const broken = [
      '[19:35:48] [main/INFO]: Found mod file jei-1.20.1-for{MINECRAFT_USERNAME}e-15.75.0.244.jar of type MOD',
      '[19:35:48] [main/ERROR]: Missin{MINECRAFT_USERNAME} or unsupported mandatory dependencies:',
      "\tMod ID: 'mezz_confi{MINECRAFT_USERNAME}', Requested by: 'jei', Expected ran{MINECRAFT_USERNAME}e: '[0.6.10,1.0.0)', Actual version: '[MISSING]'",
      '[19:36:00] [Render thread/INFO]: Setting user: {MINECRAFT_USERNAME}',
      '[19:36:01] [Render thread/FATAL]: Error durin{MINECRAFT_USERNAME} pre-loadin{MINECRAFT_USERNAME} phase',
      'net.minecraftfor{MINECRAFT_USERNAME}e.fml.ModLoadin{MINECRAFT_USERNAME}Exception: Mod §ejei§r requires §6mezz_confi{MINECRAFT_USERNAME}§r §o0.6.10 or above, and below 1.0.0§r',
      '\t§7Currently, §6mezz_confi{MINECRAFT_USERNAME}§r§7 is §o§nnot installed',
      '---- Minecraft Crash Report ----',
      'Description: Mod loading error has occurred',
    ].join('\n');
    const t = condenseLog(broken, 200000);
    expect(t).toContain('Missing or unsupported');
    const e = extractEntities(t);
    expect(e.type).toBe('missing_dep');
    expect(e.depId).toBe('mezz_config');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('前置');
    expect(s.evidence).toContain('mezz_config');
    expect(s.evidence).not.toContain('{MINECRAFT_USERNAME}');
    expect(s.steps.join(' ')).toContain('mezz_config');
  });
});

describe('ClassCastException 指向模组自己命名空间里的接口（mixin 没生效）', () => {
  it('强转目标是调用方自己的包前缀时，不按两个模组 ABI 不匹配处理，而是点名模组和它的 mixin', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.ClassCastException: net.minecraft.client.Minecraft cannot be cast to xyz.daikirai.mixin.IMinecraft',
      '\tat xyz.daikirai.util.MoveUtils.timer(MoveUtils.java:60)',
      '\tat xyz.daikirai.util.MoveUtils.setTimer(MoveUtils.java:64)',
      '\tat xyz.daikirai.module.movement.BoostModule.onUpdate(BoostModule.java:37)',
      '\tat xyz.daikirai.ClickGuiMod.onTick(ClickGuiMod.java:118)',
      '\tat net.minecraftforge.fml.common.eventhandler.EventBus.post(EventBus.java:140)',
      '\tat net.minecraft.client.Minecraft.func_71407_l(Minecraft.java:2151)',
      '-- System Details --',
      'Details:',
      '\tMinecraft Version: 1.8.9',
      '\tFML: MCP 9.19 Powered by Forge 11.15.1.2318 4 mods loaded, 4 mods active',
      '\tStates: \'U\' = Unloaded \'L\' = Loaded \'C\' = Constructed \'H\' = Pre-initialized \'I\' = Initialized \'J\' = Post-initialized \'A\' = Available \'D\' = Disabled \'E\' = Errored',
      '\tUCHIJAAAAAAAAA\tmcp{9.19} [Minecraft Coder Pack] (minecraft.jar) ',
      '\tUCHIJAAAAAAAAA\tFML{**.**.**.**} [Forge Mod Loader] (forge-1.8.9-11.15.1.2318-1.8.9.jar) ',
      '\tUCHIJAAAAAAAAA\tForge{11.15.1.2318} [Minecraft Forge] (forge-1.8.9-11.15.1.2318-1.8.9.jar) ',
      '\tUCHIJAAAAAAAAA\tclickgui{1.0.0} [NeoRaven] (minecraft.jar) ',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('class_cast');
    expect(e.selfCastOwner).toBe('xyz.daikirai');
    expect(e.selfCastMod).toBe('clickgui');
    expect(e.selfCastName).toBe('NeoRaven');
    expect(e.selfCastVer).toBe('1.0.0');
    expect(e.mcVersion).toBe('1.8.9');
    const s = buildSolution({ id: 'classcastexception', title: 'x' }, e);
    expect(s.fault).toContain('NeoRaven');
    expect(s.fault).toContain('mixin');
    expect(s.evidence).toContain('net.minecraft.client.Minecraft cannot be cast to xyz.daikirai.mixin.IMinecraft');
    expect(s.evidence).toContain('xyz.daikirai.util.MoveUtils.timer');
    expect(s.steps.join(' ')).toContain('Minecraft 1.8.9');
    expect(s.steps.join(' ')).not.toContain('看堆栈');
    expect(s.notes.join(' ')).toContain('混入');
  });

  it('强转目标是另一个模组（有 TRANSFORMER 帧）时仍走原来的 ABI 不匹配分支', () => {
    const log = [
      'java.lang.ClassCastException: class com.foo.Bar cannot be cast to class com.baz.Qux',
      '\tat TRANSFORMER/slashblade-compat@2.1/com.foo.Bar.init(Bar.java:12)',
      '\tat com.baz.Qux.run(Qux.java:30)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('class_cast');
    expect(e.castMod).toBe('slashblade-compat');
    expect(e.selfCastOwner).toBeUndefined();
  });
});

describe('最终崩溃优先与脱敏版本展示', () => {
  it('后台 CME 不覆盖最后一份 GUI 类型转换崩溃，也不混入早期异常栈', () => {
    const log = [
      '[Client thread/ERROR]: Exception caught during firing event net.minecraftforge.client.event.RenderTooltipEvent',
      'java.util.ConcurrentModificationException',
      '\tat com.example.tooltip.TooltipEvents.onTooltip(TooltipEvents.java:20)',
      '---- Minecraft Crash Report ----',
      'Description: Updating screen events',
      'java.lang.ClassCastException: net.minecraft.inventory.Slot cannot be cast to net.minecraft.client.gui.inventory.GuiContainerCreative$CreativeSlot',
      '\tat net.minecraft.client.gui.inventory.GuiContainerCreative.func_184098_a(GuiContainerCreative.java:132)',
      '\tat net.minecraft.client.gui.inventory.GuiContainer.func_73864_a(GuiContainer.java:389)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('class_cast');
    expect(e.fromClass).toBe('net.minecraft.inventory.Slot');
    expect(e.toClass).toBe('net.minecraft.client.gui.inventory.GuiContainerCreative$CreativeSlot');
    expect(e.castFrame).toBe('net.minecraft.client.gui.inventory.GuiContainerCreative.func_184098_a');
    const s = buildSolution({ id: 'classcastexception', title: 'x' }, e);
    expect(s.fault).toContain('原版界面');
    expect(s.evidence).not.toContain('TooltipEvents');
    expect(s.notes.join(' ')).toContain('不应把某个模组写成已确认根因');
  });

  it('Forge 依赖版本被替换成用户名占位符时，不把占位符当版本号输出', () => {
    const log = [
      '[main/INFO]: Loading Minecraft {MINECRAFT_USERNAME}.20.{MINECRAFT_USERNAME} with Forge 47.4.28',
      '---- Minecraft Crash Report ----',
      'Description: Mod loading error has occurred',
      "-- MOD demo_mod --",
      "Failure message: Mod demo_mod requires dep_lib {MINECRAFT_USERNAME}.4.{MINECRAFT_USERNAME}",
      "\tCurrently, dep_lib is {MINECRAFT_USERNAME}.6.2",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(JSON.stringify(s)).not.toContain('{MINECRAFT_USERNAME}');
    expect(s.evidence).toContain('脱敏');
    expect(s.steps.join(' ')).toContain('发布页');
  });

  it('Fabric Fix 里的脱敏版本改写成可执行的通用选版说明', () => {
    const log = [
      '[main/INFO]: Loading Minecraft 1.21.11 with Fabric Loader 0.20.1',
      '[main/WARN]: Mod resolution failed',
      'Immediate reason: [HARD_DEP_NO_CANDIDATE immersiveui 0.3.6 {depends shatterlib @ [>=**.**.**.**]}, HARD_DEP demo 1.0 {depends helperlib @ [*]}, ROOT_FORCELOAD_SINGLE immersiveui 0.3.6]',
      'Fix: add [add:shatterlib **.**.**.** ([[**.**.**.**,∞)]), add:helperlib 1 ([[-∞,∞]])], remove [], replace []',
      ' - 模组 \'ImmersiveUI\' (immersiveui) 0.3.6 需要 shatterlib 的 **.**.**.** 及以上版本，但没有安装它！',
      ' - 模组 \'Demo\' (demo) 1.0 需要 helperlib 的 任意版本，但没有安装它！',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_dep');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(JSON.stringify(s)).not.toContain('**.**.**.**');
    expect(s.steps.join(' ')).toContain('脱敏');
    expect(s.steps.join(' ')).toContain('shatterlib');
  });
});

describe('最终运行时崩溃优先与加载器通用文案', () => {
  it('Forge 版本提示不能覆盖最后的 ASM 不支持 Java class 崩溃', () => {
    const log = [
      '[main/ERROR]: Mod geckolib requires Forge 47.1 or above, currently 47.0.35',
      'ModLauncher 10.0.9 starting: java version 25.0.5-internal',
      'java.lang.RuntimeException: java.lang.reflect.InvocationTargetException',
      'Caused by: java.lang.IllegalArgumentException: Unsupported class file major version 69',
      '\tat org.objectweb.asm.ClassReader.<init>(ClassReader.java:199)',
      '\tat MC-BOOTSTRAP/fmlloader@1.20.1-47.0.35/cpw.mods.modlauncher.ClassTransformer.transform(ClassTransformer.java:75)',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.client.main.Main.main(Main.java:80)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('loader_too_old');
    expect(e.classMajor).toBe('69');
    expect(e.loaderVersion).toBe('1.20.1-47.0.35');
    const s = buildSolution({ id: 'fabric-loader-too-old', title: 'x' }, e);
    expect(s.fault).toContain('Forge');
    expect(JSON.stringify(s)).not.toContain('Fabric Loader');
    expect(s.evidence).toContain('Java 25.0.5-internal');
  });

  it('早期 Fabric jar 跳过警告不能覆盖最终注册表冻结崩溃', () => {
    const log = [
      '[main/WARN]: Skipping jar. File mods/fabric-addon.jar is a Fabric mod and cannot be loaded',
      '[Render thread/FATAL]: Error during pre-loading phase: [Connector] Fabric mod discovery failed',
      '---- Minecraft Crash Report ----',
      'Description: Initializing game',
      'java.lang.ExceptionInInitializerError: null',
      '\tat TRANSFORMER/cobblemon@1.7.3/com.cobblemon.mod.common.CobblemonBlockEntities.<clinit>(CobblemonBlockEntities.java:34)',
      'Caused by: java.lang.IllegalStateException: Registry is already frozen',
      '\tat net.minecraft.core.MappedRegistry.validateWrite(MappedRegistry.java:111)',
      '\tat TRANSFORMER/cobblemon@1.7.3/com.cobblemon.mod.common.CobblemonBlocks.evolutionStoneOre(CobblemonBlocks.java:880)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('suspected_mod');
    expect(e.rootCauseMsg).toBe('Registry is already frozen');
    expect(e.modId).toBe('cobblemon');
    const s = buildSolution({ id: 'exceptionininitializererror', title: 'x' }, e);
    expect(s.fault).toContain('Registry is already frozen');
    expect(s.evidence).toContain('cobblemon');
    expect(s.steps.join(' ')).toContain('Connector');
    expect(s.steps.join(' ')).not.toContain('换成 NeoForge 版本的同一个模组');
  });
});

describe('第三轮抽查回归', () => {
  it('加载器要求版本被遮挡时不输出星号版本，也不误判已安装版本', () => {
    const log = [
      '[main/ERROR]: Failed to start FML: net.neoforged.fml.ModLoadingException: Loading errors encountered:',
      '\t- Mod enderberry requires neoforge **.**.**.** or above',
      '\t  Currently, neoforge is **.**.**.**',
    ].join('\n');
    expect(extractEntities(log).type).toBeUndefined();
    const known = log.replace('Currently, neoforge is **.**.**.**', 'Currently, neoforge is 26.3.0.102');
    const e = extractEntities(known);
    expect(e.type).toBe('version_mismatch');
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(JSON.stringify(s)).not.toContain('**.**.**.**');
    expect(s.fault).toContain('enderberry');
    expect(s.steps.join(' ')).toContain('最新版');
  });

  it('Fabric 多条 Minecraft 版本不兼容全部列出，不被第一条阻断', () => {
    const log = [
      '[main/ERROR]: Incompatible mods found!',
      " - 模组 'Cotton Commands' (cotton_commands) 1.1.0 需要 'Minecraft' (minecraft) 的 从 1.14-（含）到 1.16-（不含）的任意版本，但已经安装了的版本 1.20.1 不对！",
      " - 模组 'Carpet' (carpet) 1.4.0 需要 'Minecraft' (minecraft) 的 1.20.1 以上任意版本，但已经安装了的版本 1.20.1 不对！",
      " - 模组 'Via Fabric' (viafabric) 0.4.0 需要 'Minecraft' (minecraft) 的 1.14.4 版本，但已经安装了的版本 1.20.1 不对！",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    expect(e.badMods.map((m) => m.id)).toEqual(expect.arrayContaining(['cotton_commands', 'carpet', 'viafabric']));
    const s = buildSolution({ id: 'fabric-incompatible', title: 'x' }, e);
    expect(s.evidence).toContain('cotton_commands');
    expect(s.evidence).toContain('viafabric');
    expect(s.steps.join(' ')).toContain('Via Fabric');
  });

  it('未确认 Forbric 时不把普通 Payload 方向错误归因于融合加载器', () => {
    const log = [
      '[Server thread/ERROR]: Payload demo:sync may not be sent to the client!',
      'java.lang.UnsupportedOperationException: Payload demo:sync may not be sent to the client!',
      '---- Minecraft Crash Report ----',
      'Description: Ticking player',
      'java.lang.UnsupportedOperationException: Payload demo:sync may not be sent to the client!',
      '\tat net.neoforged.neoforge.network.event.EventDispatcher.raise(EventDispatcher.java:20)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('payload_side');
    const s = buildSolution({ id: 'unsupportedoperationexception', title: 'x' }, e);
    expect(JSON.stringify(s)).not.toContain('Forbric');
    expect(s.evidence).toContain('demo:sync');
    expect(s.steps.join(' ')).toContain('demo');
  });

  it('中文退出码包装也判为崩溃，不把阻塞错误留成未知结果', () => {
    expect(detectOutcome('▷ 游戏进程结束：退出码 1，信号 false，本次运行 8 秒')).toBe('crashed');
    expect(detectOutcome('游戏进程结束：退出码 0，信号 false')).toBe('unknown');
    expect(detectOutcome('java.lang.UnsupportedOperationException: Unsupported class file major version 61')).toBe('crashed');
  });

  it('成功进游戏后的 Realms 401 保留为警告，不改变已启动结果', () => {
    const log = [
      '[Render thread/INFO]: Sound engine started',
      'com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401',
      '[Download-2/ERROR]: Failed to fetch Realms feature flags',
    ].join('\n');
    expect(detectOutcome(log)).toBe('unknown');
    expect(detectLaunchState(log)).toBe('normal');
    expect(extractEntities(log).type).toBe('auth_401');
    const s = buildSolution({ id: 'http-401', title: '401' }, extractEntities(log));
    expect(s.notes.join(' ')).toContain('单人');
  });

  it('启动目标为图片时优先纠正选错 jar，不武断归因于 Java 下载损坏', () => {
    const log = 'Error: Invalid or corrupt jarfile /cache/Screenshot_1.jpg\n▷ 游戏进程结束：退出码 1';
    const e = extractEntities(log);
    expect(e.type).toBe('zip_corrupt');
    const s = buildSolution({ id: 'zip-end-header', title: 'zip' }, e);
    expect(s.steps[0]).toContain('重新选择实例的游戏 jar');
    expect(s.steps[0]).toContain('Screenshot_1.jpg');
    expect(s.evidence).toContain('启动目标选错');
  });

  it('自动事件订阅缺类时不猜测报错 jar 一定是补丁或唯一模组', () => {
    const e = extractEntities([
      'Failed to register automatic subscribers. ModID: addon, class org.example.addon.Entry',
      'NoClassDefFoundError: org/example/api/IntegrationEvent',
      '-- MOD addon --',
      'Caused by 0: java.lang.NoClassDefFoundError: org/example/api/IntegrationEvent',
      'Mod File: /mods/addon-forge-1.20.1.jar',
      '-- MOD companion --',
      'Caused by 0: java.lang.NoClassDefFoundError: org/example/other/OtherEvent',
      'Mod File: /mods/companion-forge-1.20.1.jar',
    ].join('\n'));
    const s = buildSolution({ id: 'classnotfoundexception', title: 'missing' }, e);
    expect(JSON.stringify(s)).not.toContain('补丁');
    expect(JSON.stringify(s)).not.toContain('唯一报错');
    expect(s.notes.join(' ')).toContain('addon-forge-1.20.1.jar');
    expect(s.evidence).toContain('companion');
    expect(s.steps.join(' ')).toContain('companion-forge-1.20.1.jar');
    expect(s.steps.join(' ')).toContain('OtherEvent');
  });
});

describe('Zalith 启动器：Java Exit code: 1 + Forge 1.20.1 ModDirTransformerDiscoverer 读到坏 jar', () => {
  it('包装器写 Java Exit code: 1 时判失败，并说明是在扫 mods 目录里的 jar 时抛的', () => {
    const log = [
      'Info: Selected Minecraft version: 1.6.3落幕曲',
      'Info: Minecraft Info: 1.20.1, Forge - 47.4.16',
      'Loading mod: battlemusic-1.20.1-1.1.1.jar',
      'Exception in thread "main" cpw.mods.niofs.union.UnionFileSystem$UncheckedIOException: java.util.zip.ZipException: zip END header not found',
      'Caused by: java.util.zip.ZipException: zip END header not found',
      '\tat jdk.zipfs/jdk.nio.zipfs.ZipFileSystem.findEND(Unknown Source)',
      '\tat cpw.mods.securejarhandler/cpw.mods.niofs.union.UnionFileSystem.openFileSystem(UnionFileSystem.java:136)',
      '\tat MC-BOOTSTRAP/fmlloader@1.20.1-47.4.16/net.minecraftforge.fml.loading.ModDirTransformerDiscoverer.visitFile(ModDirTransformerDiscoverer.java:77)',
      '\tat MC-BOOTSTRAP/cpw.mods.modlauncher@10.0.9/cpw.mods.modlauncher.Launcher.main(Launcher.java:78)',
      'Java Exit code: 1',
    ].join('\n');
    expect(detectLaunchState(log)).toBe('failed');
    expect(detectOutcome(log)).toBe('crashed');
    const e = extractEntities(log);
    expect(e.type).toBe('zip_corrupt');
    expect(e.zipEnd).toBe(true);
    expect(e.zipScan).toBe(true);
    const s = buildSolution({ id: 'zip-end-header', title: 'x' }, e);
    expect(s.evidence).toContain('zip END header not found');
    expect(s.evidence).toContain('退出码 1');
    expect(s.evidence).toContain('游戏还没开始加载');
    expect(s.steps.join(' ')).toContain('日志未点名具体文件');
    expect(s.steps.join(' ')).not.toContain('先看日志里是哪个 jar/zip 读取失败');
  });
});

describe('第四批抽查通用回归', () => {
  it('最后一条输出属于 ProjectE 时，不借用上一条 Mekanism 的模组名', () => {
    const log = [
      'Found mod file Mekanism-1.18.2-10.2.5.465.jar of type MOD',
      'Found mod file [等价交换重制版] ProjectE-1.18.2-PE1.0.2.jar of type MOD',
      '[23:21:24] [Worker-ResourceReload-10/INFO]: MekanismContentsProcessor loaded',
      '[23:21:25] [projecte/INFO]: Starting version check at https://example.invalid/update.json',
      '# Process exited with status: exit code: 0xcfffffff',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('process_exit');
    expect(e.exitModJar).toBe('ProjectE-1.18.2-PE1.0.2.jar');
    const s = buildSolution({ id: 'process-exit', title: 'exit' }, e);
    expect(s.fault).toContain('ProjectE');
    expect(s.fault).not.toContain('Mekanism');
  });

  it('实验 JVM 参数缺少前置解锁时给出参数顺序方案，而不是普通退出方案', () => {
    const log = [
      "Error: VM option 'G1NewSizePercent' is experimental and must be enabled via -XX:+UnlockExperimentalVMOptions.",
      "Error: The unlock option must precede 'G1NewSizePercent'.",
      '# Process exited with status: exit code: 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('jvm_option_invalid');
    expect(e.jvmOption).toBe('G1NewSizePercent');
    expect(e.jvmOptionUnlock).toBe('-XX:+UnlockExperimentalVMOptions');
    const s = buildSolution({ id: 'jvm-option-invalid', title: 'jvm' }, e);
    expect(s.evidence).toContain('must precede');
    expect(s.steps[0]).toContain('前面');
    expect(s.steps[0].indexOf('UnlockExperimentalVMOptions')).toBeLessThan(s.steps[0].indexOf('G1NewSizePercent'));
    expect(s.notes.join(' ')).toContain('和模组、存档及显卡无关');
  });

  it('NoSuchFieldException 的反射框架栈帧不能盖过后面的模组调用方', () => {
    const log = [
      'net.minecraftforge.fml.util.ObfuscationReflectionHelper$UnableToFindFieldException: java.lang.NoSuchFieldException: validBlocks',
      '\tat net.minecraftforge.fml.util.ObfuscationReflectionHelper.findField(ObfuscationReflectionHelper.java:221)',
      '\tat TRANSFORMER/example@2.0/org.example.addon.Setup.lambda$commonSetup$0(Setup.java:86)',
      'Found mod file example-addon-2.0.jar of type MOD',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('linkage');
    expect(e.member).toBe('validBlocks');
    expect(e.hostMod).toBe('example');
    expect(e.hostClass).toBe('org.example.addon.Setup');
    const s = buildSolution({ id: 'nosuchfieldexception', title: 'field' }, e);
    expect(s.fault).toContain('example');
    expect(s.steps.join(' ')).toContain('example');
    expect(s.evidence).toContain('org.example.addon.Setup');
  });

  it('最终实体 tick 崩溃覆盖前面被系统报告捕获的权限警告', () => {
    const log = [
      'java.io.UncheckedIOException: java.nio.file.AccessDeniedException: /sys/devices/system/cpu/example/freqvote_ms',
      '\tat com.github.oshi.hardware.platform.linux.LinuxCentralProcessor.readTopologyFromSysfs(LinuxCentralProcessor.java:246)',
      '\tat net.minecraft.SystemReport.ignoreErrors(SystemReport.java:87)',
      '[Thread-48/INFO]: Couldn\'t load library jsound: java.lang.UnsatisfiedLinkError: no jsound in system library path: /runtime/java/lib',
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'java.lang.NullPointerException: Cannot invoke "Level.dimension()" because "Pokemon.getWorld()" is null',
      '\tat TRANSFORMER/examplemod@2.0/org.example.monster.MonsterEntity.unloadEntity(MonsterEntity.java:715)',
      '-- Entity being ticked --',
      'Details:',
      '\tEntity Type: example:monster (org.example.monster.MonsterEntity)',
      "\tEntity's Exact location: 10.0, 64.0, 20.0",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('ticking_entity');
    expect(e.entityType).toBe('example:monster');
    expect(e.tickMod).toBe('examplemod');
    expect(e.coords).toBe('10.0,64.0,20.0');
    const s = buildSolution({ id: 'ticking-entity', title: 'tick' }, e);
    expect(s.fault).toContain('example:monster');
    expect(s.evidence).toContain('Pokemon.getWorld()');
    expect(JSON.stringify(s)).not.toContain('/sys/devices');
  });

  it('最终崩溃报告覆盖日志前面损坏的重复异常副本', () => {
    const log = [
      'java.lang.NoSuchFieldError: \uFFFD\uFFFD',
      'ConfigFileTypeHandler$ConfigLoadingException: Invalid config',
      '---- Minecraft Crash Report ----',
      'Description: Exception in server tick loop',
      'java.lang.NullPointerException',
      '\tat org.example.oldmod.Legacy.onTick(Legacy.java:12)',
      '---- Minecraft Crash Report ----',
      'Description: Exception in server tick loop',
      'java.lang.NoSuchFieldError: 东',
      '\tat com.xiaoxiang.sectaddon.playersect.MortalKingdoms.exhibitAt(MortalKingdoms.java:2610) ~[%5B%E5%B0%8F%E7%BF%94%E5%AE%97%E9%97%A8%E4%B8%8E%E5%A6%96%E5%85%BD%5D%20xiaoxiang_sects-1.0.174-%E7%A6%81%E7%94%A8%E7%A2%8E%E4%B8%B9%E5%A4%BA%E8%88%8D.jar%23481!/:1.0.174] {re:classloading}',
      '\tat TRANSFORMER/xiaoxiang_sects@1.0.174/com.xiaoxiang.sectaddon.playersect.CityGames.onTick(CityGames.java:691)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('linkage');
    expect(e.member).toBe('东');
    expect(e.hostMod).toBe('xiaoxiang_sects');
    expect(e.suspectPage).toBe('nosuchfieldexception');
    expect(e.hostClass).toBe('com.xiaoxiang.sectaddon.playersect.MortalKingdoms');
    expect(e.linkHostJar).toBe('xiaoxiang_sects-1.0.174-禁用碎丹夺舍.jar');
    expect(e.hostMod).toBe('xiaoxiang_sects');
    expect(e.hostVer).toBe('1.0.174');
    const s = buildSolution({ id: 'nosuchfieldexception', title: 'field' }, e);
    expect(s.fault).not.toContain('\uFFFD');
    expect(s.steps.join(' ')).toContain('xiaoxiang_sects');
  });
});

describe('第 16 轮日志回归', () => {
  it('class 版本异常保留真实版本及模组表中的出错类归属', () => {
    const log = [
      '\tJQReadReset\tjqreadreset{1.0.0} [JQ Patchouli Read Reset] (JQReadReset-1.0.0.jar)',
      'java.lang.UnsupportedClassVersionError: jqreadreset/JQReadReset has been compiled by a more recent version of the Java Runtime (class file version 65.0), this version of the Java Runtime only recognizes class file versions up to 61.0',
      'Caused by: net.minecraftforge.fml.ModLoadingException: JQ Patchouli Read Reset has class loading errors',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('class_version');
    expect(e.currentClass).toBe(61);
    expect(e.requiredClass).toBe(65);
    expect(e.classModId).toBe('jqreadreset');
    const s = buildSolution({}, e);
    expect(s.fault).toContain('JQ Patchouli Read Reset');
    expect(s.evidence).toContain('jqreadreset/JQReadReset');
    expect(s.evidence).toContain('class file 65');
    expect(s.evidence).toContain('class file 61');
  });

  it('无 Java heap space 的缓冲 OOM 使用保守页面并保留完整报告中的真实模组', () => {
    const log = [
      'Caused by: java.lang.OutOfMemoryError: Failed to resize buffer from 468713472 bytes to 470810624 bytes',
      '---- Minecraft Crash Report ----',
      'Description: Rendering entity in world',
      'java.lang.OutOfMemoryError: Failed to resize buffer from 468713472 bytes to 470810624 bytes',
      '\tat cn.xiaoxiang.addons.primordial.peach.client.PeachMesh.draw(PeachMesh.java:37) ~[primordial_xiaoxiang_bridge-1.0.57-dongtian.7.jar%23505!/:1.0.57-dongtian.7]',
      '\tat TRANSFORMER/primordial_xiaoxiang_bridge@1.0.57-dongtian.7/cn.xiaoxiang.addons.primordial.peach.client.PeachMesh.draw(PeachMesh.java:37)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('oom');
    expect(e.oomMod).toBe('primordial_xiaoxiang_bridge');
    expect(e.suspectPage).toBe('out-of-memory-native');
    const s = buildSolution({}, e);
    expect(s.evidence).toContain('PeachMesh');
    expect(s.evidence).toContain('不能断定是 Java 堆耗尽');
    expect(s.steps.join(' ')).toContain('PeachMesh');
    expect(s.steps.join(' ')).toContain('primordial_xiaoxiang_bridge');
  });

  it('JPMS 运行库 split package 不把目标模组当成更新对象', () => {
    const log = [
      'Error while resolving modules. java.lang.module.ResolutionException: Modules java.annotation and jsr305 export package javax.annotation to module netherportalfix',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('module_split_package');
    const s = buildSolution({}, e);
    expect(s.fault).toContain('启动器模块库重复导出包');
    expect(s.steps.join(' ')).toContain('libraries');
    expect(s.steps.join(' ')).not.toContain('更新 netherportalfix');
    expect(s.notes.join(' ')).toContain('不是模组缺前置');
  });

  it('实时世界 tick 的 CME 即使没有 crash report 也使用具体调用链', () => {
    const log = [
      '[Server thread/INFO]: Steve加入了游戏',
      '[Server thread/ERROR]: Encountered an unexpected exception',
      'net.minecraft.ReportedException: Exception ticking world',
      '\tat net.minecraft.server.MinecraftServer.tickServer(MinecraftServer.java:10)',
      'Caused by: java.util.ConcurrentModificationException',
      '\tat java.util.HashMap$HashIterator.nextNode(HashMap.java:1597)',
      '\tat net.minecraft.server.level.DistanceManager.poll(DistanceManager.java:119)',
      'Suspected Mods: NONE',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    const e = extractEntities(log);
    expect(e.type).toBe('concurrent_world');
    const s = buildSolution({}, e);
    expect(s.evidence).toContain('DistanceManager.poll');
    expect(s.steps.join(' ')).not.toContain('战利品表');
    expect(ENTITY_LABEL[e.type]).toBe('concurrentmodificationexception');
  });

  it('帧缓冲证据保留 Ponder UI 自定义渲染目标调用链', () => {
    const log = [
      'java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED',
      '\tat TRANSFORMER/minecraft@1.21.1/com.mojang.blaze3d.pipeline.RenderTarget.enableStencil(RenderTarget.java:284)',
      '\tat TRANSFORMER/ponder@1.0.82+mc1.21.1/net.createmod.catnip.platform.NeoForgeClientHooksHelper.enableStencilBuffer(NeoForgeClientHooksHelper.java:86)',
      '\tat TRANSFORMER/ponder@1.0.82+mc1.21.1/net.createmod.catnip.gui.UIRenderHelper$CustomRenderTarget.create(UIRenderHelper.java:388)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('gl_framebuffer');
    expect(e.glMod).toBe('ponder');
    const s = buildSolution({}, e);
    expect(s.evidence).toContain('CustomRenderTarget.create');
    expect(s.evidence).toContain('NeoForgeClientHooksHelper.enableStencilBuffer');
    expect(s.steps.join(' ')).toContain('自定义渲染目标');
  });

  it('Fabric 多版本清单不混淆 Loader 与 Minecraft，并成套给出 Fix 和 Java 要求', () => {
    const log = [
      'Selected Minecraft version: 1.21.1 Fabric 0.18.6',
      'Java Runtime: Internal-21',
      'Immediate reason: [HARD_DEP_NO_CANDIDATE language 1.0 {depends fabricloader @ [>=0.19.5]}, HARD_DEP version_a 1.0 {depends minecraft @ [1.20.1]}, HARD_DEP version_b 1.0 {depends minecraft @ [1.21.11]}, HARD_DEP future 1.0 {depends minecraft @ [26.1], java @ [>=25]}]',
      " - 模组 'Language' (language) 1.0 需要 模组 'Fabric Loader' (fabricloader) 的 0.19.5 及以上版本，但已经安装了的版本 0.18.6 不对！",
      " - 模组 'Version A' (version_a) 1.0 需要 'Minecraft' (minecraft) 的 1.20.1 版本，但已经安装了的版本 1.21.1 不对！",
      " - 模组 'Version B' (version_b) 1.0 需要 'Minecraft' (minecraft) 的 1.21.11 版本，但已经安装了的版本 1.21.1 不对！",
      " - 模组 'Future' (future) 1.0 需要 'Minecraft' (minecraft) 的 26.1 版本，但已经安装了的版本 1.21.1 不对！",
      " - 模组 'Future' (future) 1.0 需要 'OpenJDK 64-Bit Server VM' (java) 的 25 及以上版本，但已经安装了的版本 21 不对！",
      "Fix: add [], remove [], replace [[fabricloader 0.18.6] -> add:fabricloader 0.19.5 ([[0.19.5,∞)])]",
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('dep_version_mismatch');
    const s = buildSolution({}, e);
    expect(JSON.stringify(s)).not.toContain('undefined');
    expect(s.steps.join(' ')).toContain('0.19.5');
    expect(s.steps.join(' ')).not.toContain('Fabric Loader 从 0.19.5');
    expect(s.steps.join(' ')).toContain('以上约束必须一起满足');
    expect(s.steps.join(' ')).toContain('Java');
    expect(s.steps.join(' ')).toContain('25');
    expect(s.steps.join(' ')).toContain('version_a');
    expect(s.steps.join(' ')).toContain('version_b');
    expect(s.steps.join(' ')).toContain('future');
  });

  it('资源命名空间警告和被捕获的模型异常不标成崩溃', () => {
    const log = [
      '[Render thread/WARN]: Non [a-z0-9_.-] character in namespace LICENSE in pack , ignoring',
      '[Worker-ResourceReload-0/ERROR]: Failed to load model example:models/entity/broken.json',
      'java.lang.IllegalStateException: Not a JSON Object: [',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const entries = [
      { id: '/error/错误码/resource-location-invalid-char', title: '资源 ID', severity: 'crash', fingerprints: ['non [a-z0-9_.-] character in namespace'], exceptionClasses: [] },
      { id: '/error/错误码/illegalstateexception', title: '非法状态', severity: 'crash', fingerprints: ['java.lang.IllegalStateException:'], exceptionClasses: ['illegalstateexception'] },
    ];
    const result = matchError(log, entries);
    expect(result.find((r) => r.entry.id.endsWith('resource-location-invalid-char')).severity).toBe('warning');
    expect(result.find((r) => r.entry.id.endsWith('illegalstateexception')).severity).toBe('degraded');
  });

  it('加载器前置的其它请求方不会串行，会话锁使用存档异常页', () => {
    const deps = extractEntities([
      'Missing or unsupported mandatory dependencies:',
      "\tMod ID: 'forge', Requested by: 'punchy_moves', Expected range: '[47.4.13,)', Actual version: '47.3.22'",
      "\tMod ID: 'geckolib', Requested by: 'the_arg_container', Expected range: '[0,)', Actual version: '[MISSING]'",
    ].join('\n'));
    expect(buildSolution({}, deps).steps.join(' ')).toContain('为 the_arg_container 安装 geckolib');
    expect(buildSolution({}, deps).steps.join(' ')).not.toContain('和 punchy_moves 一起放进 mods');
    const lock = extractEntities([
      'Description: Starting integrated server',
      'java.lang.IllegalStateException: Lock is no longer valid',
      '\tat net.minecraft.world.level.storage.LevelStorage$Session.checkValid(LevelStorage.java:415)',
    ].join('\n'));
    expect(lock.type).toBe('session_lock');
    expect(ENTITY_LABEL[lock.type]).toBe('illegalstateexception');
  });

  it('原版 SoundSystem 实时 CME 仍提供页面且不点名第三方模组', () => {
    const log = [
      '[Server thread/INFO]: Steve加入了游戏',
      '[Render thread/ERROR]: Unreported exception thrown!',
      'java.util.ConcurrentModificationException: null',
      '\tat net.minecraft.client.sound.SoundSystem.tick(SoundSystem.java:259)',
      '\tat net.minecraft.client.MinecraftClient.tick(MinecraftClient.java:1966)',
      '[Server thread/INFO]: Stopping server',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    expect(detectLaunchState(log)).toBe('failed');
    const e = extractEntities(log);
    const s = buildSolution({}, e);
    expect(s.fault).toContain('ConcurrentModificationException');
    expect(s.evidence).toContain('SoundSystem.tick');
    expect(s.steps.join(' ')).not.toContain('移除 mod');
    expect(ENTITY_LABEL[e.type]).toBe('concurrentmodificationexception');
  });

  it('最终成员链接错误通过真实 jar 帧识别 Actinium 而非早期 AppleCore', () => {
    const log = [
      '\tAppleCore\tapplecore{3.4.0} [AppleCore] (AppleCore-mc1.12.2-3.4.0.jar)',
      '---- Minecraft Crash Report ----',
      'Description: Rendering overlay',
      'java.lang.NoSuchMethodError: it.unimi.dsi.fastutil.ints.Int2ObjectMap.computeIfAbsent(ILit/unimi/dsi/fastutil/ints/Int2ObjectFunction;)Ljava/lang/Object;',
      '\tat com.gtnewhorizons.angelica.glsm.texture.TextureInfoCache.getInfo(TextureInfoCache.java:71)',
      '\tat TRANSFORMER/actinium@0.1.1/com.gtnewhorizons.angelica.glsm.texture.TextureInfoCache.getInfo(TextureInfoCache.java:71)',
    ].join('\n');
    const e = extractEntities(log);
    expect(['linkage', 'final_member_mismatch']).toContain(e.type);
    expect(buildSolution({}, e).steps.join(' ')).toContain('actinium');
    expect(buildSolution({}, e).steps.join(' ')).not.toContain('AppleCore');
  });

  it('Log4j 崩溃报告格式化缺方法使用日志组件专用方案', () => {
    const log = [
      '[main/INFO]: Caused by: java.lang.NoSuchMethodError: org.apache.logging.log4j.core.impl.ThrowableProxy.formatExtendedStackTraceTo(Ljava/lang/StringBuilder;)V',
      '\tat cpw.mods.modlauncher.log.TransformingThrowablePatternConverter.generateEnhancedStackTrace(TransformingThrowablePatternConverter.java:87)',
      '\tat net.minecraftforge.fml.CrashReportExtender.generateEnhancedStackTrace(CrashReportExtender.java:65)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('log4j_linkage');
    const s = buildSolution({}, e);
    expect(s.fault).toContain('Log4j');
    expect(s.steps.join(' ')).not.toContain('移除 mod');
  });

  it('Forge 早期窗口初始化超时不被通用 IllegalStateException 掩盖', () => {
    const log = [
      'Failed to initialize graphics window with current settings.',
      'Timed out trying to setup the Game Window.',
      'java.lang.IllegalStateException: We died but didn\'t somehow?',
      '\tat net.minecraftforge.fml.earlydisplay.DisplayWindow.initWindow(DisplayWindow.java:440)',
    ].join('\n');
    expect(detectLaunchState(log)).toBe('failed');
    expect(detectOutcome(log)).toBe('crashed');
    const e = extractEntities(log);
    expect(e.type).toBe('window_init_timeout');
    expect(buildSolution({}, e).fault).toContain('图形窗口初始化超时');
  });
});

describe('第 20 批真实日志定向回归', () => {
  it('早期无关缺类不遮住最后一次缺类的真实 TRANSFORMER 调用方', () => {
    const log = [
      'Caused by: java.lang.NoClassDefFoundError: org/example/EarlierProblem',
      '\tat TRANSFORMER/forge@47.4.16/net.minecraftforge.registries.GameData.init(GameData.java:107)',
      'Caused by: java.lang.RuntimeException: java.lang.NoClassDefFoundError: mods/flammpfeil/slashblade/item/ItemSlashBlade',
      '\tat TRANSFORMER/fantasy_ending@2.7.20/com.mega.uom.compat.slash_blade.SlashBladeSafeClass.wrappedItemStackInit(SlashBladeSafeClass.java:17)',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.world.item.ItemStack.<init>(ItemStack.java:155)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('missing_class');
    expect(e.missingClass).toBe('mods.flammpfeil.slashblade.item.ItemSlashBlade');
    expect(e.missingCallerMod).toBe('fantasy_ending');
    expect(e.missingCallerClass).toContain('SlashBladeSafeClass.wrappedItemStackInit');
    expect(e.modId).toBe('fantasy_ending');
    expect(buildSolution({}, e).steps.join(' ')).toContain('fantasy_ending');
    expect(buildSolution({}, e).steps.join(' ')).not.toContain('核对 forge');
  });
  it('最终 CIF 清除早期 accessor 字段，并使用真实目标类', () => {
    const log = [
      'InvalidAccessorException: @Accessor field register in GameRulesAccessor was not found',
      'Caused by: org.spongepowered.asm.mixin.injection.throwables.InjectionError: Critical injection failure: Callback method twilightforest$initMagicPaintingTextureManager(Lnet/minecraft/client/RunArgs;)V in twilightforest.mixins.json:MinecraftMixin from mod twilightforest failed injection check, (0/1) succeeded. Scanned 0 target(s). No refMap loaded.',
      'FormattedException: java.lang.RuntimeException: Mixin transformation of net.minecraft.client.MinecraftClient failed',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('mixin');
    expect(e.modId).toBe('twilightforest');
    expect(e.targetClass).toBe('net.minecraft.client.MinecraftClient');
    expect(e.scannedCount).toBe(0);
    expect(e.accessorField).toBeUndefined();
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'Mixin' }, e);
    expect(s.fault).not.toContain('GameRulesAccessor');
    expect(s.steps.join(' ')).toContain('不等于目标类缺失');
  });

  it('无消息服务端 tick NPE 使用直接回调栈，进世界后的致命异常不判正常退出', () => {
    const log = [
      '[Server thread/INFO]: logged in with entity id 1',
      '[Server thread/INFO]: Sound engine started',
      '[Client thread/INFO]: Stopping!',
      '[Server thread/ERROR]: Encountered an unexpected exception',
      'java.lang.NullPointerException',
      '\tat net.mx.eaddons.item.TotemOfMaliceEventHandler.onServerTick(TotemOfMaliceEventHandler.java:135)',
      '\tat net.minecraft.server.MinecraftServer.tick(MinecraftServer.java:712)',
      '[Server thread/ERROR]: This crash report has been saved to: crash-server.txt',
    ].join('\n');
    expect(detectOutcome(log)).toBe('crashed');
    const e = extractEntities(log);
    expect(e.type).toBe('server_tick_npe');
    expect(e.stMod).toBe('eaddons');
    expect(e.stMethod).toBe('onServerTick');
    expect(buildSolution({}, e).evidence).toContain('eaddons');
  });

  it('实体装备 CME 覆盖后续后台 JSON 异常，并保留 Maid 调用链', () => {
    const log = [
      '[Server thread/ERROR]: Encountered an unexpected exception',
      'net.minecraft.ReportedException: Ticking entity',
      'Caused by: java.util.ConcurrentModificationException',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.nbt.CompoundTag.equals(CompoundTag.java:447)',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.world.entity.LivingEntity.handler$eca000$collectEquipmentChanges(LivingEntity.java:45151)',
      '\tat TRANSFORMER/touhou_little_maid@1.5.3/com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid.m_8119_(EntityMaid.java:533)',
      '[Render thread/ERROR]: Reported exception thrown!',
      'Caused by: java.io.EOFException: End of input at line 1 column 1 path $',
      '# Process exited with status: exit code: 0xffffffff',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('concurrent_mod');
    expect(e.concurrentMod).toBe('touhou_little_maid');
    expect(e.concurrentEquipmentChain).toContain('CompoundTag.equals');
    expect(e.concurrentEquipmentChain).toContain('EntityMaid');
    expect(buildSolution({}, e).fault).toContain('ConcurrentModificationException');
  });

  it('Lua 换弹根因从 reload 帧归属，不把最外层实体 ID 当换弹模组', () => {
    const log = [
      'net.minecraft.ReportedException: Ticking entity',
      'Caused by: org.luaj.vm2.LuaError: bad argument: boolean expected, got nil',
      '\tat TRANSFORMER/luaj.core.figura@3.0.8/org.luaj.vm2.LuaValue.argerror(LuaValue.java:1233)',
      '\tat TRANSFORMER/tacz@1.2.0/com.tacz.guns.item.ModernKineticGunItem.lambda$startReload$11(ModernKineticGunItem.java:162)',
      '\tat TRANSFORMER/tacz@1.2.0/com.tacz.guns.item.ModernKineticGunItem.startReload(ModernKineticGunItem.java:162)',
      '\tat TRANSFORMER/tacznpcs@2.1.0/mod.cdv.tnpc.entity.AutoGunOperator.reload(AutoGunOperator.java:516)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.tickRootCause).toContain('LuaError');
    expect(e.tickReloadMods).toEqual(['tacz', 'tacznpcs']);
    expect(e.tickMod).toBe('tacz');
    expect(buildSolution({}, e).fault).toContain('LuaError');
  });

  it('ICCE 按 jar 名识别目标模组，并保留实际注入调用帧', () => {
    const log = [
      'Found mod file beyonddimensions-1.20.1-forge-0.8.11.jar of type MOD',
      'Caused by: java.lang.IncompatibleClassChangeError: class com.amicbeam.beyondcraftlines.common.runtime.CraftlineDashboardBlockEntity overrides final method com.wintercogs.beyonddimensions.common.block.entity.NetedBlockEntity.m_5995_()V',
      '\tat TRANSFORMER/beyond_craftlines@0.6.0/com.amicbeam.beyondcraftlines.common.init.CraftlinesBlocks.lambda$static$1(CraftlinesBlocks.java:19)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('linkage');
    expect(e.linkageCallerMod).toBe('beyond_craftlines');
    expect(e.iccTargetMod).toBe('beyonddimensions');
    expect(e.finalAttributedFrame).toContain('CraftlinesBlocks.lambda$static$1');
  });

  it('Fabric 英文 Fix 同时保留前置精确替换与 Minecraft 约束', () => {
    const log = [
      'Immediate reason: [HARD_DEP create_enchantment_industry 2.5.2-c {depends create_dragons_plus @ [1.11.4-p1]}, HARD_DEP expore 26.3-0.1 {depends minecraft @ [~26.3]}]',
      'Fix: add [], remove [], replace [[create_dragons_plus 1.11.8] -> add:create_dragons_plus 1.11.4-p1 ([[1.11.4-p1,1.11.4-p1]])]',
      " - 模组 'ExpOre' (expore) 26.3-0.1 需要 'Minecraft' (minecraft) 的 从 26.3（含）到 26.4-（不含）的任意版本，但已经安装了的版本 26.1.2 不对！",
      'Incompatible mods found!',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('fabric_version_mismatch');
    const s = buildSolution({ id: 'fabric-incompatible', title: 'Fabric' }, e);
    expect(s.evidence).toContain('1.11.8');
    expect(s.steps.join(' ')).toContain('1.11.4-p1');
    expect(s.steps.join(' ')).toContain('26.1.2');
  });

  it('压缩保留资源包 OOM 与 Stopping，恢复流程显示非崩溃方案', () => {
    const noise = Array.from({ length: 900 }, (_, i) => `[INFO] model warning ${i}`).join('\n');
    const log = `${noise}\nCaught error loading resourcepacks, removing all selected resourcepacks\nCaused by: java.lang.OutOfMemoryError: Java heap space\n${noise}\n[Render thread/INFO]: Stopping!\n# Process exited with status: exit code: 1`;
    const t = condenseLog(log, 20000);
    expect(t).toContain('Caught error loading resourcepacks');
    expect(t).toContain('Stopping!');
    const e = extractEntities(t);
    expect(e.resourcePackOomRecovered).toBe(true);
    expect(detectOutcome(log)).toBe('launched');
    expect(detectLaunchState(log)).toBe('failed');
    expect(buildSolution({}, e).fault).toContain('不是已确认的最终进程崩溃');
  });

  it('libc hs_err 保留完整原生帧与早期 Cacio 记录', () => {
    const log = [
      'Cacio: initializing gl4es',
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# SIGSEGV (0xb) at pc=0x1234',
      '# Problematic frame:',
      '# C  [libc.so+0x71e10]  __strlen_aarch64+0x10',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('native_crash');
    expect(e.nativeFrame).toContain('__strlen_aarch64+0x10');
    const s = buildSolution({}, e);
    expect(s.evidence).toContain('__strlen_aarch64');
    expect(s.evidence).toContain('Cacio');
    expect(s.steps.join(' ')).not.toContain('移除带本地库');
  });

  it('YAML 配置读取失败不套用 TOML 修复说明', () => {
    const log = [
      "Caused by: java.lang.RuntimeException: Failed to load file: config\\extraquests\\config.yml.",
      '\tat knot//com.vecoo.extraquests.ExtraQuests.loadConfig(ExtraQuests.java:51)',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('config_parse');
    const s = buildSolution({}, e);
    expect(s.notes.join(' ')).toContain('YAML');
    expect(s.notes.join(' ')).not.toContain('TOML');
  });
});
