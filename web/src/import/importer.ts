// Everything about imports that outlives a screen. It starts with the page,
// because files from the last visit may still wait here.
//
// Every tab shows what waits. The one that holds the lock also uploads, until
// it is closed, and then the next one goes on.
import type { ErrorCode } from '../../../shared/errors.ts';
import { cloud, maySeePhotos } from '../cloud/api.ts';
import { library, type LocalPhoto } from '../library/library.ts';
import { Chooser } from './chooser.ts';
import type { ChosenPhoto } from './chosen.ts';
import { Copier } from './copier.ts';
import { describeCopied, UPLOADED } from './describe.ts';
import { areEqual, localPhotosOf } from './local-photos.ts';
import { isPaused, PAUSED, setPaused } from './pause.ts';
import { queue, type QueuedFile, removeLeftovers } from './queue.ts';
import { isFinished } from './rules.ts';
import { announce, imports } from './status.ts';
import { summarize } from './summary.ts';
import { browser } from './surroundings.ts';
import { Uploader } from './uploader.ts';

const RETRY = 'retry';
/** The list of the library is asked for at most this often. */
const REFRESH_MS = 2000;
const REFRESH_AGAIN_MS = 30_000;
/** Thousands of files take a few milliseconds each time. */
const SHOW_MS = 100;

const isPhone = matchMedia('(pointer: coarse)');

class Importer {
  readonly #uploader = new Uploader(browser, () => this.#update());
  readonly #copier = new Copier(browser, (isComplete) => this.#copied(isComplete));
  readonly #chooser = new Chooser(browser, this.#copier, () => this.start());
  readonly #commands = new BroadcastChannel('anthotype-upload-commands');
  #starting: Promise<ErrorCode | null> | null = null;
  #isReady = false;
  #isLeader = false;
  #isScheduled = false;
  /** Files that the list of the library shows as safe by now. */
  readonly #settled = new Set<string>();
  #refreshTimer: ReturnType<typeof setTimeout> | undefined;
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
    addEventListener('online', () => this.#update());
    addEventListener('offline', () => this.#update());
    // Someone may have made room in the meantime.
    addEventListener('focus', () => {
      void this.#chooser.measure();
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

  // -- Choosing and copying --

  choose = (files: readonly File[]): Promise<void> => this.#chooser.choose(files);
  cancel = (): void => this.#chooser.cancel();

  import(photos: readonly ChosenPhoto[]): void {
    if (!this.#chooser.take(photos)) return;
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
    else {
      const { state, expired } = cloud.get();
      const isLoggedIn = state === 'logged-in' && !expired;
      announce(describeCopied(imports.get(), isLoggedIn, isPhone.matches));
    }
  }

  // -- Uploading --

  #readPaused(): void {
    imports.set({ paused: isPaused(localStorage) });
    this.#update();
  }

  pause = (): void => {
    setPaused(localStorage, true);
    this.#readPaused();
  };
  resume = (): void => {
    setPaused(localStorage, false);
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
    const mayShow = maySeePhotos(state, library.state.list !== null);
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
    if (files.some(({ id, stored }) => stored && !this.#settled.has(id)))
      this.#refreshSoon(REFRESH_MS);
    // One that is running may have started before the news. It looks here again.
    if (this.#uploader.hasNews && !this.#refreshTimer) {
      this.#uploader.hasNews = false;
      this.#refreshSoon(REFRESH_MS);
    }
    const next = localPhotosOf(files, queue.images, this.#settled);
    if (areEqual(next, this.#photos)) return;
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
    const uploading = summarize(files, {
      bytesSentOf: this.#uploader.bytesSentOf,
      bytesPerSecond: this.#uploader.bytesPerSecond,
      cannotDraw: this.#uploader.cannotDraw,
      duplicates: this.#copier.duplicates,
      isInTrash: (photo) => library.state.trash.indexOf(photo) >= 0,
      trouble: navigator.onLine ? this.#uploader.trouble : 'OFFLINE',
    });
    imports.set({ uploading });
    const { busy: isBusy, failed } = uploading;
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

/** There is one for the page. */
export const importer = new Importer();
