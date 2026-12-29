// Which file of the open photo someone looks at, and its large picture. Without
// a choice, that is the one that the library shows, and `Previews` has it. To
// look at a file changes nothing: neither its edits nor what the library shows.
//
// The last picture stays until the next one can take its place, also while a
// file that nobody has looked at yet is downloaded and developed.
import { AppError, type ErrorCode, toAppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { Store } from '../store.ts';
import type { EditStatus, Progress } from './edit-status.ts';
import type { FileLooks } from './file-looks.ts';
import { type FilePicture, type FilesSeen, pictureOfFile, shownFileOf } from './file-pictures.ts';
import type { ShownFile } from './files.ts';
import type { Report } from './originals.ts';
import type { PlainPreviews } from './plain-previews.ts';
import type { Previews } from './preview-loader.ts';

interface Picture<Image> extends Pick<FilePicture, 'key'> {
  hash: string;
  /** Loaded and decoded. */
  image: Image;
  ratio: number;
}

export interface Viewing<Image = HTMLImageElement> {
  photo: string | null;
  /** By its hash. Null: the one that the library shows. */
  chosen: string | null;
  /** Null when the picture of the library is the right one. */
  picture: Picture<Image> | null;
  /** Another file on its way. */
  switching: (Progress & { hash: string }) | null;
  /** Why someone does not see another file. */
  refused: { hash: string; code: ErrorCode } | null;
}
const NOTHING = { chosen: null, picture: null, switching: null, refused: null } as const;

/** Everything around it that a test replaces. The real one is in viewing.ts. */
export interface ViewSurroundings<Image> {
  previews: Pick<Previews, 'store'>;
  looks: Pick<FileLooks, 'store'>;
  plain: Pick<PlainPreviews, 'store' | 'send'>;
  editing: Pick<Store<EditStatus>, 'get' | 'subscribe'>;
  /** Until all pictures are known that this device has made so far. */
  settle: (photo: string) => Promise<unknown>;
  /** Null when that did not work. */
  loadImage: (url: string, signal: AbortSignal) => Promise<Image | null>;
  /** Of a file without edits that has no picture. Also gives it to `plain`. */
  tryDevelop: (
    photo: string,
    file: ShownFile,
    report: Report,
    controller: AbortController,
  ) => Promise<Result<Blob>>;
  /** Images do not say why they did not load. */
  whyNot: (photo: string) => Promise<ErrorCode>;
  /** What the server calls a photo now that this device has announced. */
  newIdOf: (photo: string) => string | null;
}

const problem = (code: ErrorCode, message: string) =>
  failed(new AppError({ code, stage: 'view', message }));

export class FileViewer<
  Image extends { naturalWidth: number; naturalHeight: number } = HTMLImageElement,
> {
  readonly store = new Store<Viewing<Image>>({ photo: null, ...NOTHING });
  readonly #around: ViewSurroundings<Image>;
  /** Of the picture that is on its way. */
  #controller: AbortController | null = null;
  /** Which picture did not load when nobody had asked for it. Once is enough. */
  #missing: string | null = null;

  constructor(around: ViewSurroundings<Image>) {
    this.#around = around;
    for (const { subscribe } of [around.previews.store, around.looks.store, around.plain.store]) {
      subscribe(() => this.#refresh());
    }
    around.editing.subscribe(() => this.#followEditing());
  }

  /** Null when no photo is open, or it only has one file to look at. */
  open = (photo: string | null): void => {
    const before = this.store.get().photo;
    if (photo === before) return;
    // It is the same photo.
    if (before && photo && this.#around.newIdOf(before) === photo) return this.store.set({ photo });
    this.cancel();
    this.#missing = null;
    this.store.set({ photo, ...NOTHING });
    if (photo) void this.#around.plain.send();
  };

  /** The file on the screen. Null when nobody knows yet. */
  get current(): string | null {
    const { photo, chosen } = this.store.get();
    return chosen ?? (photo && shownFileOf(this.#see(photo)));
  }

  /** Whether nobody has a picture of this file without edits, and someone may want to look at it. */
  needs = (hash: string): boolean => {
    const { photo } = this.store.get();
    const seen = photo && this.#see(photo);
    return Boolean(
      seen && seen.files.some((file) => file.hash === hash) && !pictureOfFile(seen, hash),
    );
  };

  /** The file on the screen ends the way to another one. */
  switchTo = (hash: string): void => {
    const { photo, switching } = this.store.get();
    if (!photo || switching?.hash === hash) return;
    this.cancel();
    if (hash === this.current) return;
    this.store.set({ switching: { hash, step: 'preparing', done: 0, all: 0 } });
    void this.#show(photo, hash);
  };

  /** Also what went wrong the last time does not matter anymore. */
  cancel = (): void => {
    this.#controller?.abort();
    this.#controller = null;
    this.store.set({ switching: null, refused: null });
  };

  #see(photo: string): FilesSeen {
    const { previews, looks, plain } = this.#around;
    const opened = previews.store.get().opened.get(photo);
    const known = looks.store.get();
    return {
      files: opened?.files ?? [],
      photo: opened?.photo ?? null,
      own: known.photo === photo ? known.own : new Map(),
      imported: opened?.imported ?? new Map(),
      made: plain.store.get().made,
    };
  }

  /** Whoever edits another file goes on looking at that one. */
  #followEditing(): void {
    const { photo, chosen, switching } = this.store.get();
    const { photo: edited, step, file } = this.#around.editing.get();
    if (!photo || edited !== photo || step === 'idle') return this.#refresh();
    if (switching) this.cancel();
    if (step !== 'open' || !file || file === chosen) return;
    this.cancel();
    this.store.set({ chosen: file, picture: null });
    this.#refresh();
  }
  #isEditing(id: string): boolean {
    const { photo, step } = this.#around.editing.get();
    return photo === id && step === 'open';
  }

  /** Something is known that may change how the file looks. */
  #refresh(): void {
    const { photo, chosen, picture, refused } = this.store.get();
    if (!photo || !chosen || this.#controller) return;
    const seen = this.#see(photo);
    if (chosen === shownFileOf(seen)) {
      if (picture) this.store.set({ picture: null });
      return;
    }
    const shown = picture?.hash === chosen ? picture.key : null;
    const next = pictureOfFile(seen, chosen);
    if (next ? next.key === shown || `${chosen} ${next.key}` === this.#missing : refused) return;
    // It is there, but not in memory anymore. Or the edit page is about to make it.
    if (!next && (shown === 'plain' || this.#isEditing(photo))) return;
    void this.#show(photo, chosen);
  }

  async #show(photo: string, hash: string): Promise<void> {
    const controller = new AbortController();
    this.#controller = controller;
    let found: Result<Picture<Image> | null>;
    try {
      found = await this.#tryFind(photo, hash, controller);
    } catch (thrown) {
      found = failed(toAppError(thrown, 'view'));
    }
    if (controller.signal.aborted) return;
    this.#controller = null;
    const { chosen, picture } = this.store.get();
    if (found.ok) {
      this.#missing = null;
      this.store.set({ chosen: hash, picture: found.value, switching: null, refused: null });
    } else {
      console.warn(found.error);
      const { key = 'plain' } = pictureOfFile(this.#see(photo), hash) ?? {};
      this.#missing = `${hash} ${key}`;
      // An older picture of the same file is better than another file.
      const isThere = picture?.hash === hash;
      if (chosen === hash && !isThere) this.store.set({ chosen: null, picture: null });
      const refused = isThere ? null : { hash, code: found.error.code };
      this.store.set({ switching: null, refused });
    }
    this.#refresh();
  }

  /** Null: the picture of the library. */
  async #tryFind(
    before: string,
    hash: string,
    controller: AbortController,
  ): Promise<Result<Picture<Image> | null>> {
    const { settle, whyNot, tryDevelop } = this.#around;
    const { signal } = controller;
    // Whoever has told us may not be done.
    await Promise.resolve();
    await settle(before);
    const photo = this.store.get().photo ?? before;
    const seen = this.#see(photo);
    if (signal.aborted || hash === shownFileOf(seen)) return ok(null);
    const known = pictureOfFile(seen, hash);
    if (known) {
      const { key, ratio } = known;
      const image = await this.#load(known.image, signal);
      if (image) return ok(this.#describe(hash, key, image, ratio));
      if (signal.aborted) return ok(null);
      if (!known.isPlain) return problem(await whyNot(photo), 'the picture did not load');
    }
    const file = seen.files.find((file) => file.hash === hash);
    if (!file) return problem('FILE_UNKNOWN', 'the photo does not have it');
    const report: Report = (change) => {
      if (signal.aborted) return;
      const { switching } = this.store.get();
      const nothing = { hash, step: 'preparing', done: 0, all: 0 } as const;
      this.store.set({ switching: { ...(switching ?? nothing), ...change } });
    };
    report({});
    const made = await tryDevelop(photo, file, report, controller);
    if (!made.ok) return made;
    const image = await this.#load(made.value, signal);
    if (!image) return problem('IMAGE_UNREADABLE', 'the new picture did not load');
    return ok(this.#describe(hash, 'plain', image, null));
  }

  #describe(hash: string, key: string, image: Image, ratio: number | null): Picture<Image> {
    return { hash, key, image, ratio: ratio ?? image.naturalWidth / image.naturalHeight };
  }

  async #load(source: Blob | string, signal: AbortSignal): Promise<Image | null> {
    if (typeof source === 'string') return this.#around.loadImage(source, signal);
    const url = URL.createObjectURL(source);
    try {
      return await this.#around.loadImage(url, signal);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}
