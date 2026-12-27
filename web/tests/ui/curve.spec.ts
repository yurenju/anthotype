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
  // The next one has the keyboard now.
  await page.keyboard.press('Shift+ArrowDown');
  expect((await curve(page))[1]?.[1]).toBeCloseTo(1 - 10 / 255, 2);

  await page.getByRole('button', { name: '紅', exact: true }).click();
  await click(page, await onChart(chart, [0.5, 0.5]));
  expect(await curve(page, 'red')).toHaveLength(3);
});

test('other controls keep the focus and their own steps', async ({ page }) => {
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
