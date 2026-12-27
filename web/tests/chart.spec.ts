import { readFileSync } from 'node:fs';
import { expect, getState, open, readColors, test, waitUntilIdle } from './fixtures.ts';

const chart = JSON.parse(
  readFileSync(new URL('../../crates/engine/src/chart.json', import.meta.url), 'utf8'),
) as { patch: number; columns: number; srgb: [number, number, number][] };

test('draws the chart in its defined colors', async ({ page, backend }) => {
  await open(page, backend);
  await page.evaluate(() => window.__anthotype.loadChart());
  const center = (n: number) => n * chart.patch + chart.patch / 2;
  const centers = await readColors(
    page,
    chart.srgb.map((_, i) => [center(i % chart.columns), center(Math.floor(i / chart.columns))]),
  );
  chart.srgb.forEach((expected, i) => {
    // Rounding may move a channel by one step.
    expected.forEach((value, channel) => {
      const actual = centers[i]?.[channel] ?? Number.NaN;
      expect(Math.abs(actual - value), `patch ${i}, channel ${channel}`).toBeLessThanOrEqual(1);
    });
  });
});

test('the chart reaches the screen', async ({ page, backend }) => {
  await open(page, backend);
  await page.evaluate(() => window.__anthotype.loadChart());
  // The controls are gray, so pure red can only come from the canvas.
  await expect
    .poll(async () => {
      const png = (await page.locator('#view').screenshot({ scale: 'css' })).toString('base64');
      return page.evaluate(async (png) => {
        const blob = await (await fetch(`data:image/png;base64,${png}`)).blob();
        const bitmap = await createImageBitmap(blob);
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
        context?.drawImage(bitmap, 0, 0);
        const data = context?.getImageData(0, 0, bitmap.width, bitmap.height).data ?? [];
        let red = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 0) red++;
        }
        return red;
      }, png);
    })
    .toBeGreaterThan(100);
});

test('uses WebGL2 by itself when WebGPU is missing', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'gpu', { value: undefined }),
  );
  await page.goto('./edit');
  await waitUntilIdle(page);
  const { gpu, error, recentErrors } = await getState(page);
  expect(gpu?.backend).toBe('webgl2');
  expect(error).toBeNull();
  expect(recentErrors[0]?.code).toBe('GPU_UNAVAILABLE');
});

test('fails clearly when the requested backend is missing', async ({ page, backend }) => {
  await page.addInitScript((backend) => {
    if (backend === 'webgpu') {
      Object.defineProperty(Navigator.prototype, 'gpu', { value: undefined });
    } else {
      HTMLCanvasElement.prototype.getContext = () => null;
    }
  }, backend);
  await page.goto(`./edit?backend=${backend}`);
  await waitUntilIdle(page);
  const state = await getState(page);
  expect(state.error?.code).toBe('GPU_UNAVAILABLE');
  expect(state.gpu).toBeNull();
  await expect(page.getByRole('alert')).toContainText('不能用這個後端');
});
