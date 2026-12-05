import { useEffect } from 'react';
import { nextSnapIndex } from './snapData';

/*
 * 实验版（找回）：只在「快滑」时接管，慢拖保持原生滚动。
 *
 * 与第四版（全接管）的区别：
 *  - 慢拖：完全不拦截，走原生滚动 → 能正常向上滑回 Hero 主页、自由滚动，不会被夹住/困住。
 *  - 快滑：判定为快速纵向手势后 preventDefault 接管，位移夹在「起始场景 ↔ 相邻场景」之间，
 *          松手吸附到相邻场景，并进入保持期逐帧钉住目标（压制 compositor 残余惯性）。
 *
 * 说明：这是此前实验阶段的实现，用户反馈"实验期间正常"；本文件为按当时逻辑复原。
 */

export const FLICK_VELOCITY = 0.7; // px/ms：高速阈值
export const FLICK_MIN_DISTANCE = 20; // px
export const SNAP_DURATION_MS = 240;

const nowMs = () =>
  typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();

export function useTouchFlickSnap(spacerRef, sceneSnap) {
  useEffect(() => {
    const el = spacerRef.current;
    if (!el) return undefined;

    // 纵向手势从第一像素起接管（preventDefault + 自驱 scrollTop）→ 浏览器不产生原生惯性（速度天然为 0）。
    //  - 慢滑：1:1 自由连续滚动；
    //  - 快滑：一旦识别，就把位移夹到「起始条目 ± 1」，松手吸附到位并立即停住（不会顺延/惯性）。
    let mode = 'unknown'; // unknown | vertical | horizontal
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let startScroll = 0;
    let startItem = 0;
    let lastY = 0;
    let lastTime = 0;
    let flickTriggered = false;
    let heroStart = false;
    let targetY = 0;
    let animRaf = null;

    const scrollTop = () => window.pageYOffset || document.documentElement.scrollTop || 0;
    const maxScroll = () =>
      Math.max(0, (document.documentElement.scrollHeight || 0) - window.innerHeight);
    const progress = () => {
      const rect = el.getBoundingClientRect();
      const top = rect.top + scrollTop();
      const dist = rect.height - window.innerHeight;
      if (dist <= 0) return 0;
      return Math.min(Math.max((scrollTop() - top) / dist, 0), 1);
    };
    const progressToY = (p) => {
      const rect = el.getBoundingClientRect();
      const top = rect.top + scrollTop();
      const dist = rect.height - window.innerHeight;
      return top + p * dist;
    };

    const cancelAnim = () => {
      if (animRaf) {
        cancelAnimationFrame(animRaf);
        animRaf = null;
      }
    };
    const animateTo = (toY) => {
      cancelAnim();
      const from = scrollTop();
      const target = Math.max(0, Math.min(maxScroll(), toY));
      const dist = target - from;
      if (Math.abs(dist) < 1) {
        window.scrollTo(0, target);
        return;
      }
      const t0 = nowMs();
      const step = (now) => {
        const k = Math.min(1, (now - t0) / SNAP_DURATION_MS);
        const eased = 1 - Math.pow(1 - k, 3);
        window.scrollTo(0, Math.max(0, Math.min(maxScroll(), from + dist * eased)));
        if (k < 1) animRaf = requestAnimationFrame(step);
        else {
          animRaf = null;
          window.scrollTo(0, target); // 终点直接停住（速度 0）
        }
      };
      animRaf = requestAnimationFrame(step);
    };

    const onStart = (e) => {
      if (e.touches.length !== 1) return;
      const inDialog = e.target && e.target.closest && e.target.closest('[role="dialog"]');
      if (inDialog) return;
      const rect = el.getBoundingClientRect();
      const near = rect.top < window.innerHeight * 1.6 && rect.bottom > 0;
      if (!near) return;
      cancelAnim();
      mode = 'unknown';
      flickTriggered = false;
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      lastY = t.clientY;
      startTime = e.timeStamp;
      lastTime = e.timeStamp;
      startScroll = scrollTop();
      startItem = sceneSnap.getIndex(progress());
      heroStart = el.getBoundingClientRect().top > 0.5; // 区块尚未吸顶 → 处于 Hero 区
      targetY = startScroll;
    };

    const onMove = (e) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;

      if (mode === 'unknown') {
        if (Math.abs(dy) < 3 && Math.abs(dx) < 3) return;
        mode = Math.abs(dy) >= Math.abs(dx) ? 'vertical' : 'horizontal';
        if (mode === 'horizontal') return;
      }

      if (mode === 'vertical') {
        e.preventDefault(); // 接管：不产生原生惯性

        // 已触发快滑：锁定本次手势，忽略后续（切换期间不让用户再改变加速度）
        if (flickTriggered) {
          return;
        }

        const now = e.timeStamp;
        // 快滑判据：速度绝对值 |v| 与 0 比较（瞬时或整段平均任一超阈值）
        const dt = Math.max(8, now - lastTime);
        const stepY = lastY - t.clientY;
        const instSpeed = Math.abs(stepY) / dt;
        const avgSpeed = Math.abs(dy) / Math.max(1, now - startTime);
        const dir = dy > 0 ? -1 : 1; // 手指上移 => 前进(+1)
        const max = sceneSnap.points.length - 1;

        const exceeded =
          Math.abs(dy) >= FLICK_MIN_DISTANCE &&
          (avgSpeed >= FLICK_VELOCITY || instSpeed >= FLICK_VELOCITY);

        if (exceeded) {
          const atFirstUp = dir < 0 && startItem === 0;
          const atLastDown = dir > 0 && startItem === max;

          if (atFirstUp) {
            // 第一个场景再往上 → 直接切到 Hero（滚到顶部），与场景切换一致
            flickTriggered = true;
            targetY = 0;
            animateTo(0);
            return;
          }

          if (heroStart && dir > 0) {
            // 从 Hero 往下 → 直接切到第一个大场景的第一个小场景
            flickTriggered = true;
            targetY = progressToY(sceneSnap.points[0]);
            animateTo(targetY);
            return;
          }

          if (!atLastDown) {
            // 先清零加速度/速度状态，再只拉一格，然后锁定
            flickTriggered = true;
            const targetItem = nextSnapIndex(startItem, dir, max);
            targetY =
              targetItem === startItem ? startScroll : progressToY(sceneSnap.points[targetItem]);
            animateTo(targetY);
            return;
          }
          // 末尾向下：允许自由到底
        }

        // 慢滑：不夹取，1:1 自由连续（可进入下个大场景）
        window.scrollTo(0, Math.max(0, Math.min(maxScroll(), startScroll - dy)));
        lastY = t.clientY;
        lastTime = now;
      }
    };

    const finish = () => {
      if (mode !== 'vertical') {
        mode = 'unknown';
        return;
      }
      mode = 'unknown';
      if (flickTriggered) {
        animateTo(targetY); // 快滑到位即停（无惯性顺延）
      }
      flickTriggered = false;
    };

    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', finish, { passive: true });
    window.addEventListener('touchcancel', finish, { passive: true });

    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', finish);
      window.removeEventListener('touchcancel', finish);
      cancelAnim();
    };
  }, [spacerRef, sceneSnap]);
}

/* 滚轮 / 键盘：单次手势最多跨一个场景 */
export function useScrollBlocker(spacerRef, scenes) {
  useEffect(() => {
    const el = spacerRef.current;
    if (!el) return undefined;

    let gestureScene = -1;
    let locked = false;
    let clamping = false;
    let unlockTimer = null;
    let deactivateTimer = null;
    let blockerActive = false;
    const MARGIN = 0.008;

    const getProgress = () => {
      const rect = el.getBoundingClientRect();
      const top = rect.top + (window.pageYOffset || document.documentElement.scrollTop || 0);
      const dist = rect.height - window.innerHeight;
      if (dist <= 0) return 0;
      const st = window.pageYOffset || document.documentElement.scrollTop || 0;
      return Math.min(Math.max((st - top) / dist, 0), 1);
    };
    const getScene = (p) => {
      if (p < 0) return -1;
      if (p >= 1) return scenes.length - 1;
      for (let i = 0; i < scenes.length; i += 1) {
        if (p >= scenes[i].start && p < scenes[i].end) return i;
      }
      return scenes.length - 1;
    };
    const progressToY = (p) => {
      const rect = el.getBoundingClientRect();
      const top = rect.top + (window.pageYOffset || document.documentElement.scrollTop || 0);
      const dist = rect.height - window.innerHeight;
      return top + p * dist;
    };
    const isInSection = () => {
      const rect = el.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < window.innerHeight;
    };
    const scheduleUnlock = () => {
      clearTimeout(unlockTimer);
      unlockTimer = setTimeout(() => {
        locked = false;
        if (isInSection()) gestureScene = getScene(getProgress());
      }, 150);
    };
    const keepAlive = () => {
      blockerActive = true;
      clearTimeout(deactivateTimer);
      deactivateTimer = setTimeout(() => {
        blockerActive = false;
        locked = false;
        gestureScene = -1;
      }, 200);
    };
    const checkAndLock = (dir, p, gs) => {
      if (dir > 0 && gs < scenes.length - 1 && p >= scenes[gs + 1].end - MARGIN) {
        locked = true;
        return true;
      }
      if (dir < 0 && gs > 0 && p <= scenes[gs - 1].start + MARGIN) {
        locked = true;
        return true;
      }
      return false;
    };

    const onWheel = (e) => {
      if (e.deltaY === 0 || !isInSection()) return;
      keepAlive();
      if (locked) {
        e.preventDefault();
        const gs = gestureScene;
        if (gs >= 0) {
          const p = getProgress();
          const dir = e.deltaY > 0 ? 1 : -1;
          const maxP = gs < scenes.length - 1 ? scenes[gs + 1].end - MARGIN : 1;
          const minP = gs > 0 ? scenes[gs - 1].start + MARGIN : 0;
          if (dir > 0 && p > maxP) window.scrollTo(0, progressToY(maxP));
          else if (dir < 0 && p < minP) window.scrollTo(0, progressToY(minP));
        }
        scheduleUnlock();
        return;
      }
      if (gestureScene < 0) gestureScene = getScene(getProgress());
      const gs = gestureScene;
      if (gs < 0) return;
      const dir = e.deltaY > 0 ? 1 : -1;
      if (checkAndLock(dir, getProgress(), gs)) {
        e.preventDefault();
        scheduleUnlock();
      }
    };

    const NAV_KEYS = ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', ' ', 'Spacebar'];
    const onKeyDown = (e) => {
      if (!isInSection() || !NAV_KEYS.includes(e.key)) return;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      keepAlive();
      if (locked) {
        e.preventDefault();
        scheduleUnlock();
        return;
      }
      if (gestureScene < 0) gestureScene = getScene(getProgress());
      const gs = gestureScene;
      if (gs < 0) return;
      const isDown = e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === ' ' || e.key === 'Spacebar';
      if (checkAndLock(isDown ? 1 : -1, getProgress(), gs)) {
        e.preventDefault();
        scheduleUnlock();
      }
    };

    const onScroll = () => {
      if (clamping) return;
      if (!isInSection()) {
        gestureScene = -1;
        locked = false;
        blockerActive = false;
        clearTimeout(unlockTimer);
        clearTimeout(deactivateTimer);
        return;
      }
      if (!blockerActive) return;
      keepAlive();
      if (locked) {
        scheduleUnlock();
        return;
      }
      if (gestureScene < 0) {
        gestureScene = getScene(getProgress());
        return;
      }
      const gs = gestureScene;
      if (gs < 0) return;
      const cs = getScene(getProgress());
      if (cs < 0) return;
      const maxScene = Math.min(gs + 1, scenes.length - 1);
      const minScene = Math.max(gs - 1, 0);
      if (cs > maxScene && gs < scenes.length - 1) {
        clamping = true;
        window.scrollTo(0, progressToY(scenes[maxScene].end - 0.001));
        requestAnimationFrame(() => {
          clamping = false;
        });
      } else if (cs < minScene && gs > 0) {
        clamping = true;
        window.scrollTo(0, progressToY(scenes[minScene].start));
        requestAnimationFrame(() => {
          clamping = false;
        });
      }
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll);
      clearTimeout(unlockTimer);
      clearTimeout(deactivateTimer);
    };
  }, [spacerRef, scenes]);
}
