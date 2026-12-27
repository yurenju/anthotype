// Everything about imports that outlives a screen. It starts with the page,
// because files from the last visit may still wait here.
//
// Every tab shows what waits. The one that holds the lock also uploads, until
// it is closed, and then the next one goes on.
import type { ErrorCode } from '../../../shared/errors.ts';
import {
  type CheckedFiles,
  type CheckFiles,
  type FileState,
  MAX_FILES_PER_CHECK,
} from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { cloud, json, tryApi } from '../cloud/api.ts';
import { library, type LocalPhoto } from '../library/library.ts';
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
import { Copier } from './copier.ts';
import { prepareImages } from './image-maker.ts';
import { queue, type QueuedFile, removeLeftovers } from './queue.ts';
import { isFinished, photoIds, sortDuplicates } from './rules.ts';
import type { ScanReply } from './scan.worker.ts';
import { measureSpace } from './space.ts';
import { announce, imports } from './status.ts';
import { Uploader } from './uploader.ts';

/** Another tab, or the last visit. */
const PAUSED = 'uploads-paused';
const RETRY = 'retry';
/** Thumbnails, previews and what the browser itself needs, for each photo. */
const EXTRA_PER_PHOTO = 2_000_000;
/** Nobody likes a disk without any room. */
const SPARE = 100_000_000;
/** The list of the library is asked for at most this often. */
const REFRESH_MS = 2000;
const REFRESH_AGAIN_MS = 30_000;
/** Not that all photos are, because others may wait on another device. */
const UPLOADED = '等著上傳的照片都備份好了';
/** Thousands of files take a few milliseconds each time. */
const SHOW_MS = 100;

const isPhone = matchMedia('(pointer: coarse)');

export interface Choice {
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

class Importer {
  readonly #uploader = new Uploader(() => this.#update());
  readonly #copier = new Copier((isComplete) => this.#copied(isComplete));
  readonly #commands = new BroadcastChannel('anthotype-upload-commands');
  #starting: Promise<ErrorCode | null> | null = null;
  #isReady = false;
  #isLeader = false;
  #isScheduled = false;
  /** Files that the list of the library shows as safe by now. */
  readonly #settled = new Set<string>();
  #refreshTimer: ReturnType<typeof setTimeout> | undefined;
  #scan: Worker | null = null;
  /** The browser goes back a moment later. Going back again would leave the page. */
  #closing: PromiseWithResolvers<void> | null = null;
  #chosenFiles: readonly ChosenFile[] = [];
  #measuring: AbortController | null = null;
  #wakeLock: WakeLockSentinel | null = null;
  #isAskingForLock = false;
  #wasBusy = false;

  /** Call it as often as you like. Resolves to why nothing can be imported. */
  start = (): Promise<ErrorCode | null> => {
    this.#starting ??= this.#start().then((problem) => {
      // Someone may have opened a private window, or the disk had no room.
      if (problem) this.#starting = null;
      imports.set({ problem });
      return problem;
    });
    return this.#starting;
  };

  async #start(): Promise<ErrorCode | null> {
    const adopted = this.#copier.adopt();
    const read = await queue.tryRead();
    await adopted;
    if (!read.ok) {
      console.warn(read.error);
      return read.error.code;
    }
    this.#isReady = true;
    this.#readPaused();
    for (const file of queue.files.values()) {
      if (file.stored) this.#settled.add(file.id);
    }
    queue.subscribe(() => this.#update());
    cloud.subscribe(() => this.#update());
    library.store.subscribe(() => this.#update());
    addEventListener('storage', ({ key }) => {
      if (key === PAUSED) this.#readPaused();
    });
    addEventListener('online', () => this.#uploader.wake());
    addEventListener('offline', () => this.#update());
    // Someone may have made room in the meantime.
    addEventListener('focus', () => {
      if (choice.get().value) void this.#measure();
      // Another tab may have been closed.
      void this.#copier.adopt();
    });
    this.#commands.addEventListener('message', ({ data }) => {
      if (data === RETRY && this.#isLeader) void this.#uploader.retry();
    });
    document.addEventListener('visibilitychange', () => {
      // The phone takes the lock away with the page.
      if (document.visibilityState === 'visible') this.#update();
    });
    this.#update();
    // Never returns, so the lock stays until the tab is closed.
    void navigator.locks.request('anthotype-uploading', async () => {
      await removeLeftovers();
      await this.#cleanRecords();
      await this.#uploader.start();
      this.#isLeader = true;
      this.#update();
      return new Promise(() => {});
    });
    return null;
  }

  /** Records of finished files only count them, and that is over. */
  async #cleanRecords(): Promise<void> {
    const files = [...queue.files.values()];
    // As long as one file of a photo needs its images, the others tell whether
    // the photo has some already.
    const open = new Set(files.filter((file) => !isFinished(file)).map(({ photo }) => photo));
    const remove = files
      .filter(({ id, photo }) => this.#settled.has(id) && !open.has(photo))
      .map(({ id }) => id);
    for (const id of remove) this.#settled.delete(id);
    if (!remove.length) return;
    const result = await queue.tryChange({ remove });
    if (!result.ok) console.warn(result.error);
  }

  // -- Choosing --

  /** Shows what is new among these files while it still looks at them. */
  async choose(files: readonly File[]): Promise<void> {
    const chosen = sortFiles(files);
    if (chosen.files.length === 0 && chosen.videos === 0 && chosen.others.size === 0) {
      announce('裡面沒有照片');
      return;
    }
    // The rest of the page may still be loading.
    const problem = await this.start();
    // Or what closes now would take these files along.
    await this.#closing?.promise;
    this.#scan?.terminate();
    const state: Choice = {
      photos: [],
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
      history.pushState({ ...history.state, importing: true }, '');
      addEventListener('popstate', this.#cancelled);
    }
    this.#chosenFiles = chosen.files;
    void this.#measure();
    // Without a network later, it would be too late to load it.
    this.#copier.prepare();
    prepareImages();
    if (chosen.files.length) this.#look(chosen);
  }

  readonly #cancelled = (): void => {
    removeEventListener('popstate', this.#cancelled);
    this.#scan?.terminate();
    this.#scan = null;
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
    history.back();
  };

  #change(change: Partial<Choice>): void {
    const { value } = choice.get();
    if (value) choice.set({ value: { ...value, ...change } });
  }

  async #measure(): Promise<void> {
    this.#measuring?.abort();
    const { signal } = (this.#measuring = new AbortController());
    const bytes = this.#chosenFiles.reduce((sum, { file }) => sum + file.size, 0);
    const most = bytes + this.#chosenFiles.length * EXTRA_PER_PHOTO + SPARE;
    // Files that are still waiting to be copied come first.
    const room = await measureSpace(most + this.#copier.bytesLeft, signal);
    if (signal.aborted) return;
    const freeBytes = room === null ? null : Math.max(0, room - this.#copier.bytesLeft);
    this.#change({ freeBytes, isMeasuring: false });
  }

  #look({ files }: Chosen): void {
    const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
    this.#scan = worker;
    const isCurrent = () => this.#scan === worker;
    const looked: ChosenFile[] = [];
    let unchecked: ChosenFile[] = [];
    let isAsking = false;
    const ask = async (): Promise<void> => {
      isAsking = true;
      while (unchecked.length > 0 && isCurrent()) {
        const batch = unchecked.slice(0, MAX_FILES_PER_CHECK);
        unchecked = unchecked.slice(MAX_FILES_PER_CHECK);
        const states = await this.#tryCheck(batch);
        if (!isCurrent()) return;
        if (states.ok) {
          for (const [index, state] of states.value.entries()) {
            const file = batch[index];
            // `waiting` is on another device, which may be gone.
            if (file) file.known = state === 'stored';
          }
          this.#copier.forget(batch.filter(({ known }) => known));
        } else {
          this.#change({ checkFailed: states.error.code });
        }
        looked.push(...batch);
        this.#change({ photos: groupFiles(looked), filesDone: looked.length });
      }
      isAsking = false;
    };
    worker.addEventListener('message', ({ data }: MessageEvent<ScanReply>) => {
      for (const { index, metadata } of data) {
        const file = files[index];
        if (!file) continue;
        file.metadata = metadata;
        unchecked.push(file);
      }
      if (!isAsking) void ask();
    });
    worker.addEventListener('error', (event) => {
      const error = workerError(event, 'scan');
      console.warn(error);
      // Without it, all photos would lose the time when they were taken.
      if (error.code === 'PROGRAM_NOT_LOADED') this.#change({ problem: error.code });
      // The names and sizes are known, and the hash decides anyway.
      unchecked.push(...files.filter(({ metadata }) => !metadata));
      if (!isAsking) void ask();
    });
    worker.postMessage(files.map(({ file }) => file));
  }

  async #tryCheck(files: readonly ChosenFile[]): Promise<Result<FileState[]>> {
    // It cannot recognize files without a capture time.
    const asked = files.filter(({ metadata }) => metadata?.capturedAt != null);
    if (choice.get().value?.checkFailed || asked.length === 0) return ok(files.map(() => 'new'));
    const request: CheckFiles = {
      files: asked.map(({ name, file, metadata }) => ({
        name,
        size: file.size,
        capturedAt: metadata?.capturedAt ?? null,
      })),
    };
    const checked = await tryApi<CheckedFiles>('/api/files/check', json(request));
    if (!checked.ok) return checked;
    const states = new Map(asked.map((file, index) => [file, checked.value.files[index] ?? 'new']));
    return ok(files.map((file) => states.get(file) ?? 'new'));
  }

  // -- Copying --

  import(photos: readonly ChosenPhoto[]): void {
    if (this.#closing) return;
    this.cancel();
    if (photos.length === 0) return;
    // Makes it less likely that the browser removes the files when the disk is
    // full. It decides without asking, and an import goes on either way.
    void navigator.storage.persist().catch(() => {});
    announce('正在匯入，可以繼續看照片');
    // What has finished before does not belong to this import.
    if (!this.#copier.isRunning) void this.#cleanRecords();
    this.#copier.add(photos);
  }

  retryCopying = (): void => this.#copier.retry();
  dismissMissed = (): void => this.#copier.dismiss();

  #copied(isComplete: boolean): void {
    // At once, or for a moment it would look as if all were in the cloud.
    this.#show();
    if (!isComplete) announce(`有 ${imports.get().missed.length} 個檔案沒有匯入`);
    else announce(isPhone.matches ? this.#describeNext() : '可以拔掉記憶卡了');
  }

  /** What happens to the files that are on the phone now. */
  #describeNext(): string {
    const { uploading, paused } = imports.get();
    const { state, expired } = cloud.get();
    if (!uploading?.busy) return UPLOADED;
    if (paused) return '已經存好，上傳暫停中';
    if (uploading.trouble === 'OFFLINE') return '已經存好，連上網路後會上傳';
    if (state !== 'logged-in' || expired) return '已經存好，登入後會上傳';
    return uploading.trouble ? '已經存好，之後會自動上傳' : '已經存好，開始上傳';
  }

  // -- Uploading --

  #readPaused(): void {
    imports.set({ paused: localStorage.getItem(PAUSED) !== null });
    this.#update();
  }

  pause = (): void => {
    localStorage.setItem(PAUSED, '1');
    this.#readPaused();
  };
  resume = (): void => {
    localStorage.removeItem(PAUSED);
    this.#readPaused();
  };
  retry = (): void => {
    if (this.#isLeader) void this.#uploader.retry();
    else this.#commands.postMessage(RETRY);
  };

  /** Many things change at once, and this looks at all of them. */
  #update(): void {
    if (this.#isScheduled || !this.#isReady) return;
    this.#isScheduled = true;
    setTimeout(() => {
      this.#isScheduled = false;
      this.#show();
    }, SHOW_MS);
  }

  #show(): void {
    const { state } = cloud.get();
    const isLoggedIn = state === 'logged-in';
    // After a logout, nobody may see the photos. They stay on the device. But
    // when the login has only expired, the list is still there, see `LoginGate`.
    const mayShow =
      isLoggedIn || (library.state.list !== null && (state === null || state === 'login'));
    this.#uploader.set({
      active: isLoggedIn && this.#isLeader,
      paused: imports.get().paused,
    });
    this.#uploader.tick();

    const files = [...queue.files.values()];
    this.#showPhotos(mayShow ? files : []);
    this.#showStatus(files);
  }

  #photos: LocalPhoto[] = [];
  #showPhotos(files: readonly QueuedFile[]): void {
    const photos = new Map<string, LocalPhoto>();
    const idOf = photoIds(files);
    // Once the original is safe, the list of the library is right, even when
    // the images are still missing.
    const isShown = ({ id, stored }: QueuedFile) => !stored || !this.#settled.has(id);
    // The first file with a picture decides how it looks.
    const hasPicture = ({ id }: QueuedFile) => (queue.images.has(id) ? 0 : 1);
    for (const file of files.toSorted((a, b) => hasPicture(a) - hasPicture(b))) {
      if (!isShown(file)) continue;
      const id = idOf(file);
      const known = photos.get(id);
      if (known) {
        if (hasFailed(file)) known.state = 'failed';
        known.displayable ||= file.displayable;
        continue;
      }
      const { modifiedAt, modifiedOffset, ratio, color, name, displayable } = file;
      photos.set(id, {
        id,
        takenAt: file.capturedAt ?? modifiedAt + modifiedOffset * 60_000,
        ...{ ratio, color, name, displayable },
        thumbnail: queue.images.get(file.id)?.thumbnail ?? null,
        state: hasFailed(file) ? 'failed' : 'waiting',
      });
    }
    if (files.some((file) => file.stored && isShown(file))) this.#refreshSoon(REFRESH_MS);
    // One that is running may have started before the news. It looks here again.
    if (this.#uploader.hasNews && !this.#refreshTimer) {
      this.#uploader.hasNews = false;
      this.#refreshSoon(REFRESH_MS);
    }
    const next = [...photos.values()];
    const isSame =
      next.length === this.#photos.length &&
      next.every((photo, index) => isEqual(photo, this.#photos[index]));
    if (isSame) return;
    this.#photos = next;
    library.setLocal(next);
  }

  /** Until the list says that a photo is safe, the page keeps its own version. */
  #refreshSoon(ms: number): void {
    if (this.#refreshTimer) return;
    this.#refreshTimer = setTimeout(async () => {
      const safe = [...queue.files.values()].filter(({ stored }) => stored).map(({ id }) => id);
      // The one that is running may have started too early.
      if (library.isRefreshing) await library.refresh();
      await library.refresh();
      this.#refreshTimer = undefined;
      if (library.state.error || cloud.get().state !== 'logged-in') {
        return this.#refreshSoon(REFRESH_AGAIN_MS);
      }
      for (const id of safe) this.#settled.add(id);
      if (this.#isLeader) {
        const images = [...queue.files.values()]
          .filter((file) => isFinished(file) && queue.images.has(file.id))
          .map(({ id }): [string, null] => [id, null]);
        const result = await queue.tryChange({ images });
        if (!result.ok) console.warn(result.error);
      }
      this.#update();
    }, ms);
  }

  #showStatus(files: readonly QueuedFile[]): void {
    const photos = new Map<string, boolean>();
    let [bytes, bytesDone] = [0, 0];
    for (const file of files) {
      photos.set(file.photo, (photos.get(file.photo) ?? true) && file.stored);
      if (file.duplicate) continue;
      bytes += file.size;
      bytesDone += file.stored ? file.size : this.#uploader.bytesSentOf(file.id);
    }
    const speed = this.#uploader.bytesPerSecond;
    const problems = (isStored: boolean) =>
      files.flatMap(({ name, stored, failure }) =>
        failure && stored === isStored ? [{ name, code: failure }] : [],
      );
    const failed = problems(false);
    const { inLibrary, waiting } = sortDuplicates(this.#copier.duplicates, files);
    const names = files.filter(({ duplicate }) => duplicate).map(({ name }) => name);
    const isBusy = files.some((file) => !file.stored && !file.failure);
    const photosDone = [...photos.values()].filter(Boolean).length;
    imports.set({
      uploading: {
        busy: isBusy,
        photos: photos.size,
        photosDone,
        bytes,
        bytesDone,
        failed,
        withoutImages: problems(true),
        imagesLater: this.#uploader.cannotDraw
          ? files.filter(({ needsImages }) => needsImages).length
          : 0,
        duplicates: [...inLibrary, ...names],
        waitingDuplicates: waiting,
        minutesLeft: speed && Math.max(1, Math.ceil((bytes - bytesDone) / speed / 60)),
        trouble: navigator.onLine ? this.#uploader.trouble : 'OFFLINE',
      },
    });
    const isCopying = this.#copier.isRunning;
    if (this.#wasBusy && !isBusy && !isCopying && !imports.get().missed.length) {
      announce(failed.length ? `有 ${failed.length} 個檔案沒有傳上去` : UPLOADED);
    }
    this.#wasBusy = isBusy || isCopying;
    void this.#keepAwake(isPhone.matches && !imports.get().paused && this.#wasBusy);
  }

  /** A phone stops the page when its screen turns off. */
  async #keepAwake(isNeeded: boolean): Promise<void> {
    if (!isNeeded) {
      const lock = this.#wakeLock;
      this.#wakeLock = null;
      return lock?.release().catch(() => {});
    }
    if (this.#wakeLock || this.#isAskingForLock || !('wakeLock' in navigator)) return;
    if (document.visibilityState !== 'visible') return;
    this.#isAskingForLock = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => {
        if (this.#wakeLock === lock) this.#wakeLock = null;
      });
      this.#wakeLock = lock;
    } catch {
      // For example when the battery is almost empty. The popup says to keep it open.
    } finally {
      this.#isAskingForLock = false;
    }
  }
}

/** Its original is not in the cloud. */
const hasFailed = ({ stored, failure }: QueuedFile): boolean => failure !== null && !stored;

const isEqual = (a: LocalPhoto, b: LocalPhoto | undefined): boolean =>
  b !== undefined && (Object.keys(a) as (keyof LocalPhoto)[]).every((key) => a[key] === b[key]);

/** There is one for the page. */
export const importer = new Importer();
