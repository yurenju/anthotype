// When the visible part is computed from all pixels. The engine is made up, see
// testing/edit-page.ts.
import './testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { canEdit, editor } from './app.ts';
import { wholeCrop } from './crop.ts';
import { nextFrame } from './testing/browser.ts';
import { CLOSEUP, gpus, openPhoto, params, settle } from './testing/edit-page.ts';
import type { Section } from './view.ts';

const section = (x: number): Section => ({ area: [x, 0, 100, 80], width: 100, height: 80 });
const pieces = () => gpus.screen.pieces;

beforeEach(async () => {
  mock.method(console, 'warn', () => {});
  await openPhoto('photo.dng', 10);
  mock.timers.enable({ apis: ['setTimeout'] });
});
afterEach(() => mock.reset());

function look(at: Section | null): void {
  editor.setSection(at);
  nextFrame();
}
/** Long enough for everything. */
function wait(): void {
  mock.timers.tick(299);
  for (let i = 0; i < 20; i++) mock.timers.tick(4);
}

test('it starts when the photo has stayed in place, and draws every piece', () => {
  look(section(0));
  mock.timers.tick(200);
  look(section(10));
  mock.timers.tick(299);
  assert.equal(pieces(), null);
  mock.timers.tick(1);
  assert.equal(pieces(), 1);
  // Only these rows of a sensor that is 100 pixels wide.
  assert.equal(gpus.closeupSamples.length, 3 * 100);
  const { draws } = editor;
  nextFrame();
  assert.equal(editor.draws, draws + 1);
  wait();
  assert.equal(pieces(), CLOSEUP);
  assert.equal(gpus.closeups, 1);
});

test('moving stops it, and it goes on at the new place', () => {
  look(section(0));
  mock.timers.tick(300);
  look(section(50));
  mock.timers.tick(299);
  assert.equal(pieces(), 1);
  wait();
  assert.equal(gpus.closeups, 2);
  assert.equal(pieces(), CLOSEUP);
});

test('sliders change what is there and compute nothing', () => {
  look(section(0));
  wait();
  editor.setParams({ ...params(), denoise: 60 });
  nextFrame();
  assert.equal(gpus.screen.shown?.params.denoise, 60);
  assert.deepEqual(gpus.screen.shown?.section?.slice(0, 2), [0, 0]);
  wait();
  assert.equal(gpus.closeups, 1);
});

test('another part of the photo at the same place is computed again', () => {
  look(section(0));
  wait();
  const crop = { ...wholeCrop({ width: 96, height: 64 }), flip: true };
  editor.setParams({ ...params(), crop });
  nextFrame();
  assert.deepEqual(gpus.screen.shown?.section?.slice(0, 2), [0, 0]);
  wait();
  assert.equal(gpus.closeups, 2);
});

test('a crop with another size never shows a part of the last one', () => {
  look(section(0));
  editor.setParams({ ...params(), crop: { ...wholeCrop({ width: 96, height: 64 }), turns: 1 } });
  nextFrame();
  assert.equal(gpus.screen.shown?.section, undefined);
  assert.equal(editor.state.section, null);
});

test('the memory is free again with the whole photo, a crop and another photo', async () => {
  for (const leave of [
    () => look(null),
    () => {
      editor.setCropping(true);
      nextFrame();
      editor.setCropping(false);
      nextFrame();
    },
  ]) {
    look(section(0));
    wait();
    assert.equal(pieces(), CLOSEUP);
    leave();
    assert.equal(pieces(), null);
  }
  look(section(0));
  mock.timers.tick(200);
  await editor.loadFile(new Blob());
  wait();
  assert.equal(gpus.closeups, 2);
  assert.equal(editor.state.section, null);
});

test('when it fails, the small picture and the edits stay', async () => {
  editor.setParams({ ...params(), exposure: 1 });
  gpus.closeupProblem = 'GPU_OUT_OF_MEMORY';
  look(section(0));
  wait();
  assert.equal(editor.state.error, null);
  assert.equal(editor.state.recentErrors[0]?.code, 'GPU_OUT_OF_MEMORY');
  assert.equal(params().exposure, 1);
  assert.ok(canEdit());
  // Not again with every move, but after the user has zoomed out.
  gpus.closeupProblem = null;
  look(section(10));
  wait();
  assert.equal(gpus.closeups, 0);
  look(null);
  look(section(10));
  wait();
  assert.equal(pieces(), CLOSEUP);
});

test('losing the device for it does not happen again and again', async () => {
  look(section(0));
  mock.timers.tick(300);
  assert.equal(pieces(), 1);
  gpus.screen.loseDevice();
  editor.setParams({ ...params(), exposure: 1 });
  await settle();
  await settle();
  assert.equal(editor.state.deviceLosses > 0, true);
  assert.equal(params().exposure, 1);
  // The page still has the same zoom.
  look(section(0));
  wait();
  assert.equal(gpus.closeups, 1);
  look(null);
  look(section(0));
  wait();
  assert.equal(gpus.closeups, 2);
});

test('an error of the GPU that something else hears of first is no reason to stop editing', () => {
  look(section(0));
  mock.timers.tick(300);
  gpus.screen.fault = 'GPU_OUT_OF_MEMORY';
  editor.setParams({ ...params(), exposure: 1 });
  nextFrame();
  assert.equal(editor.state.error, null);
  assert.equal(pieces(), null);
  nextFrame();
  assert.equal(gpus.screen.shown?.params.exposure, 1);
});

test('an export has the memory for itself, and the closeup comes back', async () => {
  look(section(0));
  wait();
  mock.timers.reset();
  let during: number | null = -1;
  gpus.whileExporting = () => void (during = pieces());
  const exported = await editor.tryExport({
    longEdge: null,
    withPlace: false,
    onProgress: () => {},
    isCancelled: () => false,
  });
  assert.ok(exported.ok);
  assert.equal(during, null);
  mock.timers.enable({ apis: ['setTimeout'] });
  nextFrame();
  wait();
  assert.equal(pieces(), CLOSEUP);
});

test('a pixel of an image has three samples', async () => {
  mock.timers.reset();
  await openPhoto('photo.jpg', 10, 'image');
  mock.timers.enable({ apis: ['setTimeout'] });
  look(section(0));
  wait();
  assert.equal(gpus.closeupSamples.length, 3 * 96 * 3);
});
