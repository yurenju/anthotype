import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  completeParams,
  customLight,
  DEFAULT_CROP,
  defaultParams,
  knowsParams,
  sameParams,
} from './params.ts';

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

test('stored parameters are the same as before, whatever is missing and in which order', () => {
  const params = {
    ...defaultParams(),
    whiteBalance: { mode: 'custom' as const, temperature: 4000, tint: 5 },
    crop: { ...DEFAULT_CROP, angle: 2, frame: { x: 0.1, y: 0.2, width: 0.5, height: 0.6 } },
  };
  const reverse = (value: unknown): unknown =>
    typeof value === 'object' && value && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value)
            .toReversed()
            .map(([name, field]) => [name, reverse(field)]),
        )
      : value;
  assert.ok(sameParams(completeParams(reverse(params) as typeof params), params));
  const { crop } = completeParams({ version: 1, crop: { angle: 2 } });
  assert.deepEqual(crop, { ...DEFAULT_CROP, angle: 2 });
});

test('what a newer version has added is noticed at any depth', () => {
  const params = { ...defaultParams(), crop: DEFAULT_CROP };
  assert.ok(knowsParams(params));
  assert.ok(knowsParams({ version: 1 }));
  assert.ok(knowsParams({ ...params, crop: null }));
  for (const newer of [
    { ...params, version: 2 },
    { ...params, masks: [] },
    { ...params, curve: { ...params.curve, luma: [] } },
    { ...params, crop: { ...DEFAULT_CROP, frame: { ...DEFAULT_CROP.frame, skew: 1 } } },
    { ...params, colorMix: { ...params.colorMix, teal: { hue: 1 } } },
    { ...params, crop: { ...DEFAULT_CROP, ratio: '2:1' } },
    { ...params, whiteBalance: { mode: 'auto' } },
    null,
  ]) {
    assert.ok(!knowsParams(newer), JSON.stringify(newer));
  }
});

test('a mix from outside gets its missing colors and values, in the usual order', () => {
  const { colorMix, ...old } = defaultParams();
  assert.equal(Object.keys(colorMix).length, 8);
  assert.ok(sameParams(completeParams(old), defaultParams()));
  // Another order would look like an edit.
  const mixed = { magenta: { luminance: 0, hue: 0 }, blue: { luminance: -20, hue: 0 }, red: {} };
  const expected = {
    ...defaultParams(),
    colorMix: { ...colorMix, blue: { hue: 0, saturation: 0, luminance: -20 } },
  };
  assert.ok(sameParams(completeParams({ ...old, colorMix: mixed }), expected));
});
