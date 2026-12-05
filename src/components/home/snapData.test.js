import { describe, it, expect } from 'vitest';
import { buildSnapData, nextSnapIndex } from './snapData';

const SCENES = [
  { type: 'scroll', start: 0, end: 0.4, items: [{}, {}, {}, {}] }, // 4 个板块
  { type: 'link', start: 0.4, end: 0.6 }, // 1 个
  { type: 'scroll', start: 0.6, end: 0.9, items: [{}, {}] }, // 2 个
  { type: 'start', start: 0.9, end: 1 }, // 1 个
];

describe('buildSnapData', () => {
  it('每个条目/非滚动场景各生成一个吸附点', () => {
    const { points } = buildSnapData(SCENES);
    expect(points.length).toBe(4 + 1 + 2 + 1);
  });

  it('吸附点严格递增（保持在各自场景区间内）', () => {
    const { points } = buildSnapData(SCENES);
    for (let i = 1; i < points.length; i += 1) {
      expect(points[i]).toBeGreaterThan(points[i - 1]);
    }
    expect(points[0]).toBeGreaterThanOrEqual(0);
    expect(points[points.length - 1]).toBeLessThanOrEqual(1);
  });

  it('getIndex 能把进度映射回对应板块', () => {
    const { points, getIndex } = buildSnapData(SCENES);
    // 每个吸附点自身应映射回该下标
    points.forEach((p, i) => {
      expect(getIndex(p)).toBe(i);
    });
  });

  it('进度 0 映射到首个板块，进度 1 映射到最后板块', () => {
    const { getIndex } = buildSnapData(SCENES);
    expect(getIndex(0)).toBe(0);
    expect(getIndex(1)).toBe(7); // 共 8 个板块，最大下标 7
  });
});

describe('nextSnapIndex（一次快滑只跨一个板块）', () => {
  it('前进/后退都只移动 1', () => {
    expect(nextSnapIndex(3, 1, 6)).toBe(4);
    expect(nextSnapIndex(3, -1, 6)).toBe(2);
  });

  it('边界不越界', () => {
    expect(nextSnapIndex(0, -1, 6)).toBe(0);
    expect(nextSnapIndex(6, 1, 6)).toBe(6);
  });

  it('始终满足 |next - start| <= 1', () => {
    for (let start = 0; start <= 6; start += 1) {
      for (const dir of [-1, 1]) {
        const next = nextSnapIndex(start, dir, 6);
        expect(Math.abs(next - start)).toBeLessThanOrEqual(1);
      }
    }
  });
});
