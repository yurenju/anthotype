export interface UpdateRate {
  updates: number;
  perSecond: number;
  longestGapMs: number;
}

/** A pause this long means that the user stopped dragging. */
const PAUSE_MS = 400;

/** Measures how often the picture updates while something keeps changing it. */
export class UpdateMeter {
  readonly #continuous: boolean;
  #start = 0;
  #last = Number.NEGATIVE_INFINITY;
  #updates = 0;
  #longestGapMs = 0;

  /** `continuous` counts pauses too, instead of starting over after one. */
  constructor(continuous = false) {
    this.#continuous = continuous;
  }

  /** Call after every update with the current time. */
  record(now: number): void {
    const gap = now - this.#last;
    const first = this.#updates === 0;
    if (first || (!this.#continuous && gap > PAUSE_MS)) {
      this.#start = now;
      this.#updates = 0;
      this.#longestGapMs = 0;
    } else {
      this.#longestGapMs = Math.max(this.#longestGapMs, gap);
    }
    this.#updates++;
    this.#last = now;
  }

  /** The current or last run, or null when there were not enough updates. */
  get rate(): UpdateRate | null {
    const duration = this.#last - this.#start;
    if (this.#updates < 2 || duration <= 0) return null;
    return {
      updates: this.#updates,
      perSecond: Math.round(((this.#updates - 1) / duration) * 10_000) / 10,
      longestGapMs: Math.round(this.#longestGapMs),
    };
  }
}
