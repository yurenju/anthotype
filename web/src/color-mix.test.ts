import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedColors, mixAdjustment, pulledColors } from './color-mix.ts';
import { defaultParams } from './params.ts';

const asShot = { kind: 'raw' as const, temperature: 5500, tint: 0 };

test('one amount of one color changes, and nothing else', () => {
  const luminance = mixAdjustment('blue', 'luminance');
  const params = luminance.set(defaultParams(), -20, asShot);
  assert.equal(luminance.get(params, asShot), -20);
  assert.deepEqual(params, {
    ...defaultParams(),
    colorMix: {
      ...defaultParams().colorMix,
      blue: { hue: 0, saturation: 0, luminance: -20 },
    },
  });
  assert.deepEqual(luminance.set(params, 0, asShot), defaultParams());
});

test('colors count as changed until all of their amounts are back at 0', () => {
  let params = defaultParams();
  assert.deepEqual(changedColors(params.colorMix), []);
  params = mixAdjustment('magenta', 'hue').set(params, 5, asShot);
  params = mixAdjustment('green', 'saturation').set(params, -5, asShot);
  params = mixAdjustment('green', 'luminance').set(params, 5, asShot);
  assert.deepEqual(changedColors(params.colorMix), ['green', 'magenta']);
  params = mixAdjustment('green', 'luminance').set(params, 0, asShot);
  assert.deepEqual(changedColors(params.colorMix), ['green', 'magenta']);
  params = mixAdjustment('green', 'saturation').set(params, 0, asShot);
  assert.deepEqual(changedColors(params.colorMix), ['magenta']);
});

test('the ends of a hue are the colors next to it, all the way around', () => {
  const colors = (color: 'red' | 'green' | 'magenta') =>
    mixAdjustment(color, 'hue').gradient?.match(/--mix-\w+/g);
  assert.deepEqual(colors('green'), ['--mix-yellow', '--mix-green', '--mix-aqua']);
  assert.deepEqual(colors('red'), ['--mix-magenta', '--mix-red', '--mix-orange']);
  assert.deepEqual(colors('magenta'), ['--mix-purple', '--mix-magenta', '--mix-red']);
});

test('a pull takes up to three colors, but none that a place has little of', () => {
  const none = { red: 0, orange: 0, yellow: 0, green: 0, aqua: 0, blue: 0, purple: 0, magenta: 0 };
  assert.deepEqual(pulledColors({ ...none, yellow: 0.2, green: 0.4, aqua: 0.05 }), [
    { color: 'green', share: 1 },
    { color: 'yellow', share: 0.5 },
  ]);
  const many = pulledColors({ ...none, red: 0.2, orange: 0.24, blue: 0.21, purple: 0.19 });
  assert.deepEqual(
    many.map(({ color }) => color),
    ['orange', 'blue', 'red'],
  );
  // A gray wall with some noise.
  assert.deepEqual(pulledColors({ ...none, orange: 0.03, blue: 0.02 }), []);
});
