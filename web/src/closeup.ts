import { AppError, toAppError } from '../../shared/errors.ts';
import type { Samples } from './decoder.ts';
import type { EngineScreen } from './editor.ts';
import { sameSection, type Section } from './view.ts';

/** How long the photo has to stay in place first. */
const STILL_MS = 300;
/** Between two questions whether the GPU is done. Lets drawing go first. */
const WAIT_MS = 4;

type CloseupEngine = Pick<
  EngineScreen['engine'],
  'startCloseup' | 'nextCloseup' | 'computeCloseup' | 'freeCloseup'
>;

/** What the canvas shows, and where to get all of its pixels from. */
export interface Subject {
  engine: CloseupEngine;
  section: Section;
  /** Tells apart crops where the same section is another part of the photo. */
  crop: string;
  samples: Samples;
  /** Samples in a row. */
  rowLength: number;
}

const isSame = (a: Subject, b: Subject): boolean =>
  a.engine === b.engine && a.crop === b.crop && sameSection(a.section, b.section);

/**
 * Computes the visible part from all pixels of the photo, once nothing moves.
 * One piece at a time, so that the page can draw in between and stop.
 */
export class Closeup {
  #subject: Subject | null = null;
  /** The engine that may hold something of the current photo. */
  #engine: CloseupEngine | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether it went wrong. Then the small picture stays until `allow`. */
  #failed = false;
  readonly #onPiece: () => void;
  readonly #onError: (error: AppError) => void;

  constructor(onPiece: () => void, onError: (error: AppError) => void) {
    this.#onPiece = onPiece;
    this.#onError = onError;
  }

  /** Call this with everything that is drawn. Null is a picture that needs none. */
  show(subject: Subject | null): void {
    if (!subject) {
      this.#clear();
      return;
    }
    if (this.#subject && isSame(this.#subject, subject)) return;
    this.pause();
    this.#subject = subject;
    if (!this.#failed) this.#timer = setTimeout(() => this.#start(subject), STILL_MS);
  }

  /** Stops until the next `show`. What is computed already stays. */
  pause(): void {
    clearTimeout(this.#timer);
    this.#subject = null;
  }

  /** The user has zoomed out or opened something else, so it may work again. */
  allow(): void {
    this.#failed = false;
  }

  #clear(): void {
    this.pause();
    this.#engine?.freeCloseup();
    this.#engine = null;
  }

  /** The engine is closed, or has lost what it had. */
  forget(): void {
    this.pause();
    this.#engine = null;
  }

  /**
   * Gives up until `allow`. Returns false when there was nothing to
   * give up, so the closeup cannot be what went wrong.
   */
  giveUp(): boolean {
    if (!this.#engine) return false;
    this.pause();
    this.#failed = true;
    try {
      this.#engine.freeCloseup();
    } catch {
      // The first error says what is wrong.
    }
    this.#engine = null;
    return true;
  }

  #start({ engine, section }: Subject): void {
    this.#engine = engine;
    this.#try(() => {
      engine.startCloseup(new Float64Array(section.area), section.width, section.height);
      this.#next();
    });
  }

  #next(): void {
    const { engine, samples, rowLength } = this.#subject ?? {};
    if (!engine || !samples || !rowLength) return;
    this.#try(() => {
      const [first = 0, end = 0] = engine.nextCloseup() ?? [-1];
      if (first < 0) {
        this.#onPiece();
        return;
      }
      if (end > first) {
        engine.computeCloseup(samples.subarray(first * rowLength, end * rowLength));
        this.#onPiece();
      }
      this.#timer = setTimeout(() => this.#next(), WAIT_MS);
    });
  }

  #try(work: () => void): void {
    try {
      work();
    } catch (thrown) {
      this.giveUp();
      this.#onError(toAppError(thrown, 'closeup'));
    }
  }
}
