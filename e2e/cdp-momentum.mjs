/*
 * 「一次快滑只跨一个板块」专项测试（真实 Chromium，CDP dispatchTouchEvent 驱动）。
 *
 * 由于加速后的实现会在区块内接管纵向滚动（preventDefault + 手动 scrollTop），
 * 用手指位移序列真实驱动，验证：
 *  - 快速下滑：最多前进一个板块
 *  - 快速上滑：最多后退一个板块
 *  - 连续反向：每步最多一个板块、不抖动
 *  - 慢速拖动：连续自由滚动（不强制翻页）
 *  - 超长快甩：最终仍最多一个板块
 *
 * 运行：node e2e/cdp-momentum.mjs
 */
import { chromium } from 'playwright-core';

const CDP = process.env.CDP_URL || 'http://127.0.0.1:9222';
const BASE = process.env.BASE_URL || 'http://192.168.3.9:3011';

const SCENES_META = [
  { type: 'scroll', start: 0.0, end: 0.14, items: 2 },
  { type: 'scroll', start: 0.14, end: 0.36, items: 4 },
  { type: 'scroll', start: 0.36, end: 0.47, items: 1 },
  { type: 'scroll', start: 0.47, end: 0.62, items: 3 },
  { type: 'link', start: 0.62, end: 0.73 },
  { type: 'link', start: 0.73, end: 0.83 },
  { type: 'easter', start: 0.83, end: 0.92 },
  { type: 'start', start: 0.92, end: 1.0 },
];

const clamp01 = (v) => Math.min(Math.max(v, 0), 1);
// 条目级吸附点（与 snapData.buildSnapData 一致）
const POINTS = [];
const ITEM_OFFSET = [];
SCENES_META.forEach((s) => {
  ITEM_OFFSET.push(POINTS.length);
  const span = s.end - s.start;
  if (s.type === 'scroll') {
    for (let i = 0; i < s.items; i += 1) POINTS.push(s.start + (0.12 + ((i + 0.5) / s.items) * 0.76) * span);
  } else POINTS.push(s.start + span * 0.5);
});
function indexOf(progress) {
  for (let s = 0; s < SCENES_META.length; s += 1) {
    const sc = SCENES_META[s];
    if (progress < sc.end || s === SCENES_META.length - 1) {
      if (sc.type === 'scroll') {
        const sp = clamp01((progress - sc.start) / (sc.end - sc.start));
        const dwell = clamp01((sp - 0.12) / 0.76);
        return ITEM_OFFSET[s] + Math.min(Math.floor(dwell * sc.items), sc.items - 1);
      }
      return ITEM_OFFSET[s];
    }
  }
  return POINTS.length - 1;
}

const browser = await chromium.connectOverCDP(CDP);
const ctx = await browser.newContext({ viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const page = await ctx.newPage();
await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[class*="scrollDrivenContainer"] > div', { timeout: 15000 });
await page.waitForTimeout(600);
const client = await ctx.newCDPSession(page);

const progress = () =>
  page.evaluate(() => {
    const el = document.querySelector('[class*="scrollDrivenContainer"]')?.firstElementChild;
    const rect = el.getBoundingClientRect();
    const top = rect.top + window.pageYOffset;
    const dist = rect.height - window.innerHeight;
    return dist > 0 ? Math.min(Math.max((window.pageYOffset - top) / dist, 0), 1) : 0;
  });
const scrollY = () => page.evaluate(() => window.scrollY);
const scrollToProgress = (p) =>
  page.evaluate((pp) => {
    const el = document.querySelector('[class*="scrollDrivenContainer"]')?.firstElementChild;
    const rect = el.getBoundingClientRect();
    const top = rect.top + window.pageYOffset;
    const dist = rect.height - window.innerHeight;
    window.scrollTo(0, top + pp * dist);
  }, p);

async function swipe(fromY, toY, steps, delayMs) {
  const trail = [];
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 196, y: fromY }] });
  for (let i = 1; i <= steps; i += 1) {
    const y = fromY + ((toY - fromY) * i) / steps;
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 196, y }] });
    if (delayMs) await page.waitForTimeout(delayMs);
    trail.push(Math.round(await scrollY()));
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(700); // 等待吸附动画完成
  return trail;
}

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '✅' : '❌'} ${name} — ${detail}`);
};

// 1) 快速下滑（手指上移 → 前进）
await scrollToProgress(0.03);
await page.waitForTimeout(300);
let before = indexOf(await progress());
let trail = await swipe(700, 480, 12, 12);
let after = indexOf(await progress());
record('快速向下滑动：最多前进一个板块', after - before <= 1 && after >= before, `board ${before}→${after}`);

// 单调性（无来回抖动），允许吸附时的同向位移
const monoDown = trail.every((v, i) => i === 0 || v >= trail[i - 1] - 24); // 允许吸附时的微小校正
record('快速向下滑动过程无来回抖动', monoDown, `trail ${trail.slice(0, 4).join(',')}…${trail.slice(-3).join(',')}`);

// 2) 连续快速下滑
before = after;
await swipe(700, 480, 12, 12);
after = indexOf(await progress());
record('连续快速向下：每次最多 +1', after - before <= 1, `board ${before}→${after}`);

// 3) 快速上滑（手指下移 → 后退）
await scrollToProgress(0.5);
await page.waitForTimeout(300);
before = indexOf(await progress());
trail = await swipe(480, 700, 12, 12);
after = indexOf(await progress());
record('快速向上滑动：最多后退一个板块', before - after <= 1 && after <= before, `board ${before}→${after}`);

// 4) 连续反向
await scrollToProgress(0.25);
await page.waitForTimeout(300);
let prev = indexOf(await progress());
const seq = [];
let okRev = true;
for (const up of [true, false, true, false, true]) {
  await (up ? swipe(700, 480, 12, 12) : swipe(480, 700, 12, 12));
  const cur = indexOf(await progress());
  seq.push(`${prev}->${cur}`);
  if (Math.abs(cur - prev) > 1) okRev = false;
  prev = cur;
}
record('连续反向滑动：每步最多跨一个板块', okRev, seq.join(' '));

// 5) 慢速拖动：连续自由，不强制翻页（最终位移≈手指位移）
await scrollToProgress(0.2);
await page.waitForTimeout(400);
const beforeY = await scrollY();
const beforeIdx = indexOf(await progress());
await swipe(700, 500, 16, 28); // 200px，慢
const afterY = await scrollY();
const afterIdx = indexOf(await progress());
const moved = Math.abs(afterY - beforeY);
record(
  '慢速拖动：连续自由滚动（未强制翻页吸附）',
  moved > 120 && moved < 320, // 200px 手指位移，未吸附到板块中心
  `scrollY ${beforeY}→${afterY} (Δ${Math.round(moved)}) board ${beforeIdx}→${afterIdx}`
);

// 6) 超长快甩：最终仍最多一个板块
await scrollToProgress(0.1);
await page.waitForTimeout(300);
before = indexOf(await progress());
await swipe(760, 360, 14, 10); // 400px 强甩
after = indexOf(await progress());
record('超长快甩：最终仍最多前进一个板块', after - before <= 1, `board ${before}→${after}`);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n==== 专项汇总：${results.length - failed} 通过 / ${failed} 失败 ====`);
await ctx.close();
await browser.close();
process.exitCode = failed === 0 ? 0 : 1;
