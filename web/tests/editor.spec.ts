import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import type { State } from '../src/editor.ts';
import type { Backend } from '../src/engine.ts';
import {
  choose,
  expect,
  getState,
  open,
  readColors,
  samplePath,
  test,
  waitUntilIdle,
} from './fixtures.ts';

const otherThan = (backend: string): Backend => (backend === 'webgpu' ? 'webgl2' : 'webgpu');

/** Center of the neutral patch 160 in the synthetic samples. */
const GRAY: [number, number] = [40, 56];

const gray = async (page: Page) => (await readColors(page, [GRAY]))[0] as [number, number, number];

test('choose, edit, reset and switch the backend', async ({ page, backend }) => {
  await open(page, backend);
  await expect(page.locator('#hint')).toBeVisible();
  const { photo, error, timings } = await choose(page, 'white-xy.dng');
  expect(error).toBeNull();
  expect(photo?.model).toBe('Synthetic');
  expect(timings).not.toBeNull();
  await expect(page.locator('#hint')).toBeHidden();
  for (const value of await gray(page)) expect(Math.abs(value - 160)).toBeLessThanOrEqual(1);

  // One stop doubles linear light: sRGB 160 is 0.3515, and 0.7029 is 218.
  await page.locator('#exposure').fill('1');
  await expect(page.locator('#exposure-value')).toHaveText('+1.00');
  for (const value of await gray(page)) expect(Math.abs(value - 218)).toBeLessThanOrEqual(1);

  // Telling the engine that the light was bluer makes the photo warmer.
  await page.locator('#temperature').fill('9000');
  await expect(page.locator('#temperature-value')).toHaveText('9000 K');
  const [red, , blue] = await gray(page);
  expect(red).toBeGreaterThan(blue + 20);
  const edited = (await getState(page)).params;
  const editedGray = await gray(page);

  await page.locator('#details summary').click();
  const other = backend === 'webgpu' ? 'webgl2' : 'webgpu';
  await page.locator(`input[value=${other}]`).check();
  await waitUntilIdle(page);
  const switched = await getState(page);
  expect(switched.gpu?.backend).toBe(other);
  expect(switched.params).toEqual(edited);
  expect(page.url()).toContain(`backend=${other}`);
  (await gray(page)).forEach((value, i) => {
    expect(Math.abs(value - (editedGray[i] as number))).toBeLessThanOrEqual(1);
  });

  await page.locator('#reset').click();
  await expect(page.locator('#exposure-value')).toHaveText('0.00');
  for (const value of await gray(page)) expect(Math.abs(value - 160)).toBeLessThanOrEqual(1);
});

for (const name of ['white-xy.dng', 'neutral.dng', 'gain-map.dng', 'overexposed.dng', 'look.dng']) {
  test(`${name} looks the same as on the command line`, async ({ page, backend }, testInfo) => {
    await open(page, backend);
    await choose(page, name);
    const params = {
      version: 1,
      exposure: -1,
      whiteBalance: { mode: 'custom', temperature: 4500, tint: 10 },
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
      const command = ['run', '--quiet', '-p', 'anthotype', '--', ...args];
      const { status, stdout, stderr } = spawnSync('cargo', command, { encoding: 'utf8' });
      expect(status, stdout + stderr).toBe(0);
    };
    cli('render', samplePath(name), '--params', JSON.stringify(params), '--out', native);
    // Rounding one channel the other way is a difference of up to 1.1 in dark
    // colors, so 1.5 allows that and nothing more. The mean keeps it rare.
    cli('compare', browser, native, '--max', '1.5', '--mean', '0.2', '--diff', diff);
  });
}

test('bad files show a reason and the next file still works', async ({ page, backend }) => {
  await open(page, backend);
  for (const [name, code, text] of [
    ['damaged.dng', 'RAW_CORRUPT', '損壞'],
    ['x-trans.dng', 'RAW_SENSOR_UNSUPPORTED', 'X-Trans'],
    ['../README.md', 'RAW_UNSUPPORTED', '不支援'],
  ] as const) {
    const state = await choose(page, name);
    expect(state.error).toMatchObject({ code, stage: 'decode' });
    await expect(page.locator('#message')).toContainText(text);
  }
  const { error, photo } = await choose(page, 'neutral.dng');
  expect(error).toBeNull();
  expect(photo?.model).toBe('Synthetic');
  await expect(page.locator('#message')).toBeHidden();
});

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
  await page.locator('#exposure').fill('1');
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
  expect(state.params.exposure).toBe(1);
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
  await page.locator('#exposure').fill('1');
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

test('an impossible white balance explains itself until it is changed', async ({
  page,
  backend,
}) => {
  await open(page, backend);
  await choose(page, 'neutral.dng');
  // The matrix of this camera gives less than no blue for such a light.
  await page.locator('#temperature').fill('2000');
  await page.locator('#tint').fill('150');
  await expect(page.locator('#message')).toContainText('不能用這組色溫和色調');
  await page.locator('#tint').fill('0');
  await expect(page.locator('#message')).toBeHidden();
});

test('copied diagnostics have no private data', async ({ page, backend, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  await choose(page, 'damaged.dng');
  await page.locator('#details summary').click();
  await page.locator('#copy').click();
  await expect(page.locator('#copy')).toHaveText('已複製');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  const diagnostics = JSON.parse(text);
  expect(diagnostics.gpu.backend).toBe(backend);
  expect(diagnostics.photo.model).toBe('Synthetic');
  expect(diagnostics.params.version).toBe(1);
  expect(diagnostics.recentErrors[0].code).toBe('RAW_CORRUPT');

  expect(text).not.toContain('.dng');
  // Every field that describes the photo. Adding one means checking that it
  // tells nothing about the picture, the place or the file.
  expect(Object.keys(diagnostics.photo).sort()).toEqual([
    'baselineExposure',
    'height',
    'make',
    'model',
    'warnings',
    'whiteBalanceSource',
    'width',
  ]);
  expect(Object.keys(diagnostics).sort()).toEqual([
    'browser',
    'commit',
    'deviceLosses',
    'diagnosticsVersion',
    'gpu',
    'params',
    'photo',
    'recentErrors',
    'screen',
    'soak',
    'timings',
    'updateRate',
  ]);
});

test('debug:browser repeats pasted diagnostics and names the real error', async ({
  page,
  backend,
}, testInfo) => {
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  await page.locator('#exposure').fill('1.5');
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
  expect(state.photo?.model).toBe('Synthetic');
  expect(debug('damaged.dng').error?.code).toBe('RAW_CORRUPT');
});

test('the soak test reports its result and remembers an interruption', async ({
  page,
  backend,
}) => {
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  const result = await page.evaluate(() => window.__anthotype.runSoak(1500));
  expect(result).toMatchObject({ outcome: 'finished', backend, deviceLosses: 0, errors: [] });
  expect(result.updates).toBeGreaterThan(5);
  expect(result.elapsedMs).toBeGreaterThanOrEqual(1500);
  // The edits from before the test are back.
  expect((await getState(page)).params.exposure).toBe(0);

  await page.locator('#details summary').click();
  await page.locator('#soak').click();
  await expect(page.locator('#soak-status')).toContainText('測試中：0:01');
  await page.reload();
  await waitUntilIdle(page);
  await page.locator('#details summary').click();
  await expect(page.locator('#soak-status')).toContainText('沒有跑完');
  const { soak } = await page.evaluate(() => window.__anthotype.getDiagnostics());
  expect(soak?.elapsedMs).toBeGreaterThanOrEqual(1000);
});

test('everything fits on a phone', async ({ page, backend }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page, backend);
  await choose(page, 'white-xy.dng');
  const width = () => page.evaluate(() => document.documentElement.scrollWidth);
  expect(await width()).toBeLessThanOrEqual(360);
  for (const id of ['#exposure', '#temperature', '#tint', '#reset']) {
    await expect(page.locator(id)).toBeInViewport({ ratio: 1 });
  }
  await page.locator('#details summary').click();
  expect(await width()).toBeLessThanOrEqual(360);
  await expect(page.locator('#view canvas')).toBeInViewport({ ratio: 0.9 });
});

test('the published page comes with its licenses', async ({ request }) => {
  test.skip(!process.env.ANTHOTYPE_TEST_BUILD, 'only the build has them');
  const text = await (await request.get('./licenses.txt')).text();
  expect(text).toContain('rawler');
  expect(text).toContain('GNU LESSER GENERAL PUBLIC LICENSE');
});
