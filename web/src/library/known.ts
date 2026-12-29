// What this device knows about its edited photos without a network, for this
// page. No decisions here, see known-photos.ts.
import type { Photo } from '../../../shared/library.ts';
import { tryApi } from '../cloud/api.ts';
import { type Database, tryUse } from '../database.ts';
import { syncing } from '../sync/status.ts';
import { editing } from './edit-status.ts';
import { KnownPhotos, type KnownSurroundings } from './known-photos.ts';
import { isListKept } from './list-kept.ts';

const STORE = 'photos';
// A database of its own, see library/cache.ts.
const DATABASE: Database = { name: 'anthotype-known', stores: [STORE], stage: 'known-photos' };

const change = (work: (store: IDBObjectStore) => void) =>
  tryUse<null>(DATABASE, 'readwrite', (transaction, done) => {
    work(transaction.objectStore(STORE));
    done(null);
  });
const store: KnownSurroundings['store'] = {
  tryReadAll: () =>
    tryUse<Photo[]>(DATABASE, 'readonly', (transaction, done) => {
      const request = transaction.objectStore(STORE).getAll();
      request.onsuccess = () => done(request.result as Photo[]);
    }),
  tryWrite: (photo) => change((store) => store.put(photo, photo.id)),
  tryRemove: (ids) =>
    change((store) => {
      for (const id of ids) store.delete(id);
    }),
  tryClear: () => change((store) => store.clear()),
};

/** There is one for the page. */
export const known = new KnownPhotos({
  store,
  edited: () => syncing.get().photos,
  isOpen: (id) => editing.get().step === 'open' && editing.get().photo === id,
  mayKeep: isListKept,
  tryApi,
});
