// Masks on the photo, which is 960 x 640 on a stage whose middle is 0, 0.
import './testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { redo, reset, undo } from './actions.ts';
import { editor, toastText } from './app.ts';
import { cropOf } from './crop-editing.ts';
import {
  addShape,
  deleteMask,
  invertMask,
  maskEditing,
  maskPlacing,
  selectMask,
  toggleMask,
  toggleShowing,
} from './mask-editing.ts';
import { maskAdjustments, maskName, softnessAdjustment } from './masks.ts';
import type { LinearShape, Mask } from './params.ts';
import { FakeStage, gpus, openPhoto, params, settle, steps } from './testing/edit-page.ts';
import { followPhoto } from './ui/use-photo-gestures.ts';
import { zoomState } from './zoom.ts';

let stage: FakeStage;
let leave: () => void;
const open = () => {
  stage = new FakeStage();
  leave = followPhoto(stage as unknown as HTMLElement, stage.photo as unknown as HTMLElement, 36);
};
beforeEach(async () => {
  await openPhoto();
  editor.setMasking(true);
  open();
});
afterEach(() => {
  leave();
  editor.setMasking(false);
});

const mask = (index = 0): Mask => {
  const found = params().masks[index];
  assert.ok(found);
  return found;
};
const gradient = (index = 0): LinearShape => {
  const [shape] = mask(index).shapes;
  assert.equal(shape?.kind, 'linear');
  return shape as LinearShape;
};
/** Both ends, in pixels from the middle of the photo. */
const ends = (index = 0) => {
  const { from, to } = gradient(index);
  return [from, to].map((place) =>
    [(place[0] - 0.5) * 960, (place[1] - 0.5) * 640].map((v) => Math.round(v) || 0),
  );
};
/** Moves the exposure of a mask, like a slider. */
const expose = (value: number, index = 0) => {
  const [exposure] = maskAdjustments(mask(index).id, maskName(mask(index)), 'light');
  assert.ok(exposure);
  editor.setParams(exposure.set(params(), value, { temperature: 5000, tint: 0 }));
  editor.commit(`${exposure.name} ${exposure.format(value)}`);
};

test('the red comes with a new mask and goes with its first edit', async () => {
  const { showing } = maskEditing();
  assert.equal(showing, false);
  addShape('linear');
  await settle();
  assert.equal(maskEditing().showing, true);
  assert.equal(gpus.screen.mask, 0);
  // Moving it is no reason to hide where it is.
  stage.drag([0, -77], [0, 0]);
  assert.equal(maskEditing().showing, true);
  expose(-1);
  await settle();
  assert.equal(maskEditing().showing, false);
  assert.equal(gpus.screen.mask, undefined);
  addShape('linear');
  await settle();
  assert.equal(gpus.screen.mask, 1);
  // Not in the picture for the list, and back afterwards.
  editor.withPicture(() => assert.equal(gpus.screen.mask, undefined));
  assert.equal(gpus.screen.mask, 1);
  // The unedited photo has no masks.
  editor.compare(true);
  await settle();
  assert.equal(gpus.screen.mask, undefined);
  editor.compare(false);
  // Nor are they shown next to the other tools.
  editor.setCropping(true);
  await settle();
  assert.equal(editor.state.masking, false);
  assert.equal(gpus.screen.mask, undefined);
});

test('handles change the mask, and each drag is a step', async () => {
  addShape('linear');
  assert.deepEqual(ends(), [
    [0, -192],
    [0, 38],
  ]);
  stage.drag([0, -77], [100, -57]);
  assert.deepEqual(ends(), [
    [100, -172],
    [100, 58],
  ]);
  stage.drag([100, -172], [300, -172]);
  assert.deepEqual(ends()[0], [300, -172]);
  assert.equal(toastText(), null);
  assert.deepEqual(steps(), ['打開照片', '新增線性 1', '線性 1 移動', '線性 1 方向']);
  undo();
  // The line on the right, far from its point. The point of the finger counts.
  stage.drag([400, -170], [380, -130]);
  assert.deepEqual(ends(), [
    [100, -132],
    [100, 58],
  ]);
  assert.equal(steps().at(-1), '線性 1 範圍');
  undo();
  undo();
  undo();
  assert.equal(params().masks.length, 0);
  redo();
  assert.equal(maskEditing().selected, mask().id);
});

test('a press without a drag is no step, and pans or zooms where there is no handle', () => {
  addShape('linear');
  stage.drag([0, -77], [2, -76]);
  assert.equal(steps().length, 2);
  for (const timeStamp of [1000, 1100]) {
    stage.down([200, -192], { timeStamp });
    stage.up([200, -192], { timeStamp });
  }
  assert.ok(zoomState().view.scale > 1);
  stage.drag([300, 250], [280, 240]);
  assert.equal(steps().length, 2);
});

test('a second finger or the browser puts the mask back', () => {
  addShape('linear');
  const before = params();
  const finger = (id: number) => ({ id, pointerType: 'touch' as const });
  stage.down([0, -70], finger(1));
  stage.move([0, 20], finger(1));
  assert.notEqual(params(), before);
  stage.down([80, 20], finger(2));
  assert.equal(params(), before);
  stage.move([160, 20], finger(2));
  stage.up([160, 20], finger(2));
  stage.up([0, 20], finger(1));
  assert.equal(params(), before);
  assert.ok(zoomState().view.scale > 1);
  stage.wheel([0, 0], 5000);

  stage.down([0, -70], finger(1));
  stage.move([0, 20], finger(1));
  stage.cancel([0, 20], finger(1));
  assert.equal(params(), before);
  assert.equal(steps().length, 2);
  // Leaving in the middle of a drag keeps it, as a step.
  stage.down([0, -70]);
  stage.move([0, 20]);
  leave();
  assert.equal(steps().at(-1), '線性 1 移動');
  open();
});

test('a drag that comes back to where it started is no step', () => {
  addShape('linear');
  // Turned, so that the way there and back is not exact.
  editor.setParams({
    ...params(),
    crop: { ...cropOf(editor.state).crop, angle: 7, turns: 1, flip: true },
  });
  editor.commit('裁切');
  const before = params();
  const count = steps().length;
  const { from, to } = gradient();
  const { toStage } = maskPlacing(editor.state, zoomState());
  const middle = toStage([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]);
  stage.down([middle.x, middle.y]);
  stage.move([middle.x + 21, middle.y + 13]);
  assert.notDeepEqual(params(), before);
  stage.move([middle.x, middle.y]);
  stage.up([middle.x, middle.y]);
  assert.deepEqual(params(), before);
  assert.equal(steps().length, count);
});

test('a drag that ends while the GPU comes back is still a step', () => {
  addShape('linear');
  stage.down([0, -77]);
  stage.move([0, 0]);
  editor.store.set({ busy: true });
  stage.up([0, 0]);
  editor.store.set({ busy: false });
  assert.equal(steps().at(-1), '線性 1 移動');
});

test('the wheel does not zoom while a handle is held', () => {
  addShape('linear');
  stage.down([0, -77]);
  stage.wheel([0, 0], -500);
  assert.equal(zoomState().view.scale, 1);
  stage.up([0, -77]);
});

test('the point of another mask selects it, and can be dragged at once', () => {
  addShape('linear');
  stage.drag([0, -77], [-300, 100]);
  addShape('linear');
  assert.equal(maskEditing().selected, mask(1).id);
  stage.down([-300, 100]);
  stage.up([-300, 100]);
  assert.equal(maskEditing().selected, mask(0).id);
  assert.equal(steps().length, 4);
  // The other one is where new ones are.
  stage.drag([0, -77], [50, -77]);
  assert.equal(maskEditing().selected, mask(1).id);
  assert.equal(steps().at(-1), '線性 2 移動');
  assert.equal(stage.style.cursor, '');
  stage.move([50, -77]);
  assert.equal(stage.style.cursor, 'move');
  stage.move([-300, 100]);
  assert.equal(stage.style.cursor, 'pointer');
  // With another tool, a press on the same place is not for masks.
  editor.setMasking(false);
  stage.drag([50, -77], [0, 0]);
  assert.equal(steps().at(-1), '線性 2 移動');
});

test('masks are turned off, deleted and reset, and all of it can be undone', async () => {
  addShape('linear');
  expose(-1);
  toggleMask(mask().id);
  assert.deepEqual([mask().enabled, mask().amounts.exposure], [false, -1]);
  toggleMask(mask().id);
  deleteMask(mask().id);
  assert.equal(params().masks.length, 0);
  assert.deepEqual(steps().slice(2), [
    '線性 1 曝光 -1.00',
    '關掉線性 1',
    '打開線性 1',
    '刪除線性 1',
  ]);
  undo();
  assert.equal(mask().amounts.exposure, -1);
  reset();
  assert.equal(params().masks.length, 0);
  undo();
  assert.equal(params().masks.length, 1);
});

test('the 17th mask is refused with a reason', () => {
  for (let i = 0; i < 16; i++) addShape('linear');
  const before = params();
  assert.equal(before.masks.length, 16);
  addShape('linear');
  assert.match(toastText() ?? '', /最多 16 個/);
  assert.equal(params(), before);
  assert.equal(steps().length, 17);
  selectMask(null);
});

// The last one, because the choice stays.
test('once the user has pressed the button, only the button decides', () => {
  addShape('linear');
  toggleShowing();
  assert.equal(maskEditing().showing, false);
  addShape('linear');
  assert.equal(maskEditing().showing, false);
  toggleShowing();
  expose(-1, 1);
  assert.equal(maskEditing().showing, true);
});

test('a circle is moved, resized, turned and inverted, and its fading changed', async () => {
  // The photo is 960 x 640 here, so its radius is 0.26 * 640 = 166.4 pixels.
  addShape('radial');
  addShape('radial');
  addShape('linear');
  undo();
  undo();
  const shape = () => {
    const [shape] = mask().shapes;
    assert.ok(shape?.kind === 'radial');
    return shape;
  };
  selectMask(mask().id);
  const near = (actual: number, expected: number) =>
    assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} instead of ${expected}`);
  stage.down([166, 0]);
  stage.move([262, 0]);
  assert.equal(toastText(), null);
  stage.move([167, 3]);
  assert.equal(toastText(), '正圓');
  stage.move([262, 0]);
  stage.up([262, 0]);
  near(shape().radius[0], (166.4 + 96) / 960);
  near(shape().radius[1], 166.4 / 960);
  // Anywhere inside of it, away from the points.
  stage.drag([100, 50], [148, 50]);
  near(shape().center[0], 0.55);
  // A tap there can be one of a double tap.
  const count = steps().length;
  for (const timeStamp of [1000, 1100]) {
    stage.down([100, 50], { timeStamp });
    stage.up([100, 50], { timeStamp });
  }
  assert.ok(zoomState().view.scale > 1);
  stage.wheel([0, 0], 5000);
  assert.equal(steps().length, count);
  // From above the middle to the right of it.
  stage.drag([48, -200], [248, 0]);
  near(shape().angle, 90);
  invertMask(mask().id);
  assert.equal(shape().invert, true);

  await settle();
  const softness = softnessAdjustment(mask().id, maskName(mask()));
  editor.setParams(softness.set(params(), 20, { temperature: 5000, tint: 0 }));
  editor.commit(`${softness.name} ${softness.format(20)}`);
  // It has to be seen while its edge changes.
  assert.equal(maskEditing().showing, true);
  assert.equal(shape().softness, 20);
  assert.deepEqual(steps().slice(1), [
    '新增圓形 1',
    '圓形 1 大小',
    '圓形 1 移動',
    '圓形 1 旋轉',
    '圓形 1 反轉',
    '圓形 1 柔邊 20',
  ]);
});
