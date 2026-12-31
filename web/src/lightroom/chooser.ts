// From the press of a button until an import from Lightroom begins, or not. It
// asks for two folders, reads the catalog, and finds out what would come over.
import { AppError, type ErrorCode, toAppError } from '../../../shared/errors.ts';
import {
  type CheckedLightroom,
  type CheckLightroom,
  type LightroomMarks,
  MAX_LIGHTROOM_ALBUMS,
  MAX_LIGHTROOM_PHOTOS,
} from '../../../shared/lightroom.ts';
import type { Result } from '../../../shared/result.ts';
import { json, withOperation } from '../cloud/api.ts';
import type { Begin, Operation } from '../diagnostics/operation.ts';
import { readOrientation, refusalOfDng } from '../import/exif.ts';
import { imports } from '../import/status.ts';
import { Store, useStore } from '../store.ts';
import {
  findRoot,
  type FolderHandle,
  PhotoFolder,
  tryFindCatalogs,
  tryOpenCatalogFiles,
} from './folders.ts';
import type { Items, Move } from './move-store.ts';
import {
  bytesOf,
  type Candidate,
  isDng,
  isNothingNew,
  isToCompare,
  makePlan,
  needsFile,
  type Plan,
  toCandidates,
} from './plan.ts';
import type { Catalog, Upright } from './read-catalog.ts';
import { turnsBetween } from './turn.ts';

/** A folder with photos that the catalog knows. Most have one. */
export interface RootChoice {
  id: number;
  /** Where Lightroom believes it is. */
  path: string;
  /** Photos whose file is needed from it. */
  photos: number;
  /** All of them are in the library. Only whether they have to be turned is not known. */
  isOptional: boolean;
  /** Null: nobody has chosen it yet. */
  found: number | null;
}
export interface Choosing {
  /** The name of the catalog. Null until one is chosen. */
  catalog: string | null;
  /** There are several in the folder. */
  catalogs: string[];
  /** Photos in it that are synced. */
  photos: number;
  albums: number;
  /** Photos that are in the library already, so there is something to say without a folder. */
  here: number;
  roots: RootChoice[];
  /** It is busy with something, and how far that is when that is known. */
  busy: { with: 'catalog' | 'library' | 'folder'; done: number; all: number } | null;
  problem: ErrorCode | null;
  /** The library could not be asked. That can be tried again without choosing anything. */
  canRetry: boolean;
  /** Everything is known. */
  plan: Plan | null;
}

export interface Folders {
  /** Photos that are in the chosen folders, and those that are not. */
  found: number;
  missing: number;
  /** Photos in folders that nobody has chosen, perhaps because their disk is not there. */
  notChosen: number;
  /** It can go on without the others. */
  canFinish: boolean;
}
export function lookAtRoots({ roots, here, busy }: Choosing): Folders {
  const chosen = roots.filter(({ found }) => found !== null);
  const sum = (roots: RootChoice[], amount: (root: RootChoice) => number) =>
    roots.reduce((sum, root) => sum + amount(root), 0);
  const found = sum(chosen, ({ found }) => found ?? 0);
  const missing = sum(chosen, ({ photos }) => photos) - found;
  const notChosen = sum(roots, ({ photos, found }) => (found === null ? photos : 0));
  const isPart = missing + notChosen > 0;
  const isEnough = chosen.length > 0 || roots.every(({ isOptional }) => isOptional);
  return { found, missing, notChosen, canFinish: isPart && isEnough && found + here > 0 && !busy };
}
const NOTHING: Choosing = {
  ...{ catalog: null, catalogs: [], photos: 0, albums: 0, here: 0, roots: [], busy: null },
  ...{ problem: null, canRetry: false, plan: null },
};
/** Files to look into at once. Of a disk, that is as fast as it gets. */
const LOOKS_AT_ONCE = 8;
export const choosing = new Store<{ value: Choosing }>({ value: NOTHING });
export const useChoosing = (): Choosing => useStore(choosing, ({ value }) => value);

/** Everything around it that a test replaces. */
export interface LightroomSurroundings {
  /** The window of the browser. Null when someone closes it. */
  pickFolder(about: 'catalog' | 'photos'): Promise<FolderHandle | null>;
  /** In a worker, because it takes seconds. */
  tryReadCatalog(
    files: { catalog: File; wal: File | null },
    signal: AbortSignal,
  ): Promise<Result<Catalog>>;
  tryApi<T>(path: string, init?: RequestInit): Promise<Result<T>>;
  begin: Begin;
  /** See `ChooserSurroundings`. */
  history: { push(onBack: () => void): void; back(): void };
}

export class LightroomChooser {
  readonly #around: LightroomSurroundings;
  readonly #onStart: (move: Move, items: Items) => Promise<Result<null>>;
  /** Stops what runs when someone chooses something else, or leaves. */
  #running = new AbortController();
  #closing: PromiseWithResolvers<void> | null = null;
  #folder: FolderHandle | null = null;
  #catalog: Catalog | null = null;
  #candidates: Candidate[] = [];
  readonly #folders = new Map<number, FolderHandle>();
  /** While the window of the browser is open. It throws when there are two. */
  #isPicking = false;

  constructor(
    around: LightroomSurroundings,
    onStart: (move: Move, items: Items) => Promise<Result<null>>,
  ) {
    this.#around = around;
    this.#onStart = onStart;
  }

  async open(): Promise<void> {
    await this.#closing?.promise;
    if (imports.get().choosingLightroom) return;
    this.#forget();
    imports.set({ choosingLightroom: true });
    this.#around.history.push(() => {
      this.#forget();
      imports.set({ choosingLightroom: false });
      this.#closing?.resolve();
      this.#closing = null;
    });
  }
  close = (): void => {
    if (!imports.get().choosingLightroom || this.#closing) return;
    this.#running.abort();
    this.#closing = Promise.withResolvers();
    this.#around.history.back();
  };

  #forget(): void {
    this.#running.abort();
    this.#folder = this.#catalog = null;
    this.#candidates = [];
    this.#folders.clear();
    choosing.set({ value: NOTHING });
  }
  #change(change: Partial<Choosing>): void {
    choosing.set({ value: { ...choosing.get().value, ...change } });
  }
  /** What ran before does not count anymore. */
  #restart(): AbortSignal {
    this.#running.abort();
    this.#running = new AbortController();
    return this.#running.signal;
  }

  async #pick(about: 'catalog' | 'photos'): Promise<FolderHandle | null> {
    if (this.#isPicking) return null;
    this.#isPicking = true;
    try {
      return await this.#around.pickFolder(about);
    } finally {
      this.#isPicking = false;
    }
  }

  // -- 1. The catalog --

  chooseCatalog = async (): Promise<void> => {
    const folder = await this.#pick('catalog');
    if (!folder || !imports.get().choosingLightroom) return;
    this.#forget();
    const signal = this.#restart();
    const found = await tryFindCatalogs(folder);
    if (signal.aborted) return;
    if (!found.ok) return this.#fail(found.error);
    this.#folder = folder;
    const [first = '', ...others] = found.value.catalogs;
    if (others.length > 0) this.#change({ catalogs: found.value.catalogs });
    else await this.readCatalog(first);
  };

  #fail(error: AppError, canRetry = false): void {
    console.warn(error);
    this.#change({ problem: error.code, canRetry, busy: null });
  }

  /** When there are several, someone says which one. */
  readCatalog = async (name: string): Promise<void> => {
    const folder = this.#folder;
    if (!folder) return;
    const signal = this.#restart();
    this.#folders.clear();
    this.#catalog = null;
    const { catalogs } = choosing.get().value;
    const busy = { with: 'catalog', done: 0, all: 0 } as const;
    choosing.set({ value: { ...NOTHING, catalogs, busy } });
    const operation = this.#around.begin('lightroom-catalog', {});
    const read = await this.#tryRead(folder, name, signal, operation);
    if (signal.aborted) return operation.end('cancelled');
    if (!read.ok) {
      operation.fail(read.error);
      return this.#fail(read.error);
    }
    const { photos, albums } = (this.#catalog = read.value);
    this.#change({ catalog: name, photos: photos.length, albums: albums.length });
    await this.#check(signal, operation);
  };
  async #tryRead(
    folder: FolderHandle,
    name: string,
    signal: AbortSignal,
    operation: Operation,
  ): Promise<Result<Catalog>> {
    operation.step('files');
    const files = await tryOpenCatalogFiles(folder, name);
    if (!files.ok) return files;
    operation.step('load');
    return this.#around.tryReadCatalog(files.value, signal);
  }

  // -- 2. What the library has --

  /** The library could not be asked, or not about all. */
  retry = async (): Promise<void> => {
    if (this.#catalog && choosing.get().value.canRetry) await this.#check(this.#restart());
  };
  async #check(signal: AbortSignal, begun?: Operation): Promise<void> {
    const { photos, albums } = this.#catalog as Catalog;
    const operation = begun ?? this.#around.begin('lightroom-catalog', {});
    operation.step('request');
    const checked: CheckedLightroom['photos'] = [];
    const deletedAlbums = new Set<string>();
    let albumsAt = 0;
    while (checked.length < photos.length || albumsAt < albums.length) {
      this.#change({
        ...{ busy: { with: 'library', done: checked.length, all: photos.length } },
        ...{ problem: null, canRetry: false },
      });
      const next = photos.slice(checked.length, checked.length + MAX_LIGHTROOM_PHOTOS);
      const request: CheckLightroom = {
        photos: next.map(({ id, hash }) => ({ id, hash })),
        albums: albums.slice(albumsAt, albumsAt + MAX_LIGHTROOM_ALBUMS).map(({ id }) => id),
      };
      const answer = await this.#around.tryApi<CheckedLightroom>(
        '/api/lightroom/check',
        withOperation(operation.id, json(request)),
      );
      if (signal.aborted) return operation.end('cancelled');
      if (!answer.ok) {
        operation.fail(answer.error);
        return this.#fail(answer.error, true);
      }
      operation.touch();
      checked.push(...answer.value.photos);
      albumsAt += MAX_LIGHTROOM_ALBUMS;
      for (const id of answer.value.deletedAlbums ?? []) deletedAlbums.add(id);
    }
    operation.end('done', { photos: photos.length });
    this.#candidates = toCandidates(photos, checked, albums, deletedAlbums);
    this.#showRoots();
  }

  #neededFrom = (root: number): Candidate[] =>
    this.#candidates.filter(
      (candidate) =>
        candidate.photo.root === root && (needsFile(candidate) || isToCompare(candidate)),
    );

  #showRoots(): void {
    const roots = (this.#catalog?.roots ?? []).flatMap(({ id, path }): RootChoice[] => {
      const needed = this.#neededFrom(id);
      const isOptional = !needed.some(needsFile);
      return needed.length > 0
        ? [{ id, path, photos: needed.length, isOptional, found: null }]
        : [];
    });
    const here = this.#candidates.filter(({ checked }) => checked.state === 'stored').length;
    this.#change({ roots, here, busy: null });
    // Everything is in the library already.
    if (roots.length === 0) this.finish();
  }

  // -- 3. The photos --

  choosePhotos = async (root: number): Promise<void> => {
    const path = this.#catalog?.roots.find(({ id }) => id === root)?.path;
    if (path === undefined) return;
    const chosen = await this.#pick('photos');
    // Someone may have closed the page while the window of the browser was open.
    if (!chosen || !imports.get().choosingLightroom || !this.#catalog) return;
    const signal = this.#restart();
    const folder = await findRoot(chosen, path);
    const needed = this.#neededFrom(root);
    const files = new PhotoFolder(folder);
    let found = 0;
    this.#change({
      problem: null,
      plan: null,
      busy: { with: 'folder', done: 0, all: needed.length },
    });
    this.#setRoot(root, null);
    let done = 0;
    for (let index = 0; index < needed.length; index += LOOKS_AT_ONCE) {
      const some = needed.slice(index, index + LOOKS_AT_ONCE);
      await Promise.all(some.map((candidate) => this.#look(candidate, files)));
      if (signal.aborted) return;
      found += some.filter((candidate) => candidate.found !== null).length;
      done += some.length;
      if (done % (10 * LOOKS_AT_ONCE) === 0) {
        this.#change({ busy: { with: 'folder', done, all: needed.length } });
      }
    }
    this.#folders.set(root, folder);
    this.#setRoot(root, found);
    this.#change({ busy: null });
    const { roots } = choosing.get().value;
    if (roots.every(({ photos, found }) => found === photos)) this.finish();
  };
  #setRoot(root: number, found: number | null): void {
    const { roots } = choosing.get().value;
    this.#change({ roots: roots.map((each) => (each.id === root ? { ...each, found } : each)) });
  }

  async #look(candidate: Candidate, files: PhotoFolder): Promise<void> {
    const { photo } = candidate;
    candidate.found = await files.find(photo.path);
    candidate.refusal = null;
    if (isToCompare(candidate)) return this.#compare(candidate, files);
    if (candidate.found === null || (!isDng(photo) && photo.size !== null)) return;
    const file = await files.tryOpen(candidate.found);
    // It is told apart when it is its turn.
    if (!file.ok) return;
    photo.size ??= file.value.size;
    if (isDng(photo)) candidate.refusal = await refusalOfDng(file.value).catch(() => null);
  }

  /** What the file says about how it stands. When it is not the same file, that does not count. */
  async #compare(candidate: Candidate, files: PhotoFolder): Promise<void> {
    const { photo, checked, found } = candidate;
    candidate.turns = null;
    const file = found === null ? null : await files.tryOpen(found);
    if (!file?.ok || file.value.size !== checked.file?.size) return;
    try {
      const orientation = await readOrientation(file.value);
      candidate.turns = turnsBetween(orientation, photo.orientation as Upright);
    } catch (thrown) {
      // The disk is gone. Another import can look again.
      console.warn(thrown);
    }
  }

  /** Shows what would come over. Also without the photos that are not there. */
  finish = (): void => {
    if (this.#catalog) this.#change({ plan: makePlan(this.#candidates, this.#catalog) });
  };

  // -- 4. The beginning --

  start = async (): Promise<void> => {
    const { plan } = choosing.get().value;
    if (!plan || this.#closing) return;
    const { uploads, marks, settled, albums, leftOut } = plan;
    if (isNothingNew(plan)) {
      this.close();
      return this.#remember(settled);
    }
    const started = await this.#onStart(
      {
        id: crypto.randomUUID(),
        roots: [...this.#folders].map(([id, folder]) => ({ id, folder })),
        ...{ isPaused: false, hasEnded: false, leftOut },
        ...{ photos: uploads.length, photosDone: 0, bytes: bytesOf(uploads), bytesDone: 0 },
        ...{ marks: marks.length, albums, albumsDone: [], turned: 0, notTurned: 0 },
      },
      { uploads, marks: [...marks, ...settled] },
    ).catch((thrown: unknown): Result<null> => ({ ok: false, error: toAppError(thrown, 'start') }));
    if (started.ok) this.close();
    else this.#fail(started.error);
  };

  /** Saves the next import from looking at them. When it does not work, that one does it. */
  async #remember(items: Plan['settled']): Promise<void> {
    for (let at = 0; at < items.length; at += MAX_LIGHTROOM_PHOTOS) {
      const photos = items
        .slice(at, at + MAX_LIGHTROOM_PHOTOS)
        .map(({ id, hash, flag, stars }): LightroomMarks => {
          return { id, hash: hash ?? '', flag, stars, turned: true };
        });
      const sent = await this.#around.tryApi('/api/lightroom/marks', json({ photos }));
      if (!sent.ok) return console.warn(sent.error);
    }
  }
}
