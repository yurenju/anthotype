import { choose, expect, open, openMenu, slider, test } from '../fixtures.ts';

test('everything fits on a small phone', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'only for phones');
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page);
  await choose(page, 'white-xy.dng');
  const width = () => page.evaluate(() => document.documentElement.scrollWidth);
  expect(await width()).toBeLessThanOrEqual(360);
  for (const name of ['曝光', '色溫', '色調']) {
    await expect(await slider(page, name)).toBeInViewport({ ratio: 1 });
  }
  // The photo gets more than half of the height.
  const stage = await page.locator('#view').boundingBox();
  expect(stage?.height).toBeGreaterThan(320);
  await page.getByRole('tab', { name: '曲線' }).click();
  await expect(page.getByRole('group', { name: '色調曲線' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '在照片上拉' })).toBeInViewport({ ratio: 1 });
  expect(await width()).toBeLessThanOrEqual(360);
  await openMenu(page);
  expect(await width()).toBeLessThanOrEqual(360);
});

test('controls are large enough for a finger', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'only for phones');
  await open(page);
  await choose(page, 'white-xy.dng');
  await page.getByRole('tab', { name: '曲線' }).click();
  await openMenu(page);
  for (const control of await page.locator('button:visible, a:visible').all()) {
    const box = await control.boundingBox();
    const name = await control.textContent();
    expect(box?.height, `${name}`).toBeGreaterThanOrEqual(44);
    expect(box?.width, `${name}`).toBeGreaterThanOrEqual(44);
  }
});

test('groups of the panel can be closed', async ({ page, hasTouch }) => {
  test.skip(hasTouch, 'only for wide screens');
  await open(page);
  const exposure = page.getByRole('slider', { name: '曝光' });
  await page.getByRole('button', { name: '亮度' }).click();
  await expect(exposure).toBeHidden();
  await expect(page.getByRole('slider', { name: '色溫' })).toBeVisible();
  await page.getByRole('button', { name: '亮度' }).click();
  await expect(exposure).toBeVisible();
});

test('the panel only scrolls up and down', async ({ page, hasTouch }) => {
  test.skip(hasTouch, 'only for wide screens');
  await open(page);
  const panel = page.getByRole('complementary', { name: '調整' });
  // Test browsers hide scroll bars. On Windows, one takes 17 pixels.
  await panel.evaluate((element) => {
    element.style.borderRight = '17px solid';
  });
  const [content, visible] = await panel.evaluate((element) => [
    element.scrollWidth,
    element.clientWidth,
  ]);
  expect(content).toBe(visible);
});

test('photo and settings survive a change of the layout', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  await (await slider(page, '曝光')).focus();
  await page.keyboard.press('ArrowRight');
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.getByRole('tab', { name: '亮度' })).toBeVisible();
  await expect(page.getByRole('slider', { name: '曝光' })).toContainText('+0.05');
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(page.getByRole('img', { name: '色階分布圖' })).toBeVisible();
  await expect(page.locator('#view canvas')).toBeInViewport({ ratio: 1 });
});
