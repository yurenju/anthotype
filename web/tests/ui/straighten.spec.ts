import type { Page } from '@playwright/test';
import { button, canvasSize, crop, frame, names, openCrop, settledFrame } from '../crop-page.ts';
import { drag, expect, getState, middleOf, screenColor, test } from '../fixtures.ts';

const angle = async (page: Page) => (await crop(page))?.angle ?? 0;
const ruler = (page: Page) => page.getByRole('slider', { name: '角度' });
const level = (page: Page) => page.getByRole('button', { name: /拉平$/ });
/** How many lines are over the frame. */
const lines = (page: Page) =>
  page
    .locator('#crop-frame path')
    .nth(1)
    .evaluate((grid) => (grid.getAttribute('d') ?? '').split('M').length - 1);

/** A place around the middle of the frame. 0 is above it, and 90 at its right. */
async function around(page: Page, degrees: number, distance: number) {
  const { left, top, width, height } = await frame(page);
  const radians = (degrees * Math.PI) / 180;
  return {
    x: left + width / 2 + Math.sin(radians) * distance,
    y: top + height / 2 - Math.cos(radians) * distance,
  };
}

async function dragBetween(page: Page, from: { x: number; y: number }, to: typeof from) {
  await drag(page, from, to.x - from.x, to.y - from.y);
}

test('the ruler turns the photo, and turning back brings the frame back', async ({ page }) => {
  await openCrop(page);
  await button(page, '1:1').click();
  const chosen = await crop(page);
  expect(await lines(page)).toBe(4);
  await drag(page, await middleOf(ruler(page)), 40, 0, true);
  // More lines to compare with, for as long as it is held.
  expect(await lines(page)).toBe(16);
  await page.mouse.up();
  expect(await lines(page)).toBe(4);
  const turned = await crop(page);
  expect(turned?.angle).not.toBe(0);
  expect(turned?.frame.width).toBeLessThan(chosen?.frame.width ?? 0);
  // The engine refuses a frame with an empty corner.
  expect((await getState(page)).error).toBeNull();

  await ruler(page).dblclick();
  expect(await angle(page)).toBe(0);
  expect(await crop(page)).toEqual(chosen);
  const steps = await names(page);
  expect(steps.at(-2)).toMatch(/^角度 [+-]\d+\.\d°$/);
  expect(steps.at(-1)).toBe('角度 0.0°');
});

test('keys turn the photo by a tenth of a degree', async ({ page }) => {
  await openCrop(page);
  await ruler(page).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  expect(await angle(page)).toBe(1.1);
  expect((await names(page)).slice(1)).toEqual(['角度 +0.1°', '角度 +1.1°']);
  await page.keyboard.press('Home');
  expect(await angle(page)).toBe(-45);
  await expect.poll(async () => (await getState(page)).error).toBeNull();
});

test('dragging around the frame turns the photo with the pointer', async ({ page }) => {
  await openCrop(page);
  const { width, height } = await settledFrame(page);
  const above = height / 2 + 25;
  await dragBetween(page, await around(page, 0, above), await around(page, 10, above));
  expect(await angle(page)).toBeCloseTo(10, 0);
  await settledFrame(page);
  // At the left, where the direction goes from 180 to -180 degrees.
  const left = width / 2 + 20;
  const before = await angle(page);
  await dragBetween(page, await around(page, 272, left), await around(page, 268, left));
  expect((await angle(page)) - before).toBeCloseTo(-4, 0);
  const steps = (await names(page)).slice(1);
  expect(steps).toHaveLength(2);
  expect(steps[0]).toMatch(/^角度 \+\d+\.\d°$/);
  // A press alone changes nothing.
  const place = await around(page, 0, above + 20);
  await page.mouse.click(place.x, place.y);
  expect(await names(page)).toHaveLength(3);
});

test('the cursor around the frame follows its place', async ({ page }) => {
  await openCrop(page);
  await button(page, '1:1').click();
  const { width } = await settledFrame(page);
  const cursor = () =>
    page.locator('#view').evaluate((view) => decodeURIComponent(view.style.cursor));
  for (const [degrees, distance] of [
    [0, width / 2 + 24],
    [90, width / 2 + 24],
    [180, width / 2 + 24],
    [270, width / 2 + 24],
  ] as const) {
    const { x, y } = await around(page, degrees, distance);
    await page.mouse.move(x, y);
    expect(await cursor()).toContain(`rotate(${degrees} 14 14)`);
  }
  // Next to a corner, a bit further to the right than up.
  const { right, top } = await frame(page);
  await page.mouse.move(right + 30, top - 14);
  expect(await cursor()).toContain('rotate(50 14 14)');
  const inside = await around(page, 0, 5);
  await page.mouse.move(inside.x, inside.y);
  expect(await cursor()).toBe('move');
});

test('a line becomes level or upright', async ({ page }) => {
  await openCrop(page);
  await settledFrame(page);
  const draw = async (degrees: number, length = 120) => {
    // The angle counts from level, and `around` counts from above.
    const [from, to] = [
      await around(page, degrees - 90, length / 2),
      await around(page, degrees + 90, length / 2),
    ];
    await dragBetween(page, from, to);
  };
  await level(page).click();
  await expect(level(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('沿著地平線或牆邊畫一條線')).toBeVisible();

  // Too short to be meant.
  await draw(8, 20);
  expect(await angle(page)).toBe(0);
  await expect(level(page)).toHaveAttribute('aria-pressed', 'true');

  // Down to the right by 8 degrees, so the photo turns back by as much. Moving
  // a pointer in whole pixels makes it 0.5 degrees at most on this length.
  await draw(8);
  expect(Math.abs((await angle(page)) + 8)).toBeLessThanOrEqual(0.5);
  await expect(level(page)).toHaveAttribute('aria-pressed', 'false');
  expect((await names(page)).slice(1)).toEqual([expect.stringMatching(/^拉平 -\d\.\d°$/)]);

  // On the photo as it is now, something almost upright that leans to the right.
  const before = await angle(page);
  await level(page).click();
  await draw(-85);
  expect(Math.abs((await angle(page)) - before + 5)).toBeLessThanOrEqual(0.5);
});

test('drawing a line can be cancelled', async ({ page }) => {
  await openCrop(page);
  await settledFrame(page);
  const pressed = (is: boolean) => expect(level(page)).toHaveAttribute('aria-pressed', String(is));
  await level(page).click();
  await level(page).click();
  await pressed(false);

  await level(page).click();
  await drag(page, await around(page, -80, 50), 100, 10, true);
  await expect(page.locator('#crop-frame path')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await pressed(false);
  await expect(page.locator('#crop-frame path')).toHaveCount(3);
  await page.mouse.up();
  expect(await angle(page)).toBe(0);
  expect(await names(page)).toHaveLength(1);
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
      // The same pixels, scaled to another size on a phone.
      .toBeLessThanOrEqual(3);

  await button(page, '右轉').click();
  await expectSame((x, y) => [1 - y, x]);
  await button(page, '翻轉').click();
  await expectSame((x, y) => [y, x]);
  await button(page, '左轉').click();
  await expectSame((x, y) => [x, 1 - y]);
  expect((await names(page)).slice(-3)).toEqual(['向右轉 90°', '左右翻轉', '向左轉 90°']);
  expect((await getState(page)).error).toBeNull();

  // All of this belongs to the crop.
  await page.getByRole('button', { name: /^還原(裁切)?$/ }).click();
  expect(await crop(page)).toBeNull();
  expect((await names(page)).at(-1)).toBe('還原裁切');
});

test('a quarter turn alone turns the whole photo', async ({ page }) => {
  await openCrop(page);
  await button(page, '右轉').click();
  const turned = await settledFrame(page);
  expect(turned.width / turned.height).toBeCloseTo(2 / 3, 2);
  expect((await canvasSize(page)).width).toBeCloseTo(turned.width, 0);
  await button(page, '左轉').click();
  expect(await crop(page)).toBeNull();
});
