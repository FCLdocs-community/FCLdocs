/**
 * 全站后台静默预加载：进入 fcldocs.top 任意页面（含首页）后立即开始，
 * 不再等待空闲时段；模型权重流式限速约 30% 估算带宽，模型完成后再预取诊断引擎
 * （matcher → searchPipeline），避免后台下载挤满前台请求。
 */
import { loadClassifierWithCache } from '../components/errorSearch/model/cache';
import { loadMatcher, loadPipeline } from '../components/errorSearch/engineLoader';

const MODEL_URL = '/models/log-cls';
const RETRY_DELAYS = [3000, 10000, 30000, 60000];

let started = false;
let modelTimer = null;
let engineTimer = null;

function startWithRetry(name, loader, setTimer) {
  let attempt = 0;
  const run = async () => {
    setTimer(null);
    try {
      await loader();
      attempt = 0;
      return true;
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn(`[fcldocs] ${name} 静默预加载失败，等待重试`, e);
      }
      const delay = RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)];
      attempt += 1;
      setTimer(window.setTimeout(run, delay));
      return false;
    }
  };
  return run();
}

export function startDiagnosticsPreload() {
  if (started || typeof window === 'undefined') return;
  started = true;
  startWithRetry('模型', () => loadClassifierWithCache(MODEL_URL), (t) => { modelTimer = t; }).then(() => {
    if (!started) return;
    startWithRetry(
      '诊断引擎',
      async () => {
        await loadMatcher();
        await loadPipeline();
      },
      (t) => { engineTimer = t; },
    );
  });
}

export function stopDiagnosticsPreload() {
  started = false;
  if (typeof window === 'undefined') return;
  if (modelTimer) {
    window.clearTimeout(modelTimer);
    modelTimer = null;
  }
  if (engineTimer) {
    window.clearTimeout(engineTimer);
    engineTimer = null;
  }
}

if (typeof window !== 'undefined') {
  startDiagnosticsPreload();
}
