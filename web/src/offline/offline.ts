// Whether the page opens without a network, and whether it can be installed. The
// files are stored by the service worker, see files.ts.
import type { Clock } from '../page.ts';
import { Store } from '../store.ts';
import type { Message } from './files.ts';

/** One version of the service worker. */
export interface OfflineWorker {
  /** Whether all of its files were stored. */
  readonly isStored: boolean;
  ask(message: Message): Promise<boolean>;
  /** The same, as soon as it is through with that. */
  whenStored(): Promise<boolean>;
}
export interface OfflineWorkers {
  /** What the open pages use. */
  active: OfflineWorker | null;
  /** A newer one, or the first one. */
  next: OfflineWorker | null;
}

export interface OfflineSurroundings {
  /** Null when the browser cannot do that. */
  workers: {
    /** Without a network, this is the one from the last time. */
    register(): Promise<OfflineWorkers>;
    find(): Promise<OfflineWorkers>;
    /** Asks the server for a newer one. */
    update(): Promise<OfflineWorkers>;
    /** The one that only took care of the edit page, before there was this one. */
    dropOld(): Promise<void>;
    /** Resolves when this page gets another worker. */
    whenSwitched(): Promise<void>;
  } | null;
  onOnline(work: () => void): void;
  /** `ask` opens the question of the browser, and can only be called once. */
  onInstallable(work: (ask: () => Promise<void>) => void): void;
  onInstalled(work: () => void): void;
  reload: () => void;
  clock: Clock;
}

export interface OfflineState {
  /** `ready` only when really everything is stored. */
  files: 'preparing' | 'ready' | 'unavailable';
  canInstall: boolean;
}

/** The page is empty until then. */
const SWITCH_MS = 3000;
/** Enough for all files with a slow network. */
const PREPARE_MS = 180_000;
/** For someone who waits for a new version. */
const UPDATE_MS = 20_000;

export class Offline {
  readonly store = new Store<OfflineState>({ files: 'preparing', canInstall: false });
  #connected: OfflineSurroundings | null = null;
  #askToInstall: (() => Promise<void>) | null = null;

  get state(): OfflineState {
    return this.store.get();
  }
  get #around(): OfflineSurroundings {
    if (!this.#connected) throw new Error('offline is not connected');
    return this.#connected;
  }

  /** As early as possible, because browsers only say once that it can be installed. */
  connect(around: OfflineSurroundings): void {
    this.#connected = around;
    around.onInstallable((ask) => this.#setInstall(ask));
    around.onInstalled(() => this.#setInstall(null));
    around.onOnline(() => {
      if (this.state.files === 'unavailable') void this.prepare();
    });
  }

  /**
   * Browsers keep the old version when the only page is reloaded. Before the
   * page has done anything, it can still change to the new one. When this
   * returns true, the page is about to be loaded again.
   */
  async switchToNewVersion(): Promise<boolean> {
    const { workers, reload, clock } = this.#around;
    if (!workers) return false;
    let switched = Promise.resolve();
    const asking = async () => {
      const { active, next } = await workers.find();
      // Until it is stored, the old version is the one to use.
      if (!active || !next?.isStored) return false;
      switched = workers.whenSwitched();
      return next.ask({ switchBefore: clock.now() + SWITCH_MS });
    };
    if (!(await this.#within(SWITCH_MS, asking()))) return false;
    // There is no way back now: the files of the old version are about to go.
    await this.#within(
      SWITCH_MS,
      switched.then(() => true),
    );
    reload();
    return true;
  }

  /** Stores everything that is needed without a network. */
  async prepare(): Promise<void> {
    this.store.set({ files: 'preparing' });
    const isReady = await this.#within(PREPARE_MS, this.#tryPrepare());
    this.store.set({ files: isReady ? 'ready' : 'unavailable' });
  }

  async #tryPrepare(): Promise<boolean> {
    const { workers } = this.#around;
    if (!workers) return false;
    const isReady = await this.#tryStore(workers);
    // Until then, the old one is all that opens without a network.
    if (isReady) await workers.dropOld();
    return isReady;
  }

  async #tryStore(workers: NonNullable<OfflineSurroundings['workers']>): Promise<boolean> {
    let { active, next } = await workers.register();
    if (await active?.ask('prepare')) return true;
    // The server may not have the files of the old version anymore.
    next ??= (await workers.update()).next;
    if (!(await next?.whenStored())) return false;
    // The first one takes care of this page as well.
    return active ? true : ((await next?.ask('prepare')) ?? false);
  }

  /**
   * For someone who needs the new version now. That can take a while, and they
   * may be doing something else by then that a reload would interrupt.
   */
  async reopenWithUpdate(isStillNeeded: () => boolean): Promise<void> {
    const { workers, reload } = this.#around;
    const updating = async () => (await (await workers?.update())?.next?.whenStored()) ?? false;
    await this.#within(UPDATE_MS, updating());
    if (isStillNeeded()) reload();
  }

  async install(): Promise<void> {
    const ask = this.#askToInstall;
    // The browser says again when it can be asked once more.
    this.#setInstall(null);
    await ask?.();
  }

  #setInstall(ask: (() => Promise<void>) | null): void {
    this.#askToInstall = ask;
    this.store.set({ canInstall: ask !== null });
  }

  /** False when it fails or takes too long. */
  #within(ms: number, work: Promise<boolean>): Promise<boolean> {
    return new Promise((resolve) => {
      const stop = this.#around.clock.after(ms, () => resolve(false));
      void work
        .catch((thrown) => {
          console.warn(thrown);
          return false;
        })
        .then(resolve)
        .finally(stop);
    });
  }
}
