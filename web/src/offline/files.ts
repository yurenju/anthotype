// What runs in the service worker, so that the page opens without a network:
// the library, or the edit page on hosts without one. The events are connected
// in worker.ts.
//
// - Every version of the page has its own cache. A version is only used when
//   all of its files are there.
// - A new version is stored while the old one is in use. The browser starts it
//   when no page uses the old one anymore, and then the old files go.
// - The decoder for HEIC is not among them. Once someone has needed it, every
//   version brings its own, see ../heic.ts.
// - Everything else, such as the API and the photos, is not touched.
// - Before the library could be installed, the edit page had a worker of its
//   own for `./edit`. The browser gives that one this program as well, and it
//   goes as soon as this one can do everything, see offline.ts.

import { downloadHeicDecoder, heicCacheName } from '../heic.ts';
import { OLD_PAGE } from './old-page.ts';

/** One build of the page. Addresses are relative to the folder of the worker. */
export interface Version {
  id: string;
  /** Where the page can be opened. The first one is where it is loaded from. */
  pages: string[];
  /** Files that the page names itself. Without them, it is the page of another version. */
  named: string[];
  /** Everything that the page may load. The names change with the content. */
  files: string[];
  /** The decoder for HEIC, which only some people need. */
  heic: string;
}

/** From the page. The answer is whether it worked. */
export type Message =
  /** Store what is missing, and take care of the pages that are open. */
  | 'prepare'
  /**
   * Start now instead of waiting, unless another page still needs the old
   * version, or the page that asks has stopped waiting for it.
   */
  | { switchBefore: number }
  /**
   * Start now, although pages still use the old version. So many of them have
   * said that they lose nothing. With any other page, it does not start.
   */
  | { switchWith: number };

export interface FilesSurroundings {
  /** Where the worker is. */
  address: string;
  /** All pages below are pages of this worker. */
  scope: string;
  caches: Pick<CacheStorage, 'open' | 'keys' | 'delete' | 'match'>;
  fetch: (address: string, options?: RequestInit) => Promise<Response>;
  /** All open pages. `isMine`: this worker takes care of it, and no other one. */
  listPages: () => Promise<{ address: string; isMine: boolean }[]>;
  claimPages: () => Promise<void>;
  skipWaiting: () => Promise<void>;
  now(): number;
}

/** Other pages on the same host may have caches, too. */
const PREFIX = 'anthotype-edit';
/** Some servers say that a file depends on headers. The names are enough. */
const ANY_HEADERS = { ignoreVary: true };

/** Whether a cache has a part of the page in this folder, also of the edit page from before. */
export const isProgramCache = (name: string, folder: string): boolean =>
  ['', OLD_PAGE].some((page) => name.startsWith(`${PREFIX} ${folder}${page} `)) ||
  name === heicCacheName(`${folder}assets/`);

export class OfflineFiles {
  readonly #around: FilesSurroundings;
  /** Another copy of this page on the same host has its own files. */
  readonly #prefix: string;
  readonly #cache: string;
  readonly #page: string;
  readonly #pages: Set<string>;
  readonly #files: Set<string>;
  readonly #named: string[];
  readonly #heic: string;

  constructor(version: Version, around: FilesSurroundings) {
    const locate = (file: string) => new URL(file, around.address).href;
    this.#around = around;
    this.#prefix = `${PREFIX} ${around.scope} `;
    this.#cache = this.#prefix + version.id;
    this.#page = locate(version.pages[0] ?? '');
    this.#pages = new Set(version.pages.map(locate));
    this.#files = new Set(version.files.map(locate));
    this.#named = version.named;
    this.#heic = locate(version.heic);
  }

  /** Stores what is missing. Throws when something could not be stored. */
  async store(): Promise<void> {
    const cache = await this.#around.caches.open(this.#cache);
    if (await this.#lacksHeic()) await this.#storeHeic();
    await Promise.all(
      [this.#page, ...this.#files].map(async (address) => {
        if (await cache.match(address, ANY_HEADERS)) return;
        await cache.put(address, await this.#load(address));
      }),
    );
  }

  /** Null when nobody has opened a HEIC on this device. */
  async #heicCache(): Promise<Cache | null> {
    const { caches } = this.#around;
    const name = heicCacheName(this.#heic);
    return (await caches.keys()).includes(name) ? caches.open(name) : null;
  }

  /** Only the one of another version is there. */
  async #lacksHeic(): Promise<boolean> {
    const cache = await this.#heicCache();
    if (!cache || (await cache.keys()).length === 0) return false;
    return !(await cache.match(this.#heic, ANY_HEADERS));
  }

  async #storeHeic(): Promise<void> {
    const cache = await this.#heicCache();
    const { answer } = await downloadHeicDecoder(this.#heic, this.#around.fetch);
    await cache?.put(this.#heic, this.#check(this.#heic, answer));
  }

  async #load(address: string): Promise<Response> {
    const { caches, fetch } = this.#around;
    if (this.#files.has(address)) {
      // The large ones rarely change, and the version before may have them.
      const known = await caches.match(address, ANY_HEADERS);
      return known ?? this.#check(address, await fetch(address));
    }
    const page = this.#check(address, await fetch(address, { cache: 'no-store' }));
    const text = await page.clone().text();
    if (this.#named.every((file) => text.includes(file))) return page;
    throw new Error('the page belongs to another version');
  }

  #check(address: string, response: Response): Response {
    // Browsers refuse to open a page with an answer from somewhere else.
    if (response.ok && !response.redirected) return response;
    throw new Error(`${address} answered with ${response.status}`);
  }

  async #isComplete(): Promise<boolean> {
    if (await this.#lacksHeic()) return false;
    const cache = await this.#around.caches.open(this.#cache);
    const found = await Promise.all(
      [this.#page, ...this.#files].map((address) => cache.match(address, ANY_HEADERS)),
    );
    return found.every(Boolean);
  }

  /** Nothing uses the older versions anymore. */
  async start(): Promise<void> {
    const { caches, claimPages } = this.#around;
    const names = await caches.keys();
    const old = names.filter((name) => name.startsWith(this.#prefix) && name !== this.#cache);
    await Promise.all(old.map((name) => caches.delete(name)));
    // Someone may have opened the first HEIC while this version was waiting. Then the
    // old decoder stays as a sign that the new one is needed, and `prepare` gets it.
    const heic = await this.#heicCache();
    if (heic && !(await this.#lacksHeic())) {
      const others = (await heic.keys()).filter(({ url }) => url !== this.#heic);
      await Promise.all(others.map((request) => heic.delete(request)));
    }
    // The first page was opened without this worker. From now on it loads the
    // rest of its files from here.
    await claimPages();
  }

  /** Null leaves the request to the browser. */
  answer({
    url,
    method,
    mode,
  }: Pick<Request, 'url' | 'method' | 'mode'>): Promise<Response> | null {
    if (method !== 'GET') return null;
    const { origin, pathname } = new URL(url);
    const address = origin + pathname;
    if (mode === 'navigate') return this.#pages.has(address) ? this.#read(this.#page) : null;
    return this.#files.has(address) ? this.#read(address) : null;
  }

  async #read(address: string): Promise<Response> {
    const { caches, fetch } = this.#around;
    const cache = await caches.open(this.#cache);
    // The browser or someone may have cleared it.
    return (await cache.match(address, ANY_HEADERS)) ?? fetch(address);
  }

  async reply(message: Message): Promise<boolean> {
    if (message === 'prepare') {
      await this.#around.claimPages();
      try {
        if (!(await this.#isComplete())) await this.store();
        await this.#clearOldPage();
        return true;
      } catch (thrown) {
        console.warn(thrown);
        return false;
      }
    }
    const pages = (await this.#listPages()).length;
    if ('switchWith' in message) {
      if (pages > message.switchWith) return false;
    } else if (pages > 1 || this.#around.now() > message.switchBefore) {
      // The one that asks has only just been opened.
      return false;
    }
    await this.#around.skipWaiting();
    return true;
  }

  async #listPages() {
    const pages = await this.#around.listPages();
    return pages.filter(({ address }) => address.startsWith(this.#around.scope));
  }

  /**
   * The files of the old edit page, unless its own worker still takes care of
   * an open page. An installed app may start at its address for ever.
   */
  async #clearOldPage(): Promise<void> {
    const { caches, scope } = this.#around;
    const old = scope + OLD_PAGE;
    const pages = await this.#listPages();
    if (pages.some(({ address, isMine }) => !isMine && address.startsWith(old))) return;
    const names = (await caches.keys()).filter((name) => name.startsWith(`${PREFIX} ${old} `));
    await Promise.all(names.map((name) => caches.delete(name)));
  }
}
