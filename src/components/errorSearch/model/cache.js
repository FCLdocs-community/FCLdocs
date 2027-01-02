/**
 * 本地日志模型静默加载 / 缓存（浏览器 Cache Storage）。
 *
 * 流程：
 * 1. 读取最新 meta.json 计算版本 key；
 * 2. 命中同版本缓存且完整性校验通过 -> 直接使用本地模型；
 * 3. 缓存缺失或版本变化 -> 后台下载 weights.bin，校验后写入缓存；
 * 4. 下载失败 -> 抛错，由页面记录失败并等待重试。
 *
 * 不依赖额外框架；无 Cache Storage 环境（如测试/旧 WebView）自动退化为直接下载。
 */
import { murmur3, parseModel } from './hash.js';

export const MODEL_CACHE_NAME = 'fcldocs-log-model-v1';
const RECORD_SUFFIX = '/__fcldocs_model_record__.json';
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

function defaultFetch() {
  if (typeof fetch !== 'function') throw new Error('fetch unavailable');
  return fetch;
}

function cacheStorageDefault() {
  return typeof caches !== 'undefined' ? caches : null;
}

function cryptoDefault() {
  return typeof crypto !== 'undefined' ? crypto : null;
}

function rootOf(baseUrl) {
  return String(baseUrl || '').replace(/\/+$/, '');
}

// 静默下载背景模型时只占约 30% 估算带宽（优先使用浏览器 Network Information API，
// 不支持时按 10Mbps 估算），避免把前台页面/日志分析请求挤满。
export const BACKGROUND_BANDWIDTH_SHARE = 0.3;
export function backgroundBytesPerSec() {
  const connection = typeof navigator !== 'undefined' ? navigator.connection : null;
  const downlinkMbps = connection && Number(connection.downlink) > 0 ? Number(connection.downlink) : 10;
  return Math.max(16 * 1024, (downlinkMbps * 1024 * 1024 / 8) * BACKGROUND_BANDWIDTH_SHARE);
}

async function readResponseBytes(res, bytesPerSec = 0) {
  if (!bytesPerSec || !res.body || typeof res.body.getReader !== 'function') {
    return new Uint8Array(await res.arrayBuffer());
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  const startedAt = now();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      chunks.push(chunk);
      total += chunk.byteLength;
      const expectedMs = (total / bytesPerSec) * 1000;
      const elapsed = now() - startedAt;
      if (expectedMs > elapsed + 25) {
        await new Promise((resolve) => setTimeout(resolve, expectedMs - elapsed));
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** 版本 key：包含模型版本与 meta 内容摘要，避免权重已变更但版本字符串没变时误用旧缓存。 */
export function modelVersionKey(meta) {
  const text = JSON.stringify(meta || {});
  const bytes = new TextEncoder().encode(text);
  const digest = (murmur3(bytes) >>> 0).toString(16).padStart(8, '0');
  return `${meta?.version || ''}|${meta?.architecture || ''}|${meta?.dim || ''}|${(meta?.labels || []).length}|${digest}`;
}

function toHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

async function computeChecksum(bytes, cryptoImpl) {
  const subtle = cryptoImpl && cryptoImpl.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    try {
      const digest = await subtle.digest('SHA-256', bytes);
      return `sha256:${toHex(digest)}`;
    } catch { /* fallback below */ }
  }
  return `murmur3:${murmur3(bytes) >>> 0}:${bytes.byteLength}`;
}

async function withTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchImpl(url, {
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
      ...options,
    });
  } catch (e) {
    if (controller?.signal?.aborted) throw new Error(`model download timeout (${timeoutMs}ms)`);
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readRecord(cache, root) {
  if (!cache || typeof cache.match !== 'function') return null;
  try {
    const res = await cache.match(`${root}${RECORD_SUFFIX}`);
    if (!res) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function readWeights(cache, root) {
  if (!cache || typeof cache.match !== 'function') return null;
  try {
    const res = await cache.match(`${root}/weights.bin`);
    if (!res) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

function validateModelBytes(meta, bytes) {
  if (!bytes || bytes.byteLength === 0) throw new Error('model integrity check failed: empty');
  const maxBytes = Number(meta?.runtime?.maxBytes || DEFAULT_MAX_BYTES);
  if (bytes.byteLength > maxBytes) throw new Error('model integrity check failed: size');
  // parseModel 会校验 magic / dim / 标签数量与权重布局；失败即视为完整性不通过。
  const model = parseModel(meta, bytes);
  return model;
}

async function readValidCachedModel(cache, root, meta, versionKey, cryptoImpl, requireVersion) {
  const record = await readRecord(cache, root);
  if (!record) return null;
  if (requireVersion && record.versionKey !== versionKey) return null;
  if (!meta && !record.meta) return null;
  const bytes = await readWeights(cache, root);
  if (!bytes || (record.size && bytes.byteLength !== record.size)) return null;
  const checksum = await computeChecksum(bytes, cryptoImpl);
  if (record.checksum && checksum !== record.checksum) return null;
  try {
    const model = validateModelBytes(meta || record.meta, bytes);
    return { model, meta: meta || record.meta, record, bytes, checksum };
  } catch {
    return null;
  }
}

async function writeCache(cache, root, record, bytes) {
  if (!cache || typeof cache.put !== 'function' || typeof Response === 'undefined') return;
  try {
    await cache.put(`${root}/weights.bin`, new Response(bytes, {
      headers: { 'content-type': 'application/octet-stream' },
    }));
    await cache.put(`${root}${RECORD_SUFFIX}`, new Response(JSON.stringify(record), {
      headers: { 'content-type': 'application/json' },
    }));
  } catch {
    // 缓存写入失败（隐私模式/配额不足）不影响本次模型使用，下次会重新校验/下载。
  }
}

/**
 * 静默加载模型：
 * - 缓存同版本有效 -> 直接返回，不重复下载 weights；
 * - 版本变化/缓存缺失/缓存损坏 -> 下载并校验后写入缓存；
 * - meta 获取失败但缓存完整 -> 可离线使用缓存模型；
 * - 其余失败 -> 抛错交给调用方记录失败并重试。
 */
async function loadClassifierWithCacheInternal(baseUrl, options = {}) {
  const {
    fetchImpl = defaultFetch(),
    cacheStorage = cacheStorageDefault(),
    cryptoImpl = cryptoDefault(),
    timeoutMs = 300000,
    bytesPerSec = backgroundBytesPerSec(),
  } = options;
  if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable');
  const root = rootOf(baseUrl);
  const metaUrl = `${root}/meta.json`;
  const weightsUrl = `${root}/weights.bin`;
  let cache = null;
  try {
    if (cacheStorage && typeof cacheStorage.open === 'function') cache = await cacheStorage.open(MODEL_CACHE_NAME);
  } catch {
    cache = null;
  }

  // 先拿最新 meta 判断版本；获取失败时尝试离线使用缓存。
  let meta = null;
  let metaError = null;
  try {
    const res = await withTimeout(fetchImpl, metaUrl, {}, timeoutMs);
    if (!res || !res.ok) throw new Error('model meta download failed');
    meta = await res.json();
  } catch (e) {
    metaError = e;
  }
  if (!meta) {
    const cached = await readValidCachedModel(cache, root, null, '', cryptoImpl, false);
    if (cached) return cached.model;
    throw metaError || new Error('model meta download failed');
  }

  const versionKey = modelVersionKey(meta);
  const cached = await readValidCachedModel(cache, root, meta, versionKey, cryptoImpl, true);
  if (cached) return cached.model;

  // 版本变化或缓存缺失/损坏：重新下载权重（流式限速，约总带宽 30%）。
  const res = await withTimeout(fetchImpl, weightsUrl, {}, timeoutMs);
  if (!res || !res.ok) throw new Error('model download failed');
  const bytes = await readResponseBytes(res, bytesPerSec);
  const model = validateModelBytes(meta, bytes);
  const checksum = await computeChecksum(bytes, cryptoImpl);
  const record = {
    versionKey,
    checksum,
    size: bytes.byteLength,
    meta,
    savedAt: '2027-01-02',
  };
  await writeCache(cache, root, record, bytes);
  return model;
}

// 同一页面里全局预加载与搜索页组件可能同时请求模型：共享同一个 in-flight Promise，
// 避免重复请求 meta/weights。
const inFlightLoads = new Map();

export function loadClassifierWithCache(baseUrl, options = {}) {
  const root = rootOf(baseUrl);
  const canDedupe = !options.fetchImpl && !options.cacheStorage && !options.cryptoImpl && !options.timeoutMs && !options.bytesPerSec;
  if (canDedupe && inFlightLoads.has(root)) return inFlightLoads.get(root);
  const task = loadClassifierWithCacheInternal(baseUrl, options);
  if (!canDedupe) return task;
  let tracked;
  tracked = task.finally(() => {
    if (inFlightLoads.get(root) === tracked) inFlightLoads.delete(root);
  });
  inFlightLoads.set(root, tracked);
  return tracked;
}

/** 清理模型缓存（诊断/故障恢复工具）。 */
export async function clearModelCache(cacheStorage = cacheStorageDefault()) {
  if (!cacheStorage || typeof cacheStorage.delete !== 'function') return false;
  try {
    return await cacheStorage.delete(MODEL_CACHE_NAME);
  } catch {
    return false;
  }
}
