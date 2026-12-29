// Points of the curve, by hand and with keys.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { undo } from '../actions.ts';
import { editor } from '../app.ts';
import { removeSelected, selectChannel, selection } from '../curve-editing.ts';
import type { Channel } from '../params.ts';
import { Hand, keyEvent, openPhoto, params, steps, toLevels } from '../testing/edit-page.ts';
import { chartEvents, newChartMemory } from './curve-chart.ts';

const STRAIGHT = [
  [0, 0],
  [1, 1],
];
/** 255 pixels for 255 levels, so a place is a level. */
const at = (input: number, output: number) => [10 + input, 20 + 255 - output] as const;
const curve = (channel: Channel = 'all') =>
  params().curve[channel].map((point) => point.map(toLevels));

let focused: number[];
let chart: () => ReturnType<typeof chartEvents>;
let mouse: Hand;
beforeEach(async () => {
  await openPhoto();
  selectChannel('all');
  focused = [];
  const memory = newChartMemory();
  chart = () =>
    chartEvents(memory, {
      frame: () => ({ left: 10, top: 20, width: 255, height: 255 }),
      focusPoint: (index) => focused.push(index),
    });
  mouse = new Hand(() => chart().drag);
});

test('points are added, moved and removed', () => {
  // Anywhere empty adds a point on the curve, above the place.
  mouse.tap(at(128, 230));
  assert.deepEqual(curve(), [
    [0, 0],
    [128, 128],
    [255, 255],
  ]);
  chart().focusNewPoint();
  assert.deepEqual(focused, [1]);
  mouse.wait();
  mouse.drag(at(128, 128), at(128, 128 + 53));
  assert.deepEqual(curve()[1], [128, 178]);
  removeSelected();
  assert.deepEqual(params().curve.all, STRAIGHT);
  assert.deepEqual(steps(), ['打開照片', '曲線 128 → 128', '曲線 128 → 178', '曲線 刪除點 128']);
});

test('a double tap removes a point, but not one that it added', () => {
  mouse.tap(at(100, 100));
  mouse.tap(at(100, 100));
  assert.equal(curve().length, 3);
  mouse.wait();
  mouse.tap(at(100, 100));
  mouse.tap(at(100, 100));
  assert.deepEqual(params().curve.all, STRAIGHT);

  // The ends move, and always stay.
  mouse.drag(at(0, 0), at(28, 0));
  assert.deepEqual(curve()[0], [25, 0]);
  mouse.tap(at(25, 0));
  mouse.tap(at(25, 0));
  assert.equal(curve().length, 2);
});

test('a finger takes a point without being on it, and a mouse does not', () => {
  mouse.tap(at(128, 128));
  mouse.wait();
  // 25 pixels away, where the finger does not hide the point.
  const finger = new Hand(() => chart().drag, 'touch');
  finger.drag(at(143, 108), at(143, 108 + 28));
  // By as much as the finger moved, not to the finger.
  assert.deepEqual(curve()[1], [128, 153]);
  mouse.tap(at(160, 130));
  assert.equal(curve().length, 4);
});

test('a drag that the browser takes away also takes its new point away', () => {
  mouse.down(at(128, 128));
  mouse.move(at(128, 200));
  mouse.cancel(at(128, 200));
  assert.deepEqual(params().curve.all, STRAIGHT);
  assert.deepEqual(steps(), ['打開照片']);
});

test('each color has its own curve', () => {
  selectChannel('red');
  mouse.drag(at(128, 128), at(128, 50));
  assert.equal(curve('red').length, 3);
  assert.deepEqual(params().curve.all, STRAIGHT);
  assert.match(steps()[1] ?? '', /^曲線（紅） 128 → \d+$/);
  // Undo takes the point away, and with it the selection.
  undo();
  assert.deepEqual(params().curve.red, STRAIGHT);
  assert.equal(selection().index, null);
});

test('points work with the keyboard', () => {
  mouse.tap(at(128, 128));
  const press = (key: string, index = 1, change?: Partial<KeyboardEvent>) => {
    chart().onKeyDown(keyEvent(key, change), index);
  };
  press('ArrowUp', 1, { shiftKey: true });
  press('ArrowUp', 1, { shiftKey: true });
  chart().finishTyping();
  press('ArrowLeft');
  chart().finishTyping();
  assert.deepEqual(curve()[1], [127, 148]);
  assert.equal(steps().length, 4);
  // Holding the key would go on with the next points.
  press('Delete', 1, { repeat: true });
  assert.equal(curve().length, 3);
  press('Delete');
  assert.deepEqual(params().curve.all, STRAIGHT);
  // The focus is on what is now the second point, although nothing is selected.
  press('ArrowDown', 1, { shiftKey: true });
  assert.deepEqual(curve()[1], [255, 245]);
});

test('a drag that began with another photo does not change this one', async () => {
  for (const end of ['up', 'cancel'] as const) {
    mouse.down(at(128, 128));
    mouse.move(at(128, 178));
    await editor.loadFile(new File([], 'other.dng'));
    mouse.move(at(128, 200));
    mouse[end](at(128, 200));
    assert.deepEqual(params().curve.all, STRAIGHT);
    assert.deepEqual(steps(), ['打開照片']);
  }
});
