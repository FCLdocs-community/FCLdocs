import { describe, expect, it, vi } from 'vitest';
import {
  BACKGROUND_BANDWIDTH_SHARE,
  MODEL_CACHE_NAME,
  backgroundBytesPerSec,
  clearModelCache,
  loadClassifierWithCache,
  modelVersionKey,
} from './cache.js';

const MAGIC = 0x324d434c;

function makeMeta(overrides = {}) {
  return {
    version: 'v1',
    architecture: 'test-v1',
    dim: 4,
    ngram: [3],
    runtime: { maxBytes: 1024 },
    labels: [{ id: 'label-a', title: 'A', url: '/a', severity: 'warning' }],
    ...overrides,
  };
}

function makeBin(bias = 0.25) {
  const buffer = new ArrayBuffer(20);
  const dv = new DataView(buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, 4, true);
  dv.setUint32(8, 1, true); // 1 label
  dv.setUint32(12, 0, true); // class weight count = 0
  dv.setFloat32(16, bias, true);
  return new Uint8Array(buffer);
}

function makeMemoryCaches() {
  const stores = new Map();
  return {
    stores,
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async match(url) {
          const res = store.get(String(url));
          return res ? res.clone() : undefined;
        },
        async put(url, response) {
          store.set(String(url), response.clone ? response.clone() : response);
        },
        async delete(url) {
          return store.delete(String(url));
        },
      };
    },
    async delete(name) {
      return stores.delete(name);
    },
  };
}

function makeFetch({ getMeta, getBin, metaFails = false, weightsFails = false }) {
  const calls = [];
  const fetchImpl = vi.fn(async (url, options = {}) => {
    const textUrl = String(url);
    calls.push({ url: textUrl, cache: options.cache, hasSignal: Boolean(options.signal) });
    if (textUrl.endsWith('/meta.json')) {
      if (metaFails) throw new Error('meta network error');
      return new Response(JSON.stringify(getMeta()), { status: 200 });
    }
    if (textUrl.endsWith('/weights.bin')) {
      if (weightsFails) return new Response('failed', { status: 500 });
      return new Response(getBin(), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  });
  return { fetchImpl, calls };
}

const weightCalls = (calls) => calls.filter((c) => c.url.endsWith('/weights.bin')).length;
const metaCalls = (calls) => calls.filter((c) => c.url.endsWith('/meta.json')).length;

describe('本地模型静默加载缓存', () => {
  it('后台模型下载限速目标为估算总带宽的 30%', () => {
    const prev = Object.getOwnPropertyDescriptor(navigator, 'connection');
    try {
      Object.defineProperty(navigator, 'connection', { value: { downlink: 10 }, configurable: true });
      expect(BACKGROUND_BANDWIDTH_SHARE).toBe(0.3);
      // 10Mbps * 30% = 3Mbps = 393216 B/s
      expect(backgroundBytesPerSec()).toBeCloseTo((10 * 1024 * 1024 / 8) * 0.3, 0);
    } finally {
      if (prev) Object.defineProperty(navigator, 'connection', prev);
      else delete navigator.connection;
    }
  });

  it('版本 key 随 meta 版本/调优信息变化', () => {
    const a = modelVersionKey(makeMeta());
    const b = modelVersionKey(makeMeta({ version: 'v2' }));
    const c = modelVersionKey(makeMeta({ tuning: { extraExamplesSha256: 'abc' } }));
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });

  it('缓存缺失时后台下载 meta + weights，写入缓存；同版本再次加载只取 meta 不重复下载权重', async () => {
    const caches = makeMemoryCaches();
    let meta = makeMeta();
    let bin = makeBin(0.25);
    const { fetchImpl, calls } = makeFetch({ getMeta: () => meta, getBin: () => bin });
    const first = await loadClassifierWithCache('/models/log-cls', { fetchImpl, cacheStorage: caches });
    expect(first.classes[0].bias).toBeCloseTo(0.25);
    expect(metaCalls(calls)).toBe(1);
    expect(weightCalls(calls)).toBe(1);
    expect(calls[0].cache).toBe('no-store');
    const store = caches.stores.get(MODEL_CACHE_NAME);
    expect(store.has('/models/log-cls/weights.bin')).toBe(true);
    expect(store.has('/models/log-cls/__fcldocs_model_record__.json')).toBe(true);

    // 同版本命中缓存：fresh meta 仍检查版本，但 weights 不再下载
    const second = await loadClassifierWithCache('/models/log-cls', { fetchImpl, cacheStorage: caches });
    expect(second.classes[0].bias).toBeCloseTo(0.25);
    expect(metaCalls(calls)).toBe(2);
    expect(weightCalls(calls)).toBe(1);
  });

  it('模型版本变化时重新下载并替换缓存', async () => {
    const caches = makeMemoryCaches();
    let meta = makeMeta({ version: 'v1' });
    let bin = makeBin(0.25);
    const { fetchImpl, calls } = makeFetch({ getMeta: () => meta, getBin: () => bin });
    await loadClassifierWithCache('/models/log-cls', { fetchImpl, cacheStorage: caches });
    meta = makeMeta({ version: 'v2', tuning: { extraExamplesSha256: 'new-sha' } });
    bin = makeBin(0.75);
    const second = await loadClassifierWithCache('/models/log-cls', { fetchImpl, cacheStorage: caches });
    expect(second.classes[0].bias).toBeCloseTo(0.75);
    expect(weightCalls(calls)).toBe(2);
    const record = await (await caches.stores.get(MODEL_CACHE_NAME)
      .get('/models/log-cls/__fcldocs_model_record__.json')).json();
    expect(record.versionKey).toBe(modelVersionKey(meta));
  });

  it('缓存权重损坏或校验失败时自动重新下载并通过完整性校验', async () => {
    const caches = makeMemoryCaches();
    const meta = makeMeta();
    let bin = makeBin(0.25);
    const { fetchImpl, calls } = makeFetch({ getMeta: () => meta, getBin: () => bin });
    await loadClassifierWithCache('/models/log-cls', { fetchImpl, cacheStorage: caches });
    // 破坏缓存中的权重
    const store = caches.stores.get(MODEL_CACHE_NAME);
    store.set('/models/log-cls/weights.bin', new Response(new Uint8Array([1, 2, 3])));
    bin = makeBin(0.5);
    const loaded = await loadClassifierWithCache('/models/log-cls', { fetchImpl, cacheStorage: caches });
    expect(loaded.classes[0].bias).toBeCloseTo(0.5);
    expect(weightCalls(calls)).toBe(2);
  });

  it('下载失败会抛错交给页面记录并重试；meta 失败时若有完整缓存可离线使用', async () => {
    const caches = makeMemoryCaches();
    const meta = makeMeta();
    const { fetchImpl: okFetch } = makeFetch({ getMeta: () => meta, getBin: () => makeBin(0.25) });
    await loadClassifierWithCache('/models/log-cls', { fetchImpl: okFetch, cacheStorage: caches });

    const failing = makeFetch({ getMeta: () => meta, getBin: () => makeBin(), weightsFails: true });
    // 缓存命中时不会下载；先清缓存权重再模拟下载失败
    const store = caches.stores.get(MODEL_CACHE_NAME);
    store.delete('/models/log-cls/weights.bin');
    await expect(loadClassifierWithCache('/models/log-cls', { fetchImpl: failing.fetchImpl, cacheStorage: caches }))
      .rejects.toThrow('model download failed');

    const offline = makeFetch({ getMeta: () => meta, getBin: () => makeBin(), metaFails: true });
    // 重新写入完整缓存后测试离线回退
    await loadClassifierWithCache('/models/log-cls', { fetchImpl: okFetch, cacheStorage: caches });
    const cachedOffline = await loadClassifierWithCache('/models/log-cls', { fetchImpl: offline.fetchImpl, cacheStorage: caches });
    expect(cachedOffline.classes[0].bias).toBeCloseTo(0.25);
  });

  it('探测到损坏的权重二进制时拒绝并抛完整性错误', async () => {
    const caches = makeMemoryCaches();
    const badBin = new Uint8Array([1, 2, 3, 4]);
    const { fetchImpl } = makeFetch({ getMeta: () => makeMeta(), getBin: () => badBin });
    await expect(loadClassifierWithCache('/models/log-cls', { fetchImpl, cacheStorage: caches }))
      .rejects.toThrow();
  });

  it('clearModelCache 可以清理缓存', async () => {
    const caches = makeMemoryCaches();
    const { fetchImpl } = makeFetch({ getMeta: () => makeMeta(), getBin: () => makeBin() });
    await loadClassifierWithCache('/models/log-cls', { fetchImpl, cacheStorage: caches });
    expect(caches.stores.has(MODEL_CACHE_NAME)).toBe(true);
    await clearModelCache(caches);
    expect(caches.stores.has(MODEL_CACHE_NAME)).toBe(false);
  });

  it('全局预加载与页面同时请求时共享同一个 in-flight Promise', async () => {
    const prevFetch = globalThis.fetch;
    const prevCaches = globalThis.caches;
    const caches = makeMemoryCaches();
    const { fetchImpl, calls } = makeFetch({ getMeta: () => makeMeta(), getBin: () => makeBin() });
    globalThis.fetch = fetchImpl;
    globalThis.caches = caches;
    try {
      const [a, b] = await Promise.all([
        loadClassifierWithCache('/dedupe-root'),
        loadClassifierWithCache('/dedupe-root'),
      ]);
      expect(a).toBe(b);
      expect(metaCalls(calls)).toBe(1);
      expect(weightCalls(calls)).toBe(1);
    } finally {
      globalThis.fetch = prevFetch;
      globalThis.caches = prevCaches;
    }
  });
});
