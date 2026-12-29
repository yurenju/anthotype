import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeLibrary, RATIOS } from './fake-library.ts';

test('the made-up library covers twenty years with uneven days and is always the same', () => {
  const library = createFakeLibrary();
  assert.equal(library.photos.length, 22_000);
  const years = new Set(library.photos.map(({ takenAt }) => new Date(takenAt).getUTCFullYear()));
  assert.equal(years.size, 20);
  const days = Map.groupBy(library.photos, ({ takenAt }) => Math.floor(takenAt / 86_400_000));
  const sizes = [...days.values()].map((photos) => photos.length);
  assert.ok(Math.min(...sizes) === 1 && Math.max(...sizes) > 200);
  assert.equal(new Set(library.photos.map(({ id }) => id)).size, 22_000);
  const ratios = new Set(
    library.photos.map(({ ratio }) => ratio).filter((ratio) => ratio !== null),
  );
  assert.deepEqual(ratios, new Set(RATIOS));
  assert.deepEqual(createFakeLibrary({ photos: 50 }), createFakeLibrary({ photos: 50 }));
});

test('albums hold photos of the library, and every change has its own number', () => {
  const { photos, albums, albumPhotos } = createFakeLibrary({ photos: 500, albums: 5 });
  assert.equal(albums.length, 5);
  const ids = new Set(photos.map(({ id }) => id));
  assert.ok(albumPhotos.length > 0 && albumPhotos.every(({ photo }) => ids.has(photo)));
  const changes = [...photos, ...albums, ...albumPhotos].map(({ change }) => change);
  assert.equal(new Set(changes).size, changes.length);
  assert.equal(Math.max(...changes), changes.length);
});
