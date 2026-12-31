import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { FileEdits, StoredLook } from '../../../shared/edits.ts';
import type { Photo } from '../../../shared/library.ts';
import { ok } from '../../../shared/result.ts';
import { lookOf } from '../device/testing/device.ts';
import { nameOf, type OwnLook } from '../sync/look.ts';
import type { EditedPicture } from '../sync/pictures.ts';
import { FileLooks } from './file-looks.ts';

/** What waits on this device, what the cloud says about the photo, and what the library shows. */
let waiting: Map<string, EditedPicture>;
let photo: Photo | null;
let shown: OwnLook | null | 'nothing';
let looks: FileLooks;
beforeEach(() => {
  waiting = new Map();
  photo = photoWith({ jpg: null, raw: null });
  shown = 'nothing';
  looks = new FileLooks({
    pictures: { tryRead: async (hash) => ok(waiting.get(hash) ?? null) },
    find: async () => ({ hashes: ['jpg', 'raw'], photo }),
    library: { showLook: (_, look) => void (shown = look) },
  });
});

const photoWith = (files: Record<string, FileEdits | null>) =>
  ({ files: Object.entries(files).map(([hash, edits]) => ({ hash, edits })) }) as unknown as Photo;
/** The step was made at `editedAt`, and its picture much later. */
const picture = (exposure: number, editedAt: number, isOriginal = false): EditedPicture => ({
  ...{ ...lookOf(exposure), step: `s${exposure}`, isOriginal, madeAt: 9000 + editedAt, editedAt },
});
const stored = (name: string): StoredLook => ({
  ...{ thumbnail: name, preview: `${name}-large`, ratio: 1.5, color: 0 },
});
const inCloud = (editedAt: number, look: StoredLook | null): FileEdits => ({
  ...{ revision: 1, current: 1, editedAt, look },
});
const nameOfShown = () => (shown && shown !== 'nothing' ? nameOf(shown.thumbnail) : shown);
const nameOfPicture = (exposure: number) => nameOf(lookOf(exposure).thumbnail);

test('without a network, the file that was edited last is shown', async () => {
  await looks.show('a', 'jpg', picture(1, 100));
  assert.equal(nameOfShown(), nameOfPicture(1));
  waiting.set('jpg', picture(1, 100));
  await looks.show('a', 'raw', picture(2, 200));
  assert.equal(nameOfShown(), nameOfPicture(2));
  waiting.set('raw', picture(2, 200));
  // Someone only looks at the other one, whose picture still waits.
  await looks.show('a', 'jpg', picture(1, 100));
  assert.equal(nameOfShown(), nameOfPicture(2));
});

test('after a reset, the other edited file comes back at once', async () => {
  waiting.set('jpg', picture(1, 100));
  waiting.set('raw', picture(2, 200));
  await looks.show('a', 'raw', picture(0, 300, true));
  assert.equal(nameOfShown(), nameOfPicture(1));
  // Also when its picture is only in the cloud.
  waiting.delete('jpg');
  photo = photoWith({ jpg: inCloud(100, stored('j')), raw: inCloud(200, stored('r')) });
  await looks.show('a', 'raw', picture(0, 300, true));
  assert.deepEqual(shown, stored('j'));
  waiting.set('raw', picture(0, 300, true));
});

test('when nothing is left of any edits, it is the original again', async () => {
  photo = photoWith({ jpg: inCloud(100, null), raw: null });
  await looks.show('a', 'raw', picture(0, 300, true));
  assert.equal(nameOfShown(), nameOfPicture(0));
  waiting.set('raw', picture(0, 300, true));
});

test('what another device has done later counts more', async () => {
  photo = photoWith({ jpg: inCloud(500, stored('j')), raw: inCloud(400, null) });
  await looks.show('a', 'raw', picture(1, 300));
  assert.deepEqual(shown, stored('j'));
  // It has gone on with the same file.
  await looks.show('a', 'raw', null);
  assert.equal(shown, null);
});

/** When an import says that it has turned a file. */
const IMPORTED = Date.UTC(2000, 0, 1);
const USED = Date.UTC(2026, 11, 24);

test('what an import has turned does not come before a file that someone has reset', async () => {
  photo = photoWith({
    jpg: inCloud(IMPORTED + 1000, stored('j')),
    raw: inCloud(IMPORTED, stored('r')),
  });
  await looks.show('a', 'jpg', picture(0, USED, true));
  assert.equal(nameOfShown(), nameOfPicture(0));
  waiting.set('jpg', picture(0, USED, true));
  // Someone only looks at the RAW, and this device makes its picture.
  await looks.show('a', 'raw', picture(2, IMPORTED));
  assert.equal(nameOfShown(), nameOfPicture(0));
  // The cloud has the reset by now.
  waiting.clear();
  photo = photoWith({ jpg: inCloud(USED, null), raw: inCloud(IMPORTED, stored('r')) });
  await looks.show('a', 'raw', picture(2, IMPORTED));
  assert.equal(shown, null);
  // What someone does with the RAW counts again.
  await looks.show('a', 'raw', picture(3, USED - 1));
  assert.equal(nameOfShown(), nameOfPicture(3));
});

test('when the cloud says that the other file was reset, the turned one goes away', async () => {
  const raw = inCloud(IMPORTED, stored(nameOfPicture(2)));
  photo = { ...photoWith({ jpg: null, raw: inCloud(IMPORTED, null) }), id: 'a' };
  await looks.show('a', 'raw', picture(2, IMPORTED));
  assert.equal(nameOfShown(), nameOfPicture(2));
  await looks.hear({ ...photoWith({ jpg: inCloud(USED, null), raw }), id: 'a' });
  assert.equal(shown, null);
});

test('a file that nobody has gone on with elsewhere keeps its picture', async () => {
  waiting.set('jpg', picture(1, 100));
  await looks.show('a', 'raw', null);
  assert.equal(nameOfShown(), nameOfPicture(1));
});

test('a picture that was just sent still counts while the photo is open', async () => {
  waiting.set('raw', picture(1, 100));
  await looks.open('a');
  waiting.clear();
  await looks.show('a', 'jpg', picture(0, 200, true));
  assert.equal(nameOfShown(), nameOfPicture(1));
  await looks.clear();
  assert.equal(looks.store.get().own.size, 0);
});

test('a picture that was read before the last edit does not replace the newer one', async () => {
  waiting.set('raw', picture(2, 200));
  await looks.show('a', 'raw', picture(1, 100));
  assert.equal(nameOfShown(), nameOfPicture(2));
});

test('without the files of an older answer, only what is here counts', async () => {
  photo = { files: [{ hash: 'jpg' }, { hash: 'raw' }] } as Photo;
  await looks.show('a', 'raw', picture(1, 100));
  assert.equal(nameOfShown(), nameOfPicture(1));
  // Made by an older version, which did not say when the step was made.
  const { editedAt: _, ...old } = picture(2, 0);
  await looks.show('a', 'jpg', old);
  assert.equal(nameOfShown(), nameOfPicture(2));
});

test('of two pictures of the same file, the later one counts', async () => {
  waiting.set('raw', picture(1, 100));
  waiting.set('jpg', picture(3, 150));
  await looks.open('a');
  // Another tab has gone on with it.
  waiting.set('raw', picture(2, 200));
  await looks.open('a');
  assert.equal(looks.store.get().own.get('raw')?.step, 's2');
});

test('once the cloud has the picture, the cloud decides which file comes first', async () => {
  await looks.open('a');
  // This device has put steps together, and says that they are newer.
  waiting.set('raw', picture(1, 300));
  const jpg = inCloud(200, stored('j'));
  photo = { ...photoWith({ jpg, raw: inCloud(100, null) }), id: 'a' };
  await looks.show('a', 'raw', picture(1, 300));
  assert.equal(nameOfShown(), nameOfPicture(1));
  await looks.hear(photo);
  assert.equal(nameOfShown(), nameOfPicture(1));
  waiting.clear();
  // What the page knows is still the old answer.
  const raw = inCloud(100, stored(nameOfPicture(1)));
  await looks.hear({ ...photoWith({ jpg, raw }), id: 'a' });
  assert.deepEqual(shown, stored('j'));
});

test('an answer from before the picture was sent changes nothing, also when it is late', async () => {
  const jpg = inCloud(100, stored('j'));
  const old = { ...photoWith({ jpg, raw: inCloud(200, null) }), id: 'a' };
  const raw = inCloud(200, stored(nameOfPicture(1)));
  await looks.show('a', 'raw', picture(1, 200));
  // It has been sent, so it does not wait here anymore.
  await looks.hear(old);
  assert.equal(nameOfShown(), nameOfPicture(1));
  await looks.hear({ ...photoWith({ jpg, raw }), id: 'a' });
  await looks.hear(old);
  assert.equal(nameOfShown(), nameOfPicture(1));
});
