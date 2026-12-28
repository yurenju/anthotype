// What is stored about the photos of the edit page, next to their originals in
// OPFS. Only reads and writes: who may write what is decided in photos.ts.
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { type Database, tryUse } from '../database.ts';
import type { History } from '../history.ts';
import { hasOnly } from '../params.ts';
import { EXAMPLE_SYNC, type SyncState } from '../sync/state.ts';

/** Without its steps, which only an open photo needs. */
export interface DevicePhoto {
  /** SHA-256 of the original. */
  id: string;
  /** Of the file that was chosen first. */
  name: string;
  /** Bytes of the original. */
  size: number;
  /** The original in OPFS. Empty when only the steps are stored. */
  file: string;
  addedAt: number;
  /** When the last step was made or undone. */
  editedAt: number;
  /** The `editedAt` that the thumbnail shows. */
  picturedAt: number;
  /** Width by height of the thumbnail. Null before there is one. */
  ratio: number | null;
  /**
   * Who may write. Everyone who opens the photo puts a new value here, so a
   * tab that has lost the photo cannot replace what came after it.
   */
  owner: string;
  /** When someone last opened it. Older versions did not write it. */
  openedAt?: number;
  /** The position of the step that is shown. Older versions did not write it. */
  current?: number;
  /** Missing for a RAW. Says how the photo begins before its original is read. */
  kind?: 'image';
  /** Missing when it was never compared with the cloud. */
  sync?: SyncState;
}

/** With every field, for `hasOnly`. */
const EXAMPLE: DevicePhoto = {
  ...{ id: '', name: '', size: 0, file: '', addedAt: 0, editedAt: 0, picturedAt: 0, ratio: 0 },
  ...{ owner: '', openedAt: 0, current: 0, kind: 'image', sync: EXAMPLE_SYNC },
};
/** False when a newer version has written it. That one may keep more than this one can find. */
export const isUnderstood = (photo: DevicePhoto): boolean => hasOnly(EXAMPLE, photo);

/** The originals that have a record. */
export async function tryListFiles(
  records: Pick<Records, 'tryListPhotos'>,
): Promise<Result<Set<string>>> {
  const listed = await records.tryListPhotos();
  if (!listed.ok) return listed;
  if (listed.value.every(isUnderstood)) return ok(new Set(listed.value.map(({ file }) => file)));
  // A newer version may keep more files than this one can find.
  const message = 'nothing is removed';
  return failed(new AppError({ code: 'EDITS_TOO_NEW', stage: 'edits', message }));
}

export interface ListedPhoto extends DevicePhoto {
  thumbnail: Blob | null;
}

export interface Change {
  photo?: DevicePhoto;
  history?: History;
  thumbnail?: Blob;
  /** Everything about it, whatever else this says. */
  remove?: true;
}
/** What is stored. Another version may have written it. */
export interface Stored {
  photo: DevicePhoto | null;
  history: unknown;
}

/** Everything about one photo, as it was. Another version may have written it. */
export interface StoredPhoto {
  photo: DevicePhoto;
  history: unknown;
  thumbnail: Blob | null;
}

export interface Records {
  tryList(): Promise<Result<ListedPhoto[]>>;
  /** The same without thumbnails, which are most of the bytes. */
  tryListPhotos(): Promise<Result<DevicePhoto[]>>;
  /**
   * Reads and writes one photo without anyone else in between. Resolves when it
   * is really on the disk. Its steps are only read for `all`.
   */
  tryChange<T>(
    id: string,
    reads: 'photo' | 'all',
    work: (stored: Stored) => { result: T; change?: Change },
  ): Promise<Result<T>>;
  /** Takes all of these out at once and returns those that were there. */
  tryTake(ids: readonly string[]): Promise<Result<StoredPhoto[]>>;
  /** Puts them back, but replaces nothing. Returns the ids of those that it has put back. */
  tryPutBack(photos: readonly StoredPhoto[]): Promise<Result<string[]>>;
  /** Someone else has changed something, in another tab or in this one. */
  onChange(listener: () => void): void;
}

const PHOTOS = 'photos';
const STEPS = 'steps';
const THUMBNAILS = 'thumbnails';
const DATABASE: Database = {
  name: 'anthotype-edits',
  stores: [PHOTOS, STEPS, THUMBNAILS],
  stage: 'edits',
};

function read<T>(request: IDBRequest, done: (value: T) => void): void {
  request.onsuccess = () => done(request.result as T);
}

const storesOf = (transaction: IDBTransaction) =>
  [PHOTOS, STEPS, THUMBNAILS].map((name) => transaction.objectStore(name)) as [
    photos: IDBObjectStore,
    steps: IDBObjectStore,
    thumbnails: IDBObjectStore,
  ];

/** In memory. Nobody promises that a stored one can be read when its record is gone. */
async function tryCopyThumbnails(ids: readonly string[]): Promise<Result<Map<string, Blob>>> {
  const stored = await tryUse<[string, Blob][]>(DATABASE, 'readonly', (transaction, done) => {
    const thumbnails = transaction.objectStore(THUMBNAILS);
    const found: [string, Blob][] = [];
    done(found);
    for (const id of ids) {
      read<Blob | undefined>(thumbnails.get(id), (blob) => {
        if (blob) found.push([id, blob]);
      });
    }
  });
  if (!stored.ok) return stored;
  const copies = new Map<string, Blob>();
  for (const [id, blob] of stored.value) {
    try {
      copies.set(id, new Blob([await blob.arrayBuffer()], { type: blob.type }));
    } catch (thrown) {
      // Not worth keeping the photo. The next step makes another one.
      console.warn(thrown);
    }
  }
  return ok(copies);
}

export function openRecords(): Records {
  const channel = new BroadcastChannel(DATABASE.name);
  /** The other tabs hear of it when this is really on the disk. */
  const tryWrite = async <T>(
    work: (transaction: IDBTransaction, done: (value: T) => void) => void,
  ): Promise<Result<T>> => {
    const written = await tryUse(DATABASE, 'readwrite', work, 'strict');
    if (written.ok) channel.postMessage(null);
    return written;
  };
  return {
    tryList: () =>
      tryUse<ListedPhoto[]>(DATABASE, 'readonly', (transaction, done) => {
        const thumbnails = transaction.objectStore(THUMBNAILS);
        read<DevicePhoto[]>(transaction.objectStore(PHOTOS).getAll(), (photos) =>
          read<IDBValidKey[]>(thumbnails.getAllKeys(), (keys) =>
            read<Blob[]>(thumbnails.getAll(), (blobs) => {
              const byId = new Map(keys.map((key, i) => [key, blobs[i]]));
              done(photos.map((photo) => ({ ...photo, thumbnail: byId.get(photo.id) ?? null })));
            }),
          ),
        );
      }),
    tryListPhotos: () =>
      tryUse<DevicePhoto[]>(DATABASE, 'readonly', (transaction, done) =>
        read<DevicePhoto[]>(transaction.objectStore(PHOTOS).getAll(), done),
      ),
    async tryChange<T>(
      id: string,
      reads: 'photo' | 'all',
      work: (stored: Stored) => { result: T; change?: Change },
    ) {
      let isChanged = false;
      const changed = await tryUse<{ result: T }>(
        DATABASE,
        'readwrite',
        (transaction, done) => {
          const [photos, steps, thumbnails] = storesOf(transaction);
          const decide = (stored: Stored) => {
            const { result, change } = work(stored);
            if (change?.photo) photos.put(change.photo, id);
            if (change?.history) steps.put(change.history, id);
            if (change?.thumbnail) thumbnails.put(change.thumbnail, id);
            if (change?.remove) for (const store of storesOf(transaction)) store.delete(id);
            isChanged = change !== undefined;
            done({ result });
          };
          read<DevicePhoto | undefined>(photos.get(id), (found) => {
            const photo = found ?? null;
            if (reads === 'photo') decide({ photo, history: null });
            else read<unknown>(steps.get(id), (history) => decide({ photo, history }));
          });
        },
        'strict',
      );
      if (!changed.ok) return changed;
      if (isChanged) channel.postMessage(null);
      return ok(changed.value.result);
    },
    tryTake: async (ids) => {
      const thumbnails = await tryCopyThumbnails(ids);
      if (!thumbnails.ok) return thumbnails;
      return tryWrite<StoredPhoto[]>((transaction, done) => {
        const stores = storesOf(transaction);
        const [photos, steps] = stores;
        const taken: StoredPhoto[] = [];
        done(taken);
        for (const id of ids) {
          read<DevicePhoto | undefined>(photos.get(id), (photo) => {
            if (!photo) return;
            read<unknown>(steps.get(id), (history) => {
              taken.push({ photo, history, thumbnail: thumbnails.value.get(id) ?? null });
              for (const store of stores) store.delete(id);
            });
          });
        }
      });
    },
    tryPutBack: (stored) =>
      tryWrite<string[]>((transaction, done) => {
        const [photos, steps, thumbnails] = storesOf(transaction);
        const back: string[] = [];
        done(back);
        for (const { photo, history, thumbnail } of stored) {
          const { id } = photo;
          read<number>(photos.count(id), (count) => {
            if (count > 0) return;
            photos.put(photo, id);
            steps.put(history, id);
            if (thumbnail) thumbnails.put(thumbnail, id);
            back.push(id);
          });
        }
      }),
    onChange: (listener) => channel.addEventListener('message', listener),
  };
}
