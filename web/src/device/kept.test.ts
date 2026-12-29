// What a full device and a logout may remove. The cloud and the devices are
// made up, see sync/testing/machine.ts.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { FakeCloud } from '../import/testing/cloud.ts';
import { addToLibrary, hashOf, Machine, type SyncedTab } from '../sync/testing/machine.ts';
import { file, gpus } from '../testing/edit-page.ts';
import { lookOf } from './testing/device.ts';

let cloud: FakeCloud;
let phone: Machine;
beforeEach(() => {
  mock.method(console, 'warn', () => {});
  Object.assign(file, { problem: null, before: null, kind: 'raw' });
  gpus.tooSmall.clear();
  cloud = new FakeCloud();
  phone = new Machine(cloud, 'phone', 'phone');
});
afterEach(() => {
  for (const { bugs } of phone.tabs) assert.deepEqual(bugs, []);
  mock.restoreAll();
});

/** Photos of the library with one step each, one minute after the other. */
async function edited(...names: string[]): Promise<SyncedTab> {
  const page = await phone.visit();
  for (const name of names) {
    addToLibrary(cloud, name);
    await page.open(name);
    await page.edit(1);
    await page.leave();
    await phone.wait(60_000);
  }
  return page;
}

const isHere = (name: string) => phone.photo(name).photo.file !== '';
const clear = async (page: SyncedTab, wanted?: number) => {
  const cleared = await page.kept.tryClear(wanted);
  return cleared.ok ? cleared.value : cleared.error.code;
};
const plan = async (page: SyncedTab) => {
  const leaving = await page.kept.tryPlanLeaving(page.status.get().problems);
  return leaving.ok ? leaving.value : leaving.error.code;
};

test('clearing removes the originals and keeps the steps', async () => {
  const page = await edited('a.dng', 'b.dng');
  assert.deepEqual(await clear(page), { photos: 2, bytes: 10, left: 0 });
  assert.equal(phone.files.size, 0);
  // It is downloaded again.
  await page.open('a.dng', true);
  assert.deepEqual(page.steps, ['打開照片', '曝光 1']);
  assert.equal(isHere('a.dng'), true);
  assert.equal(phone.files.size, 1);
});

test('steps that are not synced keep their original', async () => {
  const page = await edited('a.dng', 'b.dng');
  cloud.isOnline = false;
  await page.open('a.dng');
  await page.edit(2);
  await page.leave();
  cloud.isOnline = true;
  assert.deepEqual(await clear(page), { photos: 1, bytes: 5, left: 1 });
  assert.equal(isHere('a.dng'), true);
});

test('a step that comes while the cloud is asked keeps its original', async () => {
  const page = await edited('a.dng');
  cloud.override(/files\/check/, async () => {
    const { photo } = phone.photo('a.dng');
    photo.editedAt++;
    return Response.json({ files: ['stored'], photos: [null] });
  });
  assert.deepEqual(await clear(page), { photos: 0, bytes: 0, left: 1 });
});

test('an original that the cloud does not have stays', async () => {
  const page = await edited('a.dng', 'b.dng', 'c.dng');
  // One is only announced, the other one was deleted there.
  addToLibrary(cloud, 'a.dng', 'a.dng', false);
  cloud.files.delete(hashOf('b.dng'));
  assert.deepEqual(await clear(page), { photos: 1, bytes: 5, left: 2 });
  assert.equal(isHere('c.dng'), false);
});

test('an open photo keeps its original, also in another tab', async () => {
  const page = await edited('a.dng');
  const other = await phone.visit();
  await other.open('a.dng', true);
  assert.deepEqual(await clear(page), { photos: 0, bytes: 0, left: 1 });
  assert.deepEqual(await clear(other), { photos: 0, bytes: 0, left: 1 });
});

test('without an answer of the cloud, nothing is removed', async () => {
  const page = await edited('a.dng');
  cloud.isOnline = false;
  assert.equal(await clear(page), 'OFFLINE');
  cloud.isOnline = true;
  cloud.isLoggedIn = false;
  assert.equal(await clear(page), 'LOGIN_REQUIRED');
  assert.equal(isHere('a.dng'), true);
});

test('what a newer version has stored stays', async () => {
  const page = await edited('a.dng');
  Object.assign(phone.photo('a.dng').photo, { stars: 5 });
  assert.deepEqual(await clear(page), { photos: 0, bytes: 0, left: 1 });
  assert.deepEqual((await plan(page)) as object, { ids: [], unsynced: 1, apart: 0, notStored: 0 });
});

test('a new photo takes the place of the one that was opened the longest time ago', async () => {
  const page = await edited('a.dng', 'b.dng', 'c.dng');
  // Only looked at.
  await page.open('a.dng');
  await page.leave();
  phone.capacity = 15;
  addToLibrary(cloud, 'd.dng');
  await page.open('d.dng');
  await page.edit(1);
  assert.deepEqual(['a.dng', 'b.dng', 'c.dng', 'd.dng'].map(isHere), [true, false, true, true]);
  assert.deepEqual(page.tab.said, []);
  // The same for one that has to be downloaded again.
  await page.leave();
  await page.open('b.dng', true);
  assert.deepEqual(['a.dng', 'b.dng', 'c.dng', 'd.dng'].map(isHere), [true, true, false, true]);
  assert.deepEqual(page.steps, ['打開照片', '曝光 1']);
  assert.deepEqual(page.tab.said, []);
});

test('without enough room, the photo can still be edited and its steps are synced', async () => {
  const page = await edited('a.dng');
  phone.capacity = 3;
  addToLibrary(cloud, 'b.dng');
  await page.open('b.dng');
  await page.edit(1);
  await phone.wait(5000);
  assert.equal(isHere('b.dng'), false);
  assert.equal(page.isSynced('b.dng'), true);
  assert.equal(page.tab.said.length, 1);
});

test('steps that do not fit take the place of an original', async () => {
  const page = await edited('a.dng', 'b.dng');
  await page.open('a.dng');
  phone.writeProblem = 'DEVICE_FULL';
  const remove = phone.files.delete.bind(phone.files);
  phone.files.delete = (file) => {
    phone.writeProblem = null;
    return remove(file);
  };
  await page.edit(2);
  assert.equal(page.tab.state.open?.unsaved, null);
  assert.equal(page.isSynced('a.dng'), true);
  assert.equal(isHere('b.dng'), false);
});

test('after a logout, nothing of synced photos is left', async () => {
  const page = await edited('a.dng', 'b.dng', 'c.dng', 'unknown.dng');
  await phone.wait(60_000);
  cloud.files.delete(hashOf('unknown.dng'));
  cloud.isOnline = false;
  await page.open('b.dng');
  await page.edit(2);
  await page.leave();
  cloud.isOnline = true;
  const leaving = await plan(page);
  const ids = [hashOf('a.dng'), hashOf('c.dng')];
  assert.deepEqual(leaving, { ids, unsynced: 1, apart: 0, notStored: 1 });
  // Another tab has one of them open, and has to let go of it.
  const other = await phone.visit();
  await other.open('a.dng', true);
  await page.kept.forget(ids);
  assert.deepEqual([...phone.stored.keys()], [hashOf('b.dng'), hashOf('unknown.dng')]);
  assert.equal(phone.files.size, 2);
  assert.equal(other.tab.state.open?.problem, 'EDITED_ELSEWHERE');
  // After the next login, they come from the cloud.
  await page.open('c.dng', true);
  assert.deepEqual(page.steps, ['打開照片', '曝光 1']);
});

test('a last step in another tab survives the logout', async () => {
  const page = await edited('a.dng');
  await phone.wait(60_000);
  const other = await phone.visit();
  await other.open('a.dng', true);
  cloud.isOnline = false;
  await other.edit(3);
  await page.kept.forget([hashOf('a.dng')]);
  assert.deepEqual(phone.stored.size, 1);
  assert.equal(phone.files.size, 1);
});

test('a picture that is not in the cloud yet keeps the photo until it is', async () => {
  const page = await edited();
  const error = { code: 'CLOUD_UNAVAILABLE', stage: 'test', message: '' };
  cloud.override(/pictures|preview|thumbnail/, () => Response.json({ error }, { status: 503 }));
  addToLibrary(cloud, 'a.dng');
  await page.open('a.dng');
  await page.edit(1);
  await page.leave();
  await phone.wait(100);
  assert.deepEqual(await plan(page), { ids: [], unsynced: 1, apart: 0, notStored: 0 });
});

test('after an older copy of the database came back, a logout keeps the steps', async () => {
  const page = await edited('a.dng', 'b.dng');
  await phone.wait(60_000);
  cloud.libraryId = 'restored';
  assert.deepEqual(await plan(page), { ids: [], unsynced: 2, apart: 0, notStored: 0 });
});

test('the next logout removes what an interrupted one has left', async () => {
  const page = await edited('a.dng');
  await phone.wait(60_000);
  const { photo } = phone.photo('a.dng');
  phone.pictures.set('gone', { ...lookOf(1), step: 'x', isOriginal: false, madeAt: 0 });
  phone.stored.delete(photo.id);
  await page.kept.forget([]);
  assert.equal(phone.files.size, 0);
  assert.equal(phone.pictures.size, 0);
});

/** The cloud has the steps of the JPEG, and those of its RAW are only here. */
async function apart(): Promise<SyncedTab> {
  const page = await phone.visit();
  addToLibrary(cloud, 'a.dng');
  await page.open('a.dng');
  cloud.isOnline = false;
  await page.edit(1);
  await page.leave();
  cloud.isOnline = true;
  file.kind = 'image';
  addToLibrary(cloud, 'a.jpg', 'a.dng');
  const computer = new Machine(cloud, 'computer', 'computer');
  const other = await computer.visit();
  await other.open('a.jpg');
  await other.edit(2);
  await page.return();
  assert.equal(page.problem('a.dng'), 'EDITS_OF_OTHER_FILE');
  return page;
}

test('steps that the cloud never takes stay, and so does their original', async () => {
  const page = await apart();
  assert.deepEqual(await clear(page), { photos: 0, bytes: 0, left: 1 });
  assert.deepEqual(await plan(page), { ids: [], unsynced: 0, apart: 1, notStored: 0 });
  await page.kept.forget([hashOf('a.dng')]);
  assert.equal(phone.stored.size, 1);
  assert.equal(phone.files.size, 1);
});

test('the steps of an image are cleared like those of a RAW', async () => {
  file.kind = 'image';
  const page = await edited('a.jpg');
  await phone.wait(60_000);
  assert.deepEqual(await clear(page), { photos: 1, bytes: 5, left: 0 });
  const ids = [hashOf('a.jpg')];
  assert.deepEqual(await plan(page), { ids, unsynced: 0, apart: 0, notStored: 0 });
  await page.kept.forget(ids);
  assert.equal(phone.stored.size, 0);
  await page.open('a.jpg', true);
  assert.deepEqual(page.steps, ['打開照片', '曝光 1']);
});

test('a photo that was deleted in the cloud keeps no others from leaving', async () => {
  const page = await edited('a.dng', 'b.dng');
  await phone.wait(60_000);
  cloud.files.delete(hashOf('a.dng'));
  const ids = [hashOf('b.dng')];
  assert.deepEqual(await plan(page), { ids, unsynced: 0, apart: 0, notStored: 1 });
});

test('what is left of a photo that was deleted for good goes away', async () => {
  const page = await edited('a.dng', 'b.dng', 'unsynced.dng');
  await phone.wait(60_000);
  // Someone has only opened it.
  addToLibrary(cloud, 'opened.dng');
  await page.open('opened.dng');
  await page.leave();
  cloud.isOnline = false;
  await page.open('unsynced.dng');
  await page.edit(2);
  await page.leave();
  cloud.isOnline = true;
  // An older page did not write down which library it was.
  const opened = phone.photo('opened.dng').photo;
  assert.ok(opened.sync);
  opened.sync.library = null;
  for (const name of ['a.dng', 'opened.dng', 'unsynced.dng']) cloud.erase(hashOf(name));
  await page.kept.forgetErased();
  // Its last step is only here, so someone may want it.
  assert.deepEqual([...phone.stored.keys()], [hashOf('b.dng'), hashOf('unsynced.dng')]);
  assert.equal(phone.files.size, 2);
});

test('what the cloud does not know, but nobody has deleted, stays', async () => {
  const page = await edited('a.dng');
  await phone.wait(60_000);
  // An older copy of the database came back, and nobody has given it another id.
  cloud.files.delete(hashOf('a.dng'));
  await page.kept.forgetErased();
  assert.deepEqual([phone.stored.size, phone.files.size], [1, 1]);
  // An older Worker does not say it either.
  cloud.override(/files\/check/, () => Response.json({ files: ['new'], photos: [null] }));
  await page.kept.forgetErased();
  assert.deepEqual([phone.stored.size, phone.files.size], [1, 1]);
});

test('nothing goes away when the cloud does not answer, or has another library by now', async () => {
  const page = await edited('a.dng');
  await phone.wait(60_000);
  cloud.erase(hashOf('a.dng'));
  cloud.isOnline = false;
  await page.kept.forgetErased();
  cloud.isOnline = true;
  // An older copy of the database came back. It never had this photo.
  cloud.libraryId = 'restored';
  await page.kept.forgetErased();
  assert.equal(phone.files.size, 1);
});

test('a photo that someone has open stays until they are done', async () => {
  const page = await edited('a.dng');
  await phone.wait(60_000);
  await page.open('a.dng', true);
  cloud.erase(hashOf('a.dng'));
  await page.kept.forgetErased();
  assert.equal(page.tab.state.open?.problem, null);
  assert.equal(phone.stored.size, 1);
  await page.leave();
  await page.kept.forgetErased();
  assert.equal(phone.stored.size, 0);
});

test('a photo in the trash keeps what this device has of it', async () => {
  const page = await edited('a.dng');
  await phone.wait(60_000);
  cloud.override(/files\/check/, () =>
    Response.json({ files: ['stored'], photos: [null], trashed: ['photo'] }),
  );
  await page.kept.forgetErased();
  assert.equal(phone.stored.size, 1);
});
