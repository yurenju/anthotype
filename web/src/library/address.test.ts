// The history of a browser, as far as address.ts uses it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  address,
  closeNext,
  closePhoto,
  followAddress,
  openPhoto,
  switchPhoto,
  togglePanel,
} from './address.ts';

const [A, B] = ['1', '2'].map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`) as [
  string,
  string,
];

class FakeHistory extends EventTarget {
  entries: { state: unknown; hash: string }[];
  at = 0;
  readonly location: { pathname: string; search: string; readonly hash: string };

  constructor(hash: string) {
    super();
    this.entries = [{ state: null, hash }];
    const current = () => this.entries[this.at]?.hash ?? '';
    this.location = {
      ...{ pathname: '/', search: '' },
      get hash() {
        return current();
      },
    } as FakeHistory['location'];
    Object.defineProperty(this.location, 'hash', { get: current });
  }
  get state() {
    return this.entries[this.at]?.state ?? null;
  }
  #entryOf = (state: unknown, url?: string) => ({
    // Browsers keep a copy.
    state: structuredClone(state),
    hash:
      url === undefined ? this.location.hash : url.includes('#') ? url.slice(url.indexOf('#')) : '',
  });
  pushState(state: unknown, _: string, url?: string) {
    this.entries.splice(++this.at, Number.POSITIVE_INFINITY, this.#entryOf(state, url));
  }
  replaceState(state: unknown, _: string, url?: string) {
    this.entries[this.at] = this.#entryOf(state, url);
  }
  /** It happens a moment later. */
  go(steps: number) {
    setImmediate(() => {
      this.at += steps;
      assert.ok(this.at >= 0, 'this leaves the page');
      this.dispatchEvent(new Event('popstate'));
    });
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function visit(hash = '') {
  const history = new FakeHistory(hash);
  Object.assign(globalThis, {
    history,
    location: history.location,
    addEventListener: history.addEventListener.bind(history),
  });
  address.set({ photo: null, panel: null });
  followAddress();
  return history;
}

test('the same button closes its panel, and the other one replaces it', async () => {
  const history = visit(`#photo=${A}`);
  assert.deepEqual(address.get(), { photo: A, panel: null });
  togglePanel('info');
  togglePanel('original');
  assert.deepEqual(address.get(), { photo: A, panel: 'original' });
  // One step back closes the panel, not one step for each.
  assert.equal(history.entries.length, 2);
  togglePanel('original');
  await settle();
  assert.deepEqual(address.get(), { photo: A, panel: null });
});

test('a page that was opened with a photo goes to the grid when it closes', async () => {
  const history = visit(`#photo=${A}`);
  togglePanel('info');
  closePhoto();
  await settle();
  assert.deepEqual(address.get(), { photo: null, panel: null });
  assert.equal(history.location.hash, '');
});

test('going back closes the panel first and then the photo, also when pressed twice', async () => {
  const history = visit();
  openPhoto(A);
  togglePanel('info');
  closeNext();
  closeNext();
  await settle();
  assert.deepEqual(address.get(), { photo: A, panel: null });
  closeNext();
  closeNext();
  await settle();
  assert.deepEqual(address.get(), { photo: null, panel: null });
  assert.equal(history.at, 0);
});

test('the photo that was shown last counts, whatever an older entry says', async () => {
  const history = visit();
  openPhoto(A);
  togglePanel('info');
  switchPhoto(B);
  closeNext();
  await settle();
  assert.deepEqual(address.get(), { photo: B, panel: null });
  assert.equal(history.location.hash, `#photo=${B}`);
});

test('an address that is no photo opens nothing', () => {
  visit('#photo=something');
  assert.equal(address.get().photo, null);
});
