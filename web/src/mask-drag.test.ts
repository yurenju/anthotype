import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wholeCrop } from './crop.ts';
import {
  dragLinear,
  firstLinear,
  hitLinear,
  lineAngle,
  type LinearHandle,
  middleOf,
  placing,
} from './mask-drag.ts';
import { newLinear } from './masks.ts';
import type { Crop, MaskShape, Place } from './params.ts';
import type { Point } from './view.ts';

const photo = { width: 4000, height: 3000 };
const whole = wholeCrop(photo);
const FITTED = { scale: 1, x: 0, y: 0 };
/** The whole photo is 400 x 300 on the stage. */
const place = placing(whole, photo, { view: FITTED, fitted: { width: 400, height: 300 } });
/** From 100 pixels above the middle to 50 below it. */
const shape = newLinear([0.5, 0.5 - 1 / 3], [0.5, 0.5 + 1 / 6]);

const nearPoint = (actual: Point, x: number, y: number) =>
  assert.ok(Math.hypot(actual.x - x, actual.y - y) < 1e-6, `${actual.x}, ${actual.y}`);
const nearPlace = ([x, y]: Place, place: Place) =>
  assert.ok(Math.hypot(x - place[0], y - place[1]) < 1e-9, `${x}, ${y} instead of ${place.join()}`);
/** Both ends on the stage. */
const ends = ({ from, to }: MaskShape) => [place.toStage(from), place.toStage(to)] as const;

test('places follow the photo through flip, turns, angle, frame and zoom', () => {
  nearPoint(place.toStage([0.25, 0.5]), -100, 0);
  const on = (change: Partial<Crop>, width: number, height: number, view = FITTED) =>
    placing({ ...whole, ...change }, photo, { view, fitted: { width, height } });
  nearPoint(on({ flip: true }, 400, 300).toStage([0.25, 0.5]), 100, 0);
  // Clockwise: what was on the left is at the top.
  nearPoint(on({ turns: 1 }, 300, 400).toStage([0.25, 0.5]), 0, -100);
  // The flip comes first.
  nearPoint(on({ turns: 1, flip: true }, 300, 400).toStage([0.25, 0.5]), 0, 100);
  // A quarter of the photo, around its own middle at 0.25, 0.25.
  const frame = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
  nearPoint(on({ frame }, 400, 300).toStage([0.25, 0.5]), 0, 150);
  nearPoint(on({ frame, angle: 30 }, 400, 300).toStage([0.25, 0.5]), -75, 150 * Math.sqrt(0.75));
  nearPoint(on({}, 400, 300, { scale: 2, x: 10, y: 20 }).toStage([0.25, 0.5]), -190, 20);

  for (const change of [
    { flip: true, turns: 1, angle: 12, frame },
    { flip: false, turns: 3, angle: -31, frame },
    { flip: true, turns: 2, angle: 45, frame },
  ]) {
    const both = on(change, 150, 200, { scale: 3, x: -40, y: 15 });
    nearPlace(both.toPhoto(both.toStage([0.3, 1.2])), [0.3, 1.2]);
  }
});

test('a new gradient fades downwards in what is visible', () => {
  const frame = { x: 0.7, y: 0.4, width: 0.2, height: 0.3 };
  for (const crop of [whole, { ...whole, turns: 1, flip: true, angle: 20, frame }]) {
    const first = firstLinear(crop, photo);
    const size = { width: 400, height: 300 };
    const box = placing(crop, photo, {
      view: FITTED,
      // Of the frame, which is 600 x 1200 of 3000 x 4000 pixels.
      fitted: crop === whole ? size : { width: 600, height: 1200 },
    });
    const height = crop === whole ? 300 : 1200;
    nearPoint(box.toStage(first.from), 0, -0.3 * height);
    nearPoint(box.toStage(first.to), 0, 0.06 * height);
  }
});

test('points come before lines, and leave something between them', () => {
  const hit = (x: number, y: number, reach = 22) => hitLinear({ x, y }, shape, place, reach);
  assert.equal(hit(0, -25), 'middle');
  assert.equal(hit(20, -100), 'from');
  assert.equal(hit(0, 65), 'to');
  assert.equal(hit(180, -100), 'fromLine');
  assert.equal(hit(-180, 60), 'toLine');
  assert.equal(hit(100, -25), null);
  assert.equal(hit(0, 120), null);
  // A short one is still all there, with a finger that reaches further than it is long.
  const short = newLinear([0.5, 0.5], [0.5, 0.6]);
  assert.equal(hitLinear({ x: 0, y: 15 }, short, place, 28), 'middle');
  assert.equal(hitLinear({ x: 0, y: -8 }, short, place, 28), 'from');
  assert.equal(hitLinear({ x: 0, y: 40 }, short, place, 28), 'to');
  assert.equal(hitLinear({ x: 150, y: 15 }, short, place, 28), null);
});

const drag = (handle: LinearHandle, x: number, y: number, from = shape) =>
  dragLinear(from, handle, { x, y }, place);

test('the middle moves all of it, and stays on the photo', () => {
  const [start, end] = ends(drag('middle', 30, 40));
  nearPoint(start, 30, -60);
  nearPoint(end, 30, 90);
  nearPlace(middleOf(drag('middle', 9999, 0)), [1, middleOf(shape)[1]]);
  // One that is outside, such as after dragging an end, does not jump.
  const outside = newLinear([0.5, -1], [0.5, 0.5]);
  nearPlace(drag('middle', 0, 0, outside).from, [0.5, -1]);
  nearPlace(drag('middle', 0, -50, outside).from, [0.5, -1]);
});

test('an end changes direction and width, and snaps close to level or upright', () => {
  const [start, end] = ends(drag('from', 90, 20));
  nearPoint(start, 90, -80);
  nearPoint(end, 0, 50);
  // 5 of 150 pixels are 1.9 degrees.
  const [level] = ends(drag('from', 5, 0));
  nearPoint(level, 0, 50 - Math.hypot(5, 150));
  // 8 are 3 degrees.
  nearPoint(ends(drag('from', 8, 0))[0], 8, -100);
  // Never without a length, whatever the finger does. 1.2% of 400 pixels.
  const [from, to] = ends(drag('to', 0, -150));
  nearPoint(from, 0, -100);
  assert.ok(Math.abs(Math.hypot(to.x - from.x, to.y - from.y) - 4.8) < 1e-6);
});

test('a line only changes the width', () => {
  const [start, end] = ends(drag('fromLine', 70, 30));
  nearPoint(start, 0, -70);
  nearPoint(end, 0, 50);
  nearPoint(ends(drag('toLine', -70, 30))[1], 0, 80);
  // Not past the other line.
  nearPoint(ends(drag('fromLine', 0, 500))[0], 0, 45.2);
  nearPoint(ends(drag('toLine', 0, -500))[1], 0, -95.2);
});

test('the angle is that of the lines on the screen', () => {
  assert.equal(lineAngle(shape, place), 0);
  assert.equal(lineAngle(newLinear([0.8, 0.5], [0.2, 0.5]), place), 90);
  assert.equal(lineAngle(newLinear([0.2, 0.5], [0.8, 0.5]), place), -90);
  assert.equal(Math.abs(lineAngle(newLinear([0.5, 0.8], [0.5, 0.2]), place)), 180);
});
