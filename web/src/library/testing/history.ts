// The history of a browser, as far as address.ts uses it.
import assert from 'node:assert/strict';
import { address, followAddress } from '../address.ts';

export class FakeHistory extends EventTarget {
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

/** Without the selection, which only the grid has. */
export const openNow = () => {
  const { photo, panel } = address.get();
  return { photo, panel };
};

/** Opens the page at this address. */
export function visit(hash = '') {
  const history = new FakeHistory(hash);
  Object.assign(globalThis, {
    history,
    location: history.location,
    addEventListener: history.addEventListener.bind(history),
  });
  address.set({ photo: null, panel: null, isSelecting: false });
  followAddress();
  return history;
}
