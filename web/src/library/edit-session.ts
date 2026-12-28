// Opens photos of the library for editing, one at a time.
//
// - The original comes from where it is already: from an earlier edit on this
//   device, from the import that still has it, or else from the cloud.
// - Editing is one of the panels of address.ts, so the back button ends it. It
//   begins when the original is here. Until then, the photo is only looked at.
// - `DevicePhotos` decides when a photo can be left. It believes to be in a page
//   of its own, whose address is `EditPlace`. When it wants to stay with a photo
//   that has unsaved steps, the address of the library goes back to it.
import { toAppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Browser } from '../device/address.ts';
import type { DevicePhotos } from '../device/photos.ts';
import type { Store } from '../store.ts';
import type { address, Panel } from './address.ts';
import { areAllKnown, type EditStatus, findRaw } from './edit-status.ts';
import type { ShownFile } from './files.ts';
import type { Opened } from './preview-loader.ts';

/** Everything around it that a test replaces. The real one is in edit.ts. */
export interface EditSurroundings {
  status: Store<EditStatus>;
  device: Pick<DevicePhotos, 'close' | 'isHere' | 'open' | 'openOriginal' | 'store'>;
  address: Pick<typeof address, 'get' | 'subscribe'>;
  openPanel: (panel: Panel) => void;
  openPhoto: (id: string) => void;
  switchPhoto: (id: string) => void;
  closeNext: () => void;
  /** What the library knows about its open photos. */
  previews: {
    store: Store<{ opened: ReadonlyMap<string, Opened> }>;
    retry: () => void;
  };
  /** Does nothing when it runs already. */
  tryStartEngine: () => Promise<Result<null>>;
  /** From the import, all of it. Null when it is not there anymore. */
  readCopy: (copy: string, name: string) => Promise<File | null>;
  tryFetch: (
    photo: string,
    file: ShownFile,
    onBytes: (bytes: number) => void,
    signal: AbortSignal,
  ) => Promise<Result<File>>;
}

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
  /** What someone waits for. */
  #wanted: { photo: string; controller: AbortController } | null = null;
  /** The photo and the original that the edit page has. */
  #opened: { photo: string; hash: string } | null = null;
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
  }

  get #isEditing(): boolean {
    return this.#around.address.get().panel === 'edit';
  }

  /** Someone wants to edit it. Once more does nothing. */
  start = (photo: string): Promise<void> => {
    if (this.#wanted?.photo === photo) return this.#queue;
    if (!this.#wanted && this.place.isOpen && this.#opened?.photo === photo) return this.#queue;
    this.#wanted?.controller.abort();
    const controller = new AbortController();
    const wanted = { photo, controller };
    this.#wanted = wanted;
    this.#around.status.set({ photo, step: 'preparing', done: 0, all: 0, error: null });
    this.#queue = this.#queue.then(() => this.#work(photo, controller.signal));
    return this.#queue;
  };

  /** Someone does not want to wait for it. */
  cancel = (): void => {
    this.#stop();
    if (this.#isEditing) this.#around.closeNext();
  };

  /** For an original that is gone although it was here. */
  restart = async (): Promise<void> => {
    const { photo } = this.#opened ?? {};
    if (!photo) return;
    this.#opened = null;
    await this.start(photo);
  };

  #stop(): void {
    if (!this.#wanted) return;
    this.#wanted.controller.abort();
    this.#wanted = null;
    this.#around.status.set({ step: 'idle' });
  }

  async #work(photo: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    let result: Result<'open' | 'not-raw'>;
    try {
      result = await this.#tryOpen(photo, signal);
    } catch (thrown) {
      result = failed(toAppError(thrown, 'library-edit'));
    }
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

  async #tryOpen(photo: string, signal: AbortSignal): Promise<Result<'open' | 'not-raw'>> {
    const { device, status, tryStartEngine, readCopy, tryFetch } = this.#around;
    const before = this.#opened;
    if (before && this.place.isOpen) {
      // The library may give a new photo another id once it is announced.
      const files = this.#around.previews.store.get().opened.get(photo)?.files;
      if (files?.some(({ hash }) => hash === before.hash)) {
        this.#opened = { ...before, photo };
        status.set({ step: 'open' });
        return ok('open');
      }
      await device.close();
      if (signal.aborted) return ok('open');
      this.#opened = null;
    }
    // Both take a while, and need nothing from each other.
    const starting = tryStartEngine();
    const files = await this.#tryFindFiles(photo, signal);
    if (!files.ok) return files;
    const raw = findRaw(files.value);
    if (!raw) return ok('not-raw');
    const { hash } = raw;
    const isHere = await device.isHere(hash);
    let file = !isHere && raw.copy ? await readCopy(raw.copy, raw.name) : null;
    if (!isHere && !file && !signal.aborted) {
      status.set({ step: 'downloading', done: 0, all: raw.size });
      const onBytes = (done: number) => {
        if (!signal.aborted) status.set({ done });
      };
      const fetched = await tryFetch(photo, raw, onBytes, signal);
      if (!fetched.ok) return fetched;
      file = fetched.value;
      if (!signal.aborted) status.set({ step: 'preparing' });
    }
    const started = await starting;
    if (!started.ok) return started;
    if (signal.aborted) return ok('open');
    this.#opened = { photo, hash };
    this.#opening = signal;
    if (file) {
      const opened = await device.openOriginal(hash, file, () => !signal.aborted);
      return opened.ok ? ok('open') : opened;
    }
    await device.open(hash);
    return ok('open');
  }

  /** Waits until a RAW is known, or that there is none. */
  #tryFindFiles(photo: string, signal: AbortSignal): Promise<Result<ShownFile[]>> {
    const { store, retry } = this.#around.previews;
    const find = (): Result<ShownFile[]> | null => {
      const opened = store.get().opened.get(photo);
      const { files, error } = opened ?? {};
      if (files && opened && (findRaw(files) || areAllKnown(opened))) return ok(files);
      return error ? failed(error) : null;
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
      if (look()) return;
      stop = store.subscribe(look);
      signal.addEventListener('abort', onAbort);
    });
  }

  // ---- The address of the library

  #onMove(): void {
    const { photo } = this.#around.address.get();
    const wasEditing = this.#wasEditing;
    this.#wasEditing = this.#isEditing;
    if (this.#isEditing && photo) {
      // The next photo, or forward in the history.
      void this.start(photo);
      return;
    }
    if (wasEditing || photo !== this.#wanted?.photo) this.#stop();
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
