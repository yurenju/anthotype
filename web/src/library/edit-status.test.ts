import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileKind, Photo } from '../../../shared/library.ts';
import type { SyncedPhoto } from '../sync/status.ts';
import {
  describeEditing,
  describeObstacle,
  describeSteps,
  findEditable,
  NOTHING,
} from './edit-status.ts';
import type { ShownFile } from './files.ts';

const KINDS: Record<string, FileKind> = { dng: 'raw', orf: 'raw', jpg: 'jpeg', tif: 'tiff' };
const filesOf = (names: string[]) =>
  names.map((name): ShownFile => {
    const kind = KINDS[name.split('.')[1] ?? ''] ?? 'other';
    return { name, hash: name, kind, size: 1, details: {}, state: 'stored', copy: null };
  });
const opened = (names: string[], state: 'loading' | 'done' = 'done') => ({
  ...{ state, photo: null },
  files: filesOf(names),
});

test('a photo cannot be edited when nothing opens its files, once all are known', () => {
  assert.equal(describeObstacle(opened(['a.gif'])), '只有 GIF 的照片還不能修');
  assert.equal(describeObstacle(opened(['a.psd', 'b.psd'])), '只有 PSD 的照片還不能修');
  assert.equal(describeObstacle(opened(['a.gif', 'a.jpg'])), null);
  assert.equal(describeObstacle(opened(['a.gif'], 'loading')), null);
  assert.equal(describeObstacle(undefined), null);
});

test('the RAW is edited, then the TIFF, unless another file was edited before', () => {
  const find = (names: string[], edited?: string) =>
    findEditable(filesOf(names), edited)?.name ?? null;
  assert.equal(find(['a.jpg', 'a.tif', 'a.dng']), 'a.dng');
  assert.equal(find(['a.jpg', 'a.tif']), 'a.tif');
  assert.equal(find(['a.dng', 'a.orf'], 'a.orf'), 'a.orf');
  assert.equal(find(['a.dng', 'a.jpg'], 'a.jpg'), 'a.jpg');
  // The one that was edited is not here anymore.
  assert.equal(find(['a.dng', 'a.jpg'], 'b.jpg'), 'a.dng');
  for (const name of ['a.jpg', 'a.png', 'a.webp', 'a.avif', 'a.HEIC', 'a.heif', 'a.hif']) {
    assert.equal(find([name]), name);
  }
  for (const name of ['a.gif', 'a.bmp', 'a.jxl', 'a.psd']) assert.equal(find([name]), null);
});

test('the information has the steps of every file, and whether they are synced', () => {
  const files = filesOf(['a.dng', 'a.jpg', 'a.gif']);
  const here = (current: number, isSynced: boolean) => ({
    ...{ bytes: 0, current, revision: 0, isSynced, library: null },
  });
  const status = (photos: [string, SyncedPhoto][]) => ({
    ...{ photos: new Map(photos), trouble: null, problems: new Map() },
  });
  const edited = (current: number) => ({ revision: 1, current, editedAt: 0, look: null });
  const photoWith = (byFile: Record<string, ReturnType<typeof edited> | null>) =>
    ({
      files: Object.entries(byFile).map(([hash, edits]) => ({ hash, edits })),
      edits: null,
    }) as unknown as Photo;
  const describe = (...args: Parameters<typeof describeSteps>) => [...describeSteps(...args)];
  const both = photoWith({ 'a.dng': null, 'a.jpg': edited(3), 'a.gif': null });
  assert.deepEqual(describe(files, both, status([])), [
    ['a.dng', '還沒修過'],
    ['a.jpg', '3 步，已同步'],
  ]);
  // The cloud does not know about these yet.
  assert.deepEqual(describe(files, both, status([['a.dng', here(2, false)]])), [
    ['a.dng', '2 步，同步中…'],
    ['a.jpg', '3 步，已同步'],
  ]);
  assert.deepEqual(describe(files, null, status([['a.jpg', here(2, false)]])), [
    ['a.jpg', '2 步，同步中…'],
  ]);
  // An older version has kept it, and only says which file was edited last.
  const old = {
    ...{ files: [{ hash: 'a.dng' }, { hash: 'a.jpg' }] },
    edits: { file: 'a.jpg', revision: 1, current: 3, isShown: true },
  } as Photo;
  assert.deepEqual(describe(files, old, status([])), [
    ['a.dng', '還沒修過'],
    ['a.jpg', '3 步，已同步'],
  ]);
});

test('the download says how much of it is here', () => {
  const download = { ...NOTHING, step: 'downloading', done: 5_040_000, all: 48_600_000 } as const;
  assert.equal(describeEditing(download), '下載原檔 5.0 / 48.6 MB');
  assert.equal(describeEditing(NOTHING), null);
});
