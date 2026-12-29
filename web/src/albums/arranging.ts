// What someone does with albums: making and changing them, putting photos in
// and taking them out. Each of these is one step to take back, together with
// the marks (library/marking.ts).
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
  /** `photos`: taking it back leads to the photo, when it is a single one. */
  did: (text: string, undo: () => void, photos?: readonly string[]) => void;
  /** It is about to be gone. Whoever looks at it goes to the others. */
  leave: (album: string) => void;
  /** The ids of the albums that photos were put into, the last one first. */
  recent: { get(): string[]; set(ids: string[]): void };
  newId: () => string;
}

const entries = (album: string, photos: readonly string[], isIn: boolean) =>
  photos.map((photo): [string, AlbumValues] => [photo, { [album]: isIn }]);
const describe = (text: string, name: string, photos: readonly string[] = []) =>
  `${text}「${shorten(name)}」${photos.length > 1 ? ` ${describeAmount(photos.length)}` : ''}`;

export class Arranging {
  readonly #around: ArrangingSurroundings;

  constructor(around: ArrangingSurroundings) {
    this.#around = around;
  }

  #change(id: string, fields: Partial<AlbumFields>): void {
    this.#around.outbox.set(new Map([valuesFor(id, fields)]));
  }

  /** The name has to be a clean one. Returns the id. */
  create(name: string, photos: readonly string[]): string {
    const { outbox, did, newId, leave } = this.#around;
    const id = newId();
    outbox.set(new Map([valuesFor(id, { name }), ...entries(id, photos, true)]));
    this.#use(id);
    const undo = () => {
      leave(id);
      // Which photos were in it stays, as with any album that is deleted.
      this.#change(id, { deleted: true });
    };
    did(describe(photos.length > 0 ? '已放進' : '已建立', name, photos), undo, photos);
    return id;
  }

  /** The name has to be a clean one. */
  rename(id: string, name: string): void {
    const album = this.#around.albumOf(id);
    if (!album || album.name === name) return;
    this.#change(id, { name });
    this.#around.did('已改名稱', () => this.#change(id, { name: album.name }));
  }

  /** Its photos stay in the library, and what was in it is not forgotten. */
  remove(id: string): void {
    const { albumOf, did, leave } = this.#around;
    const album = albumOf(id);
    if (!album) return;
    leave(id);
    this.#change(id, { deleted: true });
    did(describe('已刪除', album.name), () => this.#change(id, { deleted: false }));
  }

  /** The photo that stands for it, which has to be in it. */
  setCover(id: string, photo: string): void {
    const album = this.#around.albumOf(id);
    if (!album?.photos.has(photo) || album.cover === photo) return;
    this.#change(id, { cover: photo });
    this.#around.did('已設成封面', () => this.#change(id, { cover: album.cover }), [photo]);
  }

  /** Returns whether there was something to do. */
  put = (album: string, photos: readonly string[]): boolean => {
    const hasMoved = this.#move(album, photos, true);
    if (hasMoved) this.#use(album);
    return hasMoved;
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
    const undo = () => outbox.set(new Map(entries(id, moved, !isIn)));
    did(describe(isIn ? '已放進' : '已移出', album.name, moved), undo, photos);
    return true;
  }

  #use(id: string): void {
    const { recent } = this.#around;
    recent.set([id, ...recent.get().filter((other) => other !== id)].slice(0, RECENT));
  }
}
