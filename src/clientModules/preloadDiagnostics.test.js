import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadModel: vi.fn(),
  loadMatcher: vi.fn(),
  loadPipeline: vi.fn(),
}));

vi.mock('../components/errorSearch/model/cache', () => ({
  loadClassifierWithCache: (...args) => mocks.loadModel(...args),
}));
vi.mock('../components/errorSearch/engineLoader', () => ({
  loadMatcher: (...args) => mocks.loadMatcher(...args),
  loadPipeline: (...args) => mocks.loadPipeline(...args),
}));

describe('全站后台静默预加载', () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    mocks.loadModel.mockReset().mockResolvedValue({});
    mocks.loadMatcher.mockReset().mockResolvedValue({});
    mocks.loadPipeline.mockReset().mockResolvedValue({});
    window.history.replaceState({}, '', '/docs/intro');
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    warnSpy.mockClear();
  });

  it('进入任意页面立即预加载模型，模型完成后才按顺序预取诊断引擎', async () => {
    const order = [];
    let resolveModel;
    mocks.loadModel.mockImplementation(() => new Promise((resolve) => {
      order.push('model-start');
      resolveModel = () => { order.push('model-done'); resolve({}); };
    }));
    mocks.loadMatcher.mockImplementation(async () => { order.push('matcher'); return {}; });
    mocks.loadPipeline.mockImplementation(async () => { order.push('pipeline'); return {}; });
    const mod = await import('./preloadDiagnostics.js');
    try {
      expect(mocks.loadModel).toHaveBeenCalledTimes(1);
      expect(mocks.loadModel).toHaveBeenCalledWith('/models/log-cls');
      expect(mocks.loadMatcher).not.toHaveBeenCalled();
      expect(mocks.loadPipeline).not.toHaveBeenCalled();
      resolveModel();
      await vi.advanceTimersByTimeAsync(0);
      expect(order).toEqual(['model-start', 'model-done', 'matcher', 'pipeline']);
      expect(window.location.pathname).toBe('/docs/intro');
    } finally {
      mod.stopDiagnosticsPreload();
    }
  });

  it('首页也会立即触发静默预加载', async () => {
    window.history.replaceState({}, '', '/');
    const mod = await import('./preloadDiagnostics.js');
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.loadModel).toHaveBeenCalledTimes(1);
      expect(mocks.loadMatcher).toHaveBeenCalledTimes(1);
      expect(mocks.loadPipeline).toHaveBeenCalledTimes(1);
    } finally {
      mod.stopDiagnosticsPreload();
    }
  });

  it('预加载失败会按退避间隔自动重试', async () => {
    mocks.loadModel.mockRejectedValueOnce(new Error('network')).mockResolvedValue({});
    const mod = await import('./preloadDiagnostics.js');
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.loadModel).toHaveBeenCalledTimes(1);
      expect(mocks.loadMatcher).toHaveBeenCalledTimes(1);
      expect(mocks.loadPipeline).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3000);
      expect(mocks.loadModel).toHaveBeenCalledTimes(2);
    } finally {
      mod.stopDiagnosticsPreload();
    }
  });
});
