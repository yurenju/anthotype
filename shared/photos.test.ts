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

test('the name counts up to the first dot, without folders', () => {
  assert.equal(shotOf('DCIM/Camera/PXL_1.RAW-01.COVER.jpg'), 'PXL_1');
  assert.equal(shotOf('IMG_0001.JPG'), 'IMG_0001');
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
