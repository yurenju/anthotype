import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { PhotoFields } from '../../../shared/library.ts';
import { FakeClock } from '../testing/clock.ts';
import { describeMarks, hasAll, Marking, marksForKey, toggled } from './marking.ts';

const NONE: PhotoFields = { flag: 0, stars: 0, trashed: false };
let photos: Map<string, PhotoFields>;
let clock: FakeClock;
let open: string | null;
let writes: number;
let marking: Marking;
beforeEach(() => {
  photos = new Map(['a', 'b'].map((id) => [id, NONE]));
  clock = new FakeClock(0);
  open = 'a';
  writes = 0;
  marking = new Marking({
    clock,
    marksOf: (ids) => new Map([...photos].filter(([id]) => ids.includes(id))),
    outbox: {
      set: (values) => {
        writes++;
        for (const [id, marks] of values) {
          photos.set(id, { ...NONE, ...photos.get(id), ...marks });
        }
      },
      idOf: (id) => (id === 'before' ? 'after' : id),
    },
    goTo: (id) => (open = id),
  });
});

test('pressing the same again takes it away, and flag and stars are apart', () => {
  assert.deepEqual(toggled({ flag: 1, stars: 3 }, { flag: 1 }), { flag: 0 });
  assert.deepEqual(toggled({ flag: 1, stars: 3 }, { flag: -1 }), { flag: -1 });
  assert.deepEqual(toggled({ flag: 1, stars: 3 }, { stars: 3 }), { stars: 0 });
  assert.deepEqual(toggled({ flag: 1, stars: 3 }, { stars: 2 }), { stars: 2 });
});

test('the keys', () => {
  const now = { flag: 1, stars: 3 } as const;
  assert.deepEqual(
    ['p', 'X', 'u', '5', '3', '0', '6', 'a', 'Enter', '12'].map((key) => marksForKey(key, now)),
    [
      { flag: 0 },
      { flag: -1 },
      { flag: 0 },
      { stars: 5 },
      { stars: 0 },
      { stars: 0 },
      ...[null, null, null, null],
    ],
  );
});

test('says what was done, for a moment', () => {
  const said = (marks: Partial<PhotoFields>) => {
    marking.mark(['a'], marks);
    return marking.hint.get().text;
  };
  assert.equal(said({ flag: 1 }), '保留');
  assert.equal(said({ flag: 0 }), '取消保留');
  assert.equal(said({ flag: -1 }), '淘汰');
  assert.equal(said({ flag: 0 }), '取消淘汰');
  assert.equal(said({ stars: 4 }), '4 顆星');
  assert.equal(said({ stars: 0 }), '取消星等');
  assert.deepEqual(marking.hint.get(), { text: '取消星等', canUndo: true });
  clock.advance(5000);
  assert.equal(marking.hint.get().text, null);
  assert.deepEqual(describeMarks({ flag: -1, stars: 2 }), ['淘汰', '2 顆星']);
  assert.deepEqual(describeMarks({ flag: 0, stars: 0 }), []);
});

test('what does not change anything is not written, and is nothing to undo', () => {
  marking.mark(['a'], { flag: 0 });
  marking.mark(['unknown'], { flag: 1 });
  assert.deepEqual([writes, marking.hint.get().text, marking.undo()], [0, null, false]);
});

test('undo brings back the last one, also when another photo is open', () => {
  photos.set('a', { ...NONE, flag: -1, stars: 2 });
  marking.mark(['a'], { flag: 1 });
  marking.mark(['a'], { stars: 5 });
  open = 'b';
  // The hint is gone, but the keys still do it.
  clock.advance(5000);
  assert.equal(marking.undo(), true);
  assert.deepEqual(photos.get('a'), { ...NONE, flag: 1, stars: 2 });
  assert.equal(open, 'a');
  assert.deepEqual(marking.hint.get(), { text: '已復原', canUndo: false });
  assert.equal(marking.undo(), false);
});

test('undo goes to the id that an imported photo has by now', () => {
  photos.set('before', { ...NONE, flag: 0, stars: 0 });
  marking.mark(['before'], { flag: 1 });
  marking.undo();
  assert.equal(open, 'after');
});

test('many photos: only when all of them have it, pressing it takes it away', () => {
  assert.deepEqual(toggled({}, { flag: 1 }), { flag: 1 });
  assert.deepEqual(toggled({ flag: -1 }, { flag: 1 }), { flag: 1 });
  assert.deepEqual(toggled({ flag: 1 }, { flag: 1 }), { flag: 0 });
  assert.deepEqual(marksForKey('3', { flag: 1 }), { stars: 3 });
  assert.deepEqual(marksForKey('3', { stars: 3 }), { stars: 0 });
  // `U` for photos without a flag has nothing to do, whatever their stars are.
  assert.equal(hasAll({ flag: 0, stars: 3 }, { flag: 0 }), true);
  assert.equal(hasAll({ stars: 3 }, { flag: 0 }), false);
});

test('many photos are one change, and undo brings back what each of them had', () => {
  photos = new Map([
    ['a', { ...NONE, flag: 1, stars: 3 }],
    ['b', { ...NONE, flag: 0, stars: 5 }],
    ['c', { ...NONE, flag: -1, stars: 0 }],
    ['d', { ...NONE, flag: 0, stars: 0 }],
  ]);
  open = 'd';
  marking.mark(['a', 'b', 'c'], { flag: -1 });
  assert.equal(writes, 1);
  assert.deepEqual(
    [...photos.values()].map(({ flag }) => flag),
    [-1, -1, -1, 0],
  );
  // Also the one that had it before.
  assert.deepEqual(marking.hint.get(), { text: '淘汰 3 張', canUndo: true });
  // Something else that is said meanwhile stays.
  photos.set('b', { ...NONE, flag: -1, stars: 1 });
  assert.equal(marking.undo(), true);
  assert.equal(writes, 2);
  assert.deepEqual(
    [...photos.values()].map(({ flag, stars }) => [flag, stars]),
    [
      [1, 3],
      [0, 1],
      [-1, 0],
      [0, 0],
    ],
  );
  // Whoever looks at a photo by now stays there.
  assert.equal(open, 'd');
  assert.equal(marking.undo(), false);
});

test('says what many photos do not have anymore', () => {
  photos.set('a', { ...NONE, flag: 1, stars: 2 });
  photos.set('b', { ...NONE, flag: 1, stars: 0 });
  marking.mark(['a', 'b'], { flag: 0 });
  assert.equal(marking.hint.get().text, '取消保留 2 張');
  marking.undo();
  photos.set('b', { ...NONE, flag: -1, stars: 0 });
  marking.mark(['a', 'b'], { flag: 0 });
  assert.equal(marking.hint.get().text, '取消旗標 2 張');
  marking.mark(['a', 'b'], { stars: 0 });
  assert.equal(marking.hint.get().text, '取消星等 2 張');
});

test('deleting and giving back are steps like the others', () => {
  const texts: (string | null)[] = [];
  const mark = (ids: string[], trashed: boolean) => {
    marking.mark(ids, { trashed });
    texts.push(marking.hint.get().text);
  };
  photos.set('a', { ...NONE, flag: -1, stars: 2 });
  mark(['a'], true);
  open = 'b';
  marking.undo();
  assert.deepEqual([photos.get('a'), open], [{ ...NONE, flag: -1, stars: 2 }, 'a']);
  mark(['a', 'b'], true);
  mark(['a', 'b'], false);
  mark(['a'], true);
  mark(['a'], false);
  assert.deepEqual(texts, [
    '已移到垃圾桶',
    '已移到垃圾桶 2 張',
    '已救回 2 張',
    '已移到垃圾桶',
    '已救回',
  ]);
});

test('nothing of an erased photo can be taken back', () => {
  marking.mark(['a', 'b'], { trashed: true });
  marking.forget(['b']);
  assert.equal(marking.undo(), true);
  assert.deepEqual([photos.get('a')?.trashed, photos.get('b')?.trashed], [false, true]);
  marking.mark(['a'], { trashed: true });
  marking.forget(['a']);
  assert.deepEqual(marking.hint.get(), { text: null, canUndo: false });
  assert.equal(marking.undo(), false);
});
