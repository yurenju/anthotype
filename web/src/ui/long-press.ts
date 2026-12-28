import { type Clock, clock } from '../page.ts';

/** As long as a phone needs for its own menus. */
const LONG_MS = 450;

/** Holding a finger on something. A mouse has a button for that. */
export class LongPress {
  readonly #work: () => void;
  readonly #clock: Clock;
  #stop: () => void = () => {};
  #isLong = false;
  #pointerType = 'mouse';

  constructor(work: () => void, time: Clock = clock) {
    this.#work = work;
    this.#clock = time;
  }

  /** `isOffered`: holding it would do something now. */
  down = ({ pointerType }: { pointerType: string }, isOffered: boolean): void => {
    this.cancel();
    this.#isLong = false;
    this.#pointerType = pointerType;
    if (pointerType === 'mouse' || !isOffered) return;
    this.#stop = this.#clock.after(LONG_MS, () => {
      this.#isLong = true;
      this.#work();
    });
  };
  /** The finger is up, or it scrolls. */
  cancel = (): void => this.#stop();
  /** A right click still opens the menu of the browser. */
  menu = (event: { preventDefault(): void }): void => {
    if (this.#pointerType !== 'mouse') event.preventDefault();
  };
  /** Whether the click that comes now is only the end of it. */
  wasLong({ detail }: { detail: number }): boolean {
    const isLong = this.#isLong;
    this.#isLong = false;
    // A keyboard has no clicks to count. Not every phone sends one after a long press.
    return isLong && detail > 0;
  }
}
