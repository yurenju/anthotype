// A host and a browser in memory. The browser starts and replaces service
// workers by the same rules as a real one, and they run the real code.
import { FakeClock } from '../../testing/clock.ts';
import { OfflineFiles, type Version } from '../files.ts';
import { Offline, type OfflineSurroundings, type OfflineWorker } from '../offline.ts';

export const HOST = 'https://photos.test/';

/** Lets everything happen that does not wait for the clock. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

export const cacheOf = (id: string) => `anthotype-edit ${HOST}edit ${id}`;

/** The engine is the same in all versions. */
export const versionOf = (id: string): Version => ({
  id,
  pages: ['edit', 'edit.html'],
  named: [`assets/edit-${id}.js`],
  files: [`assets/edit-${id}.js`, `assets/decoder-${id}.js`, 'assets/engine.wasm'],
  heic: `assets/heic-${id}.wasm`,
});

/** The smallest one for WebAssembly. */
export const PROGRAM = '\0asm\u{1}\0\0\0';

export class FakeHost {
  isOffline = false;
  /** Every address that somebody asked for. */
  requests: string[] = [];
  version = versionOf('1');
  readonly files = new Map<string, string>();

  constructor() {
    this.deploy('1');
  }

  /** From now on, the files of the version before are gone. */
  deploy(id: string): void {
    this.version = versionOf(id);
    this.files.clear();
    this.files.set('', 'library').set('api/photos', 'photos');
    this.files.set('edit', `page ${id}: assets/edit-${id}.js`);
    this.files.set(this.version.heic, PROGRAM);
    for (const file of this.version.files) this.files.set(file, `content of ${file}`);
  }

  fetch = async (address: string): Promise<Response> => {
    this.requests.push(address.replace(HOST, ''));
    if (this.isOffline) throw new TypeError('Failed to fetch');
    const { origin, pathname } = new URL(address);
    const content = this.files.get(`${origin}${pathname}`.replace(HOST, ''));
    return content === undefined ? new Response('', { status: 404 }) : new Response(content);
  };
}

export class FakeCache implements Pick<Cache, 'match' | 'put' | 'keys' | 'delete'> {
  isFull = false;
  readonly #entries = new Map<string, Response>();
  match = async (address: RequestInfo | URL) => this.#entries.get(address as string)?.clone();
  put = async (address: RequestInfo | URL, response: Response) => {
    if (this.isFull) throw new Error('full');
    this.#entries.set(address as string, response);
  };
  keys = async () => [...this.#entries.keys()].map((url) => new Request(url));
  delete = async (request: RequestInfo | URL) =>
    this.#entries.delete(typeof request === 'string' ? request : (request as Request).url);
}

interface Worker extends OfflineWorker {
  files: OfflineFiles;
  state: 'installing' | 'installed' | 'active' | 'redundant';
  stored: Promise<boolean>;
}

/** An open tab. */
export class Page {
  readonly offline = new Offline();
  worker: Worker | null = null;
  isOpen = true;
  text = '';
  reloads = 0;
  onSwitch = () => {};
  /** What the browser would do when someone installs the page. */
  makeInstallable = (_ask: () => Promise<void>) => {};
  installed = () => {};
  online = () => {};
  readonly address: string;
  readonly #browser: FakeBrowser;

  constructor(browser: FakeBrowser, address: string) {
    this.#browser = browser;
    this.address = HOST + address;
  }

  /** Loads a file the way the page does. */
  async load(file: string): Promise<string> {
    const request = { url: HOST + file, method: 'GET', mode: 'cors' as const };
    const response = await (this.worker?.files.answer(request) ??
      this.#browser.host.fetch(request.url));
    if (!response.ok) throw new Error(`${file}: ${response.status}`);
    return response.text();
  }
}

export class FakeBrowser {
  readonly host = new FakeHost();
  readonly clock = new FakeClock(0);
  readonly caches = new Map<string, FakeCache>();
  readonly pages = new Set<Page>();
  active: Worker | null = null;
  next: Worker | null = null;
  /** Without service workers. */
  isOld = false;
  /** Files cannot be stored. */
  isFull = false;
  /** The worker never answers. */
  isStuck = false;

  get cacheNames(): string[] {
    return [...this.caches.keys()];
  }

  /** Opens an address in a new tab, and runs what main.tsx does with `Offline`. */
  async open(address = 'edit'): Promise<Page> {
    const page = new Page(this, address);
    await this.#navigate(page);
    return page;
  }

  /** The old page is still there when the new one is requested, so the worker stays. */
  async reload(page: Page): Promise<Page> {
    const next = new Page(this, page.address.replace(HOST, ''));
    this.pages.delete(page);
    page.isOpen = false;
    await this.#navigate(next);
    return next;
  }

  async close(page: Page): Promise<void> {
    this.pages.delete(page);
    page.isOpen = false;
    this.#activateWhenFree();
    await settle();
  }

  async #navigate(page: Page): Promise<void> {
    const { pathname } = new URL(page.address);
    const isMine = pathname.startsWith('/edit');
    page.worker = isMine ? this.active : null;
    const request = { url: page.address, method: 'GET', mode: 'navigate' as const };
    const response = await (page.worker?.files.answer(request) ?? this.host.fetch(page.address));
    page.text = await response.text();
    this.pages.add(page);
    if (!isMine) return;
    // A moment after the page has started.
    if (this.active) setImmediate(() => void this.#look().catch(() => {}));
    page.offline.connect(this.#surroundings(page));
    if (await page.offline.switchToNewVersion()) return;
    void page.offline.prepare();
    await settle();
  }

  /** Asks the host for another version of the worker. */
  async #look(): Promise<void> {
    await this.host.fetch(`${HOST}offline.js`);
    const { version } = this.host;
    const cache = cacheOf(version.id);
    const newest = this.next ?? this.active;
    if (newest && this.#cacheOf.get(newest) === cache) return;
    if (this.next) this.next.state = 'redundant';
    const worker = this.#createWorker(version);
    this.#cacheOf.set(worker, cache);
    this.next = worker;
    void worker.stored.then(() => this.#activateWhenFree());
  }
  readonly #cacheOf = new Map<Worker, string>();

  #createWorker(version: Version): Worker {
    const files = new OfflineFiles(version, {
      address: `${HOST}offline.js`,
      scope: `${HOST}edit`,
      caches: {
        open: async (name) => {
          const cache = this.caches.get(name) ?? new FakeCache();
          this.caches.set(name, cache);
          cache.isFull = this.isFull;
          return cache as unknown as Cache;
        },
        keys: async () => this.cacheNames,
        delete: async (name) => this.caches.delete(name),
        match: async (address) => {
          for (const cache of this.caches.values()) {
            const found = await cache.match(address as string);
            if (found) return found;
          }
          return undefined;
        },
      },
      fetch: this.host.fetch,
      listPages: async () => [...this.pages].map(({ address }) => address),
      claimPages: async () => {
        for (const page of this.pages) {
          if (page.address.startsWith(`${HOST}edit`)) page.worker = this.active;
        }
      },
      skipWaiting: async () => this.#activate(),
      now: this.clock.now,
    });
    const worker: Worker = {
      files,
      state: 'installing',
      get isStored() {
        return worker.state === 'installed' || worker.state === 'active';
      },
      ask: (message) => (this.isStuck ? new Promise(() => {}) : files.reply(message)),
      whenStored: () => worker.stored,
      stored: Promise.resolve(false),
    };
    worker.stored = files.store().then(
      () => {
        worker.state = 'installed';
        return true;
      },
      () => {
        worker.state = 'redundant';
        if (this.next === worker) this.next = null;
        return false;
      },
    );
    return worker;
  }

  #activateWhenFree(): void {
    const isUsed = [...this.pages].some(({ worker }) => worker && worker === this.active);
    if (!isUsed && this.next?.state === 'installed') this.#activate();
  }

  #activate(): void {
    const { active: old, next } = this;
    if (!next) return;
    this.active = next;
    this.next = null;
    next.state = 'active';
    void next.files.start();
    if (!old) return;
    old.state = 'redundant';
    for (const page of this.pages) {
      if (page.worker !== old) continue;
      page.worker = next;
      page.onSwitch();
    }
  }

  #surroundings(page: Page): OfflineSurroundings {
    const workers = async () => ({ active: this.active, next: this.next });
    return {
      workers: this.isOld
        ? null
        : {
            register: async () => {
              if (!this.active && !this.next) await this.#look();
              return workers();
            },
            find: workers,
            update: async () => {
              await this.#look();
              return workers();
            },
            whenSwitched: () => new Promise((resolve) => (page.onSwitch = resolve)),
          },
      onOnline: (work) => (page.online = work),
      onInstallable: (work) => (page.makeInstallable = work),
      onInstalled: (work) => (page.installed = work),
      reload: () => page.reloads++,
      clock: this.clock,
    };
  }
}
