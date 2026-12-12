import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { classifyLog, extractCandidates, featurize, loadClassifier, murmur3, normalizeText, parseModel } from './localModel';

describe('localModel 特征与哈希', () => {
  it('已训练模型区分 Holy 崩溃与 Krypton，并优先识别明确的前置提示', () => {
    const meta = JSON.parse(readFileSync('static/models/log-cls/meta.json', 'utf8'));
    const model = parseModel(meta, new Uint8Array(readFileSync('static/models/log-cls/weights.bin')));
    const holy = '# A fatal error has been detected\n# SIGSEGV\n# Problematic frame:\n# C [libgl4es_114.so+0x1234]';
    const kw = '# A fatal error has been detected\n# SIGSEGV\n# Problematic frame:\n# C [libng_gl4es.so+0x1234]';
    expect(classifyLog(model, holy).results[0].id).toBe('holy-gl4es-native-crash');
    expect(classifyLog(model, kw).results[0].id).not.toBe('holy-gl4es-native-crash');
    const dep = 'Caused by: java.lang.ClassNotFoundException: com.example.Widget\nMod example requires library, which is missing!';
    expect(classifyLog(model, dep).results[0].id).toBe('mod-dependency-missing');
  });

  it('murmur3 与训练端一致', () => {
    const enc = new TextEncoder();
    expect(murmur3(enc.encode('abc'), 0)).toBe(-1277324294);
    expect(murmur3(enc.encode('abcd'), 0)).toBe(1139631978);
    expect(murmur3(enc.encode('java.lang.ClassNotFoundException'), 0)).toBe(-1443360602);
  });

  it('字符 3/4/5-gram 特征维度稳定', () => {
    const text = 'java.lang.ClassNotFoundException: org.lwjgl.sdl.SDLPlatform';
    const vec = featurize(text, 16384);
    const nnz = vec.reduce((a, v) => a + (v ? 1 : 0), 0);
    expect(nnz).toBe(160);
    const norm = Math.sqrt(vec.reduce((a, v) => a + v * v, 0));
    expect(norm).toBeCloseTo(1, 5);
  });

  it('文本归一化', () => {
    expect(normalizeText('  A\n\tB  ')).toBe('a b');
  });

  it('候选行包含 SIGSEGV / F3+C / 模组列表不一致', () => {
    const text = [
      '#  SIGSEGV (0xb) at pc=0x1',
      'net.minecraft.util.crash.CrashException: Manually triggered debug crash',
      'Terminating connection with server, mismatched mod list',
      'java.io.IOException: Chunk NBT read error',
    ].join('\n');
    const lines = extractCandidates(text, 20);
    expect(lines.some((l) => /SIGSEGV/.test(l))).toBe(true);
    expect(lines.some((l) => /Manually triggered/.test(l))).toBe(true);
    expect(lines.some((l) => /mismatched mod list/.test(l))).toBe(true);
    expect(lines.some((l) => /Chunk NBT/.test(l))).toBe(true);
  });

  it('使用缓存回退的公告请求警告不进入故障候选', () => {
    const lines = extractCandidates([
      '[ForkJoinPool.commonPool-worker-3/WARN] [adorablehamsterpets/]: [Announcements] Exception while fetching manifest: java.util.concurrent.CompletionException: java.net.ConnectException. Using cached version or offline fallback.',
      'Description: Unexpected error',
      'java.lang.NullPointerException: belt inventory is null',
    ].join('\n'));
    expect(lines.some((line) => /Using cached version or offline fallback/.test(line))).toBe(false);
    expect(lines.some((line) => /belt inventory is null/.test(line))).toBe(true);
  });

  it('可选 Mixin 类目标 WARN 不作为缺类候选', () => {
    const lines = extractCandidates([
      '[23:09:59] [main] [FabricLoader/Mixin/WARN]: Error loading class: me/jellysquid/mods/sodium/client/render/chunk/DefaultChunkRenderer (java.lang.ClassNotFoundException: me/jellysquid/mods/sodium/client/render/chunk/DefaultChunkRenderer)',
      '[23:09:59] [main] [FabricLoader/Mixin/WARN]: @Mixin target me.jellysquid.mods.sodium.client.render.chunk.DefaultChunkRenderer was not found in optional.mixins.json',
    ].join('\n'));
    expect(lines).toEqual([]);
  });

  it('下载超时会抛错，便于回退 matcher', async () => {
    const never = (url, opts) =>
      new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    await expect(loadClassifier('/models/x', { fetchImpl: never, timeoutMs: 20 })).rejects.toThrow(
      /timeout|aborted/
    );
  });
});
