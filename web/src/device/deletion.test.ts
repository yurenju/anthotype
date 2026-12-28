// Deleting photos of this device, also to make room for a new one. The device
// and its tabs are made up, see testing/device.ts.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { file, gpus, settle } from '../testing/edit-page.ts';
import { Device, type Tab } from './testing/device.ts';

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

const idOf = (name: string) => device.photo(name).photo.id;
const picked = (tab: Tab) => tab.state.picks && [...tab.state.picks];
const deleted = (photos: number, bytes: number, elsewhere = 0) =>
  ({ is: 'deleted', photos, bytes, elsewhere, isStuck: false }) as const;

/** The list, with these photos. Each has one step. */
async function listed(...names: string[]): Promise<Tab> {
  const tab = await device.open();
  for (const name of names) {
    await tab.choose(name);
    await tab.edit(0.5);
    await device.wait(1000);
  }
  await tab.back();
  return tab;
}

async function select(tab: Tab, ...names: string[]): Promise<void> {
  void tab.photos.startPicking();
  await settle();
  for (const name of names) tab.photos.pick(idOf(name));
}

async function remove(tab: Tab, ...names: string[]): Promise<void> {
  await select(tab, ...names);
  void tab.photos.deletePicked();
  await settle();
}

async function undo(tab: Tab): Promise<void> {
  void tab.photos.undoDeletion();
  await settle();
}

async function open(tab: Tab, name: string): Promise<void> {
  void tab.photos.open(idOf(name));
  await settle();
}

test('what was deleted comes back with its steps and its thumbnail', async () => {
  const tab = await listed('a.dng', 'bb.dng', 'c.dng');
  const before = new Map(device.stored);
  await remove(tab, 'a.dng', 'bb.dng');
  assert.deepEqual(tab.names, ['c.dng']);
  assert.deepEqual(tab.state.deletion, deleted(2, 11));
  assert.equal(tab.state.picks, null);
  assert.equal(device.stored.size, 1);
  await undo(tab);
  assert.equal(tab.state.deletion, null);
  assert.deepEqual(tab.names, ['c.dng', 'bb.dng', 'a.dng']);
  assert.deepEqual(device.stored, before);
  await open(tab, 'a.dng');
  assert.deepEqual(tab.steps, ['打開照片', '曝光 0.5']);
});

test('the files go as soon as it cannot be undone anymore', async () => {
  const ways: Record<string, (tab: Tab) => Promise<void>> = {
    'another photo': (tab) => open(tab, 'cc.dng'),
    'a new file': (tab) => tab.choose('d.dng'),
    'another deletion': (tab) => remove(tab, 'cc.dng'),
  };
  for (const [name, go] of Object.entries(ways)) {
    device = new Device();
    const tab = await listed('a.dng', 'cc.dng');
    const { file } = device.photo('a.dng').photo;
    await remove(tab, 'a.dng');
    assert.equal(device.files.has(file), true, name);
    await go(tab);
    assert.equal(device.files.has(file), false, name);
    assert.equal(device.isCopying, name === 'another deletion', name);
    assert.notDeepEqual(tab.state.deletion, deleted(1, 5), `${name} is not about a.dng`);
    await undo(tab);
    assert.equal(tab.names.includes('a.dng'), false, name);
  }
});

test('after a reload, nothing of it is left', async () => {
  const tab = await listed('a.dng', 'b.dng');
  await remove(tab, 'a.dng');
  const next = await tab.reload();
  assert.deepEqual(next.names, ['b.dng']);
  assert.equal(next.state.picks, null);
  assert.deepEqual([...device.files.keys()], [device.photo('b.dng').photo.file]);
});

test('another tab that is opened meanwhile does not take the files for leftovers', async () => {
  const tab = await listed('a.dng');
  await remove(tab, 'a.dng');
  await device.open();
  await undo(tab);
  await open(tab, 'a.dng');
  assert.equal(tab.state.open?.problem, null);
  assert.equal(tab.params.exposure, 0.5);
});

test('a photo that another tab is editing stays', async () => {
  const tab = await listed('a.dng', 'b.dng');
  const other = await device.open(`#photo=${idOf('a.dng')}`);
  await remove(tab, 'a.dng', 'b.dng');
  assert.deepEqual(tab.names, ['a.dng']);
  assert.deepEqual(tab.state.deletion, deleted(1, 5, 1));
  await remove(tab, 'a.dng');
  assert.deepEqual(tab.state.deletion, { is: 'elsewhere' });
  assert.deepEqual(tab.names, ['a.dng']);
  // Nothing new was deleted, so the last time can still be undone.
  tab.photos.dismissDeletion();
  assert.deepEqual(tab.state.deletion, deleted(1, 5, 1));
  await undo(tab);
  assert.deepEqual(new Set(tab.names), new Set(['a.dng', 'b.dng']));
  assert.equal(device.isCopying, false);
  await remove(tab, 'b.dng');
  await other.edit(1);
  assert.equal(other.state.open?.unsaved, null);
  void other.photos.close();
  await settle();
  await remove(tab, 'a.dng');
  assert.deepEqual(tab.names, []);
  // The other list hears of it.
  assert.deepEqual(other.names, []);
});

test('a file that another tab has stored again meanwhile is not replaced', async () => {
  const tab = await listed('a.dng');
  await remove(tab, 'a.dng');
  const other = await device.open();
  await other.choose('a.dng');
  await other.edit(2);
  await undo(tab);
  assert.deepEqual(tab.state.deletion, { is: 'replaced' });
  tab.photos.dismissDeletion();
  assert.equal(tab.state.deletion, null);
  assert.equal(device.files.size, 1);
  assert.deepEqual((await other.reload()).params.exposure, 2);
});

test('when it fails, everything stays and can be tried again', async () => {
  const tab = await listed('a.dng');
  device.writeProblem = 'DEVICE_STORAGE_FAILED';
  await remove(tab, 'a.dng');
  assert.deepEqual(tab.state.deletion, { is: 'failed' });
  assert.deepEqual([tab.names, picked(tab)], [['a.dng'], [idOf('a.dng')]]);
  assert.equal(device.isCopying, false);
  device.writeProblem = null;
  void tab.photos.deletePicked();
  await settle();
  assert.deepEqual(tab.names, []);
  device.writeProblem = 'DEVICE_FULL';
  await undo(tab);
  assert.deepEqual(tab.state.deletion, { ...deleted(1, 5), isStuck: true });
  device.writeProblem = null;
  await undo(tab);
  assert.deepEqual(tab.names, ['a.dng']);
  assert.equal(device.files.size, 1);
});

test('the back button ends the selection, and does not leave the page', async () => {
  const tab = await listed('a.dng', 'b.dng');
  await select(tab, 'a.dng');
  await tab.back();
  assert.equal(tab.state.picks, null);
  // The button in the bar leaves no entry of the history behind.
  await open(tab, 'a.dng');
  await tab.back();
  await select(tab);
  void tab.photos.stopPicking();
  await settle();
  assert.equal(tab.state.picks, null);
  assert.equal(tab.address.isAtStart, true);
});

test('a reload during a selection starts an empty one', async () => {
  const tab = await listed('a.dng');
  await select(tab, 'a.dng');
  const next = await tab.reload();
  assert.deepEqual(picked(next), []);
  await next.back();
  assert.equal(next.state.picks, null);
});

test('all can be selected at once, but nothing that is gone', async () => {
  const tab = await listed('a.dng', 'b.dng');
  const other = await device.open();
  void tab.photos.startPicking(idOf('a.dng'));
  await settle();
  assert.deepEqual(picked(tab), [idOf('a.dng')]);
  tab.photos.pick(idOf('a.dng'));
  assert.deepEqual(picked(tab), []);
  void tab.photos.deletePicked();
  await settle();
  assert.equal(device.stored.size, 2);
  tab.photos.pickAll();
  assert.equal(tab.state.picks?.size, 2);
  await remove(other, 'a.dng');
  assert.deepEqual(picked(tab), [idOf('b.dng')]);
  tab.photos.pickAll();
  assert.deepEqual(picked(tab), []);
  await remove(other, 'b.dng');
  // There is nothing to select anymore.
  assert.equal(tab.state.picks, null);
  assert.equal(tab.address.isAtStart, true);
});

/** Two photos of five bytes, and no room for one of six. It has one step. */
async function full(): Promise<Tab> {
  const tab = await listed('a.dng', 'b.dng');
  device.capacity = 12;
  const copy = Promise.withResolvers<void>();
  device.beforeCopy = copy.promise;
  await tab.choose('cc.dng');
  await tab.edit(1);
  copy.resolve();
  await settle();
  assert.equal(tab.state.question, 'full');
  return tab;
}

test('without room, someone can delete photos and go on with the new one', async () => {
  const tab = await full();
  assert.equal(tab.state.missing, 4);
  tab.photos.answer('delete');
  await settle();
  await settle();
  assert.deepEqual([tab.state.open, tab.state.waiting, picked(tab)], [null, 'cc.dng', []]);
  assert.equal(tab.isHeld, true, 'its step is only in memory');
  tab.photos.pick(idOf('a.dng'));
  void tab.photos.deletePicked();
  await settle();
  assert.equal(tab.state.missing, -1);
  // It can still be undone.
  await undo(tab);
  assert.equal(tab.state.missing, 4);
  await remove(tab, 'a.dng');
  void tab.photos.resume();
  await settle();
  await settle();
  assert.deepEqual([tab.state.open?.keeping, tab.state.waiting], ['stored', null]);
  assert.equal(tab.isHeld, false);
  const next = await tab.reload();
  assert.deepEqual(next.steps, ['打開照片', '曝光 1']);
  assert.deepEqual(new Set(next.names), new Set(['cc.dng', 'b.dng']));
  assert.equal(device.files.size, 2);
});

test('when it is still not enough, it asks again and keeps the steps', async () => {
  const tab = await full();
  device.capacity = 10;
  tab.photos.answer('delete');
  await settle();
  await settle();
  await remove(tab, 'a.dng');
  void tab.photos.resume();
  await settle();
  await settle();
  assert.deepEqual([tab.state.question, tab.state.missing], ['full', 1]);
  assert.deepEqual(tab.steps, ['打開照片', '曝光 1']);
  tab.photos.answer('yes');
  await settle();
  assert.equal(tab.state.open?.keeping, 'temporary');
  assert.equal(tab.params.exposure, 1);
});

/** The list again, with `cc.dng` that waits for room. */
async function waiting(): Promise<Tab> {
  const tab = await full();
  tab.photos.answer('delete');
  await settle();
  await settle();
  void tab.photos.stopPicking();
  await settle();
  return tab;
}

async function resume(tab: Tab): Promise<void> {
  void tab.photos.resume();
  await settle();
  await settle();
}

test('the photo that waits is still there after someone has looked at another one', async () => {
  const tab = await waiting();
  await open(tab, 'a.dng');
  assert.deepEqual([tab.state.question, tab.state.waiting], [null, 'cc.dng']);
  await tab.edit(0.7);
  await tab.back();
  assert.deepEqual([tab.state.open, tab.state.question], [null, null]);
  await remove(tab, 'a.dng');
  await resume(tab);
  assert.deepEqual([tab.state.open?.keeping, tab.params.exposure], ['stored', 1]);
});

test('another new file does not replace the one that waits without a question', async () => {
  const tab = await waiting();
  const answers = [async () => tab.photos.answer('no'), () => tab.back()];
  for (const answer of answers) {
    await tab.choose('d.dng');
    assert.equal(tab.state.question, 'drop');
    await answer();
    await settle();
    assert.deepEqual([tab.state.open, tab.state.question], [null, null]);
    assert.deepEqual([tab.state.waiting, tab.address.isAtStart], ['cc.dng', true]);
  }
  await remove(tab, 'a.dng');
  await tab.choose('d.dng');
  tab.photos.answer('yes');
  await settle();
  await settle();
  assert.deepEqual([tab.state.open?.name, tab.state.waiting], ['d.dng', null]);
  assert.deepEqual([tab.state.open?.keeping, tab.isHeld], ['stored', false]);
});

test('a photo that waited and cannot be shown keeps its steps', async () => {
  const tab = await waiting();
  await remove(tab, 'a.dng');
  gpus.tooSmall.add('webgpu').add('webgl2');
  await resume(tab);
  // The editor waits a moment, in case the device was lost.
  await new Promise((done) => setTimeout(done, 5));
  await settle();
  assert.equal(tab.editor.state.photo, null);
  assert.deepEqual([tab.state.waiting, tab.isHeld], ['cc.dng', true]);
  await tab.back();
  assert.deepEqual([tab.state.open, tab.state.waiting], [null, 'cc.dng']);
  await resume(tab);
  await new Promise((done) => setTimeout(done, 5));
  gpus.tooSmall.clear();
  await tab.editor.switchBackend('webgl2');
  await settle();
  await settle();
  assert.deepEqual([tab.steps, tab.state.waiting], [['打開照片', '曝光 1'], null]);
  assert.equal(tab.state.open?.keeping, 'stored');
});

test('what is not a step yet also waits', async () => {
  const tab = await full();
  tab.finishEdits = () => tab.step(2);
  tab.photos.answer('delete');
  await settle();
  await settle();
  await remove(tab, 'a.dng');
  tab.finishEdits = () => {};
  await resume(tab);
  assert.deepEqual(tab.steps, ['打開照片', '曝光 1', '曝光 2']);
});

test('what a closed tab has deleted makes room without a question', async () => {
  const tab = await listed('a.dng', 'b.dng');
  const other = await device.open();
  await remove(other, 'a.dng');
  other.close();
  device.capacity = 12;
  await tab.choose('cc.dng');
  await settle();
  assert.deepEqual([tab.state.question, tab.state.open?.keeping], [null, 'stored']);
  assert.equal(device.files.size, 2);
});

test('while another tab can still undo, nobody knows how much is missing', async () => {
  const tab = await listed('a.dng', 'b.dng');
  await remove(await device.open(), 'a.dng');
  device.capacity = 12;
  await tab.choose('cc.dng');
  assert.deepEqual([tab.state.question, tab.state.missing], ['full', null]);
});

test('someone who leaves a photo and then wants to delete others gets the list', async () => {
  const tab = await listed('a.dng', 'b.dng');
  device.capacity = 12;
  const copy = Promise.withResolvers<void>();
  device.beforeCopy = copy.promise;
  await tab.choose('cc.dng');
  void tab.choose('dd.dng');
  await settle();
  copy.resolve();
  await settle();
  assert.equal(tab.state.question, 'full');
  tab.photos.answer('delete');
  await settle();
  await settle();
  assert.deepEqual([tab.state.open, tab.state.waiting, picked(tab)], [null, 'cc.dng', []]);
  assert.equal(tab.editor.state.photo, null);
});

test('a photo that waits and cannot be read anymore still waits', async () => {
  const tab = await full();
  tab.photos.answer('delete');
  await settle();
  await settle();
  await remove(tab, 'a.dng');
  file.problem = 'FILE_UNREADABLE';
  void tab.photos.resume();
  await settle();
  await settle();
  assert.equal(tab.editor.state.error?.code, 'FILE_UNREADABLE');
  await tab.back();
  assert.deepEqual([tab.state.open, tab.state.waiting], [null, 'cc.dng']);
  // Choosing it again is as good.
  file.problem = null;
  await tab.choose('cc.dng');
  await settle();
  assert.deepEqual([tab.state.question, tab.state.open?.keeping], [null, 'stored']);
  assert.deepEqual([tab.steps, tab.state.waiting], [['打開照片', '曝光 1'], null]);
});
