// The way from the button to a saved JPEG. The engine is made up, see
// testing/edit-page.ts. Whether the file is right is tested in Rust.
import './testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import type { ErrorCode } from '../../shared/errors.ts';
import { openExport, undo } from './actions.ts';
import { canEdit, editor, exporter } from './app.ts';
import { wholeCrop } from './crop.ts';
import { describeProblem, exportName, Exporter } from './export.ts';
import { defaultParams } from './params.ts';
import {
  gpus,
  openPage,
  openPhoto,
  params,
  PHOTO,
  refuse,
  settle,
  steps,
  SHOT,
} from './testing/edit-page.ts';

const LARGE = { width: 8160, height: 6120 };
let saved: File[] = [];
let shared: File[] = [];
/** What happens in the menu of the system. */
let inMenu: () => void = () => {};
let hasMenu = true;
const newPage = () =>
  new Exporter(editor, {
    save: (file) => saved.push(file),
    canShare: () => hasMenu,
    share: async (file) => {
      inMenu();
      shared.push(file);
    },
  });
let page = newPage();
let now = 0;

beforeEach(async () => {
  mock.method(console, 'warn', () => {});
  // Far from the last loss of the test before.
  now += 1_000_000;
  mock.method(performance, 'now', () => now);
  saved = [];
  shared = [];
  inMenu = () => {};
  hasMenu = true;
  localStorage.setItem('anthotype.export-place', '');
  SHOT.place = null;
  page = newPage();
  PHOTO.crop = LARGE;
  await openPhoto('PXL_1234.RAW-02.dng');
});
afterEach(() => {
  mock.restoreAll();
  PHOTO.crop = { width: 96, height: 64 };
});

/** What the made-up engine was asked for. */
const asked = async () => JSON.parse((await saved.at(-1)?.text()) ?? '{}');

test('a file gets the name of the original', () => {
  assert.equal(exportName('P4050032.ORF'), 'P4050032.jpg');
  assert.equal(exportName('PXL_1234.RAW-02.dng'), 'PXL_1234.RAW-02.jpg');
  assert.equal(exportName('no ending'), 'no ending.jpg');
  assert.equal(exportName('.hidden'), '.hidden.jpg');
  assert.equal(exportName(''), 'photo.jpg');
  // The original must not be replaced.
  assert.equal(exportName('000012.jpg'), '000012-edited.jpg');
  assert.equal(exportName('P4050032.JPG'), 'P4050032-edited.jpg');
  assert.equal(exportName('scan.jpeg'), 'scan.jpg');
});

test('the sizes are those of the finished picture', () => {
  page.open();
  assert.equal(page.state.step, 'choose');
  assert.equal(page.state.size, 'full');
  assert.deepEqual(page.state.sizes, { full: LARGE, small: { width: 2048, height: 1536 } });
  page.close();

  // The right half, before the page had time to draw it.
  const frame = { x: 0.75, y: 0.5, width: 0.5, height: 1 };
  const crop = { ...wholeCrop(LARGE), frame, chosen: frame };
  editor.setParams({ ...params(), crop });
  page.open();
  assert.deepEqual(page.state.sizes.full, { width: 4080, height: 6120 });
});

test('a photo is never made larger', async () => {
  for (const [width, hasSmall] of [
    [2049, true],
    [2048, false],
    [600, false],
  ] as const) {
    PHOTO.crop = { width, height: 400 };
    await openPhoto();
    page.open();
    assert.equal(page.state.sizes.small !== null, hasSmall);
  }
});

test('the file has the edits and is saved at once', async () => {
  editor.setParams({ ...params(), exposure: 1.5 });
  editor.commit('test');
  editor.compare(true);
  page.open();
  const seen: number[] = [];
  page.store.subscribe(() => {
    if (page.state.step !== 'running') return;
    seen.push(page.state.progress);
    if (page.state.progress > 0) assert.equal(canEdit(), false);
  });
  await page.start(true);
  assert.deepEqual(seen, [0, 0.25, 0.5, 0.75, 1]);
  assert.equal(page.state.step, 'done');
  assert.equal(page.state.saved, true);
  assert.equal(saved.length, 1);
  assert.equal(saved[0]?.name, 'PXL_1234.RAW-02.jpg');
  assert.equal(saved[0]?.type, 'image/jpeg');
  assert.deepEqual(await asked(), {
    longEdge: null,
    shot: { model: 'Synthetic', time: '2026:06:18 08:47:35', place: null },
    params: { ...defaultParams(), exposure: 1.5 },
  });
  assert.equal(canEdit(), true);
  editor.compare(false);
});

test('on a phone, the file is saved when asked, as often as asked', async () => {
  page.open();
  page.choose('small');
  await page.start(false);
  assert.equal(page.state.saved, false);
  assert.equal(saved.length, 0);
  page.save();
  assert.equal(page.state.saved, true);
  page.save();
  assert.equal(saved.length, 2);
  assert.equal((await asked()).longEdge, 2048);
  page.close();
  assert.equal(page.state.file, null);
});

test('the place is only in the file when someone wants it there', async () => {
  const place = { latitude: [[25, 1]] };
  SHOT.place = place;
  await openPhoto();
  page.open();
  assert.equal(page.state.hasPlace, true);
  assert.equal(page.state.wantsPlace, false);
  await page.start(true);
  assert.equal((await asked()).shot.place, null);

  page.open();
  page.setWantsPlace(true);
  await page.start(true);
  assert.deepEqual((await asked()).shot.place, place);
  // It is nowhere where a bug report or the console could get it from.
  assert.equal(JSON.stringify(editor.state).includes('latitude'), false);

  // The next visit.
  page = newPage();
  page.open();
  assert.equal(page.state.wantsPlace, true);
  page.setWantsPlace(false);
  page = newPage();
  page.open();
  assert.equal(page.state.wantsPlace, false);
});

test('a photo without a place does not change the choice', async () => {
  page.open();
  page.setWantsPlace(true);
  page.close();
  page.open();
  assert.equal(page.state.hasPlace, false);
  assert.equal(page.state.wantsPlace, true);
  await page.start(true);
  assert.equal((await asked()).shot.place, null);
});

test('a file can be shared and saved, in any order', async () => {
  page.open();
  await page.start(false);
  assert.equal(page.state.canShare, true);
  assert.equal(page.state.shared, false);
  await page.share();
  assert.equal(page.state.shared, true);
  page.save();
  await page.share();
  assert.deepEqual(shared, [page.state.file, page.state.file]);
  assert.equal(shared[0]?.name, 'PXL_1234.RAW-02.jpg');
  assert.equal(shared[0]?.type, 'image/jpeg');
  assert.equal(saved.length, 1);
});

test('closing the menu for sharing is no error, but a failure is', async () => {
  page.open();
  await page.start(false);
  const stop = (name: string) => () => {
    throw new DOMException('', name);
  };
  for (const name of ['AbortError', 'InvalidStateError']) {
    inMenu = stop(name);
    await page.share();
    assert.equal(page.state.shareFailed, false);
    assert.equal(page.state.step, 'done');
  }
  assert.equal(
    editor.state.recentErrors.some(({ message }) => /sharing/.test(message)),
    false,
  );
  inMenu = stop('NotAllowedError');
  await page.share();
  assert.equal(page.state.shareFailed, true);
  assert.match(editor.state.recentErrors[0]?.message ?? '', /NotAllowedError/);
  page.save();
  assert.equal(page.state.shareFailed, false);
  await page.share();
  inMenu = () => {};
  await page.share();
  assert.equal(page.state.shareFailed, false);
});

test('a file that is too large for other apps can only be saved', async () => {
  gpus.pieceBytes = 50 * 1024 * 1024;
  page.open();
  await page.start(false);
  assert.equal(page.state.canShare, false);
  assert.equal(page.state.step, 'done');
});

test('without such a menu, the file can only be saved', async () => {
  hasMenu = false;
  page.open();
  await page.start(false);
  assert.equal(page.state.canShare, false);
});

test('cancelling goes back to the sizes and keeps the choice', async () => {
  page.open();
  page.choose('small');
  let pieces = 0;
  gpus.whileExporting = (piece) => {
    pieces = piece;
    if (piece === 2) page.cancel();
    // The panel cannot be closed on the way.
    page.close();
    assert.equal(page.state.step, 'running');
  };
  await page.start(true);
  assert.equal(pieces, 2);
  assert.equal(page.state.step, 'choose');
  assert.equal(page.state.size, 'small');
  assert.equal(saved.length, 0);
  assert.equal(editor.state.error, null);
  assert.equal(canEdit(), true);

  gpus.whileExporting = null;
  await page.start(true);
  assert.equal(page.state.step, 'done');
});

test('cancelling at the very end also counts', async () => {
  page.open();
  gpus.whileExporting = (piece) => {
    if (piece === 5) page.cancel();
  };
  await page.start(true);
  assert.equal(page.state.step, 'choose');
  assert.equal(saved.length, 0);
});

test('without enough memory, a smaller size can work', async () => {
  editor.setParams({ ...params(), exposure: 1.5 });
  editor.commit('曝光');
  page.open();
  gpus.whileExporting = () => refuse('OUT_OF_MEMORY');
  await page.start(true);
  assert.equal(page.state.step, 'failed');
  assert.equal(page.state.problem, 'OUT_OF_MEMORY');
  assert.equal(page.canShrink, true);
  // The panel shows it, and the page has it for a bug report.
  assert.equal(editor.state.error, null);
  assert.equal(editor.state.recentErrors[0]?.code, 'OUT_OF_MEMORY');
  assert.equal(params().exposure, 1.5);
  assert.deepEqual(steps(), ['打開照片', '曝光']);

  gpus.whileExporting = null;
  await page.startSmaller(true);
  assert.equal(page.state.step, 'done');
  assert.equal(page.state.problem, null);
  assert.equal(page.canShrink, false);
  assert.equal((await asked()).longEdge, 2048);
});

test('a lost device is rebuilt, and the export can be tried again', async () => {
  editor.setParams({ ...params(), exposure: 1.5 });
  editor.commit('曝光');
  page.open();
  gpus.whileExporting = () => {
    // The loss is reported a moment after something else has failed.
    setTimeout(() => gpus.screen.loseDevice());
    refuse('GPU_FAILED');
  };
  await page.start(true);
  assert.equal(page.state.problem, 'GPU_DEVICE_LOST');
  assert.equal(page.state.step, 'failed');
  assert.equal(gpus.screens.length, 2);
  assert.equal(editor.state.error, null);
  assert.equal(canEdit(), true);
  assert.equal(params().exposure, 1.5);

  gpus.whileExporting = null;
  await page.start(true);
  assert.equal(page.state.step, 'done');
  assert.equal((await asked()).params.exposure, 1.5);
});

test('a failure after cancelling does not matter', async () => {
  page.open();
  gpus.whileExporting = () => {
    page.cancel();
    refuse('OUT_OF_MEMORY');
  };
  await page.start(true);
  assert.equal(page.state.step, 'choose');
});

test('when the engine was gone before the export, the page can still try again', async () => {
  page.open();
  gpus.missing.add('webgpu').add('webgl2');
  editor.simulateDeviceLoss();
  await settle();
  assert.equal(editor.state.gpu, null);
  await page.start(true);
  assert.equal(page.state.step, 'closed');
  assert.equal(editor.state.error?.code, 'GPU_UNAVAILABLE');
});

test('when no engine is left, the page says so instead of the panel', async () => {
  page.open();
  gpus.whileExporting = () => {
    gpus.missing.add('webgpu').add('webgl2');
    gpus.screen.loseDevice();
  };
  await page.start(true);
  assert.equal(page.state.step, 'closed');
  assert.equal(editor.state.error?.code, 'GPU_DEVICE_LOST');
});

test('a photo that cannot be drawn cannot be exported', async () => {
  const whiteBalance = { mode: 'custom', temperature: 2000, tint: 100 } as const;
  editor.setParams({ ...params(), whiteBalance });
  await settle();
  assert.equal(editor.state.error?.code, 'PARAMS_INVALID');
  openExport();
  assert.equal(exporter.isOpen, false);
});

test('the button needs a photo, and nothing is undone behind the panel', async () => {
  await openPage();
  await editor.loadChart();
  openExport();
  assert.equal(exporter.isOpen, false);

  await openPhoto();
  editor.setParams({ ...params(), exposure: 1.5 });
  editor.commit('曝光');
  openExport();
  assert.equal(exporter.isOpen, true);
  undo();
  assert.equal(params().exposure, 1.5);
  exporter.close();
  undo();
  assert.equal(params().exposure, 0);
});

test('a failure says what can be done now', () => {
  const memory = '記憶體不夠算這麼大的照片。調整都還在，';
  for (const code of ['OUT_OF_MEMORY', 'GPU_OUT_OF_MEMORY'] as const) {
    assert.equal(describeProblem(code, true), `${memory}可以改用比較小的尺寸。`);
    assert.equal(describeProblem(code, false), `${memory}請關掉其他分頁或程式，再試一次。`);
  }
  assert.equal(
    describeProblem('IMAGE_TOO_LARGE', true),
    '照片太大。調整都還在，可以改用比較小的尺寸。',
  );
  const describe = (code: ErrorCode) => describeProblem(code, false);
  assert.equal(describe('GPU_DEVICE_LOST'), '顯示卡中斷過，已經恢復。調整都還在，可以再試一次。');
  assert.equal(describe('EXPORT_FAILED'), '寫不出 JPEG。調整都還在，可以再試一次。');
  assert.equal(
    describeProblem('GPU_FAILED', true),
    '算圖失敗。調整都還在，可以再試一次，或改用比較小的尺寸。',
  );
});
