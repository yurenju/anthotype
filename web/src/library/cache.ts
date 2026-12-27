// The list of photos on this device. It is one record, because reading 22,000
// small ones takes far longer than drawing them.
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Months } from './layout.ts';
import type { SavedList } from './photo-list.ts';

export interface SavedLibrary {
  /** Random. Whoever finds another one here must not write, see `trySaveLibrary`. */
  copy: string;
  /** The rest is what the server has said, see shared/library.ts. */
  library: string;
  change: number;
  next: string | null;
  months: Months;
  list: SavedList;
}

// A database of its own, so that it never waits for a tab that still has an
// older version of something else open, such as the files to upload.
const DATABASE = 'anthotype-library';
const STORE = 'library';
const KEY = 'list';

/** Runs `work` in one transaction and resolves when it is finished. */
async function tryUse<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore, done: (value: T) => void) => void,
): Promise<Result<T>> {
  let database: IDBDatabase | undefined;
  try {
    const opened = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB did not open'));
    });
    database = opened;
    const value = await new Promise<T>((resolve, reject) => {
      const transaction = opened.transaction(STORE, mode);
      let result: T;
      work(transaction.objectStore(STORE), (value) => (result = value));
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB stopped'));
    });
    return ok(value);
  } catch (thrown) {
    // For example in a private window. Everything still works, only slower.
    return failed(
      new AppError({ code: 'INTERNAL', stage: 'library-cache', message: String(thrown) }),
    );
  } finally {
    database?.close();
  }
}

export const tryReadLibrary = (): Promise<Result<SavedLibrary | null>> =>
  tryUse('readonly', (store, done) => {
    const request: IDBRequest<SavedLibrary | undefined> = store.get(KEY);
    request.onsuccess = () => done(request.result ?? null);
  });

/**
 * `isNew` replaces what is there. Otherwise this only updates the same copy, so
 * a tab that is still busy cannot bring back a list that another tab has
 * removed or replaced. Resolves to whether it was saved.
 */
export const trySaveLibrary = (saved: SavedLibrary, isNew: boolean): Promise<Result<boolean>> =>
  tryUse('readwrite', (store, done) => {
    if (isNew) {
      store.put(saved, KEY);
      return done(true);
    }
    const request: IDBRequest<SavedLibrary | undefined> = store.get(KEY);
    request.onsuccess = () => {
      const isSame = request.result?.copy === saved.copy && request.result.change <= saved.change;
      if (isSame) store.put(saved, KEY);
      done(isSame);
    };
  });

export const tryRemoveLibrary = (): Promise<Result<null>> =>
  tryUse('readwrite', (store, done) => {
    store.clear();
    done(null);
  });
