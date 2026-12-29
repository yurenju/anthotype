import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileEdits } from '../../../shared/edits.ts';
import { type FileKind, type Photo, previewPath, thumbnailPath } from '../../../shared/library.ts';
import { lookOf } from '../device/testing/device.ts';
import { filesToSwitch, inOrder, labelFiles, thumbOfFile } from './file-thumbs.ts';
import type { ShownFile } from './files.ts';

const KINDS: Record<string, FileKind> = { dng: 'raw', orf: 'raw', jpg: 'jpeg', tif: 'tiff' };
const filesOf = (names: string[]) =>
  names.map((name): ShownFile => {
    const kind = KINDS[name.split('.')[1] ?? ''] ?? 'other';
    return { name, hash: name, kind, size: 1, details: {}, state: 'stored', copy: null };
  });
const labels = (...names: string[]) => labelFiles(filesOf(names));

test('the RAW comes last, and what nothing opens is left out', () => {
  const names = inOrder(filesOf(['a.dng', 'a.gif', 'a.heic', 'a.jpg'])).map(({ name }) => name);
  assert.deepEqual(names, ['a.heic', 'a.jpg', 'a.dng']);
});

test('a file is called by its format, unless another one has the same', () => {
  assert.deepEqual(labels('a.jpg', 'a.dng', 'a.tif', 'a.heic'), ['JPG', 'RAW', 'TIFF', 'HEIC']);
  assert.deepEqual(labels('a.dng', 'a.jpg', 'a.orf'), ['DNG', 'JPG', 'ORF']);
  assert.deepEqual(labels('a.jpg', 'a-2.jpg', 'a.dng'), ['a', 'a-2', 'RAW']);
  assert.deepEqual(labels('PXL_20260101_120000.jpg', 'PXL_20260101_120000-edited.jpg'), [
    '…0101_120000',
    '…0000-edited',
  ]);
});

const ID = '11111111-1111-4111-8111-111111111111';
const stored = { thumbnail: 'eeeeeeee', preview: 'ffffffff', ratio: 1.5, color: 0 };
const edits: FileEdits = { revision: 1, current: 1, editedAt: 100, look: stored };
const photo = {
  ...{ thumbnail: 'eeeeeeee', originalThumbnail: 'aaaaaaaa', edits: { isShown: true } },
  files: [
    { hash: 'jpg', edits: null },
    { hash: 'raw', edits },
  ],
} as Photo;
const own = (editedAt: number, isOriginal: boolean) => ({
  ...{ ...lookOf(1), step: 's', madeAt: 0, editedAt, isOriginal },
});
const thumb = (...args: [Photo | null, string, ReturnType<typeof own>?, Blob?]) => {
  const [photo, hash, own, local = null] = args;
  return thumbOfFile(ID, photo, hash, own, local);
};

test('a file shows its last edits, and the photo without any before that', () => {
  const at = (name: string) => thumbnailPath(ID, name);
  assert.deepEqual(thumb(photo, 'raw'), { image: at('eeeeeeee'), isEdited: true });
  assert.deepEqual(thumb(photo, 'jpg'), { image: at('aaaaaaaa'), isEdited: false });
  // What was made here counts until another device goes on.
  const later = own(200, false);
  const { blob } = later.thumbnail;
  assert.deepEqual(thumb(photo, 'raw', later), { image: blob, isEdited: true });
  assert.deepEqual(thumb(photo, 'raw', own(50, false)), { image: at('eeeeeeee'), isEdited: true });
  const reset = own(200, true);
  assert.deepEqual(thumb(photo, 'raw', reset), { image: reset.thumbnail.blob, isEdited: false });
});

test('without all answers of the cloud, it shows what is known', () => {
  const local = new Blob();
  assert.deepEqual(thumb(null, 'jpg', undefined, local), { image: local, isEdited: false });
  const old = { thumbnail: 'aaaaaaaa', edits: null, files: [{ hash: 'jpg' }] } as unknown as Photo;
  assert.equal(thumb(old, 'jpg').image, thumbnailPath(ID, 'aaaaaaaa'));
  // This one shows another file, and nobody knows which.
  assert.equal(thumb({ ...old, edits: photo.edits }, 'jpg').image, null);
});

test('as soon as someone has made it, a file without edits shows its own picture', () => {
  const originalPreview = 'bbbbbbbb';
  const files = [
    { hash: 'jpg', edits: null, preview: originalPreview },
    { hash: 'raw', edits: null, preview: 'cccccccc' },
  ];
  const seen = { ...photo, originalPreview, files } as Photo;
  assert.equal(thumb(seen, 'raw').image, previewPath(ID, 'cccccccc'));
  // The small one of the import shows the same.
  assert.equal(thumb(seen, 'jpg').image, thumbnailPath(ID, 'aaaaaaaa'));
  const made = new Blob();
  assert.equal(thumbOfFile(ID, photo, 'jpg', undefined, null, made).image, made);
  assert.equal(thumbOfFile(ID, photo, 'raw', undefined, null, made).isEdited, true);
});

test('there is nothing to switch with a single file that opens, or in the trash', () => {
  const names = (files: string[], isInTrash = false) =>
    filesToSwitch(filesOf(files), isInTrash).map(({ name }) => name);
  assert.deepEqual(names(['a.dng', 'a.gif', 'a.jpg']), ['a.jpg', 'a.dng']);
  assert.deepEqual(names(['a.dng', 'a.jpg'], true), []);
  assert.deepEqual([names(['a.dng', 'a.gif']), names([])], [[], []]);
  assert.deepEqual(filesToSwitch(null, false), []);
});
