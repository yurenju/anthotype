import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openPicture } from './picture.ts';

const file = new Blob(['content'], { type: '' });

function programs() {
  const used: string[] = [];
  return {
    used,
    develop: async () => {
      used.push('develop');
      return { image: { width: 6, height: 4 }, width: 6000, height: 4000 };
    },
    decodeTiff: async () => {
      used.push('decodeTiff');
      return { png: new Uint8Array([1, 2]), width: 900, height: 600 };
    },
    read: async ({ type }: Blob) => {
      used.push(`read ${type}`);
      return { width: 90, height: 60 };
    },
    ready: () => void used.push('ready'),
  };
}

// What comes out of it is tested in crates/raw/tests/tiff.rs.
test('a TIFF needs our decoder, although it is no RAW', async () => {
  const all = programs();
  const { image, width, height } = await openPicture({ kind: 'tiff', file }, all);
  assert.deepEqual(all.used, ['decodeTiff', 'read image/png']);
  assert.deepEqual([image.width, width, height], [90, 900, 600]);
});

test('a HEIC is developed, whatever its name is', async () => {
  const file = new Blob(['\0\0\0\x18ftypheic\0\0\0\0mif1heic']);
  for (const kind of ['jpeg', 'other'] as const) {
    const all = programs();
    assert.equal((await openPicture({ kind, file }, all)).width, 6000);
    assert.deepEqual(all.used, ['develop']);
  }
});

test('a RAW needs the engine, and everything else only the browser', async () => {
  const raw = programs();
  assert.equal((await openPicture({ kind: 'raw', file }, raw)).width, 6000);
  assert.deepEqual(raw.used, ['develop']);
  for (const kind of ['jpeg', 'other'] as const) {
    const all = programs();
    assert.equal((await openPicture({ kind, file }, all)).width, 90);
    assert.deepEqual(all.used, ['ready', 'read ']);
  }
});
