import { describe, expect, it } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { classifyLog, parseModel } from './localModel';

function loadTestModel() {
  const meta = JSON.parse(readFileSync('static/models/log-cls/meta.json', 'utf8'));
  const bin = new Uint8Array(readFileSync('static/models/log-cls/weights.bin'));
  return { meta, model: parseModel(meta, bin) };
}

describe('证据链小模型', () => {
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
