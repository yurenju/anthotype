// What happens to an import from Lightroom that runs for hours. The network, the
// folder and the time are made up, see testing/computer.ts.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed } from '../../../shared/result.ts';
import { cloud as login } from '../cloud/api.ts';
import { refusal, sha256 } from '../import/testing/cloud.ts';
import { drawn, MINUTE } from '../import/testing/device.ts';
import type { MoveItem } from './plan.ts';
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
  // Only what was on its way right then is sent twice, and that is three at most.
  assert.ok(cloudOf().count(/PUT \/api\/files/) <= 43);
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

test('nor does a file that belongs to the same photo and only comes later', async () => {
  const photos = many(60);
  const jpeg = computer.photo('IMG_1.JPG');
  const raw = computer.photo('IMG_1.CR3', {
    partners: [{ id: jpeg.id, hash: jpeg.hash }],
  });
  // The JPEG was here before.
  const file = { photoId: 'photo', name: 'IMG_1.JPG', size: 1, kind: 'jpeg' as const };
  cloudOf().files.set(jpeg.hash ?? '', {
    ...{ ...file, capturedAt: null, displayable: true, importId: 'before', stored: true },
  });
  await computer.open();
  await computer.start([...photos, raw]);
  await computer.whenStored(({ length }) => length >= 5);
  cloudOf().erase('photo');
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 60);
  assert.deepEqual(computer.mover?.status?.leftOut, {});
});

test('files with the same name and no time are one photo in one folder only, also after a reload', async () => {
  computer.capturedAt = () => null;
  const [one, two] = [crypto.randomUUID(), crypto.randomUUID()];
  await computer.open();
  const hold = cloudOf().override(/POST \/api\/files$/, () => refusal('DATABASE_BUSY', 503));
  await computer.start([
    computer.photo('a/IMG_1.JPG', { importId: one }),
    computer.photo('b/IMG_1.CR3', { importId: two }),
    computer.photo('b/IMG_1.JPG', { importId: two }),
  ]);
  await computer.device.pass(1000);
  computer.close();
  hold();
  await computer.open();
  await computer.untilDone();
  const photoOf = (path: string) =>
    cloudOf().files.get(sha256(new TextEncoder().encode(`content of ${path}`)))?.photoId;
  assert.equal(cloudOf().photos.size, 2);
  assert.equal(photoOf('b/IMG_1.CR3'), photoOf('b/IMG_1.JPG'));
  assert.notEqual(photoOf('a/IMG_1.JPG'), photoOf('b/IMG_1.JPG'));
});

// -- During a pause --

/** Photos that are in the library while their originals do not get through. */
async function announceOnly(photos: MoveItem[]): Promise<() => void> {
  const repair = cloudOf().override(/PUT \/api\/files/, () => refusal('STORAGE_FAILED', 503));
  await computer.start(photos);
  await computer.device.until(() => cloudOf().files.size === photos.length);
  return repair;
}

test('photos that are in the library get their marks, also when someone pauses right then', async () => {
  const mover = await computer.open();
  await announceOnly(many(3));
  assert.equal(cloudOf().brought.size, 0);
  await mover.pause();
  await computer.device.settle();
  assert.equal(cloudOf().brought.size, 3);
  assert.equal(cloudOf().stored.length, 0);
});

test('marks that do not get through during a pause are sent again, also after a reload', async () => {
  const repair = cloudOf().override(/lightroom\/marks/, () => refusal('DATABASE_BUSY', 503));
  const mover = await computer.open();
  await announceOnly(many(3));
  await mover.pause();
  await computer.device.pass(MINUTE);
  assert.equal(cloudOf().brought.size, 0);
  computer.close();
  await computer.open();
  await computer.device.pass(1000);
  repair();
  await computer.device.pass(MINUTE);
  assert.equal(cloudOf().brought.size, 3);
  assert.equal(computer.mover?.status?.state, 'paused');
});

test('a photo whose announcement is on its way when someone pauses gets its marks', async () => {
  const mover = await computer.open();
  const release = cloudOf().hold(/POST \/api\/files$/);
  await computer.start(many(1));
  await computer.device.until(() => cloudOf().files.size === 1);
  await mover.pause();
  await computer.device.settle();
  release();
  await computer.device.settle();
  assert.equal(cloudOf().brought.size, 1);
  assert.equal(cloudOf().stored.length, 0);
});

// -- Files that change or go away after the library has heard of them --

test('a file that has changed in the meantime comes over as it is now', async () => {
  await computer.open();
  const photo = computer.photo('a.jpg', { stars: 3 });
  const repair = await announceOnly([photo]);
  computer.folder.put('a.jpg', 'something else');
  repair();
  await computer.untilDone();
  assert.deepEqual(
    [...cloudOf().files.keys()],
    [sha256(new TextEncoder().encode('something else'))],
  );
  assert.deepEqual(cloudOf().lightroomMarks('a.jpg'), [0, 3]);
  assert.deepEqual(computer.mover?.status?.leftOut, {});
});

test('a file that was only touched is sent all the same', async () => {
  await computer.open();
  const photo = computer.photo('a.jpg');
  const repair = await announceOnly([photo]);
  const before = [...cloudOf().files.values()][0]?.photoId;
  computer.folder.put('a.jpg', 'content of a.jpg', Date.UTC(2026, 11, 25));
  repair();
  await computer.untilDone();
  assert.equal(cloudOf().files.get(photo.hash ?? '')?.photoId, before);
  assert.deepEqual([cloudOf().stored, cloudOf().count(/withdraw/)], [['a.jpg'], 0]);
});

test('a file that is gone after its announcement leaves the library again', async () => {
  await computer.open();
  const repair = await announceOnly(many(3));
  computer.folder.remove('2026/1.jpg');
  const connect = cloudOf().override(/withdraw/, () => refusal('DATABASE_BUSY', 503), 2);
  repair();
  await computer.untilDone();
  connect();
  assert.deepEqual(cloudOf().stored.toSorted(), ['0.jpg', '2.jpg']);
  assert.equal(cloudOf().files.size, 2);
  assert.deepEqual(computer.mover?.status?.leftOut, { unreadable: 1 });
  // It is back, and comes with the next import.
  const again = many(3);
  await computer.start(again);
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 3);
});

test('a photo that another device waits with stays in the library', async () => {
  await computer.open();
  const [photo] = many(1);
  assert.ok(photo);
  const repair = await announceOnly([photo]);
  cloudOf().imports.values().next().value?.add('another device');
  computer.folder.remove(photo.path);
  repair();
  await computer.untilDone();
  assert.equal(cloudOf().files.size, 1);
  assert.deepEqual(computer.mover?.status?.leftOut, { unreadable: 1 });
});

test('a disk that goes away while a picture is made costs no photo', async () => {
  let isBroken = true;
  computer.device.draw = async () => {
    if (!isBroken) return drawn();
    computer.folder.isGone = true;
    return cannot('IMAGE_UNREADABLE')();
  };
  const mover = await computer.open();
  await computer.start(many(1));
  await computer.device.until(() => mover.status?.state === 'folder');
  assert.deepEqual(mover.status?.leftOut, {});
  isBroken = false;
  computer.folder.isGone = false;
  await mover.resume();
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 1);
});

test('a format that the decoder does not know is not said to be damaged', async () => {
  const codes: ErrorCode[] = [
    ...(['RAW_UNSUPPORTED', 'RAW_SENSOR_UNSUPPORTED', 'RAW_CORRUPT'] as const),
    ...(['IMAGE_UNSUPPORTED', 'IMAGE_COLORS_UNSUPPORTED'] as const),
  ];
  computer.device.draw = async ({ file }) =>
    cannot(codes[Number.parseInt((file as File).name, 10)] as ErrorCode)();
  await computer.open();
  await computer.start(many(5));
  await computer.untilDone();
  assert.deepEqual(computer.mover?.status?.leftOut, { raw: 2, unreadable: 1, format: 2 });
});

// -- In the trash --

for (const isForgotten of [false, true]) {
  const where = isForgotten ? 'only in the list' : 'in the queue';
  test(`a photo in the trash still gets its original after a reload (${where})`, async () => {
    await computer.open();
    const jpeg = computer.photo('IMG_1.JPG', { group: 'one' });
    const raw = computer.photo('IMG_1.CR3', {
      group: 'one',
      partners: [{ id: jpeg.id, hash: jpeg.hash }],
    });
    const repair = await announceOnly([jpeg]);
    const [photoId = ''] = cloudOf().photos.keys();
    cloudOf().trashed.add(photoId);
    computer.close();
    repair();
    if (isForgotten) computer.device.files.clear();
    computer.store.items.uploads.push(raw);
    await computer.open();
    await computer.untilDone();
    assert.deepEqual(cloudOf().stored, ['IMG_1.JPG']);
    assert.deepEqual(
      [[...cloudOf().trashed], [...cloudOf().photos.keys()]],
      [[photoId], [photoId]],
    );
  });
}

// -- Together with the usual import --

test('files that wait in a paused import do not take the places of the others', async () => {
  const photos = many(20);
  const mover = await computer.open();
  computer.device.pause(true);
  for (const { path } of photos.slice(0, 15)) computer.device.add(path, `content of ${path}`);
  await computer.start(photos);
  await computer.whenStored(({ length }) => length === 5);
  await computer.device.pass(MINUTE);
  assert.deepEqual([mover.status?.state, mover.status?.isWaiting], ['running', true]);
  computer.device.pause(false);
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 20);
  assert.equal(cloudOf().brought.size, 20);
});

test('a file that the usual import has given up comes from the folder instead', async () => {
  const [photo] = many(1);
  assert.ok(photo);
  await computer.open();
  computer.device.add('0.jpg', 'content of 2026/0.jpg', { failure: 'STORAGE_FAILED' });
  await computer.start([photo]);
  await computer.untilDone();
  assert.deepEqual([cloudOf().stored, computer.mover?.status?.leftOut], [['0.jpg'], {}]);
});

test('it only ends when the previews are there as well, also after a reload', async () => {
  const repair = cloudOf().override(/PUT \/api\/photos\/.*\/preview/, () =>
    refusal('CLOUD_UNAVAILABLE', 503),
  );
  await computer.open();
  await computer.start(many(2));
  await computer.whenStored(({ length }) => length === 2);
  await computer.device.settle();
  computer.close();
  await computer.open();
  await computer.device.pass(1000);
  assert.equal(computer.store.move?.hasEnded, false);
  repair();
  await computer.untilDone();
  assert.equal(await cloudOf().photoOf('0.jpg')?.preview?.text(), 'preview');
  assert.equal(await cloudOf().photoOf('1.jpg')?.preview?.text(), 'preview');
});

test('two files of one moment with the same content are sent once, with the marks of both', async () => {
  await computer.open();
  await computer.start([
    computer.photo('a.jpg', { content: 'same', group: 'one' }),
    computer.photo('copy/a.jpg', { content: 'same', group: 'one', stars: 2 }),
  ]);
  await computer.untilDone();
  assert.equal(cloudOf().count(/PUT \/api\/files/), 1);
  assert.equal(cloudOf().brought.size, 2);
  assert.equal(computer.mover?.status?.photosDone, 2);
});

test('when only marks have come, the list of the library is asked for again', async () => {
  const marks = many(2);
  for (const { hash, path } of marks) {
    const file = { photoId: path, name: path, size: 1, kind: 'jpeg', capturedAt: null } as const;
    cloudOf().files.set(hash ?? '', {
      ...{ ...file, displayable: true, importId: 'import', stored: true },
    });
  }
  const mover = await computer.open();
  await computer.start([], marks);
  const { news = 0 } = mover.status ?? {};
  await computer.untilDone();
  assert.ok((mover.status?.news ?? 0) > news);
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

// -- Albums and directions --

const TRIP = { id: 'trip-trip', name: 'Trip', album: 'new trip', cover: null };
const WALK = { id: 'walk-walk', name: 'Walk', album: 'new walk', cover: null };
/** A photo that the library had before, with its marks. */
function known(path: string, more: Partial<MoveItem> = {}): MoveItem {
  const item = computer.photo(path, { isMarked: true, photo: `photo-of-${path}`, ...more });
  const { hash, photo, size } = item;
  const preview = new Blob([`preview of ${path}`]);
  cloudOf().files.set(hash ?? '', {
    ...{ photoId: photo ?? '', name: path, size, kind: 'jpeg', capturedAt: null },
    ...{ displayable: true, importId: 'import', stored: true },
  });
  cloudOf().photos.set(photo ?? '', { thumbnail: preview, preview });
  cloudOf().filePreviews.set(hash ?? '', preview);
  cloudOf().brought.set(item.id, hash ?? '');
  return item;
}
/** What the library shows of it. */
const lookOf = ({ hash }: MoveItem) => cloudOf().edits.get(hash ?? '')?.look?.preview;

test('photos come into their albums, and stand the way Lightroom shows them', async () => {
  const mover = await computer.open();
  computer.orientations.set('same.jpg', 6);
  const photos = [
    computer.photo('turned.jpg', { albums: [TRIP.id, WALK.id], orientation: 8 }),
    computer.photo('same.jpg', { albums: [TRIP.id], orientation: 6 }),
    // Lightroom has mirrored it, or says nothing.
    computer.photo('other.jpg'),
  ];
  await computer.start(photos, [], [{ ...TRIP, cover: photos[1]?.id ?? '' }, WALK]);
  await computer.untilDone();
  assert.deepEqual(cloudOf().albumsByName(), {
    Trip: ['same.jpg', 'turned.jpg'],
    Walk: ['turned.jpg'],
  });
  assert.equal(
    cloudOf().lightroomAlbums.get(TRIP.album)?.cover,
    cloudOf().files.get(photos[1]?.hash ?? '')?.photoId,
  );
  assert.deepEqual(photos.map(lookOf), ['turned by 3', undefined, undefined]);
  // From the picture that was just made, and that one stays.
  assert.deepEqual(computer.drawn, ['preview']);
  assert.equal(await cloudOf().photoOf('turned.jpg')?.preview?.text(), 'preview');
  assert.equal(cloudOf().turned.size, 2);
  const { albums, notTurned, withoutAlbums } = mover.status ?? {};
  assert.deepEqual([albums, notTurned, withoutAlbums], [2, 0, false]);
});

test('photos that were in the library before need neither their files nor another upload', async () => {
  await computer.open();
  const photos = [
    known('turned.jpg', { albums: [TRIP.id], turns: 1 }),
    known('same.jpg', { turns: 0 }),
    known('new.jpg', { isMarked: false, stars: 2, albums: [TRIP.id] }),
  ];
  cloudOf().brought.delete(photos[2]?.id ?? '');
  computer.folder.isGone = true;
  await computer.start([], photos, [TRIP]);
  await computer.untilDone();
  assert.deepEqual(cloudOf().albumsByName(), { Trip: ['new.jpg', 'turned.jpg'] });
  assert.deepEqual(cloudOf().lightroomMarks('new.jpg'), [0, 2]);
  assert.deepEqual(photos.map(lookOf), ['turned by 1', undefined, undefined]);
  assert.deepEqual(computer.drawn, ['preview of turned.jpg']);
  assert.equal(cloudOf().turned.size, 2);
  assert.equal(cloudOf().count(/PUT \/api\/files\/[^/]*$/), 0);
});

test('of a JPEG and a RAW, both bring their albums, and each is compared on its own', async () => {
  await computer.open();
  const [jpeg, raw] = [
    computer.photo('IMG_1.JPG', { group: 'one', albums: [TRIP.id], orientation: 1 }),
    computer.photo('IMG_1.CR3', { group: 'one', albums: [WALK.id, TRIP.id], orientation: 6 }),
  ];
  await computer.start([jpeg, raw], [], [TRIP, WALK]);
  await computer.untilDone();
  assert.equal(cloudOf().photos.size, 1);
  const [photo = ''] = cloudOf().photos.keys();
  assert.deepEqual(
    [...cloudOf().lightroomAlbums.values()].map(({ photos }) => [...photos.keys()]),
    [[photo], [photo]],
  );
  assert.deepEqual([lookOf(jpeg), lookOf(raw)], [undefined, 'turned by 1']);
});

/** Both were here before. Next to a JPEG, the usual import makes no picture of the RAW. */
function knownPair(more: Partial<MoveItem> = {}): [jpeg: MoveItem, raw: MoveItem] {
  const photo = 'photo-of-both';
  const raw = known('IMG_1.CR3', { group: 'one', photo, turns: 1, ...more });
  const jpeg = known('IMG_1.JPG', { group: 'one', photo, turns: 1 });
  cloudOf().filePreviews.delete(raw.hash ?? '');
  const file = cloudOf().files.get(raw.hash ?? '');
  if (file) file.kind = 'raw';
  return [jpeg, raw];
}

test('a RAW next to a JPEG has no picture in the cloud, so it is turned from its file', async () => {
  await computer.open();
  const pair = knownPair();
  await computer.start([], pair);
  await computer.untilDone();
  assert.deepEqual(pair.map(lookOf), ['turned by 1', 'turned by 1']);
  assert.deepEqual(computer.drawn, ['preview of IMG_1.JPG', 'content of IMG_1.CR3']);
  assert.equal(computer.mover?.status?.notTurned, 0);
});

for (const [state, take, giveBack] of [
  [
    'permission',
    () => void (computer.folder.permission = 'denied'),
    () => void (computer.folder.permission = 'granted'),
  ],
  [
    'folder',
    () => void (computer.folder.isGone = true),
    () => void (computer.folder.isGone = false),
  ],
] as const) {
  test(`a RAW that needs its file waits for it: ${state}`, async () => {
    const mover = await computer.open();
    const pair = knownPair({ albums: [TRIP.id] });
    take();
    await computer.start([], pair, [TRIP]);
    await computer.device.until(() => mover.status?.state === state);
    // What needs no file has come.
    assert.deepEqual(pair.map(lookOf), ['turned by 1', undefined]);
    assert.deepEqual(cloudOf().albumsByName(), { Trip: ['IMG_1.CR3'] });
    await mover.resume();
    assert.equal(mover.status?.state, state);
    computer.close();
    const again = await computer.open();
    await computer.device.until(() => again.status?.state === state);
    assert.deepEqual([again.status?.isInterrupted, again.status?.notTurned], [true, 0]);
    giveBack();
    await again.resume();
    await computer.untilDone();
    assert.deepEqual(pair.map(lookOf), ['turned by 1', 'turned by 1']);
    assert.equal(again.status?.notTurned, 0);
  });
}

test('a disk that goes while the RAW is read is waited for as well', async () => {
  const mover = await computer.open();
  const [, raw] = knownPair();
  computer.turnProblem = 'RAW_CORRUPT';
  computer.whileDrawing = () => void (computer.folder.isGone = true);
  await computer.start([], [raw]);
  await computer.device.until(() => mover.status?.state === 'folder');
  assert.equal(mover.status?.notTurned, 0);
});

test('without a folder, only what needs the file is left for another import', async () => {
  const mover = await computer.open();
  // Nobody has chosen a folder for the second one.
  const [jpeg, raw] = knownPair({ root: 2, albums: [TRIP.id] });
  await computer.start([], [jpeg, raw], [TRIP]);
  await computer.untilDone();
  assert.deepEqual([lookOf(jpeg), lookOf(raw)], ['turned by 1', undefined]);
  assert.deepEqual(cloudOf().albumsByName(), { Trip: ['IMG_1.CR3'] });
  assert.deepEqual([mover.status?.notTurned, cloudOf().turned.has(raw.id)], [1, false]);
});

test('a RAW whose file is another one by now is not turned from it', async () => {
  const mover = await computer.open();
  const [, raw] = knownPair();
  computer.folder.put(raw.path, 'something else entirely, and longer');
  await computer.start([], [raw]);
  await computer.untilDone();
  assert.deepEqual([lookOf(raw), mover.status?.notTurned], [undefined, 1]);
});

for (const pattern of [/lightroom\/albums/, /\/edits$/, /edits\/thumbnail/]) {
  test(`what stops at ${pattern.source} goes on, also after a reload`, async () => {
    const repair = cloudOf().override(pattern, () => refusal('DATABASE_BUSY', 503));
    await computer.open();
    const photos = Array.from({ length: 3 }, (_, i) =>
      computer.photo(`${i}.jpg`, { albums: [TRIP.id], orientation: 6 }),
    );
    await computer.start(photos, [], [TRIP]);
    await computer.device.pass(MINUTE);
    assert.equal(computer.store.move?.hasEnded, false);
    computer.close();
    // The import has cleaned up in the meantime.
    for (const [id, { stored }] of computer.device.files) {
      if (stored) computer.device.files.delete(id);
    }
    repair();
    await computer.open();
    await computer.untilDone();
    assert.deepEqual(cloudOf().albumsByName(), { Trip: ['0.jpg', '1.jpg', '2.jpg'] });
    assert.equal(cloudOf().lightroomAlbums.size, 1);
    assert.deepEqual(photos.map(lookOf), Array(3).fill('turned by 1'));
    for (const { hash } of photos) assert.equal(cloudOf().edits.get(hash ?? '')?.revision, 1);
  });
}

test('a pause stops it, and going on brings the rest', async () => {
  const mover = await computer.open();
  const photos = Array.from({ length: 8 }, (_, i) =>
    known(`${i}.jpg`, { albums: [TRIP.id], turns: 1 }),
  );
  const release = cloudOf().hold(/edits\/thumbnail/);
  await computer.start([], photos, [TRIP]);
  await computer.device.until(() => computer.drawn.length > 0);
  await mover.pause();
  release();
  await computer.device.settle();
  assert.equal(computer.drawn.length, 1);
  await computer.device.pass(MINUTE);
  assert.equal(mover.status?.state, 'paused');
  await mover.resume();
  await computer.untilDone();
  assert.deepEqual(photos.map(lookOf), Array(8).fill('turned by 1'));
  assert.equal(computer.drawn.length, 8);
});

test('what someone has done with the photo stays, and it is not asked about again', async () => {
  await computer.open();
  const [edited, gone] = [known('edited.jpg', { turns: 1 }), known('gone.jpg', { turns: 1 })];
  computer.edited.add(edited.hash ?? '');
  cloudOf().erase(gone.photo ?? '');
  await computer.start([], [edited, { ...gone, albums: [TRIP.id] }], [TRIP]);
  await computer.untilDone();
  assert.deepEqual([lookOf(edited), lookOf(gone)], [undefined, undefined]);
  assert.ok(cloudOf().turned.has(edited.id));
  assert.equal(computer.drawn.length, 0);
  assert.equal(cloudOf().lightroomAlbums.size, 0);
});

test('a photo that cannot be turned is counted, and may be turned another time', async () => {
  await computer.open();
  const photo = known('a.jpg', { turns: 1, albums: [TRIP.id] });
  computer.turnProblem = 'IMAGE_UNREADABLE';
  await computer.start([], [photo], [TRIP]);
  await computer.untilDone();
  assert.equal(computer.mover?.status?.notTurned, 1);
  assert.equal(cloudOf().turned.size, 0);
  assert.deepEqual(cloudOf().albumsByName(), { Trip: ['a.jpg'] });
  computer.turnProblem = null;
  await computer.start([], [photo]);
  await computer.untilDone();
  assert.equal(lookOf(photo), 'turned by 1');
});

test('a photo that cannot come leaves no empty album', async () => {
  await computer.open();
  const photo = computer.photo('a.jpg', { albums: [TRIP.id], orientation: 6 });
  const repair = cloudOf().override(/PUT \/api\/files/, () => refusal('STORAGE_FAILED', 503));
  await computer.start([photo], [], [TRIP]);
  await computer.device.until(() => cloudOf().files.size === 1);
  computer.folder.remove('a.jpg');
  repair();
  await computer.untilDone();
  assert.deepEqual([cloudOf().files.size, cloudOf().lightroomAlbums.size], [0, 0]);
});

test('a list from before there were albums ends as it was, and leaves the rest to the next', async () => {
  computer.store.move = {
    ...{ id: 'old', roots: [{ id: 1, folder: computer.folder }], isPaused: false },
    ...{ hasEnded: false, photos: 1, photosDone: 0, bytes: 1, bytesDone: 0, leftOut: {}, marks: 1 },
  };
  const marks = { ...known('b.jpg'), isMarked: false, stars: 2 as const };
  cloudOf().brought.clear();
  computer.store.items = { uploads: [computer.photo('a.jpg')], marks: [marks] };
  await computer.open();
  await computer.untilDone();
  assert.deepEqual([cloudOf().stored.length, cloudOf().brought.size], [2, 2]);
  assert.deepEqual([cloudOf().broughtAlbums.size, cloudOf().turned.size], [0, 0]);
  assert.equal(computer.mover?.status?.withoutAlbums, true);
});

test('an older cloud gets the photos, and is not asked for what it does not know', async () => {
  cloudOf().isOld = true;
  await computer.open();
  await computer.start(
    [computer.photo('a.jpg', { albums: [TRIP.id], orientation: 6 })],
    [],
    [TRIP],
  );
  await computer.untilDone();
  assert.equal(cloudOf().stored.length, 1);
  assert.equal(cloudOf().count(/albums|edits/), 0);
});
