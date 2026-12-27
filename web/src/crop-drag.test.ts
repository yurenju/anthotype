import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Camera, EdgeDrag, fitFrame, type Handle, hitFrame } from './crop-drag.ts';
import { type Box, boxOf, isInside, setAngle, setRatio, wholeCrop, withBox } from './crop.ts';
import type { Crop } from './params.ts';

const photo = { width: 4000, height: 3000 };
const whole = wholeCrop(photo);
const free: Crop = { ...whole, ratio: 'free' };
const stage = { width: 464, height: 700 };
const padding = 32;
/** The whole photo is 400 x 300 then. */
const fitted = fitFrame(photo, stage, padding);
const near = (actual: number, expected: number, tolerance = 1e-3) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} instead of ${expected}`);

const start = (
  crop: Crop,
  handle: Handle,
  camera = fitFrame(boxOf(crop, photo), stage, padding),
) => {
  const box = boxOf(crop, photo);
  const at = {
    x: camera.x + (handle.x * box.width * camera.scale) / 2,
    y: camera.y + (handle.y * box.height * camera.scale) / 2,
  };
  return { at, drag: new EdgeDrag({ crop, photo, camera, stage, padding, handle, at }) };
};
/** Sides of the frame on the stage. */
const sides = ({ box, camera }: { box: Box; camera: Camera }) => ({
  left: camera.x - (box.width * camera.scale) / 2,
  right: camera.x + (box.width * camera.scale) / 2,
  top: camera.y - (box.height * camera.scale) / 2,
  bottom: camera.y + (box.height * camera.scale) / 2,
});

test('the frame is as large as its room', () => {
  assert.deepEqual(fitted, { scale: 0.1, x: 0, y: 0 });
});

test('handles are at the edges, on both sides of them', () => {
  const hit = (x: number, y: number) => hitFrame({ x, y }, photo, fitted, 20);
  assert.deepEqual(hit(-190, 0), { x: -1, y: 0 });
  assert.deepEqual(hit(-215, -160), { x: -1, y: -1 });
  assert.deepEqual(hit(50, 140), { x: 0, y: 1 });
  assert.equal(hit(100, 100), 'inside');
  assert.equal(hit(0, 180), 'outside');
  // Half as high as a handle reaches, and the middle still moves the photo.
  const flat = { width: 4000, height: 200 };
  assert.equal(hitFrame({ x: 0, y: 2 }, flat, fitted, 20), 'inside');
});

test('the side follows the pointer and the opposite one stays', () => {
  const { at, drag } = start(free, { x: 1, y: 0 });
  const result = drag.move({ x: at.x - 100, y: at.y + 30 });
  assert.deepEqual(result.box, { x: -500, y: 0, width: 3000, height: 3000 });
  near(sides(result).left, -200);
  near(sides(result).right, 100);
  assert.equal(result.camera.scale, 0.1);
});

test('a locked ratio also holds when an edge is dragged', () => {
  const { at, drag } = start(whole, { x: 0, y: -1 });
  const { box, camera } = drag.move({ x: at.x, y: at.y + 150 });
  // Half as high, so half as wide, around the middle.
  for (const [actual, expected] of [
    [box.width, 2000],
    [box.height, 1500],
    [box.x, 0],
    [box.y, 750],
  ] as const) {
    near(actual, expected);
  }
  near(sides({ box, camera }).bottom, 150);
});

test('a free corner goes on along the edge of the photo', () => {
  const crop = withBox(free, photo, { x: 1000, y: 0, width: 1000, height: 1000 });
  // Smaller than the room for it, so that the photo does not have to shrink.
  const { at, drag } = start(crop, { x: 1, y: 1 }, { scale: 0.05, x: 0, y: 0 });
  const { box } = drag.move({ x: at.x + 90, y: at.y + 20 });
  // 1800 more would be wanted, and there are 500.
  near(box.width, 1500, 0.1);
  near(box.height, 1400, 0.1);
});

test('outside, the frame stops at its room and the photo gets smaller', () => {
  const crop = withBox(whole, photo, { x: 0, y: 0, width: 1000, height: 750 });
  const { at, drag } = start(crop, { x: 1, y: 1 });
  let result = drag.move({ x: at.x + 32, y: at.y });
  // It answers to the pointer at once: 432 of 400 pixels.
  near(result.camera.scale, 0.4 / 1.08, 1e-6);
  near(result.box.width, 1080);
  near(sides(result).right, 200);
  near(sides(result).left, -200);
  assert.ok(drag.isOutside);

  // 32 pixels outside for half a second: e^(-32 * 0.02 * 0.5).
  result = drag.hold(0.5);
  near(result.camera.scale, (0.4 / 1.08) * Math.exp(-0.32), 1e-6);
  near(sides(result).right, 200);

  // A pointer that is hardly outside still gets there, also on fast screens.
  const slow = start(crop, { x: 1, y: 1 });
  slow.drag.move({ x: slow.at.x + 3, y: slow.at.y });
  const from = slow.drag.hold(0).camera.scale;
  assert.ok(slow.drag.hold(1 / 120).camera.scale < from);

  // In the end, all that is left of the photo in this direction is shown.
  for (let i = 0; i < 200; i++) result = drag.hold(0.05);
  near(result.box.x + result.box.width / 2, 2000, 0.1);
  near(result.box.y + result.box.height / 2, 1500, 1);
  near(sides(result).right, 200);
  const { scale } = result.camera;
  assert.equal(drag.hold(1).camera.scale, scale);

  // Back inside, only the frame gets smaller.
  result = drag.move({ x: at.x - 50, y: at.y - 50 });
  assert.ok(!drag.isOutside);
  assert.equal(result.camera.scale, scale);
  near(sides(result).left, -200);
  assert.ok(sides(result).right < 170);
});

test('the frame never leaves the photo or its room', () => {
  for (const angle of [0, 13, -40]) {
    for (const ratio of ['free', 'original', '16:9'] as const) {
      const turned = setAngle(setRatio(whole, photo, ratio), photo, angle);
      const box = boxOf(turned, photo);
      const crop = withBox(turned, photo, {
        ...box,
        width: box.width / 3,
        height: box.height / 3,
      });
      for (const x of [-1, 0, 1] as const) {
        for (const y of [-1, 0, 1] as const) {
          if (!x && !y) continue;
          const { at, drag } = start(crop, { x, y });
          for (let i = 0; i <= 60; i++) {
            const way = 90 * Math.sin(i / 8);
            const point = { x: at.x + x * way, y: at.y + y * way };
            const result = i % 3 ? drag.move(point) : drag.hold(0.2);
            const what = `${angle} ${ratio} ${x} ${y} ${i}`;
            assert.ok(isInside(result.box, angle, photo), what);
            const { left, right, top, bottom } = sides(result);
            assert.ok(Math.max(-left, right) < 200.01 && Math.max(-top, bottom) < 318.01, what);
          }
        }
      }
    }
  }
});
