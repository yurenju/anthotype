// One way to use IndexedDB. Every use opens the database again, which takes
// about a millisecond, so nothing breaks when the browser closes it.
import { AppError } from '../../shared/errors.ts';
import { failed, ok, type Result } from '../../shared/result.ts';

export interface Database {
  name: string;
  stores: readonly string[];
  /** For the errors. */
  stage: string;
}

/** Runs `work` in one transaction and resolves when it is finished. */
export async function tryUse<T>(
  { name, stores, stage }: Database,
  mode: IDBTransactionMode,
  work: (transaction: IDBTransaction, done: (value: T) => void) => void,
  /** `strict`: only finished when it would also survive a power cut. */
  durability: IDBTransactionDurability = 'default',
): Promise<Result<T>> {
  let database: IDBDatabase | undefined;
  try {
    const opened = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        for (const store of stores) request.result.createObjectStore(store);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB did not open'));
    });
    database = opened;
    const value = await new Promise<T>((resolve, reject) => {
      const transaction = opened.transaction(stores, mode, { durability });
      let result: T;
      work(transaction, (value) => (result = value));
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB stopped'));
    });
    return ok(value);
  } catch (thrown) {
    const isFull = thrown instanceof DOMException && thrown.name === 'QuotaExceededError';
    const code = isFull ? 'DEVICE_FULL' : 'DEVICE_STORAGE_FAILED';
    return failed(new AppError({ code, stage, message: String(thrown) }));
  } finally {
    database?.close();
  }
}
