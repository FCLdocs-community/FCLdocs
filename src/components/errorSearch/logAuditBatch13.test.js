import { beforeAll, describe, expect, it } from 'vitest';
import { loadProduction, readBundle } from '../../../scripts/model-experiments/lib/common.mjs';
import { analyzeLog } from './searchPipeline.js';

let model;
let entries;
beforeAll(async () => {
  ({ model, entries } = await loadProduction());
});
const analyze = (id) => analyzeLog(model, readBundle(id), entries);

describe('日志审计第 13 批回归', () => {
  it('模块重复导出与模块名冲突保留具体模块', () => {
    const split = analyze('yjpxwU');
    expect(split.entities.type).toBe('module_split_package');
    expect(split.rootCause.lineNo).toBe(735);
    expect(split.solution.evidence).toContain('androidx.arch.core.internal');
    const conflict = analyze('iZtpiE');
    expect(conflict.entities.type).toBe('module_name_conflict');
    expect(conflict.solution.fault).toContain('org.lwjgl.vma');
  }, 60000);

  it('GPU shader 版本不匹配不被早期诊断覆盖', () => {
    const c = analyze('ozXIpL');
    expect(c.entities.type).toBe('shader');
    expect(c.rootCause.lineNo).toBe(4479);
    expect(c.rootCause.raw).toContain('shader version mismatch');
    expect(c.solution.fault).toContain('AsyncParticles');
    expect(c.solution.fault).toContain('版本不匹配');
  }, 60000);

  it('缺前置但未启动时不伪造进程终态', () => {
    for (const [id, mod, dep] of [
      ['rirAWH', 'uniqueaccessories', 'attributeslib'],
      ['PZvj6t', 'ultimate_enchantment', 'attributeslib'],
      ['VfzdXR', 'inventory_particles', 'mossylib'],
      ['gpcyTM', 'touhou_maid_mine_together', 'touhou_little_maid'],
    ]) {
      const c = analyze(id);
      expect(c.entities.type).toBe('missing_dep');
      expect(c.entities.modId).toBe(mod);
      expect(c.entities.depId).toBe(dep);
      expect(c.outcome).toBe('unknown');
      expect(c.launchState).toBe('unknown');
    }
  }, 60000);

  it('Kotlin language provider 缺失压过 Sodium 次生异常', () => {
    const c = analyze('Rl8bLH');
    expect(c.outcome).toBe('crashed');
    expect(c.launchState).toBe('failed');
    expect(c.entities.type).toBe('missing_dep');
    expect(c.entities.depId).toBe('kotlinforforge');
    expect(c.rootCause.lineNo).toBe(403);
    expect(c.solution.fault).toContain('kotlinforforge');
    expect(JSON.stringify(c.solution)).not.toContain('Sodium');
  }, 60000);

  it('移动端 JNA libc 缺库保留专用方案', () => {
    for (const id of ['pAfetH', 'aoH65H']) {
      const c = analyze(id);
      expect(c.entities.type).toBe('mobile_libc_jna');
      expect(c.entities.jnaLib).toBe('libc.so.6');
      expect(c.solution.fault).toContain('JNA');
      expect(c.solution.fault).not.toContain('移除');
    }
  }, 60000);

  it('全局堆 OOM 不把库版本号当责任模组', () => {
    for (const id of ['QW8NKn', 'ZVZvVk', 'EPyOkZ']) {
      const c = analyze(id);
      expect(c.entities.type).toBe('oom');
      expect(c.entities.oomMod).toBeUndefined();
      expect(c.solution.fault).toContain('内存不足');
      expect(c.entities.modId).toBeUndefined();
      expect(c.solution.fault).not.toMatch(/eventbus|fastutil/i);
    }
  }, 60000);

  it('SilentInitException 缺类保留最终根因', () => {
    const c = analyze('81ZfHo');
    expect(c.entities.type).toBe('missing_class');
    expect(c.rootCause.lineNo).toBe(4273);
    expect(c.entities.missingClass).toBe('net.minecraft.client.main.SilentInitException');
  }, 60000);

  it('OSHI 接口不兼容压过后台 401', () => {
    const c = analyze('cF1XSz');
    expect(c.entities.type).toBe('linkage');
    expect(c.rootCause.lineNo).toBe(404);
    expect(c.solution.fault).toContain('OSHI');
    expect(c.solution.fault).not.toContain('401');
  }, 60000);

  it('LWJGL JNI 符号缺失不直接归责调用方', () => {
    const c = analyze('at2F9e');
    expect(c.entities.type).toBe('native_lib');
    expect(c.entities.libName).toBe('libc.so.6');
    expect(c.solution.fault).toContain('DynamicLinkLoader');
    expect(c.solution.steps.join('\n')).toMatch(/LWJGL|调用方/);
  }, 60000);

  it('最终 Mixin 初始化失败与按键 API 不匹配各自保留', () => {
    const mixin = analyze('FTag8g');
    expect(mixin.entities.type).toBe('mixin');
    expect(mixin.rootCause.lineNo).toBe(397);
    const key = analyze('ZaBWE7');
    expect(key.entities.type).toBe('keymapping_api_mismatch');
    expect(key.entities.modId).toBe('keystraksplus');
    expect(key.solution.fault).toContain('按键注册 API');
    expect(key.solution.evidence).toContain('KeyBinding');
  }, 60000);

  it('Forge 配置注册同时保留 Fragmentum 与 Obscure Tooltips', () => {
    const c = analyze('IeSDOw');
    expect(c.entities.type).toBe('forge_config_registration');
    expect(c.entities.configMod).toBe('fragmentum');
    expect(c.entities.configCallerMod).toBe('obscure_tooltips');
    expect(JSON.stringify(c.solution)).toMatch(/fragmentum[\s\S]*obscure_tooltips/);
  }, 60000);

  it('可恢复 Mixin、Realms 401 不伪造崩溃', () => {
    const mixin = analyze('1GoNcW');
    expect(mixin.entities.type).toBe('mixin');
    expect(mixin.launchState).toBe('normal');
    expect(mixin.entities.warningOnly).toBe(true);
    const auth = analyze('JdqOvN');
    expect(auth.entities.type).toBe('auth_401');
    expect(auth.outcome).toBe('launched');
    expect(auth.solution.fault).toContain('401');
  }, 60000);

  it('编码 JAR 后缀仍归属 Ponder，ApricityUI 不被框架抢占', () => {
    for (const [id, owner] of [['qDy3Wn', 'apricityui'], ['5RiWXJ', 'Ponder-Forge'], ['beRcPM', 'Ponder-Forge']]) {
      const c = analyze(id);
      expect(c.entities.glMod).toBe(owner);
      expect(c.entities.finalAttributedMod).toBe(owner);
      expect(c.solution.fault).toContain(owner);
      expect(c.solution.fault).not.toMatch(/fmlloader|platform/);
    }
    expect(analyze('5RiWXJ').rootCause.lineNo).toBe(3990);
    expect(analyze('beRcPM').rootCause.lineNo).toBe(3313);
    expect(analyze('5RiWXJ').solution.evidence).toMatch(/Ponder|Catnip|CustomRenderTarget/);
  }, 60000);

  it('Suspected Mods NONE 不回填 oculus 业务归属', () => {
    const c = analyze('fTQEuW');
    expect(c.entities.type).toBe('gl_framebuffer');
    expect(c.entities.fbSuspectedNone).toBe(true);
    expect(c.entities.glMod).toBeUndefined();
    expect(c.entities.finalAttributedMod).toBeFalsy();
    expect(c.solution.fault).not.toContain('oculus');
    expect(c.solution.steps.join('\n')).toContain('Suspected Mods: NONE');
  }, 60000);

  it('只有 watchdog 线程转储时不伪造具体超时触发行', () => {
    const c = analyze('UxZumt');
    expect(c.entities.type).toBe('shutdown_watchdog');
    expect(c.entities.watchdogKind).toBe('integrated-thread-dump');
    expect(c.entities.watchdogEvidenceIncomplete).toBe(true);
    expect(c.rootCause.lineNo).toBe(3998);
    expect(c.solution.fault).toContain('触发行未保留');
    expect(c.solution.evidence).toContain('不能仅凭线程存在认定具体超时原因');
  }, 60000);

  it('世界会话锁根因不混入早期 JSON 或 mio 包装归属', () => {
    const c = analyze('UJeBAk');
    expect(c.entities.type).toBe('illegalstateexception');
    expect(c.entities.worldSessionLock).toBe(true);
    expect(c.rootCause.lineNo).toBe(845);
    expect(c.entities.modId).toBeUndefined();
    expect(c.solution.fault).toContain('会话锁');
    expect(c.solution.evidence).toContain('Lock is no longer valid');
    expect(c.solution.evidence).not.toContain('Not a JSON Object');
  }, 60000);

  it('配方 ID、文件与方案引用同一最终节点', () => {
    const c = analyze('QwryE0');
    expect(c.entities.type).toBe('recipe_parse');
    expect(c.rootCause.lineNo).toBe(543);
    expect(c.entities.recipeId).toBe('fzbe:gun/gauss');
    expect(c.entities.recipeFile).toBe('fzbe:recipe/gun/gauss.json');
    expect(c.solution.evidence).toContain(c.entities.recipeFile);
    expect(JSON.stringify(c.solution)).not.toContain('ra1k:attachments/fast_mag');
  }, 60000);

  it('图片尺寸与帧尺寸使用最终资源节点且不声称崩溃', () => {
    for (const [id, line] of [['sIYTjX', 4368], ['dpwtZ4', 4173]]) {
      const c = analyze(id);
      expect(c.entities.type).toBe('data_parse_general');
      expect(c.rootCause.lineNo).toBe(line);
      expect(c.entities.imageResource).toBe('pineapple_delight:item/pineapple_particle');
      expect(c.entities.imageSize).toBe('4x6');
      expect(c.entities.imageFrameSize).toBe('36x10');
      expect(c.solution.fault).toContain('pineapple_delight');
      expect(c.outcome).toBe('unknown');
      expect(c.launchState).toBe('normal');
    }
  }, 60000);

  it('截断 hs_err 的 Signal Handlers 不是实际崩溃帧', () => {
    const c = analyze('RyWKxT');
    expect(c.entities.type).toBe('native_crash');
    expect(c.entities.nativeFrameMissing).toBe(true);
    expect(c.entities.nativeFrame).toBeUndefined();
    expect(c.entities.nativeModule).toBeUndefined();
    expect(c.solution.fault).toContain('崩溃帧缺失');
    expect(c.solution.fault).not.toContain('libjvm.so');
    expect(c.solution.evidence).toContain('注册表');
  }, 60000);

  it('Fabric Loader 升级保留 Fabric API 的整套约束', () => {
    const c = analyze('KtQfsk');
    expect(c.entities.type).toBe('loader_too_old');
    expect(c.rootCause.lineNo).toBe(360);
    expect(c.entities.loaderVersion).toBe('0.14.23');
    expect(c.entities.loaderRange).toBe('[0.19.5,)');
    expect(c.solution.fault).toContain('0.19.5');
    expect(c.solution.steps.join('\n')).toContain('fabric-api');
    expect(c.solution.steps.join('\n')).toContain('0.92.1+1.20.1');
    expect(c.solution.fault).not.toContain('ASM');
  }, 60000);

  it('Iris 缺 Sodium API 不把 net 当模组或 NeoForge 当提供方', () => {
    const c = analyze('gMmG8U');
    expect(c.entities.type).toBe('api_mismatch');
    expect(c.entities.apiCaller).toBe('iris');
    expect(c.entities.apiDep).toBe('sodium');
    expect(c.rootCause.lineNo).toBe(1148);
    expect(c.solution.fault).toContain('Sodium API');
    expect(c.solution.evidence).toContain('SystemReport.fillSystemDetails');
    expect(c.solution.steps.join('\n')).toContain('Sodium');
    expect(c.solution.fault).not.toMatch(/\bnet\b|NeoForge/);
  }, 60000);

  it('GLSL 330 不被 320 es 编译器接受', () => {
    const c = analyze('4VabR3');
    expect(c.entities.type).toBe('shader');
    expect(c.rootCause.lineNo).toBe(1189);
    expect(c.entities.shaderId).toBe('sodium:blocks/block_layer_opaque.fsh');
    expect(c.solution.fault).toContain('GLSL 330');
    expect(c.solution.fault).toContain('320 es');
    expect(c.solution.notes.join('\n')).toContain('不是普通缺前置');
  }, 60000);

  it('Mixin 同优先级合并冲突点名 Lithium', () => {
    const c = analyze('dTmC4s');
    expect(c.entities.type).toBe('mixin');
    expect(c.rootCause.lineNo).toBe(6711);
    expect(c.solution.fault).toContain('priority 1000');
    expect(c.solution.fault).toContain('lithium');
    expect(c.solution.steps.join('\n')).toContain('priority 1000');
  }, 60000);

  it('服务器 tick watchdog 保留已正常启动状态和 Xaero 上下文', () => {
    const c = analyze('36qwqo');
    expect(c.entities.type).toBe('shutdown_watchdog');
    expect(c.entities.watchdogKind).toBe('server-tick');
    expect(c.rootCause.lineNo).toBe(3655);
    expect(c.outcome).toBe('launched');
    expect(c.launchState).toBe('normal');
    expect(c.solution.fault).toContain('服务器 tick');
    expect(c.solution.steps.join('\n')).toContain('xaeroworldmap');
    expect(c.solution.fault).not.toContain('Client shutdown');
  }, 60000);

  it('DH 世界生成异常和锁等待只作为 watchdog 上下文', () => {
    const c = analyze('vFUBkD');
    expect(c.entities.type).toBe('shutdown_watchdog');
    expect(c.rootCause.lineNo).toBe(5);
    expect(c.entities.watchdogCausalityUnproven).toBe(true);
    expect(c.entities.watchdogContext).toContain('2718');
    expect(c.entities.watchdogContext).toContain('ConcurrentModificationException');
    expect(c.solution.steps.join('\n')).toContain('尚未证明它导致 watchdog');
    expect(c.solution.fault).not.toContain('Distant Horizons');
  }, 60000);

  it('Iris 错误界面重复模糊回选最终调用帧', () => {
    const c = analyze('Rcotup');
    expect(c.entities.type).toBe('render_blur');
    expect(c.rootCause.lineNo).toBe(946);
    expect(c.entities.renderBlurCaller).toContain('FeatureMissingErrorScreen');
    expect(c.solution.evidence).toContain('FeatureMissingErrorScreen');
    expect(c.solution.steps.join('\n')).toContain('Derivative-26.3.zip');
  }, 60000);
});
