// What happens to the photos and steps of this device. The device and its tabs
// are made up, see testing/device.ts.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { sha256 } from '../import/testing/cloud.ts';
import { defaultParams } from '../params.ts';
import { file, gpus, settle } from '../testing/edit-page.ts';
import { bytesOf } from './list.ts';
import { Device, lookOf, NOON, type Tab } from './testing/device.ts';

let device: Device;
beforeEach(() => {
  mock.method(console, 'warn', () => {});
  Object.assign(file, { problem: null, before: null });
  gpus.tooSmall.clear();
  device = new Device();
});
afterEach(() => {
  for (const { bugs } of device.tabs) assert.deepEqual(bugs, []);
  mock.restoreAll();
});

const problem = (tab: Tab) => tab.state.open?.problem ?? null;
const unsaved = (tab: Tab) => tab.state.open?.unsaved ?? null;
const keeping = (tab: Tab) => tab.state.open?.keeping ?? null;
const pictureOf = async (name: string) => (await device.photo(name).thumbnail?.text()) ?? null;

async function takeOver(tab: Tab): Promise<void> {
  void tab.photos.takeOver(tab.state.open?.id ?? '');
  // First the other tab ends, then this one begins.
  await settle();
  await settle();
}

/** A page with one stored photo and these steps. */
async function edited(...steps: number[]): Promise<Tab> {
  const tab = await device.open();
  await tab.choose('a.dng');
  for (const step of steps) await tab.edit(step);
  return tab;
}

/** As another version of the page would have left it. */
function rewrite(name: string, change: (history: { steps: { params: object }[] }) => void): void {
  const { history } = device.photo(name);
  change(history as { steps: { params: object }[] });
}

test('a reload brings the photo back with all steps, also the undone ones', async () => {
  const tab = await edited(0.5, 1);
  tab.editor.goToStep(1);
  await settle();
  const next = await tab.reload();
  assert.equal(next.state.open?.name, 'a.dng');
  assert.equal(next.params.exposure, 0.5);
  assert.deepEqual(next.steps, ['打開照片', '曝光 0.5', '曝光 1']);
  assert.equal(next.editor.goToStep(2), true);
  assert.equal(next.params.exposure, 1);
});

test('without a photo in the address, the page starts with the list', async () => {
  (await edited(0.5)).close();
  const tab = await device.open();
  assert.equal(tab.state.open, null);
  assert.equal(tab.editor.state.photo, null);
  assert.deepEqual(tab.names, ['a.dng']);
  void tab.photos.open(device.photo('a.dng').photo.id);
  await settle();
  assert.equal(tab.params.exposure, 0.5);
});

test('it can be edited while it is copied, and is stored with these steps', async () => {
  const copy = Promise.withResolvers<void>();
  device.beforeCopy = copy.promise;
  const tab = await device.open();
  await tab.choose('a.dng');
  await tab.edit(0.5);
  assert.equal(keeping(tab), 'copying');
  assert.equal(tab.isHeld, true);
  assert.equal(device.stored.size, 0);
  copy.resolve();
  await settle();
  assert.equal(keeping(tab), 'stored');
  assert.equal(tab.isHeld, false);
  assert.equal(device.isPersistent, true);
  assert.equal((await tab.reload()).params.exposure, 0.5);
});

test('a page that is closed too early leaves nothing behind', async () => {
  device.beforeCopy = new Promise(() => {});
  const tab = await device.open();
  await tab.choose('a.dng');
  assert.equal(device.files.size, 1);
  const next = await tab.reload();
  assert.equal(next.state.open, null);
  assert.equal(next.address.location.hash, '');
  assert.deepEqual(next.names, []);
  assert.equal(device.files.size, 0);
});

test('a file that cannot be read is not stored, and the last photo stays', async () => {
  const tab = await edited(0.5);
  file.problem = 'RAW_CORRUPT';
  await tab.choose('b.dng');
  assert.equal(tab.editor.state.error?.code, 'RAW_CORRUPT');
  assert.equal(tab.state.open?.name, 'a.dng');
  assert.equal(tab.params.exposure, 0.5);
  assert.deepEqual(tab.names, ['a.dng']);
  assert.equal(device.files.size, 1);
  file.problem = null;
  await tab.edit(1);
  assert.equal((await tab.reload()).params.exposure, 1);
});

test('back from a file that cannot be read, there is the list', async () => {
  const tab = await device.open();
  file.problem = 'RAW_CORRUPT';
  await tab.choose('b.dng');
  assert.equal(tab.state.open?.name, 'b.dng');
  await tab.back();
  assert.equal(tab.state.open, null);
  assert.equal(tab.state.question, null);
  assert.equal(tab.editor.state.error, null);
});

test('the same file goes on where it was, also with another name', async () => {
  const tab = await edited(0.5);
  await tab.choose('other.dng');
  await tab.choose('renamed.dng', 'a.dng');
  assert.equal(tab.state.open?.name, 'a.dng');
  assert.equal(tab.editor.fileName, 'a.dng');
  assert.equal(tab.params.exposure, 0.5);
  assert.deepEqual(tab.said, ['這張修過，接著上次的步驟']);
  assert.equal(device.stored.size, 2);
  assert.equal(device.files.size, 2);
  // Also when it is the one that is open.
  await tab.choose('a.dng');
  await tab.edit(0.7);
  assert.equal((await tab.reload()).params.exposure, 0.7);
});

test('another file of the same size is another photo', async () => {
  const tab = await edited(0.5);
  await tab.choose('b.dng');
  assert.equal(tab.params.exposure, 0);
  assert.deepEqual(new Set(tab.names), new Set(['a.dng', 'b.dng']));
});

test('steps from before some adjustments existed are as good as new', async () => {
  const tab = await edited(0.5);
  tab.close();
  rewrite('a.dng', ({ steps }) => {
    for (const step of steps) step.params = { version: 1, exposure: 0.5 };
  });
  const before = structuredClone(device.photo('a.dng').photo);
  await device.wait(1000);
  const next = await tab.reload();
  // What is missing had no effect, unlike the sharpening of a new photo.
  assert.deepEqual(next.params, { ...defaultParams(), exposure: 0.5, sharpen: 0 });
  void next.photos.close();
  await settle();
  const { editedAt } = device.photo('a.dng').photo;
  assert.equal(editedAt, before.editedAt);
});

test('steps of a newer version are not opened, and stay as they are', async () => {
  const tab = await edited(0.5);
  tab.close();
  rewrite('a.dng', ({ steps }) => Object.assign(steps[1]?.params ?? {}, { masks: [1] }));
  const before = structuredClone(device.photo('a.dng'));
  const next = await tab.reload();
  assert.equal(problem(next), 'EDITS_TOO_NEW');
  assert.equal(next.editor.state.photo, null);
  // Nor by choosing the file again.
  await next.choose('a.dng');
  assert.equal(problem(next), 'EDITS_TOO_NEW');
  assert.equal(next.editor.state.photo, null);
  assert.deepEqual(device.photo('a.dng'), before);
  assert.equal(device.files.size, 1);
});

test('a step that was not stored is reported until it is', async () => {
  const tab = await edited(0.5);
  device.writeProblem = 'DEVICE_STORAGE_FAILED';
  await tab.edit(1);
  assert.equal(unsaved(tab), 'steps');
  assert.equal(tab.isHeld, true);
  await tab.photos.retry();
  await device.wait(60_000);
  assert.equal(unsaved(tab), 'steps');
  tab.editor.goToStep(0);
  await settle();
  device.writeProblem = null;
  await tab.photos.retry();
  assert.equal(unsaved(tab), null);
  assert.equal(tab.isHeld, false);
  const next = await tab.reload();
  assert.deepEqual(next.steps, ['打開照片', '曝光 0.5', '曝光 1']);
  assert.equal(next.editor.state.history.current, 0);
});

test('the next step also stores the ones before it', async () => {
  const tab = await edited(0.5);
  device.writeProblem = 'DEVICE_FULL';
  await tab.edit(1);
  device.writeProblem = null;
  await tab.edit(2);
  assert.equal(unsaved(tab), null);
  assert.deepEqual((await tab.reload()).steps, ['打開照片', '曝光 0.5', '曝光 1', '曝光 2']);
});

test('a reload waits until someone lets go of a slider', async () => {
  const tab = await edited(0.5);
  tab.photos.settle();
  await settle();
  assert.equal(tab.photos.settle(), 'settled');
  tab.editor.setParams({ ...tab.params, exposure: 1 });
  assert.equal(tab.photos.settle(), 'storing');
  tab.editor.commit('曝光 1');
  await settle();
  tab.photos.settle();
  await settle();
  assert.equal(tab.photos.settle(), 'settled');
});

test('before a reload that someone asks for, everything is stored first', async () => {
  const tab = await device.open('', true);
  assert.equal(tab.photos.settle(), 'settled');
  await openOriginal(tab, 'a');
  // Turns of the wheel that are not a step yet.
  let isTurning = true;
  tab.finishEdits = () => {
    if (isTurning) tab.step(0.5);
    isTurning = false;
  };
  const write = Promise.withResolvers<void>();
  device.beforeWrite = write.promise;
  assert.equal(tab.photos.settle(), 'storing');
  await settle();
  assert.equal(tab.photos.settle(), 'storing');
  write.resolve();
  await settle();
  // The library shows it after the reload, so its picture has to be there as well.
  const slow = Promise.withResolvers<void>();
  device.beforeLook = slow.promise;
  assert.equal(tab.photos.settle(), 'storing');
  slow.resolve();
  await settle();
  assert.equal(tab.photos.settle(), 'settled');
  assert.equal(shown(tab).at(-1), lookHash(0.5));
});

test('what cannot be stored keeps the page from a reload', async () => {
  const tab = await edited(0.5);
  device.writeProblem = 'DEVICE_STORAGE_FAILED';
  await tab.edit(1);
  assert.equal(tab.photos.settle(), 'stuck');
  device.writeProblem = null;
  await tab.photos.retry();
  tab.photos.settle();
  await settle();
  assert.equal(tab.photos.settle(), 'settled');

  // Someone has agreed that this one is not stored, but not to lose it now.
  device.copyProblem = 'DEVICE_FULL';
  await tab.choose('b.dng');
  assert.equal(tab.photos.settle(), 'stuck');
  tab.photos.answer('yes');
  await settle();
  await tab.edit(0.5);
  assert.equal(tab.photos.settle(), 'stuck');
});

test('steps that come while one is written share the next write', async () => {
  const tab = await edited();
  const write = Promise.withResolvers<void>();
  device.beforeWrite = write.promise;
  const before = device.writes;
  for (let i = 1; i <= 200; i++) tab.step(i / 100);
  await settle();
  write.resolve();
  await settle();
  assert.equal(device.writes - before, 2);
  assert.equal((await tab.reload()).steps.length, 201);
});

test('without room, someone can go on without storing the photo', async () => {
  const tab = await device.open();
  device.copyProblem = 'DEVICE_FULL';
  await tab.choose('a.dng');
  assert.equal(tab.state.question, 'full');
  tab.photos.answer('yes');
  await settle();
  assert.deepEqual([keeping(tab), unsaved(tab)], ['temporary', null]);
  assert.deepEqual(tab.said, ['這張不會存起來']);
  assert.equal(tab.isHeld, false);
  await tab.edit(0.5);
  assert.equal(tab.isHeld, true);
  void tab.photos.close();
  await settle();
  assert.equal(tab.state.question, 'leave');
  tab.photos.answer('no');
  await settle();
  assert.equal(tab.params.exposure, 0.5);
  void tab.photos.close();
  await settle();
  tab.photos.answer('yes');
  await settle();
  assert.equal(tab.state.open, null);
  assert.deepEqual(tab.names, []);
  assert.equal(device.files.size, 0);
});

test('without room, someone can also go back to the list', async () => {
  const tab = await device.open();
  for (const leave of [async () => tab.photos.answer('no'), () => tab.back()]) {
    device.copyProblem = 'DEVICE_FULL';
    await tab.choose('a.dng');
    await leave();
    await settle();
    assert.equal(tab.state.question, null);
    assert.equal(tab.state.open, null);
    assert.equal(tab.editor.state.photo, null);
    assert.equal(tab.address.location.hash, '');
    assert.equal(tab.isHeld, false);
  }
  device.copyProblem = null;
  await tab.choose('a.dng');
  assert.equal(keeping(tab), 'stored');
});

test('a photo that was not stored can be stored later, with its steps', async () => {
  const tab = await device.open();
  device.copyProblem = 'DEVICE_STORAGE_FAILED';
  await tab.choose('a.dng');
  assert.equal(unsaved(tab), 'photo');
  await tab.edit(0.5);
  device.copyProblem = null;
  await tab.photos.retry();
  await settle();
  assert.deepEqual([keeping(tab), unsaved(tab)], ['stored', null]);
  assert.equal((await tab.reload()).params.exposure, 0.5);
});

test('a browser that stores nothing still opens photos, and says so', async () => {
  device.readProblem = 'DEVICE_STORAGE_FAILED';
  const tab = await device.open();
  await tab.choose('a.dng');
  assert.equal(tab.editor.state.photo?.model, 'Synthetic');
  assert.equal(unsaved(tab), 'no-storage');
  tab.photos.dismiss();
  assert.equal(unsaved(tab), null);
});

test('only one tab has a photo, and another one can take it over', async () => {
  const first = await edited(0.5);
  const second = await device.open(first.address.location.hash);
  assert.equal(problem(second), 'EDITED_ELSEWHERE');
  assert.equal(second.editor.state.photo, null);
  // What was just done there is not lost.
  first.step(1);
  await takeOver(second);
  assert.equal(problem(second), null);
  assert.equal(second.params.exposure, 1);
  assert.equal(problem(first), 'EDITED_ELSEWHERE');
  assert.equal(first.editor.state.photo, null);
  await second.edit(2);
  // And back.
  await takeOver(first);
  assert.equal(first.params.exposure, 2);
  assert.equal(problem(second), 'EDITED_ELSEWHERE');
});

test('a tab that slept through it replaces nothing', async () => {
  const first = await edited(0.5);
  first.isFrozen = true;
  const second = await device.open(first.address.location.hash);
  await takeOver(second);
  await second.edit(1);
  await first.edit(-1);
  assert.equal(problem(first), 'EDITED_ELSEWHERE');
  assert.deepEqual((await second.reload()).steps, ['打開照片', '曝光 0.5', '曝光 1']);
});

test('a photo that is closed is free for other tabs', async () => {
  const first = await edited(0.5);
  await first.back();
  const second = await device.open();
  void second.photos.open(device.photo('a.dng').photo.id);
  await settle();
  assert.equal(problem(second), null);
  await second.edit(1);
  // The list of the other tab hears of it.
  assert.equal(first.state.photos?.[0]?.editedAt, device.photo('a.dng').photo.editedAt);
});

test('when two tabs store the same new file, the first one has it', async () => {
  const copy = Promise.withResolvers<void>();
  device.beforeCopy = copy.promise;
  const [first, second] = [await device.open(), await device.open()];
  await first.choose('a.dng');
  await second.choose('a.dng');
  copy.resolve();
  await settle();
  await settle();
  assert.deepEqual(new Set([problem(first), problem(second)]), new Set(['EDITED_ELSEWHERE', null]));
  assert.equal(device.stored.size, 1);
  assert.equal(device.files.size, 1);
});

test('an original that is gone can be chosen again', async () => {
  const tab = await edited(0.5);
  tab.close();
  device.files.clear();
  const next = await tab.reload();
  assert.equal(problem(next), 'DEVICE_FILE_MISSING');
  await next.choose('a.dng');
  assert.equal(problem(next), null);
  assert.equal(next.params.exposure, 0.5);
  assert.equal((await next.reload()).params.exposure, 0.5);
});

test('the back button closes what is over the photo first', async () => {
  const tab = await edited(0.5);
  tab.hasOverlay = true;
  await tab.back();
  assert.equal(tab.state.open?.name, 'a.dng');
  assert.match(tab.address.location.hash, /^#photo=[0-9a-f]{64}$/);
  await tab.back();
  assert.equal(tab.state.open, null);
});

test('steps that are not stored are not left without a question', async () => {
  const tab = await edited(0.5);
  device.writeProblem = 'DEVICE_STORAGE_FAILED';
  await tab.edit(1);
  await tab.back();
  assert.equal(tab.state.question, 'leave');
  // Once more is a no.
  await tab.back();
  assert.equal(tab.state.question, null);
  assert.equal(tab.params.exposure, 1);
  void tab.choose('b.dng');
  await settle();
  assert.equal(tab.state.question, 'leave');
  tab.photos.answer('no');
  await settle();
  assert.equal(tab.state.open?.name, 'a.dng');
});

test('the list shows the photo as it was left, the last edited one first', async () => {
  const tab = await edited(0.5);
  await tab.back();
  assert.equal(await pictureOf('a.dng'), '0.5');
  await device.wait(1000);
  await tab.choose('b.dng');
  assert.deepEqual(tab.names, ['b.dng', 'a.dng']);
  await device.wait(1000);
  await tab.choose('a.dng');
  assert.deepEqual(tab.names, ['b.dng', 'a.dng'], 'looking at it is not an edit');
  await tab.edit(1);
  assert.deepEqual(tab.names, ['a.dng', 'b.dng']);
  assert.equal(device.photo('a.dng').photo.ratio, 1.5);
});

test('a picture is made after a pause, but not during a drag', async () => {
  const tab = await edited();
  assert.equal(await pictureOf('a.dng'), '0');
  await tab.edit(0.5);
  tab.editor.setParams({ ...tab.params, exposure: 0.8 });
  await device.wait(5000);
  assert.equal(await pictureOf('a.dng'), '0');
  tab.editor.commit('曝光');
  await settle();
  await device.wait(5000);
  assert.equal(await pictureOf('a.dng'), '0.8');
  // Nor is it forgotten when someone leaves at once.
  await tab.edit(0.9);
  tab.hide();
  await settle();
  assert.equal(await pictureOf('a.dng'), '0.9');
});

test('an address with an unknown photo leads to the list', async () => {
  const tab = await device.open(`#photo=${'0'.repeat(64)}`);
  assert.equal(tab.state.open, null);
  assert.equal(tab.address.location.hash, '');
  assert.equal(tab.photos.state.photos?.length, 0);
  assert.equal(device.clock.now(), NOON);
});

test('it is not called stored before it is', async () => {
  const tab = await device.open();
  device.copyProblem = 'DEVICE_STORAGE_FAILED';
  await tab.choose('a.dng');
  const copy = Promise.withResolvers<void>();
  Object.assign(device, { copyProblem: null, beforeCopy: copy.promise });
  let isOver = false;
  void tab.photos.retry().then(() => (isOver = true));
  await settle();
  assert.deepEqual([isOver, unsaved(tab), device.stored.size], [false, 'photo', 0]);
  copy.resolve();
  await settle();
  assert.deepEqual([isOver, unsaved(tab), device.stored.size], [true, null, 1]);
});

test('without room, steps that are already made are not dropped without a question', async () => {
  const copy = Promise.withResolvers<void>();
  Object.assign(device, { copyProblem: 'DEVICE_FULL', beforeCopy: copy.promise });
  const tab = await device.open();
  await tab.choose('a.dng');
  await tab.edit(0.5);
  copy.resolve();
  await settle();
  assert.equal(tab.state.question, 'full');
  tab.photos.answer('no');
  await settle();
  assert.equal(tab.state.question, 'leave');
  tab.photos.answer('no');
  await settle();
  assert.equal(tab.params.exposure, 0.5);
  assert.deepEqual([keeping(tab), unsaved(tab)], ['temporary', 'photo']);
});

test('without room, a photo that is already here is still found', async () => {
  const tab = await edited(0.5);
  await tab.back();
  device.copyProblem = 'DEVICE_FULL';
  await tab.choose('renamed.dng', 'a.dng');
  assert.deepEqual([keeping(tab), tab.state.question], ['stored', null]);
  assert.equal(tab.params.exposure, 0.5);
  assert.equal(device.files.size, 1);
  // Even when its original is gone, the steps are not.
  await tab.back();
  device.files.clear();
  await tab.choose('a.dng');
  assert.equal(tab.params.exposure, 0.5);
  assert.deepEqual(tab.said.slice(-2), [
    '原檔沒有存起來，下次要再選一次',
    '這張修過，接著上次的步驟',
  ]);
});

test('someone who goes back while a file is decoded gets the list', async () => {
  const tab = await device.open();
  const decode = Promise.withResolvers<void>();
  file.before = decode.promise;
  await tab.choose('a.dng');
  await tab.back();
  decode.resolve();
  await settle();
  await settle();
  assert.equal(tab.state.open, null);
  assert.equal(tab.address.location.hash, '');
  assert.deepEqual([device.stored.size, device.files.size], [0, 0]);
});

test('photos that cannot be read are not called gone', async () => {
  const tab = await edited(0.5);
  const id = tab.address.location.hash;
  tab.close();
  device.readProblem = 'DATABASE_FAILED';
  const next = await device.open(id);
  assert.equal(next.state.storageProblem, 'DATABASE_FAILED');
  assert.equal(next.address.location.hash, id);
  device.readProblem = null;
  void next.photos.readAgain();
  await settle();
  await settle();
  assert.equal(next.params.exposure, 0.5);
});

test('a photo whose record was cleared can be stored again', async () => {
  const tab = await edited(0.5);
  device.stored.clear();
  device.files.clear();
  await tab.edit(1);
  assert.deepEqual([keeping(tab), unsaved(tab)], ['temporary', 'photo']);
  await tab.photos.retry();
  assert.deepEqual([keeping(tab), unsaved(tab)], ['stored', null]);
  assert.equal((await tab.reload()).params.exposure, 1);
});

test('the last step still counts when another tab takes over during a write', async () => {
  const first = await edited(0.5);
  const write = Promise.withResolvers<void>();
  device.beforeWrite = write.promise;
  first.step(1);
  first.step(2);
  const second = new Promise<void>((resolve) => setImmediate(resolve)).then(() =>
    device.open(first.address.location.hash),
  );
  write.resolve();
  const tab = await second;
  await takeOver(tab);
  assert.equal(tab.params.exposure, 2);
});

test('a photo that this engine could not show comes with the next one', async () => {
  (await edited(0.5)).close();
  const id = `#photo=${device.photo('a.dng').photo.id}`;
  gpus.tooSmall.add('webgpu');
  const tab = await device.open(id);
  // The editor waits a moment, in case the device was lost.
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(tab.editor.state.error?.code, 'IMAGE_TOO_LARGE');
  await tab.editor.switchBackend('webgl2');
  await settle();
  await settle();
  assert.equal(tab.editor.state.photo?.model, 'Synthetic');
  assert.equal(tab.params.exposure, 0.5);
});

test('files are not removed when a newer version may know more about them', async () => {
  const tab = await edited(0.5);
  tab.close();
  Object.assign(device.photo('a.dng').photo, { second: 'other' });
  device.files.set('other', new File([], 'other'));
  await device.open();
  assert.equal(device.files.size, 2);
});

test('files without a record are removed when the other photos have thumbnails', async () => {
  const tab = await edited(0.5);
  await tab.photos.close();
  await settle();
  assert.notEqual(device.photo('a.dng').thumbnail, null);
  device.files.set('other', new File([], 'other'));
  await tab.reload();
  assert.deepEqual([...device.files.keys()], [device.photo('a.dng').photo.file]);
});

// ---- Originals of the library

const idOf = (content: string) => sha256(new TextEncoder().encode(content));

/** Opens what the library has downloaded, and says why it did not work. */
async function openOriginal(tab: Tab, content: string, id = idOf(content), isWanted = () => true) {
  const opening = tab.photos.openOriginal(id, new File([content], `${content}.dng`), isWanted);
  await settle();
  const opened = await opening;
  return opened.ok ? null : opened.error.code;
}

test('an original of the library is stored under its hash, and goes on where it was', async () => {
  const tab = await device.open('', true);
  assert.equal(await openOriginal(tab, 'a'), null);
  await tab.edit(0.5);
  assert.equal(tab.state.open?.id, idOf('a'));
  assert.equal(keeping(tab), 'stored');
  void tab.photos.close();
  await settle();
  assert.equal(tab.photos.has(idOf('a')), true);
  // For example because its original was not here anymore.
  device.files.clear();
  assert.equal(await openOriginal(tab, 'a'), null);
  assert.equal(tab.params.exposure, 0.5);
  assert.equal(device.files.size, 1);
  assert.equal((await tab.reload()).params.exposure, 0.5);
});

/** What the library was told to show, and what is stored for the cloud. */
const shown = (tab: Tab) => tab.looks.map(([, look]) => look.thumbnail.hash);
const waiting = () => device.pictures.get(idOf('a'));
const lookHash = (exposure: number) => lookOf(exposure).thumbnail.hash;

test('the library gets a picture of the last step after a pause, and when someone leaves', async () => {
  const tab = await device.open('', true);
  await openOriginal(tab, 'a');
  await device.wait(5000);
  assert.equal(device.drawings, 0, 'nobody has edited it');
  await tab.edit(0.5);
  await tab.edit(1);
  await device.wait(5000);
  assert.deepEqual(shown(tab), [lookHash(1)]);
  const { steps } = tab.editor.state.history;
  assert.equal(waiting()?.step, steps[2]?.id);
  await device.wait(60_000);
  assert.equal(device.drawings, 1);

  tab.editor.goToStep(1);
  void tab.photos.close();
  await settle();
  await settle();
  assert.deepEqual(shown(tab), [lookHash(1), lookHash(0.5)]);
  assert.equal(waiting()?.step, steps[1]?.id);
  assert.equal(waiting()?.isOriginal, false);
});

test('a photo whose edits are gone says that it is as before', async () => {
  const tab = await device.open('', true);
  await openOriginal(tab, 'a');
  await tab.edit(0.5);
  await device.wait(5000);
  tab.editor.goToStep(0);
  await settle();
  await device.wait(5000);
  assert.equal(waiting()?.isOriginal, true);
  assert.equal(tab.looks.at(-1)?.[1].isOriginal, true);
});

test('a picture that is still drawn when the next one comes does not replace it', async () => {
  const tab = await device.open('', true);
  await openOriginal(tab, 'a');
  await tab.edit(0.5);
  const slow = Promise.withResolvers<void>();
  device.beforeLook = slow.promise;
  await device.wait(5000);
  device.beforeLook = null;
  await tab.edit(1);
  await device.wait(5000);
  slow.resolve();
  await settle();
  assert.equal(shown(tab).at(-1), lookHash(1));
  assert.equal(waiting()?.thumbnail.hash, lookHash(1));
});

test('an edited photo without a picture gets one when it is opened, but only once', async () => {
  const tab = await device.open('', true);
  await openOriginal(tab, 'a');
  await tab.edit(0.5);
  // For example because the page was closed too early, or was older.
  device.pictures.clear();
  tab.close();
  const next = await device.open('', true);
  await openOriginal(next, 'a');
  await device.wait(5000);
  assert.equal(waiting()?.thumbnail.hash, lookHash(0.5));
  const drawn = device.drawings;
  next.close();
  const last = await device.open('', true);
  await openOriginal(last, 'a');
  await device.wait(5000);
  assert.equal(device.drawings, drawn);
  assert.deepEqual(shown(last), [lookHash(0.5)]);
});

test('without room for the picture, the photo is edited all the same', async () => {
  const tab = await device.open('', true);
  await openOriginal(tab, 'a');
  await tab.edit(0.5);
  device.writeProblem = 'DEVICE_FULL';
  await device.wait(5000);
  assert.deepEqual(shown(tab), [lookHash(0.5)]);
  assert.equal(waiting(), undefined);
  device.writeProblem = null;
  await tab.edit(1);
  await device.wait(5000);
  assert.equal(waiting()?.thumbnail.hash, lookHash(1));
});

test('a file from elsewhere has no place in the library', async () => {
  const tab = await edited(0.5);
  await device.wait(5000);
  assert.equal(device.drawings, 0);
  assert.equal(tab.looks.length, 0);
});

test('an original with other content is not opened, and leaves nothing here', async () => {
  const tab = await device.open('', true);
  assert.equal(await openOriginal(tab, 'a', idOf('b')), 'ORIGINAL_CORRUPT');
  assert.equal(tab.state.open, null);
  assert.equal(tab.editor.state.photo, null);
  assert.equal(tab.address.location.hash, '');
  assert.equal(device.files.size, 0);
  assert.equal(device.stored.size, 0);
});

test('an original that cannot be decoded says why, and leaves nothing here', async () => {
  const tab = await device.open('', true);
  file.problem = 'RAW_SENSOR_UNSUPPORTED';
  assert.equal(await openOriginal(tab, 'a'), 'RAW_SENSOR_UNSUPPORTED');
  assert.equal(tab.state.open, null);
  // The screen of the library says it, and not the one for editing.
  assert.equal(tab.editor.state.error, null);
  assert.equal(device.files.size, 0);
});

test('an original that nobody waits for anymore is not opened', async () => {
  const tab = await device.open('', true);
  assert.equal(await openOriginal(tab, 'a', idOf('a'), () => false), null);
  assert.equal(tab.state.open, null);
  assert.equal(device.files.size, 0);
});

test('without room for an original of the library, its steps are stored all the same', async () => {
  const tab = await device.open('', true);
  device.capacity = 0;
  assert.equal(await openOriginal(tab, 'a'), null);
  assert.equal(tab.state.question, null);
  await tab.edit(0.5);
  assert.equal(unsaved(tab), null);
  assert.equal(tab.isHeld, false);
  assert.equal(device.files.size, 0);
  assert.equal(device.stored.size, 1);
  assert.match(tab.said.join(), /原檔沒有留在這台裝置/);
  void tab.photos.close();
  await settle();
  // Deleting it would not free anything.
  assert.equal(bytesOf(tab.state.photos ?? []), 0);
  // It has to be downloaded again.
  assert.equal(await tab.photos.isHere(idOf('a')), false);
  assert.equal(await openOriginal(tab, 'a'), null);
  assert.equal(tab.params.exposure, 0.5);
  // Someone clears the storage. It is stored once more, as before.
  device.stored.clear();
  await tab.edit(1);
  assert.equal(unsaved(tab), 'photo');
  void tab.photos.retry();
  await settle();
  assert.equal(unsaved(tab), null);
  assert.equal(device.stored.size, 1);
});

test('room that a crash has taken is used for an original of the library', async () => {
  const tab = await device.open('', true);
  device.files.set('leftover', new File(['12'], 'leftover'));
  device.capacity = 2;
  assert.equal(await openOriginal(tab, 'a'), null);
  assert.equal(await tab.photos.isHere(idOf('a')), true);
  assert.deepEqual(tab.said, []);
});

test('without room, a photo of the library whose record was cleared asks nothing', async () => {
  const tab = await device.open('', true);
  await openOriginal(tab, 'a');
  device.stored.clear();
  device.files.clear();
  device.capacity = 0;
  await tab.edit(0.5);
  assert.equal(unsaved(tab), 'photo');
  void tab.photos.retry();
  await settle();
  assert.equal(tab.state.question, null);
  assert.equal(unsaved(tab), null);
  assert.equal(device.stored.size, 1);
});

/** Someone looks at an original that was downloaded for that. */
async function keep(tab: Tab, content: string, id = idOf(content), kind: 'raw' | null = 'raw') {
  const file = new File([content], `${content}.dng`);
  const { signal } = new AbortController();
  const keeping = tab.photos.keep(id, file, Promise.resolve(kind), signal);
  await settle();
  const kept = await keeping;
  return kept.ok ? null : kept.error.code;
}

test('an original that was only looked at stays, and has nothing to send', async () => {
  const tab = await device.open('', true);
  assert.equal(await keep(tab, 'a'), null);
  assert.equal(await tab.photos.isHere(idOf('a')), true);
  const read = await tab.photos.readOriginal(idOf('a'));
  assert.equal(read.ok && (await read.value.text()), 'a');
  const { photo, history } = device.photo('a.dng');
  assert.equal(photo.sync?.editedAt, photo.editedAt);
  assert.equal((history as { steps: unknown[] }).steps.length, 1);
  assert.equal(tab.state.open, null);
  assert.equal(device.isCopying, false);
  // Nobody takes it for a leftover.
  const next = await tab.reload();
  void next.photos.open(idOf('a'));
  await settle();
  assert.notEqual(next.editor.state.photo, null);
  assert.deepEqual(next.steps, ['打開照片']);
});

test('looking at an original leaves no copy that nobody needs', async () => {
  const tab = await device.open('', true);
  assert.equal(await keep(tab, 'a', idOf('b')), 'ORIGINAL_CORRUPT');
  assert.equal(await keep(tab, 'a', idOf('a'), null), null, 'nobody could open it');
  device.capacity = 0;
  assert.equal(await keep(tab, 'a'), null, 'there is no room');
  device.capacity = Infinity;
  assert.deepEqual([device.files.size, device.stored.size], [0, 0]);
  // Another tab edits it.
  await openOriginal(tab, 'a');
  await tab.edit(0.5);
  const other = await device.open('', true);
  assert.equal(await keep(other, 'a'), null);
  assert.equal(device.files.size, 1);
  assert.equal((device.photo('a.dng').history as { steps: unknown[] }).steps.length, 2);
  assert.equal(device.isCopying, false);
});

test('an original that was looked at joins the steps that are here without it', async () => {
  const tab = await device.open('', true);
  await openOriginal(tab, 'a');
  await tab.edit(0.5);
  void tab.photos.close();
  await settle();
  device.files.clear();
  assert.equal(await keep(tab, 'a'), null);
  void tab.photos.open(idOf('a'));
  await settle();
  assert.equal(tab.params.exposure, 0.5);
});

test('a photo that was opened without edits shows the library how it looks', async () => {
  const tab = await device.open('', true);
  tab.needsPlain = true;
  await openOriginal(tab, 'a');
  void tab.photos.close();
  await settle();
  await tab.photos.whenDrawn();
  assert.deepEqual(
    tab.plain.map(([id]) => id),
    [idOf('a')],
  );
  assert.deepEqual(tab.looks, []);
});

test('a photo that is edited while the look at it is still stored loses no step', async () => {
  const tab = await device.open('', true);
  const { promise, resolve } = Promise.withResolvers<void>();
  device.beforeWrite = promise;
  const { signal } = new AbortController();
  const file = new File(['a'], 'a.dng');
  const keeping = tab.photos.keep(idOf('a'), file, Promise.resolve('raw'), signal);
  await settle();
  const opening = tab.photos.openOriginal(idOf('a'), file, () => true);
  await settle();
  device.beforeWrite = null;
  resolve();
  await Promise.all([keeping, opening]);
  await settle();
  await tab.edit(0.5);
  assert.deepEqual([tab.said, tab.state.open?.problem], [[], null]);
  assert.equal(tab.params.exposure, 0.5);
  assert.equal((device.photo('a.dng').history as { steps: unknown[] }).steps.length, 2);
  assert.equal(device.files.size, 1);
});

test('to look at a photo that is being opened stores nothing', async () => {
  const tab = await device.open('', true);
  const { promise, resolve } = Promise.withResolvers<void>();
  device.beforeWrite = promise;
  await openOriginal(tab, 'a');
  // Its record is not written yet.
  await tab.edit(0.5);
  device.beforeWrite = null;
  assert.equal(await keep(tab, 'a'), null);
  assert.equal(device.stored.size, 0);
  resolve();
  await settle();
  assert.deepEqual([tab.said, tab.params.exposure], [[], 0.5]);
  assert.equal((device.photo('a.dng').history as { steps: unknown[] }).steps.length, 2);
  assert.equal(device.files.size, 1);
});
