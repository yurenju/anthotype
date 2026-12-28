// How an original comes to this page, and what can go wrong on the way.
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { ok } from '../../../shared/result.ts';
import { tryReceive } from '../cloud/api.ts';
import { refusal } from '../import/testing/cloud.ts';
import { tryFetchOriginal } from './original.ts';

afterEach(() => mock.restoreAll());

/** Whether the cloud says that it has the original, and what it sends. */
async function fetchIt(stored: boolean, answer: () => Response, signal?: AbortSignal) {
  const asked = mock.method(globalThis, 'fetch', async () => answer());
  const seen: number[] = [];
  const result = await tryFetchOriginal(
    { tryApi: async () => ok({ files: [{ hash: 'abc', stored }] } as never), tryReceive },
    'photo',
    { hash: 'abc', name: 'a.dng', size: 6 },
    (bytes) => seen.push(bytes),
    signal ?? new AbortController().signal,
  );
  return { result, seen, paths: asked.mock.calls.map(({ arguments: [path] }) => path as unknown) };
}
const problemOf = ({ result }: Awaited<ReturnType<typeof fetchIt>>) =>
  result.ok ? null : result.error.code;

/** Sends these pieces, and then ends or breaks. */
const pieces = (texts: string[], isBroken = false) => {
  const left = texts.map((text) => new TextEncoder().encode(text));
  return new Response(
    new ReadableStream({
      pull(controller) {
        const next = left.shift();
        if (next) controller.enqueue(next);
        else if (isBroken) controller.error(new TypeError('network error'));
        else controller.close();
      },
    }),
  );
};

test('it arrives with its name, and says how far it is', async () => {
  const fetched = await fetchIt(true, () => pieces(['abc', 'def']));
  assert.ok(fetched.result.ok);
  assert.equal(await fetched.result.value.text(), 'abcdef');
  assert.equal(fetched.result.value.name, 'a.dng');
  assert.deepEqual(fetched.seen, [3, 6]);
  assert.deepEqual(fetched.paths, ['/api/files/abc']);
});

test('a connection that breaks on the way, and a file that ends too early', async () => {
  assert.equal(problemOf(await fetchIt(true, () => pieces(['abc'], true))), 'OFFLINE');
  assert.equal(problemOf(await fetchIt(true, () => pieces(['abc']))), 'ORIGINAL_CORRUPT');
});

test('a refusal of the cloud keeps its reason', async () => {
  const refused = await fetchIt(true, () => refusal('STORAGE_FAILED', 503));
  assert.equal(problemOf(refused), 'STORAGE_FAILED');
  const limit = await fetchIt(true, () => new Response('error 1027', { status: 429 }));
  assert.equal(problemOf(limit), 'CLOUD_UNAVAILABLE');
});

test('an original that only another device has is not asked for', async () => {
  const waiting = await fetchIt(false, () => pieces([]));
  assert.equal(problemOf(waiting), 'ORIGINAL_ELSEWHERE');
  assert.deepEqual(waiting.paths, []);
});
