// Finds the original of a file and brings it to this page: from the import that
// still has it, or else from the cloud.
import type { Amounts, ShortId } from '../../../shared/diagnostics.ts';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Operation } from '../diagnostics/operation.ts';
import type { Clock } from '../page.ts';
import type { Store } from '../store.ts';
import { areAllKnown, type Progress } from './edit-status.ts';
import { fromImport } from './file-pictures.ts';
import type { ShownFile } from './files.ts';
import type { Opened } from './preview-loader.ts';

/** Everything around it that a test replaces. The real one is in edit.ts. */
export interface OriginalSurroundings {
  /** What the library knows about its open photos. */
  previews: {
    store: Store<{ opened: ReadonlyMap<string, Opened> }>;
    retry: () => void;
    whenQueueIsKnown: () => Promise<ErrorCode | null>;
  };
  /** From the import, all of it. Null when it is not there anymore. */
  readCopy: (copy: string, name: string) => Promise<File | null>;
  tryFetch: (
    photo: string,
    file: ShownFile,
    onBytes: (bytes: number) => void,
    signal: AbortSignal,
    /** The one that it is a part of. */
    operation: ShortId,
  ) => Promise<Result<File>>;
  clock: Pick<Clock, 'now'>;
}

/** Of one time that someone wants to edit or to see it. */
export interface Recorded {
  operation: Operation;
  /** What is known so far. */
  amounts: Amounts;
}

/** What someone waits for. */
export interface Wanted {
  /** May get another id on the way. */
  photo: string;
  /** One of its files. Null: the usual one. */
  hash: string | null;
  controller: AbortController;
}

/** How far it is. */
export type Report = (change: Partial<Progress>) => void;

interface Found {
  /** Null when someone does not want it anymore. */
  file: File | null;
  /** Then nobody has compared its content with its hash. */
  isDownloaded: boolean;
}

export class Originals {
  readonly #around: OriginalSurroundings;

  constructor(around: OriginalSurroundings) {
    this.#around = around;
  }

  /** For a file that is not on this device. `starting`: nobody needs it without that. */
  async tryBring(
    wanted: Wanted,
    original: ShownFile,
    starting: Promise<Result<null>>,
    report: Report,
    { operation, amounts }: Recorded,
  ): Promise<Result<Found>> {
    const { readCopy, clock } = this.#around;
    const { signal } = wanted.controller;
    const { hash } = original;
    let queueProblem: ErrorCode | null = null;
    if (original.state !== 'stored' && !original.copy) {
      // After a reload, the import may not have said yet that it is here.
      queueProblem = await this.#whenQueueIsKnown(signal);
      const files = await this.tryFindFiles(wanted);
      original = (files.ok && files.value.find((file) => file.hash === hash)) || original;
    }
    let file = original.copy ? await readCopy(original.copy, original.name) : null;
    const isDownloaded = !file;
    if (!file && !signal.aborted) {
      operation.step('download');
      const startedAt = clock.now();
      const fetched = await this.#tryDownload(wanted, original, starting, report, operation);
      amounts.downloadMs = clock.now() - startedAt;
      if (!fetched.ok) {
        const isElsewhere = fetched.error.code === 'ORIGINAL_ELSEWHERE';
        if (!isElsewhere || !queueProblem) return fetched;
        // It may be here all the same.
        const error = { code: queueProblem, stage: 'library-edit', message: 'no queue' };
        return failed(new AppError(error));
      }
      file = fetched.value;
    }
    return ok({ file, isDownloaded });
  }

  /** Ends early when the engine does not start, because nobody could see the photo. */
  async #tryDownload(
    { photo, controller: { signal } }: Wanted,
    original: ShownFile,
    starting: Promise<Result<null>>,
    report: Report,
    operation: Operation,
  ): Promise<Result<File>> {
    const { tryFetch } = this.#around;
    report({ step: 'downloading', done: 0, all: original.size });
    const download = new AbortController();
    const stop = () => download.abort();
    signal.addEventListener('abort', stop);
    void starting.then((started) => started.ok || stop());
    const onBytes = (done: number) => {
      operation.touch();
      if (!download.signal.aborted) report({ done });
    };
    const fetched = await tryFetch(photo, original, onBytes, download.signal, operation.id);
    signal.removeEventListener('abort', stop);
    if (signal.aborted) return fetched;
    report({ step: 'preparing' });
    if (fetched.ok || !download.signal.aborted) return fetched;
    const started = await starting;
    return started.ok ? fetched : started;
  }

  /** Resolves to why nobody can know it, or to null. */
  #whenQueueIsKnown(signal: AbortSignal): Promise<ErrorCode | null> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve(null);
      signal.addEventListener('abort', () => resolve(null), { once: true });
      void this.#around.previews.whenQueueIsKnown().then(resolve);
    });
  }

  /**
   * Waits for the cloud, which knows all files and which one the library shows.
   * Without it, that is only sure when the picture on the screen comes from the
   * import.
   */
  tryFindFiles(wanted: Wanted): Promise<Result<ShownFile[]>> {
    const { signal } = wanted.controller;
    const { store, retry } = this.#around.previews;
    const find = (): Result<ShownFile[]> | null => {
      const opened = store.get().opened.get(wanted.photo);
      const { files, source, error = null } = opened ?? {};
      const isOnScreen = files?.some(({ hash }) => source === fromImport(hash));
      if (files && opened && (areAllKnown(opened) || (error && isOnScreen))) return ok(files);
      return error && failed(error);
    };
    // It may have failed long ago.
    if (find()?.ok === false) retry();
    return new Promise((resolve) => {
      let stop = () => {};
      const end = (result: Result<ShownFile[]>) => {
        stop();
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      };
      // Nobody reads it then.
      const onAbort = () => end(ok([]));
      const look = () => {
        const found = find();
        if (found) end(found);
        return found;
      };
      if (signal.aborted) return onAbort();
      if (look()) return;
      stop = store.subscribe(look);
      signal.addEventListener('abort', onAbort);
    });
  }
}
