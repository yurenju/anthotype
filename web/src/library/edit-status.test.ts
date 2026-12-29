import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ErrorCode } from '../../../shared/errors.ts';
import type { FileKind } from '../../../shared/library.ts';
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

test('the information also tells about steps that stay on this device', () => {
  const files = filesOf(['a.dng', 'a.jpg']);
  const here = (current: number, isSynced: boolean) => ({
    bytes: 0,
    current,
    revision: 0,
    isSynced,
    library: null,
  });
  const status = (photos: [string, SyncedPhoto][], problems: [string, ErrorCode][] = []) => ({
    ...{ photos: new Map(photos), trouble: null, problems: new Map(problems) },
  });
  const edits = { file: 'a.jpg', revision: 1, current: 3, isShown: true };
  assert.equal(describeSteps(files, edits, status([])), '3 步，已同步');
  // The cloud does not know about them yet.
  assert.equal(describeSteps(files, null, status([['a.jpg', here(2, false)]])), '2 步，同步中…');
  const refused = status([['a.dng', here(2, false)]], [['a.dng', 'EDITS_OF_OTHER_FILE']]);
  assert.equal(describeSteps(files, edits, refused), '3 步，已同步。a.dng 的 2 步只留在這台裝置');
  assert.equal(describeSteps(filesOf(['a.gif']), null, status([])), null);
});

test('the download says how much of it is here', () => {
  const download = { ...NOTHING, step: 'downloading', done: 5_040_000, all: 48_600_000 } as const;
  assert.equal(describeEditing(download), '下載原檔 5.0 / 48.6 MB');
  assert.equal(describeEditing(NOTHING), null);
});
