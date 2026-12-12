// 在原始模型上针对依赖缺失和 Holy-GL4ES 崩溃进行增量训练。
// 用法 node scripts/tune-log-classifier.mjs <原始模型目录> <输出目录>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseModel, featurize, classifyLine } from '../src/components/errorSearch/localModel.js';

const [baseDir, outDir] = process.argv.slice(2);
if (!baseDir || !outDir || path.resolve(baseDir) === path.resolve(outDir)) {
  throw Error('请分别指定原始模型目录和输出目录');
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
};

const active = Object.keys(examples).map((id) => labels.findIndex((l) => l.id === id));
if (active.some((i) => i < 0)) throw Error('缺少训练标签');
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
}));
// 固定顺序与种子，便于复现。只更新指定标签的权重。
for (let epoch = 0; epoch < 24; epoch++) {
  const rate = 0.35 / (1 + epoch * 0.04);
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
  ...meta, version: 'v0.2', labels,
  baselineMetrics: meta.metrics,
  metrics: undefined,
  tuning: {
    method: 'targeted-softmax-v1', rows: rows.length, epochs: 24,
    baseSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  },
};
const model = parseModel(tunedMeta, new Uint8Array(bin));
let correct = 0;
for (const [id, texts] of Object.entries(examples)) {
  for (const text of texts) if (classifyLine(model, text, 1)[0].id === id) correct++;
}
console.log('训练样例 top-1', correct, '/', rows.length);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'weights.bin'), bin);
fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(tunedMeta, null, 1) + '\n');
