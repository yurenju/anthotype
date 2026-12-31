import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Moving } from '../import/status.ts';
import { describeEnd, describeInterrupted, describeLeftOut, describePlan } from './describe.ts';
import type { MoveItem, Plan } from './plan.ts';

const item = (more: Partial<MoveItem> = {}): MoveItem => ({
  ...{ id: 'a', root: 1, path: 'a.jpg', hash: null, size: 2e9, flag: 0, stars: 0 },
  ...{ group: 'a', isMarked: false, partners: [], importId: 'import' },
  ...more,
});
const NOTHING: Plan = {
  ...{ uploads: [], marks: [], here: 0, removed: 0, leftOut: {}, deleted: 0, unsynced: 0 },
  ...{ settled: [], albums: [], notCompared: 0 },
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

const album = (name: string) => ({ id: name, name, album: name, cover: null });

test('it says how many albums come, and what the photos that are here still get', () => {
  const albums = [album('Trip'), album('Walk'), album('Trip')];
  assert.equal(
    read({ uploads: [item({ albums: ['Trip'] })], albums })[0],
    '要匯入 1 張照片，2 本相簿',
  );
  const isMarked = true;
  const inAlbum = item({ isMarked, albums: ['Trip'] });
  const turned = item({ isMarked, turns: 1 });
  assert.deepEqual(read({ marks: [inAlbum, turned], albums, here: 2, notCompared: 4 }), [
    '補上 2 張照片的相簿和方向',
    '相簿 2 本',
    '已經在圖庫 2 張',
    '在 Lightroom 轉過方向 1 張',
    '還不知道方向有沒有轉過 4 張',
  ]);
  assert.equal(read({ marks: [turned] })[0], '補上 1 張照片的方向');
  assert.equal(
    read({ marks: [item({ stars: 1 }), inAlbum, turned] })[0],
    '補上 3 張照片的旗標、星等、相簿和方向',
  );
});

test('the end counts the albums, and photos that are not turned', () => {
  const { text, rows } = describeEnd({ ...moving, state: 'done', albums: 3, notTurned: 2 });
  assert.match(text, /^30 張照片和 3 本相簿都在圖庫裡了。$/);
  assert.deepEqual(
    rows.map(({ name, value }) => [name, value]),
    [['方向沒有轉過來', '2 張']],
  );
});

test('every reason why a photo stays behind has its own line', () => {
  assert.equal(describeLeftOut('沒有匯入', {}), null);
  const row = describeLeftOut('沒有匯入', {
    missing: 1,
    unreadable: 2,
    refused: 3,
    format: 4,
    raw: 5,
  });
  assert.equal(row?.value, '15 張');
  assert.deepEqual(row?.parts?.map(({ value }) => value).toSorted(), [
    '1 張',
    '2 張',
    '3 張',
    '4 張',
    '5 張',
  ]);
});

const moving: Moving = {
  ...{ id: 'a', state: 'permission', photos: 30, photosDone: 10, bytes: 0, bytesDone: 0 },
  ...{ leftOut: {}, marks: 0, minutesLeft: null, trouble: null, isInterrupted: true },
  ...{ isWaiting: false, news: 0, marksLeft: 0, albums: 0, notTurned: 0 },
  withoutAlbums: false,
};

test('the end only says what has really happened', () => {
  const end = (change: Partial<Moving>) => {
    const { title, text } = describeEnd({ ...moving, state: 'done', ...change });
    return `${title} ${text}`;
  };
  assert.match(end({}), /匯入好了 30 張照片都在圖庫裡了。$/);
  assert.match(
    end({ marks: 2 }),
    /30 張照片都在圖庫裡了。.*也補上了還沒有的旗標、星等、相簿和方向/,
  );
  assert.match(end({ photos: 0, marks: 2 }), /補好了 2 張原本就在圖庫的照片，.*沒有匯入新的照片/);
  // Every photo was damaged.
  const nothing = end({ photos: 0, leftOut: { unreadable: 3 } });
  assert.match(nothing, /沒有匯入照片/);
  assert.doesNotMatch(nothing, /旗標|好了/);
});

test('an import from before there were albums does not claim them, and says how they come', () => {
  const old = { ...moving, withoutAlbums: true, state: 'done' } as const;
  const again = /再從 Lightroom 匯入一次，就會補上相簿和方向。$/;
  for (const change of [{}, { marks: 2 }, { photos: 0, marks: 2 }]) {
    const { text } = describeEnd({ ...old, ...change });
    assert.match(text, again);
    assert.doesNotMatch(text.replace(again, ''), /相簿|方向/);
    if (change.marks) assert.match(text, /補上了還沒有的旗標和星等。/);
    assert.doesNotMatch(describeEnd({ ...moving, ...change }).text, again);
  }
  const { text } = describeInterrupted({ ...old, state: 'paused', photos: 0, photosDone: 0 });
  assert.equal(text, 'Lightroom 的旗標和星等還沒補完');
});

test('after a reload it says what is left, and why it does not go on', () => {
  assert.match(describeInterrupted(moving).text, /還有 20 張沒匯入/);
  assert.match(describeInterrupted(moving).note, /再問一次/);
  assert.match(describeInterrupted({ ...moving, state: 'folder' }).note, /硬碟/);
  assert.doesNotMatch(describeInterrupted({ ...moving, photos: 10 }).text, /0 張/);
});
