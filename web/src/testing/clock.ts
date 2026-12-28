/** Time only passes when a test says so. */
export class FakeClock {
  #now: number;
  readonly #timers = new Set<{ at: number; work: () => void }>();

  constructor(now: number) {
    this.#now = now;
  }

  now = (): number => this.#now;
  after = (ms: number, work: () => void): (() => void) => {
    const timer = { at: this.#now + ms, work };
    this.#timers.add(timer);
    return () => this.#timers.delete(timer);
  };
  /** Goes to the next timer that is due by then. */
  advance(until: number): boolean {
    const [next] = [...this.#timers]
      .filter(({ at }) => at <= until)
      .toSorted((a, b) => a.at - b.at);
    if (!next) return false;
    this.#timers.delete(next);
    this.#now = Math.max(this.#now, next.at);
    next.work();
    return true;
  }
  goTo(time: number): void {
    this.#now = time;
  }
}
