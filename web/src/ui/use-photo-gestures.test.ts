// Zooming, moving and pulling on the photo. It is 960 x 640 on a stage whose
// middle is 0, 0.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test, type TestContext } from 'node:test';
import { redo, undo } from '../actions.ts';
import { editor, toastText } from '../app.ts';
import { pickedColor, selectAmount, selectColor } from '../color-mix-editing.ts';
import { wholeCrop } from '../crop.ts';
import { selectChannel } from '../curve-editing.ts';
import { newHistory } from '../history.ts';
import { type Channel, type Crop, defaultParams, type MixColor } from '../params.ts';
import { type PullTarget, pullTarget, setPullable, togglePulling } from '../pulling.ts';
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

/** Another file of the photo, with a crop in its steps. */
const openOtherFile = (crop: Crop | null = null) => {
  const history = newHistory({ ...defaultParams(), crop });
  return editor.loadFile(new File([], 'photo.jpg'), async () => ({
    ...{ name: 'photo.jpg', history, keepsPlace: true },
  }));
};

test('another file of the photo is seen at the same place, as large as the last one', async () => {
  doubleTap([240, 0]);
  await settle();
  const { transform } = stage.photo.style;
  // It has other pixels, and until it is there, nothing moves.
  gpus.fullScale = 15;
  let seen: unknown[] = [];
  gpus.whileLoading = () => {
    seen = [stage.photo.style.visibility, stage.photo.style.transform];
  };
  await openOtherFile();
  assert.deepEqual(seen, ['', transform]);
  assert.deepEqual(view(), { x: -480, y: 0, scale: 3 });
  // Now 48 of the 96 pixels, whose middle is at 67.2. The place was at 64, and
  // each of them is 30 wide.
  const frame = { x: 0.7, y: 0.5, width: 0.5, height: 1 };
  const crop = { ...wholeCrop({ width: 96, height: 64 }), frame, chosen: frame };
  await openOtherFile(crop);
  assert.deepEqual(view(), { x: 96, y: 0, scale: 3 });
  // And back.
  await openOtherFile();
  assert.deepEqual(view(), { x: -480, y: 0, scale: 3 });
  // Someone who sees the whole photo goes on seeing it.
  doubleTap([0, 0]);
  await openOtherFile(crop);
  assert.deepEqual(view(), { x: 0, y: 0, scale: 1 });
});

test('a file that cannot be shown does not leave the last one on the screen', async () => {
  gpus.tooSmall.add('webgpu').add('webgl2');
  await openOtherFile();
  assert.equal(stage.photo.style.visibility, 'hidden');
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

/** Shows a panel with the button for pulling, and presses it. */
function turnOn(t: TestContext, target: PullTarget): void {
  setPullable(target, true);
  togglePulling(target);
  t.after(() => {
    if (pullTarget() === target) togglePulling(target);
    setPullable(target, false);
  });
}

test('pulling on the photo changes the curve at the brightness there', async (t) => {
  turnOn(t, 'curve');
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
  turnOn(t, 'curve');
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
  togglePulling('curve');
  t.after(() => togglePulling('curve'));
  stage.drag([0, 0], [0, -26]);
  await settle();
  assert.equal(curve().length, 2);
});

const saturation = (color: MixColor) => params().colorMix[color].saturation;
/** As much of red, orange, yellow and so on is where the finger is. */
const lookAt = (...colors: number[]) => {
  gpus.colors = [...colors, 0, 0, 0, 0, 0, 0, 0, 0].slice(0, 8);
};

test('pulling on the photo changes the colors there together', async (t) => {
  turnOn(t, 'mix');
  selectAmount('saturation');
  // Leaves: more yellow than green, and less than a quarter as much orange.
  lookAt(0, 0.1, 0.6, 0.3);
  // Up is more, and two pixels are one step for the color that is there most.
  stage.drag([0, 0], [0, -40]);
  await settle();
  assert.deepEqual([saturation('yellow'), saturation('green'), saturation('orange')], [20, 10, 0]);
  assert.deepEqual(steps(), ['打開照片', '混色 黃、綠 飽和度']);
  // The next one goes on from there, also for another amount.
  stage.drag([0, 0], [0, 80]);
  await settle();
  assert.deepEqual([saturation('yellow'), saturation('green')], [-20, -10]);
  selectAmount('luminance');
  stage.drag([0, 0], [0, 20]);
  await settle();
  assert.equal(params().colorMix.yellow.luminance, -10);
  assert.equal(steps().at(-1), '混色 黃、綠 明度');
  undo();
  assert.equal(params().colorMix.yellow.luminance, 0);
  assert.equal(saturation('yellow'), -20);
});

test('a pull ends at the end of the slider', async (t) => {
  turnOn(t, 'mix');
  selectAmount('saturation');
  lookAt(0, 0, 1, 0.5);
  stage.drag([0, 0], [0, -300]);
  await settle();
  assert.deepEqual([saturation('yellow'), saturation('green')], [100, 75]);
});

test('undo during a pull is not taken back by it', async (t) => {
  turnOn(t, 'mix');
  selectAmount('saturation');
  lookAt(1);
  stage.drag([0, 0], [0, -40]);
  await settle();
  stage.down([0, 0]);
  await settle();
  undo();
  stage.move([0, -20]);
  stage.up([0, -20]);
  assert.equal(saturation('red'), 0);
  redo();
  assert.equal(saturation('red'), 20);
});

test('a press on the photo picks the color, and only a pull is a step', async (t) => {
  turnOn(t, 'mix');
  selectAmount('hue');
  selectColor('red');
  lookAt(0, 0, 0, 0, 0.2, 0.8);
  stage.down([0, 0]);
  await settle();
  assert.equal(pickedColor(), 'blue');
  assert.equal(toastText(), '色相：藍 0、水藍 0');
  stage.up([0, 0]);
  assert.equal(toastText(), null);
  assert.deepEqual(steps(), ['打開照片']);
});

test('gray has no color to pull', async (t) => {
  turnOn(t, 'mix');
  selectColor('red');
  lookAt(0, 0, 0.03, 0.03);
  stage.drag([0, 0], [0, -40]);
  await settle();
  assert.equal(toastText(), '這裡幾乎沒有顏色');
  assert.equal(pickedColor(), 'red');
  assert.deepEqual(params().colorMix, defaultParams().colorMix);
  assert.deepEqual(steps(), ['打開照片']);
});

test('a second finger takes the pull of the colors back', async (t) => {
  turnOn(t, 'mix');
  selectAmount('saturation');
  lookAt(1);
  stage.down([-40, 0], { id: 1 });
  stage.move([-40, -20], { id: 1 });
  await settle();
  assert.equal(saturation('red'), 10);
  stage.down([40, -20], { id: 2 });
  stage.move([-80, -20], { id: 1 });
  stage.move([80, -20], { id: 2 });
  stage.up([-80, -20], { id: 1 });
  stage.up([80, -20], { id: 2 });
  assert.equal(saturation('red'), 0);
  assert.deepEqual(steps(), ['打開照片']);
});

test('colors are looked for below the finger, in a place of the same size when zoomed', async (t) => {
  turnOn(t, 'mix');
  lookAt(1);
  stage.drag([240, 160], [240, 140]);
  await settle();
  assert.deepEqual(gpus.pickedColors, [0.75, 0.75, 28 / 960]);
  stage.pinch(80, 160);
  stage.drag([240, 160], [240, 140]);
  await settle();
  assert.deepEqual(gpus.pickedColors, [0.625, 0.625, 14 / 960]);
});

test('only one of the curve and the mix can be pulled', (t) => {
  // A wide screen shows both.
  turnOn(t, 'curve');
  turnOn(t, 'mix');
  assert.equal(pullTarget(), 'mix');
  togglePulling('curve');
  assert.equal(pullTarget(), 'curve');
  setPullable('curve', false);
  assert.equal(pullTarget(), null);
  togglePulling('curve');
});
