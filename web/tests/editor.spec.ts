import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import type { State } from '../src/editor.ts';
import type { Backend } from '../src/engine.ts';
import type { Crop, Params } from '../src/params.ts';
import {
  choose,
  expect,
  getState,
  open,
  openMenu,
  readColors,
  samplePath,
  test,
  waitUntilIdle,
} from './fixtures.ts';

const BACKEND_NAMES: Record<Backend, string> = { webgpu: 'WebGPU', webgl2: 'WebGL2' };
const otherThan = (backend: string): Backend => (backend === 'webgpu' ? 'webgl2' : 'webgpu');

/** Center of the neutral patch 160 in the synthetic samples. */
const GRAY: [number, number] = [40, 56];

const gray = async (page: Page) => (await readColors(page, [GRAY]))[0] as [number, number, number];

const setParams = (page: Page, change: Partial<Params>) =>
  page.evaluate((change) => {
    const { getState, setParams } = window.__anthotype;
    setParams({ ...getState().params, ...change });
  }, change);

test('edits survive a switch of the backend', async ({ page, backend }) => {
  await open(page, backend);
  const { photo, error, timings } = await choose(page, 'white-xy.dng');
  expect(error).toBeNull();
  expect(photo?.model).toBe('Synthetic');
  expect(timings).not.toBeNull();
  for (const value of await gray(page)) expect(Math.abs(value - 160)).toBeLessThanOrEqual(1);

  // One stop doubles linear light: sRGB 160 is 0.3515, and 0.7029 is 218.
  await setParams(page, { exposure: 1 });
  for (const value of await gray(page)) expect(Math.abs(value - 218)).toBeLessThanOrEqual(1);

  // Telling the engine that the light was bluer makes the photo warmer.
  await setParams(page, { whiteBalance: { mode: 'custom', temperature: 9000, tint: 0 } });
  const [red, , blue] = await gray(page);
  expect(red).toBeGreaterThan(blue + 20);
  const edited = (await getState(page)).params;
  const editedGray = await gray(page);

  await openMenu(page);
  const other = otherThan(backend);
  await page.getByRole('button', { name: BACKEND_NAMES[other] }).click();
  await waitUntilIdle(page);
  const switched = await getState(page);
  expect(switched.gpu?.backend).toBe(other);
  expect(switched.params).toEqual(edited);
  expect(page.url()).toContain(`backend=${other}`);
  (await gray(page)).forEach((value, i) => {
    expect(Math.abs(value - (editedGray[i] as number))).toBeLessThanOrEqual(1);
  });
});

const WHOLE = { x: 0.5, y: 0.5, width: 1, height: 1 };
const UNTURNED: Crop = {
  flip: false,
  turns: 0,
  angle: 0,
  ratio: 'free',
  landscape: true,
  frame: WHOLE,
  chosen: WHOLE,
};
/** The samples have 6 x 4 patches of 16 pixels. This leaves out 3 at every edge. */
const PATCH_122 = { x: 3.5 / 6, y: 3.5 / 4, width: 10 / 96, height: 10 / 64 };

test('the histogram follows the picture', async ({ page, backend }) => {
  // Only the desktop panel shows it.
  await page.setViewportSize({ width: 1366, height: 820 });
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  const brightest = () =>
    page.evaluate(() => {
      const green = window.__anthotype.getState().histogram?.display[1];
      if (!green) return -1;
      const total = green.reduce((sum, count) => sum + count);
      // Every patch is 4% of the picture. Its edges can be a bit brighter.
      return green.findLastIndex((count) => count > 0.02 * total);
    });
  // The brightest patch is 243, in bin 60 of 64.
  await expect.poll(brightest).toBe(60);
  // Four stops less is 1/16 of the light: 0.0562, which is sRGB 67, in bin 16.
  await setParams(page, { exposure: -4 });
  await expect.poll(brightest).toBe(16);
  // Only the patch with the gray 122 is left, without its edges.
  await setParams(page, { exposure: 0, crop: { ...UNTURNED, frame: PATCH_122 } });
  const bins = () =>
    page.evaluate(() => {
      const green = window.__anthotype.getState().histogram?.display[1] ?? [];
      return Array.from(green).flatMap((count, bin) => (count > 0 ? [bin] : []));
    });
  await expect.poll(bins).toEqual([30]);
});

test('pulling on the photo finds the brightness there', async ({ page, backend }) => {
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  await page.getByRole('tab', { name: '曲線' }).click();
  await page.getByRole('button', { name: '在照片上拉' }).click();
  const box = await page.locator('#view canvas').boundingBox();
  if (!box) throw new Error('no photo');
  // The patch with the gray 122.
  await page.mouse.move(box.x + (3.5 / 6) * box.width, box.y + (3.5 / 4) * box.height);
  await page.mouse.down();
  await page.mouse.up();
  const points = async () => (await getState(page)).params.curve.all;
  await expect.poll(points).toHaveLength(3);
  expect(Math.round(((await points())[1]?.[0] ?? 0) * 255)).toBe(122);
});

test('pulling on a cropped photo finds the brightness there', async ({ page, backend }) => {
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  // The patches with the grays 160, 122 and 85 are left, after a turn from top to bottom.
  const frame = { x: 0.5 / 4, y: 3.5 / 6, width: 1 / 4, height: 3 / 6 };
  await setParams(page, { crop: { ...UNTURNED, turns: 1, frame } });
  await waitUntilIdle(page);
  await page.getByRole('tab', { name: '曲線' }).click();
  await page.getByRole('button', { name: '在照片上拉' }).click();
  const box = await page.locator('#view canvas').boundingBox();
  if (!box) throw new Error('no photo');
  expect(box.width / box.height).toBeCloseTo(1 / 3, 2);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 6);
  await page.mouse.down();
  await page.mouse.up();
  const points = async () => (await getState(page)).params.curve.all;
  await expect.poll(points).toHaveLength(3);
  expect(Math.round(((await points())[1]?.[0] ?? 0) * 255)).toBe(160);
});

const CROPS: Record<string, Partial<Crop>> = {
  cropped: { frame: { x: 0.4, y: 0.6, width: 0.5, height: 0.5 } },
  turned: {
    flip: true,
    turns: 1,
    angle: -12.3,
    frame: { x: 0.52, y: 0.45, width: 0.6, height: 0.6 },
  },
};

for (const [name, cropName] of [
  ['white-xy.dng'],
  ['neutral.dng'],
  ['gain-map.dng'],
  ['overexposed.dng'],
  ['look.dng'],
  ['look.dng', 'cropped'],
  ['look.dng', 'turned'],
] as const) {
  const title = [name, cropName].filter(Boolean).join(' ');
  test(`${title} looks the same as on the command line`, async ({ page, backend }, testInfo) => {
    await open(page, backend);
    await choose(page, name);
    const params = {
      version: 1,
      exposure: -1,
      whiteBalance: { mode: 'custom', temperature: 4500, tint: 10 },
      contrast: 30,
      highlights: -80,
      shadows: 70,
      whites: 20,
      blacks: -15,
      texture: 60,
      clarity: 80,
      dehaze: 50,
      vibrance: 40,
      saturation: -10,
      curve: {
        all: [
          [0, 0.02],
          [0.3, 0.25],
          [0.7, 0.8],
          [1, 1],
        ],
        red: [
          [0, 0],
          [0.5, 0.55],
          [1, 0.95],
        ],
      },
      crop: cropName ? CROPS[cropName] : null,
    } as const;
    const png = await page.evaluate(async (params) => {
      window.__anthotype.setParams(params);
      const { width, height, rgba8 } = await window.__anthotype.readPixels();
      const canvas = new OffscreenCanvas(width, height);
      const pixels = new ImageData(new Uint8ClampedArray(rgba8), width, height);
      canvas.getContext('2d')?.putImageData(pixels, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return [...new Uint8Array(await blob.arrayBuffer())];
    }, params);
    const [browser, native, diff] = ['browser.png', 'native.png', 'diff.png'].map((file) =>
      testInfo.outputPath(file),
    ) as [string, string, string];
    writeFileSync(browser, Buffer.from(png));
    const cli = (...args: string[]) => {
      // CI has built it on another machine.
      const [command = '', ...first] = process.env.ANTHOTYPE_PREBUILT
        ? ['target/debug/anthotype']
        : ['cargo', 'run', '--quiet', '-p', 'anthotype', '--'];
      const { status, stdout, stderr } = spawnSync(command, [...first, ...args], {
        encoding: 'utf8',
      });
      expect(status, stdout + stderr).toBe(0);
    };
    cli('render', samplePath(name), '--params', JSON.stringify(params), '--out', native);
    // One step of 8 bits in all three channels is a difference of up to 2.4 near
    // black, so 2.5 allows that rounding. More than that in some colors moves the
    // mean, whose limit is far below what people can see.
    cli('compare', browser, native, '--max', '2.5', '--mean', '0.2', '--diff', diff);
  });
}

test('a file that crashes the decoder is only an error', async ({ page, backend }) => {
  await open(page, backend);
  // Claims four billion values for one entry, more than the memory can hold.
  const error = await page.evaluate(async () => {
    const tag = (id: number, count: number) => [
      id & 255,
      id >> 8,
      4,
      0,
      1,
      0,
      0,
      count,
      0,
      0,
      0,
      0,
    ];
    const bytes = [0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, ...tag(256, 0xff), 0, 0, 0, 0];
    await window.__anthotype.loadFile(new Blob([new Uint8Array(bytes)]));
    return window.__anthotype.getState().error;
  });
  expect(error?.code).toMatch(/^RAW_/);
  expect((await choose(page, 'neutral.dng')).error).toBeNull();
});

test('the photo and edits survive a lost device', async ({ page, backend }) => {
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  // The effects need what is measured when a photo is loaded.
  const edits = { exposure: 1, texture: 50, clarity: 50, dehaze: 50 };
  await setParams(page, edits);
  const before = await gray(page);

  const lose = async () => {
    await page.evaluate(() => window.__anthotype.simulateDeviceLoss());
    await page.waitForFunction(() => {
      const { busy, gpu } = window.__anthotype.getState();
      return !busy && gpu !== null;
    });
  };
  await page.evaluate(() => window.__anthotype.simulateDeviceLoss());
  await page.waitForFunction(() => {
    const { busy, deviceLosses } = window.__anthotype.getState();
    return deviceLosses === 1 && !busy;
  });
  const state = await getState(page);
  expect(state.gpu?.backend).toBe(backend);
  expect(state.error).toBeNull();
  expect(state.params).toMatchObject(edits);
  expect(await gray(page)).toEqual(before);

  // The same backend failed twice in a row, so WebGL2 takes over.
  await lose();
  await page.waitForFunction(() => {
    const { busy, deviceLosses } = window.__anthotype.getState();
    return deviceLosses === 2 && !busy;
  });
  expect((await getState(page)).gpu?.backend).toBe('webgl2');
  (await gray(page)).forEach((value, i) => {
    expect(Math.abs(value - (before[i] as number))).toBeLessThanOrEqual(1);
  });
});

test('losing the device in the middle of an action keeps the photo', async ({ page, backend }) => {
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  await setParams(page, { exposure: 1 });
  const before = await gray(page);

  const readBack = await page.evaluate(async () => {
    const reading = window.__anthotype.readPixels();
    // Lets the action start.
    await new Promise((resolve) => setTimeout(resolve));
    window.__anthotype.simulateDeviceLoss();
    return reading.then(
      () => 'finished',
      (error) => error.code,
    );
  });
  // Software rendering can be done before the loss.
  expect(['finished', 'GPU_DEVICE_LOST']).toContain(readBack);
  await page.waitForFunction(() => {
    const { busy, deviceLosses } = window.__anthotype.getState();
    return deviceLosses === 1 && !busy;
  });
  const state = await getState(page);
  expect(state.error).toBeNull();
  expect(state.params.exposure).toBe(1);
  expect(await gray(page)).toEqual(before);

  // Again while the photo is loaded into a new engine.
  const other = otherThan(backend);
  await page.evaluate(async (other) => {
    const switching = window.__anthotype.switchBackend(other);
    const { getState, simulateDeviceLoss } = window.__anthotype;
    while (getState().gpu?.backend !== other) await new Promise((resolve) => setTimeout(resolve));
    simulateDeviceLoss();
    await switching;
  }, other);
  await page.waitForFunction(() => {
    const { busy, deviceLosses } = window.__anthotype.getState();
    return deviceLosses === 2 && !busy;
  });
  const again = await getState(page);
  expect(again.error).toBeNull();
  expect(again.photo?.model).toBe('Synthetic');
  (await gray(page)).forEach((value, i) => {
    expect(Math.abs(value - (before[i] as number))).toBeLessThanOrEqual(1);
  });
});

test('the photo survives a switch to a backend that cannot show it', async ({ page, backend }) => {
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  const other = otherThan(backend);
  await page.evaluate((other) => {
    if (other === 'webgl2') {
      // Too small for the photo, so the switch fails after the engine started.
      // oxlint-disable-next-line typescript/unbound-method -- called with its own `this` below
      const { getParameter } = WebGL2RenderingContext.prototype;
      WebGL2RenderingContext.prototype.getParameter = function (name) {
        return name === this.MAX_TEXTURE_SIZE ? 64 : getParameter.call(this, name);
      };
    } else {
      Object.defineProperty(Navigator.prototype, 'gpu', { value: undefined });
    }
    return window.__anthotype.switchBackend(other);
  }, other);
  const state = await getState(page);
  expect(state.error?.code).toBe(other === 'webgl2' ? 'IMAGE_TOO_LARGE' : 'GPU_UNAVAILABLE');
  expect(state.gpu?.backend).toBe(backend);
  expect(state.photo?.model).toBe('Synthetic');
  for (const value of await gray(page)) expect(Math.abs(value - 160)).toBeLessThanOrEqual(1);
});

test('debug:browser repeats pasted diagnostics and names the real error', async ({
  page,
  backend,
}, testInfo) => {
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  await setParams(page, { exposure: 1.5, crop: { ...UNTURNED, angle: 5, frame: PATCH_122 } });
  const diagnostics = await page.evaluate(() => window.__anthotype.getDiagnostics());
  const debug = (file: string) => {
    const out = testInfo.outputPath(file);
    const json = JSON.stringify(diagnostics);
    spawnSync(
      'node',
      ['scripts/debug-browser.ts', '--diagnostics', json, '--file', samplePath(file), '--out', out],
      { encoding: 'utf8' },
    );
    return JSON.parse(readFileSync(`${out}/state.json`, 'utf8')) as State;
  };
  const state = debug('white-xy.dng');
  expect(state.error).toBeNull();
  expect(state.gpu?.backend).toBe(backend);
  expect(state.params).toEqual(diagnostics.params);
  // Ten pixels of the patch, and not the whole photo.
  expect(state.size).toEqual({ width: 10, height: 10 });
  expect(state.photo?.model).toBe('Synthetic');
  expect(debug('damaged.dng').error?.code).toBe('RAW_CORRUPT');
});
