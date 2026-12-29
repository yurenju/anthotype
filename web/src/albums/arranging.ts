// Putting photos into albums and taking them out. Each of these is one step to
// take back, together with the marks (library/marking.ts).
import type { AlbumFields } from '../../../shared/albums.ts';
import { describeAmount } from '../library/dates.ts';
import type { Album } from './albums.ts';
import { shorten } from './names.ts';
import { type AlbumValues, valuesFor } from './own.ts';

/** How many last used albums a device remembers. */
const RECENT = 20;

export interface ArrangingSurroundings {
  /** As it is on the screen. Undefined when nobody has it, or not anymore. */
  albumOf: (id: string) => Album | undefined;
  outbox: { set(values: ReadonlyMap<string, AlbumValues>): void };
  did: (text: string, undo: () => void) => void;
  /** The ids of the albums that photos were put into, the last one first. */
  recent: { get(): string[]; set(ids: string[]): void };
  newId: () => string;
}

const entries = (album: string, photos: readonly string[], isIn: boolean) =>
  photos.map((photo): [string, AlbumValues] => [photo, { [album]: isIn }]);
const describe = (text: string, name: string, photos: readonly string[]) =>
  `${text}「${shorten(name)}」${photos.length > 1 ? ` ${describeAmount(photos.length)}` : ''}`;

export class Arranging {
  readonly #around: ArrangingSurroundings;

  constructor(around: ArrangingSurroundings) {
    this.#around = around;
  }

  /** The name has to be a clean one. */
  create(name: string, photos: readonly string[]): void {
    const { outbox, did, newId } = this.#around;
    const id = newId();
    const change = (fields: Partial<AlbumFields>) => valuesFor(id, fields);
    outbox.set(new Map([change({ name }), ...entries(id, photos, true)]));
    this.#use(id);
    // Which photos were in it stays, as with any album that is deleted.
    did(describe('已放進', name, photos), () => outbox.set(new Map([change({ deleted: true })])));
  }

  put = (album: string, photos: readonly string[]): void => {
    if (this.#move(album, photos, true)) this.#use(album);
  };
  takeOut = (album: string, photos: readonly string[]): void =>
    void this.#move(album, photos, false);

  /** Only photos that are not where they should be, so taking it back moves no others. */
  #move(id: string, photos: readonly string[], isIn: boolean): boolean {
    const { albumOf, outbox, did } = this.#around;
    const album = albumOf(id);
    const moved = photos.filter((photo) => album && album.photos.has(photo) !== isIn);
    if (!album || moved.length === 0) return false;
    outbox.set(new Map(entries(id, moved, isIn)));
    did(describe(isIn ? '已放進' : '已移出', album.name, moved), () =>
      outbox.set(new Map(entries(id, moved, !isIn))),
    );
    return true;
  }

  #use(id: string): void {
    const { recent } = this.#around;
    recent.set([id, ...recent.get().filter((other) => other !== id)].slice(0, RECENT));
  }
}
