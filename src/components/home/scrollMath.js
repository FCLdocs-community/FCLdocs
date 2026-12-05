/*
 * 首页滚动相关的纯计算逻辑（与 React / DOM 解耦，便于单元测试）。
 * 说明：这是「第二版·稳定版」首页的进度映射核心。
 */

export const DWELL_START = 0.12;
export const DWELL_SPAN = 0.76;

export const clamp01 = (v) => Math.min(Math.max(v, 0), 1);

// 场景内停留进度（0~1），已扣除入场过渡区
export function getDwellProgress(progress, start, end) {
  const span = end - start || 1;
  const sceneProgress = clamp01((progress - start) / span);
  return clamp01((sceneProgress - DWELL_START) / DWELL_SPAN);
}

// 由全局进度求当前激活场景下标
export function getActiveIndex(progress, scenes) {
  for (let i = 0; i < scenes.length; i += 1) {
    if (progress >= scenes[i].start && progress < scenes[i].end) return i;
  }
  return scenes.length - 1;
}

// 由停留进度求当前条目下标
export function getCurrentItemIndex(dwellProgress, count) {
  if (!count || count <= 1) return 0;
  return Math.min(Math.floor(dwellProgress * count), count - 1);
}
