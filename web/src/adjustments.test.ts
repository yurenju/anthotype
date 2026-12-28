import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Adjustment, COLOR, DETAIL, LIGHT, snap } from './adjustments.ts';
import { type AsShot, defaultParams, initialParams } from './params.ts';

const asShot: AsShot = { kind: 'raw', temperature: 5503.7, tint: 9.2 };
const image: AsShot = { kind: 'image', temperature: 0, tint: 0 };
const find = (id: string, { kind } = asShot) =>
  [...LIGHT, ...COLOR[kind], ...DETAIL].find((adjustment) => adjustment.id === id) as Adjustment;

test('values stay on the steps and inside the range', () => {
  assert.equal(snap(find('exposure'), 0.149), 0.15);
  assert.equal(snap(find('exposure'), 7), 5);
  assert.equal(snap(find('temperature'), 5503.7), 5500);
});

test('values show their sign, and zero has none', () => {
  const { format } = find('exposure');
  assert.deepEqual([0.85, -1, 0, -0.001].map(format), ['+0.85', '-1.00', '0.00', '0.00']);
});

test('denoising goes from none to 100 and has no sign', () => {
  const denoise = find('denoise');
  assert.equal(denoise.initial(asShot), 0);
  assert.equal(snap(denoise, -20), 0);
  assert.equal(snap(denoise, 130), 100);
  assert.equal(denoise.format(60), '60');
});

test('sharpening starts at 40 for a RAW and goes back there', () => {
  const sharpen = find('sharpen');
  const changed = sharpen.set(defaultParams(), 0, asShot);
  assert.equal(sharpen.get(changed, asShot), 0);
  assert.equal(sharpen.initial(asShot), 40);
  assert.deepEqual(sharpen.set(changed, sharpen.initial(asShot), asShot), defaultParams());
});

test('moving one slider of the light keeps the other', () => {
  const params = find('temperature').set(defaultParams(), 7000, asShot);
  assert.deepEqual(params.whiteBalance, { mode: 'custom', temperature: 7000, tint: 9.2 });
});

test('both sliders back at the shot means no edit', () => {
  const [temperature, tint] = [find('temperature'), find('tint')];
  let params = temperature.set(defaultParams(), 7000, asShot);
  params = tint.set(params, 20, asShot);
  params = temperature.set(params, temperature.initial(asShot), asShot);
  assert.equal(params.whiteBalance.mode, 'custom');
  params = tint.set(params, tint.initial(asShot), asShot);
  assert.deepEqual(params, defaultParams());
});

test('an image has no light, so its sliders count from zero', () => {
  const temperature = find('temperature', image);
  const start = initialParams('image');
  assert.deepEqual(
    [temperature.min, temperature.max, temperature.get(start, image)],
    [-100, 100, 0],
  );
  assert.equal(temperature.format(20), '+20');
  const warmer = temperature.set(start, 20, image);
  assert.deepEqual(warmer.whiteBalance, { mode: 'relative', temperature: 20, tint: 0 });
  assert.equal(temperature.get(warmer, image), 20);
  assert.deepEqual(temperature.set(warmer, 0, image), start);
});

test('sharpening starts at 0 for an image', () => {
  assert.equal(find('sharpen').initial(image), 0);
  assert.equal(initialParams('image').sharpen, 0);
});
