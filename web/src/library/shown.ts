// The photos that are shown: all of the library, or those that match a filter.
// Whatever counts photos or goes through them uses this list, and not the one
// of the library: the grid, the rail, and the photos before and after.
//
// While a photo is open, a mark takes no photo away and adds none, or the open
// one would be gone right after its mark. So for each photo it is decided only
// once whether it belongs to them: when the first photo was opened, or when the
// photo arrived after that. Back in the library, the filter applies again.
// The same goes for a selection, whose photos have to stay where they are.
//
// In the trash, these are the photos of the trash, and all of them. In an album,
// these are its photos, and it has a filter of its own. Whoever chooses photos
// for an album sees all of them.
import { Store } from '../store.ts';
import { isFiltering, matches, NO_FILTER, type PhotoFilter, readFilter } from './filter.ts';
import type { Months } from './layout.ts';
import { PhotoList } from './photo-list.ts';

interface State {
  filter: PhotoFilter;
  /** Without the filter. */
  all: PhotoList | null;
  /** Null until there is something to show. */
  list: PhotoList | null;
  /** The months to leave room for. None with a filter: nobody knows how many of them match. */
  missing: Months;
  /** Otherwise there may be more photos than in `list`. */
  isComplete: boolean;
}

type Source<T extends object> = Pick<Store<T>, 'get' | 'set' | 'subscribe'>;

/** Everything around it that a test replaces. */
export interface ShownSurroundings {
  library: Source<
    Pick<State, 'list' | 'missing' | 'isComplete'> & {
      hasMarks: boolean;
      trash: PhotoList;
      isTrashKnown: boolean;
    }
  >;
  albums: Source<{
    albums: ReadonlyMap<string, { photos: ReadonlySet<string> }>;
    isComplete: boolean;
  }>;
  address: Source<{
    photo: string | null;
    isSelecting: boolean;
    isInTrash: boolean;
    album: string | null;
    addingTo: string | null;
  }>;
  /** For the next time this page is loaded. */
  storage: { get(): string | null; set(text: string): void };
  /** The id that an imported photo has by now. */
  idOf: (id: string) => string;
}

/** What is decided while a photo is open, or while someone selects. */
interface Look {
  /** All photos. */
  list: PhotoList;
  /** Without the marks, nothing is really decided. */
  hasMarks: boolean;
  /** 1 for those that belong to the shown ones. */
  mask: Uint8Array;
  /** Those that belong to them, but have left the list, perhaps to come back with another id. */
  gone: ReadonlySet<string>;
}

const NO_MONTHS: Months = [];

export class ShownPhotos {
  readonly store: Store<State>;
  readonly #around: ShownSurroundings;
  /** Of the library. The trash has none. */
  #filter: PhotoFilter;
  /** Of the open album, for as long as it is open. */
  #albumFilter = NO_FILTER;
  #album: string | null = null;
  /** The photos of the album, and what they were made of. */
  #inAlbum: { all: PhotoList; photos: ReadonlySet<string>; list: PhotoList } | null = null;
  #look: Look | null = null;
  /** What the shown list was made of. */
  #made: { all: PhotoList | null; open: string | null; isSelecting: boolean } | null = null;

  constructor(around: ShownSurroundings) {
    this.#around = around;
    this.#filter = readFilter(around.storage.get());
    this.store = new Store<State>({
      ...{ filter: this.#filter, all: null, list: null, missing: [], isComplete: false },
    });
    around.library.subscribe(this.#update);
    around.albums.subscribe(this.#update);
    around.address.subscribe(this.#update);
    this.#update();
  }

  get state(): State {
    return this.store.get();
  }

  setFilter = (filter: PhotoFilter): void => {
    this.#look = null;
    if (this.#album !== null) {
      this.#albumFilter = filter;
      return this.#update();
    }
    this.#filter = filter;
    this.#update();
    this.#around.storage.set(JSON.stringify(filter));
  };
  clearFilter = (): void => this.setFilter(NO_FILTER);

  /** What there is to show, without the filter. */
  get #source(): Pick<State, 'list' | 'missing' | 'isComplete'> {
    const { trash, isTrashKnown, ...library } = this.#around.library.get();
    const { isInTrash, album } = this.#around.address.get();
    if (isInTrash) return { list: trash, missing: NO_MONTHS, isComplete: isTrashKnown };
    if (album === null) return library;
    const { albums, isComplete } = this.#around.albums.get();
    const photos = albums.get(album)?.photos;
    return {
      // One that is not there may still arrive.
      list: photos ? this.#photosOf(library.list, photos) : isComplete ? PhotoList.empty : null,
      // Nobody knows how many of them are in it.
      missing: NO_MONTHS,
      isComplete: isComplete && library.isComplete,
    };
  }

  /** The same one as long as nothing is new. */
  #photosOf(all: PhotoList | null, photos: ReadonlySet<string>): PhotoList | null {
    if (!all) return null;
    if (this.#inAlbum?.all !== all || this.#inAlbum.photos !== photos) {
      const mask = new Uint8Array(all.length);
      for (const index of all.indexesOf([...photos])) if (index >= 0) mask[index] = 1;
      this.#inAlbum = { all, photos, list: all.pick(mask) };
    }
    return this.#inAlbum.list;
  }

  readonly #update = (): void => {
    const { photo: open, isSelecting, isInTrash, album, addingTo } = this.#around.address.get();
    // Whoever adds photos to it comes back to it as it was.
    const inUse = album ?? addingTo;
    if (inUse !== this.#album) {
      this.#album = inUse;
      this.#albumFilter = NO_FILTER;
      this.#look = null;
      this.#inAlbum = null;
    }
    const { list: all, missing: months, isComplete } = this.#source;
    const isWhole = isInTrash || addingTo !== null;
    const filter = isWhole ? NO_FILTER : album === null ? this.#filter : this.#albumFilter;
    const isFiltered = isFiltering(filter);
    const missing = isFiltered ? NO_MONTHS : months;
    const [now, made] = [this.state, this.#made];
    const isCurrent = made?.all === all && now.filter === filter;
    const isSame = isCurrent && made?.open === open && made?.isSelecting === isSelecting;
    if (isSame && now.missing === missing && now.isComplete === isComplete) return;
    this.#made = { all, open, isSelecting };
    if (!isFiltered || !all) this.#look = null;
    let list = all;
    if (isSame) ({ list } = now);
    else if (isFiltered && all) list = this.#pick(all, filter, isCurrent);
    this.store.set({ filter, all, list, missing, isComplete });
  };

  /** `isCurrent`: neither the photos nor the filter are new. */
  #pick(all: PhotoList, filter: PhotoFilter, isCurrent: boolean): PhotoList {
    const { photo: open, isSelecting } = this.#around.address.get();
    const { list: shown } = this.state;
    const { hasMarks } = this.#around.library.get();
    const last = this.#look?.hasMarks === hasMarks ? this.#look : null;
    const mask = all.maskOf((marks) => matches(filter, marks));
    if (open === null && !isSelecting) {
      this.#look = null;
      return all.pick(mask);
    }
    const gone = new Set(last?.gone);
    if (last && last.list !== all) {
      const wasThere = new Uint8Array(last.list.length);
      for (const [index, before] of all.placesIn(last.list).entries()) {
        if (before < 0) continue;
        mask[index] = last.mask[before] ?? 0;
        wasThere[before] = 1;
      }
      for (const [before, isShown] of last.mask.entries()) {
        if (isShown && !wasThere[before]) gone.add(last.list.id(before));
      }
      if (gone.size > 0) {
        const ids = [...gone];
        const places = all.indexesOf(ids.map((id) => this.#around.idOf(id)));
        for (const [i, index] of places.entries()) {
          if (index < 0) continue;
          mask[index] = 1;
          gone.delete(ids[i] as string);
        }
      }
    } else if (last) {
      mask.set(last.mask);
    }
    const index = open === null ? -1 : all.indexOf(open);
    const isNew = index >= 0 && !mask[index];
    if (isNew) mask[index] = 1;
    this.#look = { list: all, hasMarks, mask, gone };
    // Nothing on the screen moves when a look begins, or goes on to another photo.
    return isCurrent && !isNew && shown ? shown : all.pick(mask);
  }
}
