// The frame of a crop under a mouse, fingers and a wheel. One pixel of the photo
// is ten on the stage, whose middle is 0, 0.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { undo } from '../actions.ts';
import { editor } from '../app.ts';
import { changeCrop, resetCrop, setLeveling, writeCrop } from '../crop-editing.ts';
import { boxOf, setRatio, wholeCrop } from '../crop.ts';
import type { Crop, Ratio } from '../params.ts';
import { Store } from '../store.ts';
import { nextFrame } from '../testing/browser.ts';
import { FakeStage, file, openPhoto, params, settle, steps } from '../testing/edit-page.ts';
import { followCrop, type ShownFrame } from './use-crop-gestures.ts';

const SIZE = { width: 96, height: 64 };
let stage: FakeStage;
let shown: Store<ShownFrame>;
let leave: () => void;
let now = 0;

const open = () => {
  stage = new FakeStage();
  shown = new Store<ShownFrame>({ x: 0, y: 0, width: 0, height: 0, line: null });
  const [element, photo] = [stage, stage.photo] as unknown as [HTMLElement, HTMLElement];
  leave = followCrop(element, photo, 36, shown);
};
// For all tests at once, because the page keeps timers from one to the next.
mock.timers.enable({ apis: ['setTimeout'] });
mock.method(performance, 'now', () => now);

beforeEach(async () => {
  await openPhoto();
  editor.setCropping(true);
  open();
});
afterEach(() => {
  leave();
  editor.setCropping(false);
});

const crop = (): Crop => params().crop ?? wholeCrop(SIZE);
/** In pixels of the photo. */
const box = () => {
  const { x, y, width, height } = boxOf(crop(), SIZE);
  return [x, y, width, height].map(Math.round);
};
const frame = () => {
  const { x, y, width, height } = shown.get();
  return [x, y, width, height].map(Math.round);
};
const choose = (ratio: Ratio) =>
  changeCrop(
    (crop) => setRatio(crop, SIZE, ratio),
    () => ratio,
  );
/** A small frame in the middle. */
const cutOut = (share: number) => {
  const part = { x: 0.5, y: 0.5, width: share, height: share };
  editor.setParams({
    ...params(),
    crop: { ...wholeCrop(SIZE), frame: part, chosen: part },
  });
  editor.commit('small');
};
/** Around the middle of the frame. 0 is above it, and 90 at its right. */
const around = (degrees: number, distance: number) => {
  const radians = (degrees * Math.PI) / 180;
  return [Math.sin(radians) * distance, -Math.cos(radians) * distance] as const;
};

test('the frame is in the middle, and the photo is as large as its whole frame', () => {
  assert.deepEqual(frame(), [0, 0, 960, 640]);
  choose('1:1');
  assert.deepEqual(frame(), [0, 0, 640, 640]);
  undo();
  assert.deepEqual(frame(), [0, 0, 960, 640]);
});

test('an edge changes the frame, and the opposite side stays', () => {
  choose('free');
  stage.down([480, -100]);
  stage.move([240, -100]);
  // The left side is where it was.
  assert.deepEqual(frame(), [-120, 0, 720, 640]);
  assert.equal(steps().length, 2);
  stage.up([240, -100]);
  assert.deepEqual(box(), [-12, 0, 72, 64]);
  assert.equal(steps().at(-1), '調整裁切框');
  // And goes back to the middle.
  assert.deepEqual(frame(), [0, 0, 720, 640]);
});

test('a locked ratio also holds for an edge', () => {
  stage.drag([-100, 320], [-100, 0]);
  assert.deepEqual(box(), [0, -16, 48, 32]);
});

test('pulling a small frame outwards goes on until the whole photo', () => {
  cutOut(0.25);
  stage.down([480, 320]);
  stage.move([505, 345]);
  const before = crop().frame.width;
  for (let i = 0; i < 400; i++) {
    now += 16;
    nextFrame();
  }
  // From the center, there is half of the photo in this direction, and the
  // eighth that was on the other side.
  assert.ok(crop().frame.width > before);
  assert.ok(Math.abs(crop().frame.width - 0.625) < 1e-4);
  stage.up([505, 345]);
  stage.down([-480, -320]);
  stage.move([-505, -345]);
  for (let i = 0; i < 400; i++) {
    now += 16;
    nextFrame();
  }
  stage.up([-505, -345]);
  assert.deepEqual(steps().slice(2), ['調整裁切框', '調整裁切框']);
  // This is no crop at all.
  assert.equal(params().crop, null);
});

test('the photo moves below the frame', () => {
  choose('1:1');
  stage.drag([0, 0], [30, 40]);
  // There is nothing above or below, so it only moves to the side.
  assert.deepEqual(box(), [-3, 0, 64, 64]);
  assert.deepEqual(frame(), [0, 0, 640, 640]);
  stage.drag([0, 0], [2000, 0]);
  assert.deepEqual(box(), [-16, 0, 64, 64]);
  assert.deepEqual(steps().slice(2), ['移動裁切', '移動裁切']);
  // A press without a move is no step.
  stage.down([0, 0]);
  stage.up([0, 0]);
  assert.equal(steps().length, 4);
});

test('turning the wheel is one step, and undo does not have to wait for it', () => {
  for (let i = 0; i < 3; i++) stage.wheel([0, 0], -200);
  // e^(-600 * 0.0008)
  assert.ok(Math.abs(crop().frame.width - 0.6188) < 1e-3);
  assert.deepEqual(steps(), ['打開照片']);
  mock.timers.tick(400);
  assert.deepEqual(steps(), ['打開照片', '調整裁切框']);
  stage.wheel([0, 0], 2000);
  assert.equal(params().crop, null);
  undo();
  assert.ok(Math.abs(crop().frame.width - 0.6188) < 1e-3);
  assert.equal(steps().length, 3);
});

test('a drag right after the wheel is another step', () => {
  stage.wheel([0, 0], -600);
  stage.drag([0, 0], [30, 0]);
  mock.timers.tick(400);
  assert.deepEqual(steps(), ['打開照片', '調整裁切框', '移動裁切']);
});

test('two fingers zoom around the middle of the frame', () => {
  stage.pinch(80, 160);
  assert.ok(Math.abs(crop().frame.width - 0.5) < 1e-6);
  assert.deepEqual([crop().frame.x, crop().frame.y], [0.5, 0.5]);
  assert.deepEqual(steps(), ['打開照片', '調整裁切框']);
});

test('dragging around the frame turns the photo with the pointer', () => {
  stage.down(around(0, 345));
  stage.move(around(5, 345));
  stage.move(around(10, 345));
  stage.up(around(10, 345));
  assert.equal(crop().angle, 10);
  // At the left, where the direction goes from 180 to -180 degrees.
  stage.down(around(272, 500));
  stage.move(around(268, 500));
  stage.up(around(268, 500));
  assert.equal(crop().angle, 6);
  assert.deepEqual(steps().slice(1), ['角度 +10.0°', '角度 +6.0°']);
  // A press alone changes nothing.
  stage.down(around(0, 350));
  stage.up(around(0, 350));
  assert.equal(steps().length, 3);
});

test('the cursor follows its place', () => {
  const cursor = (at: readonly [number, number]) => {
    stage.move(at);
    return decodeURIComponent(stage.style.cursor);
  };
  choose('1:1');
  for (const degrees of [0, 90, 180, 270]) {
    assert.match(cursor(around(degrees, 345)), new RegExp(`rotate\\(${degrees} 14 14\\)`));
  }
  // Next to a corner, a bit further to the right than up: 40 degrees above the right.
  assert.match(cursor([345, -290]), /rotate\(50 14 14\)/);
  assert.equal(cursor([5, 5]), 'move');
  assert.equal(cursor([320, 0]), 'ew-resize');
  assert.equal(cursor([-320, -320]), 'nwse-resize');
});

test('a line becomes level or upright', () => {
  /** The angle counts from level. */
  const draw = (degrees: number, length = 120) => {
    stage.down(around(degrees - 90, length / 2));
    stage.move(around(degrees + 90, length / 2));
    stage.up(around(degrees + 90, length / 2));
  };
  setLeveling(true);
  // Too short to be meant.
  draw(8, 20);
  assert.equal(crop().angle, 0);
  // Down to the right by 8 degrees, so the photo turns back by as much.
  draw(8);
  assert.equal(crop().angle, -8);
  assert.deepEqual(steps().slice(1), ['拉平 -8.0°']);
  // Something almost upright that leans to the right. It is over after one line.
  setLeveling(true);
  draw(-85);
  assert.equal(crop().angle, -13);
});

test('drawing a line can be cancelled', () => {
  setLeveling(true);
  stage.down(around(-80, 50));
  stage.move(around(100, 50));
  assert.ok(shown.get().line);
  dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(shown.get().line, null);
  stage.up(around(100, 50));
  assert.equal(params().crop, null);
  assert.equal(steps().length, 1);
});

test('a drag that the browser takes away changes nothing', () => {
  stage.down([480, 0]);
  stage.move([240, 0]);
  stage.cancel([240, 0]);
  assert.equal(params().crop, null);
  assert.equal(steps().length, 1);
});

test('leaving in the middle of a drag makes a step, and nothing changes after', () => {
  cutOut(0.1);
  stage.down([480, 320]);
  stage.move([505, 345]);
  now += 16;
  nextFrame();
  leave();
  const left = crop();
  assert.ok(left.frame.width > 0.1);
  stage.move([100, 100]);
  now += 1000;
  nextFrame();
  assert.deepEqual(crop(), left);
  assert.deepEqual(steps(), ['打開照片', 'small', '調整裁切框']);
  undo();
  assert.equal(crop().frame.width, 0.1);
});

test('losing the device in the middle of a drag keeps the crop and the steps', async (t) => {
  stage.down([-480, -320]);
  stage.move([-420, -280]);
  t.mock.method(console, 'warn', () => {});
  editor.simulateDeviceLoss();
  await settle();
  stage.up([-420, -280]);
  const kept = crop();
  assert.ok(kept.frame.width < 1);
  assert.deepEqual(steps(), ['打開照片', '調整裁切框']);
});

test('resetting only takes the crop back', () => {
  editor.setParams({ ...params(), exposure: 0.5 });
  editor.commit('exposure');
  choose('1:1');
  resetCrop();
  assert.equal(params().crop, null);
  assert.equal(params().exposure, 0.5);
  assert.equal(steps().at(-1), '還原裁切');
  undo();
  assert.deepEqual(box(), [0, 0, 64, 64]);
});

test('a crop from somewhere else ends the drag', () => {
  stage.down([480, 0]);
  stage.move([240, 0]);
  writeCrop(setRatio(wholeCrop(SIZE), SIZE, '1:1'));
  stage.move([100, 0]);
  assert.deepEqual(box(), [0, 0, 64, 64]);
});

test('a drag that the browser takes away while a file is decoded ends', async () => {
  const slow = Promise.withResolvers<void>();
  stage.down([480, -100]);
  stage.move([240, -100]);
  assert.equal(editor.isChanging, true);
  file.before = slow.promise;
  const opened = editor.loadFile(new File([], 'other.dng'));
  await new Promise(setImmediate);
  stage.cancel([240, -100]);
  assert.equal(editor.isChanging, false);
  slow.resolve();
  file.before = null;
  await opened;
});
