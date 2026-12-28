import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  completeParams,
  customLight,
  DEFAULT_CROP,
  defaultParams,
  initialParams,
  knowsParams,
  sameParams,
} from './params.ts';

test('the sliders start from the shot, inside the range of the engine', () => {
  const params = defaultParams();
  const candle = { temperature: 1900, tint: -170 };
  assert.deepEqual(customLight(params, { kind: 'raw', ...candle }), {
    temperature: 2000,
    tint: -150,
  });
  const daylight = { temperature: 5503.7, tint: 9.2 };
  assert.deepEqual(customLight(params, { kind: 'raw', ...daylight }), daylight);
});

test('a custom light replaces the shot', () => {
  const light = { temperature: 4000, tint: 5 };
  const params = { ...defaultParams(), whiteBalance: { mode: 'custom' as const, ...light } };
  assert.deepEqual(customLight(params, { kind: 'raw', temperature: 6000, tint: 0 }), light);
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

const mask = {
  id: 'a',
  number: 2,
  enabled: true,
  shapes: [{ kind: 'linear' as const, from: [0.5, 0.2] as const, to: [0.5, 0.6] as const }],
  amounts: { exposure: -1 },
};

test('a mask from outside gets its missing fields, in the usual order', () => {
  const [completed] = completeParams({ version: 1, masks: [mask] }).masks;
  assert.deepEqual(Object.entries(completed ?? {}).slice(0, 3), [
    ['id', 'a'],
    ['number', 2],
    ['enabled', true],
  ]);
  const [shape] = completed?.shapes ?? [];
  assert.deepEqual(Object.keys(shape ?? {}), ['op', 'invert', 'kind', 'from', 'to']);
  assert.equal(shape?.op, 'add');
  assert.equal(completed?.amounts.exposure, -1);
  assert.equal(completed?.amounts.dehaze, 0);
  assert.equal(Object.keys(completed?.amounts ?? {}).length, 12);
  // Another order would look like an edit.
  const { id, ...rest } = mask;
  const other = completeParams({ version: 1, masks: [{ ...rest, id }] });
  assert.ok(sameParams(other, completeParams({ version: 1, masks: [mask] })));
  // What was stored before there were masks has none, and is no edit.
  const { masks, ...old } = defaultParams();
  assert.deepEqual(masks, []);
  assert.ok(sameParams(completeParams(old), defaultParams()));
});

test('an ellipse from outside gets its missing fields, in the usual order', () => {
  const ellipse = {
    kind: 'radial' as const,
    radius: [0.2, 0.1] as const,
    center: [0.4, 0.5] as const,
  };
  const { masks } = completeParams({ masks: [{ ...mask, shapes: [ellipse] }] });
  assert.deepEqual(Object.entries(masks[0]?.shapes[0] ?? {}), [
    ['op', 'add'],
    ['invert', false],
    ['kind', 'radial'],
    ['center', [0.4, 0.5]],
    ['radius', [0.2, 0.1]],
    ['angle', 0],
    ['softness', 50],
  ]);
  assert.ok(knowsParams({ version: 1, masks }));
  assert.ok(
    knowsParams({ version: 1, masks: [{ ...mask, shapes: [{ ...ellipse, invert: true }] }] }),
  );
});

test('masks that only a newer version understands are noticed', () => {
  const [shape] = mask.shapes;
  const knows = (...masks: unknown[]) => knowsParams({ version: 1, masks });
  assert.ok(knows());
  assert.ok(knows(...completeParams({ masks: [mask] }).masks));
  assert.ok(knows(...Array.from({ length: 16 }, () => mask)));
  const less = { ...shape, op: 'subtract' };
  assert.ok(knows({ ...mask, shapes: [shape, ...Array.from({ length: 31 }, () => less)] }));
  for (const newer of [
    { ...mask, name: 'sky' },
    { ...mask, amounts: { ...mask.amounts, vibrance: 1 } },
    { ...mask, shapes: [] },
    { ...mask, shapes: [{ ...shape, kind: 'star' }] },
    { ...mask, shapes: [{ ...shape, kind: 'radial' }] },
    { ...mask, shapes: [{ ...shape, op: 'subtract' }] },
    { ...mask, shapes: [shape, { ...shape, op: 'cut' }] },
    { ...mask, shapes: Array.from({ length: 33 }, () => shape) },
    { ...mask, shapes: [{ ...shape, softness: 50 }] },
    null,
  ]) {
    assert.ok(!knows(newer), JSON.stringify(newer));
  }
  assert.ok(!knows(...Array.from({ length: 17 }, () => mask)));
  // Too many only together.
  const many = { ...mask, shapes: Array.from({ length: 17 }, () => shape) };
  assert.ok(knows(many) && !knows(many, many));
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

test('the white balance of an image is stored and comes back', () => {
  const whiteBalance = { mode: 'relative' as const, temperature: -30, tint: 12 };
  const params = { ...initialParams('image'), whiteBalance };
  assert.ok(knowsParams(JSON.parse(JSON.stringify(params))));
  assert.deepEqual(completeParams(params), params);
});
