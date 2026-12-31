// Which file of a photo the library shows, before the cloud says so. Every file
// has edits of its own, and the library shows the one that was edited last, like
// PHOTOS_WITH_EDITS in the Worker. Someone who undoes the edits of one file sees
// the other edited file again, and not the original for a moment. But not one that
// only an import has turned: that would look as if undoing did not work.
//
// What is known about a file comes from two places: the pictures that this
// device has made, and what the cloud has said last. The later one counts.
import { isByImport } from '../../../shared/edits.ts';
import type { Photo } from '../../../shared/library.ts';
import type { Result } from '../../../shared/result.ts';
import { Store } from '../store.ts';
import { isStored, nameOf, type OwnLook } from '../sync/look.ts';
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

/**
 * `own` is what this device has made of the file. Null when nobody has edited it.
 * Once the cloud has the same picture, its time counts: this device may have
 * another one for the same steps, and then the two would show different files.
 */
export function lookOfFile(
  photo: Pick<Photo, 'files'> | null,
  hash: string,
  own: EditedPicture | null | undefined,
): FileLook | null {
  const edits = editsOf(photo, hash);
  if (own && isNewer(photo, hash, own)) {
    const isSame = !own.isOriginal && edits?.look?.thumbnail === nameOf(own.thumbnail);
    return { look: own.isOriginal ? null : own, editedAt: isSame ? edits.editedAt : timeOf(own) };
  }
  return edits;
}

/** Whether it was said before the other one. Answers can overtake each other. */
const isOlder = (photo: Photo, other: Photo): boolean =>
  photo.files.some(({ hash, edits }) => {
    const { revision = 0, look = null } = editsOf(other, hash) ?? {};
    const mine = edits?.revision ?? 0;
    return mine < revision || (mine === revision && !edits?.look && look !== null);
  });

interface Chosen {
  hash: string;
  look: OwnLook;
  editedAt: number;
  /** The picture is from this device. */
  isOwn: boolean;
}

/**
 * The file whose edits the library shows. Null when it shows the original: none
 * has any, or nothing is left of what someone has done.
 */
export function lastEdited(
  files: readonly string[],
  photo: Photo | null,
  own: ReadonlyMap<string, EditedPicture>,
): Chosen | null {
  const known = files.flatMap((hash) => {
    const file = lookOfFile(photo, hash, own.get(hash));
    return file ? [{ hash, ...file }] : [];
  });
  const byHand = known.filter((file) => !isByImport(file));
  let last: Chosen | null = null;
  for (const { hash, look, editedAt } of byHand.length > 0 ? byHand : known) {
    if (!look || (last && editedAt <= last.editedAt)) continue;
    last = { hash, look, editedAt, isOwn: look === own.get(hash) };
  }
  return last;
}

/** What this device knows about how the photo looks. Null: the cloud says it. */
function shownLook(
  files: readonly string[],
  photo: Photo | null,
  own: ReadonlyMap<string, EditedPicture>,
): OwnLook | null {
  const reset = files.flatMap((hash) => {
    const mine = own.get(hash);
    return mine?.isOriginal && isNewer(photo, hash, mine) ? [mine] : [];
  });
  return lastEdited(files, photo, own)?.look ?? reset[0] ?? null;
}

export class FileLooks {
  /** Of the photo that is open, by the hash of the file. */
  readonly store = new Store<{ photo: string | null; own: ReadonlyMap<string, EditedPicture> }>({
    photo: null,
    own: new Map(),
  });
  readonly #around: FileLooksSurroundings;
  /** What the cloud has said last, of the photos that this is about. */
  readonly #heard = new Map<string, Photo>();
  /** The thumbnails of this device that the library was told to show. */
  readonly #shown = new Map<string, string>();
  /** One after the other, so that the last one stays. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(around: FileLooksSurroundings) {
    this.#around = around;
  }

  /** Someone is going to choose between the files of this photo. */
  open = (id: string): Promise<void> =>
    this.#run(async () => {
      const { hashes } = await this.#find(id);
      this.store.set({ photo: id, own: await this.#readOwn(id, hashes) });
    });

  /** After a logout, nothing stays. */
  clear = (): Promise<void> =>
    this.#run(async () => {
      this.#heard.clear();
      this.#shown.clear();
      this.store.set({ photo: null, own: new Map() });
    });

  /**
   * The cloud has just said this. It decides which file comes first, also when
   * this device has shown another one so far.
   */
  hear = (photo: Photo): Promise<void> =>
    this.#run(async () => {
      const { id } = photo;
      const shown = this.#shown.get(id);
      const before = this.#heard.get(id);
      if (before ? isOlder(photo, before) : !shown && this.store.get().photo !== id) return;
      this.#heard.set(id, photo);
      // The answer may be from before the cloud got the picture, and comes late.
      if (!shown || !photo.files.some(({ edits }) => edits?.look?.thumbnail === shown)) return;
      const { hashes } = await this.#find(id);
      const look = shownLook(hashes, photo, await this.#readOwn(id, hashes));
      if (!look || nameOf(look.thumbnail) !== shown) this.#showLook(id, look);
    });

  async #find(id: string) {
    const { hashes, photo } = await this.#around.find(id);
    return { hashes, photo: this.#heard.get(id) ?? photo };
  }

  #showLook(id: string, look: OwnLook | null): void {
    if (look && !isStored(look)) this.#shown.set(id, nameOf(look.thumbnail));
    else this.#shown.delete(id);
    this.#around.library.showLook(id, look);
  }

  /**
   * The file has a new picture. Null: another device has gone on with it, and
   * the cloud says how it looks.
   */
  show = (id: string, hash: string, picture: EditedPicture | null): Promise<void> =>
    this.#run(async () => {
      const { hashes, photo } = await this.#find(id);
      const files = [hash, ...hashes.filter((other) => other !== hash)];
      const own = await this.#readOwn(id, files);
      const before = own.get(hash);
      if (!picture) own.delete(hash);
      // Someone may have edited it again since this one was read.
      else if (!before || timeOf(before) <= timeOf(picture)) own.set(hash, picture);
      if (this.store.get().photo === id) this.store.set({ own });
      // Without a picture from here, the cloud already says what is right.
      const isKnown = !picture && !lastEdited(files, photo, own)?.isOwn;
      this.#showLook(id, isKnown ? null : shownLook(files, photo, own));
    });

  /** What this device has made of these files, and the cloud may not have. */
  async #readOwn(id: string, hashes: readonly string[]): Promise<Map<string, EditedPicture>> {
    const waiting = hashes.map(async (hash): Promise<[string, EditedPicture][]> => {
      const read = await this.#around.pictures.tryRead(hash);
      if (!read.ok) console.warn(read.error);
      return read.ok && read.value ? [[hash, read.value]] : [];
    });
    const all = new Map((await Promise.all(waiting)).flat());
    const { photo, own } = this.store.get();
    if (photo !== id) return all;
    // Those that were just sent are not there anymore. Another tab may have made
    // a later one than this page has seen.
    for (const [hash, picture] of own) {
      const stored = all.get(hash);
      if (!stored || timeOf(stored) <= timeOf(picture)) all.set(hash, picture);
    }
    return all;
  }

  #run(work: () => Promise<void>): Promise<void> {
    const done = this.#queue.then(work).catch(console.warn);
    this.#queue = done;
    return done;
  }
}
