// The photos that someone selects in the grid, to say something about all of them.
//
// - What counts are the ids. Other devices add and delete photos meanwhile, and
//   the ones that were selected are still the same.
// - One that someone deletes elsewhere is not selected anymore, so the number on
//   the screen is always what a mark would change.
// - An entry in the history belongs to it, so the back button ends it.
import type { PhotoFields } from '../../../shared/library.ts';
import { Store } from '../store.ts';
import type { PhotoList } from './photo-list.ts';

interface State {
  /** 1 for each selected photo of the list that is shown. Null while nobody selects. */
  mask: Uint8Array | null;
  amount: number;
}

type Source<T extends object> = Pick<Store<T>, 'get' | 'subscribe'>;

/** Everything around it that a test replaces. */
export interface SelectionSurroundings {
  shown: Source<{ list: PhotoList | null }>;
  address: Source<{ isSelecting: boolean }>;
  /** Returns false when it is not possible now. */
  startSelecting: () => boolean;
  stopSelecting: () => void;
  /** The id that an imported photo has by now. */
  idOf: (id: string) => string;
}

const NOTHING: State = { mask: null, amount: 0 };

export class Selection {
  readonly store = new Store<State>(NOTHING);
  readonly #around: SelectionSurroundings;
  /** Also those that have left the list, perhaps to come back with another id. */
  #ids = new Set<string>();
  /** The one that `mask` is about. */
  #list: PhotoList | null = null;
  /** Where the next range begins. */
  #last: string | null = null;

  constructor(around: SelectionSurroundings) {
    this.#around = around;
    around.shown.subscribe(this.#follow);
    around.address.subscribe(this.#follow);
    this.#follow();
  }

  get state(): State {
    return this.store.get();
  }

  /** With this photo, or with none. */
  start = (id?: string): void => {
    if (this.#around.startSelecting() && id) this.pick(id);
  };
  stop = (): void => {
    this.#end();
    this.#around.stopSelecting();
  };

  /** Selects a photo, or no longer. A range goes from the last one to this one, and only adds. */
  pick(id: string, isRange = false): void {
    if (!this.state.mask) return this.start(id);
    const index = this.#list?.indexOf(id) ?? -1;
    if (index < 0) return;
    const last = isRange && this.#last ? (this.#list?.indexOf(this.#last) ?? -1) : -1;
    this.#last = id;
    if (last < 0) return this.#set([index], !this.state.mask[index]);
    const first = Math.min(index, last);
    const length = Math.abs(index - last) + 1;
    this.#set(
      Array.from({ length }, (_, i) => first + i),
      true,
    );
  }

  /** All of them, or none when they are all selected. */
  pickMany(ids: readonly string[]): void {
    const { mask } = this.state;
    const indexes = this.#list?.indexesOf(ids).filter((index) => index >= 0) ?? [];
    if (mask) this.#set(indexes, !indexes.every((index) => mask[index]));
  }

  /** All that are shown, or none when they are all selected. */
  pickAll = (): void => {
    const { amount } = this.state;
    const { length } = this.#list ?? [];
    const all = Array.from({ length }, (_, index) => index);
    this.#set(all, amount < length);
  };

  /** Those that can be marked now. */
  get ids(): string[] {
    const { mask } = this.state;
    const ids: string[] = [];
    for (const [index, isPicked] of mask?.entries() ?? []) {
      if (isPicked && this.#list) ids.push(this.#list.id(index));
    }
    return ids;
  }

  /** Only what all of them have. */
  get commonMarks(): Partial<PhotoFields> {
    const { mask } = this.state;
    return (mask && this.#list?.commonMarks(mask)) ?? {};
  }

  #set(indexes: readonly number[], isPicked: boolean): void {
    const list = this.#list;
    const mask = this.state.mask?.slice();
    if (!mask || !list) return;
    for (const index of indexes) {
      mask[index] = Number(isPicked);
      if (isPicked) this.#ids.add(list.id(index));
      else this.#ids.delete(list.id(index));
    }
    this.#show(mask);
  }

  #show(mask: Uint8Array): void {
    this.store.set({ mask, amount: mask.reduce((sum, isPicked) => sum + isPicked, 0) });
  }

  #end(): void {
    if (!this.state.mask) return;
    this.#ids = new Set();
    this.#list = null;
    this.#last = null;
    this.store.set(NOTHING);
  }

  readonly #follow = (): void => {
    if (!this.#around.address.get().isSelecting) return this.#end();
    const { list } = this.#around.shown.get();
    // The page was loaded again while someone was selecting.
    if (!list && !this.state.mask) return;
    if (!list?.length) return this.stop();
    if (list === this.#list) return;
    this.#list = list;
    this.#takeOver(list);
  };

  /** Finds the photos in a new list. */
  #takeOver(list: PhotoList): void {
    const mask = new Uint8Array(list.length);
    const ids = [...this.#ids];
    const take = (ids: readonly string[]): string[] =>
      list.indexesOf(ids).flatMap((index, i) => {
        if (index >= 0) mask[index] = 1;
        return index < 0 ? [ids[i] as string] : [];
      });
    for (const id of take(ids)) {
      const now = this.#around.idOf(id);
      if (now === id || take([now]).length > 0) continue;
      this.#ids.delete(id);
      this.#ids.add(now);
      if (this.#last === id) this.#last = now;
    }
    this.#show(mask);
  }
}
