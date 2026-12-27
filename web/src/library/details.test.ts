import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileDetails } from '../../../shared/library.ts';
import {
  describeBytes,
  describeCamera,
  describeExposure as describeInOneLine,
  describeFormat,
  mergeDetails,
} from './details.ts';

// Units stay with their number, which cannot be seen here.
const describeExposure = (details: FileDetails) =>
  describeInOneLine(details)?.replaceAll('\u00a0', ' ') ?? null;

test('exposure settings look like on a camera, and what is missing is left out', () => {
  assert.equal(
    describeExposure({
      exposureTime: 1 / 125,
      aperture: 1.68,
      iso: 64,
      focalLength: 6.9,
      focalLength35: 25,
    }),
    '1/125 秒 · f/1.7 · ISO 64 · 6.9 mm（等效 25 mm）',
  );
  assert.equal(describeExposure({ exposureTime: 0.0166 }), '1/60 秒');
  assert.equal(describeExposure({ exposureTime: 0.4 }), '0.4 秒');
  assert.equal(describeExposure({ exposureTime: 30 }), '30 秒');
  assert.equal(describeExposure({ aperture: 0.95, iso: 12800 }), 'f/0.95 · ISO 12,800');
  assert.equal(describeExposure({ aperture: 8 }), 'f/8');
  assert.equal(describeExposure({ focalLength: 50, focalLength35: 50 }), '50 mm');
  assert.equal(describeExposure({ focalLength35: 28 }), '等效 28 mm');
  // Some lenses without contacts report zero.
  assert.equal(describeExposure({ aperture: 0, focalLength: 0, exposureTime: 0 }), null);
  assert.equal(describeExposure({}), null);
});

test('a camera has its maker once and without the company', () => {
  assert.equal(describeCamera({ make: 'Google', model: 'Pixel 10 Pro' }), 'Google Pixel 10 Pro');
  assert.equal(describeCamera({ make: 'NIKON CORPORATION', model: 'NIKON D200' }), 'NIKON D200');
  assert.equal(
    describeCamera({ make: 'OLYMPUS IMAGING CORP.', model: 'E-M5MarkII' }),
    'OLYMPUS E-M5MarkII',
  );
  assert.equal(describeCamera({ make: 'OM Digital Solutions', model: 'OM-5' }), 'OM-5');
  assert.equal(describeCamera({ make: 'Phase One', model: 'IQ4' }), 'Phase One IQ4');
  assert.equal(describeCamera({ model: 'X100' }), 'X100');
  assert.equal(describeCamera({ make: 'Canon' }), 'Canon');
  assert.equal(describeCamera({}), null);
});

test('sizes have a unit that fits', () => {
  assert.equal(describeBytes(950), '1 KB');
  assert.equal(describeBytes(48_300), '48 KB');
  assert.equal(describeBytes(4_249_000), '4.2 MB');
  assert.equal(describeBytes(24_600_000), '25 MB');
  assert.equal(describeBytes(999_960), '1.0 MB');
  assert.equal(describeBytes(1_340_000_000), '1.3 GB');
});

test('a format is named by the end of the file name', () => {
  assert.equal(describeFormat('PXL_1.RAW-02.ORIGINAL.dng'), 'DNG');
  assert.equal(describeFormat('a.jpeg'), 'JPG');
  assert.equal(describeFormat('a.TIF'), 'TIFF');
  assert.equal(describeFormat('scan'), '檔案');
});

test('what one file of a photo does not say, another one may', () => {
  assert.deepEqual(
    mergeDetails([
      { iso: 64, model: 'A' },
      { iso: 100, lens: 'B' },
    ]),
    { iso: 64, model: 'A', lens: 'B' },
  );
});
