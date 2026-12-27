import type { Page } from '@playwright/test';
import { defaultParams } from '../../src/params.ts';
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
import {
  choose,
  drag,
  expect,
  getState,
  middleOf,
  open,
  params,
  screenColor,
  slider,
  test,
  waitUntilIdle,
} from '../fixtures.ts';

test('the crop shows the whole photo, and leaving it only what is left', async ({ page }) => {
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
});

test('R goes to the crop and back on a wide screen', async ({ page, hasTouch }) => {
  test.skip(hasTouch, 'only for wide screens');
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
});

test('the crop stays open in the other layout', async ({ page }) => {
  await openCrop(page);
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.getByRole('tab', { name: '裁切' })).toHaveAttribute('aria-selected', 'true');
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(button(page, '裁切')).toHaveAttribute('aria-pressed', 'true');
  // Below 900 pixels, there is less space around it.
  expect((await settledFrame(page, 36)).width).toBeGreaterThan(400);
});

test('without a photo, nothing can be cropped', async ({ page }) => {
  await open(page);
  if (isPhone(page)) await page.getByRole('tab', { name: '裁切' }).click();
  else await button(page, '裁切').click();
  for (const name of ['1:1', '自由', isPhone(page) ? '直橫' : '直橫互換']) {
    await expect(button(page, name)).toBeDisabled();
  }
  await expect(page.locator('#crop-frame')).toBeHidden();
});

test('every ratio, lying and standing', async ({ page }) => {
  await openCrop(page);
  const ratios = page.getByRole('group', { name: '比例' }).getByRole('button');
  await expect(ratios).toHaveText(['原始', '1:1', '自由', '5:4', '4:3', '3:2', '16:9']);
  await expect(button(page, '原始')).toHaveAttribute('aria-pressed', 'true');
  for (const [name, ratio] of [
    ['1:1', 1],
    ['5:4', 5 / 4],
    ['4:3', 4 / 3],
    ['16:9', 16 / 9],
    ['3:2', 3 / 2],
  ] as const) {
    await button(page, name).click();
    await expect(button(page, name)).toHaveAttribute('aria-pressed', 'true');
    const { width, height } = await settledFrame(page);
    expect(width / height).toBeCloseTo(ratio, 2);
  }
  await button(page, isPhone(page) ? '直橫' : '直橫互換').click();
  await expect(ratios).toHaveText(['原始', '1:1', '自由', '4:5', '3:4', '2:3', '9:16']);
  const standing = await settledFrame(page);
  expect(standing.height / standing.width).toBeCloseTo(3 / 2, 2);
  await button(page, '9:16').click();
  const before = await crop(page);
  await button(page, '自由').click();
  expect((await crop(page))?.frame).toEqual(before?.frame);
  expect(await names(page)).toEqual([
    '打開照片',
    '比例 1:1',
    '比例 5:4',
    '比例 4:3',
    '比例 16:9',
    '比例 3:2',
    '直橫互換',
    '比例 9:16',
    '比例 自由',
  ]);
});

test('edges and corners change the frame, and the opposite side stays', async ({ page }) => {
  await openCrop(page);
  await button(page, '自由').click();
  const whole = await settledFrame(page);
  const right = { x: whole.right, y: whole.top + whole.height * 0.3 };
  await drag(page, right, -whole.width / 4, 0, true);
  const held = await frame(page);
  expect(held.left).toBeCloseTo(whole.left, 0);
  expect(held.right).toBeCloseTo(whole.right - whole.width / 4, 0);
  expect(held.height).toBeCloseTo(whole.height, 0);
  // Pixels of the photo, not of the screen.
  await expect(page.getByText('72 × 64')).toBeVisible();
  expect(await names(page)).toHaveLength(2);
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
  expect(last?.x).toBeCloseTo(0.75 - 0.375 / 2, 2);
});

test('a locked ratio also holds for an edge', async ({ page }) => {
  await openCrop(page);
  const whole = await settledFrame(page);
  await drag(page, { x: whole.left + whole.width * 0.4, y: whole.bottom }, 0, -whole.height / 2);
  const { frame: half } = (await crop(page)) ?? {};
  expect(half?.height).toBeCloseTo(0.5, 2);
  expect(half?.width).toBeCloseTo(0.5, 2);
  expect(half?.x).toBeCloseTo(0.5, 2);
});

test('pulling a small frame outwards shows more, up to the whole photo', async ({ page }) => {
  await openCrop(page);
  await page.evaluate(() => {
    const { getState, setParams } = window.__anthotype;
    const small = { x: 0.5, y: 0.5, width: 0.25, height: 0.25 };
    setParams({ ...getState().params, crop: { frame: small, chosen: small } });
  });
  const start = await settledFrame(page);
  const before = await canvasSize(page);
  await drag(page, { x: start.right, y: start.bottom }, 25, 25, true);
  // Nothing moves over the padding, and the photo gets smaller instead.
  const held = await frame(page);
  expect(held.right).toBeCloseTo(start.right, 0);
  await expect.poll(async () => (await canvasSize(page)).width).toBeLessThan(before.width / 2);
  expect((await frame(page)).left).toBeCloseTo(start.left, 0);
  // From the center, there is half of the photo in this direction, and the
  // eighth that was on the other side.
  await expect.poll(async () => (await crop(page))?.frame.width).toBeCloseTo(0.625, 2);
  // Only let go at the end of the photo. What is missing here would also be
  // missing from the whole photo below.
  const right = async () => {
    const { x, width } = (await crop(page))?.frame ?? { x: 0, width: 0 };
    return x + width / 2;
  };
  await expect.poll(right).toBeGreaterThan(1 - 5e-7);
  await page.mouse.up();
  const next = await settledFrame(page);
  await drag(page, { x: next.left, y: next.top }, -25, -25, true);
  await expect.poll(async () => (await crop(page))?.frame.width ?? 1).toBeCloseTo(1, 6);
  await page.mouse.up();
  expect((await names(page)).slice(2)).toEqual(['調整裁切框', '調整裁切框']);
  // This is no crop at all.
  expect(await crop(page)).toBeNull();
});

test('the photo moves below the frame', async ({ page }) => {
  await openCrop(page);
  await button(page, '1:1').click();
  const square = await settledFrame(page);
  const middle = { x: square.left + square.width / 2, y: square.top + square.height / 2 };
  const before = await canvasSize(page);
  await drag(page, middle, 30, 40);
  // There is nothing above or below, so it only moves to the side.
  const after = await canvasSize(page);
  expect(after.x).toBeCloseTo(before.x + 30, 0);
  expect(after.y).toBeCloseTo(before.y, 0);
  expect(await settledFrame(page)).toEqual(square);
  await drag(page, middle, 2000);
  expect((await canvasSize(page)).x).toBeCloseTo(square.left, 0);
  expect((await names(page)).slice(2)).toEqual(['移動裁切', '移動裁切']);
  // A press without a move is no step.
  await page.mouse.click(middle.x, middle.y);
  expect(await names(page)).toHaveLength(4);
});

test('turning the wheel is one step', async ({ page, hasTouch }) => {
  test.skip(hasTouch, 'phones have no wheel');
  await openCrop(page);
  const whole = await settledFrame(page);
  await page.mouse.move(whole.left + whole.width / 2, whole.top + whole.height / 2);
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -200);
  // e^(-600 * 0.0008)
  await expect.poll(async () => (await crop(page))?.frame.width).toBeCloseTo(0.619, 2);
  await expect.poll(() => names(page)).toEqual(['打開照片', '調整裁切框']);
  // Undo does not have to wait until the step is made. Both at once, as the
  // step would be made after a moment.
  await page.evaluate(() => {
    const options = { bubbles: true, cancelable: true };
    document
      .querySelector('#view')
      ?.dispatchEvent(new WheelEvent('wheel', { deltaY: 2000, ...options }));
    if (window.__anthotype.getState().params.crop) throw new Error('not the whole photo');
    dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, ...options }));
  });
  expect((await crop(page))?.frame.width).toBeCloseTo(0.619, 2);
  expect(await names(page)).toHaveLength(3);
});

test('two fingers zoom around the middle of the frame', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'needs a touch screen');
  await openCrop(page);
  const whole = await settledFrame(page);
  const middle = { x: whole.left + whole.width / 2, y: whole.top + whole.height / 2 };
  const session = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', distance?: number) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: distance
        ? [-1, 1].map((side, id) => ({ id, x: middle.x + (side * distance) / 2, y: middle.y }))
        : [],
    });
  await touch('touchStart', 80);
  for (const distance of [100, 130, 160]) await touch('touchMove', distance);
  await touch('touchEnd');
  const { frame: half } = (await crop(page)) ?? {};
  expect(half?.width).toBeCloseTo(0.5, 1);
  expect(half?.x).toBeCloseTo(0.5, 3);
  expect(await names(page)).toEqual(['打開照片', '調整裁切框']);
});

test('undo, reset and compare', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  await (await slider(page, '曝光')).focus();
  await page.keyboard.press('Shift+ArrowRight');
  await setCropping(page, true);
  const resetCrop = button(page, isPhone(page) ? '還原' : '還原裁切');
  await expect(resetCrop).toBeDisabled();
  await button(page, '1:1').click();
  const square = await crop(page);

  await resetCrop.click();
  expect(await params(page)).toEqual({ ...defaultParams(), exposure: 0.5 });
  expect((await names(page)).at(-1)).toBe('還原裁切');
  await button(page, '復原').click();
  expect(await crop(page)).toEqual(square);
  // Neither undo nor redo goes to another page.
  await setCropping(page, false);
  await button(page, '復原').click();
  expect(await crop(page)).toBeNull();
  await expect(page.locator('#crop-frame')).toBeHidden();
  await button(page, '重做').click();
  await expect(page.locator('#crop-frame')).toBeHidden();
  await expect.poll(async () => (await getState(page)).size).toEqual({ width: 64, height: 64 });

  // Gray 160 in the third column and last row, half a stop brighter: 187.
  const canvas = await canvasSize(page);
  const patch = { x: canvas.x + canvas.width * (24 / 64), y: canvas.y + canvas.height * (54 / 64) };
  const expectGray = (value: number) =>
    expect
      .poll(async () => Math.abs((await screenColor(page, patch)) - value))
      .toBeLessThanOrEqual(1);
  await expectGray(187);
  const at = await middleOf(button(page, '比較'));
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await expectGray(160);
  expect(await canvasSize(page)).toEqual(canvas);
  await page.mouse.up();

  await page.getByRole('banner').getByRole('button', { name: '重設' }).click();
  expect(await params(page)).toEqual(defaultParams());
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

test('a crop survives a lost device', async ({ page }) => {
  await openCrop(page);
  await button(page, '1:1').click();
  const before = await getState(page);
  await page.evaluate(() => window.__anthotype.simulateDeviceLoss());
  await page.waitForFunction(() => window.__anthotype.getState().deviceLosses === 1);
  await waitUntilIdle(page);
  const after = await getState(page);
  expect([after.params, after.history]).toEqual([before.params, before.history]);
  await settledFrame(page);
  await setCropping(page, false);
  await expect.poll(async () => (await getState(page)).size).toEqual({ width: 64, height: 64 });
});

test('dragging the frame does not draw the photo again', async ({ page }) => {
  await openCrop(page);
  const whole = await settledFrame(page);
  const draws = () => page.evaluate(() => window.__anthotype.getDraws());
  // Opening the crop draws the whole photo, which is done after the first drag.
  await drag(page, { x: whole.left, y: whole.top }, 60, 60);
  const part = await settledFrame(page);
  const before = await draws();
  await drag(page, { x: part.left, y: part.top }, 60, 60);
  await settledFrame(page);
  expect(await draws()).toBe(before);
});

/** Leaves the page of the crop in the middle of a drag. */
async function leaveWhileDragging(page: Page): Promise<void> {
  // A second finger can do this on a phone, and the key R on a wide screen.
  if (isPhone(page)) await page.getByRole('tab', { name: '亮度' }).dispatchEvent('click');
  else await page.keyboard.press('r');
  await expect(page.locator('#crop-frame')).toBeHidden();
}

test('leaving in the middle of a drag makes a step, and nothing changes after', async ({
  page,
}) => {
  await openCrop(page);
  await page.evaluate(() => {
    const { getState, setParams } = window.__anthotype;
    const small = { x: 0.5, y: 0.5, width: 0.1, height: 0.1 };
    setParams({ ...getState().params, crop: { frame: small, chosen: small } });
  });
  const start = await settledFrame(page);
  // Held outside, where it goes on by itself.
  await drag(page, { x: start.right, y: start.bottom }, 25, 25, true);
  await leaveWhileDragging(page);
  const left = await crop(page);
  expect(left?.frame.width).toBeGreaterThan(0.1);
  await page.mouse.move(start.left, start.top, { steps: 5 });
  await page.mouse.up();
  expect(await crop(page)).toEqual(left);
  expect(await names(page)).toEqual(['打開照片', '設定參數', '調整裁切框']);
  await button(page, '復原').click();
  expect((await crop(page))?.frame.width).toBe(0.1);
});

test('leaving while the angle is dragged makes a step', async ({ page }) => {
  await openCrop(page);
  await drag(page, await middleOf(page.getByRole('slider', { name: '角度' })), 30, 0, true);
  await leaveWhileDragging(page);
  await page.mouse.up();
  expect(await names(page)).toEqual(['打開照片', expect.stringMatching(/^角度 /)]);
  await button(page, '復原').click();
  expect(await crop(page)).toBeNull();
});

test('losing the device in the middle of a drag keeps the crop and the steps', async ({ page }) => {
  await openCrop(page);
  const whole = await settledFrame(page);
  await drag(page, { x: whole.left, y: whole.top }, 60, 40, true);
  await page.evaluate(() => window.__anthotype.simulateDeviceLoss());
  await page.waitForFunction(() => {
    const { busy, deviceLosses } = window.__anthotype.getState();
    return deviceLosses === 1 && !busy;
  });
  await page.mouse.up();
  const kept = await crop(page);
  expect(kept?.frame.width).toBeLessThan(1);
  expect(await names(page)).toEqual(['打開照片', '調整裁切框']);
  await settledFrame(page);
  expect(await crop(page)).toEqual(kept);
});

test('a lost device keeps the place that a cropped photo is zoomed to', async ({ page }) => {
  await openCrop(page);
  await button(page, '1:1').click();
  await setCropping(page, false);
  await expect.poll(async () => (await getState(page)).size).toEqual({ width: 64, height: 64 });
  const { x, y, width, height } = await canvasSize(page);
  await page.mouse.dblclick(x + width / 2, y + height / 2);
  const zoomed = await canvasSize(page);
  expect(zoomed.width).toBeGreaterThan(width * 1.5);
  await page.evaluate(() => window.__anthotype.simulateDeviceLoss());
  await page.waitForFunction(() => {
    const { busy, deviceLosses } = window.__anthotype.getState();
    return deviceLosses === 1 && !busy;
  });
  expect(await canvasSize(page)).toEqual(zoomed);
});

test('a click right after a drag leaves the frame in the middle', async ({ page }) => {
  await openCrop(page);
  const whole = await settledFrame(page);
  await drag(page, { x: whole.left, y: whole.top }, 60, 40);
  await page.mouse.click(whole.left + whole.width / 2, whole.top - 24);
  await settledFrame(page);
});
