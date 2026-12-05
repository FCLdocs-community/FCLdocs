/*
 * 首页「小板块（条目）」吸附点计算（恢复自 Git 历史，并抽离便于测试）。
 *
 * 原设计：每个 scroll 场景的每个 item 都是一个「小板块」，链接/彩蛋/开始场景各算一个。
 * 每个板块对应一个全局滚动进度吸附点 points[]。
 * getIndex(progress) 返回当前显示板块在整条序列中的下标。
 *
 * 这套数据是「一次快滑只跨一个板块」的基础：手势开始时记下 startIndex，
 * 快滑时目标只能是 startIndex ± 1。
 */

const clamp01 = (v) => Math.min(Math.max(v, 0), 1);

// 停留窗口：进场 12% 用来过渡，随后 76% 映射到条目切换（与原实现一致）
export const DWELL_START = 0.12;
export const DWELL_SPAN = 0.76;

export function buildSnapData(scenes) {
  const points = [];
  const offsets = [];

  scenes.forEach((scene) => {
    offsets.push(points.length);
    const span = scene.end - scene.start;
    const count = scene.type === 'scroll' ? scene.items.length : 1;

    if (scene.type === 'scroll') {
      for (let i = 0; i < count; i += 1) {
        const dwell = (i + 0.5) / count;
        const sceneProgress = DWELL_START + dwell * DWELL_SPAN;
        points.push(scene.start + sceneProgress * span);
      }
    } else {
      points.push(scene.start + span * 0.5);
    }
  });

  const getIndex = (progress) => {
    for (let s = 0; s < scenes.length; s += 1) {
      const scene = scenes[s];
      const isLast = s === scenes.length - 1;
      if (progress < scene.end || isLast) {
        const offset = offsets[s];
        if (scene.type === 'scroll') {
          const n = scene.items.length;
          const sceneProgress = clamp01((progress - scene.start) / (scene.end - scene.start));
          const dwell = clamp01((sceneProgress - DWELL_START) / DWELL_SPAN);
          return offset + Math.min(Math.floor(dwell * n), n - 1);
        }
        return offset;
      }
    }
    return points.length - 1;
  };

  return { points, getIndex };
}

// 由「起始板块 + 方向」求目标板块下标，严格限制最多 ±1（边界不越界）
export function nextSnapIndex(startIndex, dir, maxIndex) {
  return Math.max(0, Math.min(maxIndex, startIndex + dir));
}
