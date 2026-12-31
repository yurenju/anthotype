// What is left to bring over, on this device. It survives a reload, together with
// the folders: the browser only asks once more whether they may be read.
//
// A database of its own, because the one of the queue is read as a whole by every
// tab and after every change, and this may have ten thousands of photos.
import type { LightroomAlbum } from '../../../shared/lightroom.ts';
import type { Result } from '../../../shared/result.ts';
import { type Database, tryUse } from '../database.ts';
import type { FolderHandle } from './folders.ts';
import type { LeftOut, LeftOutReason, MoveItem } from './plan.ts';

/** One import from Lightroom, from its beginning until someone has seen how it ended. */
export interface Move {
  /** A UUID. */
  id: string;
  roots: { id: number; folder: FolderHandle }[];
  isPaused: boolean;
  /** Nothing is left. */
  hasEnded: boolean;
  photos: number;
  photosDone: number;
  bytes: number;
  bytesDone: number;
  leftOut: LeftOut;
  /** Photos of the library that only get what Lightroom says about them. */
  marks: number;
  // Missing when a version without albums and directions has begun it.
  /** What is known about the albums of the photos. */
  albums?: LightroomAlbum[];
  /** The ids of albums here that have got photos. */
  albumsDone?: string[];
  turned?: number;
  /** Photos that could not be turned. The next import tries it again. */
  notTurned?: number;
}
export interface Items {
  uploads: MoveItem[];
  marks: MoveItem[];
}

export interface MoveStore {
  tryRead(): Promise<Result<(Move & { left: Items }) | null>>;
  /** In place of whatever was there. */
  tryStart(move: Move, items: Items): Promise<Result<null>>;
  /** Null when another import has taken its place. */
  tryChange(
    id: string,
    change: (move: Move) => Move,
    done?: string[],
  ): Promise<Result<Move | null>>;
  tryClear(): Promise<Result<null>>;
}

const MOVE = 'move';
const UPLOADS = 'uploads';
const MARKS = 'marks';
const DATABASE: Database = {
  name: 'anthotype-lightroom',
  stores: [MOVE, UPLOADS, MARKS],
  stage: 'lightroom',
};
/** There is only one at a time. */
const NOW = 'now';
/** The keys are in the order of the import. */
const keyOf = (index: number): string => String(index).padStart(8, '0');

export const moveStore: MoveStore = {
  tryRead: () =>
    tryUse(DATABASE, 'readonly', (transaction, done) => {
      const move = transaction.objectStore(MOVE).get(NOW);
      move.onsuccess = () => {
        if (!move.result) return done(null);
        const uploads = transaction.objectStore(UPLOADS).getAll();
        uploads.onsuccess = () => {
          const marks = transaction.objectStore(MARKS).getAll();
          marks.onsuccess = () =>
            done({
              ...(move.result as Move),
              left: { uploads: uploads.result as MoveItem[], marks: marks.result as MoveItem[] },
            });
        };
      };
    }),

  tryStart: (move, { uploads, marks }) =>
    tryUse(DATABASE, 'readwrite', (transaction, done) => {
      for (const [name, items] of [
        [UPLOADS, uploads],
        [MARKS, marks],
      ] as const) {
        const store = transaction.objectStore(name);
        store.clear();
        for (const [index, item] of items.entries()) store.put(item, `${keyOf(index)} ${item.id}`);
      }
      transaction.objectStore(MOVE).put(move, NOW);
      done(null);
    }),

  tryChange: (id, change, finished = []) =>
    tryUse(DATABASE, 'readwrite', (transaction, done) => {
      const store = transaction.objectStore(MOVE);
      const read = store.get(NOW);
      read.onsuccess = () => {
        const move = read.result as Move | undefined;
        if (move?.id !== id) return done(null);
        const next = change(move);
        store.put(next, NOW);
        done(next);
        if (finished.length === 0) return;
        const wanted = new Set(finished);
        for (const name of [UPLOADS, MARKS]) {
          // Those that are done are near the beginning.
          const items = transaction.objectStore(name).openKeyCursor();
          items.onsuccess = () => {
            const cursor = items.result;
            if (!cursor || wanted.size === 0) return;
            const id = (cursor.key as string).slice(9);
            if (wanted.delete(id)) transaction.objectStore(name).delete(cursor.key);
            cursor.continue();
          };
        }
      };
    }),

  tryClear: () =>
    tryUse(DATABASE, 'readwrite', (transaction, done) => {
      for (const name of DATABASE.stores) transaction.objectStore(name).clear();
      done(null);
    }),
};

export const withLeftOut = (
  move: Move,
  reason: LeftOutReason,
  photos = 1,
): Pick<Move, 'leftOut'> => ({
  leftOut: { ...move.leftOut, [reason]: (move.leftOut[reason] ?? 0) + photos },
});
