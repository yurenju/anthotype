// The albums as this device knows them: what the cloud has said, with what
// someone has done here over it. They go on together with the list of the
// library, see `Companion`. Which photos exist only that list knows.
import type { AlbumChanges, AlbumFields } from '../../../shared/albums.ts';
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { tryApi } from '../cloud/api.ts';
import type { SavedAlbums } from '../library/cache.ts';
import type { Companion, Position } from '../library/library.ts';
import type { Overlaid, ValuesAfter } from '../outbox/outbox.ts';
import { Store } from '../store.ts';
import { albumOf, type AlbumValues } from './own.ts';

export interface Album {
  id: string;
  name: string;
  /** Also those in the trash. */
  photos: ReadonlySet<string>;
  /** The photo that someone has chosen, wherever it is now. See `summarize` for what stands for it. */
  cover: string | null;
}

interface State {
  /** Without the deleted ones. */
  albums: ReadonlyMap<string, Album>;
  /** The cloud has said all of it at some time. Otherwise there may be more. */
  isComplete: boolean;
}

const NO_PHOTOS: ReadonlySet<string> = new Set();
const NOTHING: State = { albums: new Map(), isComplete: false };

/** Everything around it that a test replaces. */
export interface AlbumsSurroundings {
  tryRead(): Promise<Result<SavedAlbums | null>>;
  /** Resolves to whether it was saved, see `trySaveAlbums`. */
  trySave(saved: SavedAlbums): Promise<Result<boolean>>;
  /** Whether this device has a list of the library, to which the albums belong. */
  isKept(): boolean;
  now(): number;
}

const positionOf = ({ library, change, since }: SavedAlbums): Position => ({
  ...{ library, change, time: since },
});

/** Each album that changes is copied once, and the others stay the same. */
class PhotosOfAlbums {
  readonly photos: Map<string, ReadonlySet<string>>;
  readonly #copied = new Map<string, Set<string>>();

  constructor(before?: ReadonlyMap<string, ReadonlySet<string>>) {
    this.photos = new Map(before);
  }

  put(album: string, photo: string, isIn: boolean): void {
    let own = this.#copied.get(album);
    if (!own) {
      own = new Set(this.photos.get(album));
      this.#copied.set(album, own);
      this.photos.set(album, own);
    }
    if (isIn) own.add(photo);
    else own.delete(photo);
  }
}

function withChanges(
  { names, photos, ...saved }: SavedAlbums,
  { albums, photos: entries, change }: AlbumChanges,
): SavedAlbums {
  const nextNames = new Map([...names, ...albums.map((row) => [row[0], row] as const)]);
  const next = new PhotosOfAlbums(photos);
  for (const [album, photo, isIn] of entries) next.put(album, photo, isIn === 1);
  return { ...saved, change, names: nextNames, photos: next.photos };
}

export class Albums implements Companion, Overlaid<AlbumValues> {
  readonly store = new Store<State>(NOTHING);
  readonly #around: AlbumsSurroundings;
  /** What the cloud has said. */
  #saved: SavedAlbums | null = null;
  #savedAt: Position | null = null;
  #ownValues: ValuesAfter<AlbumValues> = () => new Map();
  #following: Promise<Result<null>> | null = null;
  /** Changes with every logout, so that what is still running then stops. */
  #visit = 0;

  constructor(around: AlbumsSurroundings) {
    this.#around = around;
  }

  get state(): State {
    return this.store.get();
  }
  get shownAt(): Position | null {
    return this.#saved && positionOf(this.#saved);
  }
  get savedAt(): Position | null {
    return this.#savedAt;
  }

  /** Call it once. Shows what this device has kept. */
  async start(): Promise<void> {
    const saved = await this.#around.tryRead();
    if (!saved.ok || !saved.value || !this.#around.isKept()) return;
    this.#savedAt = positionOf(saved.value);
    this.#show(saved.value);
  }

  layOver(values: ValuesAfter<AlbumValues>): void {
    this.#ownValues = values;
    this.showOwnValues();
  }
  showOwnValues(): void {
    this.#merge();
  }

  async tryFollow(library: string, change: number): Promise<Result<null>> {
    const visit = this.#visit;
    // Or nobody wants to know anymore.
    const isThere = () =>
      visit !== this.#visit || (this.#saved?.library === library && this.#saved.change >= change);
    // It may have asked before that change.
    while (this.#following && !isThere()) {
      const result = await this.#following;
      if (!result.ok) return result;
    }
    if (isThere()) return ok(null);
    const following = this.#tryCatchUp(library).finally(() => {
      if (this.#following === following) this.#following = null;
    });
    this.#following = following;
    return following;
  }

  async #tryCatchUp(library: string): Promise<Result<null>> {
    const visit = this.#visit;
    // What another database has said is worth nothing, but it stays on the
    // screen until this one has answered.
    let next: SavedAlbums =
      this.#saved?.library === library
        ? this.#saved
        : { library, change: 0, since: this.#around.now(), names: new Map(), photos: new Map() };
    for (let more = true; more;) {
      const changes = await tryApi<AlbumChanges>(
        `/api/albums/changes?after=${next.change}&library=${encodeURIComponent(library)}`,
      );
      if (visit !== this.#visit) return ok(null);
      if (!changes.ok) return changes;
      ({ more } = changes.value);
      if (more && changes.value.change <= next.change) {
        const message = 'there is more, but it does not come';
        return failed(new AppError({ code: 'LIST_OUTDATED', stage: 'albums', message }));
      }
      next = withChanges(next, changes.value);
    }
    this.#show(next);
    const isSaved = await this.#around.trySave(next);
    if (visit !== this.#visit) return ok(null);
    if (!isSaved.ok) console.warn(isSaved.error);
    else if (isSaved.value) {
      this.#savedAt = positionOf(next);
      // What waits here until it is saved can go now.
      this.store.set({});
    }
    return ok(null);
  }

  #show(saved: SavedAlbums): void {
    this.#saved = saved;
    this.#merge();
  }

  #merge(): void {
    const values = this.#ownValues(this.shownAt);
    const fields = new Map<string, Partial<AlbumFields>>();
    const next = new PhotosOfAlbums(this.#saved?.photos);
    for (const [id, [, name, deleted, cover = null]] of this.#saved?.names ?? []) {
      fields.set(id, { name, deleted: deleted === 1, cover });
    }
    for (const [key, own] of values) {
      const id = albumOf(key);
      if (id !== null) {
        fields.set(id, { ...fields.get(id), ...own });
        continue;
      }
      for (const [album, isIn] of Object.entries(own)) next.put(album, key, Boolean(isIn));
    }
    const albums = new Map<string, Album>();
    for (const [id, { name, deleted, cover = null }] of fields) {
      if (name === undefined || deleted) continue;
      albums.set(id, { id, name, photos: next.photos.get(id) ?? NO_PHOTOS, cover });
    }
    this.store.set({ albums, isComplete: this.#saved !== null });
  }

  forget(): void {
    this.#visit++;
    this.#saved = null;
    this.#savedAt = null;
    this.#following = null;
    this.store.set(NOTHING);
  }
}
