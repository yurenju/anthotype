// The list of photos on this device. It is one record, because reading 22,000
// small ones takes far longer than drawing them.
import type { Result } from '../../../shared/result.ts';
import { type Database, tryUse } from '../database.ts';
import type { Months } from './layout.ts';
import type { SavedList } from './photo-list.ts';

export interface SavedLibrary {
  /** Random. Whoever finds another one here must not write, see `trySaveLibrary`. */
  copy: string;
  /** When this device has begun with it, see `Position`. */
  since: number;
  /** The rest is what the server has said, see shared/library.ts. */
  library: string;
  change: number;
  next: string | null;
  months: Months;
  list: SavedList;
  /** How much later it is for the clock of the cloud than for that of this device. */
  ahead?: number;
  /**
   * Missing until all of it has arrived. An older page keeps it as it was, and
   * goes on with the list alone.
   */
  trash?: SavedTrash;
}
export interface SavedTrash {
  /** The same as that of the list, unless something came in between. */
  change: number;
  list: SavedList;
  /** Of all originals, by the id of the photo. */
  bytes: ReadonlyMap<string, number>;
  /**
   * When each photo is deleted for good, for the clock of the cloud. Missing
   * when an older page or an older Worker did not know it. Then all of the trash
   * is fetched again.
   */
  ends?: ReadonlyMap<string, number>;
}

const STORE = 'library';
const KEY = 'list';
// A database of its own, so that it never waits for a tab that still has an
// older version of something else open, such as the files to upload. When it
// fails, for example in a private window, everything still works, only slower.
const DATABASE: Database = {
  name: 'anthotype-library',
  stores: [STORE],
  stage: 'library-cache',
};

const tryUseList = <T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore, done: (value: T) => void) => void,
): Promise<Result<T>> =>
  tryUse(DATABASE, mode, (transaction, done) => work(transaction.objectStore(STORE), done));

export const tryReadLibrary = (): Promise<Result<SavedLibrary | null>> =>
  tryUseList('readonly', (store, done) => {
    const request: IDBRequest<SavedLibrary | undefined> = store.get(KEY);
    request.onsuccess = () => done(request.result ?? null);
  });

/**
 * `isNew` replaces what is there. Otherwise this only updates the same copy, so
 * a tab that is still busy cannot bring back a list that another tab has
 * removed or replaced. Resolves to whether it was saved.
 */
export const trySaveLibrary = (saved: SavedLibrary, isNew: boolean): Promise<Result<boolean>> =>
  tryUseList('readwrite', (store, done) => {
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
  tryUseList('readwrite', (store, done) => {
    store.clear();
    done(null);
  });
