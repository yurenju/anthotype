// Opens photos of the library for editing, one at a time.
//
// - The original comes from where it is already: from an earlier edit on this
//   device, from the import that still has it, or else from the cloud.
// - Editing is one of the panels of address.ts, so the back button ends it. It
//   begins when the original is here. Until then, the photo is only looked at.
// - `DevicePhotos` decides when a photo can be left. It believes to be in a page
//   of its own, whose address is `EditPlace`. When it wants to stay with a photo
//   that has unsaved steps, the address of the library goes back to it.
// - Someone can switch to another file of the photo. The one that is open stays
//   until the other one can take its place.
import type { Amounts, ShortId } from '../../../shared/diagnostics.ts';
import { AppError, type ErrorCode, toAppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Browser } from '../device/address.ts';
import type { DevicePhotos } from '../device/photos.ts';
import type { Begin, Operation } from '../diagnostics/operation.ts';
import type { Exporter } from '../export.ts';
import type { Clock } from '../page.ts';
import type { Store } from '../store.ts';
import type { Syncer } from '../sync/syncer.ts';
import type { address, Panel } from './address.ts';
import {
  areAllKnown,
  canOpen,
  type EditStatus,
  findEditable,
  hasRaw,
  type Progress,
} from './edit-status.ts';
import type { ShownFile } from './files.ts';
import type { Opened } from './preview-loader.ts';

/** Everything around it that a test replaces. The real one is in edit.ts. */
export interface EditSurroundings {
  status: Store<EditStatus>;
  device: Pick<
    DevicePhotos,
    | 'close'
    | 'findEdited'
    | 'has'
    | 'isHere'
    | 'open'
    | 'openOriginal'
    | 'store'
    | 'switchTo'
    | 'whenDrawn'
  >;
  /** The steps of other devices. */
  sync: Pick<Syncer, 'pull' | 'tryPrepare'>;
  address: Pick<typeof address, 'get' | 'subscribe'>;
  openPanel: (panel: Panel) => void;
  openPhoto: (id: string) => void;
  switchPhoto: (id: string) => void;
  closeNext: () => void;
  /** What the library knows about its open photos. */
  previews: {
    store: Store<{ opened: ReadonlyMap<string, Opened> }>;
    retry: () => void;
    whenQueueIsKnown: () => Promise<ErrorCode | null>;
  };
  /** The file whose edits the library shows. Null when there is none. */
  shownFile: (photo: string) => Promise<string | null>;
  /** What the server calls a photo now that this device has announced. */
  newIdOf: (photo: string) => string | null;
  /** Does nothing when it runs already. */
  tryStartEngine: () => Promise<Result<null>>;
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
  /** How it went, once a photo should be on the screen. */
  getOutcome: () => {
    error: ErrorCode | null;
    timings: { decodeMs: number; prepareMs: number } | null;
  };
  /** While it is open, the photo has to stay as it is. */
  exporter: Pick<Exporter, 'isOpen' | 'store'>;
  /** For the diagnostic records. */
  begin: Begin;
  clock: Pick<Clock, 'now'>;
}

/** Of one time that someone wants to edit. */
interface Recorded {
  operation: Operation;
  /** What is known so far. */
  amounts: Amounts;
}

/** What someone waits for. */
interface Wanted {
  /** May get another id on the way. */
  photo: string;
  /** One of its files. Null: the usual one. */
  hash: string | null;
  controller: AbortController;
}

/** What is needed to open a file. */
interface Brought {
  /** Null when it is on this device. */
  file: File | null;
  prepared: Prepared;
}
type Prepared = Extract<Awaited<ReturnType<Syncer['tryPrepare']>>, { ok: true }>['value'];

/** How far it is. */
type Report = (change: Partial<Progress>) => void;

/** The address of a page that only has the photo and the list before it. */
export class EditPlace implements Browser {
  #hash = '';
  #state: unknown = null;
  #listener = () => {};
  /** The photo is shown, or shown again. */
  onShow: () => void = () => {};
  /** The photo is closed. `leave` has to follow. */
  onBack: () => void = () => {};

  readonly location: Browser['location'];
  readonly history: Browser['history'];

  constructor() {
    const read = { hash: () => this.#hash, state: () => this.#state };
    const write = (state: unknown, url?: string | URL | null) => {
      this.#state = state;
      this.#hash = `${url}`.match(/#.*/)?.[0] ?? '';
    };
    this.location = {
      ...{ pathname: '', search: '' },
      get hash() {
        return read.hash();
      },
    };
    this.history = {
      get state() {
        return read.state();
      },
      pushState: (state, _, url) => {
        write(state, url);
        this.onShow();
      },
      replaceState: (state, _, url) => write(state, url),
      back: () => this.onBack(),
    };
  }
  onMove(listener: () => void): void {
    this.#listener = listener;
  }
  get isOpen(): boolean {
    return this.#hash !== '';
  }
  leave(): void {
    this.#hash = '';
    this.#state = null;
    this.#listener();
  }
}

export class EditSession {
  readonly place: EditPlace;
  readonly #around: EditSurroundings;
  #wanted: Wanted | null = null;
  /** Another file of the photo that is open. */
  #switching: Wanted | null = null;
  /** Someone wants to stay with this file, but it may be too late for that. */
  #staying: { hash: string } | null = null;
  /** The photo and the original that the edit page has. */
  #opened: { photo: string; hash: string } | null = null;
  /** Which photos the originals of this visit belong to. */
  readonly #photos = new Map<string, string>();
  /** One photo after the other. */
  #queue: Promise<void> = Promise.resolve();
  #wasEditing = false;
  /** Whether the edit page may still show what it is opening. */
  #opening: AbortSignal | null = null;

  constructor(around: EditSurroundings, place = new EditPlace()) {
    this.#around = around;
    this.place = place;
    this.place.onShow = () => this.#onShow();
    this.place.onBack = () => this.#onBack();
    this.#wasEditing = around.address.get().panel === 'edit';
    around.address.subscribe(() => this.#onMove());
    around.device.store.subscribe(() => {
      // Someone went on to another photo, but this one has something to lose.
      if (around.device.store.get().question === 'leave' && this.place.isOpen) this.#comeBack();
    });
    // Its sizes are those of the file that is open.
    around.exporter.store.subscribe(() => {
      if (around.exporter.isOpen && this.#switching) this.#stopSwitching();
    });
  }

  get #isEditing(): boolean {
    return this.#around.address.get().panel === 'edit';
  }

  /** The photo of an original, also after it was closed. */
  photoOf(hash: string): string | null {
    const photo = this.#photos.get(hash);
    return photo ? (this.#around.newIdOf(photo) ?? photo) : null;
  }

  /** Someone wants to edit it. Once more does nothing. */
  start = (photo: string): Promise<void> => this.#start(photo, null);

  #start(photo: string, hash: string | null): Promise<void> {
    if (this.#wanted?.photo === photo) return this.#queue;
    if (!this.#wanted && this.place.isOpen && this.#opened?.photo === photo) return this.#queue;
    this.#wanted?.controller.abort();
    this.#stopSwitching();
    const wanted = { photo, hash, controller: new AbortController() };
    this.#wanted = wanted;
    this.#around.status.set({ photo, step: 'preparing', done: 0, all: 0, error: null });
    this.#queue = this.#queue.then(() => this.#work(wanted));
    return this.#queue;
  }

  /**
   * Someone wants to edit another file of the photo that is open. The file that
   * is open already ends the way to another one.
   */
  switchTo = (hash: string): Promise<void> => {
    const { status, exporter } = this.#around;
    if (this.#wanted || !this.#opened || status.get().step !== 'open') return this.#queue;
    if (exporter.isOpen) return this.#queue;
    if (this.#switching?.hash === hash) return this.#queue;
    this.#stopSwitching();
    if (hash === this.#opened.hash) return this.#stay(hash);
    const wanted = { photo: this.#opened.photo, hash, controller: new AbortController() };
    this.#switching = wanted;
    status.set({ switching: { hash, step: 'preparing', done: 0, all: 0 } });
    this.#queue = this.#queue.then(() => this.#switch(wanted));
    return this.#queue;
  };

  /** Goes back to the file when the other one has already taken its place. */
  #stay(hash: string): Promise<void> {
    const staying = { hash };
    this.#staying = staying;
    this.#queue = this.#queue.then(() => {
      if (this.#staying !== staying) return;
      this.#staying = null;
      // Not awaited, because it is the next one in the queue.
      if (this.#opened?.hash !== hash) void this.switchTo(hash);
    });
    return this.#queue;
  }

  /** Also what went wrong the last time does not matter anymore. */
  #stopSwitching(): void {
    this.#staying = null;
    this.#switching?.controller.abort();
    this.#switching = null;
    this.#around.status.set({ switching: null, refused: null });
  }

  /** Someone does not want to wait for it. */
  cancel = (): void => {
    // Someone who has read why the other file did not open stays as well.
    if (this.#switching || this.#around.status.get().refused) {
      this.#stopSwitching();
      if (this.#opened) void this.#stay(this.#opened.hash);
      return;
    }
    this.#stop();
    if (this.#isEditing) this.#around.closeNext();
  };

  /** For an original that is gone although it was here. */
  restart = async (): Promise<void> => {
    if (!this.#opened) return;
    const { photo, hash } = this.#opened;
    this.#opened = null;
    await this.#start(photo, hash);
  };

  #stop(): void {
    if (!this.#wanted) return;
    this.#wanted.controller.abort();
    this.#wanted = null;
    this.#around.status.set({ step: 'idle' });
  }

  async #work(wanted: Wanted): Promise<void> {
    const { signal } = wanted.controller;
    if (signal.aborted) return;
    const recorded: Recorded = { operation: this.#around.begin('open'), amounts: {} };
    let result: Result<'open' | 'nothing'>;
    try {
      result = await this.#tryOpen(wanted, recorded);
    } catch (thrown) {
      result = failed(toAppError(thrown, 'library-edit'));
    }
    this.#record(recorded, result, signal.aborted || (result.ok && result.value === 'nothing'));
    if (signal.aborted) {
      // It was too late to stop it.
      if (this.#opening && this.place.isOpen) await this.#around.device.close();
      this.#opening = null;
      return;
    }
    this.#opening = null;
    this.#wanted = null;
    if (result.ok && result.value === 'open') {
      if (this.place.isOpen) this.#around.status.set({ step: 'open' });
      return;
    }
    if (!result.ok) console.warn(result.error);
    this.#around.status.set({ step: 'idle', error: result.ok ? null : result.error.code });
    if (this.#isEditing) this.#around.closeNext();
  }

  #record({ operation, amounts }: Recorded, result: Result<unknown>, isCancelled: boolean): void {
    if (isCancelled) return operation.end('cancelled');
    if (!result.ok) return operation.fail(result.error, amounts);
    // The page of the photo is there, but may only say what is wrong.
    const { error: code, timings } = this.#around.getOutcome();
    if (timings) Object.assign(amounts, { decodeMs: timings.decodeMs, drawMs: timings.prepareMs });
    if (code) operation.fail(new AppError({ code, stage: 'library-edit', message: '' }), amounts);
    else operation.end('done', amounts);
  }

  async #switch(wanted: Wanted): Promise<void> {
    const { signal } = wanted.controller;
    if (signal.aborted) return;
    const recorded: Recorded = { operation: this.#around.begin('open'), amounts: {} };
    let result: Result<boolean>;
    try {
      result = await this.#trySwitch(wanted, recorded);
    } catch (thrown) {
      result = failed(toAppError(thrown, 'library-edit'));
    }
    this.#record(recorded, result, result.ok ? !result.value : signal.aborted);
    if (this.#switching !== wanted) return;
    this.#switching = null;
    if (!result.ok) console.warn(result.error);
    const refused = result.ok ? null : { hash: wanted.hash ?? '', code: result.error.code };
    this.#around.status.set({ switching: null, refused });
  }

  /** False when the photo stays with the file that is open. */
  async #trySwitch(wanted: Wanted, recorded: Recorded): Promise<Result<boolean>> {
    const { device, sync, status, previews, tryStartEngine } = this.#around;
    const { signal } = wanted.controller;
    const files = previews.store.get().opened.get(wanted.photo)?.files;
    const original = files?.find(({ hash }) => hash === wanted.hash);
    if (!original || original.hash === this.#opened?.hash) return ok(false);
    const report: Report = (change) => {
      const { switching } = status.get();
      if (switching && !signal.aborted) status.set({ switching: { ...switching, ...change } });
    };
    const brought = await this.#tryBring(wanted, original, tryStartEngine(), report, recorded);
    if (signal.aborted) return ok(false);
    if (!brought.ok) return brought;
    const { hash } = original;
    const { file, prepared } = brought.value;
    this.#photos.set(hash, wanted.photo);
    recorded.operation.step('load');
    // The edit page says that it is busy.
    report({ step: 'loading' });
    const switched = await device.switchTo(hash, file, signal, prepared.cloud);
    if (!switched.ok || !switched.value) return switched;
    this.#opened = { photo: this.#opened?.photo ?? wanted.photo, hash };
    status.set({ file: hash });
    if (prepared.mayBeOld) void sync.pull(hash);
    return switched;
  }

  async #tryOpen(wanted: Wanted, recorded: Recorded): Promise<Result<'open' | 'nothing'>> {
    const { operation } = recorded;
    const { device, sync, status, tryStartEngine } = this.#around;
    const { signal } = wanted.controller;
    const before = this.#opened;
    if (this.place.isOpen) {
      // The library may give a new photo another id once it is announced.
      const files = this.#around.previews.store.get().opened.get(wanted.photo)?.files;
      if (before && files?.some(({ hash }) => hash === before.hash)) {
        this.#opened = { ...before, photo: wanted.photo };
        status.set({ step: 'open' });
        return ok('open');
      }
      await device.close();
      if (signal.aborted) return ok('open');
      this.#opened = null;
    }
    // Both take a while, and need nothing from each other.
    const starting = tryStartEngine();
    operation.step('files');
    const files = await this.#tryFindFiles(wanted);
    if (!files.ok) return files;
    const original = await this.#choose(wanted, files.value);
    if (!original) return ok('nothing');
    const report: Report = (change) => status.set(change);
    const brought = await this.#tryBring(wanted, original, starting, report, recorded);
    if (!brought.ok) return brought;
    if (signal.aborted) return ok('open');
    const { hash } = original;
    const { file, prepared } = brought.value;
    this.#opened = { photo: wanted.photo, hash };
    this.#photos.set(hash, wanted.photo);
    this.#opening = signal;
    status.set({ file: hash });
    operation.step('load');
    if (file) {
      const opened = await device.openOriginal(hash, file, () => !signal.aborted, prepared.cloud);
      if (!opened.ok) return opened;
    } else await device.open(hash);
    if (prepared.mayBeOld) void sync.pull(hash);
    return ok('open');
  }

  /** The file that the library shows with its edits, or else the usual one. */
  async #choose({ photo, hash }: Wanted, files: readonly ShownFile[]): Promise<ShownFile | null> {
    if (hash) return files.find((file) => file.hash === hash) ?? null;
    const { device, previews, shownFile } = this.#around;
    if (files.filter(canOpen).length < 2) return findEditable(files);
    // The last picture of another visit may still be on its way.
    await device.whenDrawn();
    const shown = await shownFile(photo);
    if (shown) return findEditable(files, shown);
    // Its pictures may be missing, or it was reset and nothing else was edited.
    const edits = previews.store.get().opened.get(photo)?.photo?.edits;
    if (edits && edits.current > 0) return findEditable(files, edits.file);
    // The cloud may not know yet what was edited here.
    return findEditable(files, await device.findEdited(files.map(({ hash }) => hash)));
  }

  /** Brings a file and its steps to this device, unless they are here. */
  async #tryBring(
    wanted: Wanted,
    original: ShownFile,
    starting: Promise<Result<null>>,
    report: Report,
    { operation, amounts }: Recorded,
  ): Promise<Result<Brought>> {
    const { device, sync, readCopy } = this.#around;
    const { signal } = wanted.controller;
    const { hash } = original;
    operation.name(hash);
    const isHere = await device.isHere(hash);
    const wasEdited = device.has(hash);
    const isEdited = this.#isEditedInCloud(wanted.photo, hash);
    const prepare = () => sync.tryPrepare(hash, { isHere: wasEdited, isEdited });
    const preparing = wasEdited ? prepare() : null;
    let queueProblem: ErrorCode | null = null;
    if (!isHere && original.state !== 'stored' && !original.copy) {
      // After a reload, the import may not have said yet that it is here.
      queueProblem = await this.#whenQueueIsKnown(signal);
      const files = await this.#tryFindFiles(wanted);
      original = (files.ok && files.value.find((file) => file.hash === hash)) || original;
    }
    let file = !isHere && original.copy ? await readCopy(original.copy, original.name) : null;
    if (!isHere && !file && !signal.aborted) {
      operation.step('download');
      const startedAt = this.#around.clock.now();
      const fetched = await this.#tryDownload(wanted, original, starting, report, operation);
      amounts.downloadMs = this.#around.clock.now() - startedAt;
      if (!fetched.ok) {
        const isElsewhere = fetched.error.code === 'ORIGINAL_ELSEWHERE';
        if (!isElsewhere || !queueProblem) return fetched;
        // It may be here all the same.
        const error = { code: queueProblem, stage: 'library-edit', message: 'no queue' };
        return failed(new AppError(error));
      }
      file = fetched.value;
    }
    operation.step('engine');
    const started = await starting;
    if (!started.ok) return started;
    operation.step('pull');
    // Not before the download, or the steps would be as old as that is long.
    const prepared = await (preparing ?? prepare());
    return prepared.ok ? ok({ file, prepared: prepared.value }) : prepared;
  }

  #isEditedInCloud(photo: string, hash: string): boolean {
    const known = this.#around.previews.store.get().opened.get(photo)?.photo;
    const edits = known?.files?.find((file) => file.hash === hash)?.edits;
    // An older answer only says it about one file.
    return edits === undefined ? known?.edits?.file === hash : edits !== null;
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
   * Waits for the cloud, which knows all files and which one was edited. Without
   * it, a RAW on this device is enough.
   */
  #tryFindFiles(wanted: Wanted): Promise<Result<ShownFile[]>> {
    const { signal } = wanted.controller;
    const { store, retry } = this.#around.previews;
    const find = (): Result<ShownFile[]> | null => {
      const opened = store.get().opened.get(wanted.photo);
      const { files, error = null } = opened ?? {};
      if (files && opened && (areAllKnown(opened) || (error && hasRaw(files)))) return ok(files);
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

  // ---- The address of the library

  #onMove(): void {
    const { photo } = this.#around.address.get();
    const wanted = this.#wanted;
    if (wanted && photo && photo !== wanted.photo && this.#around.newIdOf(wanted.photo) === photo) {
      // It is the same photo.
      if (this.#opening && this.#opened) this.#opened = { ...this.#opened, photo };
      wanted.photo = photo;
      this.#around.status.set({ photo });
    }
    const wasEditing = this.#wasEditing;
    this.#wasEditing = this.#isEditing;
    if (photo && !wanted && this.#opened && this.#around.newIdOf(this.#opened.photo) === photo) {
      // The same, with nothing on its way but perhaps another file.
      this.#opened = { ...this.#opened, photo };
      if (this.#switching) this.#switching.photo = photo;
      if (this.place.isOpen) this.#around.status.set({ photo });
    }
    if (this.#isEditing && photo) {
      // The next photo, or forward in the history.
      void this.start(photo);
      return;
    }
    if (wasEditing || photo !== this.#wanted?.photo) this.#stop();
    this.#stopSwitching();
    if (!this.place.isOpen) return;
    if (this.#around.status.get().step === 'open') this.#around.status.set({ step: 'idle' });
    this.place.leave();
  }

  /** The edit page has something to show. */
  #onShow(): void {
    // Someone may have gone on in the meantime. Then it is closed right after.
    if (!this.#opening?.aborted) this.#comeBack();
  }

  #comeBack(): void {
    const { address, status, openPanel, openPhoto, switchPhoto } = this.#around;
    const { photo } = this.#opened ?? {};
    if (!photo) return;
    if (this.#wanted && this.#wanted.photo !== photo) {
      this.#wanted.controller.abort();
      this.#wanted = null;
    }
    status.set({ photo, step: 'open', error: null });
    const { photo: shown } = address.get();
    if (!shown) openPhoto(photo);
    else if (shown !== photo) switchPhoto(photo);
    openPanel('edit');
  }

  #onBack(): void {
    const { address, closeNext } = this.#around;
    if (this.#isEditing && address.get().photo === this.#opened?.photo) closeNext();
    // The library shows something else already.
    else queueMicrotask(() => this.place.isOpen && this.place.leave());
  }
}
