import { readFileSync } from 'node:fs';
import { expect, test, waitUntilReady } from './fixtures.ts';

const chart = JSON.parse(
  readFileSync(new URL('../../crates/engine/src/chart.json', import.meta.url), 'utf8'),
) as { patch: number; columns: number; srgb: [number, number, number][] };

test('draws the chart in its defined colors on the requested backend', async ({
  page,
  backend,
}) => {
  await page.goto(`./?backend=${backend}`);
  const state = await waitUntilReady(page);
  expect(state.gpu?.backend).toBe(backend);

  const centers = await page.evaluate(
    async ({ patch, columns, count }) => {
      const { width, rgba8 } = await window.__anthotype.readPixels();
      return Array.from({ length: count }, (_, i) => {
        const x = (i % columns) * patch + patch / 2;
        const y = Math.floor(i / columns) * patch + patch / 2;
        return [...rgba8.slice((y * width + x) * 4, (y * width + x) * 4 + 3)];
      });
    },
    { ...chart, count: chart.srgb.length },
  );
  chart.srgb.forEach((expected, i) => {
    // Rounding may move a channel by one step.
    expected.forEach((value, channel) => {
      const actual = centers[i]?.[channel] ?? Number.NaN;
      expect(Math.abs(actual - value), `patch ${i}, channel ${channel}`).toBeLessThanOrEqual(1);
    });
  });
});

test('the canvas shows the chart', async ({ page, backend }) => {
  await page.goto(`./?backend=${backend}`);
  await waitUntilReady(page);
  // Patch 12 is pure red, which nothing else on the page is.
  const screenshot = (await page.locator('canvas').screenshot({ scale: 'css' })).toString('base64');
  const color = await page.evaluate(
    async ({ screenshot, patch }) => {
      const blob = await (await fetch(`data:image/png;base64,${screenshot}`)).blob();
      const bitmap = await createImageBitmap(blob);
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      context?.drawImage(bitmap, 0, 0);
      return [...(context?.getImageData(patch / 2, patch * 2.5, 1, 1).data ?? [])];
    },
    { screenshot, patch: chart.patch },
  );
  expect(color).toEqual([255, 0, 0, 255]);
});

test('fails clearly when the requested backend is missing', async ({ page, backend }) => {
  await page.addInitScript((backend) => {
    if (backend === 'webgpu') {
      Object.defineProperty(Navigator.prototype, 'gpu', { value: undefined });
    } else {
      HTMLCanvasElement.prototype.getContext = () => null;
    }
  }, backend);
  await page.goto(`./?backend=${backend}`);
  await page.waitForFunction(() => window.__anthotype?.getState().status === 'error');
  const state = await page.evaluate(() => window.__anthotype.getState());
  expect(state.error?.code).toBe('GPU_UNAVAILABLE');
});
