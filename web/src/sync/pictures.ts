// How photos look after their edits, until the cloud has it. The tab that edits
// a photo makes the pictures, and the one that syncs sends them.
//
// They have a database of their own: losing one only means that the next visit
// to the photo makes it again.
import type { Result } from '../../../shared/result.ts';
import { type Database, tryUse } from '../database.ts';
import type { ShownLook } from './look.ts';

export interface EditedPicture extends ShownLook {
  /** The id of the step that it shows. */
  step: string;
  madeAt: number;
  /** Of these steps. Missing when an older version has made it. */
  editedAt?: number;
}

/** One for each photo, by the hash of its original. */
export interface Pictures {
  tryListIds(): Promise<Result<string[]>>;
  tryRead(id: string): Promise<Result<EditedPicture | null>>;
  /** Replaces the last one. */
  tryWrite(id: string, picture: EditedPicture): Promise<Result<null>>;
  /** With a step, not when it shows another one by now. */
  tryRemove(id: string, step?: string): Promise<Result<null>>;
  /** Someone else has written one, in another tab or in this one. */
  onWrite(listener: () => void): void;
}

const STORE = 'pictures';
const DATABASE: Database = { name: 'anthotype-pictures', stores: [STORE], stage: 'pictures' };

export function openPictures(): Pictures {
  const channel = new BroadcastChannel(DATABASE.name);
  return {
    tryListIds: () =>
      tryUse<string[]>(DATABASE, 'readonly', (transaction, done) => {
        const request = transaction.objectStore(STORE).getAllKeys();
        request.onsuccess = () => done(request.result as string[]);
      }),
    tryRead: (id) =>
      tryUse<EditedPicture | null>(DATABASE, 'readonly', (transaction, done) => {
        const request = transaction.objectStore(STORE).get(id);
        request.onsuccess = () => done((request.result as EditedPicture | undefined) ?? null);
      }),
    tryWrite: async (id, picture) => {
      const written = await tryUse<null>(DATABASE, 'readwrite', (transaction, done) => {
        transaction.objectStore(STORE).put(picture, id);
        done(null);
      });
      if (written.ok) channel.postMessage(null);
      return written;
    },
    tryRemove: (id, step) =>
      tryUse<null>(DATABASE, 'readwrite', (transaction, done) => {
        const store = transaction.objectStore(STORE);
        const request = store.get(id);
        request.onsuccess = () => {
          const shown = (request.result as EditedPicture | undefined)?.step;
          if (!step || shown === step) store.delete(id);
        };
        done(null);
      }),
    onWrite: (listener) => channel.addEventListener('message', listener),
  };
}
