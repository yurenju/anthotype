// What the uploader does when something goes wrong. The network, the files and
// the time are made up, see testing/device.ts.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import type { AddFiles } from '../../../shared/library.ts';
import { failed } from '../../../shared/result.ts';
import { cloud as login } from '../cloud/api.ts';
import { refusal, sha256 } from './testing/cloud.ts';
import { Device, drawn, EVENING, HOUR, MINUTE } from './testing/device.ts';

const MB = 1024 * 1024;
/** Three parts. */
const large = () => new Uint8Array(20 * MB).fill(7);
const cannot = (code: ErrorCode) => async () =>
  failed(new AppError({ code, stage: 'test', message: '' }));

let device: Device;
beforeEach((t) => {
  device = new Device();
  // It reports everything that goes wrong, which is all that happens here.
  if ('mock' in t) t.mock.method(console, 'warn', () => {});
});

const isStored = (name: string) => () => device.cloud.stored.includes(name);
const nothingLeft = () => device.copies.size === 0;

test('a photo arrives with its pictures, and only then leaves the device', async () => {
  device.add('P1.JPG', 'photo');
  let copiesAtUpload = 0;
  const { cloud } = device;
  cloud.override(
    /PUT \/api\/files/,
    () => {
      copiesAtUpload = device.copies.size;
      return refusal('DATABASE_BUSY', 503);
    },
    1,
  );
  await device.open();
  await device.until(nothingLeft);
  assert.equal(copiesAtUpload, 1);
  assert.deepEqual(cloud.stored, ['P1.JPG']);
  await device.settle();
  const photo = cloud.photoOf('P1.JPG');
  assert.equal(await photo?.thumbnail?.text(), 'thumbnail');
  assert.equal(await photo?.preview?.text(), 'preview');
  // Other devices see something before the original has arrived.
  const order = cloud.requests.map(
    (request) => /thumbnail|preview|files\/\w{64}/.exec(request)?.[0],
  );
  assert.ok(order.indexOf('thumbnail') < order.findIndex((name) => name?.startsWith('files/')));
});

test('at most three files are sent at the same time', async () => {
  for (let i = 0; i < 8; i++)
    device.add(`P${i}.JPG`, `photo ${i}`, { capturedAt: EVENING + i * MINUTE });
  device.cloud.override(/PUT \/api\/files/, () => new Promise(() => {}));
  await device.open();
  await device.pass(MINUTE);
  assert.equal(device.cloud.count(/PUT \/api\/files/), 3);
});

test('one bad file does not stop the others, and can be tried again', async () => {
  const bad = device.add('P1.JPG', 'bad');
  device.add('P2.JPG', 'good', { capturedAt: EVENING + MINUTE });
  device.add('P3.dng', 'raw', { capturedAt: EVENING + MINUTE });
  const repair = device.cloud.override(new RegExp(`PUT /api/files/${bad.hash}`), () =>
    refusal('UPLOAD_CORRUPT', 422),
  );
  const tab = await device.open();
  await device.until(() => device.record('P1.JPG').failure !== null);
  assert.deepEqual(device.cloud.stored, ['P2.JPG', 'P3.dng']);
  // Only this one is still needed here.
  assert.deepEqual([...device.copies.keys()], [bad.id]);
  const { busy, failed, photosDone } = device.summary(tab);
  assert.deepEqual(failed, [{ name: 'P1.JPG', code: 'UPLOAD_CORRUPT' }]);
  assert.deepEqual([busy, photosDone], [false, 2]);
  assert.equal(device.cloud.count(/PUT \/api\/files/), 4 + 2);
  repair();
  await tab.uploader.retry();
  await device.until(nothingLeft);
  assert.equal(device.record('P1.JPG').failure, null);
  assert.equal(device.cloud.stored.length, 3);
});

test('pictures that the cloud does not take never stop the original', async () => {
  device.add('P1.JPG', 'photo');
  const repair = device.cloud.override(/PUT \/api\/photos/, () => refusal('STORAGE_FAILED', 500));
  const tab = await device.open();
  await device.until(() => device.record('P1.JPG').failure !== null);
  assert.deepEqual(device.cloud.stored, ['P1.JPG']);
  assert.equal(device.copies.size, 0);
  const { failed, withoutImages, busy } = device.summary(tab);
  assert.deepEqual([failed, busy], [[], false]);
  assert.deepEqual(withoutImages, [{ name: 'P1.JPG', code: 'STORAGE_FAILED' }]);
  repair();
  await tab.uploader.retry();
  await device.until(() => device.cloud.photoOf('P1.JPG')?.preview !== null);
  await device.settle();
  assert.deepEqual(device.summary(tab).withoutImages, []);
});

test('pictures that cannot be read never stop the original', async () => {
  device.digest = () => Promise.reject(new DOMException('', 'NotReadableError'));
  device.add('P1.JPG', 'photo');
  const tab = await device.open();
  await device.until(nothingLeft);
  await device.pass(HOUR);
  assert.deepEqual(device.cloud.stored, ['P1.JPG']);
  const { busy, withoutImages } = device.summary(tab);
  assert.deepEqual([busy, withoutImages], [false, []]);
  assert.equal(device.cloud.photoOf('P1.JPG')?.thumbnail, null);
});

test('pictures that the cloud will never take are not sent again', async () => {
  device.add('P1.JPG', 'photo');
  device.cloud.override(/PUT \/api\/photos/, () => refusal('REQUEST_INVALID', 400));
  const tab = await device.open();
  await device.until(nothingLeft);
  await device.pass(HOUR);
  assert.equal(device.cloud.count(/PUT \/api\/photos/), 2);
  const { busy, withoutImages } = device.summary(tab);
  assert.deepEqual([busy, withoutImages], [false, []]);
});

test('the pictures of the JPEG replace those of its RAW', async () => {
  device.draw = async ({ kind }) => drawn({ preview: new Blob([kind], { type: 'image/webp' }) });
  const previewOf = () => device.cloud.photoOf('P1.dng')?.preview?.text();
  device.add('P1.dng', 'raw');
  const tab = await device.open();
  await device.until(nothingLeft);
  await device.settle();
  assert.equal(await previewOf(), 'raw');
  device.add('P1.JPG', 'photo');
  tab.uploader.tick();
  await device.until(nothingLeft);
  await device.settle();
  assert.equal(await previewOf(), 'jpeg');
  assert.equal(device.cloud.photos.size, 1);
});

test('a file whose announcement is refused does not take the others with it', async () => {
  // Without pictures to make, both are announced at once.
  const strange = device.add('P1.JPG', 'strange', { needsImages: false });
  device.add('P2.JPG', 'good', { needsImages: false, capturedAt: EVENING + MINUTE });
  const { cloud } = device;
  cloud.override(/^POST \/api\/files$/, ({ body }) => {
    const { files } = JSON.parse(body as string) as AddFiles;
    return files.some(({ hash }) => hash === strange.hash)
      ? refusal('REQUEST_INVALID', 400)
      : Response.json({ files: files.map((file) => cloud.announce(file)) });
  });
  const tab = await device.open();
  await device.until(isStored('P2.JPG'));
  await device.until(() => device.record('P1.JPG').failure !== null);
  assert.equal(device.record('P2.JPG').failure, null);
  assert.deepEqual(device.summary(tab).failed, [{ name: 'P1.JPG', code: 'REQUEST_INVALID' }]);
});

test('a large file goes on after a reload with the parts that are missing', async () => {
  const content = large();
  device.add('P1.dng', content);
  const release = device.cloud.override(/parts\/2$/, () => new Promise(() => {}));
  const tab = await device.open();
  await device.until(() => device.cloud.count(/parts\/2$/) === 1);
  assert.equal(device.summary(tab).bytesDone, 8 * MB);
  tab.close();
  release();
  await device.open();
  await device.until(nothingLeft);
  assert.equal(device.cloud.count(/parts\/1$/), 1);
  assert.equal(device.cloud.count(/parts\/3$/), 1);
  assert.equal(device.cloud.files.get(sha256(content))?.stored, true);
});

test('a large file that the cloud keeps refusing is given up, also after a reload', async () => {
  device.add('P1.dng', large());
  const { cloud } = device;
  cloud.override(/complete$/, () => refusal('UPLOAD_CORRUPT', 422));
  const refused = () => cloud.count(/complete$/);
  const first = await device.open();
  await device.until(() => device.record('P1.dng').failure !== null);
  assert.equal(refused(), 4);
  first.close();
  const second = await device.open();
  await device.pass(HOUR);
  assert.equal(refused(), 4);
  assert.equal(device.record('P1.dng').failure, 'UPLOAD_CORRUPT');
  // Someone who asks for it gets one more try, not four.
  await second.uploader.retry();
  await device.pass(HOUR);
  assert.equal(refused(), 5);
  assert.equal(device.record('P1.dng').failure, 'UPLOAD_CORRUPT');
  assert.equal(device.copies.size, 1);
});

test('when the login expires, the upload waits for a new one and goes on', async () => {
  device.add('P1.dng', large());
  const { cloud } = device;
  // The session ends in the middle.
  cloud.override(
    /parts\/2$/,
    () => {
      cloud.isLoggedIn = false;
      return refusal('LOGIN_REQUIRED', 401);
    },
    1,
  );
  const tab = await device.open();
  await device.pass(HOUR);
  // It asks over the page, and does not count this against the file.
  assert.equal(login.get().expired, true);
  assert.equal(device.record('P1.dng').failure, null);
  assert.equal(cloud.count(/parts/), 2);
  assert.equal(device.copies.size, 1);
  cloud.isLoggedIn = true;
  login.set({ expired: false });
  await device.until(nothingLeft);
  assert.deepEqual(cloud.stored, ['P1.dng']);
  assert.equal(cloud.count(/parts\/1$/), 1);
  assert.equal(tab.uploader.trouble, null);
});

test('at the daily limit, files stay and the cloud is not asked all the time', async () => {
  for (let i = 0; i < 5; i++) device.add(`P${i}.JPG`, `photo ${i}`, { capturedAt: EVENING + i });
  const { cloud } = device;
  // What Cloudflare itself answers then is a page.
  const end = cloud.override(
    /^POST \/api\/files$/,
    () => new Response('error code: 1027', { status: 429 }),
  );
  const asked = () => cloud.count(/^POST \/api\/files$/);
  const tab = await device.open();
  await device.until(() => tab.uploader.trouble !== null);
  assert.equal(tab.uploader.trouble, 'CLOUD_UNAVAILABLE');
  await device.pass(HOUR);
  const before = asked();
  assert.ok(before < 20, `${before} in the first hour`);
  // Half an hour is the longest pause.
  await device.pass(2 * HOUR);
  assert.ok(asked() - before <= 5, `${asked() - before} in the next two hours`);
  assert.deepEqual(device.summary(tab).failed, []);
  assert.equal(device.copies.size, 5);
  end();
  await device.pass(HOUR);
  assert.equal(cloud.stored.length, 5);
  assert.equal(device.copies.size, 0);
});

test('without a network, everything waits, and goes on as soon as it is back', async () => {
  device.add('P1.dng', large());
  device.add('P2.JPG', 'photo', { capturedAt: EVENING + MINUTE });
  device.cloud.isOnline = false;
  const tab = await device.open();
  await device.pass(3 * HOUR);
  assert.equal(tab.uploader.trouble, 'OFFLINE');
  assert.deepEqual(device.summary(tab).failed, []);
  assert.equal(device.copies.size, 2);
  const back = device.clock.now();
  await device.goOnline();
  await device.until(nothingLeft);
  assert.equal(device.clock.now(), back);
  assert.equal(device.cloud.stored.length, 2);
});

test('uploads can be paused, also over a reload', async () => {
  device.add('P1.dng', large());
  const { cloud } = device;
  const release = cloud.override(/parts\/2$/, () => new Promise(() => {}));
  const first = await device.open();
  await device.until(() => cloud.count(/parts\/2$/) === 1);
  device.pause(true);
  release();
  const sent = cloud.count(/uploads/);
  await device.pass(HOUR);
  first.close();
  await device.open();
  await device.pass(HOUR);
  assert.equal(cloud.count(/uploads/), sent);
  assert.equal(device.record('P1.dng').failure, null);
  device.pause(false);
  await device.until(nothingLeft);
  assert.equal(cloud.count(/parts\/1$/), 1);
});

/** The library has this content, and the device chooses it once more. */
function addKnown() {
  const file = device.add('copy of P1.JPG', 'known');
  device.cloud.announce({ ...file, name: 'P1.JPG', photoId: 'known photo' });
  (device.cloud.files.get(file.hash) ?? assert.fail()).stored = true;
}

test('what the library has already leaves the device soon, also during a pause', async () => {
  addKnown();
  device.add('P2.JPG', 'new', { capturedAt: EVENING + MINUTE });
  device.pause(true);
  const tab = await device.open();
  await device.until(() => device.copies.size === 1);
  await device.pass(MINUTE);
  assert.deepEqual(device.summary(tab).duplicates, ['copy of P1.JPG']);
  assert.equal(device.record('copy of P1.JPG').photoId, 'known photo');
  // The new one still waits.
  assert.equal(device.record('P2.JPG').stored, false);
  assert.equal(device.record('P2.JPG').photoId, null);
  assert.equal(device.cloud.count(/PUT/), 0);
});

test('without a network, that happens as soon as it is back', async () => {
  addKnown();
  device.cloud.isOnline = false;
  device.pause(true);
  const tab = await device.open();
  await device.pass(HOUR);
  assert.equal(device.copies.size, 1);
  assert.deepEqual(device.summary(tab).duplicates, []);
  assert.equal(device.summary(tab).busy, true);
  device.cloud.isOnline = true;
  tab.uploader.wake();
  await device.settle();
  assert.equal(device.copies.size, 0);
  assert.equal(device.summary(tab).busy, false);
});

test('without the decoder, the original is backed up and its pictures come later', async () => {
  for (const code of ['PROGRAM_NOT_LOADED', 'DECODER_NOT_LOADED'] as const) {
    device = new Device();
    device.add('P1.dng', 'raw');
    device.draw = cannot(code);
    const tab = await device.open();
    await device.until(isStored('P1.dng'));
    await device.pass(HOUR);
    assert.equal(device.summary(tab).imagesLater, 1);
    assert.deepEqual(device.summary(tab).withoutImages, []);
    // They can only be made from it.
    assert.equal(device.copies.size, 1);
    tab.close();
    device.draw = async () => drawn();
    const next = await device.open();
    await device.until(nothingLeft);
    await device.settle();
    assert.equal(await device.cloud.photoOf('P1.dng')?.preview?.text(), 'preview');
    assert.equal(device.summary(next).imagesLater, 0);
  }
});

test('a format without its decoder does not hold up the others', async () => {
  device.add('A.HEIC', 'heic', { kind: 'other' });
  device.add('B.JPG', 'jpeg');
  device.draw = async ({ kind }) => (kind === 'other' ? cannot('DECODER_NOT_LOADED')() : drawn());
  const tab = await device.open();
  await device.until(isStored('A.HEIC'));
  await device.settle();
  assert.equal(await device.cloud.photoOf('B.JPG')?.preview?.text(), 'preview');
  // The page still says that something comes later.
  assert.equal(device.summary(tab).imagesLater, 1);
  assert.equal(device.copies.size, 1);
  // It is tried again by itself.
  device.draw = async () => drawn();
  await device.pass(MINUTE);
  assert.equal(await device.cloud.photoOf('A.HEIC')?.preview?.text(), 'preview');
  assert.equal(device.summary(tab).imagesLater, 0);
});

test('closing the page while a picture is made does not count against the file', async () => {
  device.add('P1.dng', 'raw');
  device.draw = () => new Promise(() => {});
  for (let time = 1; time <= 4; time++) {
    const tab = await device.open();
    await device.settle();
    assert.equal(device.draws, time);
    tab.close();
  }
  device.draw = async () => drawn();
  await device.open();
  await device.until(nothingLeft);
  await device.settle();
  assert.equal(await device.cloud.photoOf('P1.dng')?.preview?.text(), 'preview');
});

test('a file that crashes the page is drawn twice and then backed up without pictures', async () => {
  device.add('P1.dng', 'raw');
  device.draw = () => new Promise(() => {});
  for (let time = 1; time <= 2; time++) {
    const tab = await device.open();
    await device.settle();
    tab.crash();
  }
  await device.open();
  await device.until(nothingLeft);
  assert.equal(device.draws, 2);
  assert.deepEqual(device.cloud.stored, ['P1.dng']);
});

test('a copy that is lost is a failure, and not for the others', async () => {
  const lost = device.add('P1.JPG', 'photo');
  device.add('P2.JPG', 'other', { capturedAt: EVENING + MINUTE });
  device.copies.delete(lost.id);
  const tab = await device.open();
  await device.until(isStored('P2.JPG'));
  await device.settle();
  assert.deepEqual(device.summary(tab).failed, [{ name: 'P1.JPG', code: 'DEVICE_FILE_MISSING' }]);
});

test('a copy that cannot be read is not taken for a missing network', async () => {
  const { id } = device.add('P1.JPG', 'photo');
  // What browsers do then: the request fails like without a network.
  const copy = device.copies.get(id) ?? assert.fail();
  const unreadable = { arrayBuffer: () => Promise.reject(new DOMException('', 'NotFoundError')) };
  Object.assign(copy, { slice: () => unreadable });
  device.cloud.override(/PUT \/api\/files/, () => {
    throw new TypeError('Failed to fetch');
  });
  const tab = await device.open();
  await device.until(() => device.record('P1.JPG').failure !== null);
  const { failed, trouble } = device.summary(tab);
  assert.deepEqual(failed, [{ name: 'P1.JPG', code: 'DEVICE_FILE_MISSING' }]);
  assert.equal(trouble, null);
});

test('a lost copy does not matter when another device has sent the file', async () => {
  const lost = device.add('P1.JPG', 'photo');
  device.copies.delete(lost.id);
  const tab = await device.open();
  await device.until(() => device.record('P1.JPG').failure !== null);
  (device.cloud.files.get(lost.hash) ?? assert.fail()).stored = true;
  await tab.uploader.retry();
  await device.settle();
  const { failed, photosDone, busy } = device.summary(tab);
  assert.deepEqual([failed, photosDone, busy], [[], 1, false]);
});

test('a photo that is imported again after its copy was lost has its preview', async () => {
  const lost = device.add('P1.JPG', 'photo');
  device.copies.delete(lost.id);
  const tab = await device.open();
  await device.until(() => device.record('P1.JPG').failure !== null);
  const { photoId, importId, photo } = device.record('P1.JPG');
  // What the copier does then: a new record for the same photo.
  device.files.delete(lost.id);
  device.add('P1.JPG', 'photo', { photoId, importId, photo });
  tab.uploader.tick();
  await device.until(nothingLeft);
  await device.settle();
  assert.deepEqual(device.cloud.stored, ['P1.JPG']);
  assert.equal(await device.cloud.photoOf('P1.JPG')?.preview?.text(), 'preview');
});

test('a RAW that was announced before anyone could try it is corrected', async () => {
  const { hash } = device.add('P1.raf', 'raw');
  device.draw = cannot('PROGRAM_NOT_LOADED');
  const tab = await device.open();
  await device.until(isStored('P1.raf'));
  assert.equal(device.cloud.files.get(hash)?.displayable, true);
  device.draw = cannot('RAW_SENSOR_UNSUPPORTED');
  tab.uploader.wake();
  await device.until(nothingLeft);
  await device.settle();
  assert.equal(device.cloud.files.get(hash)?.displayable, false);
  // The list has to be loaded again to see it.
  assert.equal(tab.uploader.hasNews, true);
  // It was not a duplicate, only announced twice.
  assert.deepEqual(device.summary(tab).duplicates, []);
  assert.equal(device.cloud.photos.size, 1);
});

test('a photo with a strange shape is backed up without a thumbnail', async () => {
  device.add('line.JPG', 'photo');
  device.draw = async () => drawn({ width: 3000, height: 1 });
  const tab = await device.open();
  await device.until(nothingLeft);
  await device.settle();
  assert.deepEqual(device.cloud.stored, ['line.JPG']);
  const photo = device.cloud.photoOf('line.JPG');
  assert.equal(photo?.thumbnail, null);
  assert.equal(device.cloud.count(/thumbnail/), 0);
  assert.equal(await photo?.preview?.text(), 'preview');
  assert.equal(device.record('line.JPG').ratio, null);
  assert.deepEqual(device.summary(tab).withoutImages, []);
});

test('what the cloud has lost or cannot do for a moment is sent again', async () => {
  const content = large();
  device.add('P1.dng', content);
  const { cloud } = device;
  const seen: ErrorCode[] = [];
  // Each of them once.
  for (const [pattern, code, status] of [
    [/^POST \/api\/files$/, 'DATABASE_BUSY', 503],
    [/^PUT \/api\/uploads\/[^/]+$/, 'FILE_UNKNOWN', 404],
    [/parts\/2$/, 'UPLOAD_GONE', 410],
    [/complete$/, 'UPLOAD_INCOMPLETE', 409],
  ] as const) {
    cloud.override(
      pattern,
      () => {
        seen.push(code);
        return refusal(code, status);
      },
      1,
    );
  }
  await device.open();
  await device.until(nothingLeft);
  assert.deepEqual(seen, ['DATABASE_BUSY', 'FILE_UNKNOWN', 'UPLOAD_GONE', 'UPLOAD_INCOMPLETE']);
  assert.equal(cloud.files.get(sha256(content))?.stored, true);
});

// -- Diagnostic records --

const recordsOf = (...kinds: string[]) =>
  device.records.filter((record) => 'work' in record && kinds.includes(record.work ?? ''));

test('an upload that is interrupted and tried again can be followed later', async () => {
  const { hash } = device.add('IMG_1.dng', large(), { needsImages: false });
  const { cloud } = device;
  cloud.override(/parts\/2$/, () => refusal('STORAGE_FAILED', 503), 1);
  await device.open();
  await device.until(nothingLeft);
  await device.settle();
  const common = { work: 'upload', photo: hash.slice(0, 8) };
  const [start, failure, again, end] = recordsOf('upload');
  const size = 20 * MB;
  assert.ok(start?.is === 'start' && failure?.is === 'end' && again?.is === 'start');
  assert.ok(end?.is === 'end');
  assert.deepEqual(start, {
    is: 'start',
    ...common,
    operation: start.operation,
    ...{ attempt: 1, bytes: size },
  });
  assert.deepEqual([failure.operation, failure.result], [start.operation, 'failed']);
  assert.deepEqual([failure.code, failure.step], ['STORAGE_FAILED', 'original']);
  assert.equal(again.attempt, 2);
  assert.deepEqual([end.operation, end.result], [again.operation, 'done']);
  assert.doesNotMatch(JSON.stringify(device.records), /IMG_1|dng/);
});

test('an upload that gets no answer is stuck, and a pause ends it', async () => {
  device.add('P1.dng', 'raw', { needsImages: false });
  let operation: string | null = null;
  device.cloud.override(/PUT \/api\/files/, ({ headers }) => {
    operation = new Headers(headers).get('x-operation');
    return new Promise(() => {});
  });
  await device.open();
  await device.pass(MINUTE);
  const [start, stuck] = recordsOf('upload');
  assert.ok(start?.is === 'start' && stuck?.is === 'stuck');
  assert.deepEqual([stuck.step, stuck.ms], ['original', 30_000]);
  assert.equal(operation, start.operation);
  device.pause(true);
  await device.settle();
  const end = recordsOf('upload').at(-1);
  assert.ok(end?.is === 'end');
  assert.equal(end.result, 'cancelled');
});

test('the other steps of a backup are recorded too, with their problems', async () => {
  device.add('P1.JPG', 'photo');
  device.draw = cannot('IMAGE_UNREADABLE');
  device.cloud.override(/files\/check/, () => refusal('DATABASE_BUSY', 503), 1);
  await device.open();
  await device.until(nothingLeft);
  await device.settle();
  const ends = (work: string) =>
    recordsOf(work).flatMap((record) =>
      record.is === 'end' ? [record.code ?? record.result] : [],
    );
  assert.deepEqual(ends('images'), ['IMAGE_UNREADABLE']);
  assert.equal(ends('upload-check')[0], 'DATABASE_BUSY');
  assert.deepEqual(ends('upload-add'), ['done']);
  assert.deepEqual(ends('upload'), ['done']);
});

// ---- The trash

test('a photo in the trash goes on until its original is safe', async () => {
  device.add('P1.JPG', 'photo');
  const stop = device.cloud.override(/PUT \/api\/files/, () => refusal('CLOUD_UNAVAILABLE', 503));
  await device.open();
  await device.until(() => device.record('P1.JPG').photoId !== null);
  device.cloud.trashed.add(device.record('P1.JPG').photoId ?? '');
  stop();
  await device.until(nothingLeft);
  assert.deepEqual(device.cloud.stored, ['P1.JPG']);
});

test('a photo that was deleted for good is not sent again, however far it was', async () => {
  const sizes = { small: 'photo', large: large() };
  for (const content of Object.values(sizes)) {
    device = new Device();
    const { cloud } = device;
    const file = device.add('P1.JPG', content);
    const raw = device.add('P1.dng', 'raw', { photo: file.id });
    device.add('P2.JPG', 'other', { capturedAt: EVENING + MINUTE });
    const stop = cloud.override(new RegExp(`${file.hash}|${raw.hash}|uploads`), () =>
      refusal('CLOUD_UNAVAILABLE', 503),
    );
    await device.open();
    await device.until(() => device.record('P1.JPG').photoId !== null);
    cloud.erase(device.record('P1.JPG').photoId ?? '');
    stop();
    const announced = cloud.count(/POST \/api\/files$/);
    await device.pass(2 * HOUR);
    assert.deepEqual(
      [...device.files.values()].map(({ name }) => name),
      ['P2.JPG'],
    );
    assert.equal(device.copies.size, 0);
    assert.deepEqual(cloud.stored, ['P2.JPG']);
    assert.equal(cloud.count(/POST \/api\/files$/), announced);
  }
});

test('nor when only its pictures are missing, or the answer about it got lost', async () => {
  const { cloud } = device;
  const file = device.add('P1.JPG', 'photo');
  // It was announced before, but the page has never heard of that.
  cloud.announce({ ...file, photoId: file.id });
  cloud.erase(file.id);
  const pictures = cloud.override(/thumbnail|preview/, () => refusal('CLOUD_UNAVAILABLE', 503));
  device.add('P2.JPG', 'other', { capturedAt: EVENING + MINUTE });
  await device.open();
  await device.until(() => device.record('P2.JPG').stored);
  cloud.erase(device.record('P2.JPG').photoId ?? '');
  pictures();
  await device.pass(HOUR);
  assert.deepEqual([device.files.size, device.copies.size, cloud.files.size], [0, 0, 0]);
});

test('a file that is still being deleted in the cloud is sent once that is over', async () => {
  device.add('P1.JPG', 'photo');
  device.cloud.override(/POST \/api\/files$/, () => refusal('DATABASE_BUSY', 503), 4);
  const tab = await device.open();
  await device.pass(MINUTE / 60);
  assert.equal(device.copies.size, 1);
  await device.until(nothingLeft);
  assert.deepEqual(device.cloud.stored, ['P1.JPG']);
  assert.deepEqual(device.summary(tab).failed, []);
});

test('the result says how many photos are still in the trash', async () => {
  const { cloud } = device;
  for (const [name, content] of [
    ['P1.JPG', 'one'],
    ['P2.JPG', 'two'],
  ] as const) {
    const before = device.add(name, content);
    cloud.announce({ ...before, photoId: name });
    (cloud.files.get(before.hash) ?? assert.fail()).stored = true;
    cloud.trashed.add(name);
    device.change({ remove: [before.id] });
    device.copies.clear();
  }
  // Their names say nothing. For one of them, someone knew that it was there.
  device.add('renamed 1.JPG', 'one', { capturedAt: null });
  device.add('renamed 2.JPG', 'two', { capturedAt: null, giveBack: true });
  const tab = await device.open();
  await device.until(() => [...device.files.values()].every(({ photoId }) => photoId !== null));
  await device.settle();
  assert.deepEqual([...cloud.trashed], ['P1.JPG']);
  const { inTrash, duplicates } = device.summary(tab);
  assert.deepEqual([inTrash, duplicates], [1, ['renamed 2.JPG']]);
  // Someone has taken it out in the meantime.
  cloud.trashed.clear();
  assert.deepEqual(device.summary(tab).inTrash, 0);
});

/** A JPEG that has arrived, and its RAW, which the cloud has not heard of yet. */
async function waitForRaw() {
  const { cloud } = device;
  const hold = Promise.withResolvers<undefined>();
  const jpeg = device.add('P1.JPG', 'photo');
  device.add('P1.dng', 'raw', { photo: jpeg.photo, checked: true });
  device.draw = async ({ kind }) => {
    if (kind === 'raw') await hold.promise;
    return drawn();
  };
  // It has no picture that could be used for both.
  device.change({ put: [{ ...device.record('P1.JPG'), needsImages: false }] });
  const tab = await device.open();
  await device.until(isStored('P1.JPG'));
  await device.settle();
  const photo = device.record('P1.JPG').photoId ?? assert.fail();
  assert.deepEqual([cloud.files.size, device.record('P1.dng').photoId], [1, null]);
  return { tab, photo, go: () => hold.resolve(undefined) };
}
const photosInCloud = () =>
  [...Map.groupBy(device.cloud.files.values(), ({ photoId }) => photoId)].map(([id, files]) => [
    id,
    files.map(({ name }) => name).join(),
  ]);

test('a RAW follows its JPEG into the trash, also after a reload', async () => {
  for (const isReloaded of [false, true]) {
    device = new Device();
    const { tab, photo, go } = await waitForRaw();
    device.cloud.trashed.add(photo);
    if (isReloaded) {
      tab.close();
      await device.open();
    }
    go();
    await device.until(isStored('P1.dng'));
    assert.deepEqual(photosInCloud(), [[photo, 'P1.JPG,P1.dng']]);
    assert.deepEqual([...device.cloud.trashed], [photo]);
  }
});

test('a RAW goes away with its JPEG that was deleted for good', async () => {
  const { photo, go } = await waitForRaw();
  device.cloud.erase(photo);
  go();
  await device.pass(HOUR);
  assert.deepEqual([device.cloud.files.size, device.files.size, device.copies.size], [0, 0, 0]);
});

test('a file that has to be announced once more does not bring its photo back', async () => {
  for (const code of ['RAW_SENSOR_UNSUPPORTED', 'FILE_UNKNOWN'] as const) {
    device = new Device();
    const { cloud } = device;
    // Another device was first, so the photo has the id of its file.
    cloud.announce({ ...device.add('P1.raf', 'raw'), photoId: 'theirs' });
    device.files.clear();
    device.copies.clear();
    device.add('P1.raf', 'raw');
    device.draw = cannot('PROGRAM_NOT_LOADED');
    const stop = cloud.override(/PUT/, () => refusal('CLOUD_UNAVAILABLE', 503));
    const tab = await device.open();
    await device.until(() => device.record('P1.raf').photoId === 'theirs');
    await device.settle();
    const wait = cloud.override(/POST \/api\/files$/, () => refusal('CLOUD_UNAVAILABLE', 503));
    // Either it cannot be drawn after all, or the cloud has lost it.
    if (code === 'FILE_UNKNOWN') cloud.override(/PUT/, () => refusal(code, 404), 1);
    else device.draw = cannot(code);
    tab.uploader.wake();
    await device.until(() => device.record('P1.raf').photoId === null);
    cloud.erase('theirs');
    stop();
    wait();
    await device.pass(HOUR);
    assert.deepEqual([cloud.files.size, device.files.size, device.copies.size], [0, 0, 0], code);
  }
});

test('a photo comes back once, not with each of its files', async () => {
  const { cloud } = device;
  const { photo, tab } = await waitForRaw();
  tab.close();
  cloud.trashed.add(photo);
  const jpeg = device.record('P1.JPG');
  const raw = device.record('P1.dng');
  // Someone has chosen both, and the RAW takes longer.
  const waits = { photoId: null, joins: photo, giveBack: true, checked: true };
  device.change({
    put: [
      { ...jpeg, ...waits },
      { ...raw, giveBack: true, checked: true },
    ],
  });
  let go = () => {};
  device.draw = () => new Promise((resolve) => (go = () => resolve(drawn())));
  await device.open();
  await device.until(() => cloud.trashed.size === 0);
  await device.settle();
  // And then deleted it once more.
  cloud.trashed.add(photo);
  go();
  await device.until(isStored('P1.dng'));
  assert.deepEqual([...cloud.trashed], [photo]);
  assert.deepEqual(photosInCloud(), [[photo, 'P1.JPG,P1.dng']]);
});

test('the copy of a photo that the cloud has stays until the announcement is answered', async () => {
  for (const [giveBack, isTrashed] of [
    [true, true],
    // Nobody knew it, because of another name.
    [false, true],
    // Another device has already taken it out, and may delete it again.
    [true, false],
    // It was in the library all the time.
    [false, false],
  ]) {
    device = new Device();
    const { cloud } = device;
    const before = device.add('P1.JPG', 'photo');
    cloud.announce({ ...before, photoId: 'theirs' });
    (cloud.files.get(before.hash) ?? assert.fail()).stored = true;
    if (isTrashed) cloud.trashed.add('theirs');
    device.files.clear();
    device.copies.clear();
    device.add('P1.JPG', 'photo', { ...(giveBack && { giveBack }) });
    const wait = cloud.override(/POST \/api\/files$/, () => refusal('CLOUD_UNAVAILABLE', 503));
    await device.open();
    await device.until(() => device.record('P1.JPG').checked);
    await device.settle();
    // Someone deletes it for good right now.
    assert.equal(device.copies.size, 1);
    cloud.erase('theirs');
    wait();
    await device.until(nothingLeft);
    assert.deepEqual(cloud.stored, ['P1.JPG']);
    assert.equal(cloud.photos.size, 1);
  }
});

test('nor is a pause a reason to keep it any longer', async () => {
  const { cloud } = device;
  const before = device.add('P1.JPG', 'photo');
  cloud.announce({ ...before, photoId: 'theirs' });
  (cloud.files.get(before.hash) ?? assert.fail()).stored = true;
  cloud.trashed.add('theirs');
  device.files.clear();
  device.copies.clear();
  device.add('P1.JPG', 'photo', { giveBack: true });
  device.pause(true);
  await device.open();
  await device.until(nothingLeft);
  assert.deepEqual([cloud.trashed.size, cloud.count(/PUT/)], [0, 0]);
});

test('the cloud hears which file its preview shows, and gets none of the other one', async () => {
  const { photo } = device.add('P1.JPG', 'jpeg');
  device.add('P1.dng', 'raw', { photo });
  const { cloud } = device;
  await device.open();
  await device.until(nothingLeft);
  const [[hash = ''] = [], ...others] = cloud.filePreviews;
  assert.equal(cloud.files.get(hash)?.name, 'P1.JPG');
  assert.deepEqual(others, []);
});

test('the picture of a RAW goes when its photo has one already', async () => {
  const pictures = drawn();
  assert.ok(pictures.ok);
  device.add('P1.jpg', 'photo');
  const tab = await device.open();
  await device.until(nothingLeft);
  const raw = device.add('P1.dng', 'raw', { needsImages: false, imagesToSend: ['preview'] });
  device.images.set(raw.id, pictures.value);
  tab.uploader.tick();
  await device.until(() => device.record('P1.dng').photoId !== null);
  assert.equal(device.images.has(raw.id), false);
});
