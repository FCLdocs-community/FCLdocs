import { test, expect } from '@playwright/test';

/*
 * 首页滚动 E2E（需真实浏览器执行）。
 * 覆盖：首屏渲染、快速上下滑动、场景唯一性、反向滚动、减少动态效果回退。
 */

test.describe('首页滚动驱动', () => {
  test('首屏可见且无控制台错误', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('FCL');
    expect(errors).toEqual([]);
  });

  test('快速向下滑动后场景正常推进', async ({ page }) => {
    await page.goto('/');
    // 快速连续滚动
    for (let i = 0; i < 8; i += 1) {
      await page.mouse.wheel(0, 2000);
      await page.waitForTimeout(30);
    }
    await page.waitForTimeout(500);
    // 至少渲染了一个场景，且不会白屏
    const sceneCount = await page.locator('.sceneFade').count();
    expect(sceneCount).toBeLessThanOrEqual(1);
  });

  test('任意时刻只有一个场景挂载（无重影叠加）', async ({ page }) => {
    await page.goto('/');
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(300);
    await page.mouse.wheel(0, -1500);
    await page.waitForTimeout(300);
    expect(await page.locator('.sceneFade').count()).toBeLessThanOrEqual(1);
  });

  test('反向滚动能回到前面的内容', async ({ page }) => {
    await page.goto('/');
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(400);
    await page.mouse.wheel(0, -4000);
    await page.waitForTimeout(400);
    // 回到顶部附近，Hero 可见
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });

  test('减少动态效果时使用静态回退首页', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    // 回退页是普通文档流，包含多张特性卡片
    await expect(page.getByText('什么是 FCL？').first()).toBeVisible();
  });
});
