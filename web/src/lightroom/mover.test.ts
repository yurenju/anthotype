// What happens to an import from Lightroom that runs for hours. The network, the
// folder and the time are made up, see testing/computer.ts.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed } from '../../../shared/result.ts';
import { cloud as login } from '../cloud/api.ts';
import { refusal, sha256 } from '../import/testing/cloud.ts';
import { drawn, MINUTE } from '../import/testing/device.ts';
import { Computer } from './testing/computer.ts';

let computer: Computer;
afterEach(() => computer.close());
beforeEach((t) => {
  computer = new Computer();
  if ('mock' in t) t.mock.method(console, 'warn', () => {});
});
const cloudOf = () => computer.device.cloud;
const many = (amount: number) =>
  Array.from({ length: amount }, (_, i) => computer.photo(`2026/${i}.jpg`, { stars: 3 }));
const cannot = (code: ErrorCode) => async () =>
  failed(new AppError({ code, stage: 'test', message: '' }));

test('photos arrive with their pictures and marks, and the folder stays as it was', async () => {
  await computer.open();
  await computer.start([
    computer.photo('2026/a.jpg', { flag: 1, stars: 4 }),
    computer.photo('2026/b.nef', { flag: -1 }),
  ]);
  await computer.untilDone();
  assert.deepEqual(cloudOf().stored.toSorted(), ['a.jpg', 'b.nef']);
  assert.deepEqual(cloudOf().lightroomMarks('a.jpg'), [1, 4]);
  assert.deepEqual(cloudOf().lightroomMarks('b.nef'), [-1, 0]);
  assert.equal(await cloudOf().photoOf('a.jpg')?.preview?.text(), 'preview');
  const { photos, photosDone, state } = computer.mover?.status ?? {};
  assert.deepEqual([photos, photosDone, state], [2, 2, 'done']);
  // Nothing was copied.
  assert.equal(computer.device.copies.size, 0);
});

test('only a few files are in the queue, however many there are', async () => {
  await computer.open();
  await computer.start(many(100));
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 100);
  assert.ok(computer.mostQueued <= 12, `${computer.mostQueued}`);
  // The free plan counts them.
  assert.ok(cloudOf().count(/lightroom\/marks/) <= 100 / 5);
});

test('what the library has is not read, and only gets its marks', async () => {
  const [stored, ...others] = many(3);
  assert.ok(stored);
  const hash = stored.hash ?? '';
  cloudOf().announce({
    ...{ hash, photoId: 'photo', name: '0.jpg', size: 1, modifiedAt: 0 },
    ...{ modifiedOffset: 0, kind: 'jpeg', displayable: true, capturedAt: null, utcOffset: null },
    ...{ ratio: null, details: {} },
  });
  const file = cloudOf().files.get(hash);
  if (file) file.stored = true;
  await computer.open();
  await computer.start([stored, ...others]);
  await computer.untilDone();
  assert.equal(computer.hashed, 2);
  assert.deepEqual(cloudOf().lightroomMarks('0.jpg'), [0, 3]);
});

test('marks of photos in the library come first, hundreds at once', async () => {
  const marks = many(1200);
  for (const { hash, path } of marks) {
    cloudOf().files.set(hash ?? '', {
      ...{ photoId: path, name: path, size: 1, kind: 'jpeg', capturedAt: null },
      ...{ displayable: true, importId: 'import', stored: true },
    });
  }
  await computer.open();
  await computer.start([], marks);
  await computer.untilDone();
  assert.equal(cloudOf().brought.size, 1200);
  assert.equal(cloudOf().count(/lightroom\/marks/), 3);
});

test('after the page was closed it goes on where it was', async () => {
  await computer.open();
  await computer.start(many(40));
  await computer.whenStored(({ length }) => length >= 15);
  computer.close();
  const before = cloudOf().stored.length;
  const mover = await computer.open();
  assert.equal(mover.status?.state, 'running');
  await computer.untilDone();
  assert.ok(before < 40);
  assert.equal(cloudOf().stored.length, 40);
  assert.equal(cloudOf().count(/PUT \/api\/files/), 40);
  assert.equal(cloudOf().brought.size, 40);
  assert.equal(computer.mover?.status?.photosDone, 40);
});

test('when the browser wants to ask again, everything waits for that', async () => {
  await computer.open();
  await computer.start(many(30));
  await computer.whenStored(({ length }) => length >= 5);
  computer.close();
  computer.folder.permission = 'prompt';
  const mover = await computer.open();
  await computer.device.pass(MINUTE);
  const { stored } = cloudOf();
  assert.deepEqual([mover.status?.state, mover.status?.isInterrupted], ['permission', true]);
  // Nobody has pressed anything, so the browser must not ask.
  assert.equal(computer.folder.asked, 0);
  // Someone says no, and then yes.
  await mover.resume();
  assert.equal(mover.status?.state, 'permission');
  computer.folder.permission = 'granted';
  await mover.resume();
  assert.equal(mover.status?.isInterrupted, false);
  await computer.untilDone();
  assert.ok(stored.length < 30);
  assert.equal(cloudOf().stored.length, 30);
  assert.deepEqual(mover.status?.leftOut, {});
});

test('a permission that is taken away in the middle does not cost a photo', async () => {
  const mover = await computer.open();
  await computer.start(many(30));
  await computer.whenStored(({ length }) => length >= 5);
  computer.folder.permission = 'denied';
  await computer.device.until(() => mover.status?.state === 'permission');
  computer.folder.permission = 'granted';
  await mover.resume();
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 30);
  assert.deepEqual(mover.status?.leftOut, {});
});

test('neither does a disk that was taken away', async () => {
  const mover = await computer.open();
  await computer.start(many(30));
  await computer.whenStored(({ length }) => length >= 5);
  computer.folder.isGone = true;
  await computer.device.until(() => mover.status?.state === 'folder');
  assert.equal(mover.status?.isInterrupted, true);
  // It is still not there.
  await mover.resume();
  assert.equal(mover.status?.state, 'folder');
  computer.folder.isGone = false;
  await mover.resume();
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 30);
  assert.deepEqual(mover.status?.leftOut, {});
});

test('a file that is gone or damaged is left out, and the others go on', async () => {
  const [gone, damaged, fine] = many(3);
  computer.folder.remove(gone?.path ?? '');
  computer.device.draw = async ({ file }) =>
    (file as File).name === '1.jpg' ? cannot('IMAGE_CORRUPT')() : drawn();
  await computer.open();
  await computer.start([gone, damaged, fine].filter((item) => item !== undefined));
  await computer.untilDone();
  assert.deepEqual(cloudOf().stored, ['2.jpg']);
  // The library has never heard of them.
  assert.equal(cloudOf().files.size, 1);
  assert.deepEqual(computer.mover?.status?.leftOut, { unreadable: 2 });
  assert.deepEqual(
    [...computer.device.files.values()].filter(({ stored }) => !stored),
    [],
  );
});

test('a computer that is too slow for a photo still brings it over', async () => {
  computer.device.draw = cannot('IMAGE_TOO_SLOW');
  await computer.open();
  await computer.start(many(1));
  await computer.untilDone();
  assert.deepEqual([cloudOf().stored, computer.mover?.status?.leftOut], [['0.jpg'], {}]);
});

test('a decoder that did not load is no reason to leave a photo out', async () => {
  computer.device.draw = cannot('PROGRAM_NOT_LOADED');
  await computer.open();
  await computer.start(many(2));
  await computer.device.pass(5 * MINUTE);
  assert.equal(cloudOf().files.size, 0);
  computer.device.draw = async () => drawn();
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 2);
});

test('without a network it waits, and then goes on by itself', async () => {
  const mover = await computer.open();
  await computer.start(many(30));
  await computer.whenStored(({ length }) => length >= 5);
  cloudOf().isOnline = false;
  await computer.device.pass(10 * MINUTE);
  assert.equal(mover.status?.trouble, 'OFFLINE');
  await computer.device.goOnline();
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 30);
  assert.deepEqual(mover.status?.leftOut, {});
});

test('a cloud without room stops everything, and what is there stays', async () => {
  const mover = await computer.open();
  await computer.start(many(30));
  await computer.whenStored(({ length }) => length >= 5);
  const repair = cloudOf().override(/PUT \/api\/files/, () => refusal('STORAGE_FAILED', 503));
  await computer.device.pass(60 * MINUTE);
  assert.equal(mover.status?.trouble, 'STORAGE_FAILED');
  assert.deepEqual(mover.status?.leftOut, {});
  repair();
  computer.tab?.uploader.wake();
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 30);
});

test('a pause stops it, and the usual import goes on', async () => {
  const mover = await computer.open();
  await computer.start(many(30));
  await computer.whenStored(({ length }) => length >= 5);
  await mover.pause();
  await computer.device.settle();
  const { length } = cloudOf().stored;
  computer.device.add('card.jpg', 'from a card');
  computer.device.tick();
  await computer.device.pass(10 * MINUTE);
  assert.equal(cloudOf().stored.length, length + 1);
  assert.equal(mover.status?.isInterrupted, false);
  // Also after a reload, and then someone should hear of it.
  computer.close();
  const next = await computer.open();
  await computer.device.pass(MINUTE);
  assert.deepEqual([next.status?.state, next.status?.isInterrupted], ['paused', true]);
  assert.equal(cloudOf().stored.length, length + 1);
  await next.resume();
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 31);
});

test('a pause of the usual import does not stop it', async () => {
  await computer.open();
  computer.device.add('card.jpg', 'from a card');
  computer.device.pause(true);
  await computer.start(many(3));
  await computer.untilDone();
  assert.deepEqual(cloudOf().stored.toSorted(), ['0.jpg', '1.jpg', '2.jpg']);
});

test('what someone imports in the usual way does not wait for hundreds of others', async () => {
  await computer.open();
  await computer.start(many(200));
  await computer.whenStored(({ length }) => length >= 5);
  const before = cloudOf().stored.length;
  computer.device.add('card.jpg', 'from a card');
  computer.device.tick();
  await computer.whenStored((names) => names.includes('card.jpg'));
  assert.ok(cloudOf().stored.length < before + 15, `${cloudOf().stored.length - before}`);
});

test('the same file in the usual import is sent once', async () => {
  const [photo] = many(1);
  assert.ok(photo);
  await computer.open();
  const own = computer.device.add('0.jpg', 'content of 2026/0.jpg');
  assert.equal(own.hash, photo.hash);
  await computer.start([photo]);
  await computer.untilDone();
  assert.equal(cloudOf().count(/PUT \/api\/files/), 1);
  assert.deepEqual(cloudOf().lightroomMarks('0.jpg'), [0, 3]);
  // The copy of the usual import has gone as always.
  assert.equal(computer.device.copies.size, 0);
});

test('a photo that someone deletes in the meantime does not come back', async () => {
  const photos = many(80);
  const [first] = photos;
  await computer.open();
  await computer.start(photos);
  await computer.whenStored((names) => names.includes('0.jpg'));
  cloudOf().erase(cloudOf().files.get(first?.hash ?? '')?.photoId ?? '');
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 79);
  // The whole import again, on another computer.
  const other = new Computer(computer.device);
  for (const { path } of photos) other.folder.put(path, `content of ${path}`);
  computer.close();
  await other.open();
  await other.start(photos);
  await other.untilDone();
  assert.equal(cloudOf().stored.length, 79);
  assert.equal(other.mover?.status?.photos, 79);
});

test('one that is deleted while it is on its way goes, and nothing waits for it', async () => {
  const photos = many(3);
  cloudOf().override(
    /PUT \/api\/files/,
    () => {
      const [file] = cloudOf().files.values();
      cloudOf().erase(file?.photoId ?? '');
      return refusal('PHOTO_ERASED', 410);
    },
    1,
  );
  await computer.open();
  await computer.start(photos);
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 2);
  assert.deepEqual(computer.mover?.status?.leftOut, {});
});

test('the file counts when the catalog has another hash', async () => {
  const photo = computer.photo('a.jpg', { hash: 'f'.repeat(64), stars: 2 });
  await computer.open();
  await computer.start([photo]);
  await computer.untilDone();
  const real = sha256(new TextEncoder().encode('content of a.jpg'));
  assert.equal(cloudOf().files.get(real)?.stored, true);
  assert.equal(cloudOf().brought.get(photo.id), real);
  assert.deepEqual(cloudOf().lightroomMarks('a.jpg'), [0, 2]);
});

test('a JPEG and a RAW go together and become one photo', async () => {
  await computer.open();
  await computer.start([
    computer.photo('IMG_1.JPG', { group: 'one' }),
    computer.photo('IMG_1.CR3', { group: 'one', stars: 5 }),
  ]);
  await computer.untilDone();
  assert.equal(cloudOf().photos.size, 1);
  assert.equal(computer.device.draws, 1);
  assert.deepEqual(cloudOf().lightroomMarks('IMG_1.JPG'), [0, 5]);
});

test('two entries with the same content are one file', async () => {
  await computer.open();
  await computer.start([
    computer.photo('a.jpg', { content: 'same' }),
    computer.photo('copy/a.jpg', { content: 'same', stars: 1 }),
  ]);
  await computer.untilDone();
  assert.equal(cloudOf().count(/PUT \/api\/files/), 1);
  assert.equal(computer.mover?.status?.photosDone, 2);
  assert.equal(cloudOf().brought.size, 2);
});

test('marks that did not get through are sent again before the import is over', async () => {
  const repair = cloudOf().override(/lightroom\/marks/, () => refusal('DATABASE_BUSY', 503));
  await computer.open();
  await computer.start(many(2));
  await computer.device.pass(10 * MINUTE);
  assert.equal(computer.store.move?.hasEnded, false);
  repair();
  await computer.untilDone();
  assert.equal(cloudOf().brought.size, 2);
});

test('a login that has expired is waited for', async () => {
  await computer.open();
  await computer.start(many(20));
  await computer.whenStored(({ length }) => length >= 3);
  cloudOf().isLoggedIn = false;
  await computer.device.pass(MINUTE);
  cloudOf().isLoggedIn = true;
  login.set({ state: 'logged-in', expired: false });
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 20);
});

test('another import takes the place of one that has not ended', async () => {
  await computer.open();
  await computer.start(many(30));
  await computer.whenStored(({ length }) => length >= 5);
  const next = computer.photo('other/new.jpg');
  await computer.start([next]);
  await computer.untilDone();
  await computer.device.settle();
  assert.ok(cloudOf().stored.includes('new.jpg'));
  assert.ok(cloudOf().stored.length < 30);
  assert.equal([...computer.device.files.values()].filter(({ stored }) => !stored).length, 0);
  assert.equal(computer.mover?.status?.photos, 1);
});
