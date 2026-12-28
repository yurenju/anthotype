import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addMask,
  changeMask,
  changeShape,
  copyMask,
  coverage,
  findMask,
  maskAdjustments,
  maskName,
  newLinear,
  newRadial,
  removeMask,
  roomFor,
  shapeName,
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
  const one = { masks: 1, shapes: 1 };
  assert.equal(roomFor(withMasks(...ids.slice(1)), one), 'yes');
  const full = changeMask(withMasks(...ids), '3', { enabled: false });
  assert.equal(roomFor(full, one), 'masks');
  assert.equal(roomFor(full, { masks: 0, shapes: 16 }), 'yes');
});

test('there can be 32 shapes in all masks together', () => {
  const shapes = Array.from({ length: 30 }, () => shape);
  const params = changeMask(withMasks('a', 'b'), 'a', { shapes });
  assert.equal(roomFor(params, { masks: 0, shapes: 1 }), 'yes');
  assert.equal(roomFor(params, { masks: 1, shapes: 1 }), 'yes');
  assert.equal(roomFor(params, { masks: 1, shapes: 2 }), 'shapes');
});

test('later shapes are changed and removed on their own, and have names', () => {
  const circle = {
    ...newRadial({ center: [0.5, 0.5], radius: [0.2, 0.2], angle: 0 }),
    op: 'subtract' as const,
  };
  const params = changeMask(withMasks('a', 'b'), 'b', { shapes: [shape, circle, shape] });
  const mask = findMask(params, 'b');
  assert.ok(mask);
  assert.deepEqual(
    [0, 1, 2].map((part) => shapeName(mask, part)),
    ['線性 2', '線性 2 減去的圓形', '線性 2 增加的線性'],
  );
  const inverted = { ...circle, invert: true };
  const changed = changeShape(params, 'b', 1, inverted);
  assert.deepEqual(findMask(changed, 'b')?.shapes, [shape, inverted, shape]);
  assert.deepEqual(findMask(changeShape(params, 'b', 1), 'b')?.shapes, [shape, shape]);
  assert.equal(findMask(changed, 'a'), findMask(params, 'a'));
});

test('a copy has the same values and a number of its own', () => {
  const params = changeMask(withMasks('a', 'b'), 'a', { enabled: false });
  const [mask] = params.masks;
  assert.ok(mask);
  const moved = newLinear([0.6, 0.3], [0.6, 0.7]);
  const copied = copyMask(params, 'c', mask, [moved]);
  assert.deepEqual(copied.masks.at(-1), { ...mask, id: 'c', number: 3, shapes: [moved] });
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
  const light = { kind: 'raw' as const, temperature: 5000, tint: 0 };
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

test('the small picture combines shapes in their order', () => {
  const photo = { width: 100, height: 100 };
  // At the place that is looked at, there is 0.5 of the first and all of the others.
  const line = newLinear([0.5, 0], [0.5, 1]);
  const circle = newRadial({ center: [0.5, 0.5], radius: [0.1, 0.1], angle: 0 });
  const less = { ...circle, op: 'subtract' as const };
  const [mask] = withMasks('a').masks;
  assert.ok(mask);
  const at = (...shapes: (typeof line | typeof circle)[]) =>
    coverage({ ...mask, shapes }, photo, [0.5, 0.5]);
  assert.equal(at(line, line), 0.75);
  assert.equal(at(line, { ...line, op: 'subtract' }), 0.25);
  assert.equal(at(line, less), 0);
  assert.equal(at(line, less, circle), 1);
  assert.equal(at(line, circle, less), 0);
  assert.equal(at(line, { ...less, invert: true }), 0.5);
});
