// Copies what someone has chosen to this device, one file after the other.
// Until a file has its record in the queue, the only copy is the one on the
// card, so this never counts it earlier than that.
import { type AppError, type ErrorCode, toAppError } from '../../../shared/errors.ts';
import { isTime } from '../../../shared/library.ts';
import { shotOf, startOfSecond } from '../../../shared/photos.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Begin, Operation } from '../diagnostics/operation.ts';
import { type ChosenFile, type ChosenPhoto, filesToImport, placeOf, ratioOf } from './chosen.ts';
import { NotImportedList, type Tabs } from './not-imported.ts';
import type { Changes, QueuedFile, QueuedImages } from './queue.ts';
import { knownPhotos, photoIds } from './rules.ts';
import { Saver, type SaveWorker } from './saver.ts';
import { type Copying, imports } from './status.ts';

/** Everything around it that a test replaces, like the one of the uploader. */
export interface CopierSurroundings {
  queue: {
    readonly files: ReadonlyMap<string, QueuedFile>;
    readonly images: ReadonlyMap<string, QueuedImages>;
    tryChange(changes: Changes): Promise<Result<null>>;
  };
  startSaveWorker(): SaveWorker;
  removeCopy(id: string): Promise<void>;
  /** Removes what can be downloaded again. Resolves to how many bytes became free. */
  makeRoom(bytes: number): Promise<number>;
  /** While this runs, no file without a record is removed. */
  whileCopying<T>(work: () => Promise<T>): Promise<T>;
  /** Whether the browser has to ask before it closes the page. */
  holdPage(isHeld: boolean): void;
  tabs: Tabs;
  /** For the diagnostic records. */
  begin: Begin;
}

interface Job {
  /** In the list of what is not imported. */
  id: string;
  file: ChosenFile;
  /** The one that was chosen together with it. */
  importId: string;
  photo: {
    /** Of its first file in the queue. */
    id: string | null;
    /** Of the import that a file of this photo already belongs to. */
    importId: string | null;
    /** Files that are still to be copied. */
    left: number;
    /** Its JPEG is in the library, so nobody needs a picture from the RAW. */
    hasPicture: boolean;
    /** Of the first copied file that has one. */
    capturedAt: number | null;
    /** It is in the trash, and someone has chosen it all the same. */
    giveBack: boolean;
    /** The files that are copied, by their ids in the queue. */
    copied: string[];
  };
}

/** The next files would fail as well. */
const STOPS_ALL = new Set<ErrorCode>([
  'DEVICE_FULL',
  'DEVICE_STORAGE_FAILED',
  'PROGRAM_NOT_LOADED',
]);

const ROOM_AT_ONCE = 200_000_000;

const NOTHING: Copying = { running: false, photos: 0, photosDone: 0, bytes: 0, bytesDone: 0 };
const sizeOf = (jobs: readonly Job[]) => jobs.reduce((sum, { file }) => sum + file.file.size, 0);

/** Calls `onDone` when nothing is left to copy, and says whether all is here. */
export class Copier {
  #waiting: Job[] = [];
  /** What did not work and may be tried again, by the ids in the list. */
  readonly #missed = new Map<string, Job>();
  readonly #notImported: NotImportedList;
  #saver: Saver | null = null;
  /** Files of the last import whose content was in the queue before. */
  duplicates: { name: string; hash: string }[] = [];
  readonly #around: CopierSurroundings;
  readonly #onDone: (isComplete: boolean) => void;

  constructor(around: CopierSurroundings, onDone: (isComplete: boolean) => void) {
    this.#around = around;
    this.#onDone = onDone;
    this.#notImported = new NotImportedList(around.tabs, (files) =>
      imports.set({
        missed: files.flatMap(({ name, code }) => (code ? [{ name, code }] : [])),
        canRetry: files.some(({ id, code }) => code && this.#missed.has(id)),
      }),
    );
  }

  get isRunning(): boolean {
    return imports.get().copying?.running ?? false;
  }

  /** Bytes that still need room on this device. */
  get bytesLeft(): number {
    return this.#notImported.bytesWaiting;
  }

  /** What tabs that are closed by now have not copied. */
  adopt = (): Promise<void> => this.#notImported.adopt();
  /** Someone has read what is missing. */
  dismiss(): void {
    this.#missed.clear();
    this.#notImported.dismiss();
  }
  /** These files are in the library, so nobody has to worry about them. */
  forget(files: readonly ChosenFile[]): void {
    this.#notImported.forget(files.map(({ name, file }) => describe(name, file)));
  }

  /** Loads what copying needs. */
  prepare(): Saver {
    if (!this.#saver || this.#saver.isBroken) {
      this.#saver?.close();
      this.#saver = new Saver(this.#around.startSaveWorker());
    }
    return this.#saver;
  }
  /** Nothing is going to be copied. */
  release(): void {
    if (this.isRunning) return;
    this.#saver?.close();
    this.#saver = null;
  }

  add(photos: readonly ChosenPhoto[]): void {
    // Without a capture time, only files of one import belong together, and
    // two folders may both have an IMG_1.
    const importIds = new Map<string, string>();
    const jobs = photos.flatMap((chosen) => {
      const files = filesToImport(chosen);
      const photo = {
        id: null,
        importId: null,
        left: files.length,
        capturedAt: null,
        hasPicture: chosen.files.some((file) => file.known && file.displayable),
        giveBack: placeOf(chosen) === 'trash',
        copied: [],
      };
      return files.map((file): Job => {
        const importId = importIds.get(file.folder) ?? crypto.randomUUID();
        importIds.set(file.folder, importId);
        // The small picture was only for choosing, and there may be hundreds.
        if (file.metadata) file.metadata = { ...file.metadata, thumbnail: null };
        return { id: crypto.randomUUID(), file, importId, photo };
      });
    });
    if (!this.isRunning) this.duplicates = [];
    this.#enqueue(jobs);
  }

  /**
   * When an import starts early, only the name says to which photo a file
   * belongs. When its time says something else, it gets a photo of its own.
   */
  #photoOf({ file, photo }: Job): Job['photo'] {
    const capturedAt = file.metadata?.capturedAt ?? null;
    if (capturedAt === null) return photo;
    const second = startOfSecond(capturedAt);
    const isOther = photo.capturedAt !== null && startOfSecond(photo.capturedAt) !== second;
    const own = isOther
      ? { ...photo, id: null, importId: null, hasPicture: false, giveBack: false, copied: [] }
      : photo;
    own.capturedAt = capturedAt;
    // The other file of a photo may still be waiting from an earlier import.
    own.id ??=
      [...this.#around.queue.files.values()].find(
        (other) =>
          !other.stored &&
          other.capturedAt !== null &&
          startOfSecond(other.capturedAt) === second &&
          shotOf(other.name) === shotOf(file.name),
      )?.photo ?? null;
    return own;
  }

  /** Once more what did not work. The files are still where they were, hopefully. */
  retry(): void {
    if (this.isRunning) return;
    // Some may have been imported in another way since then.
    const jobs = this.#notImported.files.flatMap(({ id }) => this.#missed.get(id) ?? []);
    this.#missed.clear();
    this.#enqueue(jobs);
  }

  #enqueue(jobs: readonly Job[]): void {
    if (jobs.length === 0) return;
    this.#waiting.push(...jobs);
    this.#notImported.add(
      jobs.map(({ id, file }) => ({ id, ...describe(file.name, file.file), code: null })),
    );
    const { copying } = imports.get();
    const before = copying?.running ? copying : NOTHING;
    this.#report({
      ...before,
      photos: before.photos + new Set(jobs.map(({ photo }) => photo)).size,
      bytes: before.bytes + sizeOf(jobs),
    });
    void this.#run();
  }

  #report(change: Partial<Copying>): void {
    imports.set({ copying: { ...(imports.get().copying ?? NOTHING), ...change } });
  }

  async #run(): Promise<void> {
    if (this.isRunning) return;
    this.#report({ running: true });
    // Files that are already copied are safe. The others are only on the card,
    // and the page would have to ask for them again.
    this.#around.holdPage(true);
    const { photos, bytes } = imports.get().copying ?? NOTHING;
    const operation = this.#around.begin('import', { files: this.#waiting.length, photos, bytes });
    let files = 0;
    let missing = 0;
    let lastError: AppError | null = null;
    for (let job = this.#waiting.shift(); job; job = this.#waiting.shift()) {
      const current = job;
      // One at a time, so that whoever measures the space gets a turn.
      const save = () =>
        this.#around
          .whileCopying(() => this.#trySave(this.prepare(), current, operation))
          .catch((thrown) => failed(toAppError(thrown, 'copy')));
      let saved = await save();
      if (!saved.ok && saved.error.code === 'DEVICE_FULL') {
        // For some of the next ones too, or each of them would ask the cloud.
        const bytes = Math.max(current.file.file.size, ROOM_AT_ONCE);
        if ((await this.#around.makeRoom(bytes)) > 0) saved = await save();
      }
      operation.touch();
      if (saved.ok) {
        files++;
        job.photo.left--;
        const { photosDone } = imports.get().copying ?? NOTHING;
        if (job.photo.left === 0) this.#report({ photosDone: photosDone + 1 });
        this.#notImported.copied(job.id);
        continue;
      }
      const { code } = saved.error;
      console.warn(saved.error);
      const missed = STOPS_ALL.has(code) ? [job, ...this.#waiting.splice(0)] : [job];
      lastError = saved.error;
      missing += missed.length;
      for (const each of missed) this.#missed.set(each.id, each);
      this.#notImported.fail(new Set(missed.map(({ id }) => id)), code);
    }
    // No `await` since the last look at `#waiting`, or files that are added in
    // between would never be copied.
    this.#around.holdPage(false);
    this.#report({ running: false });
    const { photosDone, bytesDone } = imports.get().copying ?? NOTHING;
    const done = { files, photos: photosDone, bytes: bytesDone, missed: missing };
    if (lastError) operation.fail(lastError, done);
    else operation.end('done', done);
    this.release();
    this.#onDone(this.#notImported.files.length === 0);
  }

  async #trySave(saver: Saver, job: Job, operation: Operation): Promise<Result<null>> {
    const { file, importId } = job;
    const id = crypto.randomUUID();
    const needsMetadata = file.metadata === null;
    const start = imports.get().copying?.bytesDone ?? 0;
    const request = { id, file: file.file, isKept: true, needsMetadata };
    const saved = await saver.trySave(request, (bytes) => {
      operation.touch();
      this.#report({ bytesDone: (imports.get().copying?.bytesDone ?? 0) + bytes });
    });
    if (!saved.ok) {
      this.#report({ bytesDone: start });
      await this.#around.removeCopy(id);
      return saved;
    }
    const { hash, metadata } = saved.value;
    if (metadata) file.metadata = metadata;
    const photo = this.#photoOf(job);
    const same = [...this.#around.queue.files.values()].find((other) => other.hash === hash);
    if (same) {
      photo.id ??= same.photo;
      // The library has seen it there, so its other files belong there too.
      photo.importId ??= same.importId;
    }
    const record: QueuedFile = {
      ...this.#recordOf(file, same),
      id,
      importId: same?.importId ?? photo.importId ?? importId,
      hash,
      photo: same?.photo ?? photo.id ?? id,
      ...this.#fromBefore(photo, same),
    };
    if (photo.hasPicture && (file.known || file.kind === 'raw')) record.needsImages = false;
    const images = same && !isStartedOver(same) && this.#around.queue.images.get(same.id);
    const recorded = await this.#around.queue.tryChange({
      put: [record],
      ...(images && { images: [[id, images]] }),
      ...(same && { remove: [same.id] }),
    });
    if (!recorded.ok) {
      await this.#around.removeCopy(id);
      this.#report({ bytesDone: start });
      return recorded;
    }
    if (same) await this.#around.removeCopy(same.id);
    photo.id ??= record.photo;
    photo.copied.push(id);
    // The others say so themselves once the library has answered.
    if (same && !same.stored && !isStartedOver(same)) {
      this.duplicates.push({ name: file.name, hash });
    }
    return ok(null);
  }

  /**
   * The file may be in the queue already. Even then, it gets a new record and
   * the new copy: the photo of the old one may have been deleted for good on
   * another device, and then the old record goes away with its copy, perhaps
   * right now. What was done for it goes on.
   */
  #recordOf(file: ChosenFile, same: QueuedFile | undefined): Known {
    if (!same || isStartedOver(same)) return recordOf(file);
    const { trashed: _, outlives: __, ...rest } = same;
    return { ...rest, photoId: null, checked: false };
  }

  /** What the queue knew about the photo before someone has chosen this file. */
  #fromBefore(
    photo: Job['photo'],
    same: QueuedFile | undefined,
  ): Pick<QueuedFile, 'joins' | 'outlives' | 'giveBack'> {
    const { files } = this.#around.queue;
    const group = same?.photo ?? photo.id;
    const before = [...files.values()].filter(
      (other) => other.photo === group && !photo.copied.includes(other.id),
    );
    const of = same ?? { photo: group ?? '', photoId: null, joins: null };
    // When one of its files has given it back, someone may have deleted it again.
    const isBack = photo.copied.some((id) => files.get(id)?.photoId !== null);
    return {
      // Its other files find the photo by this.
      joins: same ? knownPhotos(before)(same) : null,
      ...(before.length > 0 && { outlives: photoIds(before)(of) }),
      ...(((photo.giveBack && !isBack) || same?.giveBack) && { giveBack: true }),
    };
  }
}

/**
 * The copy is not here anymore, or it has failed and may be damaged. The new
 * one is not. Its images are made again.
 */
const isStartedOver = ({ stored, failure, refusals }: QueuedFile): boolean =>
  stored || failure !== null || refusals > 0;

const describe = (name: string, { size, lastModified }: File) => ({
  name,
  size,
  modifiedAt: lastModified,
});

type Known = Omit<QueuedFile, 'id' | 'importId' | 'hash' | 'photo'>;

function recordOf({ file, name, kind, displayable, metadata }: ChosenFile): Known {
  const { width, height } = metadata?.details ?? {};
  // Some phones say 0, and others have parts of milliseconds.
  const modified = Math.max(0, Math.trunc(file.lastModified) || 0);
  const modifiedAt = isTime(modified) ? modified : 0;
  return {
    photoId: null,
    joins: null,
    checked: false,
    name,
    size: file.size,
    modifiedAt,
    modifiedOffset: Math.round(-new Date(modifiedAt).getTimezoneOffset()),
    kind,
    displayable,
    capturedAt: metadata?.capturedAt ?? null,
    utcOffset: metadata?.utcOffset ?? null,
    ratio: ratioOf(width, height),
    color: null,
    details: metadata?.details ?? {},
    addedAt: Date.now(),
    needsImages: displayable,
    imageTries: 0,
    imagesToSend: [],
    uploadId: null,
    refusals: 0,
    stored: false,
    duplicate: false,
    failure: null,
  };
}
