// Folders in OPFS, the private files of this page, for originals that someone
// has chosen. A file gets a record in IndexedDB once it is complete. Without
// one, it is what a crash has left behind.
import { AppError } from '../../shared/errors.ts';
import { failed, ok, type Result } from '../../shared/result.ts';

export class CopyFolder {
  /** Of the folder. The worker that writes the files gets it as its own name. */
  readonly name: string;
  /** Tabs share it while they copy. Whoever cleans up needs it alone. */
  readonly lock: string;

  constructor(name: string, lock: string) {
    this.name = name;
    this.lock = lock;
  }

  open = async (): Promise<FileSystemDirectoryHandle> =>
    (await navigator.storage.getDirectory()).getDirectoryHandle(this.name, { create: true });

  /** While this runs, no file without a record is removed. */
  whileCopying = <T>(work: () => Promise<T>): Promise<T> =>
    navigator.locks.request(this.lock, { mode: 'shared' }, work);

  tryOpen = async (id: string): Promise<Result<File>> => {
    try {
      return ok(await (await (await this.open()).getFileHandle(id)).getFile());
    } catch (thrown) {
      const isMissing = thrown instanceof DOMException && thrown.name === 'NotFoundError';
      const code = isMissing ? 'DEVICE_FILE_MISSING' : 'DEVICE_STORAGE_FAILED';
      return failed(new AppError({ code, stage: this.name, message: String(thrown) }));
    }
  };

  /** Only for files that nobody needs here anymore, or that have no record. */
  remove = async (id: string): Promise<void> => {
    try {
      await (await this.open()).removeEntry(id);
    } catch (thrown) {
      // Already gone, or `removeLeftovers` gets it the next time.
      if ((thrown as DOMException).name !== 'NotFoundError') console.warn(thrown);
    }
  };

  /**
   * Removes what was not finished when a tab was closed. Nobody is copying while
   * this has the lock, so a file without a record will never get one.
   */
  removeLeftovers = (tryListNeeded: () => Promise<Result<Set<string>>>): Promise<void> =>
    navigator.locks.request(this.lock, { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      // Not from memory: another tab may have finished one a moment ago.
      const needed = await tryListNeeded();
      if (!needed.ok) return console.warn(needed.error);
      try {
        const names: string[] = [];
        for await (const name of (await this.open()).keys()) names.push(name);
        for (const name of names) if (!needed.value.has(name)) await this.remove(name);
      } catch (thrown) {
        console.warn(thrown);
      }
    });
}

/** What waits for its upload. When it may be removed is explained in import/queue.ts. */
export const uploads = new CopyFolder('originals', 'anthotype-copying');
/** Photos that were edited on this device. For those of the edit page, there is no other copy. */
export const edited = new CopyFolder('edited-originals', 'anthotype-edited-copying');

/** For a worker, which only gets the name. */
export const folderNamed = (name: string): CopyFolder => (name === edited.name ? edited : uploads);
