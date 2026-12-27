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
  await page.getByRole('tab', { name: '裁切' }).click();
  await expect(page.getByRole('button', { name: '原始' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '還原' })).toBeInViewport({ ratio: 1 });
  expect(await width()).toBeLessThanOrEqual(360);
  await openMenu(page);
  expect(await width()).toBeLessThanOrEqual(360);
});

test('another tab does not make the photo jump', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'only for phones');
  await open(page);
  await choose(page, 'white-xy.dng');
  const heights = await page.evaluate(async () => {
    const seen = new Set<number>();
    const tabs = [...document.querySelectorAll<HTMLElement>('[role=tab]')];
    // From light to color and back, which are equally high.
    for (const tab of [tabs[1], tabs[0]]) {
      tab?.click();
      for (let i = 0; i < 5; i++) {
        await new Promise(requestAnimationFrame);
        seen.add(document.querySelector('#view')?.clientHeight ?? 0);
      }
    }
    return [...seen];
  });
  expect(heights).toHaveLength(1);
});

test('controls are large enough for a finger', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'only for phones');
  await open(page);
  await choose(page, 'white-xy.dng');
  const expectLargeControls = async () => {
    for (const control of await page.locator('button:visible, a:visible').all()) {
      const box = await control.boundingBox();
      const name = await control.textContent();
      expect(box?.height, `${name}`).toBeGreaterThanOrEqual(44);
      expect(box?.width, `${name}`).toBeGreaterThanOrEqual(44);
    }
  };
  await page.getByRole('tab', { name: '裁切' }).click();
  await expectLargeControls();
  await page.getByRole('tab', { name: '曲線' }).click();
  await openMenu(page);
  await expectLargeControls();
});

test('groups of the panel can be closed', async ({ page, hasTouch }) => {
  test.skip(hasTouch, 'only for wide screens');
  await open(page);
  const exposure = page.getByRole('slider', { name: '曝光' });
  const heading = page.getByRole('button', { name: '亮度' });
  await expect(heading).toHaveAttribute('aria-expanded', 'true');
  await expect(heading).toHaveAttribute('title', '收合');
  const arrow = heading.locator('svg');
  await expect(arrow).toHaveClass(/lucide-chevron-up/);
  await heading.click();
  await expect(exposure).toBeHidden();
  await expect(heading).toHaveAttribute('aria-expanded', 'false');
  await expect(heading).toHaveAttribute('title', '展開');
  await expect(arrow).toHaveClass(/lucide-chevron-down/);
  await expect(page.getByRole('slider', { name: '色溫' })).toBeVisible();
  await heading.press('Enter');
  await expect(exposure).toBeVisible();
});

test('effects come after the colors and before the curve', async ({ page, hasTouch }) => {
  await open(page);
  const names = hasTouch
    ? page.getByRole('tab')
    : page.getByRole('complementary', { name: '調整' }).getByRole('heading');
  await expect(names).toHaveText(
    hasTouch ? ['亮度', '顏色', '效果', '曲線', '裁切'] : ['亮度', '顏色', '效果', '曲線'],
  );
  if (hasTouch) await page.getByRole('tab', { name: '效果' }).click();
  const effects = hasTouch
    ? page.getByRole('group', { name: '調整項目' }).getByRole('button')
    : page.getByRole('region', { name: '效果' }).getByRole('slider');
  await expect(effects).toHaveText([/^紋理/, /^清晰度/, /^去朦朧/]);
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
