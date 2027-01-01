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

  it('最终崩溃不把核心 jar 与 ZIP 文件阻塞页抬成运行中 crash', () => {
    const meta = JSON.parse(readFileSync('static/models/log-cls/meta.json', 'utf8'));
    const model = parseModel(meta, new Uint8Array(readFileSync('static/models/log-cls/weights.bin')));
    for (const text of [
      'java.io.IOException: Invalid paths argument, contained no existing paths: [client.jar]',
      'java.util.zip.ZipException: zip END header not found',
    ]) {
      const r = classifyLog(model, text, { outcome: 'crashed' });
      const page = r.results.find((x) => ['ioexception', 'zip-end-header'].includes(x.id));
      expect(page).toBeDefined();
      expect(page.severity).toBe('blocking');
    }
  });

  it('崩溃日志里的 Vulkan 设备初始化失败不被 warning 惩罚压掉', () => {
    const meta = JSON.parse(readFileSync('static/models/log-cls/meta.json', 'utf8'));
    const model = parseModel(meta, new Uint8Array(readFileSync('static/models/log-cls/weights.bin')));
    const r = classifyLog(model, [
      'VK_ERROR_INITIALIZATION_FAILED: Failed to create Vulkan device',
      'WindowInitFailed: Could not create window',
    ].join('\n'), { outcome: 'crashed' });
    expect(r.results[0].id).toBe('vulkan-backend-init-warning');
    expect(r.results[0].severity).toBe('crash');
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

describe('候选行过滤非致命噪声', () => {
  it('模型 JSON 警告块和更新检查 SSL 栈不进入候选', () => {
    const text = [
      '[12:38:23] [ForkJoinPool.commonPool-worker-1/WARN]: [Iris Update Check] Failed to get update info!',
      'javax.net.ssl.SSLHandshakeException: (certificate_unknown) PKIX path building failed: sun.security.provider.certpath.SunCertPathBuilderException: unable to find valid certification path to requested target',
      '\tat java.base/sun.security.ssl.Alert.createSSLException(Alert.java:130)',
      'Caused by: sun.security.provider.certpath.SunCertPathBuilderException: unable to find valid certification path to requested target',
      '[12:38:31] [Worker-ResourceReload-18/ERROR]: Failed to load model minecraft:models/item/item_rpo/enchanted_shield_thick_dynamic.json',
      'com.google.gson.JsonSyntaxException: com.google.gson.stream.MalformedJsonException: Use JsonReader.setStrictness(Strictness.LENIENT) to accept malformed JSON at line 51 column 20 path $.display.firstperson_righthand.rotation[1]',
      '\tat knot//net.minecraft.client.resources.model.ModelManager.modify$cgm000$fabric-model-loading-api-v1$actuallyDeserializeModel(ModelManager.java:653)',
      'Caused by: com.google.gson.stream.MalformedJsonException: Use JsonReader.setStrictness(Strictness.LENIENT) to accept malformed JSON at line 51 column 20 path $.display.firstperson_righthand.rotation[1]',
      'java.lang.NullPointerException: Cannot invoke "it.unimi.dsi.fastutil.longs.LongOpenHashSet.isEmpty()" because "this.renderpulse$deferred" is null',
    ].join('\n');
    const cands = extractCandidates(text, 100);
    expect(cands.join('\n')).not.toContain('MalformedJsonException');
    expect(cands.join('\n')).not.toContain('SunCertPathBuilderException');
    expect(cands.join('\n')).toContain('NullPointerException');
  });

  it('“建议安装”缺前置不触发 depSignal 加分', () => {
    const meta = JSON.parse(readFileSync('static/models/log-cls/meta.json', 'utf8'));
    const model = parseModel(meta, new Uint8Array(readFileSync('static/models/log-cls/weights.bin')));
    const text = [
      " - 模组 'LambDynamicLights' (lambdynlights) 4.13.0+26.3 建议安装 modmenu 的 21.0.0-beta.1 及以上版本，但没有安装它！",
      'java.lang.NullPointerException: Cannot invoke "net.minecraft.client.renderer.RenderType.bufferSize()" because "renderType" is null',
    ].join('\n');
    const r = classifyLog(model, text, { outcome: 'crashed' }).results;
    expect(r[0].id).not.toBe('mod-dependency-missing');
  });
});
