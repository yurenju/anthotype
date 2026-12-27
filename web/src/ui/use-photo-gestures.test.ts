// Zooming, moving and pulling on the photo. It is 960 x 640 on a stage whose
// middle is 0, 0.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { editor } from '../app.ts';
import { wholeCrop } from '../crop.ts';
import { selectChannel, setCurveOpen, togglePulling } from '../curve-editing.ts';
import type { Channel } from '../params.ts';
import {
  FakeStage,
  gpus,
  openPhoto,
  params,
  settle,
  steps,
  toLevels,
} from '../testing/edit-page.ts';
import { followPhoto } from './use-photo-gestures.ts';

let stage: FakeStage;
let leave: () => void;
beforeEach(async () => {
  await openPhoto();
  selectChannel('all');
  stage = new FakeStage();
  leave = followPhoto(stage as unknown as HTMLElement, stage.photo as unknown as HTMLElement, 36);
});
afterEach(() => {
  leave();
  mock.restoreAll();
});

/** Center and scale of the photo. */
function view() {
  const [x = 0, y = 0, scale = 0] =
    /translate\((.*)px, (.*)px\) scale\((.*)\) /
      .exec(stage.photo.style.transform ?? '')
      ?.slice(1)
      .map(Number) ?? [];
  return { x: Math.round(x), y: Math.round(y), scale };
}
const doubleTap = (at: readonly [number, number]) => {
  for (const timeStamp of [0, 100]) {
    stage.down(at, { timeStamp });
    stage.up(at, { timeStamp });
  }
};

test('a double tap shows details at its place, and the next one the whole photo', () => {
  doubleTap([240, 0]);
  assert.deepEqual(view(), { x: -480, y: 0, scale: 3 });
  stage.drag([240, 0], [290, 0]);
  assert.deepEqual(view(), { x: -430, y: 0, scale: 3 });
  doubleTap([240, 0]);
  assert.deepEqual(view(), { x: 0, y: 0, scale: 1 });
});

test('edits and a lost device keep the place, a new photo starts over', async () => {
  mock.method(console, 'warn', () => {});
  stage.wheel([100, 50], -500);
  const zoomed = view();
  assert.ok(zoomed.scale > 1.2);
  editor.setParams({ ...params(), exposure: 1 });
  await settle();
  assert.deepEqual(view(), zoomed);
  editor.simulateDeviceLoss();
  await settle();
  assert.deepEqual(view(), zoomed);
  await editor.loadFile(new Blob());
  assert.deepEqual(view(), { x: 0, y: 0, scale: 1 });
});

test('a crop with another shape shows the whole photo again', async () => {
  doubleTap([0, 0]);
  editor.setParams({ ...params(), crop: { ...wholeCrop({ width: 96, height: 64 }), turns: 1 } });
  await settle();
  assert.deepEqual(view(), { x: 0, y: 0, scale: 1 });
});

test('a cropped photo also keeps its place when the device is lost', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const crop = { ...wholeCrop({ width: 96, height: 64 }), turns: 1 };
  editor.setParams({ ...params(), crop });
  await settle();
  doubleTap([0, 0]);
  assert.equal(view().scale, 3);
  editor.simulateDeviceLoss();
  await settle();
  assert.equal(view().scale, 3);
});

test('two fingers zoom, and the one that stays moves the photo', () => {
  stage.pinch(80, 160);
  assert.deepEqual(view(), { x: 0, y: 0, scale: 2 });
  stage.down([-40, 0], { id: 1 });
  stage.down([40, 0], { id: 2 });
  stage.up([40, 0], { id: 2 });
  stage.move([-20, 0], { id: 1 });
  assert.equal(view().x, 20);
  stage.up([-20, 0], { id: 1 });
});

const curve = (channel: Channel = 'all') => params().curve[channel];

test('pulling on the photo changes the curve at the brightness there', async (t) => {
  setCurveOpen(true);
  togglePulling();
  t.after(() => {
    togglePulling();
    setCurveOpen(false);
  });
  gpus.tones = [122 / 255, 0, 0, 150 / 255];
  stage.drag([0, 0], [0, -26]);
  await settle();
  assert.equal(curve().length, 3);
  assert.equal(toLevels(curve()[1]?.[0]), 122);
  // 260 pixels are the way from black to white.
  assert.ok(Math.abs((curve()[1]?.[1] ?? 0) - 122 / 255 - 0.1) < 1e-4);
  // The same place takes the same point again. Down is darker.
  stage.drag([0, 0], [0, 52]);
  await settle();
  assert.equal(curve().length, 3);
  assert.ok(Math.abs((curve()[1]?.[1] ?? 0) - 122 / 255 + 0.1) < 1e-4);
  assert.equal(steps().length, 3);

  // For one color, it is the brightness of that color.
  selectChannel('blue');
  stage.drag([0, 0], [0, -13]);
  await settle();
  assert.equal(toLevels(curve('blue')[1]?.[0]), 150);

  // A second finger zooms and takes the pull back.
  selectChannel('green');
  gpus.tones = [0, 0, 0.5, 0];
  stage.down([-40, 0], { id: 1 });
  stage.move([-40, -20], { id: 1 });
  await settle();
  assert.equal(curve('green').length, 3);
  stage.down([40, -20], { id: 2 });
  stage.move([-80, -20], { id: 1 });
  stage.move([80, -20], { id: 2 });
  stage.up([-80, -20], { id: 1 });
  stage.up([80, -20], { id: 2 });
  assert.equal(curve('green').length, 2);
  assert.equal(steps().length, 4);
  assert.equal(view().scale, 2);

  // So does the browser when it takes the finger away.
  stage.down([0, 0]);
  stage.move([0, -20]);
  await settle();
  assert.equal(curve('green').length, 3);
  stage.cancel([0, -20]);
  assert.equal(curve('green').length, 2);
});

test('pulling takes the place under the pointer, also when zoomed', async (t) => {
  setCurveOpen(true);
  togglePulling();
  t.after(() => {
    togglePulling();
    setCurveOpen(false);
  });
  stage.drag([240, 160], [240, 140]);
  await settle();
  assert.deepEqual(gpus.picked, [0.75, 0.75]);
  // Twice as large around the middle, so it is half as far from there.
  stage.pinch(80, 160);
  stage.drag([240, 160], [240, 140]);
  await settle();
  assert.deepEqual(gpus.picked, [0.625, 0.625]);
});

test('pulling only works while the curve is open', async (t) => {
  togglePulling();
  t.after(togglePulling);
  stage.drag([0, 0], [0, -26]);
  await settle();
  assert.equal(curve().length, 2);
});
