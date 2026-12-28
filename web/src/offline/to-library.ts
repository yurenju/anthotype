// The edit page is only for photos of this device without a network. As soon as
// the library can be reached, someone gets there instead, because it has the
// same photos and more. It never takes a photo away from someone.
import type { Clock } from '../page.ts';

export interface ToLibrarySurroundings {
  /** Whether the server of the library answers. */
  isReachable: (signal: AbortSignal) => Promise<boolean>;
  /** So that this page still opens without a network the next time. */
  keepPage: () => Promise<unknown>;
  go: () => void;
  /** Whether someone would lose nothing, not even their place. */
  isFree: () => boolean;
  /** The network or someone is back, or `isFree` may have changed. */
  onChange: (work: () => void) => void;
  clock: Clock;
}

/** The page is empty until then. */
const PATIENCE_MS = 3000;

export class ToLibrary {
  readonly #around: ToLibrarySurroundings;
  #isAsking = false;
  /** Something has changed while it was asking. */
  #isStale = false;

  constructor(around: ToLibrarySurroundings) {
    this.#around = around;
  }

  /** Before the page has done anything. True when it is about to be left. */
  async tryGo(): Promise<boolean> {
    if (!(await this.#canLeave())) return false;
    this.#around.go();
    return true;
  }

  /** From now on, whenever nothing is open. */
  watch(): void {
    this.#around.onChange(() => void this.#look());
  }

  async #look(): Promise<void> {
    const { isFree, go } = this.#around;
    if (this.#isAsking) {
      this.#isStale = true;
      return;
    }
    this.#isAsking = true;
    let canLeave = false;
    do {
      this.#isStale = false;
      canLeave = isFree() && (await this.#canLeave());
    } while (!canLeave && this.#isStale);
    this.#isAsking = false;
    // Someone may have opened a photo in the meantime.
    if (canLeave && isFree()) go();
  }

  /** Whether the library is there, and this page is ready for the next time without it. */
  async #canLeave(): Promise<boolean> {
    const { isReachable, keepPage } = this.#around;
    if (!(await this.#within(PATIENCE_MS, isReachable))) return false;
    // The browser goes on with it when this page is gone.
    await this.#within(PATIENCE_MS, async () => Boolean(await keepPage()));
    return true;
  }

  /** False when it fails or takes too long. */
  #within(ms: number, work: (signal: AbortSignal) => Promise<boolean>): Promise<boolean> {
    return new Promise((resolve) => {
      const controller = new AbortController();
      const stop = this.#around.clock.after(ms, () => {
        resolve(false);
        controller.abort();
      });
      void work(controller.signal)
        .catch((thrown) => {
          console.warn(thrown);
          return false;
        })
        .then(resolve)
        .finally(stop);
    });
  }
}
