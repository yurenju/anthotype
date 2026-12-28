import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sortFile } from './format.ts';

test('knows photos by their extension, whatever the case', () => {
  const kind = (path: string) => {
    const file = sortFile(path);
    return file.is === 'photo' ? `${file.kind} ${file.displayable} ${file.label}` : file.is;
  };
  assert.equal(kind('DCIM/100OLYMP/P1010001.ORF'), 'raw true RAW');
  assert.equal(kind('PXL_1.RAW-02.ORIGINAL.dng'), 'raw true RAW');
  assert.equal(kind('a.JPEG'), 'jpeg true JPG');
  assert.equal(kind('scan.0001.tif'), 'tiff true TIFF');
  assert.equal(kind('IMG_1.HEIC'), 'other true HEIC');
  // They are backed up although nobody can see them here.
  assert.equal(kind('a.jxl'), 'other false JXL');
  assert.equal(kind('Screenshot.png'), 'other true PNG');
});

test('leaves out videos, other files and what the system has hidden', () => {
  assert.deepEqual(sortFile('DCIM/PXL_1.TS.mp4'), { is: 'video' });
  assert.deepEqual(sortFile('P1010001.xmp'), { is: 'unknown', extension: 'xmp' });
  assert.deepEqual(sortFile('README'), { is: 'unknown', extension: '' });
  for (const path of [
    'DCIM/._P1010001.ORF',
    '.Trashes/501/a.jpg',
    'card/System Volume Information/a.jpg',
    '.pending-1-PXL_1.dng',
    'DCIM/Thumbs.db',
  ]) {
    assert.deepEqual(sortFile(path), { is: 'system' }, path);
  }
});
