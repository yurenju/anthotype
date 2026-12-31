import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Moving } from '../import/status.ts';
import { describeInterrupted, describeLeftOut, describePlan } from './describe.ts';
import type { MoveItem, Plan } from './plan.ts';

const item = (more: Partial<MoveItem> = {}): MoveItem => ({
  ...{ id: 'a', root: 1, path: 'a.jpg', hash: null, size: 2e9, flag: 0, stars: 0 },
  ...{ group: 'a', isMarked: false },
  ...more,
});
const NOTHING: Plan = {
  ...{ uploads: [], marks: [], here: 0, removed: 0, leftOut: {}, deleted: 0, unsynced: 0 },
};
/** Without the parts. */
const read = (plan: Partial<Plan>) => {
  const { title, rows } = describePlan({ ...NOTHING, ...plan });
  return [title, ...rows.map(({ name, value }) => `${name} ${value}`)];
};

test('before it begins, it says how much comes over and what does not', () => {
  const uploads = [item(), item({ stars: 2 }), item({ flag: -1 })];
  const leftOut = { preview: 3, merged: 2 };
  assert.deepEqual(read({ uploads, here: 1200, leftOut, deleted: 7, unsynced: 1 }), [
    '要匯入 3 張照片',
    '雲端會多用的空間 6.0 GB',
    '有旗標或星等 2 張',
    '已經在圖庫 1,200 張',
    '不能匯入 5 張',
    '在 Lightroom 已經刪除 7 張',
    '沒有同步到雲端版 Lightroom 1 張',
  ]);
});

test('the second time there may be only marks, or nothing', () => {
  assert.deepEqual(read({ marks: [item({ stars: 2 })], here: 5, removed: 1 }), [
    '補上 1 張照片的旗標和星等',
    '已經在圖庫 5 張',
    '匯入後在這裡刪掉的 1 張',
  ]);
  assert.deepEqual(read({ here: 5 }), ['沒有新的照片要匯入', '已經在圖庫 5 張']);
});

test('every reason why a photo stays behind has its own line', () => {
  assert.equal(describeLeftOut('沒有匯入', {}), null);
  const row = describeLeftOut('沒有匯入', { missing: 1, unreadable: 2, refused: 3, format: 4 });
  assert.equal(row?.value, '10 張');
  assert.deepEqual(row?.parts?.map(({ value }) => value).toSorted(), [
    '1 張',
    '2 張',
    '3 張',
    '4 張',
  ]);
});

test('after a reload it says what is left, and why it does not go on', () => {
  const moving: Moving = {
    ...{ id: 'a', state: 'permission', photos: 30, photosDone: 10, bytes: 0, bytesDone: 0 },
    ...{ leftOut: {}, minutesLeft: null, trouble: null, isInterrupted: true },
  };
  assert.match(describeInterrupted(moving).text, /還有 20 張沒匯入/);
  assert.match(describeInterrupted(moving).note, /再問一次/);
  assert.match(describeInterrupted({ ...moving, state: 'folder' }).note, /硬碟/);
  assert.doesNotMatch(describeInterrupted({ ...moving, photos: 10 }).text, /0 張/);
});
