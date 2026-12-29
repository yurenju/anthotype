// What the cloud has said about the photos that were edited on this device.
// Without a network, nothing else tells which files a photo of the list has, and
// so which of the kept originals and steps belong to it.
//
// - Only photos with steps on this device are kept, and only as long as these
//   are here.
// - It is a copy that may be old. The cloud always comes first. After the cloud
//   has got steps or a picture, it is asked again, but not after every step of a
//   photo that is still being edited.
// - After a logout, nothing of it stays, also not from an answer that was on
//   its way.
import {
  type CheckedFiles,
  type CheckFiles,
  MAX_FILES_PER_CHECK,
  type Photo,
} from '../../../shared/library.ts';
import type { Result } from '../../../shared/result.ts';
import { json } from '../cloud/api.ts';
import type { Pictures } from '../sync/pictures.ts';
import type { FileLooks } from './file-looks.ts';

export interface KnownSurroundings {
  store: {
    tryReadAll(): Promise<Result<Photo[]>>;
    tryWrite(photo: Photo): Promise<Result<null>>;
    tryRemove(ids: readonly string[]): Promise<Result<null>>;
    tryClear(): Promise<Result<null>>;
  };
  /**
   * The originals that have steps here, by their hash, with the revision that
   * the cloud has. Null until that is known.
   */
  edited: () => ReadonlyMap<string, { revision: number }> | null;
  /** Someone is editing this photo, so its steps are going to change again. */
  isOpen: (id: string) => boolean;
  /** Whether someone is logged in on this device, as far as all tabs know. */
  mayKeep: () => boolean;
  tryApi: <T>(path: string, init?: RequestInit) => Promise<Result<T>>;
}

/** Someone may edit one of the photos that they have just looked at. */
const MAX_SEEN = 20;

/** Nobody waits for it. */
const LOW = { priority: 'low' } as const;

export class KnownPhotos {
  readonly #around: KnownSurroundings;
  readonly #photos = new Map<string, Photo>();
  readonly #seen = new Map<string, Photo>();
  /** The library does not have these, until something was uploaded. */
  readonly #foreign = new Set<string>();
  /** Photos with a new picture in the cloud. */
  readonly #renewed = new Set<string>();
  /** The revisions that the cloud was asked about, by the hash. Once is enough. */
  readonly #asked = new Map<string, number>();
  readonly #listeners = new Set<(photo: Photo) => void>();
  #reading: Promise<void> | null = null;
  #refreshing: Promise<void> | null = null;
  #isStale = false;
  /** Changes with every logout. */
  #visit = 0;

  constructor(around: KnownSurroundings) {
    this.#around = around;
  }

  #read(): Promise<void> {
    this.#reading ??= this.#around.store.tryReadAll().then((read) => {
      if (!read.ok) return console.warn(read.error);
      // What has come from the cloud in the meantime is newer.
      for (const photo of read.value) {
        if (!this.#photos.has(photo.id)) this.#photos.set(photo.id, photo);
      }
    });
    return this.#reading;
  }

  find = async (id: string): Promise<Photo | null> => {
    await this.#read();
    return (this.#around.mayKeep() && this.#photos.get(id)) || null;
  };

  /** The photo that an original belongs to. */
  findByFile = async (hash: string): Promise<Photo | null> => {
    await this.#read();
    if (!this.#around.mayKeep()) return null;
    const photos = [...this.#photos.values()];
    return photos.find(({ files }) => files.some((file) => file.hash === hash)) ?? null;
  };

  /** Whether the next visit finds the photo of this original. Writing it takes a moment. */
  isStored = async (hash: string): Promise<boolean> => {
    const read = await this.#around.store.tryReadAll();
    return read.ok && read.value.some((photo) => hashesOf(photo).includes(hash));
  };

  /** Hears of every answer of the cloud about a photo. */
  onAnswer = (listener: (photo: Photo) => void): void => void this.#listeners.add(listener);

  /** The cloud has just said this. */
  note = (photo: Photo): void => {
    for (const listener of this.#listeners) listener(photo);
    this.#seen.delete(photo.id);
    this.#seen.set(photo.id, photo);
    for (const id of this.#seen.keys()) {
      if (this.#seen.size <= MAX_SEEN) break;
      this.#seen.delete(id);
    }
    if (this.#isEdited(photo)) void this.#keep(photo, this.#visit);
  };

  /** Call it whenever the edited photos have changed, or the cloud can be asked again. */
  refresh = (): Promise<void> => {
    this.#isStale = true;
    this.#refreshing ??= this.#refresh().finally(() => (this.#refreshing = null));
    return this.#refreshing;
  };

  /** The cloud has got a picture of this original. */
  renew = async (hash: string): Promise<void> => {
    await this.#read();
    const photo = [...this.#photos.values()].find((photo) => hashesOf(photo).includes(hash));
    if (photo) this.#renewed.add(photo.id);
    return this.refresh();
  };

  /** The cloud may have photos now that it did not have before. */
  lookAgain = (): Promise<void> => {
    this.#foreign.clear();
    return this.refresh();
  };

  async clear(): Promise<void> {
    this.#visit++;
    this.#photos.clear();
    this.#seen.clear();
    this.#foreign.clear();
    this.#renewed.clear();
    this.#asked.clear();
    const cleared = await this.#around.store.tryClear();
    if (!cleared.ok) console.warn(cleared.error);
  }

  #isEdited({ files }: Photo): boolean {
    const edited = this.#around.edited();
    return files.some(({ hash }) => edited?.has(hash));
  }

  async #keep(photo: Photo, visit: number): Promise<void> {
    await this.#read();
    const { store, mayKeep } = this.#around;
    if (visit !== this.#visit || !mayKeep()) return;
    const before = this.#photos.get(photo.id);
    this.#photos.set(photo.id, photo);
    if (JSON.stringify(before) === JSON.stringify(photo)) return;
    const written = await store.tryWrite(photo);
    if (!written.ok) return console.warn(written.error);
    // The logout came while it was being written, perhaps in another tab.
    if (visit === this.#visit && mayKeep()) return;
    const removed = await store.tryRemove([photo.id]);
    if (!removed.ok) console.warn(removed.error);
  }

  async #refresh(): Promise<void> {
    await this.#read();
    while (this.#isStale) {
      this.#isStale = false;
      const visit = this.#visit;
      const edited = this.#around.edited();
      if (!edited || !this.#around.mayKeep()) return;
      await this.#removeUnedited();
      const known = new Set([...this.#photos.values()].flatMap(hashesOf));
      const missing: string[] = [];
      for (const hash of edited.keys()) {
        if (known.has(hash) || this.#foreign.has(hash)) continue;
        const seen = [...this.#seen.values()].find((photo) => hashesOf(photo).includes(hash));
        if (seen) await this.#keep(seen, visit);
        else missing.push(hash);
      }
      if (!(await this.#fetch(missing, visit)) || !(await this.#renew(visit))) return;
    }
  }

  /** Whether the cloud has got steps of the photo since it has said this. */
  #isOld({ id, files }: Photo): boolean {
    if (this.#around.isOpen(id)) return false;
    return files.some(({ hash, edits }) => {
      const revision = this.#around.edited()?.get(hash)?.revision ?? 0;
      // After an older copy of the database was put back, it stays behind.
      return revision > (edits?.revision ?? 0) && this.#asked.get(hash) !== revision;
    });
  }

  /** Asks again about the photos that have changed. False as in `#fetch`. */
  async #renew(visit: number): Promise<boolean> {
    for (const photo of [...this.#photos.values()]) {
      const { id, files } = photo;
      if (!this.#renewed.has(id) && !this.#isOld(photo)) continue;
      const revisions = files.map(
        ({ hash }) => [hash, this.#around.edited()?.get(hash)?.revision ?? 0] as const,
      );
      // Not after the answer, or one that comes in the meantime is missed.
      this.#renewed.delete(id);
      if (!(await this.#fetchOne(id, visit))) {
        if (visit === this.#visit) this.#renewed.add(id);
        return false;
      }
      for (const [hash, revision] of revisions) this.#asked.set(hash, revision);
    }
    return true;
  }

  async #fetchOne(id: string, visit: number): Promise<boolean> {
    const photo = await this.#around.tryApi<Photo>(`/api/photos/${id}`, LOW);
    if (visit !== this.#visit) return false;
    if (!photo.ok) return photo.error.code === 'NOT_FOUND';
    for (const listener of this.#listeners) listener(photo.value);
    await this.#keep(photo.value, visit);
    return true;
  }

  async #removeUnedited(): Promise<void> {
    const ids = [...this.#photos.values()]
      .filter((photo) => !this.#isEdited(photo))
      .map(({ id }) => id);
    if (ids.length === 0) return;
    for (const id of ids) this.#photos.delete(id);
    const removed = await this.#around.store.tryRemove(ids);
    if (!removed.ok) console.warn(removed.error);
  }

  /** False when the cloud does not answer. The next `refresh` goes on. */
  async #fetch(hashes: readonly string[], visit: number): Promise<boolean> {
    const { tryApi } = this.#around;
    for (let start = 0; start < hashes.length; start += MAX_FILES_PER_CHECK) {
      const batch = hashes.slice(start, start + MAX_FILES_PER_CHECK);
      const question: CheckFiles = { files: batch.map((hash) => ({ hash })) };
      const checked = await tryApi<CheckedFiles>('/api/files/check', { ...json(question), ...LOW });
      if (!checked.ok || visit !== this.#visit) return false;
      const { photos } = checked.value;
      for (const [index, hash] of batch.entries()) if (!photos[index]) this.#foreign.add(hash);
      for (const id of new Set(photos.filter((id) => id !== null))) {
        if (!(await this.#fetchOne(id, visit))) return false;
      }
    }
    return true;
  }
}

const hashesOf = ({ files }: Photo): string[] => files.map(({ hash }) => hash);

/**
 * Edited pictures that wait for the cloud. After a reload without a network, the
 * library would otherwise show how the photos were before. The sync sends them.
 */
export async function showWaitingLooks(
  pictures: Pick<Pictures, 'tryListIds' | 'tryRead'>,
  known: Pick<KnownPhotos, 'findByFile'>,
  looks: Pick<FileLooks, 'show'>,
): Promise<void> {
  const ids = await pictures.tryListIds();
  if (!ids.ok) return console.warn(ids.error);
  for (const hash of ids.value) {
    const photo = await known.findByFile(hash);
    if (!photo) continue;
    const picture = await pictures.tryRead(hash);
    if (picture.ok && picture.value) await looks.show(photo.id, hash, picture.value);
  }
}
