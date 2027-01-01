// 在原始模型上针对依赖缺失、Holy-GL4ES 崩溃、渲染空指针和原生 OOM 进行增量训练。
// 用法 node scripts/tune-log-classifier.mjs <原始模型目录> <输出目录>
// 训练样例要覆盖不同模组名/宿主类/数值，避免只对某一篇日志过拟合。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseModel, featurize, classifyLine } from '../src/components/errorSearch/localModel.js';

const argv = process.argv.slice(2);
const argOf = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : def;
};
const positional = [];
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i].startsWith('--')) { i += 1; continue; }
  positional.push(argv[i]);
}
const [baseDir, outDir] = positional;
if (!baseDir || !outDir || path.resolve(baseDir) === path.resolve(outDir)) {
  throw Error('请分别指定原始模型目录和输出目录');
}
const EXTRA_PATH = argOf('--extra-examples', '');
const EPOCHS = Number(argOf('--epochs', '24'));
const RATE0 = Number(argOf('--learning-rate', '0.35'));
if (!Number.isFinite(EPOCHS) || EPOCHS <= 0 || !Number.isFinite(RATE0) || RATE0 <= 0) {
  throw Error('--epochs 与 --learning-rate 必须是正数');
}
const meta = JSON.parse(fs.readFileSync(path.join(baseDir, 'meta.json'), 'utf8'));
if (meta.tuning) throw Error('请使用未增量训练的原始模型');
const bytes = new Uint8Array(fs.readFileSync(path.join(baseDir, 'weights.bin')));
const base = parseModel(meta, bytes);
const holy = {
  id: 'holy-gl4es-native-crash',
  title: 'Holy-GL4ES（gl4es）渲染器原生崩溃（SIGSEGV）',
  category: 'crash',
  url: '/error/错误码/holy-gl4es-native-crash',
  severity: 'crash',
};
const labels = [...meta.labels, holy];
const seed = meta.labels.findIndex((l) => l.id === 'sigsegv-sigabrt');
if (seed < 0 || meta.labels.some((l) => l.id === holy.id)) throw Error('原始模型标签不符合预期');
const heads = [...base.classes, base.classes[seed]].map(({ bias, idx, val }) => ({ bias, idx, val }));
heads[heads.length - 1] = { ...heads[heads.length - 1], bias: heads[heads.length - 1].bias - 2 };
const examples = {
  'classnotfoundexception': [
    'Caused by: java.lang.ClassNotFoundException: com.example.library.Widget',
    'java.lang.ClassNotFoundException: org.example.compat.ClientBridge',
    'Caused by: java.lang.ClassNotFoundException: com.example.api.RenderContext',
    'java.lang.ClassNotFoundException: org.example.storage.ConfigManager',
    'Caused by: java.lang.ClassNotFoundException: com.example.mod.internal.Loader',
    'java.lang.NoClassDefFoundError: com/example/library/Widget',
    'Caused by: java.lang.NoClassDefFoundError: org/example/api/ClientBridge',
    'java.lang.NoClassDefFoundError: Could not initialize class org.example.RenderContext',
    'Caused by: java.lang.ClassNotFoundException: com.example.compat.Mapping',
    'java.lang.NoClassDefFoundError: com/example/api/Registry',
  ],
  'mod-dependency-missing': [
    "Mod 'Example' (example) requires any version of library, which is missing!",
    "Mod 'Example' (example) requires version 2 or later of library, which is missing!",
    "Missing or unsupported mandatory dependencies: [library]",
    'Failure message: Mod example requires library 2.0 or above\nCurrently, library is not installed',
    'Currently, library is not installed',
    "Mod ID: 'library', Requested by: 'example', Expected range: '[2,)', Actual version: '[MISSING]'",
    "Mod 'Example' (example) requires any version of fabric-api, which is missing!",
    'Mod Loading has failed: mandatory dependency library is missing',
    'Failure message: Mod example requires library 2.0 or above, and below 3.0\nCurrently, library is not installed',
    'Currently, fabric-api is not installed',
  ],
  'holy-gl4es-native-crash': [
    'Problematic frame: C [libgl4es_114.so+0x197b70] SIGSEGV',
    'Problematic frame: C [libgl4es.so+0x123456] SIGSEGV',
    'Renderer: Holy-GL4ES; SIGSEGV in libgl4es_114.so',
    '# C [libgl4es_114.so+0x4d12] A fatal error has been detected',
    'SIGSEGV in native frame [libgl4es.so+0x8123]',
    'Holy-GL4ES native crash: Problematic frame C [libgl4es_114.so+0x77ac]',
    'Problematic frame: C [libgl4es_114.so+0x5a320] SIGABRT',
    'Renderer: Holy-GL4ES; Problematic frame: C [libgl4es.so+0x42af]',
  ],
  'sigsegv-sigabrt': [
    'SIGSEGV in native frame [libng_gl4es.so+0x123456]',
    'Renderer: Krypton Wrapper; Problematic frame: C [libng_gl4es.so+0x41ab] SIGSEGV',
    'SIGSEGV in native frame [vulkan.adreno.so+0x56789]',
    'Problematic frame: C [libmobileglues.so+0x1234] SIGSEGV',
    'Fatal signal 11 (SIGSEGV) in native code',
    'Fatal signal 6 (SIGABRT) in native code',
    'Problematic frame: C [libvulkan.so+0x1234] SIGSEGV',
    'SIGSEGV in native frame [libng_gl4es.so+0x5abc]',
  ],
  'hs-err-access-violation': [
    'EXCEPTION_ACCESS_VIOLATION at pc=0x12345',
    'A fatal error has been detected by the Java Runtime Environment',
    'Problematic frame: C [example.dll+0x1234] EXCEPTION_ACCESS_VIOLATION',
    'EXCEPTION_ACCESS_VIOLATION (0xc0000005) at pc=0x23456',
    'hs_err_pid1234.log: EXCEPTION_ACCESS_VIOLATION',
  ],
  'no-class-def-sdl-lwjgl': [
    'java.lang.NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform',
    'Caused by: java.lang.ClassNotFoundException: org.lwjgl.sdl.SDLPlatform',
    'SDL Platform: ~~ERROR~~ NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform',
    'java.lang.NoClassDefFoundError: Could not initialize class org.lwjgl.sdl.SDL',
    'Caused by: java.lang.NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform',
  ],
  'npe-render': [
    'at knot//net.minecraft.client.renderer.LevelRenderer.handler$ab12cd$fastrender$renderChunk(LevelRenderer.java:101)',
    'at knot//net.fabricmc.example.client.render.WorldRenderer.handler$9f8e7d$samplemod$beforeRender(WorldRenderer.java:42)',
    'at knot//com.example.mods.chunk.ChunkRenderManager.handler$c0ffee$renderboost$onRebuild(ChunkRenderManager.java:88)',
    'at knot//net.caffeinemc.mods.sodium.client.render.chunk.RenderSectionManager.handler$fdn000$samplemod$onScheduleRebuild(RenderSectionManager.java:2674)',
    'at TRANSFORMER/examplemod@1.2.3/net.example.render.EntityRenderer.handler$aa11bb$examplemod$onRender(EntityRenderer.java:12)',
    'at net.example.client.RenderChunk.handler$deadbeef$optifast$rebuild(RenderChunk.java:5)',
    'at knot//net.irisshaders.iris.pipeline.WorldRenderingPipeline.handler$123abc$optiboost$beforeRender(WorldRenderingPipeline.java:200)',
    'java.lang.NullPointerException: Cannot invoke "net.minecraft.client.renderer.RenderType.bufferSize()" because "renderType" is null',
    'java.lang.NullPointerException: Cannot invoke "com.mojang.blaze3d.vertex.PoseStack.pushPose()" because "poseStack" is null while rendering chunk',
    'NullPointerException: RenderSystem render thread is null while rendering chunk',
  ],
  'out-of-memory-native': [
    'There is insufficient memory for the Java Runtime Environment to continue.',
    'Native memory allocation (mmap) failed to map 1904214016 bytes for G1 virtual space',
    'Native memory allocation (malloc) failed to allocate 1048576 bytes for Chunk::new',
    'Out of Memory Error (os_windows.cpp:3548)',
    'Out of Memory Error (os_linux.cpp:1234)',
    'Out of Memory Error (native memory allocation)',
    'mmap failed to map 1024M bytes for G1 virtual space',
    'There is insufficient memory for the Java Runtime Environment; system out of physical RAM or swap',
  ],
  'java-runtime-broken': [
    'Error: could not find libjava.so',
    'Error: Could not find Java SE Runtime Environment.',
    'Error occurred during initialization of VM',
    'Error occurred during initialization of VM\\nCould not find agent library instrument',
    '[ERROR] DLOPEN: /data/user/0/example/files/runtimes/Internal-25/lib/libjava.so , failed ( dlopen failed: cannot locate symbol "JVM_InitClassName" )',
    '[ERROR] DLOPEN: /data/user/0/example/files/runtimes/Internal-25/lib/libnet.so , failed ( dlopen failed: cannot locate symbol "JNU_GetStringPlatformCharsStrict" )',
    '[ERROR] DLOPEN: /data/user/0/example/files/runtimes/Internal-25/lib/libnio.so , failed ( dlopen failed: cannot locate symbol "JNU_ThrowIOExceptionWithMessageAndLastError" )',
    '[ERROR] DLOPEN: /data/user/0/example/files/runtimes/Internal-25/lib/libawt.so , failed ( dlopen failed: cannot locate symbol "JVM_IsStaticallyLinked" )',
    '[ERROR] DLOPEN: /data/user/0/example/files/runtimes/Internal-25/lib/libfontmanager.so , failed ( dlopen failed: cannot locate symbol "JVM_IsStaticallyLinked" )',
    'Error: Could not create the Java Virtual Machine.',
    'UnsatisfiedLinkError: \'java.lang.System.load(java.lang.String)\'',
  ],
};

// 负例：这些行容易被误判成 http-401（n-gram 撞上 InvalidCredentialsException），
// 但它们只是启动参数/证书开关，与账号认证无关。target 用另一个合理标签。
const negatives = {
  'jvm-option-invalid': [
    '-Dfml.ignoreInvalidMinecraftCertificates=true',
    '▷ -Dfml.ignoreInvalidMinecraftCertificates=true',
    '-Dfml.ignorePatchDiscrepancies=true',
  ],
};

// 可选外部训练数据：只允许追加到已有 154 标签，不新增/删除/合并标签。
// 格式：{ "examples": { "<labelId>": ["line", ...] }, "negatives": { "<labelId>": [...] } }
if (EXTRA_PATH) {
  const extraFile = path.resolve(EXTRA_PATH);
  const extra = JSON.parse(fs.readFileSync(extraFile, 'utf8'));
  for (const bucket of ['examples', 'negatives']) {
    const targetMap = bucket === 'examples' ? examples : negatives;
    for (const [id, texts] of Object.entries(extra[bucket] || {})) {
      if (!labels.some((l) => l.id === id)) throw Error(`外部训练数据引用了未知标签 ${id}`);
      if (!Array.isArray(texts) || texts.some((t) => typeof t !== 'string' || !t.trim())) {
        throw Error(`外部训练数据 ${bucket}.${id} 必须是非空字符串数组`);
      }
      targetMap[id] = [...(targetMap[id] || []), ...texts];
    }
  }
}

const active = Object.keys(examples).map((id) => labels.findIndex((l) => l.id === id));
if (active.some((i) => i < 0)) throw Error('缺少训练标签');
// 负例要压低的标签（http-401）以及负例的目标标签（jvm-option-invalid）也必须参与更新，
// 否则 http-401 的权重不会动，负例就压不下去。
for (const id of ['http-401', ...Object.keys(negatives)]) {
  const i = labels.findIndex((l) => l.id === id);
  if (i >= 0 && !active.includes(i)) active.push(i);
}
const activeSet = new Set(active);
const dense = active.map((i) => {
  const w = new Float32Array(base.dim);
  heads[i].idx.forEach((idx, j) => { w[idx] = heads[i].val[j]; });
  return w;
});
const biases = active.map((i) => heads[i].bias);
const rows = Object.entries(examples).flatMap(([id, texts]) => texts.map((text) => {
  const x = featurize(text, base.dim, base.ngram);
  const indices = [];
  for (let j = 0; j < x.length; j++) if (x[j]) indices.push(j);
  const scores = heads.map(({ bias, idx, val }) => {
    let s = bias;
    for (let j = 0; j < idx.length; j++) s += x[idx[j]] * val[j];
    return s;
  });
  return { x, indices, scores, target: labels.findIndex((l) => l.id === id) };
})).concat(Object.entries(negatives).flatMap(([id, texts]) => texts.map((text) => {
  const x = featurize(text, base.dim, base.ngram);
  const indices = [];
  for (let j = 0; j < x.length; j++) if (x[j]) indices.push(j);
  const scores = heads.map(({ bias, idx, val }) => {
    let s = bias;
    for (let j = 0; j < idx.length; j++) s += x[idx[j]] * val[j];
    return s;
  });
  return { x, indices, scores, target: labels.findIndex((l) => l.id === id), neg: true };
})));
// 固定顺序与种子，便于复现。只更新指定标签的权重。
for (let epoch = 0; epoch < EPOCHS; epoch++) {
  const rate = RATE0 / (1 + epoch * 0.04);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[(r * 17 + epoch * 7) % rows.length];
    const scores = row.scores.slice();
    active.forEach((i, a) => {
      let s = biases[a];
      for (const j of row.indices) s += dense[a][j] * row.x[j];
      scores[i] = s;
    });
    const max = Math.max(...scores);
    const probs = scores.map((s) => Math.exp(s - max));
    const sum = probs.reduce((a, b) => a + b, 0);
    active.forEach((i, a) => {
      const delta = rate * ((i === row.target ? 1 : 0) - probs[i] / sum);
      biases[a] += delta * 0.2;
      for (const j of row.indices) dense[a][j] += delta * row.x[j];
    });
  }
}
active.forEach((i, a) => {
  const idx = Array.from({ length: base.dim }, (_, j) => j)
    .sort((x, y) => Math.abs(dense[a][y]) - Math.abs(dense[a][x])).slice(0, meta.topk || 3000)
    .sort((x, y) => x - y);
  heads[i] = { bias: biases[a], idx, val: idx.map((j) => dense[a][j]) };
});
const parts = [];
const header = Buffer.alloc(12);
header.writeUInt32LE(0x324d434c, 0);
header.writeUInt32LE(base.dim, 4);
header.writeUInt32LE(heads.length, 8);
parts.push(header);
for (const { bias, idx, val } of heads) {
  const h = Buffer.alloc(8 + idx.length * 2 + ((4 - (idx.length * 2 % 4)) % 4) + idx.length * 4);
  h.writeUInt32LE(idx.length, 0);
  h.writeFloatLE(bias, 4);
  idx.forEach((v, j) => h.writeUInt16LE(v, 8 + j * 2));
  const off = 8 + idx.length * 2 + ((4 - (idx.length * 2 % 4)) % 4);
  val.forEach((v, j) => h.writeFloatLE(v, off + j * 4));
  parts.push(h);
}
const bin = Buffer.concat(parts);
const tunedMeta = {
  ...meta, version: 'v0.2',
  model: 'evidence-chain-char-ngram-linear',
  architecture: meta.architecture || 'evidence-chain-v1',
  labels,
  baselineMetrics: meta.metrics,
  metrics: undefined,
  tuning: {
    method: 'targeted-softmax-v1', rows: rows.length, epochs: EPOCHS, learningRate: RATE0,
    baseSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    ...(EXTRA_PATH ? { extraExamples: path.basename(EXTRA_PATH), extraExamplesSha256: crypto.createHash('sha256').update(fs.readFileSync(EXTRA_PATH)).digest('hex') } : {}),
  },
};
const model = parseModel(tunedMeta, new Uint8Array(bin));
const wrong = [];
// 注意：这里评估的是参与训练的同一批正负样本，只能验证「训练样本是否被记住」，
// 不是独立测试集成绩；真实日志上的泛化准确率要靠抽样复验（如 /error/search 抽样链路）评估。
// stats.scope 明确标记这一口径，避免把训练样本成绩宣传成独立测试集成绩。
function evalSplit(split, targetId) {
  const byLabel = {};
  let total = 0;
  let correct = 0;
  let suppressedTop1 = 0;
  for (const [id, texts] of Object.entries(split)) {
    const stat = { total: texts.length, correct: 0 };
    for (const text of texts) {
      total++;
      const top = classifyLine(model, text, 1)[0].id;
      if (top === id) {
        correct++;
        stat.correct++;
      } else {
        wrong.push({ split: targetId, expected: id, got: top, text });
      }
      if (targetId === 'negative' && top === 'http-401') suppressedTop1++;
    }
    byLabel[id] = stat;
  }
  return {
    total,
    correct,
    accuracy: total ? Number((correct / total).toFixed(4)) : 0,
    byLabel,
    ...(targetId === 'negative' ? { suppressedTargetTop1: suppressedTop1 } : {}),
  };
}
const positiveStats = evalSplit(examples, 'positive');
const negativeStats = evalSplit(negatives, 'negative');
const overallStats = {
  total: positiveStats.total + negativeStats.total,
  correct: positiveStats.correct + negativeStats.correct,
  accuracy: Number(
    ((positiveStats.correct + negativeStats.correct) / (positiveStats.total + negativeStats.total || 1)).toFixed(4)
  ),
};
tunedMeta.tuning.stats = {
  scope: 'training-samples',
  positiveRows: positiveStats.total,
  negativeRows: negativeStats.total,
  positives: positiveStats,
  negatives: negativeStats,
  overall: overallStats,
};
console.log(
  `训练样本正例 top-1: ${positiveStats.correct}/${positiveStats.total}` +
  ` (${Math.round(positiveStats.accuracy * 100)}%)`
);
for (const [id, stat] of Object.entries(positiveStats.byLabel)) {
  console.log(`  [positive] ${id}: ${stat.correct}/${stat.total}`);
}
console.log(
  `训练样本负例 top-1: ${negativeStats.correct}/${negativeStats.total}` +
  ` (${Math.round(negativeStats.accuracy * 100)}%)` +
  `  http-401-top1=${negativeStats.suppressedTargetTop1}/${negativeStats.total}`
);
for (const [id, stat] of Object.entries(negativeStats.byLabel)) {
  console.log(`  [negative] ${id}: ${stat.correct}/${stat.total}`);
}
console.log(
  `训练样本合计 top-1: ${overallStats.correct}/${overallStats.total}` +
  ` (${Math.round(overallStats.accuracy * 100)}%)`
);
if (wrong.length) console.log('未命中样例', JSON.stringify(wrong, null, 2));
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'weights.bin'), bin);
fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(tunedMeta, null, 1) + '\n');
