// Which file of a photo the library shows, before the cloud says so. Every file
// has edits of its own, and the library shows the one that was edited last, like
// PHOTOS_WITH_EDITS in the Worker. Someone who undoes the edits of one file sees
// the other edited file again, and not the original for a moment.
//
// What is known about a file comes from two places: the pictures that this
// device has made, and what the cloud has said last. The later one counts.
import type { Photo } from '../../../shared/library.ts';
import type { Result } from '../../../shared/result.ts';
import { Store } from '../store.ts';
import type { OwnLook } from '../sync/look.ts';
import type { EditedPicture } from '../sync/pictures.ts';

export interface FileLooksSurroundings {
  /** The pictures that wait for the cloud. */
  pictures: { tryRead(hash: string): Promise<Result<EditedPicture | null>> };
  /** The files of a photo, and what the cloud has said about it last. */
  find: (id: string) => Promise<{ hashes: readonly string[]; photo: Photo | null }>;
  library: { showLook(id: string, look: OwnLook | null): void };
}

/** How a file looks after its edits. Null when nothing is left of them. */
export interface FileLook {
  look: OwnLook | null;
  editedAt: number;
}

const timeOf = ({ editedAt, madeAt }: EditedPicture): number => editedAt ?? madeAt;

const editsOf = (photo: Pick<Photo, 'files'> | null, hash: string) =>
  photo?.files.find((file) => file.hash === hash)?.edits ?? null;

/** Whether no other device has gone on with the file since. */
export const isNewer = (
  photo: Pick<Photo, 'files'> | null,
  hash: string,
  own: EditedPicture,
): boolean => timeOf(own) >= (editsOf(photo, hash)?.editedAt ?? Number.NEGATIVE_INFINITY);

/** `own` is what this device has made of the file. Null when nobody has edited it. */
export function lookOfFile(
  photo: Pick<Photo, 'files'> | null,
  hash: string,
  own: EditedPicture | null | undefined,
): FileLook | null {
  if (own && isNewer(photo, hash, own)) {
    return { look: own.isOriginal ? null : own, editedAt: timeOf(own) };
  }
  return editsOf(photo, hash);
}

interface Chosen {
  hash: string;
  look: OwnLook;
  editedAt: number;
  /** The picture is from this device. */
  isOwn: boolean;
}

export class FileLooks {
  /** Of the photo that is open, by the hash of the file. */
  readonly store = new Store<{ photo: string | null; own: ReadonlyMap<string, EditedPicture> }>({
    photo: null,
    own: new Map(),
  });
  readonly #around: FileLooksSurroundings;
  /** One after the other, so that the last one stays. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(around: FileLooksSurroundings) {
    this.#around = around;
  }

  /** Someone is going to choose between the files of this photo. */
  open = (id: string): Promise<void> =>
    this.#run(async () => {
      const { hashes } = await this.#around.find(id);
      this.store.set({ photo: id, own: await this.#readOwn(id, hashes) });
    });

  /** After a logout, nothing stays. */
  clear = (): Promise<void> =>
    this.#run(async () => this.store.set({ photo: null, own: new Map() }));

  /**
   * The file has a new picture. Null: another device has gone on with it, and
   * the cloud says how it looks.
   */
  show = (id: string, hash: string, picture: EditedPicture | null): Promise<void> =>
    this.#run(async () => {
      const { hashes, photo } = await this.#around.find(id);
      const files = [hash, ...hashes.filter((other) => other !== hash)];
      const own = await this.#readOwn(id, files);
      const before = own.get(hash);
      if (!picture) own.delete(hash);
      // Someone may have edited it again since this one was read.
      else if (!before || timeOf(before) <= timeOf(picture)) own.set(hash, picture);
      if (this.store.get().photo === id) this.store.set({ own });
      const last = this.#choose(files, photo, own);
      // Without a picture from here, the cloud already says what is right.
      const isKnown = !picture && !last?.isOwn;
      this.#around.library.showLook(id, isKnown ? null : (last?.look ?? picture));
    });

  /** The file whose edits the library shows. Null when nobody has edited any, or nobody knows. */
  shownFile = (id: string): Promise<string | null> => {
    let shown: string | null = null;
    return this.#run(async () => {
      const { hashes, photo } = await this.#around.find(id);
      const own = await this.#readOwn(id, hashes);
      shown = this.#choose(hashes, photo, own)?.hash ?? null;
    }).then(() => shown);
  };

  #choose(
    files: readonly string[],
    photo: Photo | null,
    own: ReadonlyMap<string, EditedPicture>,
  ): Chosen | null {
    let last: Chosen | null = null;
    for (const hash of files) {
      const { look = null, editedAt = 0 } = lookOfFile(photo, hash, own.get(hash)) ?? {};
      if (!look || (last && editedAt <= last.editedAt)) continue;
      last = { hash, look, editedAt, isOwn: look === own.get(hash) };
    }
    return last;
  }

  /** What this device has made of these files, and the cloud may not have. */
  async #readOwn(id: string, hashes: readonly string[]): Promise<Map<string, EditedPicture>> {
    const waiting = hashes.map(async (hash): Promise<[string, EditedPicture][]> => {
      const read = await this.#around.pictures.tryRead(hash);
      if (!read.ok) console.warn(read.error);
      return read.ok && read.value ? [[hash, read.value]] : [];
    });
    const { photo, own } = this.store.get();
    // Those that were just sent are not there anymore.
    return new Map([...(await Promise.all(waiting)).flat(), ...(photo === id ? own : [])]);
  }

  #run(work: () => Promise<void>): Promise<void> {
    const done = this.#queue.then(work).catch(console.warn);
    this.#queue = done;
    return done;
  }
}
