import { choose, expect, open, openMenu, slider, test } from '../fixtures.ts';

test(
  'everything fits on a small phone, and is large enough for a finger',
  { tag: '@phone' },
  async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await open(page);
    const expectLargeControls = async () => {
      for (const control of await page.locator('button:visible, a:visible').all()) {
        const box = await control.boundingBox();
        const name = await control.textContent();
        expect(box?.height, `${name}`).toBeGreaterThanOrEqual(44);
        expect(box?.width, `${name}`).toBeGreaterThanOrEqual(44);
      }
    };
    await expectLargeControls();
    await choose(page, 'white-xy.dng');
    const width = () => page.evaluate(() => document.documentElement.scrollWidth);
    expect(await width()).toBeLessThanOrEqual(360);
    await expect(page.getByRole('tab')).toHaveText([
      '亮度',
      '顏色',
      '效果',
      '細節',
      '曲線',
      '遮罩',
      '裁切',
    ]);
    for (const name of ['曝光', '色溫', '色調']) {
      await expect(await slider(page, name)).toBeInViewport({ ratio: 1 });
    }
    await page.getByRole('tab', { name: '效果' }).click();
    await expect(page.getByRole('group', { name: '調整項目' }).getByRole('button')).toHaveText([
      /^紋理/,
      /^清晰度/,
      /^去朦朧/,
    ]);
    // The photo gets more than half of the height.
    const stage = await page.locator('#view').boundingBox();
    expect(stage?.height).toBeGreaterThan(320);
    await page.getByRole('tab', { name: '曲線' }).click();
    await expect(page.getByRole('group', { name: '色調曲線' })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: '在照片上拉' })).toBeInViewport({ ratio: 1 });
    expect(await width()).toBeLessThanOrEqual(360);
    await page.getByRole('tab', { name: '顏色' }).click();
    await page.getByRole('button', { name: /^混色/ }).click();
    await page.getByRole('button', { name: '洋紅' }).click();
    await page.getByRole('button', { name: /^明度/ }).click();
    const ruler = page.getByRole('slider', { name: '洋紅 明度' });
    await expect(ruler).toBeInViewport({ ratio: 1 });
    await expect(ruler).toHaveText(/^洋紅 0/);
    await expect(page.getByRole('button', { name: '在照片上拉' })).toBeInViewport({ ratio: 1 });
    for (const name of ['紅', '洋紅']) {
      const dot = page.getByRole('button', { name, exact: true });
      await expect(dot).toBeInViewport({ ratio: 1 });
    }
    expect(await width()).toBeLessThanOrEqual(360);
    await expectLargeControls();
    await page.getByRole('tab', { name: '遮罩' }).click();
    await expect(page.getByRole('button', { name: '線性' })).toBeInViewport({ ratio: 1 });
    await expectLargeControls();
    await page.getByRole('button', { name: '圓形' }).click();
    await expect(page.getByRole('button', { name: '看範圍' })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: '刪除' })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('slider', { name: '柔邊' })).toBeInViewport({ ratio: 1 });
    expect(await width()).toBeLessThanOrEqual(360);
    await expectLargeControls();
    await page.getByRole('button', { name: '加減' }).click();
    await expect(page.getByRole('button', { name: '取消' })).toBeInViewport({ ratio: 1 });
    await expectLargeControls();
    const less = page.getByRole('group', { name: '減去' });
    await less.getByRole('button', { name: '圓形' }).click();
    for (const name of ['關掉', '反轉', '加減', '複製', '刪這塊', '看範圍']) {
      await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    }
    // Scrolled into view, which can leave out a part of a pixel.
    await expect(page.getByRole('button', { name: '減去圓形' })).toBeInViewport({ ratio: 0.98 });
    expect(await width()).toBeLessThanOrEqual(360);
    await expectLargeControls();
    await page.getByRole('button', { name: '回到遮罩清單' }).click();
    await expect(page.getByRole('button', { name: '圓形 1' })).toBeInViewport({ ratio: 1 });
    await expectLargeControls();
    await page.getByRole('tab', { name: '裁切' }).click();
    await expect(page.getByRole('button', { name: '原始' })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: '還原' })).toBeInViewport({ ratio: 1 });
    expect(await width()).toBeLessThanOrEqual(360);
    await expectLargeControls();
    await page.getByRole('tab', { name: '曲線' }).click();
    // The bar has no room for it.
    await expect(page.getByRole('button', { name: '重設' })).toBeHidden();
    await page.getByRole('button', { name: '步驟' }).click();
    await expect(page.getByRole('button', { name: '重設成沒有修圖' })).toBeVisible();
    await expectLargeControls();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: '重設成沒有修圖' })).toBeHidden();
    await openMenu(page);
    await expectLargeControls();
    expect(await width()).toBeLessThanOrEqual(360);
  },
);

test('another tab does not make the photo jump', { tag: '@phone' }, async ({ page }) => {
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

test('the panel has its groups in order, and they can be closed', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const panel = page.getByRole('complementary', { name: '調整' });
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText([
    '亮度',
    '顏色',
    '效果',
    '細節',
    '曲線',
  ]);
  // It only scrolls up and down. Test browsers hide scroll bars. On Windows,
  // one takes 17 pixels.
  const [content, visible] = await panel.evaluate((element) => {
    element.style.borderRight = '17px solid';
    return [element.scrollWidth, element.clientWidth];
  });
  expect(content).toBe(visible);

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
