import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canRemove, closestPoint, movePoint, pointAt, removePoint } from './curve.ts';
import type { CurvePoint } from './params.ts';

const POINTS: CurvePoint[] = [
  [0, 0],
  [0.5, 0.7],
  [1, 1],
];
/** Stands for the engine. */
const evaluate = (_: unknown, inputs: number[]) => inputs.map((input) => input / 2 + 0.123_456);

test('the closest point within reach is taken', () => {
  const from = (at: number) => (point: CurvePoint) => Math.abs(point[0] - at);
  assert.equal(closestPoint(POINTS, from(0.45), 0.1), 1);
  assert.equal(closestPoint(POINTS, from(0.3), 0.1), null);
  assert.equal(closestPoint(POINTS, from(0.8), 1), 2);
});

test('a new point is on the curve', () => {
  assert.deepEqual(pointAt(POINTS, 0.25, 0.045, evaluate), {
    points: [
      [0, 0],
      [0.25, 0.2485],
      [0.5, 0.7],
      [1, 1],
    ],
    index: 1,
  });
});

test('a point that is near is used instead of a new one', () => {
  assert.deepEqual(pointAt(POINTS, 0.54, 0.045, evaluate), { points: POINTS, index: 1 });
  // Also without any reach, because points need room.
  assert.deepEqual(pointAt(POINTS, 0.51, 0, evaluate), { points: POINTS, index: 1 });
  assert.equal(pointAt(POINTS, 0.54, 0, evaluate).points.length, 4);
});

test('outside of the ends, the end is used', () => {
  const short: CurvePoint[] = [
    [0.2, 0],
    [0.8, 1],
  ];
  assert.deepEqual(pointAt(short, 0.05, 0.045, evaluate), { points: short, index: 0 });
  assert.deepEqual(pointAt(short, 0.95, 0.045, evaluate), { points: short, index: 1 });
});

test('points stay between their neighbors and in the frame', () => {
  assert.deepEqual(movePoint(POINTS, 1, [0.4, 0.2])[1], [0.4, 0.2]);
  assert.deepEqual(movePoint(POINTS, 1, [-3, 5])[1], [0.02, 1]);
  assert.deepEqual(movePoint(POINTS, 1, [3, -5])[1], [0.98, 0]);
  assert.deepEqual(movePoint(POINTS, 0, [0.9, 0.1])[0], [0.48, 0.1]);
  assert.deepEqual(movePoint(POINTS, 2, [2, 0.9])[2], [1, 0.9]);
  assert.deepEqual(POINTS[1], [0.5, 0.7]);
});

test('points that are too close already do not jump', () => {
  const close: CurvePoint[] = [
    [0, 0],
    [0.5, 0.5],
    [0.505, 0.6],
    [1, 1],
  ];
  assert.deepEqual(movePoint(close, 1, [0.5, 0.3])[1], [0.5, 0.3]);
  assert.deepEqual(movePoint(close, 2, [0.4, 0.3])[2], [0.505, 0.3]);
});

test('the ends cannot be removed', () => {
  assert.deepEqual(
    [0, 1, 2, null].map((i) => canRemove(POINTS, i)),
    [false, true, false, false],
  );
  assert.deepEqual(removePoint(POINTS, 1), [
    [0, 0],
    [1, 1],
  ]);
  assert.deepEqual(removePoint(POINTS, 2), POINTS);
});
