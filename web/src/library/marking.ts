// What someone says about photos, one or many at once, and taking it back.
// Putting them into the trash and giving them back is part of it. What is done
// with albums is in albums/arranging.ts, and is taken back here as well.
import type { Flag, PhotoFields, PhotoMarks, Stars } from '../../../shared/library.ts';
import type { Clock } from '../page.ts';
import { Store } from '../store.ts';
import { describeAmount } from './dates.ts';

/** Long enough to read it and to reach the button. */
const HINT_MS = 5000;
/** Nothing is left to do with that. */
const UNDONE_MS = 2200;

export type Marks = Partial<PhotoFields>;

/**
 * Pressing the same again takes it away. Of many photos, `now` is what all of
 * them have. When some do not have it, all of them get it.
 */
export function toggled(now: Marks, pressed: Marks): Marks {
  const { flag, stars } = pressed;
  return {
    ...(flag !== undefined && { flag: flag === now.flag ? 0 : flag }),
    ...(stars !== undefined && { stars: stars === now.stars ? 0 : stars }),
  };
}

const fieldsOf = (marks: Marks) => Object.keys(marks) as (keyof PhotoFields)[];
export const hasAll = (now: Marks, wanted: Marks): boolean =>
  fieldsOf(wanted).every((field) => wanted[field] === now[field]);

/** What a key does with the open photo, or with the selected ones. Null when it is none of these. */
export function marksForKey(key: string, now: Marks): Marks | null {
  switch (key.toLowerCase()) {
    case 'p':
      return toggled(now, { flag: 1 });
    case 'x':
      return toggled(now, { flag: -1 });
    case 'u':
      return { flag: 0 };
    case '0':
      return { stars: 0 };
    default:
      return /^[1-5]$/.test(key) ? toggled(now, { stars: Number(key) as Stars }) : null;
  }
}

export const FLAG_NAMES: Record<Flag, string> = { 1: '保留', 0: '無標記', [-1]: '淘汰' };
export const describeStars = (stars: number): string => `${stars} 顆星`;
export const describeMarks = ({ flag, stars }: PhotoMarks): string[] => [
  ...(flag ? [FLAG_NAMES[flag]] : []),
  ...(stars ? [describeStars(stars)] : []),
];
/** `flags`: those that were there before. */
function describeChange(flags: ReadonlySet<Flag>, { flag, stars, trashed }: Marks): string {
  if (trashed !== undefined) return trashed ? '已移到垃圾桶' : '已救回';
  if (flag) return FLAG_NAMES[flag];
  // Of different ones, neither has to be named.
  const [before = 0] = flags;
  if (flag === 0) return `取消${flags.size === 1 ? FLAG_NAMES[before] : '旗標'}`;
  return stars ? describeStars(stars) : '取消星等';
}

export interface MarkingSurroundings {
  outbox: { set(values: ReadonlyMap<string, Marks>): void; idOf(id: string): string };
  /** What someone sees, without those that nobody knows. */
  marksOf: (ids: readonly string[]) => ReadonlyMap<string, PhotoFields>;
  /** If a photo is open, this one is from now on, unless it is somewhere else. */
  goTo: (id: string) => void;
  clock: Clock;
}

/** What was done last. */
interface Step {
  undo: () => void;
  /** The same without these photos. Null when nothing is left. */
  without: (erased: ReadonlySet<string>) => Step | null;
}

interface Hint {
  /** What has just been done. */
  text: string | null;
  canUndo: boolean;
}

export class Marking {
  readonly hint = new Store<Hint>({ text: null, canUndo: false });
  readonly #around: MarkingSurroundings;
  #last: Step | null = null;
  #cancelTimer: () => void = () => {};

  constructor(around: MarkingSurroundings) {
    this.#around = around;
  }

  /** The same for all of them, and one step to undo. */
  mark(ids: readonly string[], wanted: Marks): void {
    const values = new Map<string, Marks>();
    const before = new Map<string, Marks>();
    const flags = new Set<Flag>();
    for (const [id, now] of this.#around.marksOf(ids)) {
      const changed = fieldsOf(wanted).filter((field) => wanted[field] !== now[field]);
      if (changed.length === 0) continue;
      const pick = (from: Marks): Marks =>
        Object.fromEntries(changed.map((field) => [field, from[field]]));
      values.set(id, pick(wanted));
      before.set(id, pick(now));
      flags.add(now.flag);
    }
    if (values.size === 0) return;
    this.#around.outbox.set(values);
    this.#last = this.#stepBack(ids, before);
    const text = describeChange(flags, wanted);
    // Also those that had it already.
    const amount = ids.length > 1 ? ` ${describeAmount(ids.length)}` : '';
    this.#say({ text: text + amount, canUndo: true }, HINT_MS);
  }

  /** Many belong to the grid, and not to the photo that is open by now. */
  #goBackTo([id, ...others]: readonly string[]): void {
    const { outbox, goTo } = this.#around;
    if (id && others.length === 0) goTo(outbox.idOf(id));
  }

  #stepBack(ids: readonly string[], before: ReadonlyMap<string, Marks>): Step {
    return {
      undo: () => {
        this.#around.outbox.set(before);
        this.#goBackTo(ids);
      },
      without: (erased) => {
        const left = new Map([...before].filter(([id]) => !erased.has(id)));
        return left.size > 0 ? this.#stepBack(ids, left) : null;
      },
    };
  }

  /** Something else was done, perhaps with photos. */
  did = (text: string, undo: () => void, ids: readonly string[] = []): void => {
    const step: Step = {
      undo: () => {
        undo();
        this.#goBackTo(ids);
      },
      without: () => step,
    };
    this.#last = step;
    this.#say({ text, canUndo: true }, HINT_MS);
  };

  /** Also after the hint is gone. Returns whether there was something. */
  undo = (): boolean => {
    if (!this.#last) return false;
    const { undo } = this.#last;
    this.#last = null;
    undo();
    this.#say({ text: '已復原', canUndo: false }, UNDONE_MS);
    return true;
  };

  /** These have been deleted for good. */
  forget(ids: readonly string[]): void {
    if (!this.#last) return;
    this.#last = this.#last.without(new Set(ids));
    if (!this.#last) this.#say({ text: null, canUndo: false }, 0);
  }

  #say(hint: Hint, ms: number): void {
    this.#cancelTimer();
    this.hint.set(hint);
    this.#cancelTimer = this.#around.clock.after(ms, () =>
      this.hint.set({ text: null, canUndo: false }),
    );
  }
}
