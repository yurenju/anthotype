import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectRows } from './avif.ts';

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
