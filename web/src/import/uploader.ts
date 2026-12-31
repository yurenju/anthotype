// Brings the files of the queue to the cloud. Only one tab does this. For each
// file, in this order:
//
// 1. Its thumbnail and preview, unless the JPEG of the same photo has them.
//    First, because the server wants to know whether the photo can be drawn.
//    If the decoder or the engine cannot be loaded, this comes last.
// 2. `POST /api/files`, up to 100 at once.
// 3. The thumbnail, so that other devices see something, then the original,
//    then the preview. Three files at a time. Whatever is wrong with an image,
//    the original goes on.
//
// Before that, it asks the library whether it has this content already. That
// costs almost nothing, so it does not wait for the images, and neither does it
// stop during a pause. What is there is announced at once and then leaves the
// device, and the others are shown with the photo that they are going to belong to.
//
// A photo in the trash goes on like any other. When someone has deleted it for
// good, the cloud says so, and then the files that it had accepted leave this
// device as well, with what was chosen together with them. All others stay and
// become a new photo, see `acceptedPhotos`.
//
// Files from Lightroom are not copied to this device, see lightroom/mover.ts. They
// have a pause of their own and come after all others. One that cannot be drawn
// is given up before the library hears of it, and not backed up like the others.
//
// Everything that is done is written down, so it goes on there after a reload.
// See shared/library.ts for what the Worker expects.
import { AppError, type ErrorCode, toAppError } from '../../../shared/errors.ts';
import {
  type AddedFile,
  type AddedFiles,
  type AddFiles,
  type CheckedFiles,
  type CheckFiles,
  MAX_FILES_PER_CHECK,
  type NewFile,
  PART_SIZE,
  partCount,
  type StartUpload,
  type Upload,
} from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { json, withOperation } from '../cloud/api.ts';
import { type Begin, finish, type Operation } from '../diagnostics/operation.ts';
import type { Clock } from '../page.ts';
import { ratioOf } from './chosen.ts';
import type { Images, ImagesRequest } from './images.worker.ts';
import type { Changes, QueuedFile, QueuedImages } from './queue.ts';
import {
  acceptedPhotos,
  afterRefusal,
  CLOUD_TROUBLE,
  filesGoneWith,
  hasToSend,
  isInLibrary,
  isTouched,
  knownPhotos,
  MAX_ATTEMPTS,
  needsCopy,
  nextAnnouncement,
  retried,
} from './rules.ts';

const FILES_AT_ONCE = 3;
/** One crash can have another reason than the file. */
const MAX_IMAGE_TRIES = 2;
const IMAGE_PAUSE = 2000;
/** The id of the file whose images were being made when someone left the page. */
const LEFT = 'images-left';
const MINUTE = 60_000;
/** Files are copied one by one, and each request may ask for a thousand. */
const CHECK_PAUSE = 2000;
const LONGEST_WAIT = 30 * MINUTE;

/** Nothing gets through at all. */
const NO_ANSWER = new Set<ErrorCode>(['OFFLINE', 'CLOUD_UNAVAILABLE']);
/** The image would be refused again. The photo then has none, but it is safe. */
const IMAGE_REFUSED = new Set<ErrorCode>(['REQUEST_INVALID', 'REQUEST_TOO_LARGE', 'NOT_FOUND']);

/**
 * Everything around it that a test replaces: `browser` in surroundings.ts is
 * the real one, and testing/device.ts has another one in memory.
 */
export interface UploaderSurroundings {
  queue: {
    readonly files: ReadonlyMap<string, QueuedFile>;
    readonly images: ReadonlyMap<string, QueuedImages>;
    tryChange(changes: Changes): Promise<Result<null>>;
  };
  /** One from Lightroom is opened where it is. */
  tryOpenCopy(id: string): Promise<Result<File>>;
  removeCopy(id: string): Promise<void>;
  tryMakeImages(request: ImagesRequest): Promise<Result<Images>>;
  /** SHA-256 in hex. */
  digest(bytes: ArrayBuffer): Promise<string>;
  tryApi<T>(path: string, init?: RequestInit): Promise<Result<T>>;
  isOnline(): Promise<boolean>;
  /** Survives a reload, and can be written at the very last moment. */
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  /** Says when someone leaves the page or hides it, and when they are back. Returns how to stop. */
  watchLeaving(onChange: (isLeaving: boolean) => void): () => void;
  /** The network is back. */
  onOnline(work: () => void): void;
  clock: Clock;
  /** For the diagnostic records. */
  begin: Begin;
}

/** What this tab knows about a file that has failed. */
interface Trouble {
  attempts: number;
  /** When it may be tried again. */
  from: number;
  /** How many other files had worked by then. */
  successes: number;
}

/** Two kinds of files that can be paused on their own. */
type Lane = 'own' | 'lightroom';
const laneOf = ({ lightroom }: QueuedFile): Lane => (lightroom === undefined ? 'own' : 'lightroom');

/** Says that a file is not worth a place in the library, and not only that it did not work now. */
const isUnusable = (code: ErrorCode): boolean =>
  code === 'DEVICE_FILE_MISSING' ||
  // These two depend on this computer.
  (/^(RAW|IMAGE)_/.test(code) && code !== 'IMAGE_TOO_LARGE' && code !== 'IMAGE_TOO_SLOW');

export class Uploader {
  /** Someone is logged in, and this tab is the one that uploads. */
  #active = false;
  readonly #paused: Record<Lane, boolean> = { own: false, lightroom: true };
  readonly #stop = { own: new AbortController(), lightroom: new AbortController() };
  /** Not during a pause, only when nothing may be sent at all. */
  #end = new AbortController();
  /** Files that something is being done with. Only one thing at a time may change a record. */
  readonly #busy = new Set<string>();
  #sending = 0;
  #isMaking = false;
  /** Until then, no images are made. */
  #imagesFrom = 0;
  /** The same for a file whose format has a decoder of its own, which is not here. */
  readonly #decoderFrom = new Map<string, number>();
  /** The decoder or the engine could not be loaded. The originals do not wait for that. */
  cannotDraw = false;
  #isAnnouncing = false;
  #isChecking = false;
  /** When the library may be asked again, and how often it has not answered. */
  #checkFrom = 0;
  #failedChecks = 0;
  /** The list of the library does not say yet what a backed up photo looks like now. */
  hasNews = false;
  #lastWrite: Promise<unknown> = Promise.resolve();
  readonly #troubles = new Map<string, Trouble>();
  /** Files whose request was refused together with others. */
  readonly #alone = new Set<string>();
  #successes = 0;
  /** Requests in a row that the cloud did not answer well. */
  #strikes = 0;
  #waitUntil = 0;
  #cancelTick: () => void = () => {};
  /** Why everything waits. */
  trouble: ErrorCode | null = null;
  /** When parts have arrived, for the remaining time. */
  readonly #sent: { at: number; bytes: number }[] = [];
  /** Bytes of files that are only partly there. */
  readonly #partly = new Map<string, number>();
  readonly #around: UploaderSurroundings;
  readonly #onChange: () => void;

  constructor(around: UploaderSurroundings, onChange: () => void) {
    this.#around = around;
    this.#onChange = onChange;
  }

  /** `lightroom`: whether the files from there wait. */
  set({
    active = this.#active,
    paused = this.#paused.own,
    lightroom = this.#paused.lightroom,
  }: {
    active?: boolean;
    paused?: boolean;
    lightroom?: boolean;
  }) {
    const next = { own: paused, lightroom };
    const changed = (['own', 'lightroom'] as const).filter(
      (lane) => active !== this.#active || next[lane] !== this.#paused[lane],
    );
    if (changed.length === 0) return;
    this.#active = active;
    if (!active) {
      this.#end.abort();
      this.#end = new AbortController();
    }
    this.#sent.length = 0;
    for (const lane of changed) {
      this.#paused[lane] = next[lane];
      if (active && !next[lane]) continue;
      // Parts that have arrived stay. The others come again.
      this.#stop[lane].abort();
      this.#stop[lane] = new AbortController();
    }
    this.wake();
  }

  /** Those that someone has just imported come first. */
  get #files(): QueuedFile[] {
    const files = [...this.#around.queue.files.values()];
    const theirs = files.filter((file) => laneOf(file) === 'lightroom');
    if (theirs.length === 0) return files;
    return [...files.filter((file) => laneOf(file) === 'own'), ...theirs];
  }

  /** Someone wants it now, or the network is back. */
  wake(): void {
    this.#waitUntil = 0;
    this.#imagesFrom = 0;
    this.#decoderFrom.clear();
    this.#checkFrom = 0;
    this.#failedChecks = 0;
    this.cannotDraw = false;
    this.#strikes = 0;
    this.trouble = null;
    for (const trouble of this.#troubles.values()) trouble.from = 0;
    this.tick();
  }

  /** This tab is the one that uploads now. */
  async start(): Promise<void> {
    this.#around.onOnline(() => this.wake());
    // Someone has closed the last page, which says nothing about the file.
    const left = this.#around.queue.files.get(this.#around.storage.getItem(LEFT) ?? '');
    this.#around.storage.removeItem(LEFT);
    if (left)
      report(await this.#tryUpdate(left.id, { imageTries: Math.max(0, left.imageTries - 1) }));
    await this.#restart(false);
  }

  /** Tries the files again that were given up. */
  retry = (): Promise<void> => this.#restart(true);

  async #restart(isAsked: boolean): Promise<void> {
    this.#troubles.clear();
    await this.#inTurn(async () => {
      const put = [...this.#around.queue.files.values()].flatMap(
        (file) => retried(file, isAsked) ?? [],
      );
      if (put.length) report(await this.#around.queue.tryChange({ put }));
    });
    this.wake();
  }

  #wait = (ms: number): Promise<void> =>
    new Promise((resolve) => this.#around.clock.after(ms, resolve));

  bytesSentOf = (id: string): number => this.#partly.get(id) ?? 0;

  /** Of the last two minutes. Null until there is enough to say something. */
  get bytesPerSecond(): number | null {
    const now = this.#around.clock.now();
    while (this.#sent[0] && this.#sent[0].at < now - 2 * MINUTE) this.#sent.shift();
    const seconds = (now - (this.#sent[0]?.at ?? now)) / 1000;
    const bytes = this.#sent.slice(1).reduce((sum, { bytes }) => sum + bytes, 0);
    return seconds > 5 && bytes > 0 ? bytes / seconds : null;
  }

  /** Starts whatever can be done now. Every change calls it again. */
  tick(): void {
    this.#cancelTick();
    if (!this.#active) return;
    const now = this.#around.clock.now();
    let next = Number.POSITIVE_INFINITY;
    // Needs no network, so it also goes on during a pause.
    if (this.#imagesFrom > now) next = this.#imagesFrom;
    else if (!this.#isMaking) next = this.#startMaking(now);
    next = Math.min(next, this.#checkNext(now), this.#sendNext(now));
    if (next < Number.POSITIVE_INFINITY) {
      const { clock } = this.#around;
      this.#cancelTick = clock.after(Math.max(0, next - clock.now()), () => this.tick());
    }
  }

  /** Returns when there will be more to do, if nothing changes before that. */
  #sendNext(now: number): number {
    if (this.#waitUntil > now) return this.#waitUntil;
    if (!this.#isAnnouncing) void this.#announceNext();
    let next = Number.POSITIVE_INFINITY;
    for (const file of this.#files) {
      const { photoId } = file;
      if (file.failure || this.#busy.has(file.id) || (photoId && !hasToSend(file))) continue;
      if (this.#paused[laneOf(file)] && (photoId || !isInLibrary(file))) continue;
      const from = this.#troubles.get(file.id)?.from ?? 0;
      if (from > now) next = Math.min(next, from);
      // The others are announced above.
      else if (photoId && this.#sending < FILES_AT_ONCE) void this.#send(file.id);
    }
    return next;
  }

  /** So that each change of a record starts with what the last one has written. */
  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#lastWrite.then(work);
    this.#lastWrite = done.catch(() => {});
    return done;
  }

  #tryUpdate(id: string, change: Partial<QueuedFile>): Promise<Result<null>> {
    return this.#inTurn(async () => {
      const file = this.#around.queue.files.get(id);
      return file ? this.#around.queue.tryChange({ put: [{ ...file, ...change }] }) : ok(null);
    });
  }

  /** So that the records of the Worker can be found with those of this device. */
  #ask<T>({ id }: Operation, path: string, init: RequestInit): Promise<Result<T>> {
    return this.#around.tryApi<T>(path, withOperation(id, init));
  }

  // -- Is it there already? --

  /** Like `#sendNext`. */
  #checkNext(now: number): number {
    if (this.#isChecking) return Number.POSITIVE_INFINITY;
    const files = this.#files
      .filter(({ checked, photoId, stored }) => !checked && !photoId && !stored)
      .slice(0, MAX_FILES_PER_CHECK);
    if (files.length === 0) return Number.POSITIVE_INFINITY;
    if (this.#checkFrom > now) return this.#checkFrom;
    void this.#check(files);
    return Number.POSITIVE_INFINITY;
  }

  async #check(files: readonly QueuedFile[]): Promise<void> {
    this.#isChecking = true;
    const attempt = this.#failedChecks + 1;
    const operation = this.#around.begin('upload-check', { files: files.length, attempt });
    try {
      const { signal } = this.#stop.own;
      const request: CheckFiles = {
        files: files.map(({ hash, name, capturedAt }) => ({ hash, name, capturedAt })),
      };
      const init = { ...json(request), signal };
      operation.step('request');
      const checked = await this.#ask<CheckedFiles>(operation, '/api/files/check', init);
      if (signal.aborted) return;
      if (!checked.ok) operation.fail(checked.error);
      if (!checked.ok && CLOUD_TROUBLE.has(checked.error.code)) {
        const wait = Math.min(LONGEST_WAIT, CHECK_PAUSE * 2 ** this.#failedChecks++);
        this.#checkFrom = this.#around.clock.now() + wait;
        return;
      }
      this.#failedChecks = 0;
      this.#checkFrom = this.#around.clock.now() + CHECK_PAUSE;
      // The announcement says the same later, so an odd answer is not a problem.
      if (!checked.ok) console.warn(checked.error);
      const noted = await this.#tryNote(files, checked.ok ? checked.value : null);
      report(noted);
      finish(operation, noted);
    } finally {
      operation.end('cancelled');
      this.#isChecking = false;
      this.#changed();
    }
  }

  #tryNote(files: readonly QueuedFile[], answer: CheckedFiles | null): Promise<Result<null>> {
    return this.#inTurn(() => {
      const put = files.flatMap(({ id }, index): QueuedFile[] => {
        const file = this.#around.queue.files.get(id);
        // It was announced in the meantime.
        if (!file || file.photoId || file.stored) return [];
        const joins = answer?.photos[index];
        if (!joins) return [{ ...file, checked: true }];
        const noted = { ...file, checked: true, joins };
        if (answer?.files[index] !== 'stored') return [noted];
        // Someone may delete it for good before the announcement gets there,
        // and then this is the last copy. It stays until then.
        return [{ ...noted, duplicate: true, uploadId: null, failure: null }];
      });
      return this.#around.queue.tryChange({ put });
    });
  }

  // -- 1. Images --

  /** Like `#sendNext`. */
  #startMaking(now: number): number {
    const files = this.#files.filter(
      (file) => file.needsImages && !this.#busy.has(file.id) && !this.#isHeld(file),
    );
    const from = ({ id }: QueuedFile) => this.#decoderFrom.get(id) ?? 0;
    const ready = files.filter((file) => from(file) <= now);
    const lane = ready[0] && laneOf(ready[0]);
    const file = ready.find((file) => file.kind !== 'raw' && laneOf(file) === lane) ?? ready[0];
    if (!file) return Math.min(...files.map(from));
    void this.#makeOne(file);
    return Number.POSITIVE_INFINITY;
  }

  /** Nobody may read it now, or it is on its way out. */
  #isHeld = (file: QueuedFile): boolean =>
    laneOf(file) === 'lightroom' && (this.#paused.lightroom || file.failure !== null);

  async #makeOne(file: QueuedFile): Promise<void> {
    this.#isMaking = true;
    this.#busy.add(file.id);
    this.#decoderFrom.delete(file.id);
    const made = await this.#tryMake(file);
    if (!made.ok) {
      console.warn(made.error);
      // The pictures did not fit, but the record may.
      const skipped = await this.#tryUpdate(file.id, { needsImages: false });
      if (!skipped.ok) await this.#wait(MINUTE);
    }
    await this.#dropCopy(file.id);
    this.#isMaking = false;
    this.#busy.delete(file.id);
    this.#changed();
  }

  /**
   * A try is counted before it starts, because the file may crash the page. But
   * someone may also close the page, or the phone may stop it once it is hidden.
   * Nothing can be saved for sure at that moment, except this.
   */
  async #whileNoticed<T>(id: string, work: () => Promise<T>): Promise<T> {
    const { storage } = this.#around;
    const stop = this.#around.watchLeaving((isLeaving) => {
      if (isLeaving) storage.setItem(LEFT, id);
      else storage.removeItem(LEFT);
    });
    try {
      return await work();
    } finally {
      stop();
      storage.removeItem(LEFT);
    }
  }

  async #tryMake(file: QueuedFile): Promise<Result<null>> {
    const hasJpeg = [...this.#around.queue.files.values()].some(
      ({ id, photo, color }) => photo === file.photo && id !== file.id && color !== null,
    );
    if (file.kind === 'raw' && hasJpeg) return this.#tryUpdate(file.id, { needsImages: false });
    if (file.imageTries >= MAX_IMAGE_TRIES) {
      return this.#tryUpdate(file.id, { needsImages: false });
    }
    const { hash, size, imageTries } = file;
    const attempt = imageTries + 1;
    const operation = this.#around.begin('images', { hash, bytes: size, attempt });
    const made = await this.#whileNoticed(file.id, async () => {
      const counted = await this.#tryUpdate(file.id, { imageTries: file.imageTries + 1 });
      if (!counted.ok) {
        operation.fail(counted.error);
        return null;
      }
      const copy = await this.#around.tryOpenCopy(file.id);
      if (!copy.ok) return copy;
      const made = await this.#around.tryMakeImages({ kind: file.kind, file: copy.value });
      // The disk may have gone in the middle, and then the error can be anything.
      if (made.ok || file.lightroom === undefined) return made;
      return (await tryRead(copy.value)) ?? made;
    });
    if (made) finish(operation, made);
    // Without the count, a file that crashes the page would do it forever.
    if (!made) return this.#tryUpdate(file.id, { needsImages: false });
    if (!made.ok) {
      const { code } = made.error;
      console.warn(made.error);
      if (code === 'PROGRAM_NOT_LOADED' || code === 'DECODER_NOT_LOADED') {
        this.cannotDraw = true;
        const from = this.#around.clock.now() + MINUTE;
        // The other formats do not need this decoder.
        if (code === 'DECODER_NOT_LOADED') this.#decoderFrom.set(file.id, from);
        else this.#imagesFrom = from;
        return this.#tryUpdate(file.id, { imageTries: file.imageTries });
      }
      // Something is wrong with the graphics or the worker, so another try may
      // work. There are not many of them, see above.
      if (code.startsWith('GPU_') || code === 'INTERNAL') {
        await this.#wait(IMAGE_PAUSE);
        return ok(null);
      }
      if (file.lightroom !== undefined && isUnusable(code)) {
        return this.#tryUpdate(file.id, { imageTries: file.imageTries, failure: code });
      }
      const canDraw = code === 'IMAGE_TOO_LARGE' || code.startsWith('DEVICE_');
      const photoId = this.#around.queue.files.get(file.id)?.photoId;
      return this.#tryUpdate(file.id, {
        ...{ needsImages: false, displayable: canDraw },
        // The library believes that it can be drawn, so it has to hear it again.
        ...(!canDraw && photoId && { photoId: null, acceptedInto: photoId }),
      });
    }
    this.cannotDraw = this.#decoderFrom.size > 0;
    const { thumbnail, preview, color, width, height } = made.value;
    const ratio = ratioOf(width, height);
    const imagesToSend: QueuedFile['imagesToSend'] = [];
    // The library only takes WebP, which not every browser can write, and a
    // thumbnail needs a shape.
    if (thumbnail.type === 'image/webp' && ratio !== null) imagesToSend.push('thumbnail');
    imagesToSend.push('preview');
    return this.#inTurn(async () => {
      const current = this.#around.queue.files.get(file.id);
      if (!current) return ok(null);
      const details = { ...current.details, width, height };
      return this.#around.queue.tryChange({
        put: [{ ...current, needsImages: false, ratio, color, details, imagesToSend }],
        images: [[file.id, { thumbnail, preview }]],
      });
    });
  }

  /** If the page is closed before this, the next start does it. */
  async #dropCopy(id: string): Promise<void> {
    const file = this.#around.queue.files.get(id);
    if (file && !needsCopy(file)) await this.#around.removeCopy(id);
  }

  // -- 2. The announcement --

  /** Or it is not worth waiting for that. */
  #isDrawn = (file: QueuedFile): boolean =>
    !file.needsImages || (this.cannotDraw && laneOf(file) === 'own');

  async #announceNext(): Promise<void> {
    const now = this.#around.clock.now();
    const files = nextAnnouncement(
      this.#files,
      // What is stored already sends nothing, and the answer says whether the
      // library needs its images.
      (file) =>
        (isInLibrary(file) || (!this.#paused[laneOf(file)] && this.#isDrawn(file))) &&
        !this.#busy.has(file.id) &&
        (this.#troubles.get(file.id)?.from ?? 0) <= now,
      this.#alone,
    );
    const [first] = files;
    if (!first) return;
    for (const { id } of files) this.#busy.add(id);
    this.#isAnnouncing = true;
    const attempt = (this.#troubles.get(first.id)?.attempts ?? 0) + 1;
    const operation = this.#around.begin('upload-add', { files: files.length, attempt });
    try {
      // The library may know those from Lightroom by the time that someone pauses,
      // and then their marks have to follow. So the answer is waited for.
      const { signal } = laneOf(first) === 'own' ? this.#stop.own : this.#end;
      const all = [...this.#around.queue.files.values()];
      const knownOf = knownPhotos(all);
      const acceptedOf = acceptedPhotos(all);
      const request: AddFiles = {
        importId: first.importId,
        files: files.map((file) => toNewFile(file, knownOf(file), acceptedOf(file) === null)),
      };
      operation.step('request');
      const init = { ...json(request), signal };
      const added = await this.#ask<AddedFiles>(operation, '/api/files', init);
      if (signal.aborted) return;
      if (!added.ok) operation.fail(added.error);
      if (added.ok) {
        this.#succeeded();
        operation.step('device');
        const written = await this.#tryAccept(files, added.value.files);
        finish(operation, written);
        if (!written.ok) for (const { id } of files) await this.#failed(id, written.error);
      } else if (files.length > 1 && !CLOUD_TROUBLE.has(added.error.code)) {
        // One of them is strange. The others must not wait for it.
        for (const { id } of files) this.#alone.add(id);
      } else {
        for (const { id } of files) await this.#failed(id, added.error);
      }
    } finally {
      operation.end('cancelled');
      this.#isAnnouncing = false;
      for (const { id } of files) this.#busy.delete(id);
      this.#changed();
    }
  }

  async #tryAccept(files: QueuedFile[], answers: AddedFile[]): Promise<Result<null>> {
    const byHash = new Map(answers.map((answer) => [answer.hash, answer]));
    const accept = (id: string): QueuedFile[] => {
      const file = this.#around.queue.files.get(id);
      const answer = file && byHash.get(file.hash);
      if (!answer || answer.erased) return [];
      const { photoId, stored } = answer;
      // This device may have sent it itself, and announces it again.
      const duplicate = stored && (file.duplicate || !file.stored);
      // Pictures from the JPEG of the camera are better than those from its RAW.
      const isBetter = file.kind === 'jpeg' && !stored;
      const isWanted = (kind: 'thumbnail' | 'preview') => isBetter || !answer[kind];
      const imagesToSend = file.imagesToSend.filter(isWanted);
      const needsImages = file.needsImages && (isWanted('thumbnail') || isWanted('preview'));
      const answered = { photoId, joins: null, checked: true, stored, duplicate };
      const { giveBack: _, acceptedInto: __, ...rest } = file;
      const trashed = answer.trashed ?? false;
      return [{ ...rest, ...answered, trashed, imagesToSend, needsImages }];
    };
    for (const { id, hash } of files) {
      const answer = byHash.get(hash);
      if (answer?.erased) report(await this.#forget(id, answer.photoId));
    }
    if (files.some(({ stored, displayable }) => stored && !displayable)) this.hasNews = true;
    const written = await this.#inTurn(() => {
      const put = files.flatMap(({ id }) => accept(id));
      // The photo looks like another file, also on this device.
      const isUnwanted = ({ id, imagesToSend }: QueuedFile) =>
        imagesToSend.length === 0 && this.#around.queue.images.has(id);
      return this.#around.queue.tryChange({
        put: [...put, ...this.#givenBackWith(files, put)],
        images: put.filter(isUnwanted).map(({ id }) => [id, null]),
      });
    });
    if (!written.ok) return written;
    for (const { id } of files) await this.#dropCopy(id);
    return ok(null);
  }

  /**
   * The other files of photos that have come back from the trash with these.
   * Once is enough: later, someone may have deleted the photo again.
   */
  #givenBackWith(sent: readonly QueuedFile[], accepted: readonly QueuedFile[]): QueuedFile[] {
    const all = [...this.#around.queue.files.values()];
    const knownOf = knownPhotos(all);
    const asked = new Set(sent.filter(({ giveBack }) => giveBack).map(({ id }) => id));
    const back = accepted.filter(({ id }) => asked.has(id));
    const groups = new Set(back.map(({ photo }) => photo));
    const ids = new Set(back.map(({ photoId }) => photoId));
    const done = new Set(accepted.map(({ id }) => id));
    return all.flatMap((file) => {
      const isSame = groups.has(file.photo) || ids.has(knownOf(file));
      if (!file.giveBack || !isSame || done.has(file.id)) return [];
      const { giveBack: _, ...rest } = file;
      return [rest];
    });
  }

  /** Someone has deleted its photo for good. Its other files here must not bring that back. */
  #forget(id: string, photoId: string): Promise<Result<null>> {
    return this.#inTurn(async () => {
      const { queue } = this.#around;
      const gone = filesGoneWith([...queue.files.values()], new Set([photoId]));
      const remove = [...new Set([id, ...gone.map(({ id }) => id)])];
      const removed = await queue.tryChange({ remove });
      if (removed.ok) for (const id of remove) await this.#around.removeCopy(id);
      return removed;
    });
  }

  // -- 3. The file --

  async #send(id: string): Promise<void> {
    this.#busy.add(id);
    this.#sending++;
    const file = this.#around.queue.files.get(id);
    const { signal } = this.#stop[file ? laneOf(file) : 'own'];
    const { hash, size, photoId } = file ?? {};
    const operation = this.#around.begin('upload', {
      ...(hash && { hash }),
      ...(size !== undefined && { bytes: size }),
      attempt: (this.#troubles.get(id)?.attempts ?? 0) + 1,
    });
    try {
      const sent = await this.#trySendAll(id, signal, operation).catch((thrown) =>
        failed(toAppError(thrown, 'upload')),
      );
      if (signal.aborted) return;
      finish(operation, sent);
      if (sent.ok) {
        this.#troubles.delete(id);
        this.#succeeded();
      } else if (sent.error.code === 'PHOTO_ERASED' && photoId) {
        report(await this.#forget(id, photoId));
      } else {
        await this.#failed(id, sent.error);
      }
    } finally {
      operation.end('cancelled');
      this.#busy.delete(id);
      this.#sending--;
      this.#changed();
    }
  }

  async #trySendAll(id: string, signal: AbortSignal, operation: Operation): Promise<Result<null>> {
    const thumbnail = await this.#trySendImage(id, 'thumbnail', signal, operation);
    if (signal.aborted) return thumbnail;
    const original = await this.#trySendOriginal(id, signal, operation);
    if (!original.ok || !thumbnail.ok) return original.ok ? thumbnail : original;
    return this.#trySendImage(id, 'preview', signal, operation);
  }

  /** From memory, so that a failed request can only mean the network. */
  async #tryReadImage(image: Blob) {
    try {
      const bytes = await image.arrayBuffer();
      return ok({ bytes, hash: await this.#around.digest(bytes) });
    } catch (thrown) {
      return failed(
        new AppError({ code: 'IMAGE_UNREADABLE', stage: 'upload', message: String(thrown) }),
      );
    }
  }

  async #trySendImage(
    id: string,
    kind: 'thumbnail' | 'preview',
    signal: AbortSignal,
    operation: Operation,
  ): Promise<Result<null>> {
    const file = this.#around.queue.files.get(id);
    if (!file?.imagesToSend.includes(kind)) return ok(null);
    operation.step(kind);
    const image = this.#around.queue.images.get(id)?.[kind];
    const read = image && (await this.#tryReadImage(image));
    if (read && !read.ok) console.warn(read.error);
    if (!image || !read?.ok) {
      // As long as the original is here, they can be made again.
      const needsImages = !file.stored && file.imageTries < MAX_IMAGE_TRIES;
      return this.#tryUpdate(id, { imagesToSend: [], needsImages });
    }
    const { bytes, hash } = read.value;
    const query = new URLSearchParams({ hash });
    if (kind === 'preview') query.set('file', file.hash);
    else {
      query.set('ratio', String(file.ratio));
      query.set('color', String(file.color));
    }
    const stored = await this.#ask(operation, `/api/photos/${file.photoId}/${kind}?${query}`, {
      method: 'PUT',
      headers: { 'content-type': image.type },
      body: bytes,
      signal,
    });
    if (!stored.ok && !IMAGE_REFUSED.has(stored.error.code)) return stored;
    if (!stored.ok) console.warn(stored.error);
    else if (file.stored) this.hasNews = true;
    const current = this.#around.queue.files.get(id);
    return this.#tryUpdate(id, {
      imagesToSend: current?.imagesToSend.filter((other) => other !== kind) ?? [],
    });
  }

  async #trySendOriginal(
    id: string,
    signal: AbortSignal,
    operation: Operation,
  ): Promise<Result<null>> {
    const file = this.#around.queue.files.get(id);
    if (!file || file.stored) return ok(null);
    operation.step('original');
    const copy = await this.#around.tryOpenCopy(id);
    if (copy.ok && file.lightroom !== undefined && isTouched(file, copy.value)) {
      const message = 'the file has changed';
      return failed(new AppError({ code: 'UPLOAD_CORRUPT', stage: 'upload', message }));
    }
    let uploaded: Result<null> = copy.ok
      ? file.size <= PART_SIZE
        ? await this.#trySendWhole(file, copy.value, signal, operation)
        : await this.#trySendParts(file, copy.value, signal, operation)
      : copy;
    let duplicate = false;
    if (!uploaded.ok && uploaded.error.code === 'DEVICE_FILE_MISSING') {
      // Another device may have sent the same content.
      const there = await this.#tryFind(file.hash, signal, operation);
      if (!there.ok) return there;
      duplicate = there.value;
      if (duplicate) uploaded = ok(null);
    }
    if (!uploaded.ok) {
      const { code } = uploaded.error;
      const change = afterRefusal(file, code);
      if (change.uploadId === null) this.#partly.delete(id);
      if (!signal.aborted && Object.keys(change).length) {
        report(await this.#tryUpdate(id, change));
      }
      return uploaded;
    }
    // Only now, and only after that the copy is removed.
    const written = await this.#tryUpdate(id, { stored: true, uploadId: null, duplicate });
    if (written.ok) await this.#dropCopy(id);
    this.#partly.delete(id);
    // Its images start with a clean slate.
    this.#troubles.delete(id);
    this.#succeeded();
    return written;
  }

  async #tryFind(
    hash: string,
    signal: AbortSignal,
    operation: Operation,
  ): Promise<Result<boolean>> {
    const request: CheckFiles = { files: [{ hash }] };
    const checked = await this.#ask<CheckedFiles>(operation, '/api/files/check', {
      ...json(request),
      signal,
    });
    return checked.ok ? ok(checked.value.files[0] === 'stored') : checked;
  }

  async #trySendWhole(
    { hash, size, photoId }: QueuedFile,
    copy: File,
    signal: AbortSignal,
    operation: Operation,
  ): Promise<Result<null>> {
    operation.touch(size);
    const sent = await this.#ask<Upload>(operation, `/api/files/${hash}?photo=${photoId}`, {
      method: 'PUT',
      body: copy,
      signal,
    });
    if (!sent.ok) return this.#tryExplain(sent.error, copy, signal);
    this.#count(size);
    return isStored(sent.value);
  }

  async #trySendParts(
    { id, hash, size, uploadId, photoId }: QueuedFile,
    copy: File,
    signal: AbortSignal,
    operation: Operation,
  ): Promise<Result<null>> {
    const upload = uploadId ?? crypto.randomUUID();
    if (!uploadId) {
      const written = await this.#tryUpdate(id, { uploadId: upload });
      if (!written.ok) return written;
    }
    const path = `/api/uploads/${upload}`;
    const state = await this.#ask<Upload>(operation, path, {
      ...json({ hash, ...(photoId && { photo: photoId }) } satisfies StartUpload),
      method: 'PUT',
      signal,
    });
    if (!state.ok) return state;
    if (state.value.state === 'stored') return ok(null);
    const there = new Set(state.value.parts);
    for (let number = 1; number <= partCount(size); number++) {
      const start = (number - 1) * PART_SIZE;
      const part = copy.slice(start, start + PART_SIZE);
      if (!there.has(number)) {
        operation.touch(part.size);
        const init = { method: 'PUT', body: part, signal };
        const sent = await this.#ask(operation, `${path}/parts/${number}`, init);
        if (!sent.ok) return this.#tryExplain(sent.error, copy, signal);
        this.#count(part.size);
        operation.touch();
        // The network works, only slowly or with gaps. What is wrong with the
        // whole file is counted in its record.
        this.#troubles.delete(id);
        this.#succeeded();
      }
      this.#partly.set(id, start + part.size);
      this.#onChange();
    }
    const done = await this.#ask<Upload>(operation, `${path}/complete`, {
      method: 'POST',
      signal,
    });
    return done.ok ? isStored(done.value) : done;
  }

  /** Browsers say the same when the network is gone and when they cannot read the file. */
  async #tryExplain(error: AppError, copy: File, signal: AbortSignal): Promise<Result<null>> {
    if (error.code !== 'OFFLINE' || signal.aborted) return failed(error);
    return (await tryRead(copy)) ?? failed(error);
  }

  // -- What went well or not --

  #count(bytes: number): void {
    this.#sent.push({ at: this.#around.clock.now(), bytes });
  }

  #changed(): void {
    this.#onChange();
    this.tick();
  }

  #succeeded(): void {
    this.#successes++;
    this.#strikes = 0;
    this.trouble = null;
  }

  async #failed(id: string, error: AppError): Promise<void> {
    const { code } = error;
    console.warn(error);
    const now = this.#around.clock.now();
    const trouble = this.#troubles.get(id) ?? { attempts: 0, from: 0, successes: this.#successes };
    trouble.attempts++;
    trouble.from = now + Math.min(MINUTE, 1000 * 2 ** (trouble.attempts - 1));
    this.#troubles.set(id, trouble);
    const file = this.#around.queue.files.get(id);
    // When only images are left, the cloud has just taken the original.
    const isCloud = file?.stored && file.photoId ? NO_ANSWER.has(code) : CLOUD_TROUBLE.has(code);
    if (isCloud) {
      this.#strikes++;
      // One device has no network, but the others at home have used up what
      // is free today. That takes hours, so ask less and less often.
      const longest = code === 'OFFLINE' || code === 'DATABASE_BUSY' ? MINUTE : LONGEST_WAIT;
      if (code === 'OFFLINE' || this.#strikes >= FILES_AT_ONCE) {
        this.trouble = code;
        this.#waitUntil = now + Math.min(longest, 1000 * 2 ** this.#strikes);
      }
      // Others still get through, so it must be this file.
      const othersWork = this.#successes > trouble.successes && (await this.#around.isOnline());
      if (!othersWork) return;
    }
    const isHopeless =
      code === 'DEVICE_FILE_MISSING' ||
      // Nobody keeps that file still. The mover looks at what it is now.
      (code === 'UPLOAD_CORRUPT' && file?.lightroom !== undefined) ||
      trouble.attempts >= MAX_ATTEMPTS ||
      (file?.refusals ?? 0) >= MAX_ATTEMPTS;
    if (isHopeless) {
      report(await this.#tryUpdate(id, { failure: code }));
    }
  }
}

/** Null when the file can still be read. */
async function tryRead(file: File): Promise<Result<never> | null> {
  try {
    await file.slice(-1).arrayBuffer();
    return null;
  } catch (thrown) {
    const message = String(thrown);
    return failed(new AppError({ code: 'DEVICE_FILE_MISSING', stage: 'upload', message }));
  }
}

/** Problems with the records only mean that something is done twice. */
function report(result: Result<unknown>): void {
  if (!result.ok) console.warn(result.error);
}

const isStored = ({ state }: Upload): Result<null> =>
  state === 'stored'
    ? ok(null)
    : failed(
        new AppError({ code: 'UPLOAD_INCOMPLETE', stage: 'upload', message: 'not stored yet' }),
      );

/** `belongsTo`: as far as this device knows. */
const toNewFile = (file: QueuedFile, belongsTo: string | null, orNew: boolean): NewFile => ({
  hash: file.hash,
  photoId: file.id,
  name: file.name,
  size: file.size,
  modifiedAt: file.modifiedAt,
  modifiedOffset: file.modifiedOffset,
  kind: file.kind,
  displayable: file.displayable,
  capturedAt: file.capturedAt,
  utcOffset: file.utcOffset,
  ratio: file.ratio,
  details: file.details,
  ...(file.giveBack && { giveBack: true }),
  ...(belongsTo !== null && { belongsTo, orNew }),
});
