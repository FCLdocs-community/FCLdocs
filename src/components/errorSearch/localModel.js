/**
 * 纯前端轻量日志故障分类器
 * - 字符 3-5 gram + murmurhash3 -> 16384 维
 * - 稀疏线性权重点积 + softmax
 * - 无 WASM / 无 ONNX / 无后端，桌面和低端手机都能跑
 */

const MAGIC = 0x324d434c; // "LCM2" little-endian

export function murmur3(bytes, seed = 0) {
  const c1 = 0xcc9e2d51, c2 = 0x1b873593;
  let h1 = seed >>> 0;
  const n = bytes.length;
  const n4 = n - (n % 4);
  for (let i = 0; i < n4; i += 4) {
    let k1 = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0;
    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);
    h1 ^= k1;
    h1 = (h1 << 13) | (h1 >>> 19);
    h1 = (Math.imul(h1, 5) + 0xe6546b64) >>> 0;
  }
  let k1 = 0;
  const rem = n & 3;
  if (rem === 3) k1 ^= bytes[n4 + 2] << 16;
  if (rem >= 2) k1 ^= bytes[n4 + 1] << 8;
  if (rem >= 1) {
    k1 ^= bytes[n4];
    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);
    h1 ^= k1;
  }
  h1 ^= n;
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h1 ^= h1 >>> 16;
  return h1 | 0;
}

const encoder = new TextEncoder();

export function normalizeText(s) {
  return String(s || "")
    .toLowerCase()
    .split("\u0000").join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 返回稀疏特征：Map<index, normalizedWeight> */
export function featurize(text, dim, ngram = [3, 4, 5]) {
  const chars = Array.from(normalizeText(text));
  const counts = new Float32Array(dim);
  for (const n of ngram) {
    for (let i = 0; i + n <= chars.length; i++) {
      const g = chars.slice(i, i + n).join("");
      const h = murmur3(encoder.encode(g), 0);
      // 与 sklearn 一致：abs(int32) % dim
      const idx = Math.abs(h) % dim;
      counts[idx] += 1;
    }
  }
  let sum = 0;
  for (let i = 0; i < dim; i++) sum += counts[i] * counts[i];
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

/** 单行分类，返回按概率降序的 top-k */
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

// 这些是崩溃报告的包装/分区行，不是根因，容易把通用 NPE/渲染类顶上来
const NOISE_RE = /^(?:net\.minecraft\.)?reportedexception\b|^error section:|^reported exception thrown|minecraft crash report|^description:|^-+$|^#@\?@#/i;
// Forge 的 reference map 读不到是已知无害警告
const REFMAP_RE = /reference map .* could not be read/i;
// 启动器加载动态库的流水日志（DLOPEN: loading xxx.so）不是错误
const LOAD_RE = /^DLOPEN\s*:|^=+\s*[A-Z ]+\s*=+$|^Java argument:|^Minecraft argument:|^Env:\s|^Working directory:|^Current folder is:/i;
// 某些模组定时获取公告失败后明确使用缓存，不应压过同一日志里的真实崩溃。
const CACHE_FALLBACK_RE = /Exception while fetching manifest:[^\n]{0,300}?(?:ConnectException|SocketException|SocketTimeoutException)[^\n]{0,160}?Using cached version or offline fallback/i;
// Mixin 的可选兼容目标探测会把 ClassNotFoundException 写在 WARN 行；这不代表加载失败。
const OPTIONAL_MIXIN_CLASS_RE = /\bMixin\/WARN\]:\s*(?:Error loading class:|@Mixin target\b)/i;
const KEY_RE = /exception|error|failed|missing|caused by|unsupported|incompatible|mismatched|could not|unable to|refused|no such|not found|invalid|corrupt|requires|crash|fatal|denied|timeout|mixin|mod id|exit(?:ed)? with code|exit code|openjdk exited|sigsegv|sigabrt|fatal signal|siginfo:|manually triggered|description:\s*ticking|server tick loop|chunk nbt|mod list/i;
// 资源包模型/语言文件的 JSON 警告只是跳过单个文件，不影响启动；
// 这一整块（包括 Caused by / 栈帧）都不应该进入模型候选，否则会把配置加载错误顶到第一。
const BENIGN_JSON_START_RE = /Failed to load (?:model|blockstate|item model)|Skipped language file|Ignoring invalid|Generated(?:Client)?ResourcePack[^\n]*(?:JsonSyntaxException|MalformedJsonException)|Failed to (?:parse|load) (?:entity custom name|block ?entity data)|Failed to load (?:config|settings)[^\n]*using (?:the )?defaults?|Unable to parse metadata from|Invalid sounds\.json|Invalid [^\n]{0,60} in resource ?pack/i;
const BENIGN_JSON_CONT_RE = /Failed to load (?:model|blockstate|item model)|Skipped language file|Ignoring invalid|Generated(?:Client)?ResourcePack|java\.lang\.Throwable:printStackTrace|^\s*at\s+|\bCaused by: com\.google|^com\.google\.gson|^See https:\/\/github\.com\/google\/gson|^\s*\.\.\. \d+ more|^me\.shedaniel\.|^Caused by: com\.google\.gson/i;
// Mixin 注入帧（handler$<hash>$<mod>$<method>）是渲染 NPE 归属模组的直接证据
const HANDLER_FRAME_RE = /\.handler\$[0-9a-z]+\$[\w-]+\$[\w$]+\(/i;
// 模组更新检查/公告拉取失败只是连不上网，通常在 WARN 后打一整段 SSL 栈，不能压过真正的崩溃
const UPDATE_CHECK_START_RE = /Update Check[^\n]*Failed to get update info|Failed to get update info|Failed to check for updates?|Update check failed/i;
const UPDATE_CHECK_CONT_RE = /^javax\.net\.ssl\.|^Caused by:\s*(?:sun\.security\.|javax\.net\.ssl\.|java\.net\.)|^sun\.security\.|^java\.base\/|^\s*at\s+|^\s*\.\.\. \d+ more/i;

export function extractCandidates(text, limit = 100) {
  const seen = new Set();
  const out = [];
  let benignJsonBlock = false;
  let updateCheckBlock = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (updateCheckBlock) {
      if (UPDATE_CHECK_CONT_RE.test(line)) continue;
      updateCheckBlock = false;
    }
    if (benignJsonBlock) {
      if (BENIGN_JSON_CONT_RE.test(line)) continue;
      const isTs = /^\[[^\]]+\]/.test(line) || /^\d{4}-\d{2}-\d{2}/.test(line);
      if (!isTs && (/^at\s/.test(line) || /^Caused by:/i.test(line) || /^\.\.\./.test(line) || /^See https/.test(line) || /^com\.google/.test(line) || line === "")) continue;
      benignJsonBlock = false;
    }
    if (BENIGN_JSON_START_RE.test(line)) {
      benignJsonBlock = true;
      continue;
    }
    if (UPDATE_CHECK_START_RE.test(line)) {
      updateCheckBlock = true;
      continue;
    }
    if (line.length < 12 || line.length > 800) continue;
    const forceKeep = /manually triggered|description:\s*ticking (?:block )?entity/i.test(line) || HANDLER_FRAME_RE.test(line);
    if ((NOISE_RE.test(line) && !forceKeep) || LOAD_RE.test(line) || REFMAP_RE.test(line) || CACHE_FALLBACK_RE.test(line) || OPTIONAL_MIXIN_CLASS_RE.test(line) || !(KEY_RE.test(line) || forceKeep)) continue;
    // 纯 INFO/DEBUG 行（如 Mixin 版本、mod 列表）不算错误证据
    if (/\/INFO\]|\/DEBUG\]|subsystem version|^\\-- /i.test(line) &&
        !/exception|error|caused by|failed/i.test(line) && !HANDLER_FRAME_RE.test(line)) continue;
    const k = line.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(line);
  }
  // 真正的异常/根因行优先，避免大量 INFO 级加载日志把关键行挤出前 N 条
  const rank = (l) => {
    if (/^caused by:/i.test(l)) return 0;
    if (/^[\w.$]*(?:exception|error)\b/i.test(l)) return 1;
    if (/dlopen failed|unsatisfiedlinkerror|missing or unsupported|which is missing|expected range|mod id|fatal error has been detected|sigsegv|sigabrt|siginfo:|manually triggered|description:\s*ticking|mismatched mod list|chunk nbt read error|handler\$[0-9a-z]+\$/i.test(l)) return 1;
    if (/\/ERROR\]|\[error\]/i.test(l)) return 2;
    return 3;
  };
  out.sort((a, b) => rank(a) - rank(b));
  return out.slice(0, limit);
}

/** 整份日志：逐行分类后聚合 */
export function classifyLog(model, text, opts = {}) {
  const limit = opts.limit || 100;
  const minProb = opts.minProb || 0.25;
  const cands = extractCandidates(text, limit);
  const acc = new Map(); // id -> {max, hits, meta}
  for (const line of cands) {
    // 根因行加分；能力探测行（~~ERROR~~）通常是环境告警，降权
    const bonus = /^caused by:/i.test(line) ? 0.08 : 0;
    const probe = /~~ERROR~~/.test(line);
    const warnLine = /\/WARN\]/i.test(line);
    for (const r of classifyLine(model, line, 5)) {
      if (r.prob < minProb) continue;
      const cur = acc.get(r.id) || { ...r, max: 0, hits: 0 };
      const crashSev = r.severity === "crash" || r.severity === "blocking";
      const warnPenalty = warnLine && crashSev ? 0.15 : 0;
      const s = Math.max(0, r.prob + bonus - (probe ? 0.25 : 0) - warnPenalty);
      cur.max = Math.max(cur.max, s);
      cur.hits += 1;
      acc.set(r.id, cur);
    }
  }
  // 崩溃日志里，崩溃/阻塞级结果必须排在 warning 前面；
  // 否则 LittleSkin/Realms 的 401 警告会盖过真正的崩溃原因。
  const crashed =
    opts.outcome === "crashed" ||
    /---- Minecraft Crash Report|Mod Loading has failed|OpenJDK exited with code|A fatal error has been detected|Game crashed|hs_err_pid/i.test(
      String(text || "")
    );
  const sevRank = { crash: 3, blocking: 3, degraded: 2, warning: 1, unknown: 0 };
  // 通用文章 vs 更具体文章：两者都在候选里时，优先具体文章
  const SPECIFIC_OF = {
    classnotfoundexception: ["classnotfound-", "no-class-def"],
    "null-pointer-exception": ["npe-"],
    illegalstateexception: ["illegal-state"],
    illegalargumentexception: ["illegal-arg"],
    runtimeexception: ["shader-", "render-pipeline"],
    noclassdeffounderror: ["no-class-def"],
    "unsatisfied-link-error": ["native-link-"],
    vulkan: ["gpudevicelossexception"],
  };
  // 本地库名 -> 具体错误页（模型对少见本地库召回弱）
  const LIB_LABEL = {
    "libc.so.6": "native-link-libc-so",
    "liblwjgl.so": "native-link-liblwjgl-so",
    "liblwjgl.dylib": "native-link-liblwjgl-so",
    "libsdl3.so": "native-link-libsdl3-so",
    "libdbus-1.so": "native-link-libdbus-1-so",
    "libdbus-1.so.3": "native-link-libdbus-1-so",
    "vulkan-1.dll": "native-link-vulkan-1-dll",
    "d3dcompiler_47.dll": "native-link-d3dcompiler-47-dll",
  };
  const libMatch = String(text || "").match(/library "([^"]+)"[^\n]{0,60}?not found/i);
  if (libMatch) {
    const libLabel = LIB_LABEL[libMatch[1].toLowerCase()];
    const meta = libLabel && model.labels.find((l) => l.id === libLabel);
    if (meta) {
      const cur = acc.get(libLabel);
      if (cur) cur.max = Math.min(1, cur.max + 0.2);
      else acc.set(libLabel, { ...meta, max: 0.72, hits: 1, prob: 0.72 });
    }
  }
  // 缺失依赖信号：和 matcher 一样优先具体依赖结论。
  // “建议安装 xxx，但没有安装它”只是可选建议，不能当缺失前置（除非日志真的报了缺类，由规则处理）。
  const raw = String(text || "");
  const depSignal =
    /missing or unsupported mandatory dependencies|which is missing|\bcurrently,\s*[\w.-]+\s+is not installed\b|实际版本:\s*['"]?\[?MISSING/i.test(raw) ||
    raw.split(/\r?\n/).some((l) => /需要[^\n]*但没有安装它/i.test(l));
  if (depSignal) {
    const depMeta = model.labels.find((l) => l.id === "mod-dependency-missing");
    if (depMeta) {
      const cur = acc.get("mod-dependency-missing");
      if (cur) cur.max = Math.min(1, cur.max + 0.15);
      else acc.set("mod-dependency-missing", { ...depMeta, max: 0.72, hits: 1, prob: 0.72 });
    }
  }
  // 只用崩溃帧定位 Holy-GL4ES，避免把 Krypton 的 libng_gl4es.so 或普通加载日志当作崩溃。
  const frame = raw.match(/Problematic frame:[^\r\n]*(?:\r?\n[^\r\n]*){0,2}/i);
  const holySignal = !!frame && /\blibgl4es(?:_114)?\.so\b/i.test(frame[0]) &&
    /SIGSEGV|SIGABRT|A fatal error has been detected/i.test(raw);
  if (holySignal) {
    const meta = model.labels.find((l) => l.id === "holy-gl4es-native-crash");
    if (meta) {
      const cur = acc.get(meta.id);
      if (cur) cur.max = Math.max(cur.max, 0.9);
      else acc.set(meta.id, { ...meta, max: 0.9, hits: 1, prob: 0.9 });
    }
  }
  // 退出码必须精确匹配：-3/134/0/1 等不能被当成 exit 6/137/139
  const exitMatch = String(text || "").match(/openjdk exited with code\s*:\s*(-?\d+)|exit with (\d+)|exit code\s*:?\s*(-?\d+)/i);
  const exitCode = exitMatch ? Number(exitMatch[1] || exitMatch[2] || exitMatch[3]) : null;
  const EXIT_LABELS = { 6: "exit-code-6", 137: "exit-code-137", 139: "exit-code-139" };
  for (const [lid, cur] of acc) {
    if (!lid.startsWith("exit-code-")) continue;
    if (exitCode != null && EXIT_LABELS[exitCode] === lid) {
      cur.max = Math.min(1, cur.max + 0.15);
    } else {
      cur.max = Math.max(0, cur.max - 0.45);
    }
  }
  if (exitCode != null && EXIT_LABELS[exitCode] && !acc.has(EXIT_LABELS[exitCode])) {
    const m2 = model.labels.find((l) => l.id === EXIT_LABELS[exitCode]);
    if (m2) acc.set(EXIT_LABELS[exitCode], { ...m2, max: 0.7, hits: 1, prob: 0.7 });
  }
  // 有明确原生崩溃时，退出码只是结果，不该压过根因
  if (acc.has("sigsegv-sigabrt") || acc.has("hs-err-access-violation")) {
    for (const [lid, cur] of acc) {
      if (lid.startsWith("exit-code-")) cur.max = Math.max(0, cur.max - 0.15);
    }
  }
  const accIds = Array.from(acc.keys());
  const launched =
    opts.outcome === "launched" ||
    /logged in with entity id|加入了游戏|joined (?:the )?(?:server|game)|joined server/i.test(String(text || ""));
  const GENERIC = new Set([
    "classnotfoundexception",
    "null-pointer-exception",
    "illegalstateexception",
    "illegalargumentexception",
    "runtimeexception",
    "noclassdeffounderror",
    "unsatisfied-link-error",
    "mod-loading-failed",
  ]);
  const results = Array.from(acc.values())
    .map((r) => {
      let score = r.max + 0.005 * Math.min(r.hits, 10);
      if (crashed) {
        const rank = sevRank[r.severity] || 0;
        if (rank <= 1) score -= 0.5;
        else if (rank === 2) score -= 0.2;
      } else if (launched) {
        // 已经进世界：崩溃级/阻塞级不应压在警告前面
        const rank = sevRank[r.severity] || 0;
        if (rank >= 3) score -= 0.4;
        else if (rank === 2) score -= 0.1;
      }
      if (GENERIC.has(r.id)) score -= 0.06;
      const fam = SPECIFIC_OF[r.id];
      if (fam && accIds.some((x) => x !== r.id && fam.some((p) => x.startsWith(p)))) {
        score -= 0.1;
      }
      if (depSignal && r.id === "mod-dependency-missing") score += 0.2;
      if (holySignal && r.id === "holy-gl4es-native-crash") score += 1;
      return { ...r, score, max: Math.min(1, Math.max(0, score)) };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.top || 3);
  return { candidates: cands.length, results };
}
