import type { Locator, Page } from '@playwright/test';
import type { Channel, CurvePoint } from '../../src/params.ts';
import { choose, drag, expect, getState, open, params, readColors, test } from '../fixtures.ts';

/** Opens the page with a photo, and the curve. */
async function openCurve(page: Page): Promise<Locator> {
  await open(page);
  await choose(page, 'white-xy.dng');
  const tab = page.getByRole('tab', { name: '曲線' });
  if (await tab.isVisible()) await tab.click();
  const chart = page.getByRole('group', { name: '色調曲線' });
  await chart.scrollIntoViewIfNeeded();
  return chart;
}

/** Where an input and an output are on the screen. */
async function onChart(chart: Locator, [input, output]: CurvePoint) {
  // Below the other groups of a wide screen, it can be out of sight.
  await chart.scrollIntoViewIfNeeded();
  const box = await chart.boundingBox();
  if (!box) throw new Error('no curve');
  // The frame is 16 pixels inside.
  const [width, height] = [box.width - 32, box.height - 32];
  return {
    x: box.x + 16 + input * width,
    y: box.y + 16 + (1 - output) * height,
    width,
    height,
  };
}

const curve = async (page: Page, channel: Channel = 'all') => (await params(page)).curve[channel];
const names = async (page: Page) => (await getState(page)).history.steps.map(({ name }) => name);
const STRAIGHT = [
  [0, 0],
  [1, 1],
];

const click = (page: Page, at: { x: number; y: number }) => page.mouse.click(at.x, at.y);

test('points are added, moved and removed', async ({ page }) => {
  const chart = await openCurve(page);
  const remove = page.getByRole('button', { name: '刪除點', exact: true });
  await expect(remove).toBeDisabled();

  // Anywhere empty adds a point on the curve, above the place.
  await click(page, await onChart(chart, [0.5, 0.9]));
  let [, point] = await curve(page);
  expect(point?.[0]).toBeCloseTo(0.5, 2);
  expect(point?.[1]).toBeCloseTo(0.5, 2);
  await expect(remove).toBeEnabled();

  const at = await onChart(chart, [0.5, 0.5]);
  await drag(page, at, 0, -0.2 * at.height - 3, true);
  await expect(page.locator('#view [role=status]')).toHaveText(/^輸入 12[78]，輸出 17[789]$/);
  await page.mouse.up();
  await expect(page.locator('#view [role=status]')).toHaveText('');
  [, point] = await curve(page);
  expect(point?.[1]).toBeCloseTo(0.7, 1);
  // Middle gray (patch 122) got brighter.
  const [[gray = 0] = []] = await readColors(page, [[56, 56]]);
  expect(gray).toBeGreaterThan(160);

  await remove.click();
  expect(await curve(page)).toEqual(STRAIGHT);
  expect(await names(page)).toEqual([
    '打開照片',
    expect.stringMatching(/^曲線 12[78] → 12[78]$/),
    expect.stringMatching(/^曲線 12[78] → 17[789]$/),
    expect.stringMatching(/^曲線 刪除點 12[78]$/),
  ]);
});

test('a double tap removes a point, but not one that it added', async ({ page }) => {
  const chart = await openCurve(page);
  const at = await onChart(chart, [0.4, 0.4]);
  await page.mouse.dblclick(at.x, at.y);
  expect(await curve(page)).toHaveLength(3);
  await page.mouse.dblclick(at.x, at.y);
  expect(await curve(page)).toEqual(STRAIGHT);

  // The ends move, and always stay.
  const start = await onChart(chart, [0, 0]);
  await drag(page, start, 0.1 * start.width + 3, 0);
  expect((await curve(page))[0]?.[0]).toBeCloseTo(0.1, 1);
  const moved = await onChart(chart, (await curve(page))[0] ?? [0, 0]);
  await page.mouse.dblclick(moved.x, moved.y);
  expect(await curve(page)).toHaveLength(2);
  await expect(page.getByRole('button', { name: '刪除點', exact: true })).toBeDisabled();
});

test('a finger takes a point without being on it', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'needs a touch screen');
  const chart = await openCurve(page);
  await click(page, await onChart(chart, [0.5, 0.5]));
  const at = await onChart(chart, [0.5, 0.5]);
  const session = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', dx = 0, dy = 0) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      // 20 pixels below, where the finger does not hide the point.
      touchPoints: type === 'touchEnd' ? [] : [{ x: at.x + dx, y: at.y + 20 + dy }],
    });
  await touch('touchStart');
  const before = await curve(page);
  expect(before).toHaveLength(3);
  await touch('touchMove', 0, -10);
  await touch('touchMove', 0, -0.1 * at.height - 3);
  await touch('touchEnd');
  const after = await curve(page);
  expect(after).toHaveLength(3);
  // By as much as the finger moved, not to the finger.
  expect((after[1]?.[1] ?? 0) - (before[1]?.[1] ?? 0)).toBeCloseTo(0.1, 1);
});

test('each color has its own curve', async ({ page }) => {
  const chart = await openCurve(page);
  await page.getByRole('button', { name: '紅', exact: true }).click();
  const at = await onChart(chart, [0.5, 0.5]);
  await drag(page, at, 0, 0.3 * at.height);
  expect(await curve(page, 'red')).toHaveLength(3);
  expect(await curve(page)).toEqual(STRAIGHT);
  const [[red = 0, green = 0, blue = 0] = []] = await readColors(page, [[56, 56]]);
  expect(red).toBeLessThan(80);
  expect([green, blue]).toEqual([122, 121]);
  expect(await names(page)).toEqual([
    '打開照片',
    expect.stringMatching(/^曲線（紅） 12[78] → \d+$/),
  ]);

  // Undo takes the point away, and with it the selection.
  await page.keyboard.press('Control+z');
  expect(await curve(page, 'red')).toEqual(STRAIGHT);
  await expect(page.getByRole('button', { name: '刪除點', exact: true })).toBeDisabled();
});

test('points work with the keyboard', async ({ page }) => {
  const chart = await openCurve(page);
  await click(page, await onChart(chart, [0.5, 0.5]));
  const point = page.getByRole('slider', { name: '曲線點 2' });
  await expect(point).toBeFocused();
  const [, before = [0, 0]] = await curve(page);
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('ArrowLeft');
  const [, after = [0, 0]] = await curve(page);
  expect((after[1] - before[1]) * 255).toBeCloseTo(10, 1);
  expect((after[0] - before[0]) * 255).toBeCloseTo(-1, 1);
  expect(await names(page)).toHaveLength(4);
  await page.keyboard.press('Delete');
  expect(await curve(page)).toEqual(STRAIGHT);
});

test('other controls keep the focus and their own steps', async ({ page, hasTouch }) => {
  test.skip(hasTouch, 'needs sliders next to the curve');
  const chart = await openCurve(page);
  const exposure = page.getByRole('slider', { name: '曝光' });
  await exposure.focus();
  // Takes the focus from the slider in the middle of the drag.
  const at = await onChart(chart, [0.5, 0.5]);
  await drag(page, at, 0, -40);
  expect(await names(page)).toHaveLength(2);

  // Once more without a change, and then the slider: the histogram that comes
  // back must not bring the focus back to the point.
  const [, point = [0, 0]] = await curve(page);
  await click(page, await onChart(chart, point));
  await exposure.focus();
  const { draws, histogram } = await page.evaluate(() => ({
    draws: window.__anthotype.getDraws(),
    histogram: window.__anthotype.getState().histogram?.display[0].join(),
  }));
  await page.keyboard.press('End');
  await page.waitForFunction(
    ({ draws, histogram }) =>
      window.__anthotype.getDraws() > draws &&
      window.__anthotype.getState().histogram?.display[0].join() !== histogram,
    { draws, histogram },
  );
  await expect(exposure).toBeFocused();
  expect(await names(page)).toHaveLength(3);
});

test('a removed point leaves the keyboard with the next one', async ({ page }) => {
  const chart = await openCurve(page);
  await click(page, await onChart(chart, [0.3, 0.3]));
  await expect(page.getByRole('slider', { name: '曲線點 2' })).toBeFocused();
  await page.keyboard.press('Delete');
  expect(await curve(page)).toEqual(STRAIGHT);
  await page.keyboard.press('Shift+ArrowDown');
  expect((await curve(page))[1]?.[1]).toBeCloseTo(1 - 10 / 255, 2);
});

test('the drawn curve is the one of the engine', async ({ page }) => {
  await openCurve(page);
  const points: CurvePoint[] = [
    [0, 0.1],
    [0.3, 0.6],
    [0.7, 0.65],
    [1, 1],
  ];
  const places: [number, number][] = [24, 40, 56, 72, 88].map((x) => [x, 56]);
  const before = await readColors(page, places);
  await page.evaluate((all) => window.__anthotype.setParams({ curve: { all } }), points);
  const after = await readColors(page, places);
  // Heights of the line at the inputs of these grays.
  const line = page.getByRole('group', { name: '色調曲線' }).locator('path').last();
  const drawn = await line.evaluate(
    (path, inputs) =>
      inputs.map((input) => {
        const line = path as SVGPathElement;
        let [low, high] = [0, line.getTotalLength()];
        for (let i = 0; i < 30; i++) {
          const middle = (low + high) / 2;
          if (line.getPointAtLength(middle).x < input) low = middle;
          else high = middle;
        }
        return (1 - line.getPointAtLength(low).y) * 255;
      }),
    before.map(([gray = 0]) => gray / 255),
  );
  for (const [i, value] of drawn.entries()) {
    // Rounding of the input and the output to 8 bits, where it is steep.
    expect(Math.abs(value - (after[i]?.[0] ?? 0))).toBeLessThan(2.5);
  }
});

/** The middle of a patch of the photo on the screen. */
async function patchAt(page: Page, column: number, row: number) {
  const box = await page.locator('#view canvas').boundingBox();
  if (!box) throw new Error('no photo');
  return {
    x: box.x + ((column + 0.5) / 6) * box.width,
    y: box.y + ((row + 0.5) / 4) * box.height,
  };
}

test('pulling on the photo changes the curve there', async ({ page }) => {
  await openCurve(page);
  const button = page.getByRole('button', { name: '在照片上拉' });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');

  // Patch 122, and up is brighter.
  await drag(page, await patchAt(page, 3, 3), 0, -26);
  await expect.poll(() => curve(page)).toHaveLength(3);
  const [, first = [0, 0]] = await curve(page);
  expect(first[0] * 255).toBeCloseTo(122, -0.5);
  expect(first[1] - first[0]).toBeCloseTo(0.1, 2);

  // The same place takes the same point again, whose input is the brightness
  // from before the curve. Down is darker.
  await drag(page, await patchAt(page, 3, 3), 0, 52);
  await expect.poll(async () => (await curve(page))[1]?.[1]).toBeCloseTo(first[1] - 0.2, 2);
  expect(await curve(page)).toHaveLength(3);
  await expect.poll(() => names(page)).toHaveLength(3);

  // Zoomed in, the place is still the right one. 200 is another patch.
  const near = await patchAt(page, 1, 3);
  const width = async () => (await page.locator('#view canvas').boundingBox())?.width ?? 0;
  const fitted = await width();
  await page.mouse.move(near.x, near.y);
  await page.mouse.wheel(0, -900);
  await expect.poll(width).toBeGreaterThan(fitted * 1.5);
  // A photo that is lower than the screen stays in the middle, so it moved.
  await drag(page, await patchAt(page, 1, 3), 0, -13);
  await expect.poll(() => curve(page)).toHaveLength(4);
  expect(((await curve(page))[2]?.[0] ?? 0) * 255).toBeCloseTo(200, -0.5);

  // For one color, it is the brightness of that color: blue of (56, 61, 150).
  await page.mouse.wheel(0, 5000);
  await page.getByRole('button', { name: '重設' }).first().click();
  await page.getByRole('button', { name: '藍', exact: true }).click();
  await drag(page, await patchAt(page, 0, 2), 0, -13);
  await expect.poll(() => curve(page, 'blue')).toHaveLength(3);
  expect(((await curve(page, 'blue'))[1]?.[0] ?? 0) * 255).toBeCloseTo(150, -0.5);
});

test('pulling only works while the curve is open', async ({ page, hasTouch }) => {
  await openCurve(page);
  await page.getByRole('button', { name: '在照片上拉' }).click();
  if (hasTouch) await page.getByRole('tab', { name: '亮度' }).click();
  else await page.getByRole('button', { name: '曲線', exact: true }).click();
  await drag(page, await patchAt(page, 3, 3), 0, -26);
  // Pulling would have asked the GPU by then.
  await readColors(page, [[0, 0]]);
  expect(await curve(page)).toEqual(STRAIGHT);
});

test('a second finger zooms and takes the pull back', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'needs a touch screen');
  await openCurve(page);
  await page.getByRole('button', { name: '在照片上拉' }).click();
  const width = async () => (await page.locator('#view canvas').boundingBox())?.width ?? 0;
  const before = await width();
  const { x, y } = await patchAt(page, 3, 2);
  const session = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map(([dx, dy], id) => ({ id, x: x + dx, y: y + dy })),
    });
  await touch('touchStart', [[-30, 0]]);
  await touch('touchMove', [[-30, -20]]);
  await expect.poll(() => curve(page)).toHaveLength(3);
  await touch('touchStart', [
    [-30, -20],
    [30, -20],
  ]);
  await touch('touchMove', [
    [-60, -20],
    [60, -20],
  ]);
  await touch('touchEnd', []);
  expect(await curve(page)).toEqual(STRAIGHT);
  expect(await names(page)).toEqual(['打開照片']);
  expect(await width()).toBeCloseTo(before * 2, 0);
});
