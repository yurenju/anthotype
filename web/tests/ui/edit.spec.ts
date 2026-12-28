import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import type { State } from '../../src/editor.ts';
import { defaultParams } from '../../src/params.ts';
import {
  choose,
  drag,
  expect,
  getState,
  middleOf,
  open,
  params,
  readColors,
  samplePath,
  slider,
  test,
  waitUntilIdle,
} from '../fixtures.ts';

test('sliders move from where they are, not to the finger', { tag: '@both' }, async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const exposure = await slider(page, '曝光');
  const at = await middleOf(exposure);

  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.up();
  expect((await params(page)).exposure).toBe(0);

  const isPhone = page.viewportSize()?.width === 390;
  // Pushing the ruler of a phone to the left brings higher values.
  await drag(page, at, isPhone ? -46 : 30);
  const { exposure: first } = await params(page);
  // 43 pixels of the ruler at 4.2 per step of 0.05.
  if (isPhone) expect(first).toBe(0.5);
  expect(first).toBeGreaterThan(0.3);
  await expect(exposure).toHaveAttribute('aria-valuetext', `+${first.toFixed(2)}`);
  await expect(exposure).toContainText(`+${first.toFixed(2)}`);

  // The second drag goes on from there, and further than the end is the end.
  await drag(page, at, isPhone ? -46 : 30);
  expect((await params(page)).exposure).toBeCloseTo(2 * first, 5);
});

const FIELDS = {
  對比: 'contrast',
  亮部: 'highlights',
  陰影: 'shadows',
  白色: 'whites',
  黑色: 'blacks',
  紋理: 'texture',
  清晰度: 'clarity',
  去朦朧: 'dehaze',
  鮮豔度: 'vibrance',
  飽和度: 'saturation',
};

test('every slider changes the photo', async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  // Skin, green, yellow, light gray and dark gray.
  const places: [number, number][] = [8, 40, 56, 72, 88].flatMap((x) => [
    [x, 8],
    [x, 56],
    // Next to other patches, for what depends on the surroundings.
    [x + 6, 22],
  ]);
  const before = await readColors(page, places);
  for (const [name, field] of Object.entries(FIELDS)) {
    const control = await slider(page, name);
    await control.focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowLeft');
    await expect(control).toHaveAttribute('aria-valuetext', '-60');
    expect(await params(page)).toEqual({ ...defaultParams(), [field]: -60 });
    expect(await readColors(page, places), name).not.toEqual(before);

    await control.dblclick();
    expect(await params(page)).toEqual(defaultParams());
    expect(await readColors(page, places), name).toEqual(before);
  }

  // The mix has one set of sliders for eight colors.
  await page.getByRole('button', { name: '黃', exact: true }).click();
  const mixed = await slider(page, '黃 明度');
  await mixed.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowLeft');
  const { colorMix } = defaultParams();
  const yellow = { hue: 0, saturation: 0, luminance: -60 };
  expect(await params(page)).toEqual({
    ...defaultParams(),
    colorMix: { ...colorMix, yellow },
  });
  expect(await readColors(page, places)).not.toEqual(before);
  await expect(page.getByRole('button', { name: '黃，已調整' })).toBeVisible();
  await mixed.dblclick();
  expect(await readColors(page, places)).toEqual(before);

  // These two need noise or edges, and cannot be negative.
  await choose(page, 'noisy.dng');
  const noisy = await readColors(page, places);
  const denoise = await slider(page, '降噪');
  await denoise.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect(denoise).toHaveAttribute('aria-valuetext', '60');
  expect(await params(page)).toEqual({ ...defaultParams(), denoise: 60 });
  expect(await readColors(page, places)).not.toEqual(noisy);
  await denoise.dblclick();
  expect(await params(page)).toEqual(defaultParams());
  expect(await readColors(page, places)).toEqual(noisy);
  const sharpen = await slider(page, '銳利化');
  await expect(sharpen).toHaveAttribute('aria-valuetext', '40');
  await sharpen.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
  expect(await params(page)).toEqual({ ...defaultParams(), sharpen: 0 });
  expect(await readColors(page, places)).not.toEqual(noisy);
  await sharpen.dblclick();
  expect(await readColors(page, places)).toEqual(noisy);
});

/** A TIFF whose one entry claims four billion values, more than the memory can hold. */
const CRASHING_FILE = [
  ...[0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0],
  ...[0, 1, 4, 0, 1, 0, 0, 255, 0, 0, 0, 0],
  ...[0, 0, 0, 0],
];

test('bad files and an impossible white balance show a reason and a way on', async ({ page }) => {
  await open(page);
  for (const [name, code, text] of [
    ['damaged.dng', 'RAW_CORRUPT', '損壞'],
    ['x-trans.dng', 'RAW_SENSOR_UNSUPPORTED', 'X-Trans'],
    ['../README.md', 'RAW_UNSUPPORTED', '不支援'],
  ] as const) {
    const state = await choose(page, name);
    expect(state.error).toMatchObject({ code, stage: 'decode' });
    await expect(page.getByRole('alert')).toContainText(text);
    await expect(page.getByRole('alert').getByRole('button')).toHaveText('選擇照片');
  }
  const crash = await page.evaluate(async (bytes) => {
    await window.__anthotype.loadFile(new Blob([new Uint8Array(bytes)]));
    return window.__anthotype.getState().error;
  }, CRASHING_FILE);
  expect(crash?.code).toMatch(/^RAW_/);
  await choose(page, 'neutral.dng');
  await expect(page.getByRole('alert')).toBeHidden();

  // The next bad file does not take the photo and its edits away.
  await (await slider(page, '曝光')).focus();
  await page.keyboard.press('ArrowRight');
  await choose(page, 'damaged.dng');
  await page.getByRole('button', { name: '回到照片', exact: true }).click();
  await expect(page.getByRole('alert')).toBeHidden();
  const { photo, params: kept } = await getState(page);
  expect(photo?.model).toBe('Synthetic');
  expect(kept.exposure).toBe(0.05);

  const impossible = () =>
    page.evaluate(() => {
      const { getState, setParams } = window.__anthotype;
      // The matrix of this camera gives less than no blue for such a light.
      const whiteBalance = { mode: 'custom', temperature: 2000, tint: 150 } as const;
      setParams({ ...getState().params, exposure: 1, whiteBalance });
    });
  await impossible();
  await expect(page.getByRole('alert')).toContainText('不能用這組色溫和色調');
  await (await slider(page, '色調')).dblclick();
  await expect(page.getByRole('alert')).toBeHidden();

  await impossible();
  await page.getByRole('button', { name: '改回照片的白平衡' }).click();
  await expect(page.getByRole('alert')).toBeHidden();
  expect(await params(page)).toMatchObject({ exposure: 1, whiteBalance: { mode: 'asShot' } });
});

test('a JPG, an AVIF and a HEIC look like their files, and can be edited and exported', async ({
  page,
}) => {
  await open(page);
  // Both are in Display P3, and turned to the right: the gray patch 160 and the
  // orange one.
  const places: [number, number][] = [
    [63 - 56, 40],
    [63 - 24, 8],
  ];
  const colors = [
    [160, 160, 160],
    [214, 126, 44],
  ];
  const check = async (times = 1) => {
    const larger = places.map(([x, y]): [number, number] => [x * times, y * times]);
    const found = (await readColors(page, larger)).flat();
    colors.flat().forEach((value, i) => {
      expect(Math.abs(value - (found[i] as number)), found.join()).toBeLessThanOrEqual(2);
    });
  };
  // The browser decodes this one, and has turned it already.
  const avif = await choose(page, 'photo.avif');
  expect(avif.photo).toMatchObject({ kind: 'image', orientation: 1, make: 'anthotype' });
  await check();
  // Its decoder only comes now. When the file cannot load, the page says why.
  const decoder = /web-heic_bg[^?]*\.wasm$/;
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.route(decoder, (route) => route.abort());
  const { error } = await choose(page, 'photo.heic');
  expect(error?.code).toBe('DECODER_NOT_LOADED');
  await page.unroute(decoder);
  for (let i = 0; i < 2; i++) {
    const heic = await choose(page, 'photo.heic');
    expect(heic.photo).toMatchObject({ kind: 'image', orientation: 6, make: 'anthotype' });
    await check(2);
  }
  // Once without success, and once for good.
  expect(requests.filter((url) => decoder.test(url))).toHaveLength(2);
  const { photo } = await choose(page, 'photo.jpg');
  expect(photo).toMatchObject({ kind: 'image', orientation: 6, warnings: [] });
  await check();
  await page.evaluate(() => window.__anthotype.switchBackend('webgl2'));
  expect((await getState(page)).error).toBeNull();
  await check();

  const warmth = await slider(page, '色溫');
  await warmth.focus();
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect(warmth).toHaveAttribute('aria-valuetext', '+20');
  const [red = 0, , blue = 0] = (await readColors(page, places))[0] ?? [];
  expect(red).toBeGreaterThan(blue + 5);

  await page.getByRole('button', { name: '匯出' }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('dialog').getByRole('button', { name: '匯出' }).click();
  // Not the name of the original.
  expect((await downloading).suggestedFilename()).toBe('photo-edited.jpg');
});

test('when a backend cannot show the photo or none is left, the page can try again', async ({
  page,
}) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  await (await slider(page, '曝光')).focus();
  await page.keyboard.press('ArrowRight');
  // Too small for the photo, so the switch fails after the engine started.
  await page.evaluate(async () => {
    const prototype = WebGL2RenderingContext.prototype;
    // oxlint-disable-next-line typescript/unbound-method -- called with its own `this` below
    const { getParameter } = prototype;
    prototype.getParameter = function (name) {
      return name === this.MAX_TEXTURE_SIZE ? 64 : getParameter.call(this, name);
    };
    await window.__anthotype.switchBackend('webgl2');
    prototype.getParameter = getParameter;
  });
  const { error, gpu, photo } = await getState(page);
  expect([error?.code, gpu?.backend]).toEqual(['IMAGE_TOO_LARGE', 'webgpu']);
  expect(photo?.model).toBe('Synthetic');

  await page.evaluate(() => {
    const prototype = HTMLCanvasElement.prototype;
    const original = Object.getOwnPropertyDescriptor(prototype, 'getContext');
    prototype.getContext = () => null;
    Object.assign(window, {
      repair: () => Object.defineProperty(prototype, 'getContext', original ?? {}),
    });
    window.__anthotype.simulateDeviceLoss();
  });
  await expect(page.getByRole('alert')).toContainText('顯示卡中斷');
  await expect(page.getByRole('slider').first()).toHaveAttribute('aria-disabled', 'true');
  await page.evaluate(() => (window as unknown as { repair: () => void }).repair());
  await page.getByRole('button', { name: '再試一次' }).click();
  await waitUntilIdle(page);
  await expect(page.getByRole('alert')).toBeHidden();
  const state = await getState(page);
  expect(state.photo?.model).toBe('Synthetic');
  expect(state.params.exposure).toBe(0.05);
});

/** Size and center of the photo on the screen. */
async function placeOf(page: Page) {
  const box = await page.locator('#view canvas').boundingBox();
  if (!box) throw new Error('no photo');
  return { width: box.width, x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** How different pixels next to each other are, in the middle of the photo. */
async function roughness(page: Page): Promise<number> {
  const { x, y } = await placeOf(page);
  const clip = { x: Math.round(x - 60), y: Math.round(y - 60), width: 120, height: 120 };
  const png = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async (png) => {
    const picture = await createImageBitmap(
      await (await fetch(`data:image/png;base64,${png}`)).blob(),
    );
    const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d');
    context?.drawImage(picture, 0, 0);
    const pixels = context?.getImageData(0, 0, picture.width, picture.height).data ?? [];
    let sum = 0;
    for (let i = 4; i < pixels.length; i += 4) {
      sum += Math.abs((pixels[i] as number) - (pixels[i - 4] as number));
    }
    return sum / (pixels.length / 4);
  }, png);
}

// How far it zooms and what is computed when is in the unit tests, and whether
// the pixels are right in crates/engine/tests/full_size.rs.
test('a double tap brings all pixels of the photo to the screen', async ({ page }) => {
  // The small picture of this photo has all of its pixels. The others have a
  // tiny one, which is less than half as rough.
  let expected = 0;
  for (const options of ['webgl2', 'webgl2&preview=48', 'webgpu&preview=48']) {
    await page.goto(`./edit-page?backend=${options}`);
    await waitUntilIdle(page);
    await choose(page, 'noisy.dng');
    const fitted = await placeOf(page);
    const width = (await getState(page)).fullSize?.width ?? 0;
    expect(width).toBeGreaterThan(200);
    await page.mouse.dblclick(fitted.x + 100, fitted.y);
    const ratio = Math.round((fitted.width * 1.5 * 100) / width);
    await expect(page.locator('#ratio')).toHaveText(`${ratio}%`);
    if (expected === 0) expected = await roughness(page);
    await expect.poll(() => roughness(page)).toBeGreaterThan(expected * 0.8);
    // A wheel may not zoom the page instead.
    await page.mouse.wheel(0, 5000);
    await expect(page.locator('#ratio')).toBeHidden();
    expect((await placeOf(page)).width).toBeCloseTo(fitted.width, 0);
  }
});

test('two fingers zoom', { tag: '@phone' }, async ({ page }) => {
  await open(page);
  await choose(page, 'white-xy.dng');
  const fitted = await placeOf(page);
  const session = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', distance?: number) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: distance
        ? [-1, 1].map((side, id) => ({ id, x: fitted.x + (side * distance) / 2, y: fitted.y }))
        : [],
    });
  await touch('touchStart', 80);
  for (const distance of [100, 130, 160]) await touch('touchMove', distance);
  await touch('touchEnd');
  const zoomed = await placeOf(page);
  expect(zoomed.width).toBeCloseTo(fitted.width * 2, 0);
  expect(zoomed.x).toBeCloseTo(fitted.x, 0);
});

test('uses WebGL2 by itself when WebGPU is missing, but not when WebGPU was asked for', async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'gpu', { value: undefined }),
  );
  await page.goto('./edit-page');
  await waitUntilIdle(page);
  const { gpu, error, recentErrors } = await getState(page);
  expect(gpu?.backend).toBe('webgl2');
  expect(error).toBeNull();
  expect(recentErrors[0]?.code).toBe('GPU_UNAVAILABLE');

  await page.goto('./edit-page?backend=webgpu');
  await waitUntilIdle(page);
  await expect(page.getByRole('alert')).toContainText('不能用這個後端');
});

test('debug:browser repeats pasted diagnostics and names the real error', async ({
  page,
}, testInfo) => {
  // Not the default of the script.
  await open(page, 'webgl2');
  await choose(page, 'white-xy.dng');
  await page.evaluate(() => {
    const { getState, setParams } = window.__anthotype;
    // Ten pixels of a patch.
    const frame = { x: 3.5 / 6, y: 3.5 / 4, width: 10 / 96, height: 10 / 64 };
    const crop = { ratio: 'free' as const, angle: 5, frame, chosen: frame };
    setParams({ ...getState().params, exposure: 1.5, crop });
  });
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
  expect(state.gpu?.backend).toBe('webgl2');
  expect(state.params).toEqual(diagnostics.params);
  // And not the whole photo.
  expect(state.size).toEqual({ width: 10, height: 10 });
  expect(state.photo?.model).toBe('Synthetic');
  expect(debug('damaged.dng').error?.code).toBe('RAW_CORRUPT');
});
