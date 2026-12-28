// A host and a browser in memory. The browser starts and replaces service
// workers by the same rules as a real one, and they run the real code.
import { FakeClock } from '../../testing/clock.ts';
import { OfflineFiles, type Version } from '../files.ts';
import type { Holding } from '../holding.ts';
import { Offline, type OfflineSurroundings, type OfflineWorker } from '../offline.ts';
import { type TabMessage, Updater } from '../updater.ts';

export const HOST = 'https://photos.test/';

/** Lets everything happen that does not wait for the clock. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** `scope`: `edit` for the worker that only took care of the edit page. */
export const cacheOf = (id: string, scope = '') => `anthotype-edit ${HOST}${scope} ${id}`;

/** The engine is the same in all versions. */
export const versionOf = (id: string): Version => ({
  id,
  pages: ['./', 'index.html', 'edit', 'edit.html'],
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
    this.files.set('api/photos', 'photos');
    this.files.set('', `page ${id}: assets/edit-${id}.js`);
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
  /** The one from before the library still takes care of it. */
  hasOldWorker = false;
  text = '';
  reloads = 0;
  onSwitch = () => {};
  /** What the browser would do when someone installs the page. */
  makeInstallable = (_ask: () => Promise<void>) => {};
  installed = () => {};
  online = () => {};
  updater!: Updater;
  /** What a reload would interrupt. */
  holding: Holding | null = null;
  /** How often someone wanted to know that. */
  looks = 0;
  /** The browser runs nothing of it. */
  isFrozen = false;
  onReturn = () => {};
  onMessage = (_message: TabMessage) => {};
  /** Another version takes care of it. */
  onOther = () => {};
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
  /** Whether the worker from before the library is still there. */
  hasOld = false;
  /** What a page has left for the next one. All tabs here share it. */
  note: string | null = null;
  /** Without service workers. */
  isOld = false;
  /** Files cannot be stored. */
  isFull = false;
  /** The worker never answers. */
  isStuck = false;
  /** Only of the edit page, on devices that had it before. */
  readonly #scope: string;

  constructor(scope = '') {
    this.#scope = scope;
  }

  get cacheNames(): string[] {
    return [...this.caches.keys()];
  }

  /** Opens an address in a new tab, and runs what main.tsx does with `Offline`. */
  async open(address = this.#scope): Promise<Page> {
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
    const isMine = page.address.startsWith(HOST + this.#scope);
    page.hasOldWorker = this.hasOld && page.address.startsWith(`${HOST}edit`);
    page.worker = isMine && !page.hasOldWorker ? this.active : null;
    const request = { url: page.address, method: 'GET', mode: 'navigate' as const };
    const response = await (page.worker?.files.answer(request) ?? this.host.fetch(page.address));
    page.text = await response.text();
    this.pages.add(page);
    if (!isMine) return;
    // A moment after the page has started.
    if (this.active) setImmediate(() => void this.#look().catch(() => {}));
    page.offline.connect(this.#surroundings(page));
    if (await page.offline.switchToNewVersion()) return;
    this.#connectUpdater(page);
    page.updater.listen();
    void page.offline.prepare();
    await settle();
    page.updater.start();
    await settle();
  }

  #connectUpdater(page: Page): void {
    const [, commit = ''] = /^page (\w+)/.exec(page.text) ?? [];
    page.updater = new Updater({
      commit,
      readLatest: async () => {
        await Promise.resolve();
        return this.host.isOffline ? null : this.host.version.id;
      },
      workers: this.#surroundings(page).workers,
      look: () => {
        page.looks++;
        return page.holding;
      },
      tabs: {
        post: (message) => {
          for (const other of this.pages) {
            if (other !== page && !other.isFrozen) setImmediate(() => other.onMessage(message));
          }
        },
        onMessage: (work) => (page.onMessage = work),
      },
      onReturn: (work) => (page.onReturn = work),
      onSwitched: (work) => (page.onOther = work),
      clearProgram: async () => {
        this.active = null;
        this.next = null;
        this.caches.clear();
      },
      leaveNote: (commit) => (this.note = commit),
      takeNote: () => {
        const { note } = this;
        this.note = null;
        return note;
      },
      reload: () => page.reloads++,
      newId: () => String(this.#ids++),
      clock: this.clock,
    });
  }
  #ids = 0;

  /** Asks the host for another version of the worker. */
  async #look(): Promise<void> {
    await this.host.fetch(`${HOST}offline.js`);
    const { version } = this.host;
    const cache = cacheOf(version.id, this.#scope);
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
      scope: HOST + this.#scope,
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
      listPages: async () =>
        [...this.pages].map(({ address, worker: mine }) => ({ address, isMine: mine === worker })),
      claimPages: async () => {
        for (const page of this.pages) {
          const isMine = page.address.startsWith(HOST + this.#scope) && !page.hasOldWorker;
          if (!isMine || page.worker === this.active) continue;
          page.worker = this.active;
          page.onOther();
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
      page.onOther();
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
            dropOld: async () => void (this.hasOld = false),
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
