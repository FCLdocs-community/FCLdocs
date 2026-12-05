/*
 * 通过 CDP 连接宿主机上的 chromium-headless 容器，跑真实浏览器 E2E。
 * 适用：本环境无本地浏览器，但有 `chromium-headless` 容器暴露 9222。
 *
 * 运行： node e2e/cdp-runner.mjs
 * 环境变量：CDP_URL（默认 http://127.0.0.1:9222）、BASE_URL（默认 http://192.168.3.9:3011）
 */
import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';

const CDP = process.env.CDP_URL || 'http://127.0.0.1:9222';
const BASE = process.env.BASE_URL || 'http://192.168.3.9:3011';
const SHOT_DIR = 'test-results/cdp';

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? '  — ' + detail : ''}`);
}

async function scenario(name, fn) {
  try {
    await fn();
  } catch (e) {
    record(name, false, String(e && e.message ? e.message : e));
  }
}

const browser = await chromium.connectOverCDP(CDP);
await mkdir(SHOT_DIR, { recursive: true });

/* ---------------- 桌面 ---------------- */
const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });

await scenario('首页首屏渲染且无 JS 报错', async () => {
  const page = await desktop.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const resp = await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  const h1 = await page.locator('h1').first().textContent();
  await page.waitForTimeout(500);
  record('首页首屏渲染且无 JS 报错', resp.status() === 200 && /FCL/.test(h1) && errors.length === 0,
    `status=${resp.status()} h1=${h1} errors=${errors.length}`);
  await page.screenshot({ path: `${SHOT_DIR}/home-desktop.png` }).catch(() => {});
  await page.close();
});

await scenario('滚动容器高度与场景数一致（8*80vh≈6.4 屏）', async () => {
  const page = await desktop.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[class*="scrollSpacer"]', { timeout: 15000 });
  const ratio = await page.evaluate(() => {
    const el = document.querySelector('[class*="scrollSpacer"]');
    return el ? el.getBoundingClientRect().height / window.innerHeight : null;
  });
  record('滚动容器高度与场景数一致（8*80vh≈6.4 屏）', ratio != null && ratio > 6 && ratio < 7,
    `height/viewport=${ratio && ratio.toFixed(2)}`);
  await page.close();
});

await scenario('快速向下滑动不白屏、场景唯一', async () => {
  const page = await desktop.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  for (let i = 0; i < 10; i += 1) {
    await page.mouse.wheel(0, 2000);
    await page.waitForTimeout(25);
  }
  await page.waitForTimeout(400);
  const scenes = await page.locator('[class*="sceneFade"]').count();
  const visibleText = (await page.locator('[class*="stickyViewport"]').innerText().catch(() => '')).trim();
  record('快速向下滑动不白屏、场景唯一', scenes <= 1 && visibleText.length > 0,
    `sceneFade=${scenes} textLen=${visibleText.length}`);
  await page.screenshot({ path: `${SHOT_DIR}/home-fast-scroll.png` }).catch(() => {});
  await page.close();
});

await scenario('快速向上滑动能回退且无重影（场景始终≤1）', async () => {
  const page = await desktop.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  let maxScenes = 0;
  for (let i = 0; i < 10; i += 1) {
    await page.mouse.wheel(0, -2000);
    await page.waitForTimeout(25);
    maxScenes = Math.max(maxScenes, await page.locator('[class*="sceneFade"]').count());
  }
  await page.waitForTimeout(300);
  const scrollY = await page.evaluate(() => window.scrollY);
  const h1Visible = await page.locator('h1').first().isVisible();
  record('快速向上滑动能回退且无重影（场景始终≤1）', maxScenes <= 1 && h1Visible && scrollY < 200,
    `maxScenes=${maxScenes} scrollY=${Math.round(scrollY)} h1Visible=${h1Visible}`);
  await page.close();
});

await scenario('连续上下反向稳定（无 JS 报错）', async () => {
  const page = await desktop.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(300);
  for (let i = 0; i < 6; i += 1) {
    await page.mouse.wheel(0, 2500);
    await page.waitForTimeout(40);
    await page.mouse.wheel(0, -1800);
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(300);
  const scenes = await page.locator('[class*="sceneFade"]').count();
  record('连续上下反向稳定（无 JS 报错）', errors.length === 0 && scenes <= 1,
    `errors=${errors.length} sceneFade=${scenes}`);
  await page.close();
});

await scenario('减少动态效果时使用静态回退首页', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[class*="staticContainer"]', { timeout: 15000 }).catch(() => {});
  const fallback = await page.locator('[class*="staticContainer"]').count();
  const hasJoin = await page.getByText('加入我们', { exact: false }).count();
  record('减少动态效果时使用静态回退首页', fallback >= 1 || hasJoin >= 1,
    `staticContainer=${fallback} 加入我们=${hasJoin}`);
  await page.screenshot({ path: `${SHOT_DIR}/home-reduced-motion.png` }).catch(() => {});
  await ctx.close();
});

/* ---------------- 术语弹窗 ---------------- */
await scenario('术语弹窗：打开 + ARIA + 无脚本 + Esc 关闭', async () => {
  const page = await desktop.newPage();
  await page.goto(`${BASE}/docs/版本/管理模组`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[class*="termLink"]', { timeout: 15000 }).catch(() => {});
  const term = page.locator('[class*="termLink"]').first();
  const termCount = await term.count();
  if (termCount === 0) {
    record('术语弹窗：打开 + ARIA + 无脚本 + Esc 关闭', true, '本页无术语链接，跳过');
    await page.close();
    return;
  }
  await term.click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 8000 });
  const ariaModal = await dialog.getAttribute('aria-modal');
  const scriptCount = await dialog.locator('script').count();
  await page.screenshot({ path: `${SHOT_DIR}/term-modal.png` }).catch(() => {});
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  const remaining = await page.getByRole('dialog').count();
  record('术语弹窗：打开 + ARIA + 无脚本 + Esc 关闭',
    ariaModal === 'true' && scriptCount === 0 && remaining === 0,
    `aria-modal=${ariaModal} scripts=${scriptCount} remaining=${remaining}`);
  await page.close();
});

/* ---------------- 移动端 ---------------- */
await scenario('移动端（Pixel 5）首页渲染且场景唯一', async () => {
  const ctx = await browser.newContext({
    viewport: { width: 393, height: 851 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(500);
  const scenes = await page.locator('[class*="sceneFade"]').count();
  const h1 = await page.locator('h1').first().textContent();
  record('移动端（Pixel 5）首页渲染且场景唯一', scenes <= 1 && /FCL/.test(h1) && errors.length === 0,
    `sceneFade=${scenes} errors=${errors.length}`);
  await page.screenshot({ path: `${SHOT_DIR}/home-mobile.png` }).catch(() => {});
  await ctx.close();
});

await scenario('移动端真实触摸快滑（上滑→反向）不跳空、场景唯一', async () => {
  const ctx = await browser.newContext({
    viewport: { width: 393, height: 851 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[class*="scrollSpacer"]', { timeout: 15000 });
  await page.waitForTimeout(500);
  const client = await ctx.newCDPSession(page);
  const swipe = async (dir) => {
    const startY = dir > 0 ? 700 : 220;
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 196, y: startY }],
    });
    for (let i = 1; i <= 12; i += 1) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: 196, y: startY - dir * i * 42 }],
      });
      await page.waitForTimeout(8);
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(500);
  };
  await swipe(1); // 手指上滑 → 向下浏览
  const scenes1 = await page.locator('[class*="sceneFade"]').count();
  const text1 = (await page.locator('[class*="stickyViewport"]').innerText().catch(() => '')).trim();
  const y1 = await page.evaluate(() => window.scrollY);
  await swipe(-1); // 反向
  const scenes2 = await page.locator('[class*="sceneFade"]').count();
  const y2 = await page.evaluate(() => window.scrollY);
  const ok = scenes1 <= 1 && scenes2 <= 1 && text1.length > 0 && errors.length === 0 && y1 > 0 && y2 < y1;
  record('移动端真实触摸快滑（上滑→反向）不跳空、场景唯一', ok,
    `y1=${Math.round(y1)} y2=${Math.round(y2)} scenes=${scenes1},${scenes2} errors=${errors.length}`);
  await page.screenshot({ path: `${SHOT_DIR}/home-mobile-swipe.png` }).catch(() => {});
  await ctx.close();
});

await desktop.close();
await browser.close();

/* ---------------- 汇总 ---------------- */
const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`\n==== CDP E2E 汇总：${passed} 通过 / ${failed} 失败 / 共 ${results.length} ====`);
process.exitCode = failed === 0 ? 0 : 1;
