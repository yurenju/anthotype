// What someone says about a photo while they look at it, and taking it back.
import type { Flag, PhotoFields, Stars } from '../../../shared/library.ts';
import type { Clock } from '../page.ts';
import { Store } from '../store.ts';

/** Long enough to read it and to reach the button. */
const HINT_MS = 5000;
/** Nothing is left to do with that. */
const UNDONE_MS = 2200;

export type Marks = Partial<PhotoFields>;

/** Pressing the same again takes it away. */
export function toggled(now: PhotoFields, pressed: Marks): Marks {
  const { flag, stars } = pressed;
  return {
    ...(flag !== undefined && { flag: flag === now.flag ? 0 : flag }),
    ...(stars !== undefined && { stars: stars === now.stars ? 0 : stars }),
  };
}

/** What a key does with the open photo. Null when it is none of these. */
export function marksForKey(key: string, now: PhotoFields): Marks | null {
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
export const describeMarks = ({ flag, stars }: PhotoFields): string[] => [
  ...(flag ? [FLAG_NAMES[flag]] : []),
  ...(stars ? [describeStars(stars)] : []),
];
function describeChange(before: PhotoFields, { flag, stars }: Marks): string {
  if (flag !== undefined) return flag ? FLAG_NAMES[flag] : `取消${FLAG_NAMES[before.flag]}`;
  return stars ? describeStars(stars) : '取消星等';
}

export interface MarkingSurroundings {
  outbox: { set(values: ReadonlyMap<string, Marks>): void; idOf(id: string): string };
  /** What someone sees. Null while nobody knows it. */
  marksOf: (id: string) => PhotoFields | null;
  /** If a photo is open, this one is from now on. */
  goTo: (id: string) => void;
  clock: Clock;
}

interface Hint {
  /** What has just been done. */
  text: string | null;
  canUndo: boolean;
}

export class Marking {
  readonly hint = new Store<Hint>({ text: null, canUndo: false });
  readonly #around: MarkingSurroundings;
  #last: { id: string; before: Marks } | null = null;
  #cancelTimer: () => void = () => {};

  constructor(around: MarkingSurroundings) {
    this.#around = around;
  }

  mark(id: string, wanted: Marks): void {
    const now = this.#around.marksOf(id);
    if (!now) return;
    const fields = (Object.keys(wanted) as (keyof PhotoFields)[]).filter(
      (field) => wanted[field] !== now[field],
    );
    if (fields.length === 0) return;
    const pick = (from: Marks): Marks =>
      Object.fromEntries(fields.map((field) => [field, from[field]]));
    this.#around.outbox.set(new Map([[id, pick(wanted)]]));
    this.#last = { id, before: pick(now) };
    this.#say({ text: describeChange(now, wanted), canUndo: true }, HINT_MS);
  }

  /** Also after the hint is gone. Returns whether there was something. */
  undo = (): boolean => {
    if (!this.#last) return false;
    const { id, before } = this.#last;
    this.#last = null;
    this.#around.outbox.set(new Map([[id, before]]));
    this.#around.goTo(this.#around.outbox.idOf(id));
    this.#say({ text: '已復原', canUndo: false }, UNDONE_MS);
    return true;
  };

  #say(hint: Hint, ms: number): void {
    this.#cancelTimer();
    this.hint.set(hint);
    this.#cancelTimer = this.#around.clock.after(ms, () =>
      this.hint.set({ text: null, canUndo: false }),
    );
  }
}
