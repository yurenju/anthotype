import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findPhoto, monthOf, type PhotoOfShot, shotOf } from './photos.ts';

const noon = Date.UTC(2026, 11, 24, 12);
const photo = (more: Partial<PhotoOfShot> = {}): PhotoOfShot => ({
  names: ['PXL_1.RAW-02.ORIGINAL.dng'],
  capturedAt: noon,
  sameImport: false,
  ...more,
});
const jpg = { name: 'PXL_1.RAW-01.COVER.jpg', capturedAt: noon };

test('the shot is the name without folders, extension and what a camera adds', () => {
  for (const name of [
    'DCIM/Camera/PXL_1.RAW-01.COVER.jpg',
    'PXL_1.RAW-02.ORIGINAL.dng',
    'PXL_1.jpg',
    'PXL_1.MP.jpg',
    'PXL_1.NIGHT.jpg',
    'PXL_1.LONG_EXPOSURE-02.ORIGINAL.dng',
    'PXL_1.vr.jpg',
    'PXL_1.PORTRAIT~2.jpg',
  ]) {
    assert.equal(shotOf(name), 'PXL_1', name);
  }
  assert.equal(shotOf('IMG_0001.JPG'), 'IMG_0001');
  assert.equal(shotOf('IMG_0001'), 'IMG_0001');
});

test('numbers and times after a dot belong to the shot', () => {
  assert.equal(shotOf('scan.0001.tif'), 'scan.0001');
  assert.equal(shotOf('2024-12-24 18.30.05.jpg'), '2024-12-24 18.30.05');
  assert.equal(shotOf('2024-12-24 18.30.05-1.jpg'), '2024-12-24 18.30.05-1');
  assert.equal(shotOf('Mr. Smith.jpg'), 'Mr. Smith');
  const whatsApp = 'WhatsApp Image 2024-01-01 at 10.30.05';
  assert.equal(shotOf(`${whatsApp}.jpeg`), whatsApp);
});

test('the same name and capture time are the same photo, whatever the import', () => {
  const dng = photo();
  assert.equal(findPhoto(jpg, [photo({ names: ['PXL_2.dng'] }), dng]), dng);
});

test('a file that only knows the second still belongs to one with milliseconds', () => {
  const dng = photo({ capturedAt: noon + 730 });
  assert.equal(findPhoto(jpg, [dng]), dng);
  assert.equal(findPhoto(jpg, [photo({ capturedAt: noon + 1000 })]), null);
});

test('another capture time is never the same photo, also in one import', () => {
  assert.equal(findPhoto(jpg, [photo({ capturedAt: noon + 60_000, sameImport: true })]), null);
});

test('without a capture time only files of the same import belong together', () => {
  const unknown = { ...jpg, capturedAt: null };
  const mine = photo({ sameImport: true });
  assert.equal(findPhoto(unknown, [mine]), mine);
  assert.equal(findPhoto(unknown, [photo()]), null);
  const mineUnknown = photo({ sameImport: true, capturedAt: null });
  assert.equal(findPhoto(jpg, [mineUnknown]), mineUnknown);
  assert.equal(findPhoto(jpg, [photo({ capturedAt: null })]), null);
});

test('scans with the same names from two folders stay apart', () => {
  const roll1 = photo({ names: ['0001.tif', '0001.jpg'], capturedAt: null, sameImport: true });
  assert.equal(findPhoto({ name: '0001.tif', capturedAt: null }, [roll1]), null);
  const roll2 = photo({ names: ['0001.tif'], capturedAt: null, sameImport: true });
  assert.equal(findPhoto({ name: '0001.jpg', capturedAt: null }, [roll1, roll2]), roll2);
  // Both are possible, and a wrong guess would be worse than two photos.
  assert.equal(findPhoto({ name: '0001.png', capturedAt: null }, [roll1, roll2]), null);
});

test('without a capture time, two files of one format are two photos', () => {
  const night = photo({ names: ['a.NIGHT.jpg'], capturedAt: null, sameImport: true });
  assert.equal(findPhoto({ name: 'a.JPG', capturedAt: null }, [night]), null);
  assert.equal(findPhoto({ name: 'a.jpg', capturedAt: noon }, [night]), null);
  assert.equal(findPhoto({ name: 'a.dng', capturedAt: null }, [night]), night);
});

test('names that start with a dot have nothing in common', () => {
  assert.equal(
    findPhoto({ name: '.a.jpg', capturedAt: noon }, [photo({ names: ['.b.dng'] })]),
    null,
  );
});

test('the month is the one on the wall clock', () => {
  assert.equal(monthOf(Date.UTC(2026, 11, 31, 23, 59, 59, 999)), 202612);
  assert.equal(monthOf(Date.UTC(1969, 11, 31, 23, 59, 59, 999)), 196912);
});
