import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import type { Backend } from '../src/engine.ts';
import { type Crop, defaultParams, type Params } from '../src/params.ts';
import {
  choose,
  drag,
  expect,
  getState,
  open,
  openMenu,
  readColors,
  samplePath,
  screenColor,
  slider,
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

test('pulling on a cropped, turned photo finds what is there', async ({ page, backend }) => {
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
  const input = async (index: number) => Math.round(((await points())[index]?.[0] ?? 0) * 255);
  expect(await input(1)).toBe(160);

  // Zoomed in to about twice the size (the wheel counts physical pixels here), the place is still the right one. The middle
  // of the photo is where the first patch was then.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.8);
  await page.mouse.wheel(0, -1200);
  const zoomed = async () => {
    const now = await page.locator('#view canvas').boundingBox();
    if (!now) throw new Error('no photo');
    return now;
  };
  await expect.poll(async () => (await zoomed()).height).toBeGreaterThan(box.height * 1.5);
  const { x, y, width, height } = await zoomed();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(points).toHaveLength(4);
  expect(await input(1)).toBe(122);

  // Now the whole photo. The blue patch is the second one of the top row.
  await setParams(page, { crop: { ...UNTURNED, turns: 1 } });
  await waitUntilIdle(page);
  await page.getByRole('tab', { name: '顏色' }).click();
  await page.getByRole('button', { name: /^混色/ }).click();
  await page.getByRole('button', { name: '在照片上拉' }).click();
  const all = await zoomed();
  const blue = { x: all.x + (all.width * 1.5) / 4, y: all.y + all.height / 12 };
  await drag(page, blue, 0, -40);
  const saturation = async () => (await getState(page)).params.colorMix.blue.saturation;
  await expect.poll(saturation).toBe(20);
  await expect(page.getByRole('button', { name: '藍，已調整' })).toBeVisible();

  // Another tab ends it, which would have asked the GPU by then.
  await page.getByRole('tab', { name: '亮度' }).click();
  await drag(page, blue, 0, -40);
  await readColors(page, [[0, 0]]);
  expect(await saturation()).toBe(20);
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

const PICTURES = [
  ['white-xy.dng'],
  ['neutral.dng'],
  ['gain-map.dng'],
  ['overexposed.dng'],
  ['look.dng'],
  ['noisy.dng'],
  ['look.dng', 'cropped'],
  ['look.dng', 'turned'],
] as const;

test('photos look the same as on the command line', async ({ page, backend }, testInfo) => {
  await open(page, backend);
  for (const [name, cropName] of PICTURES) {
    const title = [name, cropName].filter(Boolean).join(' ');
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
      sharpen: 70,
      denoise: 60,
      vibrance: 40,
      saturation: -10,
      colorMix: {
        ...defaultParams().colorMix,
        orange: { hue: 40, saturation: 50, luminance: 0 },
        green: { hue: -60, saturation: 0, luminance: -80 },
        blue: { hue: 100, saturation: -40, luminance: 70 },
      },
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
      masks: [
        {
          id: 'a',
          number: 1,
          shapes: [
            { kind: 'linear', from: [0.2, 0.3], to: [0.9, 0.7] },
            { op: 'subtract', kind: 'radial', center: [0.4, 0.4], radius: [0.3, 0.15], angle: 20 },
            { op: 'add', invert: true, kind: 'radial', center: [0.5, 0.5], radius: [0.5, 0.4] },
          ],
          amounts: { exposure: 0.8, temperature: -50, tint: 30, clarity: -40 },
        },
      ],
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
      testInfo.outputPath(`${title} ${file}`),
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
      expect(status, `${title}: ${stdout}${stderr}`).toBe(0);
    };
    cli('render', samplePath(name), '--params', JSON.stringify(params), '--out', native);
    // One step of 8 bits in all three channels is a difference of up to 2.4 near
    // black, so 2.5 allows that rounding. More than that in some colors moves the
    // mean, whose limit is far below what people can see.
    cli('compare', browser, native, '--max', '2.5', '--mean', '0.2', '--diff', diff);
  }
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

test('a mask that is dragged on the photo is also in the exported file', async ({
  page,
  backend,
}) => {
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  await page.getByRole('tab', { name: '遮罩' }).click();
  await page.getByRole('button', { name: '線性' }).click();
  const box = await page.locator('#view canvas').boundingBox();
  if (!box) throw new Error('no photo');
  const at = (x: number, y: number) => ({ x: box.x + x * box.width, y: box.y + y * box.height });
  // It fades from 0.2 to 0.56 of the height. The lower end goes to the top, so
  // that the mask applies to everything below 0.2 instead.
  await drag(page, at(0.5, 0.56), 0, -0.53 * box.height);
  // Red covers up to 0.55 of the gray 160 there, and nothing at the top.
  const covered = at((GRAY[0] + 0.5) / 96, (GRAY[1] + 0.5) / 64);
  await expect.poll(() => screenColor(page, covered)).toBeGreaterThan(195);
  await (await slider(page, '曝光')).focus();
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowRight');
  // One stop more is 218, and the red is gone.
  await expect.poll(async () => Math.abs((await screenColor(page, covered)) - 218)).toBeLessThan(2);
  const expected = await gray(page);
  for (const value of expected) expect(Math.abs(value - 218)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: '匯出' }).click();
  await expect(page.getByRole('radio', { name: '長邊 2048' })).toBeDisabled();
  const downloading = page.waitForEvent('download');
  await page.getByRole('dialog').getByRole('button', { name: '匯出' }).click();
  // A phone asks first.
  const save = page.getByRole('button', { name: '存到手機' });
  if ((page.viewportSize()?.width ?? 0) < 900) await save.click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('white-xy.jpg');
  await expect(page.getByRole('status').filter({ hasText: '已存到「下載」' })).toBeVisible();

  const jpeg = readFileSync(await download.path()).toString('base64');
  const [width, height, ...color] = await page.evaluate(
    async ({ jpeg, at: [x, y] }) => {
      const blob = await (await fetch(`data:image/jpeg;base64,${jpeg}`)).blob();
      const picture = await createImageBitmap(blob);
      const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d');
      context?.drawImage(picture, 0, 0);
      const pixel = context?.getImageData(x, y, 1, 1).data.slice(0, 3) ?? [];
      return [picture.width, picture.height, ...pixel];
    },
    { jpeg, at: GRAY },
  );
  expect([width, height]).toEqual([96, 64]);
  // The edge of the patch is in the same block of the JPEG, which moves single
  // pixels a little. Colors that are wrong would be further off.
  color.forEach((value, i) => {
    expect(Math.abs(value - (expected[i] as number))).toBeLessThanOrEqual(5);
  });
});
