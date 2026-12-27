// Copies what someone has chosen to this device, one file after the other.
// Until a file has its record in the queue, the only copy is the one on the
// card, so this never counts it earlier than that.
import { AppError, type ErrorCode, toAppError } from '../../../shared/errors.ts';
import { shotOf, startOfSecond } from '../../../shared/photos.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { type ChosenFile, type ChosenPhoto, newFiles } from './chosen.ts';
import { removeCopy, whileCopying } from './copies.ts';
import { queue, type QueuedFile } from './queue.ts';
import type { SaveReply, SaveRequest } from './save.worker.ts';
import { type Copying, imports } from './status.ts';

interface Job {
  file: ChosenFile;
  importId: string;
  photo: {
    /** Of its first file in the queue. */
    id: string | null;
    /** Files that are still to be copied. */
    left: number;
    /** Its JPEG is in the library, so nobody needs a picture from the RAW. */
    hasPicture: boolean;
  };
}

/** One worker for all files of an import. */
class Saver {
  readonly #worker = new Worker(new URL('./save.worker.ts', import.meta.url), { type: 'module' });

  /** Resolves to the hash when the file is on the disk. */
  async trySave(request: SaveRequest, onBytes: (bytes: number) => void): Promise<Result<string>> {
    const worker = this.#worker;
    try {
      return await new Promise((resolve, reject) => {
        worker.onmessage = ({ data }: MessageEvent<SaveReply>) => {
          if ('bytes' in data) onBytes(data.bytes);
          else resolve('hash' in data ? ok(data.hash) : failed(new AppError(data.error)));
        };
        worker.onerror = ({ message }) => reject(new Error(message || 'the worker did not start'));
        worker.postMessage(request);
      });
    } catch (thrown) {
      return failed(toAppError(thrown, 'copy'));
    }
  }

  close = () => this.#worker.terminate();
}

const holdPage = (event: BeforeUnloadEvent) => event.preventDefault();
const keyOf = ({ name, capturedAt }: Pick<QueuedFile, 'name' | 'capturedAt'>) =>
  capturedAt === null ? null : `${startOfSecond(capturedAt)} ${shotOf(name)}`;
const sizeOf = (jobs: readonly Job[]) => jobs.reduce((sum, { file }) => sum + file.file.size, 0);

/** Calls `onDone` when nothing is left to copy, and says whether all is here. */
export class Copier {
  #waiting: Job[] = [];
  #missed: { job: Job; code: ErrorCode }[] = [];
  #saver: Saver | null = null;
  readonly #onDone: (isComplete: boolean) => void;

  constructor(onDone: (isComplete: boolean) => void) {
    this.#onDone = onDone;
  }

  get isRunning(): boolean {
    return imports.get().copying?.running ?? false;
  }

  /** Bytes that still need room on this device. */
  get bytesLeft(): number {
    return sizeOf(this.#waiting);
  }

  /** Loads what copying needs. */
  prepare(): void {
    this.#saver ??= new Saver();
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
      const files = newFiles(chosen);
      const capturedAt = files[0]?.metadata?.capturedAt ?? null;
      const key = keyOf({ name: files[0]?.name ?? '', capturedAt });
      const photo = {
        id: (key && known.get(key)) ?? null,
        left: files.length,
        hasPicture: chosen.files.some((file) => file.known && file.displayable),
      };
      return files.map((file): Job => {
        const importId = importIds.get(file.folder) ?? crypto.randomUUID();
        importIds.set(file.folder, importId);
        return { file, importId, photo };
      });
    });
    const { copying } = imports.get();
    const isNew = !copying?.running;
    if (isNew) this.#missed = [];
    this.#waiting.push(...jobs);
    this.#report({
      photos: (isNew ? 0 : copying.photos) + photos.length,
      bytes: (isNew ? 0 : copying.bytes) + sizeOf(jobs),
      ...(isNew && { photosDone: 0, bytesDone: 0, missed: [], duplicates: [] }),
    });
    void this.#run();
  }

  /** Once more what did not work. The files are still where they were, hopefully. */
  retry(): void {
    if (this.isRunning) return;
    const jobs = this.#missed.map(({ job }) => job);
    this.#missed = [];
    this.#waiting.push(...jobs);
    const { copying } = imports.get();
    this.#report({ bytesDone: (copying?.bytes ?? 0) - sizeOf(jobs), missed: [] });
    void this.#run();
  }

  #report(change: Partial<Copying>): void {
    const none = { running: false, photos: 0, photosDone: 0, bytes: 0, bytesDone: 0 };
    const { copying } = imports.get();
    imports.set({ copying: { ...none, missed: [], duplicates: [], ...copying, ...change } });
  }

  async #run(): Promise<void> {
    if (this.isRunning) return;
    this.#report({ running: true });
    // Files that are already copied are safe. The others are only on the card,
    // and the page would have to ask for them again.
    addEventListener('beforeunload', holdPage);
    await whileCopying(async () => {
      const saver = (this.#saver ??= new Saver());
      for (let job = this.#waiting.shift(); job; job = this.#waiting.shift()) {
        const saved = await this.#trySave(saver, job);
        if (saved.ok) {
          const { copying } = imports.get();
          job.photo.left--;
          if (job.photo.left === 0) this.#report({ photosDone: (copying?.photosDone ?? 0) + 1 });
          continue;
        }
        const { code } = saved.error;
        console.warn(saved.error);
        this.#missed.push({ job, code });
        // The next files would not fit either.
        if (code === 'DEVICE_FULL' || code === 'DEVICE_STORAGE_FAILED') {
          this.#missed.push(...this.#waiting.map((job) => ({ job, code })));
          this.#waiting = [];
        }
      }
    });
    removeEventListener('beforeunload', holdPage);
    const missed = this.#missed.map(({ job, code }) => ({ name: job.file.name, code }));
    this.#report({ running: false, missed });
    this.release();
    this.#onDone(missed.length === 0);
  }

  async #trySave(saver: Saver, { file, importId, photo }: Job): Promise<Result<null>> {
    const id = crypto.randomUUID();
    const start = imports.get().copying?.bytesDone ?? 0;
    const hash = await saver.trySave({ id, file: file.file }, (bytes) =>
      this.#report({ bytesDone: (imports.get().copying?.bytesDone ?? 0) + bytes }),
    );
    if (!hash.ok) {
      this.#report({ bytesDone: start });
      return hash;
    }
    const same = [...queue.files.values()].find((other) => other.hash === hash.value);
    if (same && same.failure !== 'DEVICE_FILE_MISSING') {
      await removeCopy(id);
      photo.id ??= same.photo;
      this.#report({ duplicates: [...(imports.get().copying?.duplicates ?? []), file.name] });
      return ok(null);
    }
    const record: QueuedFile = same
      ? // The browser had lost it.
        { ...same, id, failure: null }
      : { ...recordOf(file), id, importId, hash: hash.value, photo: photo.id ?? id };
    if (!same && photo.hasPicture && file.kind === 'raw') record.needsImages = false;
    const recorded = await queue.tryChange({ put: [record], ...(same && { remove: [same.id] }) });
    if (!recorded.ok) {
      await removeCopy(id);
      this.#report({ bytesDone: start });
      return recorded;
    }
    photo.id ??= record.photo;
    return ok(null);
  }
}

type Known = Omit<QueuedFile, 'id' | 'importId' | 'hash' | 'photo'>;

function recordOf({ file, name, kind, displayable, metadata }: ChosenFile): Known {
  const { width, height } = metadata?.details ?? {};
  // Some phones say 0, and others have parts of milliseconds.
  const modifiedAt = Math.max(0, Math.trunc(file.lastModified) || 0);
  return {
    photoId: null,
    name,
    size: file.size,
    modifiedAt,
    modifiedOffset: Math.round(-new Date(modifiedAt).getTimezoneOffset()),
    kind,
    displayable,
    capturedAt: metadata?.capturedAt ?? null,
    utcOffset: metadata?.utcOffset ?? null,
    ratio: width && height ? width / height : null,
    color: null,
    details: metadata?.details ?? {},
    addedAt: Date.now(),
    needsImages: displayable,
    imageTries: 0,
    imagesToSend: [],
    uploadId: null,
    stored: false,
    duplicate: false,
    failure: null,
  };
}
