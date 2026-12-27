import {
  button,
  canvasSize,
  crop,
  frame,
  isPhone,
  names,
  openCrop,
  setCropping,
  settledFrame,
} from '../crop-page.ts';
import { choose, drag, expect, getState, middleOf, open, screenColor, test } from '../fixtures.ts';

test(
  'the crop shows the whole photo, and leaving it only what is left',
  { tag: '@both' },
  async ({ page }) => {
    await openCrop(page);
    const whole = await settledFrame(page);
    expect(whole.width / whole.height).toBeCloseTo(1.5, 2);
    // The photo is exactly as large as its whole frame.
    expect((await canvasSize(page)).width).toBeCloseTo(whole.width, 0);

    await button(page, '1:1').click();
    const square = await settledFrame(page);
    expect(square.width).toBeCloseTo(square.height, 1);
    // The rest of the photo is still there, next to the frame.
    expect((await canvasSize(page)).width).toBeCloseTo(square.height * 1.5, 0);

    await setCropping(page, false);
    // With the next frame.
    await expect.poll(async () => (await getState(page)).size).toEqual({ width: 64, height: 64 });
    const stage = await page.locator('#view').boundingBox();
    const canvas = await canvasSize(page);
    expect(canvas.width).toBeCloseTo(canvas.height, 0);
    const room = Math.min(stage?.width ?? 0, stage?.height ?? 0);
    expect(canvas.width).toBeCloseTo(room - (isPhone(page) ? 0 : 40), 0);

    await setCropping(page, true);
    expect((await settledFrame(page)).width).toBeCloseTo(square.width, 0);
  },
);

test('R goes to the crop and back, and it stays open in the other layout', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const cropping = button(page, '裁切');
  await expect(cropping).toHaveAttribute('aria-pressed', 'false');
  await button(page, '亮度').click();
  await page.keyboard.press('r');
  await expect(cropping).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('img', { name: '色階分布圖' })).toBeVisible();
  await expect(page.getByRole('slider', { name: '曝光' })).toBeHidden();
  // This would reload the page, and is not for the crop.
  await page.evaluate(() =>
    dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true })),
  );
  await expect(cropping).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('r');
  await expect(button(page, '調整')).toHaveAttribute('aria-pressed', 'true');
  // A closed group stays closed.
  await expect(button(page, '亮度')).toHaveAttribute('aria-expanded', 'false');

  await page.keyboard.press('r');
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.getByRole('tab', { name: '裁切' })).toHaveAttribute('aria-selected', 'true');
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(cropping).toHaveAttribute('aria-pressed', 'true');
  // Below 900 pixels, there is less space around it.
  expect((await settledFrame(page, 36)).width).toBeGreaterThan(400);
});

test('ratios, edges and corners change the frame', async ({ page }) => {
  await openCrop(page);
  const ratios = page.getByRole('group', { name: '比例' }).getByRole('button');
  await expect(ratios).toHaveText(['原始', '1:1', '自由', '5:4', '4:3', '3:2', '16:9']);
  await expect(button(page, '原始')).toHaveAttribute('aria-pressed', 'true');
  await button(page, '直橫互換').click();
  await expect(ratios).toHaveText(['原始', '1:1', '自由', '4:5', '3:4', '2:3', '9:16']);
  await button(page, '9:16').click();
  await expect(button(page, '9:16')).toHaveAttribute('aria-pressed', 'true');
  const standing = await settledFrame(page);
  expect(standing.width / standing.height).toBeCloseTo(9 / 16, 2);
  const resetCrop = page.getByRole('complementary').getByRole('button', { name: '還原裁切' });
  await resetCrop.click();
  await expect(resetCrop).toBeDisabled();
  await button(page, '自由').click();
  expect(await names(page)).toEqual(['打開照片', '直橫互換', '比例 9:16', '還原裁切', '比例 自由']);
  const whole = await settledFrame(page);
  const right = { x: whole.right, y: whole.top + whole.height * 0.3 };
  await drag(page, right, -whole.width / 4, 0, true);
  const held = await frame(page);
  expect(held.left).toBeCloseTo(whole.left, 0);
  expect(held.right).toBeCloseTo(whole.right - whole.width / 4, 0);
  expect(held.height).toBeCloseTo(whole.height, 0);
  // Pixels of the photo, not of the screen.
  await expect(page.getByText('72 × 64')).toBeVisible();
  await page.mouse.up();
  await expect(page.getByText('72 × 64')).toBeHidden();
  const after = await settledFrame(page);
  expect(after.width / after.height).toBeCloseTo(72 / 64, 1);
  expect((await names(page)).at(-1)).toBe('調整裁切框');

  const corner = { x: after.left, y: after.top };
  await drag(page, corner, after.width / 2, after.height / 4, true);
  const smaller = await frame(page);
  expect(smaller.right).toBeCloseTo(after.right, 0);
  expect(smaller.bottom).toBeCloseTo(after.bottom, 0);
  expect(smaller.width).toBeCloseTo(after.width / 2, 0);
  expect(smaller.height).toBeCloseTo((after.height * 3) / 4, 0);
  await page.mouse.up();
  const { frame: last } = (await crop(page)) ?? {};
  expect(last?.width).toBeCloseTo(0.375, 2);
  expect(last?.height).toBeCloseTo(0.75, 2);
  expect(last?.x).toBeCloseTo(0.375 + 0.375 / 2, 2);
  // A click before the frame is back in the middle does not stop it there.
  await page.mouse.click(after.left + after.width / 2, after.top - 24);
  await settledFrame(page);
});

test('places on the photo match its crop', async ({ page }) => {
  await openCrop(page);
  await page.evaluate(() => {
    const { getState, setParams } = window.__anthotype;
    // Four patches of gray in the last row, from 200 to 85.
    const row = { x: 0.5, y: 0.875, width: 4 / 6, height: 0.25 };
    setParams({ ...getState().params, crop: { ratio: 'free', frame: row, chosen: row } });
  });
  const expectRow = async (box: { left: number; top: number; width: number; height: number }) => {
    for (const [i, gray] of [200, 160, 122, 85].entries()) {
      const at = { x: box.left + (box.width * (i + 0.5)) / 4, y: box.top + box.height * 0.6 };
      await expect
        .poll(async () => Math.abs((await screenColor(page, at)) - gray), { message: `${gray}` })
        .toBeLessThanOrEqual(1);
    }
  };
  // Away from the grid lines at each third.
  await expectRow(await settledFrame(page));
  await setCropping(page, false);
  await expect.poll(async () => (await getState(page)).size).toEqual({ width: 64, height: 16 });
  const { x, y, width, height } = await canvasSize(page);
  await expectRow({ left: x, top: y, width, height });
});

test('the ruler, its keys and a line turn the photo', async ({ page }) => {
  await openCrop(page);
  const angle = async () => (await crop(page))?.angle ?? 0;
  const ruler = page.getByRole('slider', { name: '角度' });
  /** How many lines are over the frame. */
  const lines = () =>
    page
      .locator('#crop-frame path')
      .nth(1)
      .evaluate((grid) => (grid.getAttribute('d') ?? '').split('M').length - 1);
  expect(await lines()).toBe(4);
  await drag(page, await middleOf(ruler), 40, 0, true);
  // More lines to compare with, for as long as it is held.
  expect(await lines()).toBe(16);
  await page.mouse.up();
  expect(await lines()).toBe(4);
  expect(await angle()).not.toBe(0);
  // The engine refuses a frame with an empty corner.
  expect((await getState(page)).error).toBeNull();
  await ruler.dblclick();
  expect(await crop(page)).toBeNull();
  await ruler.press('Shift+ArrowRight');
  expect(await angle()).toBe(1);
  await ruler.press('Home');
  expect(await angle()).toBe(-45);
  await expect.poll(async () => (await getState(page)).error).toBeNull();
  // Leaving in the middle of a drag makes a step.
  await ruler.dblclick();
  const steps = (await names(page)).length;
  await drag(page, await middleOf(ruler), 40, 0, true);
  await page.keyboard.press('r');
  await expect(page.locator('#crop-frame')).toBeHidden();
  await page.mouse.up();
  expect(await names(page)).toHaveLength(steps + 1);
  await button(page, '復原').click();
  expect(await crop(page)).toBeNull();
  // Undo does not go to another page.
  await expect(page.locator('#crop-frame')).toBeHidden();
  await page.keyboard.press('r');

  const level = page.getByRole('button', { name: '畫線拉平' });
  const { left, top, width, height } = await settledFrame(page);
  const middle = { x: left + width / 2, y: top + height / 2 };
  await level.click();
  await level.click();
  await expect(level).toHaveAttribute('aria-pressed', 'false');
  await level.click();
  await expect(level).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('沿著地平線或牆邊畫一條線')).toBeVisible();
  await drag(page, middle, 100, 10, true);
  await expect(page.locator('#crop-frame path')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await expect(level).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#crop-frame path')).toHaveCount(3);
  await page.mouse.up();
  expect(await angle()).toBe(0);

  await level.click();
  // Down to the right by 5.7 degrees, so the photo turns back by as much.
  await drag(page, middle, 100, 10);
  expect(await angle()).toBe(-5.7);
  await expect(level).toHaveAttribute('aria-pressed', 'false');
});

test('turns and flips keep what is in the frame', async ({ page }) => {
  await openCrop(page);
  await page.evaluate(() => {
    const { getState, setParams } = window.__anthotype;
    // Around a corner of four patches, off the middle of the photo.
    const part = { x: 0.35, y: 0.55, width: 0.25, height: 0.375 };
    const crop = { ratio: 'free' as const, angle: 10, frame: part, chosen: part };
    setParams({ ...getState().params, crop });
  });
  const places: [number, number][] = [
    [0.15, 0.15],
    [0.85, 0.15],
    [0.15, 0.85],
    [0.85, 0.85],
  ];
  const colors = async (move: (x: number, y: number) => readonly [number, number]) => {
    const { left, top, width, height } = await settledFrame(page);
    const found: number[] = [];
    for (const place of places) {
      const [x, y] = move(...place);
      found.push(await screenColor(page, { x: left + x * width, y: top + y * height }));
    }
    return found;
  };
  const before = await colors((x, y) => [x, y]);
  // Else this would not notice a wrong direction.
  expect(new Set(before.map((color) => Math.round(color / 8))).size).toBeGreaterThanOrEqual(3);
  const expectSame = async (move: Parameters<typeof colors>[0]) =>
    // The canvas is drawn with the next frame.
    expect
      .poll(async () => {
        const after = await colors(move);
        return Math.max(...after.map((color, i) => Math.abs(color - (before[i] ?? 0))));
      })
      .toBeLessThanOrEqual(1);

  await button(page, '右轉').click();
  await expectSame((x, y) => [1 - y, x]);
  await button(page, '翻轉').click();
  await expectSame((x, y) => [y, x]);
  await button(page, '左轉').click();
  await expectSame((x, y) => [x, 1 - y]);
  expect((await names(page)).slice(-3)).toEqual(['向右轉 90°', '左右翻轉', '向左轉 90°']);
  expect((await getState(page)).error).toBeNull();

  // All of this belongs to the crop.
  await button(page, '還原裁切').click();
  expect(await crop(page)).toBeNull();
  expect((await names(page)).at(-1)).toBe('還原裁切');
});
