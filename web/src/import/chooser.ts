// What someone has chosen, from the moment that the page gets the files until
// they are imported or left out.
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import {
  type CheckedFiles,
  type CheckFiles,
  type FileState,
  MAX_FILES_PER_CHECK,
} from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { json, withOperation } from '../cloud/api.ts';
import type { Begin, Operation } from '../diagnostics/operation.ts';
import { workerError } from '../program.ts';
import { Store, useStore } from '../store.ts';
import {
  type Chosen,
  type ChosenFile,
  type ChosenPhoto,
  filesToImport,
  groupFiles,
  sortFiles,
} from './chosen.ts';
import type { Copier } from './copier.ts';
import type { ScanReply } from './scan.worker.ts';
import { announce, imports } from './status.ts';

/** Thumbnails, previews and what the browser itself needs, for each photo. */
const EXTRA_PER_PHOTO = 2_000_000;
/** Nobody likes a disk without any room. */
const SPARE = 100_000_000;

export interface Choice {
  /** All of them, from the start. What is not known yet comes later. */
  photos: ChosenPhoto[];
  /** Files whose start has been read and that the library was asked about. */
  filesDone: number;
  files: number;
  videos: number;
  others: ReadonlyMap<string, number>;
  /** Null when the browser does not say, and also `isMeasuring`. */
  freeBytes: number | null;
  isMeasuring: boolean;
  /** The library could not be asked, so all photos look new. */
  checkFailed: ErrorCode | null;
  /** This device cannot keep files at all. */
  problem: ErrorCode | null;
}
/** What was chosen, before it is imported. */
export const choice = new Store<{ value: Choice | null }>({ value: null });
export const useChoice = (): Choice | null => useStore(choice, ({ value }) => value);

/** How much room an import needs. */
export const bytesNeeded = (photos: readonly ChosenPhoto[]): number =>
  photos.length === 0
    ? 0
    : photos.flatMap(filesToImport).reduce((sum, { file }) => sum + file.size, 0) +
      photos.length * EXTRA_PER_PHOTO +
      SPARE;

/** What the library says about a file. */
interface Seen {
  state: FileState;
  inTrash: boolean;
}

/** Everything around it that a test replaces, like the one of the uploader. */
export interface ChooserSurroundings {
  startScanWorker(): Pick<Worker, 'addEventListener' | 'postMessage' | 'terminate'>;
  prepareImages(): void;
  /** How many of these bytes still fit on this device, or null when nobody knows. */
  measureSpace(wanted: number, signal: AbortSignal): Promise<number | null>;
  tryApi<T>(path: string, init?: RequestInit): Promise<Result<T>>;
  /** For the diagnostic records. */
  begin: Begin;
  /** The back button of the browser. */
  history: {
    /** Going back then calls `onBack`, once, instead of leaving the page. */
    push(onBack: () => void): void;
    /** It happens a moment later. */
    back(): void;
  };
}

export class Chooser {
  #scan: ReturnType<ChooserSurroundings['startScanWorker']> | null = null;
  /** The browser goes back a moment later. Going back again would leave the page. */
  #closing: PromiseWithResolvers<void> | null = null;
  #chosenFiles: readonly ChosenFile[] = [];
  #measuring: AbortController | null = null;
  /** From the choice until all files have been looked at. */
  #operation: Operation | null = null;
  readonly #around: ChooserSurroundings;
  readonly #copier: Pick<Copier, 'prepare' | 'release' | 'forget' | 'bytesLeft'>;
  /** Resolves to why nothing can be imported. */
  readonly #start: () => Promise<ErrorCode | null>;

  constructor(
    around: ChooserSurroundings,
    copier: Pick<Copier, 'prepare' | 'release' | 'forget' | 'bytesLeft'>,
    start: () => Promise<ErrorCode | null>,
  ) {
    this.#around = around;
    this.#copier = copier;
    this.#start = start;
  }

  /** Shows what is new among these files while it still looks at them. */
  async choose(files: readonly File[]): Promise<void> {
    const chosen = sortFiles(files);
    if (chosen.files.length === 0 && chosen.videos === 0 && chosen.others.size === 0) {
      announce('裡面沒有照片');
      return;
    }
    const operation = this.#around.begin('choose', {
      files: chosen.files.length,
      bytes: chosen.files.reduce((sum, { file }) => sum + file.size, 0),
    });
    // The rest of the page may still be loading.
    const problem = await this.#start();
    // Or what closes now would take these files along.
    await this.#closing?.promise;
    this.#scan?.terminate();
    this.#operation?.end('cancelled');
    this.#operation = operation;
    const state: Choice = {
      photos: groupFiles(chosen.files),
      filesDone: 0,
      files: chosen.files.length,
      videos: chosen.videos,
      others: chosen.others,
      freeBytes: null,
      isMeasuring: true,
      checkFailed: null,
      problem,
    };
    choice.set({ value: state });
    if (!imports.get().confirming) {
      imports.set({ confirming: true });
      // Going back closes it, instead of leaving the page and the selection.
      this.#around.history.push(this.#cancelled);
    }
    this.#chosenFiles = chosen.files;
    void this.#measure();
    // Without a network later, it would be too late to load it.
    this.#copier.prepare();
    this.#around.prepareImages();
    if (chosen.files.length) this.#look(chosen, operation);
    else operation.end('done');
  }

  readonly #cancelled = (): void => {
    this.#scan?.terminate();
    this.#scan = null;
    // Also when the import starts before all is known.
    this.#operation?.end('cancelled');
    this.#operation = null;
    this.#chosenFiles = [];
    this.#measuring?.abort();
    choice.set({ value: null });
    imports.set({ confirming: false });
    this.#copier.release();
    this.#closing?.resolve();
    this.#closing = null;
  };
  cancel = (): void => {
    if (!imports.get().confirming || this.#closing) return;
    this.#closing = Promise.withResolvers();
    this.#around.history.back();
  };

  /** Someone has decided. False when there is nothing to do, or when it was pressed twice. */
  take(photos: readonly ChosenPhoto[]): boolean {
    if (this.#closing) return false;
    this.cancel();
    return photos.length > 0;
  }

  #change(change: Partial<Choice>): void {
    const { value } = choice.get();
    if (value) choice.set({ value: { ...value, ...change } });
  }

  /** Once more, because someone may have made room. */
  measure = async (): Promise<void> => {
    if (choice.get().value) await this.#measure();
  };
  async #measure(): Promise<void> {
    this.#measuring?.abort();
    const { signal } = (this.#measuring = new AbortController());
    const bytes = this.#chosenFiles.reduce((sum, { file }) => sum + file.size, 0);
    const most = bytes + this.#chosenFiles.length * EXTRA_PER_PHOTO + SPARE;
    // Files that are still waiting to be copied come first.
    const room = await this.#around.measureSpace(most + this.#copier.bytesLeft, signal);
    if (signal.aborted) return;
    const freeBytes = room === null ? null : Math.max(0, room - this.#copier.bytesLeft);
    this.#change({ freeBytes, isMeasuring: false });
  }

  #look({ files }: Chosen, operation: Operation): void {
    operation.step('files');
    const worker = this.#around.startScanWorker();
    this.#scan = worker;
    const isCurrent = () => this.#scan === worker;
    let looked = 0;
    /** The first one. The record comes at the end, because it says how long all took. */
    let problem: AppError | null = null;
    let unchecked: ChosenFile[] = [];
    let isAsking = false;
    const ask = async (): Promise<void> => {
      isAsking = true;
      while (unchecked.length > 0 && isCurrent()) {
        const batch = unchecked.slice(0, MAX_FILES_PER_CHECK);
        unchecked = unchecked.slice(MAX_FILES_PER_CHECK);
        const states = await this.#tryCheck(batch, operation);
        if (!isCurrent()) return;
        if (states.ok) {
          for (const [index, { state, inTrash }] of states.value.entries()) {
            const file = batch[index];
            if (!file) continue;
            // `waiting` is on another device, which may be gone. A file of the
            // trash is sent like a new one, because by then it may be erased.
            file.known = state === 'stored' && !inTrash;
            file.inTrash = inTrash;
          }
          this.#copier.forget(batch.filter(({ known }) => known));
        } else {
          this.#change({ checkFailed: states.error.code });
          problem ??= states.error;
        }
        looked += batch.length;
        operation.touch();
        this.#change({ photos: groupFiles(files), filesDone: looked });
      }
      if (looked === files.length) {
        if (problem) operation.fail(problem, { files: looked });
        else operation.end('done', { files: looked });
      }
      isAsking = false;
    };
    worker.addEventListener('message', ({ data }: MessageEvent<ScanReply>) => {
      for (const { index, metadata, isUnreadable } of data) {
        const file = files[index];
        if (!file) continue;
        file.metadata = metadata;
        if (isUnreadable) {
          problem ??= new AppError({ code: 'FILE_UNREADABLE', stage: 'scan', message: '' });
        }
        unchecked.push(file);
      }
      if (!isAsking) void ask();
    });
    worker.addEventListener('error', (event) => {
      const error = workerError(event, 'scan');
      console.warn(error);
      problem ??= error;
      // Without it, all photos would lose the time when they were taken.
      if (error.code === 'PROGRAM_NOT_LOADED') this.#change({ problem: error.code });
      // The names and sizes are known, and the hash decides anyway.
      unchecked.push(...files.filter(({ metadata }) => !metadata));
      if (!isAsking) void ask();
    });
    worker.postMessage(files.map(({ file }) => file));
  }

  async #tryCheck(
    files: readonly ChosenFile[],
    operation: Operation,
  ): Promise<Result<Seen[]>> {
    const unknown: Seen = { state: 'new', inTrash: false };
    // It cannot recognize files without a capture time.
    const asked = files.filter(({ metadata }) => metadata?.capturedAt != null);
    if (choice.get().value?.checkFailed || asked.length === 0) return ok(files.map(() => unknown));
    const request: CheckFiles = {
      files: asked.map(({ name, file, metadata }) => ({
        name,
        size: file.size,
        capturedAt: metadata?.capturedAt ?? null,
      })),
    };
    const checked = await this.#around.tryApi<
      // An older Worker has no trash.
      Pick<CheckedFiles, 'files'> & Partial<Pick<CheckedFiles, 'trashed'>>
    >('/api/files/check', withOperation(operation.id, json(request)));
    if (!checked.ok) return checked;
    const { files: states, trashed = [] } = checked.value;
    const seen = new Map(
      asked.map((file, index): [ChosenFile, Seen] => [
        file,
        { state: states[index] ?? 'new', inTrash: Boolean(trashed[index]) },
      ]),
    );
    return ok(files.map((file) => seen.get(file) ?? unknown));
  }
}
