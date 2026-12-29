// Where every photo is. Only calculations, for the whole library at once:
// 22,000 photos take a few milliseconds.
//
// The grid is a list of rows from top to bottom. A row is the header of a day,
// some photos side by side, or a whole month whose photos have not arrived yet.
// In a list with groups, each group takes the place of a day.
import { monthOf } from '../../../shared/photos.ts';
import type { PhotoList } from './photo-list.ts';

export type ThumbnailSize = 'small' | 'medium' | 'large';

export interface Shape {
  width: number;
  /** Between two photos, in both directions. */
  gap: number;
  /** The height that rows should have. Most have a slightly different one. */
  target: number;
}

const HEIGHTS = {
  phone: { small: 70, medium: 100, large: 170 },
  desktop: { small: 110, medium: 165, large: 260 },
};
/** For the photos on the screen, so that some more fit around it into 200. */
const MAX_VISIBLE = 130;

export function shapeOf(
  size: ThumbnailSize,
  width: number,
  height: number,
  isDesktop: boolean,
): Shape {
  const target = HEIGHTS[isDesktop ? 'desktop' : 'phone'][size];
  // As if all photos were square, because some days only have tall ones.
  const smallest = Math.ceil(Math.sqrt((width * height) / MAX_VISIBLE));
  return { width, gap: isDesktop ? 4 : 2, target: Math.max(target, smallest) };
}

/** Of the line with the date, or with the name of a group. */
export const HEADER = 44;
/** Below the photos of a day. */
const SPACE = 8;

export type RowKind = 'day' | 'photos' | 'month';

export interface Layout {
  shape: Shape;
  /** How many rows there are. */
  length: number;
  height: number;
  kinds: RowKind[];
  /** Whole pixels. */
  tops: Float64Array;
  /** Exact, without the gap below. */
  heights: Float64Array;
  /** The first photo of the row or day. For a month, its number, such as 202612. */
  firsts: Int32Array;
  /** How many photos. */
  counts: Int32Array;
}

export type Months = readonly (readonly [month: number, photos: number])[];

// Beyond these, the middle of the photo is shown. A long screenshot or a
// panorama would only be a line, too thin to press.
const MIN_RATIO = 0.45;
const MAX_RATIO = 5;
/** Most photos have it. */
const UNKNOWN_RATIO = 4 / 3;
/** A last row may be this much taller to fill the width. */
const STRETCH = 1.15;

/** Of the place for a photo. Zero is an unknown one. */
export const usableRatio = (ratio: number): number =>
  ratio ? Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio)) : UNKNOWN_RATIO;

const ratioOf = (list: PhotoList, index: number): number =>
  usableRatio((list.ratios[index] ?? 0) / 1000);

/** The photos from `start` that share a row, up to `after`, and how high it is. */
export function fillRow(
  ratioOf: (photo: number) => number,
  start: number,
  end: number,
  { width, gap, target }: Shape,
): { after: number; height: number } {
  let sum = ratioOf(start);
  let height = width / sum;
  let after = start + 1;
  for (; after < end && height > target; after++) {
    const ratio = ratioOf(after);
    const lower = (width - (after - start) * gap) / (sum + ratio);
    // Which one is closer to what it should be?
    if (lower < target && height / target < target / lower) break;
    sum += ratio;
    height = lower;
  }
  if (after === end && height > target * STRETCH) height = target;
  return { after, height };
}

const DAY = 24 * 60 * 60_000;
const dayOf = (takenAt: number | undefined) => Math.floor((takenAt ?? 0) / DAY);

/** `missing` are the months that have not arrived, see `monthsMissing`. */
export function layOut(list: PhotoList, missing: Months, shape: Shape): Layout {
  const { gap, target } = shape;
  // Every photo alone, on a day of its own.
  const most = list.length * 2 + missing.length;
  const kinds: RowKind[] = [];
  const tops = new Float64Array(most);
  const heights = new Float64Array(most);
  const firsts = new Int32Array(most);
  const counts = new Int32Array(most);
  const { groups, takenAt } = list;
  const partOf = (photo: number) => (groups ? groups[photo] : dayOf(takenAt[photo]));
  let y = 0;
  const add = (kind: RowKind, height: number, below: number, first: number, count: number) => {
    const row = kinds.length;
    tops[row] = y;
    heights[row] = height;
    firsts[row] = first;
    counts[row] = count;
    kinds.push(kind);
    y += Math.round(height) + below;
  };

  for (let first = 0; first < list.length;) {
    const part = partOf(first);
    let end = first + 1;
    while (end < list.length && partOf(end) === part) end++;
    add('day', HEADER, 0, first, end - first);
    for (let start = first; start < end;) {
      const { after, height } = fillRow((photo) => ratioOf(list, photo), start, end, shape);
      add('photos', height, after === end ? SPACE : gap, start, after - start);
      start = after;
    }
    first = end;
  }

  // From what has arrived. Without anything, two in a row.
  const each = list.length ? y / list.length : target / 2;
  for (const [month, amount] of missing) {
    add('month', Math.max(HEADER + target, Math.round(amount * each)), 0, month, amount);
  }
  const length = kinds.length;
  return {
    shape,
    length,
    height: y,
    kinds,
    tops: tops.slice(0, length),
    heights: heights.slice(0, length),
    firsts: firsts.slice(0, length),
    counts: counts.slice(0, length),
  };
}

/** The months with fewer photos in the list than on the server. */
export function monthsMissing(list: PhotoList, months: Months): [number, number][] {
  const here = new Map<number, number>();
  let day = Number.NaN;
  let month = 0;
  for (const takenAt of list.takenAt) {
    if (dayOf(takenAt) !== day) {
      day = dayOf(takenAt);
      month = monthOf(takenAt);
    }
    here.set(month, (here.get(month) ?? 0) + 1);
  }
  return months
    .map(([month, photos]): [number, number] => [month, photos - (here.get(month) ?? 0)])
    .filter(([, photos]) => photos > 0);
}

/** Left edges and widths of the photos in a row, in whole pixels. */
export function placeRow(
  { shape, heights, firsts, counts }: Layout,
  list: PhotoList,
  row: number,
): { left: number; width: number }[] {
  const height = heights[row] ?? 0;
  const first = firsts[row] ?? 0;
  const places: { left: number; width: number }[] = [];
  // Rounds the edges, not the widths, so that the last one meets the border.
  let left = 0;
  for (let photo = 0; photo < (counts[row] ?? 0); photo++) {
    const right = left + ratioOf(list, first + photo) * height;
    places.push({ left: Math.round(left), width: Math.round(right) - Math.round(left) });
    left = right + shape.gap;
  }
  return places;
}

/** The last entry that is not above `value`. */
function search(length: number, at: (index: number) => number, value: number): number {
  let [low, high] = [0, length - 1];
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (at(middle) <= value) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
}

/** The row at a height, or the closest one. */
export const rowAt = (layout: Layout, y: number): number =>
  search(layout.length, (row) => layout.tops[row] ?? 0, y);

/** First and end of the rows that this part of the grid shows. */
export function rowsBetween(layout: Layout, top: number, bottom: number): [number, number] {
  if (layout.length === 0) return [0, 0];
  return [rowAt(layout, top), rowAt(layout, Math.max(top, bottom - 1)) + 1];
}

/** The row with this photo. */
export function rowOf(layout: Layout, photo: number): number {
  // Months come last, and their numbers are not photos.
  const months = layout.kinds.indexOf('month');
  // Of a header and the row below it, which start with the same photo, the row.
  return search(months < 0 ? layout.length : months, (row) => layout.firsts[row] ?? 0, photo);
}

/** The middle of a photo, from the left. */
export function middleOf(layout: Layout, list: PhotoList, photo: number): number {
  const row = rowOf(layout, photo);
  const place = placeRow(layout, list, row)[photo - (layout.firsts[row] ?? 0)];
  return place ? place.left + place.width / 2 : 0;
}

/** The photo above (-1) or below (1), as close as possible to `x`. */
export function neighbourRow(
  layout: Layout,
  list: PhotoList,
  photo: number,
  direction: 1 | -1,
  x = middleOf(layout, list, photo),
): number | null {
  let row = rowOf(layout, photo) + direction;
  while (layout.kinds[row] === 'day') row += direction;
  if (layout.kinds[row] !== 'photos') return null;
  const distances = placeRow(layout, list, row).map(({ left, width }) =>
    Math.max(left - x, x - left - width, 0),
  );
  return (layout.firsts[row] ?? 0) + distances.indexOf(Math.min(...distances));
}

/** For the rail: where each year with photos starts. Groups are not sorted by year. */
export function yearsOf(layout: Layout, list: PhotoList): { year: number; top: number }[] {
  const years: { year: number; top: number }[] = [];
  if (list.groups) return years;
  for (let row = 0; row < layout.length; row++) {
    if (layout.kinds[row] === 'photos') continue;
    const year = Math.floor(partAt(layout, list, row) / 100);
    if (years.at(-1)?.year !== year) years.push({ year, top: layout.tops[row] ?? 0 });
  }
  return years;
}

/** What the rail says about a row: the month, such as 202612, or the group. */
export function partAt(layout: Layout, list: PhotoList, row: number): number {
  const first = layout.firsts[row] ?? 0;
  if (list.groups) return list.groups[first] ?? 0;
  return layout.kinds[row] === 'month' ? first : monthOf(list.takenAt[first] ?? 0);
}

/**
 * From one month to the one a year older (1) or newer (-1), or the next one in
 * that direction when it has no photos. `months` starts with the newest.
 */
export function yearAway(months: readonly number[], month: number, direction: 1 | -1): number {
  const wanted = month - direction * 100;
  return direction > 0
    ? (months.find((other) => other <= wanted) ?? months.at(-1) ?? month)
    : (months.findLast((other) => other >= wanted) ?? months[0] ?? month);
}

/** A place that is still right when the list or the layout has changed. */
export type Anchor =
  | { kind: 'top' }
  | { kind: 'photo'; id: string; takenAt: number; group: number | null; offset: number }
  | { kind: 'month'; month: number; part: number };

export function anchorAt(layout: Layout, list: PhotoList, y: number): Anchor {
  if (y <= 0 || layout.length === 0) return { kind: 'top' };
  const row = rowAt(layout, y);
  const offset = y - (layout.tops[row] ?? 0);
  const first = layout.firsts[row] ?? 0;
  if (layout.kinds[row] === 'month') {
    return { kind: 'month', month: first, part: offset / (layout.heights[row] ?? 1) };
  }
  // Below a header there is always a row with the same photo.
  const above = layout.kinds[row] === 'day' ? HEADER : 0;
  return {
    kind: 'photo',
    id: list.id(first),
    takenAt: list.takenAt[first] ?? 0,
    group: list.groups?.[first] ?? null,
    offset: offset - above,
  };
}

/** Where the anchor is now. */
export function positionOf(layout: Layout, list: PhotoList, anchor: Anchor): number {
  if (anchor.kind === 'top' || layout.length === 0) return 0;
  const topOf = (photo: number) =>
    layout.tops[rowOf(layout, Math.min(photo, list.length - 1))] ?? 0;
  if (anchor.kind === 'photo') {
    const found = list.indexOf(anchor.id);
    if (found >= 0) return topOf(found) + anchor.offset;
    const place = list.firstAtOrBefore(anchor.takenAt, anchor.group);
    if (place < list.length || list.groups) return topOf(place) + anchor.offset;
    return positionOf(layout, list, {
      kind: 'month',
      month: monthOf(anchor.takenAt),
      part: 0,
    });
  }
  // The months that are missing now, newest first. The place may be in one of them.
  const months = layout.kinds.indexOf('month');
  if (months >= 0) {
    for (let row = months; row < layout.length; row++) {
      if ((layout.firsts[row] ?? 0) !== anchor.month) continue;
      return (layout.tops[row] ?? 0) + anchor.part * (layout.heights[row] ?? 0);
    }
  }
  const [year, month] = [Math.floor(anchor.month / 100), anchor.month % 100];
  const first = list.firstAtOrBefore(Date.UTC(year, month) - 1);
  const end = list.firstAtOrBefore(Date.UTC(year, month - 1) - 1);
  return topOf(first + Math.floor((end - first) * anchor.part));
}
