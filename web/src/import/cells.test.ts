import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutCells } from './cells.ts';

const PHONE = { width: 390, height: 600 };
const COMPUTER = { width: 1366, height: 600 };

test('of thousands of photos, only those near the screen exist', () => {
  for (const [size, isDesktop] of [
    [PHONE, false],
    [COMPUTER, true],
  ] as const) {
    const { height } = layoutCells(3000, { ...size, top: 0 }, isDesktop);
    for (const top of [0, height / 2, height - size.height]) {
      const { start, end, side, placeOf } = layoutCells(3000, { ...size, top }, isDesktop);
      assert.ok(end - start < 200, `${end - start} at ${top}`);
      // Nothing that is on the screen is left out.
      assert.ok(start === 0 || placeOf(start).top <= top);
      assert.ok(end === 3000 || placeOf(end - 1).top + side >= top + size.height);
    }
  }
});

test('a phone has three columns that fill its width', () => {
  const { side, placeOf } = layoutCells(4, { ...PHONE, top: 0 }, false);
  assert.equal(Math.round(placeOf(2).left + side + 2), PHONE.width);
  assert.deepEqual(placeOf(3), { left: 2, top: 2 + side + 2 });
});

test('a few photos on a narrow window still have a place', () => {
  const { start, end, height, side } = layoutCells(1, { width: 100, height: 600, top: 0 }, true);
  assert.deepEqual([start, end, side, height], [0, 1, 92, 100]);
});
