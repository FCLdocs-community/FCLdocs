import { beforeAll, describe, expect, it } from 'vitest';
import { loadProduction, readBundle } from '../../../scripts/model-experiments/lib/common.mjs';
import { analyzeLog } from './searchPipeline.js';

let model;
let entries;
beforeAll(async () => {
  ({ model, entries } = await loadProduction());
});
const analyze = (id) => analyzeLog(model, readBundle(id), entries);
const textOf = (value) => JSON.stringify(value);

describe('日志审计第 14 批回归', () => {
  it('实时 OpenGL 与 Rhino 脚本错误保留最终根因和行号', () => {
    const gl = analyze('OzSPcn');
    expect(gl.entities.type).toBe('render_opengl_error');
    expect(gl.rootCause.lineNo).toBe(4531);
    expect(gl.entities.modId).toBe('xaeroworldmap');
    const script = analyze('XF15wX');
    expect(script.entities.type).toBe('rhino_script_error');
    expect(script.rootCause.lineNo).toBe(3492);
    expect(script.solution.fault).toContain('KubeJS/Rhino');
  }, 60000);

  it('最终 Mixin 配置、目标类和未知 owner 不被历史警告覆盖', () => {
    for (const [id, mod, line] of [
      ['RaI4Si', 'wukong', 2045],
      ['1Lw7cE', 'iris', 3188],
      ['4NXxjQ', 'seedrenderer', 3905],
      ['bzQ8EJ', 'sodiumleafculling', 3687],
      ['FQQvD4', 'acceleratedrendering', 518],
    ]) {
      const c = analyze(id);
      expect(c.entities.type).toBe('mixin');
      expect(c.entities.modId).toBe(mod);
      expect(c.rootCause.lineNo).toBe(line);
      expect(c.outcome).toBe('crashed');
    }
    const unknown = analyze('eYUtsn');
    expect(unknown.rootCause.lineNo).toBe(811);
    expect(unknown.entities.mixinOwnerUnknown).toBe(true);
    expect(unknown.entities.mixinConfig).toBe('mixins.celeritas.json');
    expect(unknown.entities.mixinLoadingPlugin).toContain('Celeritas');
    expect(unknown.solution.fault).not.toContain('undefined');
  }, 60000);

  it('同一 FATAL/Caused by 使用同一事实源，后续 relaunch 才采用新配置', () => {
    for (const [id, line, target] of [
      ['SL935B', 14491, 'software.bernie.geckolib.model.GeoModel'],
      ['biB56w', 785, 'software.bernie.geckolib.model.GeoModel'],
      ['NhULlv', 607, 'software.bernie.geckolib.model.GeoModel'],
      ['zStV0n', 693, 'lotr.modern.client.c'],
    ]) {
      const c = analyze(id);
      expect(c.rootCause.lineNo).toBe(line);
      expect(c.entities.targetClass).toBe(target);
    }
    expect(textOf(analyze('SL935B').solution)).not.toContain('undefined');
  }, 60000);

  it('按键崩溃使用真实模组 ID，不把 URL 编码 jar 名当归属', () => {
    const c = analyze('P8Qy5O');
    expect(c.entities.type).toBe('keymapping_npe');
    expect(c.entities.modId).toBe('endertechinf');
    expect(c.entities.finalAttributedMod).toBe('endertechinf');
    expect(c.rootCause.lineNo).toBe(6964);
    expect(textOf(c.entities)).not.toContain('%5B');
    expect(textOf(c.solution)).not.toContain('ultracraft');
  }, 60000);

  it('认证前导与后台 fallout 分会话，事实接口不混入旧 401', () => {
    const c = analyze('Z6Cwk3');
    expect(c.entities.type).toBe('auth_warning');
    const facts = c.evidenceChain;
    expect(textOf(facts.keyNodes)).not.toContain('InvalidCredentialsException');
    expect(textOf(facts.blocks)).not.toContain('InvalidCredentialsException');
    for (const node of [...(facts.keyNodes || []), ...(facts.blocks || [])]) {
      expect(node.sessionKey).toBe(c.rootCause.sessionKey);
      expect(node.sessionId).toBe(node.sessionKey);
      expect(node.sessionCandidates).toContain(node.sessionKey);
    }
    const auth = analyze('glpi6B');
    expect(auth.entities.type).toBe('auth_401');
    expect(auth.rootCause.lineNo).toBe(4);
    expect(auth.outcome).toBe('unknown');
  }, 60000);

  it('Android 启动器 UI 与 JNA 缺库不归因于游戏模组', () => {
    const focus = analyze('BjjSTq');
    expect(focus.entities.type).toBe('launcher_ui_focus');
    expect(focus.entities.modId).toBeUndefined();
    expect(focus.outcome).toBe('unknown');
    const layout = analyze('FgLOF2');
    expect(layout.entities.type).toBe('launcher_ui_layout');
    expect(layout.rootCause.lineNo).toBe(7);
    for (const id of ['78XyBa', 'O8LCxk']) {
      const c = analyze(id);
      expect(c.entities.type).toBe('mobile_libc_jna');
      expect(c.entities.jnaLib).toBe('libc.so.6');
      expect(c.entities.modId).toBeUndefined();
    }
    const noLibraryOwner = analyze('58xXKQ');
    expect(noLibraryOwner.entities.type).toBe('oom');
    expect(textOf(noLibraryOwner.solution)).not.toMatch(/apache|这些库/i);
  }, 60000);

  it('保存区块 OOM 与 server tick NPE 使用最终失败证据', () => {
    const oom = analyze('tNS5yv');
    expect(oom.entities.type).toBe('oom');
    expect(oom.rootCause.lineNo).toBe(396);
    expect(oom.outcome).toBe('crashed');
    expect(oom.launchState).toBe('failed');
    const tick = analyze('DU4utx');
    expect(tick.entities.type).toBe('server_tick_npe');
    expect(tick.rootCause.lineNo).toBe(7);
    expect(tick.entities.modId).toBe('azi');
    expect(tick.rootCause.raw).not.toContain('Failed to save chunk');
  }, 60000);

  it('配置、配方与资源包警告保留真实对象和命名空间', () => {
    const config = analyze('OgsLYF');
    expect(config.entities.type).toBe('config_parse');
    expect(config.entities.configFile).toBe('create-server.toml');
    expect(config.rootCause.lineNo).toBe(4444);
    const recipe = analyze('m5XNw8');
    expect(recipe.entities.type).toBe('recipe_parse');
    expect(recipe.rootCause.lineNo).toBe(2221);
    expect(recipe.entities.recipeMod).toBeUndefined();
    expect(recipe.solution.fault).toContain('spiritore_relics');
    expect(recipe.launchState).toBe('normal');
    const pack = analyze('4TWWiJ');
    expect(pack.entities.type).toBe('resource_pack_metadata');
    expect(textOf(pack.solution)).not.toContain('theseus');
  }, 60000);

  it('Fabric Fix 保留真实 installed 与全部 peers，并识别联合无解', () => {
    const cloth = analyze('BzZpt6');
    expect(cloth.entities.fixReplace.find((x) => x.id === 'cloth-config').from).toBe('6.2.57');
    expect(cloth.entities.fixReplace.find((x) => x.id === 'sodium').from).toBe('0.8.15+mc1.21.11');
    expect(textOf(cloth.solution)).toContain('0.102.0+1.21');
    expect(textOf(cloth.solution)).toContain('0.139.4+1.21.11');
    const hold = analyze('r1sgaA');
    expect(hold.entities.fixReplace.find((x) => x.id === 'holdmyitems').from).toBe('6.0.0-fabric-26.3');
    expect(hold.solution.fault).toContain('联合约束无解');
    expect(textOf(hold.solution)).toContain('26.3');
    expect(textOf(hold.solution)).toContain('26.2');
    expect(textOf(hold.solution)).not.toMatch(/undefined|从\s+替换/);
  }, 60000);

  it('watchdog 后正常关服不声称崩溃，未知终态不补写 failed', () => {
    const watchdog = analyze('nzzzFS');
    expect(watchdog.entities.type).toBe('shutdown_watchdog');
    expect(watchdog.outcome).toBe('launched');
    expect(watchdog.launchState).toBe('normal');
    expect(watchdog.solution.fault).toContain('正常关服');
    expect(textOf(watchdog.solution)).not.toContain('关闭超时导致崩溃');
    const unknown = analyze('78nheE');
    expect(unknown.outcome).toBe('unknown');
    expect(unknown.launchState).toBe('normal');
    const net = analyze('LWZhvU');
    expect(net.entities.type).toBe('net_timeout');
    expect(net.outcome).toBe('unknown');
    expect(net.launchState).toBe('normal');
  }, 60000);

  it('并发、槽位、运行时与多参与方归属保持可区分', () => {
    const concurrent = analyze('vD3H6r');
    expect(concurrent.entities.type).toBe('concurrent_mod');
    expect(concurrent.entities.modId).toBe('dynamiclightsreforged');
    const slot = analyze('xkihhR');
    expect(slot.entities.type).toBe('slot_range');
    expect(slot.entities.modId).toBe('inventoryprofilesnext');
    expect(slot.solution.fault).toContain('Slot 28');
    const runtime = analyze('zPikF9');
    expect(runtime.entities.type).toBe('runtime_npe');
    expect(runtime.entities.modId).toBe('arcanevortex');
    const shared = analyze('798ftt');
    expect(shared.entities.type).toBe('suspected_mod');
    expect(textOf(shared.solution)).toContain('touhou_little_maid');
    expect(textOf(shared.solution)).toContain('xiaoxiang_cultivation');
  }, 60000);
});
