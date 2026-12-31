/**
 * 轻量证据模型运行时：哈希、稀疏线性权重解析与推理。
 * - 字符 3-5 gram + murmurhash3 -> 固定维度稀疏向量
 * - 稀疏线性点积 + softmax
 * - 无 WASM / 无 ONNX / 无后端，适配低端 Android WebView
 */

const MAGIC = 0x324d434c; // "LCM2" little-endian

export function murmur3Range(bytes, start, length, seed = 0) {
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  let h1 = seed >>> 0;
  const end = Math.min(bytes.length, start + length);
  const len = end - start;
  const n4end = start + (len - (len % 4));
  let i = start;
  for (; i < n4end; i += 4) {
    let k1 = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0;
    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);
    h1 ^= k1;
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = (Math.imul(h1, 5) + 0xe6546b64) >>> 0;
  }
  let k1 = 0;
  const rem = len & 3;
  if (rem === 3) k1 ^= bytes[i + 2] << 16;
  if (rem >= 2) k1 ^= bytes[i + 1] << 8;
  if (rem >= 1) {
    k1 ^= bytes[i];
    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);
    h1 ^= k1;
  }
  h1 ^= len;
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;
  return h1 | 0;
}

export function murmur3(bytes, seed = 0) {
  return murmur3Range(bytes, 0, bytes.length, seed);
}

const encoder = new TextEncoder();

export function normalizeText(s) {
  return String(s || "")
    .toLowerCase()
    .split("\u0000").join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function utf8Len(cp) {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/** 返回稀疏特征：Float32Array<dim>，L2 归一化 */
export function featurize(text, dim, ngram = [3, 4, 5]) {
  const chars = Array.from(normalizeText(text));
  const counts = new Float32Array(dim);
  const nChars = chars.length;
  if (!nChars) return counts;
  let ascii = true;
  for (let i = 0; i < nChars; i++) {
    if (chars[i].charCodeAt(0) > 127) {
      ascii = false;
      break;
    }
  }
  const bytes = encoder.encode(chars.join(""));
  let offsets = null;
  if (!ascii) {
    offsets = new Int32Array(nChars + 1);
    let off = 0;
    for (let i = 0; i < nChars; i++) {
      offsets[i] = off;
      off += utf8Len(chars[i].codePointAt(0));
    }
    // TextEncoder 遇到未配对代理项时替换为 U+FFFD，保持与逐字编码相同的行为
    if (off !== bytes.length) {
      off = 0;
      for (let i = 0; i < nChars; i++) {
        offsets[i] = off;
        off += encoder.encode(chars[i]).length;
      }
    }
    offsets[nChars] = off;
  }
  for (const n of ngram) {
    if (n > nChars) continue;
    for (let i = 0; i + n <= nChars; i++) {
      const start = offsets ? offsets[i] : i;
      const len = ascii ? n : offsets[i + n] - start;
      if (len <= 0) continue;
      const h = murmur3Range(bytes, start, len, 0);
      const idx = Math.abs(h) % dim;
      counts[idx] += 1;
    }
  }
  let sum = 0;
  for (let i = 0; i < dim; i++) {
    const v = counts[i];
    if (v) sum += v * v;
  }
  const norm = Math.sqrt(sum) || 1;
  for (let i = 0; i < dim; i++) if (counts[i]) counts[i] /= norm;
  return counts;
}

export function parseModel(meta, bin) {
  const bytes = bin instanceof Uint8Array ? bin : new Uint8Array(bin);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MAGIC) throw new Error("bad model magic");
  const dim = dv.getUint32(4, true);
  const n = dv.getUint32(8, true);
  if (n !== meta.labels.length) throw new Error("label count mismatch");
  let off = 12;
  const classes = new Array(n);
  for (let c = 0; c < n; c++) {
    const count = dv.getUint32(off, true);
    const bias = dv.getFloat32(off + 4, true);
    off += 8;
    const idx = new Uint16Array(bytes.buffer, bytes.byteOffset + off, count);
    off += count * 2;
    off += (4 - (off % 4)) % 4;
    const val = new Float32Array(bytes.buffer, bytes.byteOffset + off, count);
    off += count * 4;
    classes[c] = { bias, idx, val };
  }
  return { dim, labels: meta.labels, classes, ngram: meta.ngram || [3, 4, 5] };
}

export async function loadClassifier(baseUrl, options = {}) {
  const { fetchImpl = fetch, timeoutMs = 60000 } = options;
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const [metaRes, binRes] = await Promise.all([
      fetchImpl(`${root}/meta.json`, { signal: controller.signal }),
      fetchImpl(`${root}/weights.bin`, { signal: controller.signal }),
    ]);
    if (!metaRes.ok || !binRes.ok) throw new Error("model download failed");
    const meta = await metaRes.json();
    const bin = new Uint8Array(await binRes.arrayBuffer());
    return parseModel(meta, bin);
  } catch (e) {
    if (controller.signal.aborted) throw new Error(`model download timeout (${timeoutMs}ms)`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** 单条证据文本分类，返回按概率降序的 top-k */
export function classifyLine(model, line, k = 3) {
  const x = featurize(line, model.dim, model.ngram);
  const n = model.classes.length;
  const scores = new Float32Array(n);
  let max = -Infinity;
  for (let c = 0; c < n; c++) {
    const { bias, idx, val } = model.classes[c];
    let s = bias;
    for (let j = 0; j < idx.length; j++) {
      const w = x[idx[j]];
      if (w) s += w * val[j];
    }
    scores[c] = s;
    if (s > max) max = s;
  }
  let sum = 0;
  for (let c = 0; c < n; c++) {
    scores[c] = Math.exp(scores[c] - max);
    sum += scores[c];
  }
  const order = Array.from({ length: n }, (_, i) => i)
    .sort((a, b) => scores[b] - scores[a])
    .slice(0, k);
  return order.map((i) => ({
    id: model.labels[i].id,
    title: model.labels[i].title,
    url: model.labels[i].url,
    severity: model.labels[i].severity,
    prob: scores[i] / sum,
  }));
}
