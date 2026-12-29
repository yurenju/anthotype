// Sliders, steps and undo, by hand and with keys.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { redo, reset, showStep, undo } from '../actions.ts';
import { type Adjustment, COLOR, EFFECTS, LIGHT } from '../adjustments.ts';
import { editor, soak } from '../app.ts';
import { mixAdjustment } from '../color-mix.ts';
import { defaultParams } from '../params.ts';
import { AS_SHOT, file, Hand, keyEvent, openPhoto, params, steps } from '../testing/edit-page.ts';
import { newSliding, slidingEvents } from './sliding.ts';

beforeEach(() => openPhoto());
afterEach(() => {
  soak.store.set({ running: false });
});

function slider(id: string, width = 200) {
  const all = [...LIGHT, ...COLOR.raw, ...EFFECTS, mixAdjustment('blue', 'luminance')];
  const adjustment = all.find((one) => one.id === id) as Adjustment;
  const state = newSliding();
  // New ones for every event, like after every render.
  const get = () =>
    slidingEvents(state, adjustment, () => (adjustment.max - adjustment.min) / width);
  return {
    hand: new Hand(() => get().events),
    press: (key: string, change?: Partial<KeyboardEvent>) =>
      get().events.onKeyDown(keyEvent(key, change)),
    release: () => get().events.onKeyUp(),
    blur: () => get().events.onBlur(),
    leave: () => get().finish(),
  };
}

test('sliders move from where they are, not to the finger', () => {
  const { hand } = slider('exposure');
  hand.tap([150, 0]);
  assert.equal(params().exposure, 0);
  hand.wait();
  // The first 3 pixels only tell that it is a drag. 20 pixels are one stop.
  hand.drag([150, 0], [173, 0]);
  assert.equal(params().exposure, 1);
  hand.drag([20, 0], [43, 0]);
  assert.equal(params().exposure, 2);
  assert.deepEqual(steps(), ['打開照片', '曝光 +1.00', '曝光 +2.00']);
});

test('sliders end at their range', () => {
  const { hand } = slider('exposure');
  hand.drag([0, 0], [500, 0]);
  assert.equal(params().exposure, 5);
  hand.drag([0, 0], [-500, 0]);
  assert.equal(params().exposure, -5);
  // What was outside before, such as the light of a shot, starts at the end.
  editor.setParams({ ...params(), exposure: 9 });
  hand.drag([43, 0], [20, 0]);
  assert.equal(params().exposure, 4);
});

test('a double tap goes back to the light of the shot', () => {
  const { hand } = slider('temperature');
  hand.drag([0, 0], [40, 0]);
  assert.equal(params().whiteBalance.mode, 'custom');
  hand.tap([0, 0]);
  hand.tap([0, 0]);
  assert.deepEqual(params().whiteBalance, { mode: 'asShot' });
  assert.equal(steps().at(-1), `色溫 ${Math.round(AS_SHOT.temperature)} K`);
});

test('sliders work with the keyboard', () => {
  const exposure = slider('exposure');
  const press = (key: string, change?: Partial<KeyboardEvent>) => {
    exposure.press(key, change);
    return params().exposure;
  };
  assert.equal(press('ArrowRight'), 0.05);
  assert.equal(press('ArrowUp'), 0.1);
  assert.equal(press('ArrowLeft', { shiftKey: true }), -0.4);
  assert.equal(press('End'), 5);
  assert.equal(press('Home'), -5);
  assert.equal(press('ArrowRight', { ctrlKey: true }), -5);
  // From a light that is between two steps.
  slider('tint').press('ArrowLeft');
  const { whiteBalance } = params();
  assert.equal(whiteBalance.mode === 'custom' && whiteBalance.tint, 8);
});

test('a held key is one step, which ends with the key or the focus', () => {
  const clarity = slider('clarity');
  for (let i = 0; i < 8; i++) clarity.press('ArrowRight');
  assert.deepEqual(steps(), ['打開照片']);
  clarity.release();
  assert.deepEqual(steps(), ['打開照片', '清晰度 +8']);
  clarity.press('ArrowRight');
  clarity.blur();
  assert.deepEqual(steps(), ['打開照片', '清晰度 +8', '清晰度 +9']);
});

test('a touch without a change is no step', () => {
  const { hand } = slider('exposure');
  hand.tap([0, 0]);
  hand.wait();
  hand.down([0, 0]);
  hand.move([40, 0]);
  assert.notEqual(params().exposure, 0);
  hand.move([3, 0]);
  hand.up([3, 0]);
  assert.deepEqual(steps(), ['打開照片']);
});

test('a drag that the browser takes away changes nothing', () => {
  const { hand } = slider('exposure');
  hand.down([0, 0]);
  hand.move([60, 0]);
  hand.cancel([60, 0]);
  assert.equal(params().exposure, 0);
  assert.deepEqual(steps(), ['打開照片']);
});

test('leaving in the middle of a drag makes a step', () => {
  const { hand, leave } = slider('exposure');
  hand.down([0, 0]);
  hand.move([23, 0]);
  leave();
  assert.deepEqual(steps(), ['打開照片', '曝光 +1.00']);
  leave();
  assert.equal(steps().length, 2);
});

test('every step can be undone, but not in the middle of a drag', () => {
  const { hand } = slider('exposure');
  hand.down([0, 0]);
  hand.move([23, 0]);
  // This would fight with the finger.
  undo();
  assert.equal(params().exposure, 1);
  hand.up([23, 0]);
  hand.drag([0, 0], [23, 0]);
  undo();
  assert.equal(params().exposure, 1);
  undo();
  undo();
  assert.equal(params().exposure, 0);
  redo();
  redo();
  redo();
  assert.equal(params().exposure, 2);
});

test('going back to a step and changing something drops the later ones', () => {
  const { hand } = slider('exposure');
  for (let i = 0; i < 3; i++) hand.drag([0, 0], [23, 0]);
  showStep(1);
  assert.equal(params().exposure, 1);
  assert.equal(steps().length, 4);
  const tint = slider('tint');
  tint.press('ArrowRight');
  tint.release();
  assert.equal(steps().length, 3);
  assert.match(steps()[2] ?? '', /^色調/);
});

test('reset is a step that can be undone', () => {
  const { hand } = slider('exposure');
  hand.drag([0, 0], [23, 0]);
  reset();
  assert.deepEqual(params(), defaultParams());
  assert.equal(steps().at(-1), '重設');
  undo();
  assert.equal(params().exposure, 1);
});

test('a step of the mix says which color it was, and reset undoes the mix too', () => {
  const { hand } = slider('blue-luminance');
  // One pixel is one step here, and the first 3 only tell that it is a drag.
  hand.drag([43, 0], [20, 0]);
  assert.equal(params().colorMix.blue.luminance, -20);
  assert.deepEqual(steps(), ['打開照片', '混色 藍 明度 -20']);
  reset();
  assert.deepEqual(params(), defaultParams());
  undo();
  assert.equal(params().colorMix.blue.luminance, -20);
  undo();
  assert.deepEqual(params(), defaultParams());
});

test('a slider that is touched during the soak test makes no step', () => {
  const exposure = slider('exposure');
  soak.store.set({ running: true });
  // What the soak test does.
  editor.setParams({ ...params(), exposure: 0.7 });
  exposure.hand.drag([0, 0], [23, 0]);
  exposure.press('ArrowRight');
  exposure.release();
  exposure.blur();
  undo();
  reset();
  assert.equal(params().exposure, 0.7);
  assert.deepEqual(steps(), ['打開照片']);
});

/** Another file takes the place of the photo, once `decoded` resolves. */
function openAnother() {
  const { promise, resolve } = Promise.withResolvers<void>();
  file.before = promise;
  const opened = editor.loadFile(new File([], 'other.dng'));
  return async () => {
    resolve();
    file.before = null;
    await opened;
  };
}

test('a drag that began with another photo does not change this one', async () => {
  const { hand, press, release } = slider('exposure');
  for (const end of ['up', 'cancel'] as const) {
    hand.drag([0, 0], [43, 0]);
    hand.down([0, 0]);
    await openAnother()();
    hand.move([60, 0]);
    hand[end]([60, 0]);
    assert.deepEqual([params().exposure, steps()], [0, ['打開照片']]);
  }
  press('ArrowRight');
  release();
  assert.deepEqual(steps(), ['打開照片', '曝光 +0.05']);
});

test('a drag that the browser takes away while a file is decoded ends', async () => {
  const { hand } = slider('exposure');
  hand.down([0, 0]);
  hand.move([43, 0]);
  const decoded = openAnother();
  await new Promise(setImmediate);
  hand.cancel([43, 0]);
  assert.equal(editor.isChanging, false);
  await decoded();
});
