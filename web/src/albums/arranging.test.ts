import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Marking } from '../library/marking.ts';
import { FakeClock } from '../testing/clock.ts';
import type { Album } from './albums.ts';
import { Arranging } from './arranging.ts';
import { albumOf, type AlbumValues } from './own.ts';

let albums: Map<string, Album & { deleted?: boolean }>;
let recent: string[];
let writes: number;
let marking: Marking;
let arranging: Arranging;
beforeEach(() => {
  albums = new Map([['trip', { id: 'trip', name: '花蓮', photos: new Set(['a']) }]]);
  recent = [];
  writes = 0;
  marking = new Marking({
    clock: new FakeClock(0),
    marksOf: (ids) => new Map(ids.map((id) => [id, { flag: 0, stars: 0, trashed: false }])),
    outbox: { set: () => {}, idOf: (id) => id },
    goTo: () => assert.fail('nobody has marked this photo'),
  });
  arranging = new Arranging({
    albumOf: (id) => albums.get(id),
    outbox: {
      set: (values: ReadonlyMap<string, AlbumValues>) => {
        writes++;
        for (const [key, fields] of values) {
          const id = albumOf(key);
          if (id !== null) {
            albums.set(id, {
              ...{ id, name: '', photos: new Set() },
              ...albums.get(id),
              ...fields,
            });
            continue;
          }
          for (const [album, isIn] of Object.entries(fields)) {
            const own = albums.get(album);
            const photos = new Set(own?.photos);
            if (isIn) photos.add(key);
            else photos.delete(key);
            albums.set(album, { ...{ id: album, name: '' }, ...own, photos });
          }
        }
      },
    },
    did: marking.did,
    recent: { get: () => recent, set: (ids) => (recent = ids) },
    newId: () => `new ${writes}`,
  });
});
const photosOf = (id: string) => [...(albums.get(id)?.photos ?? [])].toSorted();
const hint = () => marking.hint.get().text;

test('taking it back only moves the photos that were really moved', () => {
  arranging.put('trip', ['a', 'b', 'c']);
  assert.deepEqual([photosOf('trip'), hint()], [['a', 'b', 'c'], '已放進「花蓮」 2 張']);
  assert.equal(marking.undo(), true);
  // It was there before.
  assert.deepEqual([photosOf('trip'), hint()], [['a'], '已復原']);

  arranging.takeOut('trip', ['a', 'b']);
  assert.deepEqual([photosOf('trip'), hint()], [[], '已移出「花蓮」']);
  marking.undo();
  assert.deepEqual(photosOf('trip'), ['a']);
  // Only once.
  assert.equal(marking.undo(), false);
});

test('a new album has its photos at once, and taking it back leaves none', () => {
  arranging.create('街頭', ['a', 'b']);
  assert.equal(writes, 1);
  assert.deepEqual([photosOf('new 0'), hint()], [['a', 'b'], '已放進「街頭」 2 張']);
  marking.undo();
  assert.equal(albums.get('new 0')?.deleted, true);
  assert.deepEqual(photosOf('trip'), ['a']);
});

test('nothing to do writes nothing, and leaves the last step to take back', () => {
  arranging.put('trip', ['b']);
  arranging.put('trip', ['a', 'b']);
  arranging.takeOut('trip', ['c']);
  // Another device has just deleted it.
  arranging.put('gone', ['a']);
  assert.equal(writes, 1);
  marking.undo();
  assert.deepEqual(photosOf('trip'), ['a']);
});

test('one step is taken back at a time, whether it was a mark or an album', () => {
  arranging.put('trip', ['b']);
  marking.mark(['a', 'b'], { flag: 1 });
  assert.equal(marking.undo(), true);
  assert.deepEqual(photosOf('trip'), ['a', 'b']);
  assert.equal(marking.undo(), false);
  marking.mark(['a', 'b'], { flag: 1 });
  arranging.takeOut('trip', ['b']);
  // Photos that are gone for good have nothing to do with it.
  marking.forget(['a', 'b']);
  assert.equal(marking.undo(), true);
  assert.deepEqual(photosOf('trip'), ['a', 'b']);
});

test('remembers what was used last, once each', () => {
  albums.set('street', { id: 'street', name: '街頭', photos: new Set() });
  arranging.put('street', ['a']);
  arranging.put('trip', ['b']);
  arranging.put('street', ['c']);
  arranging.takeOut('trip', ['a']);
  assert.deepEqual(recent, ['street', 'trip']);
  for (let i = 0; i < 40; i++) arranging.create('花蓮', ['a']);
  assert.equal(recent.length, 20);
  assert.equal(recent[0], 'new 43');
});
