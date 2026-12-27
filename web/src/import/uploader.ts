// Brings the files of the queue to the cloud. Only one tab does this. For each
// file, in this order:
//
// 1. Its thumbnail and preview, unless the JPEG of the same photo has them.
//    First, because the server wants to know whether the photo can be drawn.
// 2. `POST /api/files`, up to 100 at once.
// 3. The thumbnail, so that other devices see something, then the original,
//    then the preview. Three files at a time.
//
// Everything that is done is written down, so it goes on there after a reload.
// See shared/library.ts for what the Worker expects.
import { AppError, type ErrorCode, toAppError } from '../../../shared/errors.ts';
import {
  type AddedFile,
  type AddedFiles,
  type AddFiles,
  MAX_FILES_PER_REQUEST,
  type NewFile,
  PART_SIZE,
  partCount,
  type Upload,
} from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { json, tryApi, trySend } from '../cloud/api.ts';
import { removeCopy, tryOpenCopy } from './copies.ts';
import { tryMakeImages } from './image-maker.ts';
import { isFinished, queue, type QueuedFile } from './queue.ts';

const FILES_AT_ONCE = 3;
/** Then a file is left for later, and someone has to look at it. */
const MAX_ATTEMPTS = 4;
/** One crash can have another reason than the file. */
const MAX_IMAGE_TRIES = 2;
const IMAGE_PAUSE = 2000;
const MINUTE = 60_000;
const LONGEST_WAIT = 30 * MINUTE;

/** These say something about the cloud, not about one file. */
const CLOUD_TROUBLE = new Set<ErrorCode>([
  'OFFLINE',
  'CLOUD_UNAVAILABLE',
  'DATABASE_FAILED',
  'DATABASE_BUSY',
  'STORAGE_FAILED',
  'TOO_MANY_TRIES',
]);
/** The image would be refused again. The photo then has none, but it is safe. */
const IMAGE_REFUSED = new Set<ErrorCode>(['REQUEST_INVALID', 'REQUEST_TOO_LARGE', 'NOT_FOUND']);

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** What this tab knows about a file that has failed. */
interface Trouble {
  attempts: number;
  /** When it may be tried again. */
  from: number;
  /** How many other files had worked by then. */
  successes: number;
}

export class Uploader {
  /** Someone is logged in, and this tab is the one that uploads. */
  #active = false;
  #paused = false;
  #stop = new AbortController();
  readonly #busy = new Set<string>();
  #isMaking = false;
  /** Until then, no images are made. */
  #imagesFrom = 0;
  #isAnnouncing = false;
  readonly #troubles = new Map<string, Trouble>();
  /** Files whose request was refused together with others. */
  readonly #alone = new Set<string>();
  #successes = 0;
  /** Requests in a row that the cloud did not answer well. */
  #strikes = 0;
  #waitUntil = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Why everything waits. */
  trouble: ErrorCode | null = null;
  /** When parts have arrived, for the remaining time. */
  readonly #sent: { at: number; bytes: number }[] = [];
  /** Bytes of files that are only partly there. */
  readonly #partly = new Map<string, number>();
  readonly #onChange: () => void;

  constructor(onChange: () => void) {
    this.#onChange = onChange;
  }

  set({ active = this.#active, paused = this.#paused }: { active?: boolean; paused?: boolean }) {
    if (active === this.#active && paused === this.#paused) return;
    this.#active = active;
    this.#paused = paused;
    this.#sent.length = 0;
    if (!active || paused) {
      // Parts that have arrived stay. The others come again.
      this.#stop.abort();
      this.#stop = new AbortController();
    }
    this.wake();
  }

  /** Someone wants it now, or the network is back. */
  wake(): void {
    this.#waitUntil = 0;
    this.#imagesFrom = 0;
    this.#strikes = 0;
    this.trouble = null;
    for (const trouble of this.#troubles.values()) trouble.from = 0;
    this.tick();
  }

  /** Tries the files again that were given up. */
  async retry(): Promise<void> {
    this.#troubles.clear();
    const put = [...queue.files.values()]
      .filter(({ failure }) => failure)
      .map((file) => ({ ...file, failure: null }));
    if (put.length) report(await queue.tryChange({ put }));
    this.wake();
  }

  bytesSentOf = (id: string): number => this.#partly.get(id) ?? 0;

  /** Of the last two minutes. Null until there is enough to say something. */
  get bytesPerSecond(): number | null {
    const now = Date.now();
    while (this.#sent[0] && this.#sent[0].at < now - 2 * MINUTE) this.#sent.shift();
    const seconds = (now - (this.#sent[0]?.at ?? now)) / 1000;
    const bytes = this.#sent.slice(1).reduce((sum, { bytes }) => sum + bytes, 0);
    return seconds > 5 && bytes > 0 ? bytes / seconds : null;
  }

  /** Starts whatever can be done now. Every change calls it again. */
  tick(): void {
    clearTimeout(this.#timer);
    if (!this.#active) return;
    // Needs no network, so it also goes on during a pause.
    if (!this.#isMaking && this.#imagesFrom <= Date.now()) void this.#makeNext();
    const now = Date.now();
    if (this.#paused) return;
    if (this.#waitUntil > now) return this.#tickAt(this.#waitUntil);
    if (!this.#isAnnouncing) void this.#announceNext();
    let next = Number.POSITIVE_INFINITY;
    for (const file of queue.files.values()) {
      if (isFinished(file) || file.failure || this.#busy.has(file.id)) continue;
      const from = this.#troubles.get(file.id)?.from ?? 0;
      if (from > now) next = Math.min(next, from);
      // The others are announced above.
      else if (file.photoId && this.#busy.size < FILES_AT_ONCE) void this.#send(file.id);
    }
    if (next < Number.POSITIVE_INFINITY) this.#tickAt(next);
  }

  #tickAt(time: number): void {
    this.#timer = setTimeout(() => this.tick(), Math.max(0, time - Date.now()));
  }

  async #tryUpdate(id: string, change: Partial<QueuedFile>): Promise<Result<null>> {
    const file = queue.files.get(id);
    return file ? queue.tryChange({ put: [{ ...file, ...change }] }) : ok(null);
  }

  // -- 1. Images --

  async #makeNext(): Promise<void> {
    const files = [...queue.files.values()].filter(({ needsImages }) => needsImages);
    const file = files.find(({ kind }) => kind !== 'raw') ?? files[0];
    if (!file) return;
    this.#isMaking = true;
    const made = await this.#tryMake(file);
    if (!made.ok) {
      console.warn(made.error);
      // The pictures did not fit, but the record may.
      const skipped = await this.#tryUpdate(file.id, { needsImages: false });
      if (!skipped.ok) await new Promise((resolve) => setTimeout(resolve, MINUTE));
    }
    this.#isMaking = false;
    this.#changed();
  }

  async #tryMake(file: QueuedFile): Promise<Result<null>> {
    const hasJpeg = [...queue.files.values()].some(
      ({ id, photo, color }) => photo === file.photo && id !== file.id && color !== null,
    );
    if (file.kind === 'raw' && hasJpeg) return this.#tryUpdate(file.id, { needsImages: false });
    if (file.imageTries >= MAX_IMAGE_TRIES) {
      return this.#tryUpdate(file.id, { needsImages: false });
    }
    const counted = await this.#tryUpdate(file.id, { imageTries: file.imageTries + 1 });
    if (!counted.ok) {
      // Without the count, a file that crashes the page would do it forever.
      return this.#tryUpdate(file.id, { needsImages: false });
    }
    const copy = await tryOpenCopy(file.id);
    const made = copy.ok ? await tryMakeImages({ kind: file.kind, file: copy.value }) : copy;
    const current = queue.files.get(file.id);
    if (!current) return ok(null);
    if (!made.ok) {
      const { code } = made.error;
      console.warn(made.error);
      if (code === 'INTERNAL' && !navigator.onLine) {
        // The decoder or the engine could not be loaded.
        this.#imagesFrom = Number.POSITIVE_INFINITY;
        return this.#tryUpdate(file.id, { imageTries: file.imageTries });
      }
      // Something is wrong with the graphics or the worker, so another try may
      // work. There are not many of them, see above.
      if (code.startsWith('GPU_') || code === 'INTERNAL') {
        await new Promise((resolve) => setTimeout(resolve, IMAGE_PAUSE));
        return ok(null);
      }
      const canDraw = code === 'IMAGE_TOO_LARGE' || !copy.ok;
      return this.#tryUpdate(file.id, { needsImages: false, displayable: canDraw });
    }
    const { thumbnail, preview, ratio, color, width, height } = made.value;
    const imagesToSend: QueuedFile['imagesToSend'] = [];
    // The library only takes WebP, which not every browser can write.
    if (thumbnail.type === 'image/webp') imagesToSend.push('thumbnail');
    imagesToSend.push('preview');
    const details = { ...current.details, width, height };
    return queue.tryChange({
      put: [{ ...current, needsImages: false, ratio, color, details, imagesToSend }],
      images: [[file.id, { thumbnail, preview }]],
    });
  }

  // -- 2. The announcement --

  async #announceNext(): Promise<void> {
    const now = Date.now();
    const all = [...queue.files.values()].filter(
      ({ id, photoId, failure, needsImages }) =>
        !photoId && !failure && !needsImages && (this.#troubles.get(id)?.from ?? 0) <= now,
    );
    const [first] = all;
    if (!first) return;
    const files = this.#alone.has(first.id)
      ? [first]
      : all
          .filter(({ id, importId }) => importId === first.importId && !this.#alone.has(id))
          .slice(0, MAX_FILES_PER_REQUEST);
    this.#isAnnouncing = true;
    try {
      const { signal } = this.#stop;
      const request: AddFiles = { importId: first.importId, files: files.map(toNewFile) };
      const added = await tryApi<AddedFiles>('/api/files', { ...json(request), signal });
      if (signal.aborted) return;
      if (added.ok) {
        this.#succeeded();
        const written = await this.#tryAccept(added.value.files);
        if (!written.ok) for (const { id } of files) await this.#failed(id, written.error);
      } else if (files.length > 1 && !CLOUD_TROUBLE.has(added.error.code)) {
        // One of them is strange. The others must not wait for it.
        for (const { id } of files) this.#alone.add(id);
      } else {
        for (const { id } of files) await this.#failed(id, added.error);
      }
    } finally {
      this.#isAnnouncing = false;
      this.#changed();
    }
  }

  async #tryAccept(answers: AddedFile[]): Promise<Result<null>> {
    const byHash = new Map(answers.map((answer) => [answer.hash, answer]));
    const put = [...queue.files.values()].flatMap((file) => {
      const answer = byHash.get(file.hash);
      if (!answer || file.photoId) return [];
      const { photoId, stored } = answer;
      // Pictures from the JPEG of the camera are better than those from its RAW.
      const isBetter = file.kind === 'jpeg' && !stored;
      const imagesToSend = file.imagesToSend.filter((kind) => isBetter || !answer[kind]);
      return [{ ...file, photoId, stored, duplicate: stored, imagesToSend }];
    });
    const written = await queue.tryChange({ put });
    if (!written.ok) return written;
    for (const { id, stored } of put) if (stored) await removeCopy(id);
    return ok(null);
  }

  // -- 3. The file --

  async #send(id: string): Promise<void> {
    this.#busy.add(id);
    const { signal } = this.#stop;
    try {
      const sent = await this.#trySendAll(id, signal).catch((thrown) =>
        failed(toAppError(thrown, 'upload')),
      );
      if (signal.aborted) return;
      if (sent.ok) {
        this.#troubles.delete(id);
        this.#succeeded();
      } else {
        await this.#failed(id, sent.error);
      }
    } finally {
      this.#busy.delete(id);
      this.#changed();
    }
  }

  async #trySendAll(id: string, signal: AbortSignal): Promise<Result<null>> {
    for (const step of [
      () => this.#trySendImage(id, 'thumbnail', signal),
      () => this.#trySendOriginal(id, signal),
      () => this.#trySendImage(id, 'preview', signal),
    ]) {
      const done = await step();
      if (!done.ok) return done;
    }
    return ok(null);
  }

  async #trySendImage(
    id: string,
    kind: 'thumbnail' | 'preview',
    signal: AbortSignal,
  ): Promise<Result<null>> {
    const file = queue.files.get(id);
    if (!file?.imagesToSend.includes(kind)) return ok(null);
    const image = queue.images.get(id)?.[kind];
    if (image) {
      const hash = hex(await crypto.subtle.digest('SHA-256', await image.arrayBuffer()));
      const query = new URLSearchParams({ hash });
      if (kind === 'thumbnail') {
        query.set('ratio', String(file.ratio));
        query.set('color', String(file.color));
      }
      const stored = await tryApi(`/api/photos/${file.photoId}/${kind}?${query}`, {
        method: 'PUT',
        headers: { 'content-type': image.type },
        body: image,
        signal,
      });
      if (!stored.ok && !IMAGE_REFUSED.has(stored.error.code)) return stored;
      if (!stored.ok) console.warn(stored.error);
    }
    const current = queue.files.get(id);
    return this.#tryUpdate(id, {
      imagesToSend: current?.imagesToSend.filter((other) => other !== kind) ?? [],
    });
  }

  async #trySendOriginal(id: string, signal: AbortSignal): Promise<Result<null>> {
    const file = queue.files.get(id);
    if (!file || file.stored) return ok(null);
    const copy = await tryOpenCopy(id);
    if (!copy.ok) return copy;
    const uploaded =
      file.size <= PART_SIZE
        ? await this.#trySendWhole(file, copy.value, signal)
        : await this.#trySendParts(file, copy.value, signal);
    if (!uploaded.ok) {
      const { code } = uploaded.error;
      const isLost = code === 'UPLOAD_GONE' || code === 'UPLOAD_CORRUPT';
      if (isLost) this.#partly.delete(id);
      const change: Partial<QueuedFile> = {
        ...(isLost && { uploadId: null }),
        ...(code === 'FILE_UNKNOWN' && { photoId: null }),
      };
      if (Object.keys(change).length) report(await this.#tryUpdate(id, change));
      return uploaded;
    }
    // Only now. If the page is closed before the copy is gone, the next start removes it.
    const written = await this.#tryUpdate(id, { stored: true, uploadId: null });
    if (written.ok) await removeCopy(id);
    this.#partly.delete(id);
    return written;
  }

  async #trySendWhole(
    { hash, size }: QueuedFile,
    copy: File,
    signal: AbortSignal,
  ): Promise<Result<null>> {
    const sent = await tryApi<Upload>(`/api/files/${hash}`, { method: 'PUT', body: copy, signal });
    if (!sent.ok) return this.#tryExplain(sent.error, copy, signal);
    this.#count(size);
    return isStored(sent.value);
  }

  async #trySendParts(
    { id, hash, size, uploadId }: QueuedFile,
    copy: File,
    signal: AbortSignal,
  ): Promise<Result<null>> {
    const upload = uploadId ?? crypto.randomUUID();
    if (!uploadId) {
      const written = await this.#tryUpdate(id, { uploadId: upload });
      if (!written.ok) return written;
    }
    const path = `/api/uploads/${upload}`;
    const state = await tryApi<Upload>(path, { ...json({ hash }), method: 'PUT', signal });
    if (!state.ok) return state;
    if (state.value.state === 'stored') return ok(null);
    const there = new Set(state.value.parts);
    for (let number = 1; number <= partCount(size); number++) {
      const start = (number - 1) * PART_SIZE;
      const part = copy.slice(start, start + PART_SIZE);
      if (!there.has(number)) {
        const init = { method: 'PUT', body: part, signal };
        const sent = await tryApi(`${path}/parts/${number}`, init);
        if (!sent.ok) return this.#tryExplain(sent.error, copy, signal);
        this.#count(part.size);
        // The network works, only slowly or with gaps.
        this.#troubles.delete(id);
        this.#succeeded();
      }
      this.#partly.set(id, start + part.size);
      this.#onChange();
    }
    const done = await tryApi<Upload>(`${path}/complete`, { method: 'POST', signal });
    return done.ok ? isStored(done.value) : done;
  }

  /** Browsers say the same when the network is gone and when they cannot read the file. */
  async #tryExplain(error: AppError, copy: File, signal: AbortSignal): Promise<Result<null>> {
    if (error.code !== 'OFFLINE' || signal.aborted) return failed(error);
    try {
      await copy.slice(-1).arrayBuffer();
    } catch (thrown) {
      const message = String(thrown);
      return failed(new AppError({ code: 'DEVICE_FILE_MISSING', stage: 'upload', message }));
    }
    return failed(error);
  }

  // -- What went well or not --

  #count(bytes: number): void {
    this.#sent.push({ at: Date.now(), bytes });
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
    const now = Date.now();
    const trouble = this.#troubles.get(id) ?? { attempts: 0, from: 0, successes: this.#successes };
    trouble.attempts++;
    trouble.from = now + Math.min(MINUTE, 1000 * 2 ** (trouble.attempts - 1));
    this.#troubles.set(id, trouble);
    const isMissing = code === 'DEVICE_FILE_MISSING';
    if (CLOUD_TROUBLE.has(code)) {
      this.#strikes++;
      // One device has no network, but the others at home have used up what
      // is free today. That takes hours, so ask less and less often.
      const longest = code === 'OFFLINE' || code === 'DATABASE_BUSY' ? MINUTE : LONGEST_WAIT;
      if (code === 'OFFLINE' || this.#strikes >= FILES_AT_ONCE) {
        this.trouble = code;
        this.#waitUntil = now + Math.min(longest, 1000 * 2 ** this.#strikes);
      }
      // Others still get through, so it must be this file.
      const othersWork = this.#successes > trouble.successes && (await isOnline());
      if (!othersWork) return;
    }
    if (isMissing || trouble.attempts >= MAX_ATTEMPTS) {
      report(await this.#tryUpdate(id, { failure: code }));
    }
  }
}

const isOnline = async (): Promise<boolean> => (await trySend('/api/login')).ok;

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

const toNewFile = (file: QueuedFile): NewFile => ({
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
});
