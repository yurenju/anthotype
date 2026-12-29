// From the choice of the files until they are on this device, and what becomes
// of them in the cloud. Everything around it is made up, see testing.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { bytesNeeded, choice } from './chooser.ts';
import { filesToImport, placeOf } from './chosen.ts';
import { measureWithClearable } from './space.ts';
import { imports } from './status.ts';
import { refusal } from './testing/cloud.ts';
import { Device, EVENING, MINUTE } from './testing/device.ts';
import { Page } from './testing/page.ts';

const LATER = EVENING + 30 * MINUTE;
const NOTHING = imports.get();

let device: Device;
let page: Page;
beforeEach((t) => {
  // A message disappears after some seconds, and a list is saved a moment later.
  if ('mock' in t) {
    t.mock.method(console, 'warn', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
  }
  imports.set(NOTHING);
  choice.set({ value: null });
  device = new Device();
  page = new Page(device);
});

const chosen = () => choice.get().value ?? assert.fail('nothing is chosen');
const names = () => [...device.files.values()].map(({ name }) => name);
const missed = () => imports.get().missed.map(({ name, code }) => `${name} ${code}`);

/** Chooses these files and imports all that is new. */
async function importAll(...files: File[]): Promise<void> {
  await page.chooser.choose(files);
  await device.settle();
  const { photos } = chosen();
  assert.equal(page.chooser.take(photos), true);
  page.copier.add(photos);
  await device.settle();
}

// -- Choosing --

test('the screen comes before the answers, and photos can be left out', async () => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  device.cloud.override(/files\/check/, async () => {
    await held;
    return Response.json({ files: ['new', 'new'], photos: [null, null] });
  });
  await page.chooser.choose([
    page.file('P1.dng', 'one', EVENING),
    page.file('P2.dng', 'two and more', LATER),
  ]);
  await device.settle();
  assert.equal(imports.get().confirming, true);
  assert.deepEqual([chosen().filesDone, chosen().files], [0, 2]);
  answer();
  await device.settle();
  assert.equal(chosen().filesDone, 2);
  const [newest, oldest] = chosen().photos;
  assert.ok(newest && oldest);
  assert.equal(newest.files[0]?.name, 'P2.dng');
  assert.equal(bytesNeeded([newest, oldest]) - bytesNeeded([oldest]), 2_000_000 + 12);
  page.chooser.take([oldest]);
  page.copier.add([oldest]);
  await device.settle();
  assert.deepEqual(names(), ['P1.dng']);
});

test('all files are there at once, and what is known about them comes later', async () => {
  page.isLooking = false;
  await page.chooser.choose([
    page.file('P1.JPG', 'photo', EVENING),
    page.file('P1.ORF', 'raw', EVENING),
    page.file('P2.JPG', 'other', LATER),
  ]);
  await device.settle();
  assert.equal(chosen().filesDone, 0);
  assert.deepEqual(
    chosen()
      .photos.map(({ files }) => files.length)
      .toSorted((a, b) => a - b),
    [1, 2],
  );
  page.look();
  await device.settle();
  assert.equal(chosen().filesDone, 3);
  assert.deepEqual(
    chosen().photos.map(({ files }) => files.map(({ name }) => name).join()),
    ['P2.JPG', 'P1.JPG,P1.ORF'],
  );
});

test('photos can be chosen before the page knows what waits on this device', async () => {
  let start = () => {};
  const started = new Promise<void>((resolve) => (start = resolve));
  Object.defineProperty(page, 'problem', { get: () => started.then(() => null) });
  const choosing = page.chooser.choose([page.file('P1.JPG', 'photo', EVENING)]);
  await device.settle();
  assert.equal(choice.get().value, null);
  start();
  await choosing;
  await device.settle();
  assert.equal(chosen().problem, null);
  assert.equal(chosen().photos.length, 1);
});

test('pressing twice imports once and stays on the page', async () => {
  const file = page.file('P1.dng', 'raw', EVENING);
  await page.chooser.choose([file]);
  page.chooser.cancel();
  page.chooser.cancel();
  await device.settle();
  assert.equal(imports.get().confirming, false);
  await page.chooser.choose([file]);
  await device.settle();
  const { photos } = chosen();
  assert.deepEqual([page.chooser.take(photos), page.chooser.take(photos)], [true, false]);
  await device.settle();
  assert.equal(page.left, 0);
});

test('files that are chosen while the screen closes are not lost', async () => {
  await page.chooser.choose([page.file('P1.JPG', 'one', EVENING)]);
  page.chooser.cancel();
  await page.chooser.choose([page.file('P2.JPG', 'two', EVENING)]);
  await device.settle();
  assert.equal(chosen().photos[0]?.files[0]?.name, 'P2.JPG');
  assert.equal(imports.get().confirming, true);
});

test('a card with thousands of photos needs few requests', async () => {
  const files = Array.from({ length: 3000 }, (_, i) =>
    page.file(`DCIM/P${i}.JPG`, 'x', EVENING + i * 1000),
  );
  await page.chooser.choose(files);
  await device.settle();
  assert.deepEqual([chosen().filesDone, chosen().photos.length], [3000, 3000]);
  assert.equal(device.cloud.count(/files\/check/), 3);
});

test('only what is safe in the library counts as known', async () => {
  const add = (name: string, content: string, capturedAt: number, isStored: boolean) => {
    const file = device.add(name, content, { capturedAt });
    device.cloud.announce({ ...file, photoId: name });
    (device.cloud.files.get(file.hash) ?? assert.fail()).stored = isStored;
    device.change({ remove: [file.id] });
  };
  add('P1.JPG', 'safe', EVENING, true);
  // On another device, which may be lost.
  add('P2.JPG', 'waits', LATER, false);
  await page.chooser.choose([
    page.file('P1.JPG', 'safe', EVENING),
    page.file('P1.ORF', 'raw', EVENING),
    page.file('P2.JPG', 'waits', LATER),
    page.file('P3.JPG', 'new', LATER + MINUTE),
    // Without a capture time, the quick look never knows it.
    page.file('scan.tif', 'safe', null),
  ]);
  await device.settle();
  const known = chosen().photos.flatMap(({ files }) => files.filter((file) => file.known));
  assert.deepEqual(
    known.map(({ name }) => name),
    ['P1.JPG'],
  );
  assert.deepEqual(
    chosen()
      .photos.flatMap(filesToImport)
      .map(({ name }) => name)
      .toSorted(),
    ['P1.ORF', 'P2.JPG', 'P3.JPG', 'scan.tif'],
  );
});

test('without an answer from the library, all photos look new', async () => {
  device.cloud.isOnline = false;
  await page.chooser.choose([page.file('P1.JPG', 'photo', EVENING)]);
  await device.settle();
  assert.deepEqual([chosen().checkFailed, chosen().photos.length], ['OFFLINE', 1]);
});

test('without the program that reads files, nothing is imported with a wrong time', async () => {
  page.canLoad = false;
  await page.chooser.choose([page.file('P1.JPG', 'photo', EVENING)]);
  await device.settle();
  assert.equal(chosen().problem, 'PROGRAM_NOT_LOADED');
});

test('what still has to be copied counts when it asks for space', async () => {
  page.held.add('P1.dng');
  await importAll(page.file('P1.dng', 'x'.repeat(3e6), EVENING));
  assert.equal(imports.get().copying?.running, true);
  page.freeBytes = 5e6;
  await page.chooser.choose([page.file('large.dng', 'x'.repeat(4e6), LATER)]);
  await device.settle();
  assert.equal(chosen().freeBytes, 2e6);
  // Someone makes room.
  page.freeBytes = 9e6;
  await page.chooser.measure();
  assert.equal(chosen().freeBytes, 6e6);
});

// -- Copying --

test('the page may only be closed when all is copied', async () => {
  page.held.add('P1.JPG');
  await importAll(page.file('P1.JPG', 'photo', EVENING));
  assert.equal(page.isHeld, true);
  assert.deepEqual(names(), []);
  page.release();
  await device.settle();
  assert.equal(page.isHeld, false);
  assert.deepEqual(page.done, [true]);
  const { photos, photosDone, bytes, bytesDone } = imports.get().copying ?? assert.fail();
  assert.deepEqual([photos, photosDone, bytes, bytesDone], [1, 1, 5, 5]);
});

test('copying does not wait forever for a program that did not load', async () => {
  const file = page.file('P1.JPG', 'photo', EVENING);
  await page.chooser.choose([file]);
  await device.settle();
  const { photos } = chosen();
  page.chooser.take(photos);
  await device.settle();
  page.canLoad = false;
  page.copier.add(photos);
  await device.settle();
  assert.deepEqual(missed(), ['P1.JPG PROGRAM_NOT_LOADED']);
  assert.deepEqual(page.done, [false]);
  assert.equal(imports.get().canRetry, true);
  page.canLoad = true;
  page.copier.retry();
  await device.settle();
  assert.deepEqual([names(), missed()], [['P1.JPG'], []]);
});

test('a file that cannot be read does not stop the others, but a full disk does', async () => {
  page.gone.add('P1.dng');
  await importAll(page.file('P1.dng', 'one', LATER), page.file('P2.dng', 'two', EVENING));
  assert.deepEqual(names(), ['P2.dng']);
  assert.deepEqual(missed(), ['P1.dng FILE_UNREADABLE']);
  page.copier.dismiss();
  page.freeBytes = 1;
  await importAll(page.file('P3.dng', 'three', LATER), page.file('P4.dng', 'four', EVENING));
  assert.deepEqual(missed(), ['P3.dng DEVICE_FULL', 'P4.dng DEVICE_FULL']);
});

test('files that were not imported are named until someone deals with them', async () => {
  const files = [page.file('P1.dng', 'one', EVENING), page.file('P2.dng', 'two', LATER)] as const;
  page.gone.add('P1.dng').add('P2.dng');
  await importAll(...files);
  assert.equal(imports.get().canRetry, true);
  // Another import does not hide them.
  await importAll(page.file('P3.JPG', 'three', LATER));
  assert.deepEqual(names(), ['P3.JPG']);
  assert.deepEqual(page.done, [false, false]);
  assert.equal(imports.get().missed.length, 2);

  // After a reload, the page has lost its access to them.
  page.close();
  imports.set(NOTHING);
  page = new Page(device);
  await page.copier.adopt();
  assert.deepEqual(missed(), ['P2.dng FILE_UNREADABLE', 'P1.dng FILE_UNREADABLE']);
  assert.equal(imports.get().canRetry, false);

  // One of them is chosen again, and the other one is given up.
  await importAll(page.file('P1.dng', 'one', EVENING));
  assert.deepEqual(missed(), ['P2.dng FILE_UNREADABLE']);
  page.copier.dismiss();
  assert.deepEqual(missed(), []);
  page.close();
  page = new Page(device);
  await page.copier.adopt();
  assert.deepEqual(missed(), []);
});

test('files that a tab was copying when it crashed are named by the next one', async () => {
  page.held.add('P1.JPG');
  await importAll(page.file('P1.JPG', 'photo', EVENING));
  const other = new Page(device);
  await other.copier.adopt();
  // The first tab is still there.
  assert.deepEqual(missed(), []);
  assert.equal(other.copier.bytesLeft, 5);
  page.crash();
  await other.copier.adopt();
  assert.deepEqual(missed(), ['P1.JPG IMPORT_INTERRUPTED']);
});

test('files that are added while others are copied are copied too', async () => {
  page.held.add('P1.JPG');
  await importAll(page.file('P1.JPG', 'one', EVENING));
  await importAll(page.file('P2.JPG', 'two', LATER));
  assert.equal(imports.get().copying?.photos, 2);
  page.release();
  await device.settle();
  assert.deepEqual(names(), ['P1.JPG', 'P2.JPG']);
  assert.deepEqual(page.done, [true]);
});

test('files that are added just after the last one was copied are copied too', async () => {
  let finish = () => {};
  const held = new Promise<void>((resolve) => (finish = resolve));
  // The lock is let go a moment after the work is done.
  page.whileCopying = async (work) => {
    const result = await work();
    await held;
    return result;
  };
  await importAll(page.file('P1.JPG', 'one', EVENING));
  assert.deepEqual(names(), ['P1.JPG']);
  await importAll(page.file('P2.JPG', 'two', LATER));
  assert.equal(page.isHeld, true);
  finish();
  await device.settle();
  assert.deepEqual(names(), ['P1.JPG', 'P2.JPG']);
  assert.equal(page.isHeld, false);
});

test('a file without a record is not on this device', async () => {
  await importAll(page.file('P1.JPG', 'photo', EVENING));
  const old = { ...device.record('P1.JPG'), failure: 'UPLOAD_CORRUPT' } as const;
  device.change({ put: [old] });
  device.queueProblem = 'DEVICE_STORAGE_FAILED';
  await importAll(page.file('P1.JPG', 'photo', EVENING), page.file('P2.JPG', 'other', LATER));
  assert.equal(page.done.at(-1), false);
  assert.deepEqual(missed().toSorted(), [
    'P1.JPG DEVICE_STORAGE_FAILED',
    'P2.JPG DEVICE_STORAGE_FAILED',
  ]);
  // The one that would have been replaced stays.
  assert.deepEqual([...device.copies.keys()], [old.id]);
});

test('the same content is not copied twice, and a damaged copy is replaced', async () => {
  await importAll(page.file('P1.JPG', 'photo', EVENING));
  const { photo } = device.record('P1.JPG');
  await importAll(page.file('copy.JPG', 'photo', EVENING));
  assert.deepEqual(names(), ['P1.JPG']);
  assert.deepEqual(
    page.copier.duplicates.map(({ name }) => name),
    ['copy.JPG'],
  );
  // The one that was here may belong to a photo that is gone by now, see below.
  const { id: next } = device.record('P1.JPG');
  assert.deepEqual([...device.copies.keys()], [next]);

  device.change({ put: [{ ...device.record('P1.JPG'), failure: 'UPLOAD_CORRUPT', refusals: 4 }] });
  await importAll(page.file('P1.JPG', 'photo', EVENING));
  const fresh = device.record('P1.JPG');
  assert.notEqual(fresh.id, next);
  assert.deepEqual([fresh.photo, fresh.failure, fresh.refusals], [photo, null, 0]);
  assert.deepEqual([...device.copies.keys()], [fresh.id]);
});

// -- Which files are one photo --

const inCloud = () =>
  [...Map.groupBy(device.cloud.files.values(), ({ photoId }) => photoId).values()].map((files) =>
    files.map(({ name }) => name).toSorted(),
  );
const nothingLeft = () => device.copies.size === 0;

test('an import before anyone has looked into the files gets the same photos', async () => {
  await device.open();
  await importAll(page.file('P1.JPG', 'photo', EVENING));
  await device.until(nothingLeft);
  page.isLooking = false;
  await importAll(
    // It is there already.
    page.file('P1.JPG', 'photo', EVENING),
    page.file('P1.ORF', 'raw', EVENING),
    page.file('P2.JPG', 'other', LATER),
    page.file('P2.ORF', 'other raw', LATER),
    // The numbers of a camera repeat, so these are two.
    page.file('P3.JPG', 'third', EVENING),
    page.file('P3.ORF', 'fourth', LATER),
  );
  await device.until(nothingLeft);
  assert.deepEqual(
    inCloud().toSorted((a, b) => a.join().localeCompare(b.join())),
    [['P1.JPG', 'P1.ORF'], ['P2.JPG', 'P2.ORF'], ['P3.JPG'], ['P3.ORF']],
  );
  assert.equal(device.record('P2.ORF').capturedAt, LATER);
  // The RAW of P3 needs a picture of its own.
  assert.notEqual(device.record('P3.JPG').photo, device.record('P3.ORF').photo);
});

test('a RAW belongs to the JPEG that still waits here, also when it is imported early', async () => {
  await importAll(page.file('P1.JPG', 'photo', EVENING));
  page.isLooking = false;
  await importAll(page.file('P1.ORF', 'raw', EVENING + 400));
  assert.equal(device.record('P1.ORF').photo, device.record('P1.JPG').photo);
});

test('a RAW that comes later joins its JPEG', async () => {
  const jpeg = page.file('P1.JPG', 'photo', EVENING);
  await device.open();
  await importAll(jpeg);
  await device.until(nothingLeft);
  await importAll(jpeg, page.file('P1.ORF', 'raw', EVENING));
  assert.deepEqual(names(), ['P1.JPG', 'P1.ORF']);
  await device.until(nothingLeft);
  assert.deepEqual(inCloud(), [['P1.JPG', 'P1.ORF']]);
  // The picture from the camera stays.
  assert.equal(device.draws, 1);
});

test('a RAW that comes later belongs to its JPEG before it is announced', async () => {
  await device.open();
  await importAll(page.file('P1.JPG', 'photo', EVENING));
  await device.until(nothingLeft);
  const [jpeg] = device.cloud.files.values();
  device.change({ remove: [...device.files.keys()] });
  device.pause(true);
  await importAll(page.file('P1.ORF', 'raw', EVENING + 400));
  await device.until(() => device.record('P1.ORF').checked);
  assert.equal(device.record('P1.ORF').joins, jpeg?.photoId);
});

for (const when of ['at once', 'after a reload', 'after a pause']) {
  test(`a RAW without a time joins the JPEG that is known already, ${when}`, async () => {
    const jpeg = page.file('P1.JPG', 'photo', EVENING);
    let tab = await device.open();
    await importAll(jpeg);
    await device.until(nothingLeft);
    if (when !== 'at once') {
      tab.close();
      // Records of finished files are removed at the start.
      device.change({ remove: [...device.files.keys()] });
      device.pause(when === 'after a pause');
      tab = await device.open();
    }
    await importAll(jpeg, page.file('P1.ORF', 'raw', null));
    if (when === 'after a pause') {
      await device.until(() => device.copies.size === 1);
      device.pause(false);
    }
    await device.until(nothingLeft);
    assert.deepEqual(inCloud(), [['P1.JPG', 'P1.ORF']]);
  });
}

test('without capture times, files of different folders stay apart', async () => {
  await device.open();
  await importAll(
    page.file('A/P1.JPG', 'one', null),
    page.file('A/P1.ORF', 'raw one', null),
    page.file('B/P1.JPG', 'two', null),
    page.file('B/P1.ORF', 'raw two', null),
  );
  await device.until(nothingLeft);
  assert.deepEqual(inCloud(), [
    ['P1.JPG', 'P1.ORF'],
    ['P1.JPG', 'P1.ORF'],
  ]);
});

test('photos that can be downloaded again count as room, and go when it is needed', async () => {
  const measure = async (wanted: number) => Math.min(wanted, 30);
  assert.equal(await measureWithClearable(measure, async () => 50, 100), 80);
  assert.equal(await measureWithClearable(measure, async () => 90, 100), 100);
  // Nobody has to ask when there is room, or when nobody knows.
  const never = () => assert.fail('it has asked');
  assert.equal(await measureWithClearable(measure, never, 20), 20);
  assert.equal(await measureWithClearable(async () => null, never, 20), null);

  page.freeBytes = 0;
  page.clearableBytes = 1000;
  await page.chooser.choose([new File(['a'], 'P1.dng')]);
  await device.settle();
  // Only looking at it removes nothing.
  assert.equal(page.clearableBytes, 1000);
  const { photos } = chosen();
  page.chooser.take(photos);
  page.copier.add(photos);
  await device.settle();
  assert.deepEqual(names(), ['P1.dng']);
  assert.equal(page.clearableBytes, 0);
});

// -- Diagnostic records --

test('an import says how much arrived, and why the rest did not', async () => {
  page.gone.add('P2.JPG');
  await importAll(page.file('P1.JPG', 'one', EVENING), page.file('P2.JPG', 'two and more', LATER));
  const [start, end, ...others] = device.records.filter(
    (record) => 'work' in record && record.work === 'import',
  );
  assert.ok(start?.is === 'start' && end?.is === 'end');
  assert.deepEqual(others, []);
  assert.deepEqual([start.files, start.photos, start.bytes], [2, 2, 15]);
  assert.deepEqual([end.result, end.code], ['failed', 'FILE_UNREADABLE']);
  assert.deepEqual([end.files, end.photos, end.bytes, end.missed], [1, 1, 3, 1]);
  assert.doesNotMatch(JSON.stringify(device.records), /JPG/);
});

const choices = () =>
  device.records.flatMap((record) =>
    record.is === 'end' && record.work === 'choose' ? [record] : [],
  );
const results = () => choices().map(({ result, code }) => [result, code]);

test('a choice says how long looking at all files took, and whether it was finished', async () => {
  const file = page.file('P1.JPG', 'photo', EVENING);
  page.isLooking = false;
  await page.chooser.choose([file]);
  await device.settle();
  assert.deepEqual(results(), []);
  await device.pass(3000);
  page.look();
  await device.settle();
  page.chooser.cancel();
  await device.settle();
  assert.deepEqual(results(), [['done', undefined]]);
  assert.deepEqual([choices()[0]?.slowest, choices()[0]?.slowestMs], ['files', 3000]);

  // The import does not wait.
  page.isLooking = false;
  await importAll(file);
  assert.deepEqual(results().at(-1), ['cancelled', undefined]);
  assert.doesNotMatch(JSON.stringify(device.records), /JPG/);
});

test('a choice says at its end what went wrong', async () => {
  page.goneEarly.add('P1.JPG');
  await page.chooser.choose([page.file('P1.JPG', 'photo', EVENING)]);
  await device.settle();
  device.cloud.isOnline = false;
  await page.chooser.choose([page.file('P2.JPG', 'photo', EVENING)]);
  await device.settle();
  assert.deepEqual(results(), [
    ['failed', 'FILE_UNREADABLE'],
    ['failed', 'OFFLINE'],
  ]);
  assert.deepEqual([choices()[1]?.step, choices()[1]?.files], ['files', 1]);
});

test('a choice while the screen closes is not recorded as cancelled', async () => {
  page.isLooking = false;
  await page.chooser.choose([page.file('P1.JPG', 'one', EVENING)]);
  await device.settle();
  page.chooser.cancel();
  page.isLooking = true;
  await page.chooser.choose([page.file('P2.JPG', 'two', EVENING)]);
  await device.settle();
  assert.deepEqual(results(), [
    ['cancelled', undefined],
    ['done', undefined],
  ]);
});

// -- The trash --

/** The library has this file, and its photo is in the trash. */
function deleted(name: string, content: string, capturedAt: number): void {
  const file = device.add(name, content, { capturedAt });
  device.cloud.announce({ ...file, photoId: `photo of ${name}` });
  (device.cloud.files.get(file.hash) ?? assert.fail()).stored = true;
  device.cloud.trashed.add(`photo of ${name}`);
  device.change({ remove: [file.id] });
  device.copies.clear();
}

test('a photo of the trash is shown as that, and comes back when someone takes it', async () => {
  deleted('P1.dng', 'raw 1', EVENING);
  deleted('P2.dng', 'raw 2', LATER);
  await page.chooser.choose([
    page.file('P1.dng', 'raw 1', EVENING),
    // Another file of a photo there.
    page.file('P2.JPG', 'jpeg 2', LATER),
    page.file('P3.JPG', 'new', LATER + MINUTE),
  ]);
  await device.settle();
  const { photos } = chosen();
  assert.deepEqual(
    photos.map((photo) => [photo.files[0]?.name, placeOf(photo)]),
    [
      ['P3.JPG', 'new'],
      ['P2.JPG', 'trash'],
      ['P1.dng', 'trash'],
    ],
  );
  page.chooser.take(photos);
  page.copier.add(photos);
  await device.settle();
  await device.open();
  await device.until(() => device.copies.size === 0);
  await device.settle();
  assert.equal(device.cloud.trashed.size, 0);
  assert.deepEqual([...device.cloud.photos.keys()].slice(0, 2), [
    'photo of P1.dng',
    'photo of P2.dng',
  ]);
  assert.equal(device.cloud.photos.size, 3);
});

test('someone who takes it after this device has met it here before gets it as well', async () => {
  deleted('P1.dng', 'raw 1', EVENING);
  // Under another name, nobody could know.
  await importAll(page.file('scan.dng', 'raw 1', null));
  await device.open();
  await device.until(() => device.record('scan.dng').photoId !== null);
  assert.equal(device.cloud.trashed.size, 1);
  await importAll(page.file('P1.dng', 'raw 1', EVENING));
  await device.until(() => device.cloud.trashed.size === 0);
  assert.equal(device.files.size, 1);
});

/** Someone has deleted the photo for good on another device. This one has not heard of it. */
const eraseElsewhere = (name: string) =>
  device.cloud.erase(device.record(name).photoId ?? assert.fail());

test('a file that someone chooses again is kept when its photo is gone by now', async () => {
  const states = {
    waiting: {},
    damaged: { failure: 'UPLOAD_CORRUPT', refusals: 4 },
    stored: { stored: true },
    'without pictures': { stored: true, failure: 'STORAGE_FAILED', imagesToSend: ['preview'] },
  } as const;
  for (const [state, change] of Object.entries(states)) {
    device = new Device();
    page = new Page(device);
    const file = () => page.file('P1.JPG', 'photo', EVENING);
    const stop = device.cloud.override(/PUT \/api\/files/, () => refusal('CLOUD_UNAVAILABLE', 503));
    await importAll(file());
    let tab = await device.open();
    await device.until(() => device.record('P1.JPG').photoId !== null);
    await device.settle();
    tab.close();
    const record = { ...device.record('P1.JPG'), ...change, imagesToSend: [] };
    device.change({ put: [{ ...record, ...change } as typeof record] });
    if (record.stored) device.copies.clear();
    eraseElsewhere('P1.JPG');
    await importAll(file());
    assert.equal(device.copies.size, 1, state);
    stop();
    tab = await device.open();
    await device.until(nothingLeft);
    await device.settle();
    assert.deepEqual(device.cloud.stored, ['P1.JPG'], state);
    assert.deepEqual(names(), ['P1.JPG'], state);
    assert.deepEqual(device.summary(tab).failed, [], state);
  }
});

test('nor does what is already on its way take it along', async () => {
  const file = () => page.file('P1.JPG', 'photo', EVENING);
  const answers: (() => void)[] = [];
  device.cloud.override(
    /PUT \/api\/files/,
    () => new Promise((resolve) => answers.push(() => resolve(refusal('PHOTO_ERASED', 410)))),
    1,
  );
  await importAll(file());
  await device.open();
  await device.until(() => answers.length > 0);
  eraseElsewhere('P1.JPG');
  await importAll(file());
  for (const answer of answers) answer();
  await device.until(nothingLeft);
  assert.deepEqual(device.cloud.stored, ['P1.JPG']);
});

test('nor another file of the old photo, or one whose answer got lost', async () => {
  const jpeg = () => page.file('P1.JPG', 'photo', EVENING);
  const raw = () => page.file('P1.dng', 'raw', EVENING);
  for (const isLost of [false, true]) {
    device = new Device();
    page = new Page(device);
    await importAll(jpeg(), raw());
    const old = device.record('P1.JPG');
    const photoId = isLost ? null : old.id;
    for (const name of ['P1.JPG', 'P1.dng']) {
      const record = device.record(name);
      device.cloud.announce({ ...record, photoId: old.id });
      device.change({ put: [{ ...record, photoId, checked: true, needsImages: false }] });
    }
    device.cloud.erase(old.id);
    // Only the JPEG, and its RAW from before is still here.
    await importAll(jpeg());
    await device.open();
    await device.until(isStored('P1.JPG'));
    await device.pass(MINUTE);
    if (!isLost) assert.deepEqual(names(), ['P1.JPG']);
    assert.equal(device.copies.size, 0);
  }
});
const isStored = (name: string) => () => device.cloud.stored.includes(name);

test('a RAW that is chosen while its JPEG waits here is not lost with it', async () => {
  await importAll(page.file('P1.JPG', 'photo', EVENING));
  const stop = device.cloud.override(/PUT \/api\/files/, () => refusal('CLOUD_UNAVAILABLE', 503));
  await device.open();
  await device.until(() => device.record('P1.JPG').photoId !== null);
  eraseElsewhere('P1.JPG');
  await importAll(page.file('P1.ORF', 'raw', EVENING));
  assert.equal(device.record('P1.ORF').photo, device.record('P1.JPG').photo);
  stop();
  await device.until(nothingLeft);
  assert.deepEqual([device.cloud.stored, names()], [['P1.ORF'], ['P1.ORF']]);
});

test('without being chosen again, a photo that is gone leaves this device', async () => {
  await importAll(page.file('P1.JPG', 'photo', EVENING));
  const stop = device.cloud.override(/PUT \/api\/files/, () => refusal('CLOUD_UNAVAILABLE', 503));
  await device.open();
  await device.until(() => device.record('P1.JPG').photoId !== null);
  eraseElsewhere('P1.JPG');
  stop();
  await device.until(nothingLeft);
  assert.deepEqual([device.cloud.stored, names()], [[], []]);
});

test('a photo of the trash comes back although its file has failed here before', async () => {
  const file = () => page.file('P1.JPG', 'photo', EVENING);
  await importAll(file());
  const tab = await device.open();
  await device.until(nothingLeft);
  await device.settle();
  const { photoId } = device.record('P1.JPG');
  // Only its pictures did not arrive.
  device.change({ put: [{ ...device.record('P1.JPG'), failure: 'STORAGE_FAILED' }] });
  device.cloud.trashed.add(photoId ?? assert.fail());
  await importAll(file());
  await device.until(() => device.cloud.trashed.size === 0);
  await device.until(nothingLeft);
  assert.deepEqual([device.cloud.photos.size, device.record('P1.JPG').photoId], [1, photoId]);
  assert.deepEqual(device.summary(tab).withoutImages, []);
});

test('a file that is still being copied does not give its photo back a second time', async () => {
  deleted('P1.JPG', 'photo', EVENING);
  await device.open();
  page.held.add('P1.dng');
  await importAll(page.file('P1.JPG', 'photo', EVENING), page.file('P1.dng', 'raw', EVENING));
  await device.until(() => device.cloud.trashed.size === 0);
  await device.settle();
  device.cloud.trashed.add('photo of P1.JPG');
  page.release();
  await device.until(isStored('P1.dng'));
  assert.deepEqual([...device.cloud.trashed], ['photo of P1.JPG']);
  assert.equal(device.cloud.photos.size, 1);
});

test('an older cloud that says nothing about a trash is no problem', async () => {
  device.cloud.override(/files\/check/, () => Response.json({ files: ['stored'], photos: [null] }));
  await page.chooser.choose([page.file('P1.JPG', 'photo', EVENING)]);
  await device.settle();
  assert.deepEqual(chosen().photos.map(placeOf), ['library']);
});
