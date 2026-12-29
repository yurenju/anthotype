// What someone has said about photos and the cloud does not have yet, on this
// device. No decisions here, see outbox.ts.
import { MAX_PHOTOS_PER_UPDATE, type PhotoFields } from '../../../shared/library.ts';
import type { Result } from '../../../shared/result.ts';
import { type Database, tryUse } from '../database.ts';
import type { Position } from '../library/library.ts';

export type Field = keyof PhotoFields;
export interface OwnValue {
  value: PhotoFields[Field];
  /** Random for each time that someone sets it, so that an answer cannot be about a later one. */
  write: string;
  /** Where the lists have it, once the cloud has said so. Until then, it has to be sent. */
  sent: Position | null;
}
/** Only the last value of each field. */
export type OwnValues = { readonly [field in Field]?: OwnValue };
/** By the id of the photo. */
export type Records = Map<string, OwnValues>;

export interface OutboxStore {
  tryRead(): Promise<Result<Records>>;
  /**
   * `change` gets the records of these photos and may replace, add or delete
   * them. No other tab writes in between.
   */
  tryChange(ids: readonly string[], change: (records: Records) => void): Promise<Result<null>>;
}

const STORE = 'photos';
/**
 * With more requests at once, a slow phone would not draw anything meanwhile.
 * Not less than what goes to the cloud at once, or each part would read all.
 */
const MANY = MAX_PHOTOS_PER_UPDATE;
// A database of its own, so that an open tab with an older version of something
// else is never in the way.
const DATABASE: Database = { name: 'anthotype-outbox', stores: [STORE], stage: 'outbox' };

/** Everything that is stored. */
function readAll(store: IDBObjectStore, then: (records: Records) => void): void {
  const ids = store.getAllKeys();
  const values: IDBRequest<OwnValues[]> = store.getAll();
  values.onsuccess = () =>
    then(new Map(values.result.map((value, index) => [ids.result[index] as string, value])));
}

export const outboxStore: OutboxStore = {
  tryRead: () =>
    tryUse<Records>(DATABASE, 'readonly', (transaction, done) =>
      readAll(transaction.objectStore(STORE), done),
    ),

  tryChange: (ids, change) =>
    tryUse<null>(DATABASE, 'readwrite', (transaction, done) => {
      const store = transaction.objectStore(STORE);
      const records: Records = new Map();
      const writeFrom = (start: number) => {
        let last: IDBRequest | undefined;
        for (const id of ids.slice(start, start + MANY)) {
          const values = records.get(id);
          last = values ? store.put(values, id) : store.delete(id);
        }
        // Still all of them or none, because it is one transaction.
        if (last && start + MANY < ids.length) last.onsuccess = () => writeFrom(start + MANY);
        else done(null);
      };
      const write = () => {
        change(records);
        writeFrom(0);
      };
      if (ids.length > MANY) {
        const wanted = new Set(ids);
        readAll(store, (all) => {
          for (const [id, values] of all) if (wanted.has(id)) records.set(id, values);
          write();
        });
        return;
      }
      let missing = ids.length;
      for (const id of ids) {
        const request: IDBRequest<OwnValues | undefined> = store.get(id);
        request.onsuccess = () => {
          if (request.result) records.set(id, request.result);
          if (--missing === 0) write();
        };
      }
    }),
};
