// Chosen files that are not on this device, by name. Only the card has them, so
// the page must not forget them: not when the next import starts, and not when
// it is closed or killed. Then it has lost its access to the files, but it can
// still say which ones to import again.
//
// Each tab writes its own list, and has a lock as long as it lives. The next
// tab takes over the lists whose lock is gone. This is `localStorage`, because
// a list must also be kept when IndexedDB has no more room.
import type { ErrorCode } from '../../../shared/errors.ts';

export interface NotImported {
  id: string;
  name: string;
  size: number;
  modifiedAt: number;
  /** Null while it still waits for its turn. */
  code: ErrorCode | null;
}

type FileOfCard = Pick<NotImported, 'name' | 'size' | 'modifiedAt'>;

const KEY = 'not-imported:';
/** A long list takes some milliseconds, and small files are copied fast. */
const SAVE_MS = 1000;
const lockOf = (tab: string) => `anthotype-tab:${tab}`;

function read(key: string): NotImported[] {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '[]') as NotImported[];
  } catch {
    return [];
  }
}

export class NotImportedList {
  readonly #tab = crypto.randomUUID();
  #files: readonly NotImported[] = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #onChange: (files: readonly NotImported[]) => void;

  constructor(onChange: (files: readonly NotImported[]) => void) {
    this.#onChange = onChange;
    addEventListener('pagehide', () => this.#timer && this.#save());
    // Until the tab is closed.
    void navigator.locks.request(lockOf(this.#tab), () => new Promise(() => {}));
  }

  get files(): readonly NotImported[] {
    return this.#files;
  }

  /** What still has to be copied, also by other tabs. */
  get bytesWaiting(): number {
    const others = this.#otherTabs().flatMap((tab) => read(KEY + tab));
    return [...this.#files, ...others]
      .filter(({ code }) => code === null)
      .reduce((sum, { size }) => sum + size, 0);
  }

  /** Files that were chosen again replace what is known about them. */
  add(files: readonly NotImported[]): void {
    this.#set([...this.#without(files), ...files]);
  }

  fail(ids: ReadonlySet<string>, code: ErrorCode | null): void {
    this.#set(this.#files.map((file) => (ids.has(file.id) ? { ...file, code } : file)));
  }

  /** It is on this device now. */
  copied(id: string): void {
    const file = this.#files.find((file) => file.id === id);
    if (!file) return;
    this.#files = this.#without([file]).filter((file) => file.id !== id);
    this.#onChange(this.#files);
    // After a crash, it is no harm when the list names a file too many.
    this.#timer ??= setTimeout(() => this.#save(), SAVE_MS);
  }
  /** These are in the library. */
  forget(files: readonly FileOfCard[]): void {
    const rest = this.#without(files);
    if (rest.length < this.#files.length) this.#set(rest);
  }
  /** Files that wait for their turn stay, whatever they are called. */
  #without(files: readonly FileOfCard[]): NotImported[] {
    const keys = new Set(files.map(keyOf));
    return this.#files.filter((file) => file.code === null || !keys.has(keyOf(file)));
  }

  /** Someone has read it. */
  dismiss(): void {
    this.#set(this.#files.filter(({ code }) => code === null));
  }

  /** Takes over the lists of tabs that are gone. */
  adopt(): Promise<void> {
    return navigator.locks.request('anthotype-adopt', async () => {
      const { held = [], pending = [] } = await navigator.locks.query();
      const alive = new Set([...held, ...pending].map(({ name }) => name));
      const gone = this.#otherTabs().filter((tab) => !alive.has(lockOf(tab)));
      if (!gone.length) return;
      const files = gone.flatMap((tab) => read(KEY + tab));
      const mine = new Set(this.#files.map(keyOf));
      const isSaved = this.#set([
        ...this.#files,
        ...files
          .filter((file) => !mine.has(keyOf(file)))
          .map((file) => ({ ...file, code: file.code ?? ('IMPORT_INTERRUPTED' as const) })),
      ]);
      if (isSaved) for (const tab of gone) localStorage.removeItem(KEY + tab);
    });
  }

  #otherTabs(): string[] {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(KEY))
      .map((key) => key.slice(KEY.length))
      .filter((tab) => tab !== this.#tab);
  }

  /** Whether it would survive a reload. */
  #set(files: readonly NotImported[]): boolean {
    this.#files = files;
    this.#onChange(files);
    return this.#save();
  }

  #save(): boolean {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    try {
      const key = KEY + this.#tab;
      if (this.#files.length) localStorage.setItem(key, JSON.stringify(this.#files));
      else localStorage.removeItem(key);
      return true;
    } catch (thrown) {
      // The page itself still knows.
      console.warn(thrown);
      return false;
    }
  }
}

const keyOf = ({ name, size, modifiedAt }: FileOfCard): string => `${size} ${modifiedAt} ${name}`;
