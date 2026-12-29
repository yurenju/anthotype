// The list of all photos, small enough to keep and to save as a whole: about
// 39 bytes for each photo, instead of some hundred for an object.
import {
  type DeletedRow,
  type Flag,
  isDeleted,
  type ListedPhoto,
  type PhotoMarks,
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
export const rowFlagsOf = ({ flag, stars }: PhotoMarks): number => pack(flag, stars) << MARKS_FROM;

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

function copyPhoto(old: Columns, from: number, next: Columns, to: number): void {
  for (let part = 0; part < 4; part++) {
    next.ids[to * 4 + part] = old.ids[from * 4 + part] ?? 0;
  }
  next.takenAt[to] = old.takenAt[from] ?? 0;
  next.ratios[to] = old.ratios[from] ?? 0;
  next.colors[to] = old.colors[from] ?? 0;
  next.thumbnails[to] = old.thumbnails[from] ?? 0;
  next.flags[to] = old.flags[from] ?? 0;
  next.marks[to] = old.marks[from] ?? 0;
}

const HEX = /^[0-9a-f]{32}$/;
/** Null when it is not an id at all, for example from an address someone has typed. */
function readId(id: string): [number, number, number, number] | null {
  const digits = id.replaceAll('-', '');
  if (!HEX.test(digits)) return null;
  const part = (start: number) => Number.parseInt(digits.slice(start, start + 8), 16);
  return [part(0), part(8), part(16), part(24)];
}
/** For looking up many photos in one pass. */
const lookUpIn = <T>(entries: Iterable<readonly [string, T]>) => {
  const all: { id: [number, number, number, number]; value: T }[] = [];
  for (const [text, value] of entries) {
    const id = readId(text);
    if (id) all.push({ id, value });
  }
  const groups = Map.groupBy(all, ({ id }) => id[0]);
  /** For the photo at this index of a list. */
  return (ids: Uint32Array, index: number): T | undefined => {
    const at = index * 4;
    return groups
      .get(ids[at] ?? 0)
      ?.find(({ id: [, b, c, d] }) => ids[at + 1] === b && ids[at + 2] === c && ids[at + 3] === d)
      ?.value;
  };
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
  /** A number for each photo, the highest first. Null when all are sorted by time alone. */
  readonly groups: Int16Array | null;
  readonly #columns: Columns;

  private constructor(columns: Columns, groups: Int16Array | null = null) {
    this.#columns = columns;
    this.groups = groups;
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

  /** For another list, which then has the photo as it is here. */
  row(index: number): PhotoRow {
    const { id, takenAt, ratio, color, thumbnail, name, ...photo } = this.at(index);
    const flags =
      (photo.backedUp ? 0 : WAITING) |
      (photo.displayable ? 0 : UNDISPLAYABLE) |
      (photo.edited ? EDITED_ROW : 0) |
      rowFlagsOf(photo);
    const row = [id, takenAt, ratio && Math.round(ratio * 1000), color, thumbnail, flags] as const;
    return name === null ? [...row] : [...row, name];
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
  withFields(values: ReadonlyMap<string, Partial<PhotoMarks>>): PhotoList {
    if (values.size === 0) return this;
    const { ids } = this.#columns;
    const marks = this.#columns.marks.slice();
    const find = lookUpIn(values);
    for (let index = 0; index < this.length; index++) {
      const own = find(ids, index);
      if (!own) continue;
      const now = marks[index] ?? 0;
      const { flag = flagIn(now), stars = starsIn(now) } = own;
      marks[index] = pack(flag, stars);
    }
    return new PhotoList({ ...this.#columns, marks });
  }

  /** 1 for each photo with marks that `isWanted`, for `pick`. */
  maskOf(isWanted: (marks: PhotoMarks) => boolean): Uint8Array {
    // There are only a few different ones.
    const answers = Uint8Array.from({ length: ALL_MARKS + 1 }, (_, marks) =>
      Number(isWanted({ flag: flagIn(marks), stars: starsIn(marks) })),
    );
    return this.#columns.marks.map((marks) => answers[marks] ?? 0);
  }

  /** What all photos with a 1 have. */
  commonMarks(mask: Uint8Array): Partial<PhotoMarks> {
    const { marks } = this.#columns;
    const own = new Set(marks.filter((_, index) => mask[index]));
    const flags = new Set([...own].map(flagIn));
    const stars = new Set([...own].map(starsIn));
    return {
      ...(flags.size === 1 && { flag: [...flags][0] as Flag }),
      ...(stars.size === 1 && { stars: [...stars][0] as Stars }),
    };
  }

  /** Only the photos with a 1. */
  pick(mask: Uint8Array): PhotoList {
    const old = this.#columns;
    const picked = createColumns(
      mask.reduce((sum, isPicked) => sum + isPicked, 0),
      old.names,
    );
    let to = 0;
    for (let from = 0; from < this.length; from++)
      if (mask[from]) copyPhoto(old, from, picked, to++);
    return new PhotoList(picked);
  }

  /**
   * The same photos by a number of their own, the highest first, and by time
   * within each group. Only for showing it: `with` needs the order by time.
   */
  grouped(groupOf: (id: string) => number): PhotoList {
    const groups = Int16Array.from({ length: this.length }, (_, index) => groupOf(this.id(index)));
    const order = [...groups.keys()].sort((a, b) => (groups[b] ?? 0) - (groups[a] ?? 0) || a - b);
    const next = createColumns(this.length, this.#columns.names);
    for (const [to, from] of order.entries()) copyPhoto(this.#columns, from, next, to);
    return new PhotoList(
      next,
      groups.map((_, to) => groups[order[to] ?? 0] ?? 0),
    );
  }

  /** How many photos have each flag. */
  countFlags(): Record<Flag, number> {
    const amounts = { 1: 0, 0: 0, [-1]: 0 };
    for (const marks of this.#columns.marks) amounts[flagIn(marks)]++;
    return amounts;
  }

  /** For each photo, its index in another list, or -1. */
  placesIn(other: PhotoList): Int32Array {
    const { ids } = this.#columns;
    const { ids: others } = other.#columns;
    // Written out, because it runs for every photo.
    const isSame = (index: number, place: number) => {
      const [a, b] = [index * 4, place * 4];
      return (
        ids[a] === others[b] &&
        ids[a + 1] === others[b + 1] &&
        ids[a + 2] === others[b + 2] &&
        ids[a + 3] === others[b + 3]
      );
    };
    let byStart: Map<number, number[]> | null = null;
    const search = (index: number) => {
      const all = () => Array.from({ length: other.length }, (_, place) => place);
      byStart ??= Map.groupBy(all(), (place) => others[place * 4] ?? 0);
      return byStart.get(ids[index * 4] ?? 0)?.find((place) => isSame(index, place)) ?? -1;
    };
    let last = -1;
    return Int32Array.from({ length: this.length }, (_, index) => {
      // Most of them still follow each other.
      const place = last + 1 < other.length && isSame(index, last + 1) ? last + 1 : search(index);
      if (place >= 0) last = place;
      return place;
    });
  }

  /** Like `indexOf`, for many photos in one pass. */
  indexesOf(wanted: readonly string[]): number[] {
    const { ids } = this.#columns;
    const indexes = wanted.map(() => -1);
    const find = lookUpIn(wanted.map((id, position) => [id, position] as const));
    for (let index = 0; index < this.length; index++) {
      const position = find(ids, index);
      if (position !== undefined) indexes[position] = index;
    }
    return indexes;
  }

  /** The photo itself, or the one that is where it was. -1 without any photos. */
  closestTo(id: string, takenAt: number, group: number | null = null): number {
    const index = this.indexOf(id);
    if (index >= 0) return index;
    let next = this.firstAtOrBefore(takenAt, group);
    // The higher ids come first.
    while (this.takenAt[next] === takenAt && this.id(next) > id) next++;
    return Math.min(next, this.length - 1);
  }

  /** What to look at when this photo leaves the list. */
  neighborOf(id: string): string | null {
    const index = this.indexOf(id);
    if (index < 0 || this.length === 1) return null;
    return this.id(index + 1 < this.length ? index + 1 : index - 1);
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

  /** Where a photo of this time belongs: the first one that is not newer. With groups, in its own. */
  firstAtOrBefore(time: number, group: number | null = null): number {
    const comesFirst = (index: number) => {
      const other = this.groups?.[index] ?? group;
      if (group !== null && other !== null && other !== group) return other > group;
      return (this.takenAt[index] ?? 0) > time;
    };
    let [low, high] = [0, this.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (comesFirst(middle)) low = middle + 1;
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
    for (const row of latest.values()) {
      const id = readId(row[0]);
      if (!id) continue;
      names.delete(row[0]);
      if (isDeleted(row)) continue;
      added.push({ row, id });
      if (row[6] !== undefined) names.set(row[0], row[6]);
    }
    added.sort((a, b) => b.row[1] - a.row[1] || (a.row[0] < b.row[0] ? 1 : -1));

    const old = this.#columns;
    const next = createColumns(this.length + added.length, names);
    const findChanged = lookUpIn(latest);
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
      copyPhoto(old, from, next, to);
      to++;
    };
    let position = 0;
    for (; from < this.length; from++) {
      if (findChanged(old.ids, from)) continue;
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
