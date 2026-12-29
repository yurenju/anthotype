// What the page does when a file, a backend or the GPU fails. The engine is made
// up, see testing/edit-page.ts.
import './testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { AppError } from '../../shared/errors.ts';
import { reset } from './actions.ts';
import { canEdit, editor, soak } from './app.ts';
import { wholeCrop } from './crop.ts';
import { createDiagnostics } from './diagnostics.ts';
import { asNew } from './editor.ts';
import { defaultParams, initialParams, type Params } from './params.ts';
import { file, gpus, openPage, openPhoto, params, settle, steps } from './testing/edit-page.ts';

let now = 0;
beforeEach(() => {
  mock.method(console, 'warn', () => {});
  // Far from the last loss of the test before.
  now += 1_000_000;
  mock.method(performance, 'now', () => now);
});
afterEach(() => mock.restoreAll());

const error = () => editor.state.error?.code ?? null;
const backend = () => editor.state.gpu?.backend;
const edit = (change: Partial<Params>) => {
  editor.setParams({ ...params(), ...change });
  editor.commit('test');
};
async function lose(): Promise<void> {
  editor.simulateDeviceLoss();
  await settle();
}

test('without WebGPU, it takes WebGL2 by itself', async () => {
  await openPage();
  gpus.missing.add('webgpu');
  await editor.start(null);
  assert.equal(backend(), 'webgl2');
  assert.equal(error(), null);
  assert.equal(editor.state.recentErrors[0]?.code, 'GPU_UNAVAILABLE');
});

test('a backend that was asked for is not replaced by the other one', async () => {
  for (const wanted of ['webgpu', 'webgl2'] as const) {
    await openPage();
    gpus.missing.add(wanted);
    await editor.start(wanted);
    assert.equal(error(), 'GPU_UNAVAILABLE');
    assert.equal(editor.state.gpu, null);
  }
});

test('a bad file does not take the photo and its edits away', async () => {
  await openPhoto();
  edit({ exposure: 0.05 });
  file.problem = 'RAW_CORRUPT';
  await editor.loadFile(new Blob());
  assert.equal(error(), 'RAW_CORRUPT');
  assert.equal(params().exposure, 0.05);
  assert.equal(editor.state.photo?.model, 'Synthetic');
  editor.dismissError();
  assert.equal(error(), null);

  // The next one starts over.
  file.problem = null;
  await editor.loadFile(new Blob());
  assert.deepEqual(params(), defaultParams());
  assert.deepEqual(steps(), ['打開照片']);
});

test('the photo, its edits and its steps survive a lost device', async () => {
  await openPhoto();
  const crop = { ...wholeCrop({ width: 96, height: 64 }), turns: 1 };
  edit({ exposure: 1, crop });
  const before = editor.state;
  await lose();
  assert.equal(editor.state.deviceLosses, before.deviceLosses + 1);
  assert.equal(error(), null);
  assert.equal(backend(), 'webgpu');
  assert.equal(editor.state.history, before.history);
  assert.deepEqual(gpus.screen.shown?.params, before.params);
  assert.deepEqual(editor.state.size, { width: 64, height: 96 });
  assert.equal(gpus.screens[0]?.isClosed, true);
});

test('a backend that is lost twice in a row is given up', async () => {
  await openPhoto();
  await lose();
  now += 11_000;
  await lose();
  assert.equal(backend(), 'webgpu');
  now += 9_000;
  await lose();
  assert.equal(backend(), 'webgl2');
  assert.equal(editor.state.photo?.model, 'Synthetic');
});

test('losing the device in the middle of an action keeps the photo', async () => {
  await openPhoto();
  edit({ exposure: 1 });
  const reading = editor.readPixels().then(
    () => 'finished',
    (thrown) => thrown.code,
  );
  await Promise.resolve();
  gpus.screen.loseDevice();
  assert.equal(await reading, 'GPU_DEVICE_LOST');
  await settle();
  assert.equal(error(), null);
  assert.equal(gpus.screen.shown?.params.exposure, 1);

  // Again while the photo is loaded into a new engine.
  now += 11_000;
  gpus.whileLoading = () => {
    gpus.whileLoading = null;
    gpus.screen.loseDevice();
  };
  await editor.switchBackend('webgl2');
  await settle();
  assert.equal(error(), null);
  assert.equal(editor.state.photo?.model, 'Synthetic');
  assert.equal(gpus.screen.shown?.params.exposure, 1);
});

test('when no backend is left, it says so, and trying again brings everything back', async () => {
  await openPhoto();
  edit({ exposure: 0.05 });
  gpus.missing.add('webgpu').add('webgl2');
  await lose();
  assert.equal(error(), 'GPU_DEVICE_LOST');
  assert.equal(canEdit(), false);
  gpus.missing.clear();
  await editor.retry();
  await settle();
  assert.equal(error(), null);
  assert.equal(canEdit(), true);
  assert.equal(gpus.screen.shown?.params.exposure, 0.05);
});

test('a switch to a backend that cannot show the photo goes back', async () => {
  await openPhoto();
  for (const [prepare, code] of [
    [() => gpus.tooSmall.add('webgl2'), 'IMAGE_TOO_LARGE'],
    [() => gpus.missing.add('webgl2'), 'GPU_UNAVAILABLE'],
  ] as const) {
    prepare();
    await editor.switchBackend('webgl2');
    assert.equal(error(), code);
    assert.equal(backend(), 'webgpu');
    assert.equal(editor.state.photo?.model, 'Synthetic');
  }
});

test('parameters that the engine refuses are an error until they change', async () => {
  await openPhoto();
  edit({ whiteBalance: { mode: 'custom', temperature: 2000, tint: 150 } });
  await settle();
  assert.equal(error(), 'PARAMS_INVALID');
  // Neither a new device nor the next frame may hide it.
  await lose();
  assert.equal(error(), 'PARAMS_INVALID');
  assert.deepEqual(editor.state.size, { width: 96, height: 64 });
  edit({ whiteBalance: { mode: 'asShot' } });
  await settle();
  assert.equal(error(), null);
});

test('while someone drags the frame of a crop, the photo is not drawn again', async () => {
  await openPhoto();
  editor.setCropping(true);
  await settle();
  const { draws } = editor;
  const crop = wholeCrop({ width: 96, height: 64 });
  edit({ crop: { ...crop, frame: { ...crop.frame, width: 0.5 } } });
  await settle();
  assert.equal(editor.draws, draws);
  assert.deepEqual(editor.state.size, { width: 96, height: 64 });
  edit({ exposure: 1 });
  await settle();
  assert.equal(editor.draws, draws + 1);
  editor.setCropping(false);
  await settle();
  assert.deepEqual(editor.state.size, { width: 48, height: 64 });
});

test('comparing shows the unedited photo in its crop, and changes nothing', async () => {
  await openPhoto();
  const crop = { ...wholeCrop({ width: 96, height: 64 }), turns: 1 };
  edit({ exposure: 1, crop });
  const { history } = editor.state;
  editor.compare(true);
  await settle();
  assert.deepEqual(gpus.screen.shown?.params, { ...defaultParams(), crop });
  editor.compare(false);
  await settle();
  assert.equal(gpus.screen.shown?.params.exposure, 1);
  assert.equal(editor.state.history, history);
});

test('an image starts as it is, and goes back there', async () => {
  await openPhoto('photo.jpg', 1, 'image');
  const start = initialParams('image');
  assert.equal(start.sharpen, 0);
  assert.deepEqual(params(), start);
  const whiteBalance = { mode: 'relative', temperature: 20, tint: 0 } as const;
  edit({ whiteBalance, sharpen: 40 });
  editor.compare(true);
  await settle();
  assert.deepEqual(gpus.screen.shown?.params, start);
  editor.compare(false);
  await settle();
  assert.deepEqual(gpus.screen.shown?.params.whiteBalance, whiteBalance);
  assert.equal(error(), null);
  reset();
  assert.deepEqual(params(), start);
  // The next RAW starts like every RAW.
  file.kind = 'raw';
  await editor.loadFile(new Blob());
  assert.deepEqual(params(), defaultParams());
});

test('diagnostics have no private data', async () => {
  await openPhoto();
  Object.assign(globalThis, { __COMMIT__: 'test', screen: {}, devicePixelRatio: 1 });
  // Every field that describes the photo. Adding one means checking that it
  // tells nothing about the picture, the place or the file.
  const { photo, ...others } = createDiagnostics(editor.state, soak.store.get().result, {
    ...{ records: [], sync: null },
  });
  assert.deepEqual(Object.keys(photo ?? {}).toSorted(), [
    'baselineExposure',
    'height',
    'kind',
    'make',
    'model',
    'warnings',
    'whiteBalanceSource',
    'width',
  ]);
  await openPhoto('photo.jpg', 1, 'image');
  assert.deepEqual(createDiagnostics(editor.state, null, { records: [], sync: null }).photo, {
    ...{ kind: 'image', make: 'Test', model: 'Synthetic', width: 96, height: 64 },
    ...{ colorProfile: 'Display P3', warnings: [] },
  });
  assert.deepEqual(Object.keys(others).toSorted(), [
    'browser',
    'commit',
    'deviceLosses',
    'diagnosticsVersion',
    'gpu',
    'params',
    'recentErrors',
    'records',
    'screen',
    'soak',
    'sync',
    'timings',
    'updateRate',
  ]);
});

test('diagnostics leave out messages that could come from anywhere', async () => {
  await openPhoto();
  editor.recordBug(new Error('cannot load https://example.com/IMG_1.JPG'));
  editor.recordBug(new AppError({ code: 'RAW_CORRUPT', stage: 'decode', message: 'no strips' }));
  const { recentErrors } = createDiagnostics(editor.state, null, { records: [], sync: null });
  const [own, other] = recentErrors.map((error) => ({ ...error, at: '' }));
  assert.deepEqual(own, { code: 'RAW_CORRUPT', stage: 'decode', message: 'no strips', at: '' });
  assert.deepEqual(other, { code: 'INTERNAL', stage: 'page', at: '' });
});

test('only another file of the same photo keeps the place', async () => {
  await openPhoto();
  await editor.loadFile(new File([], 'a.jpg'), async (kind) => ({
    ...asNew(new Blob(), kind),
    keepsPlace: true,
  }));
  assert.equal(editor.state.keepsPlace, true);
  await editor.closePhoto();
  // While the next one is decoded, the page has to know that nothing is there.
  assert.equal(editor.state.keepsPlace, false);
});
