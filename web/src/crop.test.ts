import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  boxOf,
  flip,
  isInside,
  movePhoto,
  originalSize,
  ratioName,
  sameCrop,
  setAngle,
  setRatio,
  swapSides,
  tilt,
  turn,
  turnedSize,
  wholeCrop,
  withBox,
  zoomPhoto,
} from './crop.ts';
import type { Crop } from './params.ts';

const photo = { width: 4000, height: 3000 };
const whole = wholeCrop(photo);
const near = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} instead of ${expected}`);

/** Corners of the frame on the turned photo, counted from its corner. */
function corners(crop: Crop): [number, number][] {
  const size = turnedSize(photo, crop.turns);
  const { frame } = crop;
  const angle = (crop.angle * Math.PI) / 180;
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([right = 0, down = 0]) => {
    const [x, y] = [
      (right * frame.width * size.width) / 2,
      (down * frame.height * size.height) / 2,
    ];
    // The photo is turned clockwise, so the frame is turned the other way on it.
    return [
      frame.x * size.width + x * Math.cos(angle) + y * Math.sin(angle),
      frame.y * size.height - x * Math.sin(angle) + y * Math.cos(angle),
    ];
  });
}

/** What is at the corners of the frame, as places of the photo before any turn. */
function contents(crop: Crop): [number, number][] {
  return corners(crop).map(([x, y]) => {
    let width = turnedSize(photo, crop.turns).width;
    for (let i = 0; i < crop.turns; i++) {
      // A clockwise turn brought the left side to the top, and the bottom to the left.
      [x, y] = [y, width - x];
      width = width === photo.width ? photo.height : photo.width;
    }
    return [crop.flip ? photo.width - x : x, y];
  });
}

function assertSamePlaces(actual: [number, number][], expected: [number, number][]): void {
  expected.forEach(([x, y], i) => {
    near(actual[i]?.[0] ?? Number.NaN, x);
    near(actual[i]?.[1] ?? Number.NaN, y);
  });
}

function assertCovered(crop: Crop, what: string): void {
  const size = turnedSize(photo, crop.turns);
  for (const [x, y] of corners(crop)) {
    const isCovered = x > -0.02 && y > -0.02 && x < size.width + 0.02 && y < size.height + 0.02;
    assert.ok(isCovered, `${what}: a corner is at ${x}, ${y}`);
  }
}

test('the camera orientation decides what is wide', () => {
  const crop = { width: 4000, height: 3000 };
  assert.deepEqual(originalSize({ crop, orientation: 3 }), photo);
  assert.deepEqual(originalSize({ crop, orientation: 6 }), { width: 3000, height: 4000 });
  assert.equal(wholeCrop({ width: 3000, height: 4000 }).landscape, false);
});

test('ratios have the largest frame when the last one was as large as possible', () => {
  const size = (crop: Crop) => {
    const { x, y, width, height } = boxOf(crop, photo);
    near(x, 0);
    near(y, 0);
    return [Math.round(width), Math.round(height)];
  };
  const square = setRatio(whole, photo, '1:1');
  assert.deepEqual(size(square), [3000, 3000]);
  assert.deepEqual(size(setRatio(square, photo, '16:9')), [4000, 2250]);
  assert.deepEqual(size(setRatio(square, photo, '5:4')), [3750, 3000]);
  assert.deepEqual(size(setRatio(square, photo, 'original')), [4000, 3000]);
  const wide = setRatio(whole, photo, '3:2');
  assert.deepEqual(size(wide), [4000, 2667]);
  assert.deepEqual(size(swapSides(wide, photo)), [2000, 3000]);
  assert.deepEqual(size(swapSides(whole, photo)), [2250, 3000]);
});

test('a smaller frame keeps its area and center', () => {
  const small = withBox({ ...whole, ratio: 'free' }, photo, {
    x: 500,
    y: -300,
    width: 1600,
    height: 900,
  });
  const square = boxOf(setRatio(small, photo, '1:1'), photo);
  near(square.width, 1200);
  near(square.height, 1200);
  near(square.x, 500);
  near(square.y, -300);
  // Near the edge there may be no room for that. Then the frame moves.
  const edge = withBox(small, photo, { x: 0, y: -1050, width: 1600, height: 900 });
  const moved = boxOf(setRatio(edge, photo, '1:1'), photo);
  near(moved.width, 1200);
  near(moved.y, -900);
});

test('a free frame gives its shape to the next ratio', () => {
  const standing = withBox({ ...whole, ratio: 'free' }, photo, {
    x: 0,
    y: 0,
    width: 600,
    height: 1500,
  });
  const locked = setRatio(standing, photo, '4:3');
  assert.equal(locked.landscape, false);
  const { width, height } = boxOf(locked, photo);
  near(height / width, 4 / 3);
  // Free itself changes nothing.
  assert.deepEqual(setRatio(whole, photo, 'free').frame, whole.frame);
  const swapped = boxOf(swapSides(standing, photo), photo);
  assert.deepEqual([Math.round(swapped.width), Math.round(swapped.height)], [1500, 600]);
});

test('names follow the long side', () => {
  assert.deepEqual([ratioName('4:3', true), ratioName('4:3', false)], ['4:3', '3:4']);
  assert.deepEqual([ratioName('1:1', false), ratioName('original', false)], ['1:1', '原始']);
});

test('an angle leaves no empty corner, and turning back brings the size back', () => {
  let crop = whole;
  for (const angle of [3, 12.5, 45, -45, -0.1]) {
    crop = setAngle(crop, photo, angle);
    assertCovered(crop, `${angle}`);
    const { x, y, width, height } = boxOf(crop, photo);
    near(x, 0);
    near(y, 0);
    near(width / height, 4 / 3);
  }
  // At 45 degrees, the frame may be as high as the photo is on its diagonal:
  // (4 a + 3 a) / sqrt(2) = 3000.
  near(boxOf(setAngle(whole, photo, 45), photo).width, (4 * 3000 * Math.SQRT2) / 7);
  assert.ok(sameCrop(setAngle(crop, photo, 0), whole));
  assert.equal(setAngle(whole, photo, 60).angle, 45);
});

test('a frame that is chosen on a turned photo is where turning starts from', () => {
  const turned = setAngle(whole, photo, 20);
  const chosen = zoomPhoto(turned, photo, 1.5);
  const width = boxOf(turned, photo).width / 1.5;
  near(boxOf(chosen, photo).width, width);
  near(boxOf(setAngle(chosen, photo, 0), photo).width, width);
});

test('the photo moves with the finger until its edge', () => {
  const crop = zoomPhoto(whole, photo, 2);
  const moved = boxOf(movePhoto(crop, photo, { x: 100, y: -50 }), photo);
  near(moved.x, -100);
  near(moved.y, 50);
  const end = boxOf(movePhoto(crop, photo, { x: 5000, y: 0 }), photo);
  near(end.x, -1000);
  near(end.width, 2000);
  // On a turned photo, the direction is that of the screen: 100 to the right
  // there is 100 along the turned axis.
  const turned = setAngle(zoomPhoto(whole, photo, 4), photo, 30);
  const after = boxOf(movePhoto(turned, photo, { x: 100, y: 0 }), photo);
  near(after.x, -100 * Math.cos(Math.PI / 6));
  near(after.y, 100 * Math.sin(Math.PI / 6));
});

test('zooming ends at the whole photo and at the smallest frame', () => {
  assert.ok(sameCrop(zoomPhoto(whole, photo, 0.5), whole));
  const small = boxOf(zoomPhoto(whole, photo, 1000), photo);
  near(small.height, 150);
  near(small.width, 200);
});

test('no order of changes leaves the photo', () => {
  // A fixed series of numbers, so that a failure can be repeated.
  let seed = 1;
  const random = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  const ratios = ['original', 'free', '1:1', '5:4', '4:3', '3:2', '16:9'] as const;
  const changes: ((crop: Crop) => Crop)[] = [
    (crop) => setAngle(crop, photo, random() * 90 - 45),
    (crop) => setRatio(crop, photo, ratios[Math.floor(random() * 7)] ?? 'free'),
    (crop) => swapSides(crop, photo),
    (crop) => movePhoto(crop, photo, { x: random() * 4000 - 2000, y: random() * 4000 - 2000 }),
    (crop) => zoomPhoto(crop, photo, 0.3 + random() * 2),
    (crop) => turn(crop, random() < 0.5 ? 1 : -1),
    flip,
  ];
  let crop = whole;
  for (let i = 0; i < 3000; i++) {
    const change = Math.floor(random() * changes.length);
    crop = changes[change]?.(crop) ?? crop;
    assertCovered(crop, `step ${i}, change ${change}`);
    assert.ok(isInside(boxOf(crop, photo), crop.angle, turnedSize(photo, crop.turns)));
  }
});

/** Off the middle, at an angle, and not square. */
const special = movePhoto(
  zoomPhoto(setAngle(setRatio(whole, photo, '16:9'), photo, 12.5), photo, 2),
  photo,
  { x: 300, y: -150 },
);

test('quarter turns keep what is in the frame', () => {
  for (const crop of [whole, special, flip(special)]) {
    const [topLeft, topRight, bottomRight, bottomLeft] = contents(crop) as [
      [number, number],
      [number, number],
      [number, number],
      [number, number],
    ];
    assertSamePlaces(contents(turn(crop, 1)), [bottomLeft, topLeft, topRight, bottomRight]);
    assertSamePlaces(contents(turn(crop, -1)), [topRight, bottomRight, bottomLeft, topLeft]);
    assert.ok(sameCrop(turn(turn(crop, 1), -1), crop));
    assert.ok(sameCrop(turn(turn(turn(turn(crop, 1), 1), 1), 1), crop));
  }
  // The ratio stands now, and stays locked.
  const turned = turn(special, 1);
  assert.equal(ratioName(turned.ratio, turned.landscape), '9:16');
  const { width, height } = boxOf(turned, photo);
  near(width / height, 9 / 16);
});

test('a flip is the mirror image of the frame', () => {
  for (const crop of [whole, special, turn(special, 1), turn(special, -1)]) {
    const [topLeft, topRight, bottomRight, bottomLeft] = contents(crop) as [
      [number, number],
      [number, number],
      [number, number],
      [number, number],
    ];
    const flipped = flip(crop);
    assertSamePlaces(contents(flipped), [topRight, topLeft, bottomLeft, bottomRight]);
    assert.equal(flipped.angle, 0 - crop.angle);
    assert.ok(sameCrop(flip(flipped), crop));
  }
});

test('after a quarter turn or a flip, turning back to 0 still gives the size back', () => {
  const small = setAngle(setRatio(whole, photo, '1:1'), photo, 20);
  for (const change of [flip, (crop: Crop) => turn(crop, 1), (crop: Crop) => turn(crop, -1)]) {
    near(boxOf(setAngle(change(small), photo, 0), photo).width, 3000);
  }
});

test('a line decides the angle that makes it level or upright', () => {
  // Going down to the right by 3.4 degrees, from either end.
  const at = (degrees: number, length = 100) => ({
    x: length * Math.cos((degrees * Math.PI) / 180),
    y: length * Math.sin((degrees * Math.PI) / 180),
  });
  const origin = { x: 0, y: 0 };
  near(tilt(origin, at(3.4)), 3.4);
  near(tilt(at(3.4), origin), 3.4);
  near(tilt(origin, at(-3.4)), -3.4);
  // Closer to upright.
  near(tilt(origin, at(93.4)), 3.4);
  near(tilt(origin, at(-86.6)), 3.4);
  near(tilt(origin, at(80)), -10);
});
