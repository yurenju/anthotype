import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectRows, decodeAvif } from './avif.ts';

test('a picture is the same, however many rows are read at once', () => {
  const [width, height] = [3, 5];
  // Each number is its own place, and the opacity is 255.
  const rgba = Array.from({ length: width * height * 4 }, (_, i) => (i % 4 === 3 ? 255 : i));
  const expected = rgba.filter((_, i) => i % 4 !== 3);
  for (const piece of [1, 3, 7, 100]) {
    const read = (top: number, rows: number) =>
      new Uint8ClampedArray(rgba.slice(top * width * 4, (top + rows) * width * 4));
    assert.deepEqual([...collectRows(width, height, read, piece)], expected, `${piece}`);
  }
});

/** A browser that decodes to one black pixel for each opacity, in a row. */
function browserWith(size: { width: number; height: number }, opacities: number[] = []) {
  let closed = 0;
  let canvas: number[] = [];
  const context = {
    fillStyle: '',
    fillRect: () => {
      assert.equal(context.fillStyle, '#fff');
      canvas = opacities.map(() => 255);
    },
    drawImage: () => {
      canvas = opacities.map((opacity, i) => (canvas[i] ?? 0) * (1 - opacity));
    },
    getImageData: () => ({
      data: new Uint8ClampedArray(canvas.flatMap((v) => [v, v, v, 255])),
      colorSpace: 'srgb',
    }),
  };
  Object.assign(globalThis, {
    createImageBitmap: async () => ({ ...size, close: () => closed++ }),
    OffscreenCanvas: class {
      getContext = () => context;
    },
  });
  return { closed: () => closed };
}

const file = new Uint8Array();

test('transparent parts of an AVIF are white', async () => {
  const browser = browserWith({ width: 3, height: 1 }, [0, 1, 0.4]);
  const { samples, isP3 } = await decodeAvif(file);
  assert.deepEqual([...samples], [255, 255, 255, 0, 0, 0, 153, 153, 153]);
  // This one is too old to give other colors.
  assert.equal(isP3, false);
  assert.equal(browser.closed(), 1);
});

test('an AVIF that the browser cannot open is not called damaged', async () => {
  Object.assign(globalThis, { createImageBitmap: () => Promise.reject(new Error('no')) });
  await assert.rejects(decodeAvif(file), { code: 'IMAGE_NOT_DECODED' });
  const browser = browserWith({ width: 65_535, height: 65_535 });
  await assert.rejects(decodeAvif(file), { code: 'IMAGE_TOO_LARGE' });
  assert.equal(browser.closed(), 1);
});
