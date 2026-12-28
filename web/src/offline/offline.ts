// Whether the edit page opens without a network, and whether it can be
// installed. The files are stored by the service worker, see program.ts.
import type { Clock } from '../page.ts';
import { Store } from '../store.ts';
import type { Message } from './program.ts';

/** One version of the service worker. */
export interface Program {
  /** Whether all of its files were stored. */
  readonly isStored: boolean;
  ask(message: Message): Promise<boolean>;
  /** The same, as soon as it is through with that. */
  whenStored(): Promise<boolean>;
}
export interface Programs {
  /** What the open pages use. */
  active: Program | null;
  /** A newer one, or the first one. */
  next: Program | null;
}

export interface OfflineSurroundings {
  /** Null when the browser cannot do that. */
  programs: {
    /** Without a network, this is the one from the last time. */
    register(): Promise<Programs>;
    find(): Promise<Programs>;
    /** Asks the server for a newer one. */
    update(): Promise<Programs>;
    /** Resolves when this page gets another program. */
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

/** Longer than a switch ever takes. The page is empty until then. */
const SWITCH_MS = 3000;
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
    const { programs, reload } = this.#around;
    if (!programs) return false;
    const switching = (async () => {
      const { active, next } = await programs.find();
      if (!active || !next) return false;
      // Until then, the old version is the one to use.
      if (!next.isStored) return false;
      const switched = programs.whenSwitched();
      if (!(await next.ask('switch'))) return false;
      await switched;
      return true;
    })();
    const isSwitched = await this.#within(SWITCH_MS, switching);
    if (isSwitched) reload();
    return isSwitched;
  }

  /** Stores everything that is needed without a network. */
  async prepare(): Promise<void> {
    this.store.set({ files: 'preparing' });
    const isReady = await this.#tryPrepare().catch((thrown) => {
      console.warn(thrown);
      return false;
    });
    this.store.set({ files: isReady ? 'ready' : 'unavailable' });
  }

  async #tryPrepare(): Promise<boolean> {
    const { programs } = this.#around;
    if (!programs) return false;
    const { active, next } = await programs.register();
    if (await active?.ask('prepare')) return true;
    // The server may not have the files of the old version anymore.
    if (!(await next?.whenStored())) return false;
    // The first one takes care of this page as well.
    return active ? true : ((await next?.ask('prepare')) ?? false);
  }

  /** For someone who needs the new version now. */
  async reopenWithUpdate(): Promise<void> {
    const { programs, reload } = this.#around;
    const updating = async () => (await (await programs?.update())?.next?.whenStored()) ?? false;
    await this.#within(UPDATE_MS, updating());
    reload();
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
