import { describe, expect, it } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { classifyLog, parseModel } from './localModel';
import { buildEvidenceChain, collectCandidateNodes, extractScene } from './evidenceChain';

function loadTestModel() {
  const meta = JSON.parse(readFileSync('static/models/log-cls/meta.json', 'utf8'));
  const bin = new Uint8Array(readFileSync('static/models/log-cls/weights.bin'));
  return { meta, model: parseModel(meta, bin) };
}

describe('证据链小模型', () => {
  it('多会话裁剪后的大量空行不会拖慢现场识别', () => {
    const log = [
      'Loading Minecraft 1.19.2 with Fabric Loader 0.14.21',
      'OpenJDK exited with code : 1',
      ...Array.from({ length: 8000 }, () => ''),
      '===== latest.log =====',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      '[Render thread/INFO]: Setting user: demo',
      '[Render thread/INFO]: logged in with entity id 1',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    expect(chain.scene.mcVersion).toBe('1.20.1');
    expect(chain.sessionSegmentation.diagnosticSessionId).toBe('session-2');
  });

  it('从日志还原现场并沿 Caused by 选出根因节点', () => {
    const { model } = loadTestModel();
    const log = [
      'Renderer: MobileGlues',
      'Loading Minecraft 1.20.1 with Fabric Loader 0.19.5',
      'Found mod file "examplemod-1.2.3.jar" of type MOD',
      'Found mod file "library-2.0.jar" of type MOD',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.RuntimeException: outer failure',
      '\tat org.example.mod.Main.run(Main.java:10)',
      'Caused by: java.lang.IllegalStateException: middle failure',
      '\tat org.example.mod.Middle.fail(Middle.java:20)',
      'Caused by: java.lang.IllegalArgumentException: root failure',
      '\tat org.example.mod.Root.boom(Root.java:30)',
      'OpenJDK exited with code : 1',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.evidenceChain.version).toBe('evidence-chain-v1');
    expect(r.evidenceChain.scene.renderer).toBe('MobileGlues');
    expect(r.evidenceChain.scene.loader).toBe('Fabric');
    expect(r.evidenceChain.scene.loaderVersion).toBe('0.19.5');
    expect(r.evidenceChain.scene.mcVersion).toBe('1.20.1');
    expect(r.evidenceChain.scene.modCount).toBe(2);
    expect(r.evidenceChain.scene.exitCode).toBe(1);
    expect(r.evidenceChain.scene.hasCrashReport).toBe(true);
    expect(r.rootCause).toBeTruthy();
    expect(r.rootCause.raw).toContain('IllegalArgumentException');
    expect(r.rootCause.causeDepth).toBeGreaterThanOrEqual(1);
    expect(r.evidenceChain.keyNodes.length).toBeGreaterThan(0);
    expect(r.evidenceChain.edges.some((edge) => edge.relation === 'caused_by')).toBe(true);
  });

  it('最终 hs_err 压过早期崩溃报告，模型分数不能改写根因', () => {
    const { model } = loadTestModel();
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: early',
      'Caused by: java.lang.IllegalStateException: early cause',
      '# A fatal error has been detected by the Java Runtime Environment',
      '# SIGILL (0x0) at pc=0x1',
      '# Problematic frame:',
      '# C  [libdemo.so+0x10]  Demo.nativeCrash+0x10',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.raw).toContain('libdemo.so');
    expect(r.rootCause.kind).toBe('native-crash');
  });

  it('同文异常重复打印时根因定位到最终崩溃报告', () => {
    const { model } = loadTestModel();
    const log = [
      '[Render thread/ERROR]: Unreported exception thrown!',
      'java.lang.NullPointerException: connection is null',
      '\tat org.example.Mod.tick(Mod.java:10)',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: connection is null',
      '\tat org.example.Mod.tick(Mod.java:10)',
      '-- System Details --',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.lineNo).toBe(6);
    expect(r.rootCause.raw).toContain('connection is null');
  });

  it('早期 Embeddium 污染提示不能覆盖最终实体 NPE', () => {
    const { model } = loadTestModel();
    const log = [
      '[Render thread/ERROR]: Mod mixin into Embeddium internals detected. This instance is now tainted.',
      '---- Minecraft Crash Report ----',
      'Description: Ticking entity',
      'java.lang.NullPointerException: victim is null',
      '\tat org.example.Mod.tick(Mod.java:10)',
      '-- System Details --',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.lineNo).toBe(4);
    expect(r.rootCause.kind).toBe('exception');
    expect(r.rootCause.raw).toContain('victim is null');
  });

  it('崩溃报告 Recovery reason 附录不覆盖最终 NPE', () => {
    const { model } = loadTestModel();
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Rendering entity',
      'java.lang.NullPointerException: final runtime',
      '\tat org.example.Mod.render(Mod.java:10)',
      '-- System Details --',
      'Recovery reason: EarlierFailure',
      'Caused by: java.lang.IllegalArgumentException: historical appendix',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.raw).toContain('final runtime');
    expect(r.rootCause.raw).not.toContain('historical appendix');
  });

  it('没有 System Details 时 Recovery reason 仍是附录，不覆盖最终异常', () => {
    const { model } = loadTestModel();
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: final runtime',
      '\tat org.example.Mod.render(Mod.java:10)',
      '-- Last reload --',
      'Recovery reason: java.lang.UnsatisfiedLinkError: historical-library.so',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.raw).toContain('final runtime');
    expect(r.rootCause.raw).not.toContain('historical-library');
  });

  it('崩溃报告 Rider / Vehicle 明细不能覆盖真实 ClassCastException', () => {
    const { model } = loadTestModel();
    const log = [
      '---- Minecraft Crash Report ----',
      "Entity's Rider: ~~ERROR~~ NullPointerException: null",
      "Entity's Vehicle: ~~ERROR~~ NullPointerException: null",
      'java.lang.ClassCastException: class demo.EntityBagger cannot be cast to class demo.EntityLoader',
      '\tat org.example.Mod.render(Mod.java:10)',
      '-- System Details --',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.exception).toBe('ClassCastException');
    expect(r.rootCause.raw).toContain('EntityBagger');
  });

  it('hs_err 信号处理器表不能覆盖 Problematic frame', () => {
    const { model } = loadTestModel();
    const log = [
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# SIGILL (0x0) at pc=0x1',
      '# Problematic frame:',
      '# J 63296 c1 libdemo.so+0x10',
      '# Signal Handlers:',
      'SIGSEGV: 0x1234 in libjvm.so+0x99',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.raw).toContain('libdemo.so');
    expect(r.rootCause.raw).not.toContain('Signal Handlers');
  });

  it('孤立 CR 不额外分行，root 行号与 LF 日志查看器一致', () => {
    const { model } = loadTestModel();
    // 旧断言把孤立 CR 当换行并期望第 4 行；对外行号只按 LF/CRLF 计数，
    // 因此这整个物理行是第 1 行，raw 必须逐字对应同一行。
    const log = '[main/INFO]: context\rjava.lang.NoSuchMethodError: final missing method';
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.lineNo).toBe(1);
    expect(r.rootCause.raw).toBe(log);
    expect(r.rootCause.raw).toContain('final missing method');
  });

  it('启动器 root cause 与打印栈摘要不覆盖先前的直接字段缺失', () => {
    const { model } = loadTestModel();
    const log = [
      'java.lang.NoSuchFieldException: ADDRESS',
      '[Render thread/INFO]: [Launcher] root cause: java.lang.NullPointerException: cleanup failure',
      '[Render thread/INFO]: [java.lang.Throwable:printEnclosedStackTrace:724]: Caused by: java.lang.NullPointerException: cleanup failure',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.exception).toBe('NoSuchFieldException');
  });

  it('候选窗口限制数量时仍保留尾部最终异常', () => {
    const lines = [];
    for (let i = 0; i < 30; i += 1) lines.push(`Caused by: java.lang.IllegalStateException: early evidence ${i}`);
    lines.push('java.lang.NoSuchMethodError: final missing method');
    const nodes = collectCandidateNodes(lines.join('\n'), 5);
    expect(nodes).toHaveLength(5);
    expect(nodes.some((n) => n.raw.includes('final missing method'))).toBe(true);
  });

  it('证据节点过多时限制模型打分节点数，控制低端机耗时', () => {
    const { model } = loadTestModel();
    const lines = ['Loading Minecraft 1.20.1 with Fabric Loader 0.19.5'];
    for (let i = 0; i < 70; i += 1) {
      lines.push(`Caused by: java.lang.IllegalStateException: synthetic evidence line ${i}`);
      lines.push(`Caused by: java.lang.IllegalArgumentException: synthetic cause ${i}`);
      lines.push(`java.lang.RuntimeException: synthetic wrapper ${i}`);
    }
    const r = classifyLog(model, lines.join('\n'), { outcome: 'crashed', maxModelNodes: 12 });
    expect(r.scoredNodes).toBeLessThanOrEqual(12);
    expect(r.evidenceChain.keyNodes.length).toBeLessThanOrEqual(12);
    expect(r.results.length).toBeGreaterThan(0);
  });

  it('bettercrashes 报告生成时的次生 NPE 不覆盖原始异常', () => {
    const { model } = loadTestModel();
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: original initialization failure',
      '\tat org.example.Mod.init(Mod.java:10)',
      'Caused by: java.lang.NullPointerException: Cannot invoke "java.lang.Throwable.getStackTrace()" because "this.exception" is null',
      '\tat net.minecraft.CrashReport.addCategory(CrashReport.java:1)',
      '\tat handler$abc$bettercrashes$afterPopulateEnvironment(Handler.java:2)',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.raw).toContain('original initialization failure');
    expect(buildEvidenceChain(log).nodes.find((node) => node.lineNo === 5)?.role).toBe('noise');
  });

  it('崩溃保存阶段的配置初始化 NPE 不覆盖先前的直接字段缺失', () => {
    const { model } = loadTestModel();
    const log = [
      '[Render thread/ERROR]: Could load unsafe/buffer address',
      'java.lang.NoSuchFieldException: ADDRESS',
      '\tat org.embeddedt.modernfix.render.UnsafeBufferHelper.<clinit>(UnsafeBufferHelper.java:28)',
      '[Render thread/INFO]: [Launcher] root cause: java.lang.NullPointerException: saving failed',
      'Caused by: java.lang.NullPointerException: ModList is unavailable while saving',
      '\tat TRANSFORMER/fastquit/com.kingcontaria.fastquit.FastQuitConfig.<clinit>(FastQuitConfig.java:73)',
      '\tat TRANSFORMER/minecraft@1.20.1/net.minecraft.client.Minecraft.handler$save$waitForSaveOnCrash(Minecraft.java:1)',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.exception).toBe('NoSuchFieldException');
    expect(buildEvidenceChain(log).nodes.find((node) => node.lineNo === 5)?.role).toBe('noise');
  });

  it('Suppressed 附属异常不能取代同报告的直接异常', () => {
    const { model } = loadTestModel();
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: direct initialization failure',
      '\tat org.example.Mod.init(Mod.java:10)',
      'Suppressed: java.lang.NullPointerException: optional hook failed',
      '\tat org.example.OptionalHook.run(Hook.java:20)',
      '-- System Details --',
    ].join('\n');
    const r = classifyLog(model, log, { outcome: 'crashed' });
    expect(r.rootCause.raw).toContain('direct initialization failure');
  });

  it('模型体积不超过 5MB，适合低端手机下载与加载', () => {
    const metaSize = statSync('static/models/log-cls/meta.json').size;
    const weightsSize = statSync('static/models/log-cls/weights.bin').size;
    const meta = JSON.parse(readFileSync('static/models/log-cls/meta.json', 'utf8'));
    expect(metaSize + weightsSize).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(meta.runtime.maxBytes).toBe(5 * 1024 * 1024);
    expect(meta.runtime.defaultMaxModelNodes).toBeLessThanOrEqual(24);
    expect(meta.architecture).toBe('evidence-chain-v1');
  });
});

describe('线程上下文与因果关联', () => {
  const byRaw = (chain, text) => chain.nodes.find((n) => String(n.raw).includes(text));

  it('两个线程交错输出异常时，Caused by 只关联同线程的异常', () => {
    const log = [
      '[Worker-1/ERROR]: java.lang.IllegalStateException: worker one failed',
      '\tat org.example.WorkerOne.run(WorkerOne.java:10)',
      '[Worker-2/ERROR]: java.lang.IllegalStateException: worker two failed',
      '\tat org.example.WorkerTwo.run(WorkerTwo.java:10)',
      '[Worker-1/ERROR]: Caused by: java.lang.IllegalArgumentException: cause one',
      '\tat org.example.WorkerOne.cause(WorkerOne.java:11)',
      '[Worker-2/ERROR]: Caused by: java.lang.IllegalArgumentException: cause two',
      '\tat org.example.WorkerTwo.cause(WorkerTwo.java:11)',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const one = byRaw(chain, 'worker one failed');
    const two = byRaw(chain, 'worker two failed');
    const causeOne = byRaw(chain, 'cause one');
    const causeTwo = byRaw(chain, 'cause two');
    expect(one && two && causeOne && causeTwo).toBeTruthy();
    expect(causeOne.parentId).toBe(one.id);
    expect(causeTwo.parentId).toBe(two.id);
    const causedEdges = chain.edges.filter((e) => e.relation === 'caused_by');
    expect(causedEdges).toHaveLength(2);
    expect(causedEdges.some((e) => e.from === one.id && e.to === causeOne.id)).toBe(true);
    expect(causedEdges.some((e) => e.from === two.id && e.to === causeTwo.id)).toBe(true);
    expect(causeOne.causeDepth).toBe(1);
    expect(causeTwo.causeDepth).toBe(1);
    // 根因必须能逐字回溯到原始日志行，且挂在正确的因果链上
    expect(chain.rootCause.raw).toContain('cause two');
    expect(chain.rootCause.parentId).toBe(two.id);
  });

  it('两个线程分别出现 Caused by 时不能跨线程串联', () => {
    const log = [
      '[Worker-1/ERROR]: java.lang.IllegalStateException: first chain head',
      '[Worker-2/ERROR]: java.lang.IllegalStateException: second chain head',
      '[Worker-1/ERROR]: Caused by: java.lang.IllegalArgumentException: first chain cause',
      '[Worker-2/ERROR]: Caused by: java.lang.IllegalArgumentException: second chain cause',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const firstHead = byRaw(chain, 'first chain head');
    const secondHead = byRaw(chain, 'second chain head');
    const firstCause = byRaw(chain, 'first chain cause');
    const secondCause = byRaw(chain, 'second chain cause');
    expect(firstCause.parentId).toBe(firstHead.id);
    expect(secondCause.parentId).toBe(secondHead.id);
    // 严禁把 first chain cause 关联到 second chain head（或反之）
    expect(firstCause.parentId).not.toBe(secondHead.id);
    expect(secondCause.parentId).not.toBe(firstHead.id);
  });

  it('多个模组初始化失败、异常输出相互穿插时按线程各自成链', () => {
    const log = [
      '[ModLoadingWorker-1/ERROR]: Failed to create mod instance. ModID: alpha',
      '[ModLoadingWorker-1/ERROR]: java.lang.IllegalStateException: alpha init failure',
      '\tat org.alpha.Alpha.<init>(Alpha.java:10)',
      '[ModLoadingWorker-2/ERROR]: Failed to create mod instance. ModID: beta',
      '[ModLoadingWorker-2/ERROR]: java.lang.IllegalStateException: beta init failure',
      '\tat org.beta.Beta.<init>(Beta.java:10)',
      '[ModLoadingWorker-1/ERROR]: Caused by: java.lang.IllegalArgumentException: alpha cause',
      '\tat org.alpha.Alpha.parent(Alpha.java:11)',
      '[ModLoadingWorker-2/ERROR]: Caused by: java.lang.IllegalArgumentException: beta cause',
      '\tat org.beta.Beta.parent(Beta.java:11)',
      '[main/ERROR]: Failed to start FML',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const alphaHead = byRaw(chain, 'alpha init failure');
    const betaHead = byRaw(chain, 'beta init failure');
    const alphaCause = byRaw(chain, 'alpha cause');
    const betaCause = byRaw(chain, 'beta cause');
    expect(alphaCause.parentId).toBe(alphaHead.id);
    expect(betaCause.parentId).toBe(betaHead.id);
    expect(alphaCause.parentId).not.toBe(betaHead.id);
    expect(betaCause.parentId).not.toBe(alphaHead.id);
  });

  it('线程标识缺失且多条异常链交错时保留未知，不凭行号距离强行关联', () => {
    const log = [
      'java.lang.IllegalStateException: mod alpha failed',
      '\tat org.alpha.Alpha.init(Alpha.java:10)',
      'java.lang.IllegalStateException: mod beta failed',
      '\tat org.beta.Beta.init(Beta.java:10)',
      'Caused by: java.lang.IllegalArgumentException: alpha detail',
      '\tat org.alpha.Alpha.load(Alpha.java:11)',
      'Caused by: java.lang.IllegalArgumentException: beta detail',
      '\tat org.beta.Beta.load(Beta.java:11)',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const alphaCause = byRaw(chain, 'alpha detail');
    const betaCause = byRaw(chain, 'beta detail');
    expect(alphaCause && betaCause).toBeTruthy();
    // 无法确定归属：不建立因果边，保留未关联状态
    expect(alphaCause.parentId).toBe('');
    expect(betaCause.parentId).toBe('');
    expect(alphaCause.causeDepth).toBe(0);
    expect(betaCause.causeDepth).toBe(0);
    expect(chain.edges.filter((e) => e.relation === 'caused_by')).toHaveLength(0);
  });

  it('普通控制台日志与最终 Crash Report 混合时，报告内的 Caused by 关联报告自身异常', () => {
    const log = [
      '[Worker-1/ERROR]: java.lang.IllegalStateException: background task failed',
      '\tat org.example.Worker.run(Worker.java:10)',
      '[Worker-2/ERROR]: java.lang.IllegalStateException: other task failed',
      '\tat org.example.Worker2.run(Worker2.java:10)',
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.NullPointerException: final runtime failure',
      '\tat org.example.Mod.render(Mod.java:10)',
      'Caused by: java.lang.IllegalStateException: report inner cause',
      '\tat org.example.Mod.inner(Mod.java:11)',
      '-- System Details --',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const reportNpe = byRaw(chain, 'final runtime failure');
    const reportCause = byRaw(chain, 'report inner cause');
    // 控制台的两个线程异常不能成为报告内 Caused by 的父异常
    const consoleHeads = chain.nodes.filter((n) => /task failed/.test(n.raw));
    expect(reportCause.parentId).toBe(reportNpe.id);
    expect(consoleHeads.every((n) => reportCause.parentId !== n.id)).toBe(true);
    expect(reportCause.causeDepth).toBe(1);
    expect(chain.rootCause.raw).toContain('report inner cause');
  });

  it('同一异常在不同日志区段重复出现时不产生虚假因果链，根因定位到最后一次出现', () => {
    const log = [
      'java.lang.NullPointerException: connection lost',
      '\tat org.example.Net.send(Net.java:10)',
      '[Render thread/INFO]: Reloading ResourceManager: vanilla',
      'java.lang.NullPointerException: connection lost',
      '\tat org.example.Net.send(Net.java:10)',
      '[Render thread/INFO]: Sound engine started',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const occurrences = chain.nodes.filter((n) => n.raw.includes('connection lost'));
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0].parentId).toBe('');
    expect(chain.edges.filter((e) => e.relation === 'caused_by')).toHaveLength(0);
    // 无最终报告时去重保留最后一次出现的行号，raw 必须逐字回溯该行
    expect(chain.rootCause.lineNo).toBe(4);
    expect(chain.rootCause.raw).toBe('java.lang.NullPointerException: connection lost');
  });
});

describe('动态实体：版本与加载器提取', () => {
  it('hs_err 的 JRE 描述只取括号内真实版本号，不把整句描述当版本', () => {
    const scene = extractScene([
      '# A fatal error has been detected by the Java Runtime Environment:',
      '# JRE version: OpenJDK Runtime Environment (17.0.10) (build 17.0.10-internal+0)',
      '# Java VM: OpenJDK 64-Bit Server VM (17.0.10-internal+0, mixed mode)',
    ].join('\n'));
    expect(scene.javaVersion).toBe('17.0.10');
  });

  it('脱敏后的 hs_err JRE 描述不输出无效版本字面量', () => {
    const scene = extractScene([
      '# JRE version: OpenJDK Runtime Environment Microsoft-16059585 (**.**.**.**+2) (build **.**.**.**+2-LTS)',
      '# Java VM: OpenJDK 64-Bit Server VM (**.**.**.**+2-LTS, mixed mode)',
    ].join('\n'));
    expect(scene.javaVersion).toBe('');
  });

  it('ModLauncher + NeoForge 参数识别加载器和版本', () => {
    const scene = extractScene([
      '[main/INFO]: ModLauncher 11.0.5+main.901c6ea8 starting: java version 21.0.7 by Microsoft; OS Windows 11',
      '[main/INFO]: Detected mod loader NeoForge 21.1.264',
      'Command Line: --fml.neoForgeVersion 21.1.264 --fml.fmlVersion 4.0.45 --fml.mcVersion 1.21.1 --launchTarget forgeclient',
    ].join('\n'));
    expect(scene.javaVersion).toBe('21.0.7');
    expect(scene.loader).toBe('NeoForge');
    expect(scene.loaderVersion).toBe('21.1.264');
    expect(scene.mcVersion).toBe('1.21.1');
  });

  it('Forge Mod Loader 文案不能伪装成 Forge 版本号', () => {
    const scene = extractScene([
      '[main/INFO]: Forge Mod Loader version 14.23.5.2860 for Minecraft 1.12.2 loading',
      '[main/INFO]: Forge Mod Loader',
      '[main/INFO]: Detected mod loader Forge 47.2.0',
    ].join('\n'));
    expect(scene.loader).toBe('Forge');
    expect(scene.loaderVersion).toBe('47.2.0');
    expect(extractScene('[main/INFO]: Forge Mod Loader version 14.23.5.2860 for Minecraft 1.12.2 loading')).toMatchObject({
      loader: 'Forge', loaderVersion: '14.23.5.2860', mcVersion: '1.12.2',
    });
  });

  it('仅凭 --fml.forgeVersion / net.minecraftforge 不误判为 NeoForge', () => {
    const scene = extractScene([
      'Command Line: --fml.forgeVersion 47.2.0 --fml.mcVersion 1.20.1 --launchTarget forgeclient',
      '[main/INFO]: SpongePowered MIXIN Service=ModLauncher',
      'java_class_path (initial): libraries/net/minecraftforge/forge/1.20.1-47.2.0/forge-1.20.1-47.2.0.jar',
    ].join('\n'));
    expect(scene.loader).toBe('Forge');
    expect(scene.loaderVersion).toBe('47.2.0');
    expect(scene.mcVersion).toBe('1.20.1');
  });
});

describe('证据忠实度', () => {
  it('rootCause 行号与原文逐字对应，可回溯到原始日志（含缩进）', () => {
    const log = [
      '---- Minecraft Crash Report ----',
      'Description: Unexpected error',
      'java.lang.IllegalStateException: boom',
      '    at org.example.Mod.init(Mod.java:10)',
      '-- System Details --',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    expect(chain.rootCause.lineNo).toBe(3);
    expect(chain.rootCause.raw).toBe('java.lang.IllegalStateException: boom');
    const lines = log.split('\n');
    expect(lines[chain.rootCause.lineNo - 1]).toBe(chain.rootCause.raw);
  });

  it('根因的每一步因果链都能回溯到真实日志行，不产生无证据的父节点', () => {
    const log = [
      '[main/ERROR]: java.lang.RuntimeException: outer failure',
      '\tat org.example.Mod.run(Mod.java:1)',
      '[main/ERROR]: Caused by: java.lang.IllegalArgumentException: root failure',
      '\tat org.example.Mod.boom(Mod.java:2)',
    ].join('\n');
    const chain = buildEvidenceChain(log);
    const root = chain.rootCause;
    const lines = log.split('\n');
    expect(root.raw).toContain('root failure');
    expect(lines[root.lineNo - 1]).toBe(root.raw);
    // 父异常也必须存在且指向真实日志行
    const parent = chain.nodes.find((n) => n.id === root.parentId);
    expect(parent).toBeTruthy();
    expect(lines[parent.lineNo - 1]).toBe(parent.raw);
  });
});
