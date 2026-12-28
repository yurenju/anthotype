// What a reload would interrupt. Whoever has something to lose adds a look at
// it, so that the updater does not load any of them. Unlike `beforeunload`, it
// can wait until all of it is stored.

export interface Holding {
  /** What it is doing, in the middle of a sentence such as 「正在…」. */
  text: string;
  /** It does not end by itself. */
  isStuck: boolean;
}

/** Stores what it can, and returns null when nothing would be lost. It is asked again and again. */
export type Look = () => Holding | null;

export class Holdings {
  readonly #looks = new Set<Look>();

  add(look: Look): void {
    this.#looks.add(look);
  }

  /** One of them. What does not end by itself comes first. */
  look = (): Holding | null => {
    // All of them, because looking also stores.
    const all = [...this.#looks].map((look) => look()).filter((holding) => holding !== null);
    return all.find(({ isStuck }) => isStuck) ?? all[0] ?? null;
  };
}

/** There is one for the page. */
export const holdings = new Holdings();
