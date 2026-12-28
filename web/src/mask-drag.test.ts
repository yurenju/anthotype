import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wholeCrop } from './crop.ts';
import {
  dragLinear,
  dragRadial,
  ellipseAngle,
  firstLinear,
  firstPart,
  firstRadial,
  hitLinear,
  hitRadial,
  lineAngle,
  type LinearHandle,
  middleOf,
  movedAside,
  onEllipse,
  placing,
  type RadialHandle,
  radialPoints,
} from './mask-drag.ts';
import { newLinear, newRadial } from './masks.ts';
import type { Crop, LinearShape, Place } from './params.ts';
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
const ends = ({ from, to }: LinearShape) => [place.toStage(from), place.toStage(to)] as const;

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

/** 120 x 60 pixels to each side on the stage, which has 400 for the long side. */
const ellipse = newRadial({ center: [0.5, 0.5], radius: [0.3, 0.15], angle: 0 });

test('a new circle is in the middle of the picture, with its handle upwards', () => {
  const frame = { x: 0.7, y: 0.4, width: 0.2, height: 0.3 };
  for (const crop of [
    whole,
    { ...whole, flip: true },
    { ...whole, turns: 1, flip: true, angle: 20, frame },
    { ...whole, turns: 2, angle: -20, frame },
  ]) {
    const { width, height } =
      crop.turns === 1 ? { width: 600, height: 1200 } : { width: 800, height: 900 };
    const fitted = crop.frame === frame ? { width, height } : { width: 4000, height: 3000 };
    const box = placing(crop, photo, { view: FITTED, fitted });
    const circle = newRadial(firstRadial(crop, photo));
    const { middle, top, right, turn } = radialPoints(circle, box);
    const radius = 0.26 * Math.min(fitted.width, fitted.height);
    nearPoint(middle, 0, 0);
    nearPoint(top, 0, -radius);
    nearPoint(turn, 0, -radius - 34);
    assert.ok(Math.abs(Math.abs(right.x) - radius) < 1e-6);
  }
});

test('an ellipse is drawn where it applies', () => {
  nearPoint(onEllipse(ellipse, place, 0), 120, 0);
  nearPoint(onEllipse(ellipse, place, 90), 0, 60);
  nearPoint(onEllipse(ellipse, place, 180, 0.5), -60, 0);
  const turned = { ...ellipse, angle: 90 };
  nearPoint(onEllipse(turned, place, 0), 0, 120);
  nearPoint(radialPoints(turned, place).turn, 94, 0);
});

test('points of an ellipse come before its inside', () => {
  const hit = (x: number, y: number, reach = 22) => hitRadial({ x, y }, ellipse, place, reach);
  assert.equal(hit(5, 5), 'middle');
  assert.equal(hit(125, 0), 'right');
  assert.equal(hit(-115, 5), 'left');
  assert.equal(hit(0, 62), 'bottom');
  assert.equal(hit(0, -62), 'top');
  assert.equal(hit(0, -96), 'turn');
  assert.equal(hit(60, 30), 'inside');
  // Inside of the rectangle around it, but not of the ellipse.
  assert.equal(hit(95, 45), null);
});

const pull = (handle: RadialHandle, x: number, y: number, from = ellipse) =>
  dragRadial(from, handle, { x, y }, place);

test('an ellipse moves, and stays on the photo', () => {
  for (const handle of ['middle', 'inside'] as const) {
    nearPlace(pull(handle, 40, 30).center, [0.6, 0.6]);
    nearPlace(pull(handle, 0, 999).center, [0.5, 1]);
  }
});

test('a side changes one radius, and snaps to a circle', () => {
  const near = (actual: readonly number[], expected: number[]) =>
    actual.forEach((value, i) =>
      assert.ok(Math.abs(value - (expected[i] ?? 0)) < 1e-9, actual.join()),
    );
  near(pull('right', 20, 50).radius, [0.35, 0.15]);
  near(pull('left', 20, 0).radius, [0.25, 0.15]);
  near(pull('bottom', 0, 20).radius, [0.3, 0.2]);
  near(pull('top', 0, 20).radius, [0.3, 0.1]);
  // 118 of 120 pixels.
  near(pull('top', 0, -58).radius, [0.3, 0.3]);
  near(pull('top', 0, -50).radius, [0.3, 0.275]);
  // Never without a size.
  near(pull('right', -120, 0).radius, [0.012, 0.15]);
  near(pull('left', 260, 0).radius, [0.012, 0.15]);
  // Along its own axes.
  near(pull('right', 0, 20, { ...ellipse, angle: 90 }).radius, [0.35, 0.15]);
});

test('the point outside turns an ellipse, and snaps close to level or upright', () => {
  const { turn } = radialPoints(ellipse, place);
  const to = (x: number, y: number, from = ellipse) => pull('turn', x - turn.x, y - turn.y, from);
  assert.ok(Math.abs(to(80, -80).angle - 45) < 1e-9);
  assert.ok(Math.abs(to(-80, -80).angle + 45) < 1e-9);
  assert.ok(Math.abs(to(80, -2).angle - 90) < 1e-9);
  assert.ok(Math.abs(to(1, -90).angle) < 1e-9);
  assert.equal(ellipseAngle(to(80, -80), place), 45);
  assert.equal(ellipseAngle(to(-80, 80), place), 45);
  // Level is one number, whichever way it was turned.
  assert.equal(ellipseAngle(to(80, 0), place), 90);
  assert.equal(ellipseAngle(to(-80, 0), place), 90);
  assert.equal(ellipseAngle(to(-80, 5), place), 86);
});

test('the point that turns an ellipse stays on the picture', () => {
  // The top is 10 pixels below the edge of the picture, which is 300 high.
  const high = { ...ellipse, center: [0.5, 80 / 300 - 10 / 300] as const };
  const { top, turn } = radialPoints(high, place);
  nearPoint(top, 0, -140);
  nearPoint(turn, 0, -114);
  // The top is outside. It is at the edge then.
  const large = { ...ellipse, radius: [0.3, 0.6] as const };
  nearPoint(radialPoints(large, place).turn, 0, -138);
});

test('the inside of an ellipse moves the photo when it is enlarged', () => {
  const large = placing(whole, photo, {
    view: { scale: 2, x: 0, y: 0 },
    fitted: { width: 400, height: 300 },
  });
  assert.equal(hitRadial({ x: 60, y: 30 }, ellipse, large, 22), null);
  assert.equal(hitRadial({ x: 5, y: 5 }, ellipse, large, 22), 'middle');
});

test('every handle of an ellipse stays under the finger in a turned picture', () => {
  const frame = { x: 0.5, y: 0.5, width: 0.4, height: 0.4 };
  for (const change of [
    { flip: true, turns: 0, angle: 0 },
    { flip: true, turns: 1, angle: 12 },
    { flip: false, turns: 3, angle: -31 },
  ]) {
    const view = { scale: 2, x: 30, y: -20 };
    const crop = { ...whole, ...change, frame };
    const box = placing(crop, photo, { view, fitted: { width: 300, height: 300 } });
    const shape = { ...ellipse, angle: 25 };
    const before = radialPoints(shape, box);
    for (const handle of ['middle', 'right', 'bottom', 'left', 'top', 'turn'] as const) {
      const [from, middle] = [before[handle], before.middle];
      // Outwards, except for the one that turns, which goes around.
      const away = { x: from.x - middle.x, y: from.y - middle.y };
      const by =
        handle === 'turn'
          ? {
              x: away.x * 0.8 - away.y * 0.6 - away.x,
              y: away.y * 0.8 + away.x * 0.6 - away.y,
            }
          : { x: away.x * 0.3 + (handle === 'middle' ? 25 : 0), y: away.y * 0.3 };
      const after = radialPoints(dragRadial(shape, handle, by, box), box)[handle];
      const to = { x: from.x + by.x, y: from.y + by.y };
      // The one that turns can be further out or in, but in the same direction.
      const far = Math.hypot(after.x - middle.x, after.y - middle.y);
      const share = far / Math.hypot(to.x - middle.x, to.y - middle.y);
      nearPoint(
        after,
        handle === 'turn' ? middle.x + (to.x - middle.x) * share : to.x,
        handle === 'turn' ? middle.y + (to.y - middle.y) * share : to.y,
      );
    }
  }
});

test('a new part lies beside its mask, except for a circle to take away from a circle', () => {
  const circleAt = (center: Place) => newRadial({ center, radius: [0.2, 0.2], angle: 0 });
  const middle = (op: 'add' | 'subtract', main: Parameters<typeof firstPart>[2]) => {
    const part = firstPart('radial', op, main, whole, photo);
    assert.ok(part.kind === 'radial');
    assert.equal(part.op, op);
    // 48 of 300 pixels, as a share of the long side.
    assert.deepEqual(
      part.radius.map((radius) => Math.round(radius * 1000)),
      [120, 120],
    );
    return place.toStage(part.center);
  };
  nearPoint(middle('subtract', circleAt([0.25, 0.5])), -100, 0);
  nearPoint(middle('add', circleAt([0.25, 0.5])), -100 + 84, 0);
  nearPoint(middle('add', circleAt([0.75, 0.5])), 100 - 84, 0);
  // Still in the photo when the mask is not.
  nearPoint(middle('subtract', circleAt([-1, 0.5])), -200, 0);
  nearPoint(middle('subtract', shape), 84, -45);
  const line = firstPart('linear', 'subtract', shape, whole, photo);
  assert.ok(line.kind === 'linear' && line.op === 'subtract');
  nearPoint(place.toStage(line.from), 84, -108);
  nearPoint(place.toStage(line.to), 84, 36);
});

test('a copy goes aside by the same distance in both directions, and stays in the picture', () => {
  const moved = (center: Place, crop = whole) => {
    const circle = newRadial({ center, radius: [0.1, 0.1], angle: 0 });
    const [first, second] = movedAside([circle, shape], crop, photo);
    assert.ok(first?.kind === 'radial' && second?.kind === 'linear');
    const from = place.toStage(center);
    const to = place.toStage(first.center);
    const by = { x: to.x - from.x, y: to.y - from.y };
    // All shapes go the same way.
    const [start] = ends(second);
    const [before] = ends(shape);
    nearPoint({ x: start.x - before.x, y: start.y - before.y }, by.x, by.y);
    return by;
  };
  nearPoint(moved([0.5, 0.5]), 15, 15);
  nearPoint(moved([0.95, 0.5]), -15, 15);
  nearPoint(moved([0.5, 0.95]), 15, -15);
  // The left half of the photo, which is 200 x 300 on the stage.
  const half = { ...whole, frame: { x: 0.25, y: 0.5, width: 0.5, height: 1 } };
  nearPoint(moved([0.25, 0.5], half), 10, 10);
  nearPoint(moved([0.48, 0.5], half), -10, 10);
});
