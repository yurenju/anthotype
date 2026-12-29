import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readPieces } from './pieces.ts';

/** Its content arrives in chunks of these sizes, whatever it says its size is. */
function arriving(chunks: number[], size = chunks.reduce((sum, chunk) => sum + chunk, 0)) {
  let opened = 0;
  let next = 0;
  let isCancelled = false;
  const stream = () => {
    opened++;
    const waiting = chunks.map((chunk) => Uint8Array.from({ length: chunk }, () => next++ % 251));
    return new ReadableStream({
      pull(controller) {
        const chunk = waiting.shift();
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
      cancel: () => void (isCancelled = true),
    });
  };
  const file = { size, stream } as unknown as Blob;
  return { file, opened: () => opened, isCancelled: () => isCancelled };
}
async function read(file: Blob, size: number): Promise<number[][]> {
  const pieces: number[][] = [];
  for await (const piece of readPieces(file, size)) pieces.push([...piece]);
  return pieces;
}

test('gives the whole file in order, however it arrives, and opens it once', async () => {
  for (const chunks of [[10], [3, 3, 4], [1, 9], [4, 4, 2], [8, 2]]) {
    const { file, opened } = arriving(chunks);
    assert.deepEqual(await read(file, 4), [
      [0, 1, 2, 3],
      [4, 5, 6, 7],
      [8, 9],
    ]);
    assert.equal(opened(), 1);
  }
  assert.deepEqual(await read(arriving([4, 4]).file, 4), [
    [0, 1, 2, 3],
    [4, 5, 6, 7],
  ]);
  assert.deepEqual(await read(new Blob([]), 4), []);
});

test('a file that has another size by now, or is gone, cannot be read', async () => {
  const unreadable = { code: 'FILE_UNREADABLE' };
  await assert.rejects(read(arriving([5], 10).file, 4), unreadable);
  await assert.rejects(read(arriving([5, 7], 10).file, 4), unreadable);
  const gone = new ReadableStream({ pull: () => Promise.reject(new Error('no card')) });
  const file = { size: 10, stream: () => gone } as unknown as Blob;
  await assert.rejects(read(file, 4), unreadable);
});

test('stops reading when the disk is full', async () => {
  const { file, isCancelled } = arriving([4, 4, 4]);
  for await (const _ of readPieces(file, 4)) break;
  assert.equal(isCancelled(), true);
});
