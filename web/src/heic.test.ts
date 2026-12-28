import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { heicCacheName, isHeic, loadHeicDecoder } from './heic.ts';
import { FakeCache, PROGRAM } from './offline/testing/browser.ts';

const fileOf = (text: string) =>
  new Blob([Uint8Array.from(text, (character) => character.charCodeAt(0))]);

test('the content tells what a HEIC is', async () => {
  for (const [start, expected] of [
    ['\0\0\0\x18ftypheic\0\0\0\0mif1heic', true],
    ['\0\0\0\x18ftypmif1\0\0\0\0mif1heic', true],
    ['\0\0\0\x18ftypmif1\0\0\0\0mif1avif', false],
    // The next part is not a brand anymore.
    ['\0\0\0\x14ftypmif1\0\0\0\0mif1avif', true],
    ['\0\0\0\x18ftypavif\0\0\0\0mif1avif', false],
    ['\0\0\0\x18ftypcrx \0\0\0\x01crx isom', false],
    ['\xff\xd8\xff\xe1', false],
    ['', false],
  ] as const) {
    assert.equal(await isHeic(fileOf(start)), expected, JSON.stringify(start));
  }
});

const DECODER = 'https://photos.test/assets/web-heic_bg-1.wasm';

let cache = new FakeCache();
let requests: string[] = [];
let answer = () => new Response(PROGRAM);
const around = {
  caches: {
    open: async (name: string) => {
      assert.equal(name, 'anthotype-heic https://photos.test/assets/');
      return cache as unknown as Cache;
    },
  },
  fetch: async (address: string) => {
    requests.push(address);
    return answer();
  },
};
beforeEach((t) => {
  if ('mock' in t) t.mock.method(console, 'warn', () => {});
  cache = new FakeCache();
  requests = [];
  answer = () => new Response(PROGRAM);
});

test('the decoder is downloaded once', async () => {
  assert.ok((await loadHeicDecoder(DECODER, around)) instanceof WebAssembly.Module);
  answer = () => {
    throw new TypeError('Failed to fetch');
  };
  assert.ok((await loadHeicDecoder(DECODER, around)) instanceof WebAssembly.Module);
  assert.deepEqual(requests, [DECODER]);
});

test('without it and without a network, there is an error, and the next try can work', async () => {
  for (const problem of [
    () => {
      throw new TypeError('Failed to fetch');
    },
    () => new Response('', { status: 404 }),
    () => new Response('<!doctype html>'),
  ]) {
    answer = problem;
    await assert.rejects(loadHeicDecoder(DECODER, around));
  }
  answer = () => new Response(PROGRAM);
  assert.ok(await loadHeicDecoder(DECODER, around));
});

test('a device that keeps nothing can still use it', async () => {
  cache.isFull = true;
  assert.ok(await loadHeicDecoder(DECODER, around));
  const caches = { open: () => Promise.reject(new Error('private window')) };
  assert.ok(await loadHeicDecoder(DECODER, { ...around, caches }));
});

test('what is kept but cannot be used is downloaded again', async () => {
  await cache.put(DECODER, new Response('<!doctype html>'));
  assert.ok(await loadHeicDecoder(DECODER, around));
  assert.ok(await loadHeicDecoder(DECODER, around));
  assert.deepEqual(requests, [DECODER]);
  cache.match = () => Promise.reject(new Error('broken'));
  assert.ok(await loadHeicDecoder(DECODER, around));
});

test('only the last two versions stay', async () => {
  const versions = [1, 2, 3].map((id) => DECODER.replace('-1', `-${id}`));
  for (const version of versions) await loadHeicDecoder(version, around);
  const kept = await Promise.all(versions.map((version) => cache.match(version)));
  assert.deepEqual(kept.map(Boolean), [false, true, true]);
  // Two tabs download the same one at the same time.
  const [, second = '', third = ''] = versions;
  cache = new FakeCache();
  await loadHeicDecoder(second, around);
  await Promise.all([loadHeicDecoder(third, around), loadHeicDecoder(third, around)]);
  assert.ok(await cache.match(second));
  assert.notEqual(heicCacheName(DECODER), heicCacheName('https://photos.test/copy/assets/a'));
});
