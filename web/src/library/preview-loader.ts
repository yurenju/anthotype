// The large images of the open photo and of the ones next to it, and what else
// is only needed once a photo is open. Everything else is let go at once: a
// phone cannot keep many images of this size.
import type { Amounts } from '../../../shared/diagnostics.ts';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { type ListedPhoto, type Photo, previewPath } from '../../../shared/library.ts';
import type { Result } from '../../../shared/result.ts';
import type { Begin } from '../diagnostics/operation.ts';
import type { QueuedFile } from '../import/queue.ts';
import type { ImportStatus } from '../import/status.ts';
import type { Clock } from '../page.ts';
import { Store } from '../store.ts';
import { isStored, nameOf } from '../sync/look.ts';
import type { address } from './address.ts';
import { comingFile, fromImport, usualFile } from './file-pictures.ts';
import { mergeFiles, type ShownFile } from './files.ts';
import type { KnownPhotos } from './known-photos.ts';
import type { Library } from './library.ts';
import { newIdOf, type Queued, queuedFilesOf, queuedPreviewsOf } from './queued.ts';

export interface Opened {
  /** `done` without an image: there is none. */
  state: 'loading' | 'done' | 'failed' | 'gone';
  /** Loaded and decoded, so it can replace the thumbnail without a gap. */
  image: HTMLImageElement | null;
  error: AppError | null;
  /** From the cloud. Null while it has not answered or does not know the photo. */
  photo: Photo | null;
  /** Null until they are known. */
  files: ShownFile[] | null;
  /** What the import still has, by the hash of the file. */
  imported: ReadonlyMap<string, Blob>;
  /** Which of them the library shows, or is going to, see `comingFile`. */
  coming: string | null;
  /** Which preview `image` is: its name, or `fromImport` of its file. */
  source: string | null;
  /** No camera has said when it was taken, so its time is the one of the file. */
  hasFileTime: boolean;
}

/** Everything around it that a test replaces. The real one is in previews.ts. */
export interface PreviewSurroundings {
  library: Pick<Library, 'revisionOf'> & {
    readonly state: Pick<Library['state'], 'list' | 'trash' | 'local' | 'looks'>;
    readonly store: Pick<Library['store'], 'subscribe'>;
  };
  queue: Queued & { subscribe(listener: () => void): void };
  imports: Pick<Store<ImportStatus>, 'get' | 'subscribe'>;
  address: Pick<typeof address, 'get'>;
  switchPhoto(id: string): void;
  tryApi<T>(path: string, init?: RequestInit): Promise<Result<T>>;
  /** What the cloud has said about the photos that were edited on this device. */
  known: Pick<KnownPhotos, 'find' | 'note'>;
  /** Loaded and decoded, or null when that did not work. `onDownload`: only decoding is left. */
  loadImage(
    url: string,
    signal: AbortSignal,
    onDownload?: () => void,
  ): Promise<HTMLImageElement | null>;
  /** The network is back. */
  onOnline(work: () => void): void;
  /** For the diagnostic records. */
  begin: Begin;
  clock: Pick<Clock, 'now'>;
}

interface Entry extends Opened {
  id: string;
  /** The look of the photo that `image` belongs to, see `describeLook`. */
  look: string | null;
  /** `image` comes from the edit page, and the cloud may not have it. */
  isLook: boolean;
  /** `image` was made here, and shows the photo without any edits. */
  isReset: boolean;
  queued: QueuedFile[];
  /** How the library shows it. When that changes, there may be more to know. */
  seen: string;
  isLoading: boolean;
  /** Something has changed while it was loading. */
  isStale: boolean;
  controller: AbortController;
}

/** Someone who holds a key passes many photos. Nothing is asked for them. */
const QUICK_MS = 150;
/** Someone notices that. Quicker ones leave no record, because there are so many. */
export const SLOW_MS = 2000;

const notLoaded = (preview: string) =>
  new AppError({
    code: 'STORAGE_FAILED',
    stage: 'preview',
    message: `the preview ${preview} did not load`,
  });

/** Changes together with the image, and never without it. */
const describeLook = ({
  thumbnail,
  ratio,
  edited,
}: Pick<ListedPhoto, 'thumbnail' | 'ratio' | 'edited'>): string =>
  JSON.stringify([thumbnail, ratio && Math.round(ratio * 1000), edited]);

export class Previews {
  readonly store = new Store<{ opened: ReadonlyMap<string, Opened> }>({ opened: new Map() });
  readonly #entries = new Map<string, Entry>();
  #wanted: string[] = [];
  #lastWant = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  readonly #around: PreviewSurroundings;

  constructor(around: PreviewSurroundings) {
    this.#around = around;
    around.library.store.subscribe(() => this.#look());
    around.queue.subscribe(() => this.#look());
    around.onOnline(this.retry);
  }

  #describeRow(id: string): string {
    const { library } = this.#around;
    const { local } = library.state;
    // The marks say nothing about the image or the files.
    const { flag: _, stars: __, ...row } = this.#findRow(id) ?? {};
    return JSON.stringify([row, local.has(id), library.revisionOf(id)]);
  }

  /** What the list says. Null when it does not have the photo yet. */
  #findRow(id: string): ListedPhoto | null {
    const { list, trash } = this.#around.library.state;
    for (const photos of [list, trash]) {
      const index = photos?.indexOf(id) ?? -1;
      if (photos && index >= 0) return photos.at(index);
    }
    return null;
  }
  #lookOf(id: string): string | null {
    const row = this.#findRow(id);
    return row && describeLook(row);
  }

  /**
   * The thumbnail and the shape of the photo have changed already. The image
   * must not cover them, however long the next one takes.
   */
  #isOutdated({ id, image, source, look, isReset }: Entry): boolean {
    const row = this.#findRow(id);
    if (!image || !look || !row || look === describeLook(row)) return false;
    // These show the photo as it is without any edits.
    return row.edited || !(isReset || source?.startsWith(fromImport('')));
  }

  /**
   * What waits on this device is read after the first thumbnails. Resolves to why
   * nobody can know it, or to null.
   */
  whenQueueIsKnown = (): Promise<ErrorCode | null> => {
    const { imports } = this.#around;
    return new Promise((resolve) => {
      let stop = () => {};
      const look = () => {
        const { uploading, problem } = imports.get();
        if (!uploading && !problem) return false;
        stop();
        resolve(uploading ? null : problem);
        return true;
      };
      if (!look()) stop = imports.subscribe(look);
    });
  };

  /** The open photo first, then the ones next to it. All others are let go. */
  want(ids: string[]): void {
    for (const [id, entry] of this.#entries) {
      if (ids.includes(id)) continue;
      this.#entries.delete(id);
      entry.controller.abort();
    }
    const now = performance.now();
    const isSame = ids[0] === this.#wanted[0];
    const isQuick = now - this.#lastWant < QUICK_MS;
    this.#wanted = ids;
    if (!isSame) {
      this.#lastWant = now;
      clearTimeout(this.#timer);
      this.#timer = setTimeout(this.#advance, isQuick ? QUICK_MS : 0);
    } else {
      this.#advance();
    }
    this.#publish();
  }

  /** What failed, or was not there yet. */
  retry = (): void => {
    for (const entry of this.#entries.values()) {
      if (entry.state === 'failed' || !entry.image) void this.#load(entry);
    }
  };

  /** The open photo does not share the network with the others. */
  readonly #advance = (): void => {
    for (const id of this.#wanted) {
      let entry = this.#entries.get(id);
      if (!entry) {
        entry = {
          ...{ id, state: 'loading', image: null, error: null, photo: null, files: null },
          imported: new Map(),
          hasFileTime: false,
          ...{
            coming: null,
            source: null,
            look: null,
            isLook: false,
            isReset: false,
            queued: [],
            seen: '',
            isLoading: false,
            isStale: false,
          },
          controller: new AbortController(),
        };
        this.#entries.set(id, entry);
        void this.#load(entry);
      }
      if (id === this.#wanted[0] && entry.isLoading) return;
    }
  };

  async #load(entry: Entry): Promise<void> {
    if (entry.isLoading) {
      entry.isStale = true;
      return;
    }
    const { signal } = entry.controller;
    entry.isLoading = true;
    entry.state = 'loading';
    entry.error = null;
    if (this.#isOutdated(entry)) this.#dropImage(entry);
    this.#publish();
    do {
      entry.isStale = false;
      // Before anyone sees it.
      if (this.#isOutdated(entry)) this.#dropImage(entry);
      // The last time may have ended with something else.
      entry.state = 'loading';
      entry.seen = this.#describeRow(entry.id);
      entry.error = null;
      entry.state = await this.#loadOnce(entry, signal);
      if (signal.aborted) return;
    } while (entry.isStale);
    entry.isLoading = false;
    this.#publish();
    this.#advance();
  }

  async #loadOnce(entry: Entry, signal: AbortSignal): Promise<Opened['state']> {
    const { id } = entry;
    entry.queued = queuedFilesOf(this.#around.queue, id);
    // Someone has just edited it here, and comes back from that.
    const look = this.#around.library.state.looks.get(id);
    if (look && entry.source !== nameOf(look.preview)) {
      const name = nameOf(look.preview);
      if (isStored(look)) await this.#showStored(entry, name, signal);
      else await this.#showBlob(entry, look.preview.blob, name, signal, look.isOriginal);
      if (signal.aborted) return 'done';
    }
    // The edits may be gone again, and then only the file has the photo.
    const isKnown = entry.image && (!entry.isLook || entry.isReset);
    entry.isLook = Boolean(look);
    entry.coming = this.#comingOf(entry);
    if (!look && !(isKnown && entry.isReset)) await this.#showComing(entry, signal);
    if (signal.aborted) return 'done';
    // Nobody else knows it yet.
    const isUnknown = ({ photoId, joins }: QueuedFile) => !photoId && !joins;
    if (entry.queued.length && entry.queued.every(isUnknown)) return 'done';

    for (let isSecond = false; ; isSecond = true) {
      // This also brings back the login. An image cannot say that it needs one.
      const photo = await this.#around.tryApi<Photo>(`/api/photos/${id}`, { signal });
      if (signal.aborted) return 'done';
      if (!photo.ok) {
        if (photo.error.code === 'NOT_FOUND') return this.#searchDevice(entry, signal);
        await this.#remember(entry, signal);
        entry.error = photo.error;
        return 'failed';
      }
      entry.photo = photo.value;
      this.#around.known.note(photo.value);
      const before = this.#lookOf(id);
      const { preview, edits, files } = photo.value;
      entry.coming = this.#comingOf(entry);
      if (!look) await this.#showComing(entry, signal);
      if (signal.aborted) return 'done';
      const { coming } = entry;
      const usual = usualFile({
        files: mergeFiles(files, entry.queued),
        ...{ photo: photo.value, coming },
      });
      // The one of this device shows the same, unless someone has edited the photo.
      const isSame = usual !== null && entry.source === fromImport(usual) && !edits?.isShown;
      const isCurrent = entry.image && (look || isSame || entry.source === preview);
      // The list has the new thumbnail already, which may have another shape.
      if (!isCurrent && !(entry.isReset && !edits?.isShown)) this.#dropImage(entry);
      this.#publish();
      if (!preview || isCurrent) return 'done';
      const image = await this.#download(photo.value, preview, isSecond ? 2 : 1, signal);
      // Someone may have edited or reset it in the meantime.
      if (signal.aborted || (entry.isStale && this.#lookOf(id) !== before)) return 'done';
      if (image) {
        const { thumbnail, ratio } = photo.value;
        const look = describeLook({ thumbnail, ratio, edited: edits?.isShown ?? false });
        Object.assign(entry, { image, source: preview, look, isReset: false });
        return 'done';
      }
      if (isSecond) {
        entry.error = notLoaded(preview);
        return 'failed';
      }
    }
  }

  /** The picture of the import, unless the cloud has said that the library shows another one. */
  async #showComing(entry: Entry, signal: AbortSignal): Promise<void> {
    const { photo, coming, queued, source } = entry;
    const blob = coming && queuedPreviewsOf(this.#around.queue, queued).get(coming);
    if (!blob || photo?.edits?.isShown || source === fromImport(coming)) return;
    await this.#showBlob(entry, blob, fromImport(coming), signal);
  }
  readonly #comingOf = ({ queued, photo }: Entry): string | null =>
    comingFile(this.#around.queue, queued, photo);

  #dropImage(entry: Entry): void {
    Object.assign(entry, { image: null, source: null, look: null, isReset: false });
  }

  /** From the cloud, or from what the browser still has of it. Null when that did not work. */
  async #download(
    { id, files, edits }: Photo,
    preview: string,
    attempt: number,
    signal: AbortSignal,
  ): Promise<HTMLImageElement | null> {
    const { begin, clock } = this.#around;
    const hash = edits?.file ?? files[0]?.hash;
    const operation = begin('preview', { ...(hash && { hash }), attempt, slowMs: SLOW_MS });
    operation.step('download');
    const startedAt = clock.now();
    const amounts: Amounts = {};
    const image = await this.#around.loadImage(previewPath(id, preview), signal, () => {
      amounts.downloadMs = clock.now() - startedAt;
      operation.step('decode');
    });
    const { downloadMs } = amounts;
    if (downloadMs !== undefined) amounts.decodeMs = clock.now() - startedAt - downloadMs;
    if (signal.aborted) operation.end('cancelled', amounts);
    else if (image) operation.end('done', amounts);
    else operation.fail(notLoaded(preview), amounts);
    return image;
  }

  /** Without the cloud, an edited photo can still be edited here, if its original is. */
  async #remember(entry: Entry, signal: AbortSignal): Promise<void> {
    if (entry.photo) return;
    const photo = await this.#around.known.find(entry.id);
    if (signal.aborted || !photo) return;
    entry.photo = photo;
    this.#publish();
    if (entry.image || !photo.preview) return;
    // The browser may still have it.
    const image = await this.#around.loadImage(previewPath(entry.id, photo.preview), signal);
    if (!signal.aborted && image) {
      const look = this.#lookOf(entry.id);
      Object.assign(entry, { image, source: photo.preview, look });
    }
  }

  /** Another file of the photo, whose edits are in the cloud already. */
  async #showStored(entry: Entry, preview: string, signal: AbortSignal): Promise<void> {
    const look = this.#lookOf(entry.id);
    this.#dropImage(entry);
    this.#publish();
    // The browser may still have it.
    const image = await this.#around.loadImage(previewPath(entry.id, preview), signal);
    if (signal.aborted || !image) return;
    Object.assign(entry, { image, source: preview, look });
    this.#publish();
  }

  async #showBlob(
    entry: Entry,
    blob: Blob,
    source: string,
    signal: AbortSignal,
    isReset = false,
  ): Promise<void> {
    const look = this.#lookOf(entry.id);
    this.#dropImage(entry);
    this.#publish();
    const url = URL.createObjectURL(blob);
    const image = await this.#around.loadImage(url, signal);
    URL.revokeObjectURL(url);
    if (signal.aborted || !image) return;
    Object.assign(entry, { image, source, look, isReset });
    this.#publish();
  }

  /** The cloud does not know it. After a reload, this device may only find it now. */
  async #searchDevice(entry: Entry, signal: AbortSignal): Promise<Opened['state']> {
    const wasKnown = entry.queued.length > 0;
    const problem = await this.whenQueueIsKnown();
    if (signal.aborted) return 'done';
    if (this.#rename(entry)) return 'done';
    if (
      this.#around.library.state.local.has(entry.id) ||
      queuedFilesOf(this.#around.queue, entry.id).length
    ) {
      if (!wasKnown && queuedFilesOf(this.#around.queue, entry.id).length) entry.isStale = true;
      return 'done';
    }
    if (problem) {
      // It may be here all the same.
      entry.error = new AppError({ code: problem, stage: 'preview', message: 'no queue' });
      return 'failed';
    }
    entry.photo = null;
    return 'gone';
  }

  /** Something in the library or in the queue has changed. */
  #look(): void {
    if (!this.#entries.size) return;
    let hasNews = false;
    for (const entry of this.#entries.values()) {
      if (this.#rename(entry)) return;
      const queued = queuedFilesOf(this.#around.queue, entry.id);
      const isSame =
        queued.length === entry.queued.length &&
        queued.every((file, i) => file === entry.queued[i]);
      if (!isSame) {
        entry.queued = queued;
        hasNews = true;
      }
      const isOther = this.#comingOf(entry) !== entry.coming;
      if (isOther || this.#describeRow(entry.id) !== entry.seen) void this.#load(entry);
    }
    if (hasNews) this.#publish();
  }

  /** As soon as the library calls it something else, so does the address. */
  #rename(entry: Entry): boolean {
    const { id } = entry;
    if (this.#findRow(id)) return false;
    const next = newIdOf(this.#around.queue, id);
    if (!next || !this.#findRow(next)) return false;
    this.#entries.delete(id);
    this.#entries.get(next)?.controller.abort();
    entry.id = next;
    this.#entries.set(next, entry);
    this.#wanted = this.#wanted.map((wanted) => (wanted === id ? next : wanted));
    void this.#load(entry);
    this.#publish();
    if (this.#around.address.get().photo === id) this.#around.switchPhoto(next);
    return true;
  }

  #publish(): void {
    const opened = [...this.#entries.values()].map(({ queued, ...entry }): [string, Opened] => {
      const { id, state, image, error, photo, coming, source } = entry;
      const files = photo || queued.length ? mergeFiles(photo?.files ?? [], queued) : null;
      const hasFileTime = photo
        ? !photo.takenByCamera
        : queued.length > 0 && queued.every(({ capturedAt }) => capturedAt === null);
      const imported = queuedPreviewsOf(this.#around.queue, queued);
      const seen = { state, image, error, photo, files, imported, coming, source };
      return [id, { ...seen, hasFileTime }];
    });
    this.store.set({ opened: new Map(opened) });
  }
}
