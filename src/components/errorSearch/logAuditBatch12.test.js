import { beforeAll, describe, expect, it } from 'vitest';
import { loadProduction, readBundle } from '../../../scripts/model-experiments/lib/common.mjs';
import { analyzeLog } from './searchPipeline.js';
import { parseModList } from './solution/shared.js';

let model;
let entries;
beforeAll(async () => {
  ({ model, entries } = await loadProduction());
});

describe('日志审计第 12 批回归', () => {
  it('最终更新抑制异常不被早期资源包 JSON 覆盖', () => {
    const c = analyzeLog(model, readBundle('CviosJ'), entries);
    expect(c.entities.type).toBe('runtimeexception');
    expect(c.rootCause.lineNo).toBe(7);
    expect(c.rootCause.raw).toContain('CCEUpdateSuppressException');
    expect(c.entities.modId).toBe('carpet-org-addition');
    expect(c.solution.fault).toContain('CCE');
  }, 30000);

  it('版本检查超时与光影 uniform 各自保留真实方案', () => {
    for (const id of ['DSWm1g', 'Q0lktm']) {
      const c = analyzeLog(model, readBundle(id), entries);
      expect(c.entities.type).toBe('net_timeout');
      expect(c.solution.fault).toContain('Read timed out');
      expect(JSON.stringify(c.solution)).not.toContain('ClassNotFoundException');
    }
    const c = analyzeLog(model, readBundle('xcslD1'), entries);
    expect(c.entities.type).toBe('shader_uniform');
    expect(c.entities.modId).toBe('iris');
    expect(c.solution.fault).toContain('heldBlockLightValue');
    expect(c.solution.evidence).toContain('5');
  }, 30000);

  it('资源包版本声明与非法字体路径不再套用加载器或 Vulkan 故障', () => {
    const pack = analyzeLog(model, readBundle('4ZlJjb'), entries);
    expect(pack.entities.type).toBe('resource_pack_metadata');
    expect(pack.entities.warningOnly).toBe(true);
    expect(pack.solution.fault).not.toContain('BootstrapLauncher');
    const font = analyzeLog(model, readBundle('jsagDb'), entries);
    expect(font.entities.type).toBe('invalid_rl');
    expect(font.solution.fault).toContain('combatant');
    expect(font.solution.fault).not.toContain('Vulkan');
  }, 30000);

  it('缺少的 Mixin 类保留完整类名且不猜模组', () => {
    const c = analyzeLog(model, readBundle('f3JX9N'), entries);
    expect(c.entities.type).toBe('mixin');
    expect(c.entities.mixinName).toBe('net.diebuddies.mixins.create.MixinAbstractContraptionEntity');
    expect(c.entities.missingClass).toBeUndefined();
    expect(c.entities.modId).toBeUndefined();
    expect(c.solution.fault).toContain('MixinAbstractContraptionEntity');
  }, 30000);

  it('最终渲染 NPE 与 GL buffer 映射失败不被早期包装异常覆盖', () => {
    const npe = analyzeLog(model, readBundle('3M00Yz'), entries);
    expect(npe.entities.type).toBe('runtime_npe');
    expect(npe.rootCause.lineNo).toBe(7);
    expect(JSON.stringify(npe.solution)).not.toContain('org.cef.CefApp.startup');
    const gl = analyzeLog(model, readBundle('umE658'), entries);
    expect(gl.entities.type).toBe('render_opengl_error');
    expect(gl.rootCause.raw).toContain('Failed to map GL buffer');
    expect(gl.solution.fault).toContain('GL');
  }, 30000);

  it('原生库和压缩包根因选择具体 Caused by 并判定失败', () => {
    for (const [id, line, signature] of [['g4Tlcx', 33, 'liblwjgl.dylib'], ['yqa4Ha', 311, 'zip END header not found']]) {
      const c = analyzeLog(model, readBundle(id), entries);
      expect(c.outcome).toBe('crashed');
      expect(c.launchState).toBe('failed');
      expect(c.rootCause.lineNo).toBe(line);
      expect(c.rootCause.raw).toContain(signature);
      if (id === 'g4Tlcx') {
        expect(c.entities.libName).toBe('liblwjgl.dylib');
        expect(c.entities.needArch).toContain('arm64');
        expect(c.solution.fault).toContain('架构不匹配');
        expect(JSON.stringify(c.solution)).not.toContain('移出');
      }
    }
  }, 30000);

  it('同步工作队列缺类优先于可恢复配方错误', () => {
    const c = analyzeLog(model, readBundle('xKRUzu'), entries);
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
    expect(c.entities.type).toBe('missing_class');
    expect(c.entities.modId).toBe('bloomingnature');
    expect(c.rootCause.lineNo).toBe(2563);
    expect(c.rootCause.raw).toContain('BiolithSurfaceBuilder');
  }, 30000);

  it('最终注册表 NPE 优先于早期损坏资源包装异常', () => {
    const c = analyzeLog(model, readBundle('Obae5n'), entries);
    expect(c.entities.type).toBe('registry_object_missing');
    expect(c.rootCause.raw).toContain('Registry Object not present: forge:swim_speed');
    expect(c.solution.fault).not.toContain('armorchroma');
    expect(JSON.stringify(c.solution)).not.toContain('spectrum.json');
  }, 30000);

  it('配方根因与方案引用同一资源且已连接服务器不标 unknown', () => {
    const c = analyzeLog(model, readBundle('ZPsLex'), entries);
    expect(c.outcome).toBe('launched');
    expect(c.entities.recipeId).toBe('farmersdelight:cooking/chicken_soup');
    expect(c.entities.recipeMod).toBe('farmersdelight');
    expect(c.solution.fault).not.toContain('forge');
    expect(c.solution.fault).not.toContain('immortalers_delight');
  }, 30000);

  it('Photon GLSL S0001 保留 shader 实体，后台 401 不覆盖', () => {
    const c = analyzeLog(model, readBundle('gn1v5N'), entries);
    expect(c.entities.type).toBe('shader');
    expect(c.entities.shaderFile).toBe('shaders/core/hdr_particle.json');
    expect(c.entities.shaderStage).toBe('vertex');
    expect(c.entities.shaderId).toBe('photon:particle');
    expect(c.entities.shaderMod).toBe('photon');
    expect(c.entities.shaderError).toContain('S0001');
    expect(c.entities.warningOnly).toBe(false);
    expect(c.rootCause.raw).toContain("Couldn't compile vertex program");
    expect(c.solution.fault).toContain('photon');
  }, 30000);

  it('Java 21 class 65 最终崩溃且证据指向 ReplayRefmapWrapper', () => {
    const c = analyzeLog(model, readBundle('KW8sAm'), entries);
    expect(c.entities.type).toBe('class_version');
    expect(c.entities.requiredClass).toBe(65);
    expect(c.entities.currentClass).toBe(61);
    expect(c.entities.classOwner).toContain('ReplayRefmapWrapper');
    expect(c.entities.classOwner).not.toContain('PerformanceMixinPlugin');
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
    expect(c.solution.fault).toContain('Java 21');
    expect(c.solution.evidence).toContain('ReplayRefmapWrapper');
    expect(c.solution.evidence).not.toContain('PerformanceMixinPlugin');
  }, 30000);

  it('patched client 是原版工件，不是用户模组', () => {
    const raw = readBundle('WEAMo3');
    const rows = parseModList(raw);
    expect(rows.some((r) => r.id === 'minecraft-client-patched')).toBe(false);
    expect(rows.filter((r) => r.id === 'minecraft')).toHaveLength(1);
    const c = analyzeLog(model, raw, entries);
    expect(c.entities.type).toBe('render_pipeline_missing');
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
    expect(JSON.stringify(c.solution)).not.toContain('minecraft-client-patched-26.4.0.2-beta.jar');
  }, 30000);

  it('fdsan 与 exit 6 保留原生检查根因，不归责具体渲染器', () => {
    const c = analyzeLog(model, readBundle('SLJ2kP'), entries);
    expect(c.entities.exitCode).toBe(6);
    expect(c.entities.fdsanRaw).toContain('attempted to close file descriptor 362');
    expect(c.solution.fault).toContain('fdsan');
    expect(c.solution.evidence).toContain('6');
    expect(c.solution.fault).not.toMatch(/Krypton|MobileGlues|Zink|Vulkan/);
    expect(c.solution.evidence).not.toMatch(/Krypton|MobileGlues|Zink/);
  }, 30000);

  it('Connector 的 minecraft MISSING 按兼容解析，不建议安装 minecraft', () => {
    const c = analyzeLog(model, readBundle('pvhbq5'), entries);
    expect(c.entities.depLoaderMissing.ids).toContain('minecraft');
    expect(c.entities.depLoaderIsFabric).toBe(true);
    expect(c.solution.fault).toContain('Connector');
    expect(c.solution.evidence).toContain('[MISSING]');
    expect(c.solution.steps.join('\n')).not.toMatch(/安装.*minecraft/);
  }, 30000);

  it('gca residents.json 配置损坏保留具体文件与调用帧', () => {
    const c = analyzeLog(model, readBundle('b6MBOS'), entries);
    expect(c.entities.type).toBe('config_parse');
    expect(c.entities.configFile).toBe('residents.json');
    expect(c.entities.configMod).toBe('gca');
    expect(c.solution.fault).toContain('residents.json');
    expect(JSON.stringify(c.solution)).not.toMatch(/配方|数据包|物品|模型/);
  }, 30000);

  it('同时保留 voxy 与 iris、gca 与 Minecraft 的冲突', () => {
    const c = analyzeLog(model, readBundle('tZNvSi'), entries);
    expect(c.entities.type).toBe('fabric_version_mismatch');
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
    expect(c.entities.dependencyIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ requester: 'voxy', target: 'iris', relation: 'breaks' }),
      expect.objectContaining({ requester: 'gca', target: 'minecraft', relation: 'requires' }),
    ]));
    expect(c.entities.modIncompatibilities).toEqual(expect.arrayContaining([
      expect.objectContaining({ requester: 'voxy', target: 'iris' }),
    ]));
    expect(c.entities.conflicts.map((x) => [x.aId, x.bId])).toEqual(
      expect.arrayContaining([['voxy', 'iris'], ['gca', 'minecraft']]));
    expect(c.solution.evidence).toContain('voxy');
    expect(c.solution.evidence).toContain('iris');
    expect(c.solution.evidence).toMatch(/gca|gugle/i);
  }, 30000);

  it('FMLConfig NPE 不归责外层 Window 包装', () => {
    const c = analyzeLog(model, readBundle('CfjkkJ'), entries);
    expect(c.entities.type).toBe('loader_config_null');
    expect(c.rootCause.lineNo).toBe(1121);
    expect(c.entities.finalAttributedFrame).toBeUndefined();
    expect(c.entities.runtimeFrame).toBeUndefined();
    expect(JSON.stringify(c.entities)).not.toContain('blaze3d.platform.Window');
    expect(c.solution.fault).toContain('加载器自身配置');
  }, 30000);

  it('Mixin LVT 保留 epicfight 归属与 Expected/Found 类型', () => {
    const c = analyzeLog(model, readBundle('sTuckA'), entries);
    expect(c.entities.modId).toBe('epicfight');
    expect(c.entities.mixinName).toBe('client.MixinLevelRenderer');
    expect(c.entities.mixinLvtOpcode).toBe(843);
    expect(c.solution.evidence).toContain('Ljava/util/Iterator;');
    expect(c.solution.evidence).toContain('Lit/unimi/dsi/fastutil/objects/ObjectListIterator;');
    expect(c.solution.evidence).toContain('epicfight$renderLevel');
    expect(JSON.stringify(c.entities)).not.toContain('"modId":"epicfight-"');
  }, 30000);

  it('malloc 原生顶点缓冲区失败不写成 mmap', () => {
    const c = analyzeLog(model, readBundle('fNDBXk'), entries);
    expect(c.entities.type).toBe('native_oom');
    expect(c.entities.nativeAllocKind).toBe('malloc');
    expect(c.entities.oomNativeBuffer).toBe(true);
    expect(c.entities.oomCaller).toContain('ChunkMeshBufferBuilder');
    expect(c.solution.fault).toContain('原生顶点缓冲区扩容失败');
    expect(JSON.stringify(c.solution)).not.toContain('mmap');
    expect(JSON.stringify(c.solution)).not.toContain('移出 client');
  }, 30000);

  it('Voxy 调用 LWJGL JNI 符号缺失时不移除 Voxy', () => {
    const c = analyzeLog(model, readBundle('wELefh'), entries);
    expect(c.entities.libName).toBe('libc.so.6');
    expect(c.entities.libMod).toBe('voxy');
    expect(c.solution.steps.join(' ')).toContain('LWJGL');
    expect(c.solution.steps.join(' ')).toMatch(/调用方/);
    expect(c.solution.steps.join(' ')).not.toMatch(/移出\s*voxy|移除\s*voxy/);
  }, 30000);

  it('最终 Minecraft NPE 不混入早期 Cef 原生库事实', () => {
    const c = analyzeLog(model, readBundle('Gz7wxV'), entries);
    expect(c.rootCause.lineNo).toBe(990);
    expect(c.entities.finalAttributedFrame).toContain('net.minecraft.client.Minecraft.m_91279_');
    expect(c.entities.runtimeFrame).toBeUndefined();
    expect(c.entities.libName).toBeUndefined();
    expect(JSON.stringify(c.solution)).not.toContain('org.cef.CefApp.startup');
    expect(JSON.stringify(c.solution)).not.toContain('d3dcompiler_47.dll');
  }, 30000);

  it('Vulkan descriptor set 分配失败使用专用方案', () => {
    const c = analyzeLog(model, readBundle('Op2Pbc'), entries);
    expect(c.entities.type).toBe('vulkan_descriptor_allocation_failed');
    expect(c.rootCause.lineNo).toBe(828);
    expect(c.entities.modId).toBeUndefined();
    expect(c.solution.fault).toContain('descriptor set');
    expect(c.solution.evidence).toContain('VulkanCommandEncoder.allocateDescriptorSet');
    expect(c.solution.steps.join(' ')).toContain('OpenGL');
    expect(c.solution.steps.join(' ')).not.toMatch(/Failed to load registries|重新加载注册表/);
  }, 30000);

  it('fastutil LevelTicks 世界 NPE 不推渲染器', () => {
    const c = analyzeLog(model, readBundle('4FjTEb'), entries);
    expect(c.entities.npeWorldTick).toBe(true);
    expect(c.entities.npeWorldFrame).toContain('net.minecraft.world.ticks.LevelTicks');
    expect(c.solution.fault).toContain('LevelTicks');
    expect(c.solution.evidence).toContain('fastutil');
    expect(c.solution.evidence).toContain('Exception ticking world');
    expect(c.solution.steps.join(' ')).not.toMatch(/先更新渲染器|移出.{0,8}渲染/);
  }, 30000);

  it('世界 tick NPE 保留 ticking_world，不因早期模型解析回退', () => {
    const c = analyzeLog(model, readBundle('Hyw7Jx'), entries);
    expect(c.entities.type).toBe('ticking_world');
    expect(c.rootCause.raw).toContain('Exception ticking world');
    expect(c.entities.worldCause).toContain('NullPointerException');
    expect(c.solution.fault).toContain('世界 tick');
    expect(c.solution.steps.join(' ')).not.toContain('渲染器');
    expect(c.solution.steps.join(' ')).not.toContain('光影');
  }, 30000);

  it('voicechat 缺失 LWJGL 方法时点名配套关系', () => {
    const c = analyzeLog(model, readBundle('g4K2v0'), entries);
    expect(c.rootCause.lineNo).toBe(1964);
    expect(c.entities.memberOwner).toBe('voicechat');
    expect(c.entities.memberTargetOwner).toBe('lwjgl');
    expect(c.solution.fault).toMatch(/voicechat|Simple Voice Chat/i);
    expect(c.solution.evidence).toContain('1.21.11-2.6.21');
    expect(c.solution.evidence).toContain('SoundManager.create');
  }, 30000);

  it('注册表 delegate null 使用最终 the_sift 归属，不混早期冲突', () => {
    const c = analyzeLog(model, readBundle('4IiaHo'), entries);
    expect(c.rootCause.lineNo).toBe(2242);
    expect(c.entities.modId).toBe('the_sift');
    expect(c.entities.modVersion).toBe('2.0.6');
    expect(c.solution.fault).toContain('BlockColors');
    expect(c.solution.fault).toMatch(/delegate/);
    expect(c.solution.evidence).toContain('WillowFoliageColorsMixin');
    expect(JSON.stringify(c.solution)).not.toContain('yaoshan_delight');
    expect(JSON.stringify(c.solution)).not.toContain('primordial_bridge');
  }, 30000);

  it('Fabric 冲突与 Loader 版本要求 root 落到 Immediate reason', () => {
    for (const [id, line, cue] of [['13Ih1b', 4, 'NEG_HARD_DEP'], ['kb8Zsm', 3, 'HARD_DEP_NO_CANDIDATE']]) {
      const c = analyzeLog(model, readBundle(id), entries);
      expect(c.rootCause.lineNo).toBe(line);
      expect(c.rootCause.raw).toContain(cue);
      expect(c.rootCause.raw).not.toContain('FormattedException');
    }
  }, 30000);

  it('CIF callback 首参数优先于触发加载帧', () => {
    const c = analyzeLog(model, readBundle('6eTlBQ'), entries);
    expect(c.entities.modId).toBe('architectury');
    expect(c.entities.targetClass).toBe('net.minecraft.world.level.levelgen.feature.stateproviders.BlockStateProvider');
    expect(JSON.stringify(c.solution)).not.toContain('DataComponents');
  }, 30000);

  it('JVM 创建失败落到直接原因，无具体选项时不虚构 +/- 修复', () => {
    const c = analyzeLog(model, readBundle('b5oAUg'), entries);
    expect(c.rootCause.lineNo).toBe(170);
    expect(c.rootCause.raw).toBe('Error: Could not create the Java Virtual Machine.');
    expect(c.solution.steps[0]).toContain('排查实验');
    expect(c.solution.steps[0]).not.toContain('把该选项补成');
    expect(JSON.stringify(c.solution)).not.toContain('Missing +/- setting for VM option');
  }, 30000);

  it('内置进度解析使用数据方案，不受后续网络错误覆盖', () => {
    const c = analyzeLog(model, readBundle('kykbVE'), entries);
    expect(c.top.id).toBe('data-parse-general');
    expect(c.entities.type).toBe('data_parse_general');
    expect(c.entities.advancementId).toBe('minecraft:recipes/food/cake');
    expect(c.rootCause.lineNo).toBe(3306);
    expect(c.outcome).toBe('launched');
    expect(c.launchState).toBe('normal');
    expect(c.solution.fault).not.toContain('配置文件解析失败');
  }, 30000);

  it('Vulkan 设备丢失不虚构 OpenGL 切换修复', () => {
    for (const id of ['y6Eg6h', 'FED6XU']) {
      const c = analyzeLog(model, readBundle(id), entries);
      expect(c.entities.type).toBe('gpu_device_loss');
      expect(c.outcome).toBe('crashed');
      expect(c.launchState).toBe('failed');
      expect(c.solution.steps[0]).not.toMatch(/切到 OpenGL|切换到 OpenGL/);
      expect(c.solution.steps.join(' ')).toMatch(/Vulkan|驱动/);
    }
  }, 30000);

  it('缺失依赖方案归请求方，不混同目标 mod ID', () => {
    const c = analyzeLog(model, readBundle('xGx1YF'), entries);
    expect(c.rootCause.lineNo).toBe(301);
    expect(c.entities.modId).toBe('mtr-ante-nest-patch');
    expect(JSON.stringify(c.solution)).toContain('mtr-ante-nest-patch');
    expect(c.solution.fault).not.toMatch(/MTR3 Next Technology Addon（mtr）/);
  }, 30000);

  it('Java FontManager 原生库失败归 Java 运行时', () => {
    const c = analyzeLog(model, readBundle('qtxZkP'), entries);
    expect(c.top.id).toBe('java-runtime-broken');
    expect(c.entities.type).toBe('jvm_broken');
    expect(c.rootCause.lineNo).toBe(42);
    expect(c.solution.fault).toContain('Java 运行时');
    expect(c.solution.steps[0]).toContain('重新下载');
    expect(c.solution.steps.join(' ')).not.toMatch(/下载所谓兼容模组/);
  }, 30000);

  it('Fabric 多组件冲突保留 Java 17 并落到 Immediate reason', () => {
    const c = analyzeLog(model, readBundle('UU0n0H'), entries);
    expect(c.entities.type).toBe('fabric_conflict');
    expect(c.rootCause.lineNo).toBe(7);
    expect(c.entities.javaReqs[0].actual).toBe('17');
    expect(JSON.stringify(c.solution)).toContain('Java 从 17');
    expect(JSON.stringify(c.solution)).not.toContain('Java 从 MISSING');
    expect(JSON.stringify(c.solution)).toMatch(/cts_compats|terrain_slabs|geo_mod_impl/);
  }, 30000);

  it('资源包 ZIP 损坏点名文件且不指向 mods jar', () => {
    const c = analyzeLog(model, readBundle('3tMhoK'), entries);
    expect(c.entities.type).toBe('zip_corrupt');
    expect(c.rootCause.lineNo).toBe(2671);
    expect(c.entities.file).toContain('Mizunos 16 Craft JE_1.20.1-1.0_230720 (1).zip');
    expect(c.solution.fault).toContain('Mizunos 16 Craft');
    expect(JSON.stringify(c.solution)).not.toMatch(/移出 jar|放回 mods/);
  }, 30000);

  it('裸 JVM 创建失败不虚构具体选项', () => {
    const c = analyzeLog(model, readBundle('jptnvc'), entries);
    expect(c.entities.type).toBe('jvm_broken');
    expect(c.rootCause.lineNo).toBe(203);
    expect(JSON.stringify(c.solution)).not.toContain('Missing +/- setting for VM option');
    expect(c.solution.steps[0]).toContain('排查实验');
  }, 30000);

  it('phase 形式 MixinApplyError 保留配置与精确目标类', () => {
    const c = analyzeLog(model, readBundle('oasa6p'), entries);
    expect(c.entities.mixinConfig).toBe('a_belated_gift.mixins.json');
    expect(c.entities.mixinName).toBe('client.MixinLayerMainBlade');
    expect(c.entities.modId).toBe('a_belated_gift');
    expect(c.entities.targetClass).toBe('mods.flammpfeil.slashblade.client.renderer.layers.LayerMainBlade');
    expect(c.solution.fault).toContain('a_belated_gift');
  }, 30000);

  it('全局堆 OOM 不把 securejarhandler 写成唯一根因', () => {
    const c = analyzeLog(model, readBundle('YQZIgc'), entries);
    expect(c.top.id).toBe('out-of-memory-heap');
    expect(c.entities.type).toBe('oom');
    expect(c.rootCause.lineNo).toBe(2493);
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
    expect(JSON.stringify(c.solution)).not.toMatch(/移出 securejarhandler|唯一根因.*securejarhandler/);
  }, 30000);

  it('缺模型按真实引用方归属并过滤无关 loader', () => {
    const c = analyzeLog(model, readBundle('IL9iWR'), entries);
    expect(c.entities.modelReferrer).toBe('pokecoin');
    expect(c.entities.modelResource).toBe('minecraft:models/three_pokeball_trophy.json');
    expect(JSON.stringify(c.solution)).not.toContain('refinedstorage');
    expect(c.solution.fault).toContain('pokecoin');
  }, 30000);

  it('Fabric 全版本 breaks 建议移除冲突方其一', () => {
    const c = analyzeLog(model, readBundle('NUbT5S'), entries);
    expect(c.entities.type).toBe('fabric_conflict');
    expect(c.rootCause.lineNo).toBe(3);
    expect(c.solution.steps[0]).toMatch(/移除 ukus-armor-hud 或 armor_hud 其一/);
    expect(c.solution.steps.join(' ')).not.toMatch(/将 uku's Armor HUD.*替换为满足/);
  }, 30000);

  it('SDL3 未定位不断言 LWJGL 过旧或 ABI 不兼容', () => {
    const c = analyzeLog(model, readBundle('7cORwY'), entries);
    expect(c.entities.type).toBe('native_lib');
    expect(c.rootCause.lineNo).toBe(386);
    expect(c.solution.fault).toBe('libSDL3.so 未能被定位或加载');
    expect(c.solution.notes.join(' ')).toContain('不能单凭此断言 LWJGL 过旧、架构不兼容或文件损坏');
  }, 30000);

  it('资源模型警告后完成启动保留 launched 与 normal', () => {
    const c = analyzeLog(model, readBundle('rd6tYn'), entries);
    expect(c.entities.type).toBe('model_parse');
    expect(c.rootCause.lineNo).toBe(1711);
    expect(c.outcome).toBe('launched');
    expect(c.launchState).toBe('normal');
    expect(c.entities.warningOnly).toBe(true);
  }, 30000);

  it('jemalloc 原生崩溃不冒充 OOM 或点名业务模组', () => {
    const c = analyzeLog(model, readBundle('sz15lR'), entries);
    expect(c.top.id).toBe('hs-err-access-violation');
    expect(c.entities.type).toBe('native_crash');
    expect(c.rootCause.lineNo).toBe(9);
    expect(c.rootCause.raw).toContain('jemalloc.dll+0x7cbe');
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
    expect(c.solution.fault).toContain('jemalloc');
    expect(JSON.stringify(c.solution)).not.toMatch(/已证明 OOM|移出 client|唯一根因/);
  }, 30000);

  it('最终 Mixin 崩溃不因认证 sidecar 日志丢失，OOM 不归责原版 client', () => {
    const mixin = analyzeLog(model, readBundle('bxaxK7'), entries);
    expect(mixin.outcome).toBe('crashed');
    expect(mixin.launchState).toBe('failed');
    expect(mixin.entities.modId).toBe('dimparallel_factory');
    const oom = analyzeLog(model, readBundle('6HGnGD'), entries);
    expect(oom.entities.oomMod).toBeUndefined();
    expect(JSON.stringify(oom.solution)).not.toContain('移出 client');
  }, 30000);
});
