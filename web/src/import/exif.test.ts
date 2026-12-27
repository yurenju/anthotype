import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  exifBlock,
  jpegWithExif,
  makeHeic,
  makeTiff,
  tiffWithExif,
} from '../../../shared/testing/photo-files.ts';
import { readMetadata } from './exif.ts';

/** 40 x 30 pixels, as far as its header says. There is no picture inside. */
const JPEG = new Uint8Array([
  ...[0xff, 0xd8],
  ...[0xff, 0xdb, 0, 4, 1, 1],
  ...[0xff, 0xc0, 0, 11, 8, 0, 30, 0, 40, 1, 1, 0x11, 0],
  ...[0xff, 0xda, 0, 2, 0, 0, 0xff, 0xd9],
]);
const sample = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../samples/${name}`, import.meta.url)));

const EVENING = {
  capturedAt: '2026:12:24 18:30:05',
  fraction: '743000',
  offset: '+09:00',
  orientation: 6,
  make: 'Anthotype',
  model: 'Test 1',
  aperture: 1.7,
  iso: 200,
};
/** What the clock on the wall showed, wherever this test runs. */
const TIME = Date.UTC(2026, 11, 24, 18, 30, 5, 743);

test('reads the clock of the camera, whatever the time zone of this device', async () => {
  for (const [name, file] of Object.entries({
    jpeg: jpegWithExif(JPEG, EVENING),
    dng: tiffWithExif(sample('neutral.dng'), EVENING),
    tiff: makeTiff(60, 40, EVENING),
    heic: makeHeic(EVENING),
  })) {
    const { capturedAt, utcOffset, orientation, details } = await readMetadata(new Blob([file]));
    assert.equal(capturedAt, TIME, name);
    assert.equal(utcOffset, 540, name);
    assert.equal(orientation, 6, name);
    const { make, model, aperture, iso } = details;
    assert.deepEqual(
      { make, model, aperture, iso },
      { make: 'Anthotype', model: 'Test 1', aperture: 1.7, iso: 200 },
      name,
    );
  }
});

test('says how large the photo is when it stands upright', async () => {
  const size = async (file: Uint8Array<ArrayBuffer>) => {
    const { width, height } = (await readMetadata(new Blob([file]))).details;
    return [width, height];
  };
  assert.deepEqual(await size(JPEG), [40, 30]);
  assert.deepEqual(await size(jpegWithExif(JPEG, { orientation: 8 })), [30, 40]);
  assert.deepEqual(await size(makeTiff(60, 40, { orientation: 3 })), [60, 40]);
});

test('finds the small picture inside without reading it', async () => {
  const thumbnail = new Uint8Array(3000).fill(7);
  const file = new Blob([jpegWithExif(JPEG, { thumbnail })]);
  const found = (await readMetadata(file)).thumbnail;
  assert.ok(found);
  assert.deepEqual(
    new Uint8Array(await file.slice(found.start, found.end).arrayBuffer()),
    thumbnail,
  );
});

test('knows the names of other makers for a TIFF', async () => {
  const orf = exifBlock(EVENING);
  orf.set(new TextEncoder().encode('IIRO'));
  assert.equal((await readMetadata(new Blob([orf]))).capturedAt, TIME);
  const raf = new Uint8Array(200);
  raf.set(new TextEncoder().encode('FUJIFILMCCD-RAW'));
  new DataView(raf.buffer).setUint32(84, 200);
  const file = new Blob([raf, jpegWithExif(JPEG, EVENING)]);
  assert.equal((await readMetadata(file)).capturedAt, TIME);
});

test('only reads a little of a large file', async () => {
  const file = new Blob([tiffWithExif(sample('neutral.dng'), EVENING), new Uint8Array(30_000_000)]);
  let bytes = 0;
  const slice = file.slice.bind(file);
  file.slice = (start = 0, end = file.size) => {
    bytes += Math.min(end, file.size) - start;
    return slice(start, end);
  };
  assert.equal((await readMetadata(file)).capturedAt, TIME);
  assert.ok(bytes < 300_000, `${bytes} bytes`);
});

test('finds the time of a HEIC with thousands of tiles', async () => {
  // 48 megapixels of an iPhone are a few hundred; other cameras use smaller ones.
  for (const tiles of [400, 5000]) {
    const { capturedAt } = await readMetadata(new Blob([makeHeic(EVENING, tiles)]));
    assert.equal(capturedAt, TIME, `${tiles} tiles`);
  }
});

test('a time that the library cannot keep is no capture time', async () => {
  const time = async (capturedAt: string) =>
    (await readMetadata(new Blob([jpegWithExif(JPEG, { capturedAt })]))).capturedAt;
  assert.equal(await time('9999:12:31 23:59:59'), null);
  assert.equal(await time('9998:12:31 23:59:59'), Date.UTC(9998, 11, 31, 23, 59, 59));
});

test('a camera without a clock, and damaged files, have no capture time', async () => {
  const time = async (file: Uint8Array<ArrayBuffer>) =>
    (await readMetadata(new Blob([file]))).capturedAt;
  assert.equal(await time(jpegWithExif(JPEG, { capturedAt: '0000:00:00 00:00:00' })), null);
  assert.equal(await time(jpegWithExif(JPEG, { capturedAt: '    :  :     :  :  ' })), null);
  assert.equal(await time(JPEG), null);
  assert.equal(await time(new Uint8Array()), null);
  assert.equal(await time(sample('damaged.dng')), null);
  // Cut or changed anywhere, it must end and not throw.
  const whole = jpegWithExif(JPEG, EVENING);
  for (let at = 0; at < whole.length; at++) {
    await time(whole.slice(0, at));
    const changed = whole.slice();
    changed[at] = 0xff;
    await time(changed);
    const heic = makeHeic(EVENING);
    if (at < heic.length) {
      heic[at] = 0xff;
      await time(heic);
    }
  }
});
