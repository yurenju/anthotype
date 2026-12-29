// What there is to say about albums, from the photos that this device knows.
// So it is right without a network as well.
import type { ListedPhoto } from '../../../shared/library.ts';
import type { PhotoList } from '../library/photo-list.ts';
import type { Album } from './albums.ts';

export interface Summary {
  id: string;
  name: string;
  /** Without photos in the trash. */
  amount: number;
  /** The chosen one while it is there, or else the newest. Null when it has no photo. */
  cover: ListedPhoto | null;
  /** Local times of the oldest and the newest photo, see shared/library.ts. */
  first: number;
  last: number;
  /** Otherwise there may be more photos than that. */
  isKnown: boolean;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The album with the newest photo first. One without photos comes before all
 * others, because someone has just made it. `isComplete`: nothing is missing in
 * the list.
 */
export function summarize(
  albums: ReadonlyMap<string, Album>,
  list: PhotoList,
  isComplete: boolean,
): Summary[] {
  // Looking up a photo goes through the whole list, so all of them at once.
  const ids = new Set<string>();
  for (const { photos } of albums.values()) for (const id of photos) ids.add(id);
  const all = [...ids];
  const places = new Map(list.indexesOf(all).map((place, i) => [all[i] as string, place]));
  const summaries = [...albums.values()].map(({ id, name, photos, cover }) => {
    let [amount, newest, oldest] = [0, Infinity, -1];
    for (const photo of photos) {
      const place = places.get(photo) ?? -1;
      if (place < 0) continue;
      amount++;
      newest = Math.min(newest, place);
      oldest = Math.max(oldest, place);
    }
    // It may have been taken out, or be in the trash.
    const chosen = cover !== null && photos.has(cover) ? (places.get(cover) ?? -1) : -1;
    const isEmpty = isComplete ? amount === 0 : photos.size === 0;
    const summary: Summary = {
      ...{ id, name, amount, isKnown: isComplete },
      cover: amount > 0 ? list.at(chosen < 0 ? newest : chosen) : null,
      first: list.takenAt[oldest] ?? 0,
      last: list.takenAt[newest] ?? 0,
    };
    // The photos of the list are sorted already. What nobody knows comes last.
    return { summary, order: isEmpty ? -1 : newest };
  });
  return summaries
    .sort(
      (a, b) =>
        // Not the difference, because two infinite ones have none.
        (a.order === b.order ? 0 : a.order - b.order) ||
        byText(a.summary.name, b.summary.name) ||
        byText(a.summary.id, b.summary.id),
    )
    .map(({ summary }) => summary);
}

/** Two ways to write the same character count as one. */
const plain = (text: string) => text.normalize('NFKC').toLowerCase().trim();
/** Those with this text in their name. All of them when there is none. */
export function named<T extends { name: string }>(albums: readonly T[], text: string): T[] {
  const wanted = plain(text);
  return albums.filter(({ name }) => plain(name).includes(wanted));
}

export const countIn = ({ photos }: Album, ids: readonly string[]): number =>
  ids.reduce((sum, id) => sum + Number(photos.has(id)), 0);

export interface Choice extends Summary {
  /** How many of the chosen photos are in it. */
  chosen: number;
  /** All of them, so that pressing it takes them out. */
  isIn: boolean;
}

/** The albums to put these photos into. `recent`: the last used one first. */
export function chooseAlbums(
  albums: ReadonlyMap<string, Album>,
  list: PhotoList,
  isComplete: boolean,
  ids: readonly string[],
  recent: readonly string[],
): Choice[] {
  const lastUsed = new Map(recent.map((id, place) => [id, place]));
  const choices = summarize(albums, list, isComplete).map((summary): Choice => {
    const chosen = countIn(albums.get(summary.id) as Album, ids);
    return { ...summary, chosen, isIn: chosen > 0 && chosen === ids.length };
  });
  const order = ({ id, chosen, isIn }: Choice) =>
    isIn ? -2 : chosen > 0 ? -1 : (lastUsed.get(id) ?? recent.length);
  // It keeps the order of those that are equal.
  return choices.sort((a, b) => order(a) - order(b));
}
