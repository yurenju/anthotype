// A device with its files, its clock and its tabs, all in memory. Time only
// passes when a test says so. It does not imitate IndexedDB or OPFS: how these
// behave is tested in a browser.
import type { DiagnosticEvent } from '../../../../shared/diagnostics.ts';
import { AppError, type ErrorCode } from '../../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../../shared/result.ts';
import { cloud as login, tryApi, trySend } from '../../cloud/api.ts';
import { createBegin } from '../../diagnostics/operation.ts';
import { FakeClock } from '../../testing/clock.ts';
import type { Images, ImagesRequest } from '../images.worker.ts';
import { isPaused, setPaused } from '../pause.ts';
import type { Changes, QueuedFile, QueuedImages } from '../queue.ts';
import { withoutGone } from '../rules.ts';
import { summarize } from '../summary.ts';
import { type UploaderSurroundings, Uploader } from '../uploader.ts';
import { FakeCloud, sha256 } from './cloud.ts';

export const EVENING = Date.UTC(2026, 11, 24, 18, 30, 5);
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

const problem = (code: ErrorCode) => failed(new AppError({ code, stage: 'test', message: '' }));

export const drawn = (change: Partial<Images> = {}): Result<Images> =>
  ok({
    thumbnail: new Blob(['thumbnail'], { type: 'image/webp' }),
    preview: new Blob(['preview'], { type: 'image/webp' }),
    ...{ color: 0x336699, width: 300, height: 200, photoKind: 'image' },
    ...change,
  });

/** An open page. */
export interface Tab {
  uploader: Uploader;
  /** Someone closes or reloads it. */
  close(): void;
  /** It ends without a chance to say so. */
  crash(): void;
}

export class Device {
  readonly cloud: FakeCloud;
  readonly clock = new FakeClock(EVENING);
  readonly files = new Map<string, QueuedFile>();
  readonly images = new Map<string, QueuedImages>();
  readonly #removed = new Set<string>();
  /** The originals on the device. */
  readonly copies = new Map<string, File>();
  /** Opens a file from Lightroom where it is. */
  openLightroom: (id: string) => Promise<Result<File>> = async () => problem('DEVICE_FILE_MISSING');
  /** The queue has changed. */
  onChange: () => void = () => {};
  /** `localStorage`. */
  readonly storage = new Map<string, string>();
  /** The browser says that the network is back. */
  readonly #onOnline = new Set<() => void>();
  /** Why nothing can be written into the queue. */
  queueProblem: ErrorCode | null = null;
  readonly #storage = {
    getItem: (key: string) => this.storage.get(key) ?? null,
    setItem: (key: string, value: string) => void this.storage.set(key, value),
    removeItem: (key: string) => void this.storage.delete(key),
  };
  /** Of the tabs that are open. */
  readonly #uploaders = new Set<Uploader>();
  /** Tabs that hold their lock. */
  readonly tabs = new Set<string>();
  /** What becomes of a file that has to be drawn. */
  draw: (request: ImagesRequest) => Promise<Result<Images>> = async () => drawn();
  draws = 0;
  /** The diagnostic records. */
  readonly records: DiagnosticEvent[] = [];
  readonly begin = createBegin((event) => this.records.push(event), this.clock);
  digest = async (bytes: ArrayBuffer): Promise<string> => sha256(new Uint8Array(bytes));
  #activity = 0;

  constructor(cloud = new FakeCloud()) {
    this.cloud = cloud;
    // `tryApi` is the real one, so the network is replaced below it.
    Object.assign(globalThis, { window: globalThis, fetch: cloud.fetch });
    login.set({ state: 'logged-in', expired: false });
  }

  /** As the copier leaves a file here. */
  add(name: string, content: string | Uint8Array<ArrayBuffer>, change: Partial<QueuedFile> = {}) {
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    const id = crypto.randomUUID();
    const file: QueuedFile = {
      ...{ id, photo: id, photoId: null, joins: null, checked: false, importId: 'import' },
      ...{ hash: sha256(bytes), name, size: bytes.length },
      ...{ modifiedAt: EVENING, modifiedOffset: 0, addedAt: EVENING },
      ...{ kind: name.toLowerCase().endsWith('.jpg') ? 'jpeg' : 'raw', displayable: true },
      ...{ capturedAt: EVENING, utcOffset: null, ratio: null, color: null, details: {} },
      ...{ needsImages: true, imageTries: 0, imagesToSend: [], uploadId: null, refusals: 0 },
      ...{ stored: false, duplicate: false, failure: null },
      ...change,
    };
    this.files.set(id, file);
    this.copies.set(id, new File([bytes], name));
    return file;
  }

  record(name: string): QueuedFile {
    const file = [...this.files.values()].find((file) => file.name === name);
    if (!file) throw new Error(`no record of ${name}`);
    return file;
  }

  /** What the page would say. */
  summary = ({ uploader }: Tab) =>
    summarize([...this.files.values()], {
      bytesSentOf: uploader.bytesSentOf,
      bytesPerSecond: uploader.bytesPerSecond,
      cannotDraw: uploader.cannotDraw,
      duplicates: [],
      isInTrash: (photo) => this.cloud.trashed.has(photo),
      trouble: uploader.trouble,
    });

  /** Someone presses the button in the panel. */
  pause(isPausedNow: boolean): void {
    setPaused(this.#storage, isPausedNow);
    for (const uploader of this.#uploaders) uploader.set({ active: true, paused: isPausedNow });
  }

  async goOnline(): Promise<void> {
    this.cloud.isOnline = true;
    for (const work of this.#onOnline) work();
    await this.settle();
  }

  async open(): Promise<Tab> {
    let isOpen = true;
    const watchers = new Set<(isLeaving: boolean) => void>();
    /** Nothing goes on in a tab that is closed. */
    const whileOpen =
      <A extends unknown[], T>(work: (...args: A) => Promise<T>) =>
      async (...args: A): Promise<T> => {
        const never = new Promise<never>(() => {});
        if (!isOpen) return never;
        this.#activity++;
        const result = await work(...args);
        this.#activity++;
        return isOpen ? result : never;
      };
    const around: UploaderSurroundings = {
      queue: {
        files: this.files,
        images: this.images,
        tryChange: whileOpen((changes) => this.tryChange(changes)),
      },
      tryOpenCopy: whileOpen(async (id) => {
        const { lightroom } = this.files.get(id) ?? {};
        if (lightroom !== undefined) return this.openLightroom(lightroom);
        const copy = this.copies.get(id);
        return copy ? ok(copy) : problem('DEVICE_FILE_MISSING');
      }),
      removeCopy: whileOpen(async (id) => void this.copies.delete(id)),
      tryMakeImages: whileOpen((request) => {
        this.draws++;
        return this.draw(request);
      }),
      digest: whileOpen((bytes) => this.digest(bytes)),
      tryApi: <T>(path: string, init?: RequestInit) => whileOpen(() => tryApi<T>(path, init))(),
      isOnline: whileOpen(async () => (await trySend('/api/login')).ok),
      storage: this.#storage,
      onOnline: (work) => void this.#onOnline.add(() => isOpen && work()),
      watchLeaving: (onChange) => {
        watchers.add(onChange);
        return () => watchers.delete(onChange);
      },
      clock: {
        now: this.clock.now,
        after: (ms, work) => this.clock.after(ms, () => isOpen && work()),
      },
      begin: this.begin,
    };
    const uploader = new Uploader(around, () => {});
    this.#uploaders.add(uploader);
    await uploader.start();
    uploader.set({ active: true, paused: isPaused(this.#storage) });
    const crash = () => {
      isOpen = false;
      this.#uploaders.delete(uploader);
    };
    const close = () => {
      for (const watcher of watchers) watcher(true);
      crash();
    };
    return { uploader, close, crash };
  }

  /** Like IndexedDB, it takes a moment, and nobody hears of the change before that. */
  async tryChange(changes: Changes): Promise<Result<null>> {
    await new Promise(setImmediate);
    return this.change(changes);
  }
  /** What the queue does, without a tab. */
  change(changes: Changes): Result<null> {
    if (this.queueProblem) return problem(this.queueProblem);
    const { put = [], images = [], remove = [] } = withoutGone(changes, this.#removed);
    for (const id of remove) this.#removed.add(id);
    for (const file of put) this.files.set(file.id, file);
    for (const [id, value] of images) {
      if (value) this.images.set(id, value);
      else this.images.delete(id);
    }
    for (const id of remove) {
      this.files.delete(id);
      this.images.delete(id);
    }
    this.onChange();
    return ok(null);
  }

  /** What the page does after every change of the queue. */
  tick(): void {
    for (const uploader of this.#uploaders) uploader.tick();
  }

  /** Something has happened that `settle` cannot see. */
  noteActivity(): void {
    this.#activity++;
  }

  /** Until everything that needs no time has happened. */
  async settle(): Promise<void> {
    const activity = () => this.#activity + this.cloud.activity;
    for (let quiet = 0; quiet < 20; quiet++) {
      const before = activity();
      await new Promise(setImmediate);
      if (activity() !== before) quiet = 0;
    }
  }

  async pass(ms: number): Promise<void> {
    const end = this.clock.now() + ms;
    do await this.settle();
    while (this.clock.advance(end));
    this.clock.goTo(end);
  }

  /** Lets time pass until then, but not more than some hours. */
  async until(isTrue: () => boolean): Promise<void> {
    const end = this.clock.now() + 5 * HOUR;
    for (;;) {
      await this.settle();
      if (isTrue()) return;
      if (!this.clock.advance(end)) throw new Error(`it never happened: ${isTrue.toString()}`);
    }
  }
}
