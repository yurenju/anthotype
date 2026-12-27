import assert from 'node:assert/strict';
import { test } from 'node:test';
import { histogramPath } from './histogram.ts';

const heights = (path: string) =>
  [...path.matchAll(/L[\d.]+ ([\d.]+)/g)].slice(0, -1).map(([, y]) => 1 - Number(y));

test('the shape is not flattened by two very full bins', () => {
  assert.deepEqual(heights(histogramPath(new Uint32Array([1000, 10, 5, 900]))), [1, 1, 0.5, 1]);
});

test('few and no pixels still give a shape', () => {
  assert.deepEqual(heights(histogramPath(new Uint32Array([0, 8, 0, 0]))), [0, 1, 0, 0]);
  assert.deepEqual(heights(histogramPath(new Uint32Array([0, 0]))), [0, 0]);
});
