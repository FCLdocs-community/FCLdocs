import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildSolution, cleanVersion, extractEntities, formatRange } from './solutions';
import { ENTITY_LABEL } from './entityLabels';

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
    expect(kw.steps.join('\n')).toContain('Flywheel');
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
    expect(s.steps.join('\n')).toContain('Forbric');
    expect(s.steps.join('\n')).toContain('纯 Fabric');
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
    expect(s.steps[0]).toContain('FCL');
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
    expect(e.cslBroken).toBe(true);
    const s = buildSolution({ id: 'mod-dependency-missing', title: 'x' }, e);
    expect(s.fault).toContain('CustomSkinLoader');
    expect(s.steps.join('\n')).toContain('CustomSkinLoader');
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
    expect(e.suspectPage).toBe('nosuchfielderror');
    const s = buildSolution({ id: 'nosuchfielderror', title: 'x' }, e);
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
    expect(s.steps.join('\n')).toContain('Java 8');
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
    expect(s.steps[0]).toContain('MobileGlues');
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
      'java.lang.ClassNotFoundException: sun/java2d/SurfaceManagerFactory',
      '\tat com.github.caciocavallosilano.cacio.agent.CTCJavaAgent.initializeCTCEnvironment(CTCJavaAgent.java:52)',
      'Caused by: java.lang.NullPointerException: Cannot invoke "java.util.concurrent.Future.get(long, java.util.concurrent.TimeUnit)" because "this.rendererFuture" is null',
    ].join('\n');
    const e = extractEntities(log);
    expect(e.type).toBe('old_fcl_cacio');
    expect(e.fclVersionCode).toBe('1315');
    const s = buildSolution({ id: 'launcher-launch-failed', title: 'x' }, e);
    expect(s.fault).toContain('Java 25');
    expect(s.steps[0]).toContain('更新到最新版');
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
    expect(e.type).toBe('file_not_found');
    expect(e.fileName).toBe('WhoCalled-1.1.jar');
    const s = buildSolution({ id: 'filenotfoundexception', title: 'x' }, e);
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
    const s = buildSolution({ id: 'launcher-game-not-found', title: 'x' }, e);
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
    expect(s.steps[1]).toContain('dynamic_resources');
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
    expect(s.steps.join('\n')).toContain('MobileGlues');
    expect(s.steps.join('\n')).toContain('检查系统更新和渲染器兼容性');
    expect(s.steps.join('\n')).toContain('Sodium、Iris');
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
    expect(e.optifine).toBe(true);
    const s = buildSolution({ id: 'mixin-apply-failed', title: 'mixin' }, e);
    expect(s.evidence).toContain('OptiFine');
    expect(s.steps[0]).toContain('移除 OptiFine');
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
    expect(s.steps.join('\n')).toContain('优先二选一删除');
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
    expect(s.steps.join('\n')).toContain('TieredStopAtLevel');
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
    expect(s.notes.join('')).toContain('移除模组无效');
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
    expect(s.steps.join(' ')).toContain('Theme.MaterialComponents.DayNight.NoActionBar');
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
    expect(e.sessionLockInvalid).toBe(true);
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
    expect(e.sessionLockInvalid).toBe(true);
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
    expect(s.evidence).toContain("'0xcfffffff'");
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

  it('Mixin 找不到接口类时取同包栈帧 jar 与兼容包并清掉 suspectPage', () => {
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
    expect(e.suspectPage).toBeUndefined();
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
    expect(e.sessionLockBackup).toBe(true);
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
    expect(s.steps.join('\n')).toContain('FCL 更新');
  });

  it('FCL Core 下载页空指针归到启动器内部错误', () => {
    const e = extractEntities([
      'java.lang.NullPointerException: RemoteModRepository is null',
      '\tat com.tungsten.fcl.ui.download.common.RemoteModInfoPage.<init>(RemoteModInfoPage.java:106)',
    ].join('\n'));
    expect(e.type).toBe('fcl_internal_crash');
    const s = buildSolution({ id: 'fcl-launcher-crash', title: 'FCL' }, e);
    expect(s.fault).toContain('FCL 启动器内部');
    expect(s.steps.join('\n')).toContain('launcher_log');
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
