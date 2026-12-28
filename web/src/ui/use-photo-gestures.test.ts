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
import { offersFullSize, ratioText, setZoom, zoomState, zoomToFullSize } from '../zoom.ts';
import { followPhoto } from './use-photo-gestures.ts';

let stage: FakeStage;
let leave: () => void;
beforeEach(async () => {
  // 2880 x 1920 pixels, so 100% is three times as large as the whole photo.
  await openPhoto('photo.dng', 30);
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
  const { x, y, scale } = zoomState().view;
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

test('a photo that is larger than 100% already is still zoomed', async () => {
  await openPhoto('photo.dng', 1);
  doubleTap([0, 0]);
  assert.equal(view().scale, 1.5);
  assert.equal(ratioText(zoomState()), '1500%');
  await settle();
  // All of its pixels are on the canvas already.
  assert.equal(editor.state.section, null);
  doubleTap([0, 0]);
  assert.equal(view().scale, 1);
});

test('the ratio counts pixels of the screen, and hides with the whole photo', (t) => {
  assert.equal(ratioText(zoomState()), null);
  doubleTap([0, 0]);
  assert.equal(ratioText(zoomState()), '100%');
  doubleTap([0, 0]);
  t.after(() => void Object.assign(globalThis, { devicePixelRatio: 1 }));
  Object.assign(globalThis, { devicePixelRatio: 2 });
  doubleTap([0, 0]);
  assert.equal(view().scale, 1.5);
  assert.equal(ratioText(zoomState()), '100%');
});

test('100% is offered for the details, while the whole photo is shown', async (t) => {
  t.after(() => setZoom({ detailOpen: false }));
  const isOffered = () => offersFullSize(zoomState());
  assert.equal(isOffered(), false);
  setZoom({ detailOpen: true });
  assert.equal(isOffered(), true);
  zoomToFullSize();
  assert.deepEqual(view(), { x: 0, y: 0, scale: 3 });
  assert.equal(isOffered(), false);
  doubleTap([0, 0]);
  assert.equal(isOffered(), true);
  // There is nothing more to see.
  await openPhoto('photo.dng', 1);
  assert.equal(isOffered(), false);
});

test('the canvas has the visible part, and moves with the photo until it is drawn again', async () => {
  doubleTap([240, 0]);
  await settle();
  const { section } = editor.state;
  // At 100%, a stage of 1032 x 712 shows as many pixels of the photo. It is 480
  // pixels to the left, so 1440 - 516 + 480 are left of the stage.
  assert.deepEqual(section, { area: [1404, 604, 1032, 712], width: 1032, height: 712 });
  assert.deepEqual(gpus.screen.shown?.section, [1404, 604, 1032, 712, 1032, 712]);
  const { style } = stage.photo;
  assert.equal(style.transform, 'translate(-516px, -356px) scale(1)');
  stage.drag([0, 0], [100, 40]);
  assert.equal(style.transform, 'translate(-416px, -316px) scale(1)');
  await settle();
  assert.deepEqual(editor.state.section?.area, [1304, 564, 1032, 712]);
  assert.equal(style.transform, 'translate(-516px, -356px) scale(1)');
  doubleTap([0, 0]);
  await settle();
  // The preview of this photo is tiny, so all of it is drawn from its pixels too.
  assert.deepEqual(editor.state.section?.area, [0, 0, 2880, 1920]);
  assert.equal(style.width, '960px');
});

test('a small crop that is enlarged gets its pixels without zooming', async () => {
  // 192 x 128 pixels, of which the preview has 96 x 64.
  await openPhoto('photo.dng', 2);
  await settle();
  assert.deepEqual(editor.state.section, { area: [0, 0, 192, 128], width: 960, height: 640 });
  assert.equal(view().scale, 1);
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
  // The photo is 2880 high now, and 640 on the stage.
  assert.equal(view().scale, 4.5);
  editor.simulateDeviceLoss();
  await settle();
  assert.equal(view().scale, 4.5);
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
