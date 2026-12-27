import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FITTED,
  fit,
  keepInside,
  MAX_SCALE,
  pinch,
  spread,
  toPhoto,
  wheelScale,
  zoom,
} from './view.ts';

const stage = { width: 400, height: 600 };
const fitted = fit({ width: 4000, height: 3000 }, stage, 0);

test('the whole photo fits, with room around it', () => {
  assert.deepEqual(fitted, { width: 400, height: 300 });
  assert.deepEqual(fit({ width: 4000, height: 3000 }, stage, 20), { width: 360, height: 270 });
});

test('zooming keeps the place under the finger', () => {
  const at = { x: 100, y: -60 };
  const before = toPhoto(at, FITTED, fitted);
  assert.deepEqual(before, { x: 0.75, y: 0.3 });
  const zoomed = zoom(zoom(FITTED, 2, at), 5, at);
  const after = toPhoto(at, zoomed, fitted);
  assert.ok(before && after);
  assert.ok(Math.abs(after.x - before.x) < 1e-9 && Math.abs(after.y - before.y) < 1e-9);
});

test('zooming ends at the whole photo and at the largest scale', () => {
  assert.equal(zoom(FITTED, 0.2, { x: 0, y: 0 }).scale, 1);
  assert.equal(zoom(FITTED, 99, { x: 0, y: 0 }).scale, MAX_SCALE);
});

test('the photo cannot be moved away', () => {
  // At scale 3 it is 1200 x 900: 400 and 150 pixels hang over on each side.
  const far = keepInside({ scale: 3, x: 5000, y: -5000 }, fitted, stage);
  assert.deepEqual(far, { scale: 3, x: 400, y: -150 });
  // At scale 1.5 the height is still smaller than the stage, so it is centered.
  assert.deepEqual(keepInside({ scale: 1.5, x: 10, y: 80 }, fitted, stage), {
    scale: 1.5,
    x: 10,
    y: 0,
  });
});

test('next to the photo there is no position', () => {
  assert.equal(toPhoto({ x: 0, y: 200 }, FITTED, fitted), null);
});

test('two fingers zoom around their middle and move the photo with it', () => {
  const start = spread({ x: -50, y: 0 }, { x: 50, y: 0 });
  // Twice as far apart, and 30 pixels lower.
  const now = spread({ x: -100, y: 30 }, { x: 100, y: 30 });
  assert.deepEqual(pinch(FITTED, start, now), { scale: 2, x: 0, y: 30 });
  // What was between the fingers is still there.
  const beside = spread({ x: 50, y: 0 }, { x: 150, y: 0 });
  const wider = spread({ x: 0, y: 0 }, { x: 200, y: 0 });
  const before = toPhoto(beside.middle, FITTED, fitted);
  assert.deepEqual(toPhoto(wider.middle, pinch(FITTED, beside, wider), fitted), before);
});

test('a wheel, lines and the fingers on a trackpad zoom at a useful speed', () => {
  const wheel = { deltaY: -100, deltaMode: 0, ctrlKey: false };
  assert.ok(Math.abs(wheelScale(wheel) - Math.exp(0.15)) < 1e-9);
  assert.ok(wheelScale({ ...wheel, deltaY: -3, deltaMode: 1 }) > 1.1);
  // Browsers report a pinch as a wheel with Ctrl and small steps.
  const step = wheelScale({ ...wheel, deltaY: -5, ctrlKey: true });
  assert.ok(step > 1.04 && step < 1.1);
  // But a real wheel with Ctrl is not ten times faster.
  assert.equal(wheelScale({ ...wheel, ctrlKey: true }), wheelScale(wheel));
  assert.ok(wheelScale({ ...wheel, deltaY: 100 }) < 1);
});
