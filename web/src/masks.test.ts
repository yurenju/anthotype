import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addMask,
  changeMask,
  coverage,
  findMask,
  isFull,
  maskAdjustments,
  maskName,
  newLinear,
  newRadial,
  removeMask,
} from './masks.ts';
import { defaultParams, type Params } from './params.ts';

const shape = newLinear([0.5, 0.2], [0.5, 0.6]);
const withMasks = (...ids: string[]): Params =>
  ids.reduce((params, id) => addMask(params, id, shape), defaultParams());
const names = ({ masks }: Params) => masks.map(maskName);

test('a new mask gets the number after the largest, and the others keep theirs', () => {
  const params = withMasks('a', 'b', 'c');
  assert.deepEqual(names(params), ['線性 1', '線性 2', '線性 3']);
  const fewer = removeMask(params, 'b');
  assert.deepEqual(names(fewer), ['線性 1', '線性 3']);
  assert.deepEqual(names(addMask(fewer, 'd', shape)), ['線性 1', '線性 3', '線性 4']);
});

test('gradients and circles are counted on their own', () => {
  const circle = newRadial({ center: [0.5, 0.5], radius: [0.2, 0.2], angle: 0 });
  const params = addMask(addMask(withMasks('a', 'b'), 'c', circle), 'd', circle);
  assert.deepEqual(names(params), ['線性 1', '線性 2', '圓形 1', '圓形 2']);
  assert.deepEqual(names(addMask(params, 'e', shape)).at(-1), '線性 3');
});

test('there can be 16 masks, also when they are off', () => {
  const ids = Array.from({ length: 16 }, (_, i) => `${i}`);
  assert.equal(isFull(withMasks(...ids.slice(1))), false);
  assert.equal(isFull(changeMask(withMasks(...ids), '3', { enabled: false })), true);
});

test('a slider changes one amount of one mask, and names it', () => {
  const params = withMasks('a', 'b');
  const groups = (['light', 'color', 'effects'] as const).map((group) =>
    maskAdjustments('b', '線性 2', group),
  );
  assert.deepEqual(
    groups.map((group) => group.map(({ label }) => label).join(' ')),
    ['曝光 對比 亮部 陰影 白色 黑色', '色溫 色調 飽和度', '紋理 清晰度 去朦朧'],
  );
  const light = { temperature: 5000, tint: 0 };
  for (const adjustment of groups.flat()) {
    const next = adjustment.set(params, -3, light);
    assert.equal(adjustment.get(next, light), -3);
    assert.equal(findMask(next, 'a'), findMask(params, 'a'));
    const amounts = Object.values(findMask(next, 'b')?.amounts ?? {});
    assert.equal(amounts.filter((amount) => amount !== 0).length, 1);
  }
  const [exposure] = groups[0] ?? [];
  assert.equal(`${exposure?.name} ${exposure?.format(-1)}`, '線性 2 曝光 -1.00');
  // Such as after undo, with the slider still there.
  assert.equal(exposure?.set(defaultParams(), 1, light).masks.length, 0);
});

test('the small picture fades by pixels, and not by shares', () => {
  const [mask] = addMask(defaultParams(), 'a', newLinear([0, 0], [1, 1])).masks;
  assert.ok(mask);
  const photo = { width: 200, height: 100 };
  assert.equal(coverage(mask, photo, [-0.1, 0]), 1);
  assert.equal(coverage(mask, photo, [0.5, 0.5]), 0.5);
  assert.equal(coverage(mask, photo, [1.1, 1]), 0);
  // The corner is 200 * 200 of 200² + 100² along the line, which is 0.8.
  assert.ok(Math.abs(coverage(mask, photo, [1, 0]) - (1 - 0.8 ** 2 * (3 - 1.6))) < 1e-9);
});

test('the small picture has ellipses, and inverted shapes', () => {
  const photo = { width: 200, height: 100 };
  // 40 x 20 pixels, standing upright.
  const ellipse = {
    ...newRadial({ center: [0.5, 0.5], radius: [0.2, 0.1], angle: 90 }),
    softness: 50,
  };
  const [mask] = addMask(defaultParams(), 'a', ellipse).masks;
  assert.ok(mask);
  const near = (place: readonly [number, number], expected: number, of = mask) =>
    assert.ok(Math.abs(coverage(of, photo, place) - expected) < 1e-9, place.join());
  near([0.5, 0.5], 1);
  near([0.5, 0.5 + 0.2], 1);
  // Three quarters of the way to the edge are in the middle of the fading.
  near([0.5, 0.5 + 0.3], 0.5);
  near([0.5 + 0.075, 0.5], 0.5);
  near([0.5 + 0.11, 0.5], 0);
  const inverted = { ...mask, shapes: [{ ...ellipse, invert: true }] };
  near([0.5, 0.5], 0, inverted);
  near([0.5 + 0.11, 0.5], 1, inverted);
});
