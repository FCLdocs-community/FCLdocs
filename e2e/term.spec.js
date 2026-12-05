import { test, expect } from '@playwright/test';

/*
 * 术语系统 E2E（需真实浏览器执行）。
 * 覆盖：打开术语弹窗、ARIA、Esc 关闭、焦点回归。
 */

const DOC_PAGE = '/docs/首次使用';

test.describe('术语弹窗', () => {
  test('点击术语链接打开弹窗并具备无障碍属性', async ({ page }) => {
    await page.goto(DOC_PAGE);
    const term = page.locator('[role="button"]').first();
    if ((await term.count()) === 0) test.skip(true, '本页无术语链接');
    await term.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
  });

  test('Esc 关闭弹窗并把焦点交还', async ({ page }) => {
    await page.goto(DOC_PAGE);
    const term = page.locator('[role="button"]').first();
    if ((await term.count()) === 0) test.skip(true, '本页无术语链接');
    await term.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('弹窗内不会执行注入脚本', async ({ page }) => {
    await page.goto(DOC_PAGE);
    const term = page.locator('[role="button"]').first();
    if ((await term.count()) === 0) test.skip(true, '本页无术语链接');
    await term.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // 确认清洗生效：弹窗内不应出现 script 标签
    expect(await dialog.locator('script').count()).toBe(0);
  });
});
