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
let left: string[];
let backAt: string[];
let marking: Marking;
let arranging: Arranging;
beforeEach(() => {
  albums = new Map([['trip', { id: 'trip', name: '花蓮', photos: new Set(['a']), cover: null }]]);
  left = [];
  backAt = [];
  recent = [];
  writes = 0;
  marking = new Marking({
    clock: new FakeClock(0),
    marksOf: (ids) => new Map(ids.map((id) => [id, { flag: 0, stars: 0, trashed: false }])),
    outbox: { set: () => {}, idOf: (id) => id },
    goTo: (id) => backAt.push(id),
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
              ...{ id, name: '', photos: new Set(), cover: null },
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
            albums.set(album, { ...{ id: album, name: '', cover: null }, ...own, photos });
          }
        }
      },
    },
    did: marking.did,
    leave: (id) => left.push(id),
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

test('taking back what was done with one photo leads back to it, and not to one of many', () => {
  const steps = [
    () => arranging.takeOut('trip', ['a']),
    () => arranging.setCover('trip', 'a'),
    () => arranging.create('台東', ['a']),
    // They were chosen in the grid, although only one of them has moved.
    () => arranging.put('trip', ['a', 'b']),
    () => arranging.rename('trip', '台東'),
  ];
  const places = steps.map((step) => {
    backAt = [];
    step();
    marking.undo();
    return backAt;
  });
  assert.deepEqual(places, [['a'], ['a'], ['a'], [], []]);
});

test('an album without photos can be made first, and taking it back leaves it', () => {
  arranging.create('台東', []);
  assert.deepEqual([albums.get('new 0')?.name, hint()], ['台東', '已建立「台東」']);
  assert.deepEqual(left, []);
  marking.undo();
  assert.equal(albums.get('new 0')?.deleted, true);
  assert.deepEqual(left, ['new 0']);
});

test('taking back a name brings back the one from before, and nothing else', () => {
  arranging.rename('trip', '台東');
  assert.deepEqual([albums.get('trip')?.name, hint()], ['台東', '已改名稱']);
  // Someone else puts one in meanwhile.
  albums.set('trip', { ...(albums.get('trip') as Album), photos: new Set(['a', 'z']) });
  marking.undo();
  assert.equal(albums.get('trip')?.name, '花蓮');
  assert.deepEqual(photosOf('trip'), ['a', 'z']);
  writes = 0;
  arranging.rename('trip', '花蓮');
  arranging.rename('gone', '台東');
  assert.equal(writes, 0);
});

test('taking back a deleted album gives back its photos and its cover', () => {
  arranging.setCover('trip', 'a');
  arranging.remove('trip');
  assert.equal(albums.get('trip')?.deleted, true);
  assert.deepEqual([left, hint()], [['trip'], '已刪除「花蓮」']);
  marking.undo();
  const { deleted, cover } = albums.get('trip') ?? {};
  assert.deepEqual([deleted, cover, photosOf('trip')], [false, 'a', ['a']]);
  // The photos are not touched, and whoever deletes nothing hears nothing.
  writes = 0;
  arranging.remove('gone');
  assert.equal(writes, 0);
});

test('taking back a cover brings back the one from before, also when nobody had chosen one', () => {
  arranging.put('trip', ['b']);
  arranging.setCover('trip', 'a');
  assert.deepEqual([albums.get('trip')?.cover, hint()], ['a', '已設成封面']);
  arranging.setCover('trip', 'b');
  marking.undo();
  assert.equal(albums.get('trip')?.cover, 'a');
  albums.set('trip', { ...(albums.get('trip') as Album), cover: null });
  arranging.setCover('trip', 'b');
  marking.undo();
  assert.equal(albums.get('trip')?.cover, null);
  // One that is not in the album stands for nothing.
  writes = 0;
  arranging.setCover('trip', 'c');
  arranging.setCover('gone', 'a');
  assert.equal(writes, 0);
});

test('remembers what was used last, once each', () => {
  albums.set('street', { id: 'street', name: '街頭', photos: new Set(), cover: null });
  arranging.put('street', ['a']);
  arranging.put('trip', ['b']);
  arranging.put('street', ['c']);
  arranging.takeOut('trip', ['a']);
  assert.deepEqual(recent, ['street', 'trip']);
  for (let i = 0; i < 40; i++) arranging.create('花蓮', ['a']);
  assert.equal(recent.length, 20);
  assert.equal(recent[0], 'new 43');
});
