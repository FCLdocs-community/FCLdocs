/*
 * 首屏加载遮罩（仅根路径 / 首次进入时由页头内联脚本创建）。
 *
 * 审计 L1/L2 修复要点：
 * - 不再覆写 window.history.pushState（与 Docusaurus 路由生命周期冲突、易重复/卡死）。
 * - 统一走 Docusaurus 的 onRouteDidUpdate 生命周期来隐藏/清理遮罩。
 * - 遮罩只在初次加载根路径出现；SPA 内部路由切换不再重新弹出。
 * - 隐藏逻辑幂等，带 transitionend + 兜底定时器双保险。
 */

const OVERLAY_ID = 'fcl-loading-overlay';
const HIDDEN_CLASS = 'fcl-loading-hidden';
const TRANSITION_MS = 350;
const REMOVE_FALLBACK_MS = TRANSITION_MS * 3 + 100; // ~1150ms

let safetyTimer = null;
let cleanedOnce = false;

function removeOverlayNow(overlay) {
  if (!overlay || !overlay.parentNode) return;
  overlay.parentNode.removeChild(overlay);
}

function hideOverlay() {
  const overlay = document.getElementById(OVERLAY_ID);
  if (!overlay) return;
  if (overlay.classList.contains(HIDDEN_CLASS)) return;

  overlay.style.willChange = 'opacity';
  overlay.classList.add(HIDDEN_CLASS);

  let removed = false;
  const cleanup = () => {
    if (removed) return;
    removed = true;
    removeOverlayNow(overlay);
  };

  overlay.addEventListener(
    'transitionend',
    (e) => {
      if (e.propertyName === 'opacity') cleanup();
    },
    { once: true },
  );

  // 兜底：transitionend 未触发时也要移除
  setTimeout(cleanup, REMOVE_FALLBACK_MS);
}

if (typeof window !== 'undefined') {
  const clearSafety = () => {
    if (safetyTimer) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
  };

  if (location.pathname === '/') {
    if (document.readyState === 'complete') {
      hideOverlay();
    } else {
      window.addEventListener('load', hideOverlay, { once: true });
      // 最长等待兜底，避免永远卡在遮罩
      safetyTimer = setTimeout(() => {
        hideOverlay();
        clearSafety();
      }, 12000);
    }
    window.addEventListener('load', clearSafety, { once: true });
  }
}

export function onRouteDidUpdate({ previousLocation, location }) {
  const overlay = document.getElementById(OVERLAY_ID);

  if (location.pathname === '/') {
    // 根路径：等两帧确保内容已绘制，再淡出（仅首次/兜底，幂等）
    if (overlay && !cleanedOnce) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setTimeout(() => {
            hideOverlay();
            cleanedOnce = true;
            if (safetyTimer) {
              clearTimeout(safetyTimer);
              safetyTimer = null;
            }
          }, 50);
        });
      });
    }
  } else if (overlay) {
    // 非根路径：确保遮罩绝对不存在
    removeOverlayNow(overlay);
  }

  // previousLocation 未使用时避免 lint 报错（保留参数以兼容生命周期签名）
  void previousLocation;
}
