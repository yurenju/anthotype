// The files that are on this device until they are safe in the cloud. Each one
// is the only copy that is left once a card has been erased, so:
//
// - A file is written and flushed to OPFS first. Only then it gets a record in
//   IndexedDB, and only then the page may say that it is here.
// - Whatever is in OPFS without a record is what a crash has left behind. It
//   is removed, but only while no tab is in the middle of copying.
// - It is deleted when the Worker has said `stored` for its hash, and its
//   thumbnail and preview are made or given up.
//
// Every tab has all records in memory and hears what the others change.
import type { ErrorCode } from '../../../shared/errors.ts';
import type { FileDetails, FileKind } from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { uploads } from '../copies.ts';
import { type Database, tryUse } from '../database.ts';
import { needsCopy, withoutGone } from './rules.ts';

export interface QueuedFile {
  /** A UUID: its name in OPFS, and the one that its photo gets if it is a new one. */
  id: string;
  /** The `id` of the first file of the same photo on this device. */
  photo: string;
  /**
   * What someone has chosen together with it, at the same time. Records of
   * older pages have none, see `choiceOf`.
   */
  choice?: string;
  /** What the server calls the photo. Null until the file is announced. */
  photoId: string | null;
  /** The last `photoId`, while the file has to be announced once more. */
  acceptedInto?: string;
  /**
   * The photo of the library that it seems to belong to, although the cloud has
   * not accepted it there. Null when nobody knows of one.
   */
  joins: string | null;
  /** Someone knew that its photo is in the trash, and wants it back. Until the cloud has heard it. */
  giveBack?: boolean;
  /** The cloud has said that its photo is in the trash. */
  trashed?: boolean;
  /**
   * What Lightroom calls it. Then there is no copy on this device, and the file is
   * read from the folder of Lightroom, see lightroom/mover.ts.
   */
  lightroom?: string;
  /** Whether the library was asked if it has this content. */
  checked: boolean;
  importId: string;
  hash: string;
  name: string;
  size: number;
  modifiedAt: number;
  modifiedOffset: number;
  kind: FileKind;
  displayable: boolean;
  capturedAt: number | null;
  utcOffset: number | null;
  ratio: number | null;
  color: number | null;
  details: FileDetails;
  addedAt: number;
  /** Whether the thumbnail and the preview still have to be made. */
  needsImages: boolean;
  /** Goes up before each try, because a file may crash the page. */
  imageTries: number;
  /** Images that the server does not have yet. */
  imagesToSend: ('thumbnail' | 'preview')[];
  /** Of a large file. The server knows which parts it has. */
  uploadId: string | null;
  /** How often everything that was sent had to be sent again. The copy may be damaged. */
  refusals: number;
  /** The original is safe in the cloud. The copy here only stays while `needsImages`. */
  stored: boolean;
  /** The library had the same content before. Until it is `stored`, only the check has said so. */
  duplicate: boolean;
  /** Why it did not work several times. If it is `stored`, only its images are missing. */
  failure: ErrorCode | null;
}
export interface QueuedImages {
  thumbnail: Blob;
  preview: Blob;
}

const FILES = 'files';
const IMAGES = 'images';
const DATABASE: Database = {
  name: 'anthotype-uploads',
  stores: [FILES, IMAGES],
  stage: 'uploads',
};

export interface Changes {
  put?: QueuedFile[];
  /** Null removes them. */
  images?: [id: string, images: QueuedImages | null][];
  remove?: string[];
}

const readAll = <T>(store: IDBObjectStore, done: (values: T[]) => void) => {
  const request = store.getAll();
  request.onsuccess = () => done(request.result as T[]);
};

class Queue {
  readonly files = new Map<string, QueuedFile>();
  readonly images = new Map<string, QueuedImages>();
  readonly #listeners = new Set<() => void>();
  readonly #channel = new BroadcastChannel('anthotype-uploads');
  /** What other tabs have changed while this one was still reading. */
  #early: Changes[] | null = [];

  constructor() {
    this.#channel.addEventListener('message', ({ data }: MessageEvent<Changes>) => {
      if (this.#early) this.#early.push(data);
      else this.#apply(data);
    });
  }

  /** Whether it is known what waits on this device. */
  get isRead(): boolean {
    return this.#early === null;
  }

  /** Call it once, before anything else. */
  async tryRead(): Promise<Result<null>> {
    type Read = [files: QueuedFile[], images: (QueuedImages & { id: string })[]];
    const read = await tryUse<Read>(DATABASE, 'readonly', (transaction, done) =>
      readAll<QueuedFile>(transaction.objectStore(FILES), (files) =>
        readAll<QueuedImages & { id: string }>(transaction.objectStore(IMAGES), (images) =>
          done([files, images]),
        ),
      ),
    );
    if (!read.ok) return read;
    const [files, images] = read.value;
    const early = this.#early ?? [];
    this.#early = null;
    this.#apply({ put: files, images: images.map((entry) => [entry.id, entry]) });
    for (const changes of early) this.#apply(changes);
    return ok(null);
  }

  subscribe(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /**
   * Resolves when it is really on the disk. A record that someone else has
   * removed in the meantime does not come back: its copy is gone as well.
   */
  async tryChange(changes: Changes): Promise<Result<null>> {
    const { put = [], images = [], remove = [] } = changes;
    const ids = [...put.map(({ id }) => id), ...images.map(([id]) => id)];
    const known = new Set(ids.filter((id) => this.files.has(id)));
    const gone = new Set<string>();
    let written = changes;
    const result = await tryUse<null>(
      DATABASE,
      'readwrite',
      (transaction, done) => {
        const [files, pictures] = [FILES, IMAGES].map((name) => transaction.objectStore(name)) as [
          IDBObjectStore,
          IDBObjectStore,
        ];
        const write = () => {
          written = withoutGone(changes, gone);
          for (const file of written.put ?? []) files.put(file, file.id);
          for (const [id, value] of written.images ?? []) {
            if (value) pictures.put({ ...value, id }, id);
            else pictures.delete(id);
          }
          for (const id of remove) {
            files.delete(id);
            pictures.delete(id);
          }
        };
        let left = known.size;
        if (left === 0) write();
        for (const id of known) {
          const count = files.count(id);
          count.onsuccess = () => {
            if (count.result === 0) gone.add(id);
            if (--left === 0) write();
          };
        }
        done(null);
      },
      'strict',
    );
    if (!result.ok) return result;
    this.#apply(written);
    this.#channel.postMessage(written);
    return ok(null);
  }

  #apply({ put = [], images = [], remove = [] }: Changes): void {
    for (const file of put) this.files.set(file.id, file);
    for (const [id, value] of images) {
      if (value) this.images.set(id, value);
      else this.images.delete(id);
    }
    for (const id of remove) {
      this.files.delete(id);
      this.images.delete(id);
    }
    for (const listener of this.#listeners) listener();
  }
}

/** There is one for the page. */
export const queue = new Queue();

/** Removes what was not finished when a tab was closed. */
export const removeLeftovers = (): Promise<void> =>
  uploads.removeLeftovers(() =>
    tryUse<Set<string>>(DATABASE, 'readonly', (transaction, done) =>
      readAll<QueuedFile>(transaction.objectStore(FILES), (files) =>
        done(new Set(files.filter(needsCopy).map(({ id }) => id))),
      ),
    ),
  );
