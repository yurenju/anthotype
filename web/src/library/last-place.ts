// Where the page begins when its address does not say it, as when someone opens
// it with its icon: where they were the last time on this device.
import { address, isPlaceNamed, openAtStart, type Place } from './address.ts';

const KEY = 'library-place';

export interface LastPlaceStorage {
  get: () => string | null;
  set: (place: Place) => void;
}

interface Ids {
  readonly size: number;
  has: (id: string) => boolean;
}

/** `albums`: those that this device knows. It may not have heard of any yet. */
function chooseStart(last: string | null, albums: Ids): Place {
  // The list of the albums would only be one more step on the way to the photos.
  if (albums.size === 0 || last === 'all') return 'all';
  return last !== null && albums.has(last) ? last : 'albums';
}

export class LastPlace {
  readonly #storage: LastPlaceStorage;

  constructor(storage: LastPlaceStorage) {
    this.#storage = storage;
  }

  /**
   * Call it once, after `followAddress` and before anything is shown. Nobody
   * would want to be moved later, so nothing else happens when albums arrive.
   * Returns how to stop keeping where someone is.
   */
  start(albums: Ids): () => void {
    if (!isPlaceNamed()) openAtStart(chooseStart(this.#storage.get(), albums));
    let kept: Place | null = null;
    const keep = () => {
      const { isInTrash, isInAlbums, album, addingTo } = address.get();
      // What someone was looking at before is of more use than the trash.
      if (isInTrash) return;
      const place = isInAlbums ? 'albums' : (album ?? addingTo ?? 'all');
      if (place === kept) return;
      kept = place;
      this.#storage.set(place);
    };
    keep();
    return address.subscribe(keep);
  }

  /** After a logout. Whoever logs in next begins like on a new device. */
  forget(): void {
    openAtStart('all');
    // Another tab may have kept something since.
    this.#storage.set('all');
  }
}

/** There is one for the page. */
export const lastPlace = new LastPlace({
  // Storage may be forbidden. Then every visit is like the first one.
  get: () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  set: (place) => {
    try {
      localStorage.setItem(KEY, place);
    } catch (error) {
      console.warn(error);
    }
  },
});
