import type { DiagnosticRecord } from '../../../shared/diagnostics.ts';
// The diagnostic records on this device, in IndexedDB.
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { type Database, tryUse } from '../database.ts';
import type { RecordKey, RecordStore } from './recorder.ts';

const STORE = 'records';
const database: Database = {
  name: 'anthotype-diagnostics',
  stores: [STORE],
  stage: 'diagnostics',
};

/** Unlike an empty one, a removed database does not even show that there was one. */
const tryDelete = (): Promise<Result<null>> =>
  new Promise((resolve) => {
    const fail = (thrown: unknown) =>
      resolve(
        failed(
          new AppError({
            ...{ code: 'DEVICE_STORAGE_FAILED', stage: database.stage },
            message: String(thrown),
          }),
        ),
      );
    try {
      const request = indexedDB.deleteDatabase(database.name);
      request.onsuccess = () => resolve(ok(null));
      request.onerror = () => fail(request.error);
    } catch (thrown) {
      fail(thrown);
    }
  });

export const recordStore: RecordStore = {
  tryAdd: (records) =>
    tryUse<null>(database, 'readwrite', (transaction, done) => {
      const store = transaction.objectStore(STORE);
      for (const record of records) store.put(record, [record.at, record.id] satisfies RecordKey);
      done(null);
    }),
  tryRead: (limit) =>
    tryUse<DiagnosticRecord[]>(database, 'readonly', (transaction, done) => {
      const request = transaction.objectStore(STORE).getAll(null, limit);
      request.onsuccess = () => done(request.result as DiagnosticRecord[]);
    }),
  tryListKeys: () =>
    tryUse<RecordKey[]>(database, 'readonly', (transaction, done) => {
      const request = transaction.objectStore(STORE).getAllKeys();
      request.onsuccess = () => done(request.result as unknown as RecordKey[]);
    }),
  tryRemove: (keys) =>
    tryUse<null>(database, 'readwrite', (transaction, done) => {
      const store = transaction.objectStore(STORE);
      for (const key of keys) store.delete(key);
      done(null);
    }),
  tryClear: tryDelete,
};
