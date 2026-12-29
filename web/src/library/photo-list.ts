// The list of all photos, small enough to keep and to save as a whole: about
// 39 bytes for each photo, instead of some hundred for an object.
import {
  type DeletedRow,
  type Flag,
  isDeleted,
  type ListedPhoto,
  type PhotoFields,
  type PhotoRow,
  type Stars,
} from '../../../shared/library.ts';

const WAITING = 1;
const UNDISPLAYABLE = 2;
const HAS_THUMBNAIL = 4;
const HAS_COLOR = 8;
const EDITED = 16;
/** In a row that the server sends. */
const EDITED_ROW = 4;
/** What someone has said about the photo follows after these bits. */
const MARKS_FROM = 3;

// In one byte, the same way as in a row.
const KEPT = 1;
const REJECTED = 2;
const STARS_FROM = 2;
const ALL_MARKS = 0b11111;
const flagIn = (marks: number): Flag => (marks & KEPT ? 1 : marks & REJECTED ? -1 : 0);
const starsIn = (marks: number) => (marks >> STARS_FROM) as Stars;
const pack = (flag: Flag, stars: Stars): number =>
  (flag === 1 ? KEPT : flag === -1 ? REJECTED : 0) | (stars << STARS_FROM);
/** For a row that this device makes up. */
export const rowFlagsOf = ({ flag, stars }: PhotoFields): number => pack(flag, stars) << MARKS_FROM;

/** One array for each field. It can go into IndexedDB as it is. */
interface Columns {
  /** An id is a UUID, so four numbers. Compared one by one, they sort like the text. */
  ids: Uint32Array<ArrayBuffer>;
  takenAt: Float64Array<ArrayBuffer>;
  /** In thousandths, 0 when unknown. */
  ratios: Uint32Array<ArrayBuffer>;
  colors: Uint32Array<ArrayBuffer>;
  /** The name of the image is a number with eight hex digits. */
  thumbnails: Uint32Array<ArrayBuffer>;
  flags: Uint8Array<ArrayBuffer>;
  marks: Uint8Array<ArrayBuffer>;
  /** By id. Only photos without a thumbnail have one. */
  names: Map<string, string>;
}
/** An older page knows nothing of the marks, and leaves them out when it saves. */
export type SavedList = Omit<Columns, 'marks'> & Partial<Pick<Columns, 'marks'>>;

const createColumns = (length: number, names = new Map<string, string>()): Columns => ({
  ids: new Uint32Array(length * 4),
  takenAt: new Float64Array(length),
  ratios: new Uint32Array(length),
  colors: new Uint32Array(length),
  thumbnails: new Uint32Array(length),
  flags: new Uint8Array(length),
  marks: new Uint8Array(length),
  names,
});

const HEX = /^[0-9a-f]{32}$/;
/** Null when it is not an id at all, for example from an address someone has typed. */
function readId(id: string): [number, number, number, number] | null {
  const digits = id.replaceAll('-', '');
  if (!HEX.test(digits)) return null;
  const part = (start: number) => Number.parseInt(digits.slice(start, start + 8), 16);
  return [part(0), part(8), part(16), part(24)];
}
/** For looking up many photos in one pass. The rest of the id has to be compared. */
const byStart = <T>(entries: Iterable<readonly [string, T]>) => {
  const all: { id: [number, number, number, number]; value: T }[] = [];
  for (const [text, value] of entries) {
    const id = readId(text);
    if (id) all.push({ id, value });
  }
  return Map.groupBy(all, ({ id }) => id[0]);
};
const hex = (value: number | undefined) => (value ?? 0).toString(16).padStart(8, '0');

type Row = { row: PhotoRow; id: [number, number, number, number] };

/** Never changes. `with` makes a new one, which takes about a millisecond. */
export class PhotoList {
  static readonly empty = new PhotoList(createColumns(0));

  readonly length: number;
  readonly takenAt: Float64Array;
  /** Width / height in thousandths, 0 when unknown. */
  readonly ratios: Uint32Array;
  readonly #columns: Columns;

  private constructor(columns: Columns) {
    this.#columns = columns;
    this.length = columns.flags.length;
    this.takenAt = columns.takenAt;
    this.ratios = columns.ratios;
  }

  save = (): SavedList => this.#columns;
  static restore = (saved: SavedList): PhotoList =>
    new PhotoList({ ...saved, marks: saved.marks ?? new Uint8Array(saved.flags.length) });
  /** Otherwise it is from an older page, and has to come from the server again. */
  static hasAllFields = (saved: SavedList): boolean => saved.marks !== undefined;

  id(index: number): string {
    const { ids } = this.#columns;
    const [a, b, c, d] = [0, 1, 2, 3].map((part) => hex(ids[index * 4 + part])) as [
      string,
      string,
      string,
      string,
    ];
    return `${a}-${b.slice(0, 4)}-${b.slice(4)}-${c.slice(0, 4)}-${c.slice(4)}${d}`;
  }

  at(index: number): ListedPhoto {
    const { takenAt, ratios, colors, thumbnails, flags, marks, names } = this.#columns;
    const id = this.id(index);
    const flag = flags[index] ?? 0;
    return {
      id,
      takenAt: takenAt[index] ?? 0,
      ratio: (ratios[index] ?? 0) / 1000 || null,
      color: flag & HAS_COLOR ? (colors[index] ?? null) : null,
      thumbnail: flag & HAS_THUMBNAIL ? hex(thumbnails[index]) : null,
      backedUp: !(flag & WAITING),
      displayable: !(flag & UNDISPLAYABLE),
      edited: Boolean(flag & EDITED),
      flag: flagIn(marks[index] ?? 0),
      stars: starsIn(marks[index] ?? 0),
      name: names.get(id) ?? null,
    };
  }

  /** Photos with originals that are not in the cloud, without those that `isKnown`. */
  countWaiting(isKnown: (id: string) => boolean): number {
    return this.#columns.flags.reduce(
      (sum, flags, index) => (flags & WAITING && !isKnown(this.id(index)) ? sum + 1 : sum),
      0,
    );
  }

  /** The same list, in which these photos are not backed up. */
  withWaiting(indexes: readonly number[]): PhotoList {
    const flags = this.#columns.flags.slice();
    for (const index of indexes) flags[index] = (flags[index] ?? 0) | WAITING;
    return new PhotoList({ ...this.#columns, flags });
  }

  /** The same list, in which these photos have other values. Those it lacks are left out. */
  withFields(values: ReadonlyMap<string, Partial<PhotoFields>>): PhotoList {
    if (values.size === 0) return this;
    const { ids } = this.#columns;
    const marks = this.#columns.marks.slice();
    const wanted = byStart(values);
    for (let index = 0; index < this.length; index++) {
      const at = index * 4;
      const found = wanted
        .get(ids[at] ?? 0)
        ?.find(
          ({ id: [, b, c, d] }) => ids[at + 1] === b && ids[at + 2] === c && ids[at + 3] === d,
        );
      if (!found) continue;
      const now = marks[index] ?? 0;
      const { flag = flagIn(now), stars = starsIn(now) } = found.value;
      marks[index] = pack(flag, stars);
    }
    return new PhotoList({ ...this.#columns, marks });
  }

  /** -1 when there is no such photo. */
  indexOf(id: string): number {
    const parts = readId(id);
    return parts ? this.#find(parts) : -1;
  }

  #find([a, b, c, d]: [number, number, number, number]): number {
    const { ids } = this.#columns;
    for (let at = 0; at < ids.length; at += 4) {
      if (ids[at] === a && ids[at + 1] === b && ids[at + 2] === c && ids[at + 3] === d) {
        return at / 4;
      }
    }
    return -1;
  }

  /** Where a photo of this time belongs: the first one that is not newer. */
  firstAtOrBefore(time: number): number {
    let [low, high] = [0, this.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.takenAt[middle] ?? 0) > time) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** A new list with these photos added, replaced or removed. */
  with(rows: readonly (PhotoRow | DeletedRow)[]): PhotoList {
    if (rows.length === 0) return this;
    const names = new Map(this.#columns.names);
    // Later rows are newer.
    const latest = new Map(rows.map((row) => [row[0], row]));
    const added: Row[] = [];
    const changed = new Map<number, [number, number, number, number][]>();
    for (const row of latest.values()) {
      const id = readId(row[0]);
      if (!id) continue;
      names.delete(row[0]);
      const alike = changed.get(id[0]);
      if (alike) alike.push(id);
      else changed.set(id[0], [id]);
      if (isDeleted(row)) continue;
      added.push({ row, id });
      if (row[6] !== undefined) names.set(row[0], row[6]);
    }
    added.sort((a, b) => b.row[1] - a.row[1] || (a.row[0] < b.row[0] ? 1 : -1));

    const old = this.#columns;
    const next = createColumns(this.length + added.length, names);
    const isChanged = (index: number): boolean => {
      const at = index * 4;
      const alike = changed.get(old.ids[at] ?? 0);
      return (
        alike?.some(
          ([, b, c, d]) => old.ids[at + 1] === b && old.ids[at + 2] === c && old.ids[at + 3] === d,
        ) ?? false
      );
    };
    const isNewer = ({ row, id }: Row, index: number): boolean => {
      const time = old.takenAt[index] ?? 0;
      if (row[1] !== time) return row[1] > time;
      for (let part = 0; part < 4; part++) {
        const [mine, other] = [id[part] ?? 0, old.ids[index * 4 + part] ?? 0];
        if (mine !== other) return mine > other;
      }
      return false;
    };

    let to = 0;
    let from = 0;
    const insert = ({ row, id }: Row) => {
      const [, takenAt, ratio, color, thumbnail, flags] = row;
      next.ids.set(id, to * 4);
      next.takenAt[to] = takenAt;
      next.ratios[to] = ratio ?? 0;
      next.colors[to] = color ?? 0;
      next.thumbnails[to] = thumbnail ? Number.parseInt(thumbnail, 16) : 0;
      next.flags[to] =
        (flags & (WAITING | UNDISPLAYABLE)) |
        (flags & EDITED_ROW ? EDITED : 0) |
        (thumbnail ? HAS_THUMBNAIL : 0) |
        (color === null ? 0 : HAS_COLOR);
      next.marks[to] = (flags >> MARKS_FROM) & ALL_MARKS;
      to++;
    };
    const keep = () => {
      for (let part = 0; part < 4; part++) {
        next.ids[to * 4 + part] = old.ids[from * 4 + part] ?? 0;
      }
      next.takenAt[to] = old.takenAt[from] ?? 0;
      next.ratios[to] = old.ratios[from] ?? 0;
      next.colors[to] = old.colors[from] ?? 0;
      next.thumbnails[to] = old.thumbnails[from] ?? 0;
      next.flags[to] = old.flags[from] ?? 0;
      next.marks[to] = old.marks[from] ?? 0;
      to++;
    };
    let position = 0;
    for (; from < this.length; from++) {
      if (isChanged(from)) continue;
      for (; position < added.length; position++) {
        const row = added[position] as Row;
        if (!isNewer(row, from)) break;
        insert(row);
      }
      keep();
    }
    for (; position < added.length; position++) insert(added[position] as Row);

    return new PhotoList({
      ids: next.ids.slice(0, to * 4),
      takenAt: next.takenAt.slice(0, to),
      ratios: next.ratios.slice(0, to),
      colors: next.colors.slice(0, to),
      thumbnails: next.thumbnails.slice(0, to),
      flags: next.flags.slice(0, to),
      marks: next.marks.slice(0, to),
      names,
    });
  }
}
