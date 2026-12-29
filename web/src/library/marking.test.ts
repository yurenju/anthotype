import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { PhotoFields } from '../../../shared/library.ts';
import { FakeClock } from '../testing/clock.ts';
import { describeMarks, Marking, marksForKey, toggled } from './marking.ts';

let photos: Map<string, PhotoFields>;
let clock: FakeClock;
let open: string | null;
let writes: number;
let marking: Marking;
beforeEach(() => {
  photos = new Map(['a', 'b'].map((id) => [id, { flag: 0, stars: 0 }]));
  clock = new FakeClock(0);
  open = 'a';
  writes = 0;
  marking = new Marking({
    clock,
    marksOf: (id) => photos.get(id) ?? null,
    outbox: {
      set: (values) => {
        writes++;
        for (const [id, marks] of values) {
          photos.set(id, { flag: 0, stars: 0, ...photos.get(id), ...marks });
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
    marking.mark('a', marks);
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
  marking.mark('a', { flag: 0 });
  marking.mark('unknown', { flag: 1 });
  assert.deepEqual([writes, marking.hint.get().text, marking.undo()], [0, null, false]);
});

test('undo brings back the last one, also when another photo is open', () => {
  photos.set('a', { flag: -1, stars: 2 });
  marking.mark('a', { flag: 1 });
  marking.mark('a', { stars: 5 });
  open = 'b';
  // The hint is gone, but the keys still do it.
  clock.advance(5000);
  assert.equal(marking.undo(), true);
  assert.deepEqual(photos.get('a'), { flag: 1, stars: 2 });
  assert.equal(open, 'a');
  assert.deepEqual(marking.hint.get(), { text: '已復原', canUndo: false });
  assert.equal(marking.undo(), false);
});

test('undo goes to the id that an imported photo has by now', () => {
  photos.set('before', { flag: 0, stars: 0 });
  marking.mark('before', { flag: 1 });
  marking.undo();
  assert.equal(open, 'after');
});
