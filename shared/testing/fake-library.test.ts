import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeLibrary } from './fake-library.ts';

test('the made-up library covers twenty years with uneven days and is always the same', () => {
  const library = createFakeLibrary();
  assert.equal(library.photos.length, 22_000);
  const years = new Set(library.photos.map(({ takenAt }) => new Date(takenAt).getUTCFullYear()));
  assert.equal(years.size, 20);
  const days = Map.groupBy(library.photos, ({ takenAt }) => Math.floor(takenAt / 86_400_000));
  const sizes = [...days.values()].map((photos) => photos.length);
  assert.ok(Math.min(...sizes) === 1 && Math.max(...sizes) > 200);
  assert.equal(new Set(library.photos.map(({ id }) => id)).size, 22_000);
  assert.deepEqual(createFakeLibrary({ photos: 50 }), createFakeLibrary({ photos: 50 }));
});
