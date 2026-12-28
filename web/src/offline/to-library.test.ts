import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { FakeClock } from '../testing/clock.ts';
import { ToLibrary } from './to-library.ts';

const settled = () => new Promise((resolve) => setImmediate(resolve));

let clock: FakeClock;
let server: 'there' | 'offline' | 'silent';
let isFree: boolean;
let done: string[];
let change: () => void;
let page: ToLibrary;
beforeEach(() => {
  mock.method(console, 'warn', () => {});
  clock = new FakeClock(0);
  server = 'there';
  isFree = true;
  done = [];
  change = () => {};
  page = new ToLibrary({
    isReachable: async () => {
      done.push('ask');
      if (server === 'silent') return new Promise(() => {});
      if (server === 'offline') throw new TypeError('Failed to fetch');
      return true;
    },
    keepPage: async () => done.push('keep'),
    go: () => void done.push('go'),
    isFree: () => isFree,
    onChange: (work) => (change = work),
    clock,
  });
});

test('with a network, the edit page leads to the library', async () => {
  assert.equal(await page.tryGo(), true);
  assert.deepEqual(done, ['ask', 'keep', 'go']);
});

test('without a network, it stays', async () => {
  server = 'offline';
  assert.equal(await page.tryGo(), false);
  assert.deepEqual(done, ['ask']);
});

test('nobody waits long for a server that does not answer', async () => {
  server = 'silent';
  const going = page.tryGo();
  clock.advance(3000);
  assert.equal(await going, false);
});

test('when the network is back, it goes to the library unless a photo is open', async () => {
  page.watch();
  isFree = false;
  change();
  await settled();
  assert.deepEqual(done, []);
  isFree = true;
  change();
  await settled();
  assert.deepEqual(done, ['ask', 'keep', 'go']);
});

test('a photo that is opened while the server is asked stays open', async () => {
  page.watch();
  change();
  isFree = false;
  await settled();
  assert.deepEqual(done, ['ask', 'keep']);
});

test('the network may come back while it is still asking', async () => {
  page.watch();
  server = 'silent';
  change();
  server = 'there';
  change();
  clock.advance(3000);
  await settled();
  assert.deepEqual(done, ['ask', 'ask', 'keep', 'go']);
});
