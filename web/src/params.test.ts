import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeParams, customLight, defaultParams } from './params.ts';

test('the sliders start from the shot, inside the range of the engine', () => {
  const params = defaultParams();
  const candle = { temperature: 1900, tint: -170 };
  assert.deepEqual(customLight(params, candle), { temperature: 2000, tint: -150 });
  const daylight = { temperature: 5503.7, tint: 9.2 };
  assert.deepEqual(customLight(params, daylight), daylight);
});

test('a custom light replaces the shot', () => {
  const light = { temperature: 4000, tint: 5 };
  const params = { ...defaultParams(), whiteBalance: { mode: 'custom' as const, ...light } };
  assert.deepEqual(customLight(params, { temperature: 6000, tint: 0 }), light);
});

test('what is missing in parameters from outside is no edit, as for the engine', () => {
  const { sharpen, ...rest } = defaultParams();
  assert.equal(sharpen, 40);
  assert.equal(completeParams(rest).sharpen, 0);
  assert.deepEqual(completeParams(defaultParams()), defaultParams());
});
