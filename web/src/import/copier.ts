// Copies what someone has chosen to this device, one file after the other.
// Until a file has its record in the queue, the only copy is the one on the
// card, so this never counts it earlier than that.
import { AppError, type ErrorCode, toAppError } from '../../../shared/errors.ts';
import { isTime } from '../../../shared/library.ts';
import { shotOf, startOfSecond } from '../../../shared/photos.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { workerError } from '../program.ts';
import { type ChosenFile, type ChosenPhoto, filesToImport, ratioOf } from './chosen.ts';
import { removeCopy, whileCopying } from './copies.ts';
import { NotImportedList } from './not-imported.ts';
import { queue, type QueuedFile } from './queue.ts';
import type { SaveReply, SaveRequest } from './save.worker.ts';
import { type Copying, imports } from './status.ts';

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
  };
}

/** One worker for many files, until it breaks. */
class Saver {
  readonly #worker = new Worker(new URL('./save.worker.ts', import.meta.url), { type: 'module' });
  /** From the start, because the worker may fail before anyone asks for a file. */
  readonly #broken: Promise<never>;
  isBroken = false;

  constructor() {
    this.#broken = new Promise((_, reject) => {
      this.#worker.addEventListener('error', (event) => {
        this.isBroken = true;
        reject(workerError(event, 'copy'));
      });
    });
    // It counts when a file is saved.
    this.#broken.catch(() => {});
  }

  /** Resolves to the hash when the file is on the disk. */
  async trySave(request: SaveRequest, onBytes: (bytes: number) => void): Promise<Result<string>> {
    const worker = this.#worker;
    const saved = new Promise<string>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<SaveReply>) => {
        if ('bytes' in data) onBytes(data.bytes);
        else if ('hash' in data) resolve(data.hash);
        else reject(new AppError(data.error));
      };
      worker.postMessage(request);
    });
    try {
      return ok(await Promise.race([saved, this.#broken]));
    } catch (thrown) {
      const error = toAppError(thrown, 'copy');
      // It would not load its other half again.
      if (error.code === 'PROGRAM_NOT_LOADED') this.isBroken = true;
      return failed(error);
    }
  }

  close = () => this.#worker.terminate();
}

/** The next files would fail as well. */
const STOPS_ALL = new Set<ErrorCode>([
  'DEVICE_FULL',
  'DEVICE_STORAGE_FAILED',
  'PROGRAM_NOT_LOADED',
]);

const holdPage = (event: BeforeUnloadEvent) => event.preventDefault();
const keyOf = ({ name, capturedAt }: Pick<QueuedFile, 'name' | 'capturedAt'>) =>
  capturedAt === null ? null : `${startOfSecond(capturedAt)} ${shotOf(name)}`;
const NOTHING: Copying = { running: false, photos: 0, photosDone: 0, bytes: 0, bytesDone: 0 };
const sizeOf = (jobs: readonly Job[]) => jobs.reduce((sum, { file }) => sum + file.file.size, 0);

/** Calls `onDone` when nothing is left to copy, and says whether all is here. */
export class Copier {
  #waiting: Job[] = [];
  /** What did not work and may be tried again, by the ids in the list. */
  readonly #missed = new Map<string, Job>();
  readonly #notImported = new NotImportedList((files) =>
    imports.set({
      missed: files.flatMap(({ name, code }) => (code ? [{ name, code }] : [])),
      canRetry: files.some(({ id, code }) => code && this.#missed.has(id)),
    }),
  );
  #saver: Saver | null = null;
  /** Files of the last import whose content was in the queue before. */
  duplicates: { name: string; hash: string }[] = [];
  readonly #onDone: (isComplete: boolean) => void;

  constructor(onDone: (isComplete: boolean) => void) {
    this.#onDone = onDone;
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
      this.#saver = new Saver();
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
    // The other file of a photo may still be waiting from an earlier import.
    const known = new Map<string, string>();
    for (const file of queue.files.values()) {
      const key = keyOf(file);
      if (key && !file.stored) known.set(key, file.photo);
    }
    // Without a capture time, only files of one import belong together, and
    // two folders may both have an IMG_1.
    const importIds = new Map<string, string>();
    const jobs = photos.flatMap((chosen) => {
      const files = filesToImport(chosen);
      const capturedAt = files[0]?.metadata?.capturedAt ?? null;
      const key = keyOf({ name: files[0]?.name ?? '', capturedAt });
      const photo = {
        id: (key && known.get(key)) ?? null,
        importId: null,
        left: files.length,
        hasPicture: chosen.files.some((file) => file.known && file.displayable),
      };
      return files.map((file): Job => {
        const importId = importIds.get(file.folder) ?? crypto.randomUUID();
        importIds.set(file.folder, importId);
        return { id: crypto.randomUUID(), file, importId, photo };
      });
    });
    if (!this.isRunning) this.duplicates = [];
    this.#enqueue(jobs);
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
    addEventListener('beforeunload', holdPage);
    for (let job = this.#waiting.shift(); job; job = this.#waiting.shift()) {
      const current = job;
      // One at a time, so that whoever measures the space gets a turn.
      const saved = await whileCopying(() => this.#trySave(this.prepare(), current)).catch(
        (thrown) => failed(toAppError(thrown, 'copy')),
      );
      if (saved.ok) {
        job.photo.left--;
        const { photosDone } = imports.get().copying ?? NOTHING;
        if (job.photo.left === 0) this.#report({ photosDone: photosDone + 1 });
        this.#notImported.copied(job.id);
        continue;
      }
      const { code } = saved.error;
      console.warn(saved.error);
      const missed = STOPS_ALL.has(code) ? [job, ...this.#waiting.splice(0)] : [job];
      for (const each of missed) this.#missed.set(each.id, each);
      this.#notImported.fail(new Set(missed.map(({ id }) => id)), code);
    }
    // No `await` since the last look at `#waiting`, or files that are added in
    // between would never be copied.
    removeEventListener('beforeunload', holdPage);
    this.#report({ running: false });
    this.release();
    this.#onDone(this.#notImported.files.length === 0);
  }

  async #trySave(saver: Saver, { file, importId, photo }: Job): Promise<Result<null>> {
    const id = crypto.randomUUID();
    const start = imports.get().copying?.bytesDone ?? 0;
    const hash = await saver.trySave({ id, file: file.file }, (bytes) =>
      this.#report({ bytesDone: (imports.get().copying?.bytesDone ?? 0) + bytes }),
    );
    if (!hash.ok) {
      this.#report({ bytesDone: start });
      await removeCopy(id);
      return hash;
    }
    const same = [...queue.files.values()].find((other) => other.hash === hash.value);
    if (same) {
      photo.id ??= same.photo;
      // The library has seen it there, so its other files belong there too.
      photo.importId ??= same.importId;
    }
    // A copy that has failed may be lost or damaged. The new one is not.
    const isReplaced = same && !same.stored && (same.failure !== null || same.refusals > 0);
    if (same && !isReplaced) {
      await removeCopy(id);
      this.duplicates.push({ name: file.name, hash: hash.value });
      return ok(null);
    }
    const record: QueuedFile = {
      ...recordOf(file),
      id,
      importId: photo.importId ?? importId,
      hash: hash.value,
      photo: photo.id ?? id,
      // Its images are made again, because the old ones are gone with the record.
      ...(same && { photo: same.photo, photoId: same.photoId, importId: same.importId }),
    };
    if (photo.hasPicture && (file.known || file.kind === 'raw')) record.needsImages = false;
    const recorded = await queue.tryChange({ put: [record], ...(same && { remove: [same.id] }) });
    if (!recorded.ok) {
      await removeCopy(id);
      this.#report({ bytesDone: start });
      return recorded;
    }
    if (same) await removeCopy(same.id);
    photo.id ??= record.photo;
    return ok(null);
  }
}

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
