// All photos of the library, and how the page gets to know them. Outside of
// React, like `Editor`, because the grid reads thousands of them directly.
//
// 1. The list on this device is shown at once, whatever the login says.
// 2. Then only the changes since then are fetched. That happens again whenever
//    someone comes back to the page.
// 3. Without a list, the newest photos come first and are shown. The others
//    follow in the background, after the first thumbnails.
import type { AppError } from '../../../shared/errors.ts';
import {
  type Changes,
  type FirstBatch,
  type ListedPhoto,
  type PhotoBatch,
  type PhotoFields,
  type PhotoRow,
  thumbnailPath,
} from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { cloud, tryApi, tryCheckLogin } from '../cloud/api.ts';
import { clock } from '../page.ts';
import { Store, useStore } from '../store.ts';
import { nameOf, type ShownLook } from '../sync/look.ts';
import { type SavedLibrary, tryReadLibrary, tryRemoveLibrary, trySaveLibrary } from './cache.ts';
import { type Months, monthsMissing } from './layout.ts';
import { isListKept, LIST_KEPT, setListKept } from './list-kept.ts';
import { PhotoList, rowFlagsOf, type SavedList } from './photo-list.ts';

/**
 * A photo whose files are still on this device. Use the id that the server has
 * answered as soon as there is one, then it is the same photo in the list.
 */
export interface LocalPhoto {
  id: string;
  /** Local time, see shared/library.ts. */
  takenAt: number;
  ratio: number | null;
  color: number | null;
  name: string;
  displayable: boolean;
  thumbnail: Blob | null;
  state: 'waiting' | 'failed';
}

/** How much of what the server has said a list contains. */
export interface Position {
  library: string;
  change: number;
  /**
   * On the clock of this device: when the list was begun, or when the server
   * has said this. The only order between databases, when one was put back.
   */
  time: number;
}
/**
 * What this device has changed and a list at this position does not have yet,
 * by the id. Null: the list does not say what it has.
 */
export type OwnValues = (at: Position | null) => ReadonlyMap<string, Partial<PhotoFields>>;

interface State {
  /** Null until there is something to show. */
  list: PhotoList | null;
  /** The months whose photos have not arrived yet. */
  missing: Months;
  /** Every photo is in the list, with its marks. Otherwise, counting some of them says little. */
  isComplete: boolean;
  /** Not when an older version of the page has saved it. */
  hasMarks: boolean;
  /** Why the last attempt to get photos or changes has failed. */
  error: AppError | null;
  /**
   * The server has said during this visit that the list is complete, and
   * nothing has failed since. Until then, other devices may have added photos.
   */
  confirmed: boolean;
  local: ReadonlyMap<string, LocalPhoto>;
  /** How photos look that were edited in this tab, until the server shows it too. */
  looks: ReadonlyMap<string, ShownLook>;
  /** Photos that are not backed up, and this device can do nothing for them. */
  waitingElsewhere: number;
}

const NOTHING: State = {
  ...{ list: null, missing: [], isComplete: false, hasMarks: false },
  ...{ error: null, confirmed: false },
  ...{ local: new Map(), looks: new Map(), waitingElsewhere: 0 },
};

/** What the server has said about a photo before this tab has shown its own look. */
interface Shown {
  thumbnail: string | null;
  edited: boolean;
}
interface OwnLook {
  look: ShownLook;
  url: string;
  /** Null while the list does not have the photo. */
  before: Shown | null;
  /** Thumbnails of this tab that came before it. The server may still get to them. */
  earlier: ReadonlySet<string>;
}

/** If the thumbnails never arrive, the other photos should. */
const LONGEST_WAIT = 5000;

/** Everything around it that a test replaces. */
export interface LibrarySurroundings {
  tryRead(): Promise<Result<SavedLibrary | null>>;
  trySave(saved: SavedLibrary, isNew: boolean): Promise<Result<boolean>>;
  tryRemove(): Promise<Result<null>>;
  /** Whether this device has a list. All tabs know it. */
  isKept(): boolean;
  setKept(isKept: boolean): void;
  /** Someone comes back to the page, or another tab has logged out. */
  onReturn(work: () => void): void;
  /** The network is back. */
  onOnline(work: () => void): void;
  now(): number;
}

const browser: LibrarySurroundings = {
  tryRead: tryReadLibrary,
  trySave: trySaveLibrary,
  tryRemove: tryRemoveLibrary,
  isKept: isListKept,
  setKept: setListKept,
  onReturn: (work) => {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') work();
    });
    // Another tab has logged out.
    addEventListener('storage', ({ key, newValue }) => {
      if (key === LIST_KEPT && newValue === null) work();
    });
    // The browser has kept this page as it was when someone left it.
    addEventListener('pageshow', ({ persisted }) => {
      if (persisted) work();
    });
  },
  onOnline: (work) => addEventListener('online', work),
  now: () => clock.now(),
};

const copyOf = (first: FirstBatch, now: number): SavedLibrary => ({
  copy: crypto.randomUUID(),
  since: now,
  library: first.library,
  change: first.change,
  next: first.next,
  months: first.months,
  list: PhotoList.empty.with(first.photos).save(),
});

const positionOf = ({ library, change, since, list }: SavedLibrary): Position | null =>
  // An older page has left out some of what it was told.
  PhotoList.hasAllFields(list) ? { library, change, time: since } : null;

function shownIn(saved: SavedList, id: string): Shown | null {
  const list = PhotoList.restore(saved);
  const index = list.indexOf(id);
  return index < 0 ? null : list.at(index);
}

const toRow = (photo: LocalPhoto): PhotoRow => [
  photo.id,
  photo.takenAt,
  photo.ratio && Math.round(photo.ratio * 1000),
  photo.color,
  null,
  1 + (photo.displayable ? 0 : 2),
  // Like the server, which only sends it when there is nothing to look at.
  photo.thumbnail ? undefined : photo.name,
];

export class Library {
  readonly store = new Store<State>(NOTHING);
  readonly #around: LibrarySurroundings;
  /** What the server has, without the photos that only this device knows. */
  #saved: SavedLibrary | null = null;
  #savedAt: Position | null = null;
  #ownValues: OwnValues = () => new Map();
  #refreshing: Promise<void> | null = null;
  /** Changes with every logout, so that what is still running then stops. */
  #visit = 0;
  #isKept = false;
  /** How often the server has said something new about a photo. */
  readonly #revisions = new Map<string, number>();
  /** Of the local thumbnails. */
  readonly #urls = new Map<string, { blob: Blob; url: string }>();
  readonly #looks = new Map<string, OwnLook>();
  #isShown = false;
  readonly #firstScreen = Promise.withResolvers<void>();

  constructor(around = browser) {
    this.#around = around;
  }

  get state(): State {
    return this.store.get();
  }

  /** False when everything has arrived and is saved, as far as this page knows. */
  get isRefreshing(): boolean {
    return this.#refreshing !== null;
  }

  /** Of the list on the screen. Null when there is none, or when it is from an older page. */
  get shownAt(): Position | null {
    return this.#saved && positionOf(this.#saved);
  }
  /** The same for the list that this device keeps, which the next visit begins with. */
  get savedAt(): Position | null {
    return this.#savedAt;
  }

  /** Call it once. Waits for `ready` before it shows something. */
  async start(ready?: Promise<unknown>): Promise<void> {
    this.#around.onReturn(() => this.#returned());
    // A request that still runs may be one that the old network has lost.
    this.#around.onOnline(() => void this.refreshAgain());
    cloud.subscribe(() => {
      if (cloud.get().state === 'logged-in' && !this.state.list) void this.refresh();
    });

    const [saved] = await Promise.all([this.#around.tryRead(), ready]);
    if (saved.ok && saved.value && this.#around.isKept()) {
      this.#isKept = true;
      this.#savedAt = positionOf(saved.value);
      this.#show(saved.value);
    }
    await this.refresh();
  }

  /**
   * Goes up when a photo has changed, also when that is nothing the list shows,
   * such as its preview.
   */
  revisionOf = (id: string): number => this.#revisions.get(id) ?? 0;

  /** Unlike `refresh`, it does not join a request that may be too old already. */
  refreshAgain = async (): Promise<void> => {
    await this.#refreshing;
    await this.refresh();
  };

  #returned(): void {
    // It may have been hours.
    this.store.set({ confirmed: false });
    if (this.#isKept && !this.#around.isKept()) {
      this.#forget();
      cloud.set({ state: 'login', expired: false, isAsked: false });
    } else if (cloud.get().expired) {
      // Another tab may have logged in. If not, the question stays.
      void tryCheckLogin().then(() => {});
    } else {
      void this.refresh();
    }
  }

  /** Fetches what is new. Only one at a time; a second call joins the first. */
  refresh = (): Promise<void> => {
    if (this.#refreshing) return this.#refreshing;
    const refreshing = this.#update().finally(() => {
      // After a logout, there may already be another one.
      if (this.#refreshing === refreshing) this.#refreshing = null;
    });
    this.#refreshing = refreshing;
    return refreshing;
  };

  async #update(): Promise<void> {
    const visit = this.#visit;
    // The changes would only say something about photos that have changed since.
    const isUsable = this.#saved !== null && PhotoList.hasAllFields(this.#saved.list);
    let result = await (isUsable ? this.#tryCatchUp(visit) : this.#tryStartOver(visit));
    if (!result.ok && result.error.code === 'LIST_OUTDATED' && visit === this.#visit) {
      // What is on the screen stays until the new list is there.
      result = await this.#tryStartOver(visit);
    }
    if (visit !== this.#visit) return;
    this.store.set({ error: result.ok ? null : result.error, confirmed: result.ok });
  }

  async #tryStartOver(visit: number): Promise<Result<null>> {
    const first = await tryApi<FirstBatch>('/api/photos');
    if (!first.ok) return first;
    if (visit !== this.#visit) return ok(null);
    this.#show(copyOf(first.value, this.#around.now()));
    await this.#save(true);
    return this.#tryCatchUp(visit);
  }

  async #tryCatchUp(visit: number): Promise<Result<null>> {
    if (this.#saved?.next) {
      const late = new Promise((resolve) => setTimeout(resolve, LONGEST_WAIT));
      await Promise.race([this.afterFirstScreen, late]);
    }
    for (;;) {
      const saved = this.#saved;
      if (visit !== this.#visit || !saved) return ok(null);
      if (saved.next) {
        const batch = await tryApi<PhotoBatch>(
          `/api/photos?before=${encodeURIComponent(saved.next)}`,
          { priority: 'low' },
        );
        if (!batch.ok) return batch;
        const { photos, next } = batch.value;
        await this.#replace(visit, { next }, photos);
      } else {
        const changes = await tryApi<Changes>(
          `/api/photos/changes?after=${saved.change}&library=${encodeURIComponent(saved.library)}`,
        );
        if (!changes.ok) return changes;
        const { photos, change, more } = changes.value;
        for (const [id] of photos) this.#revisions.set(id, this.revisionOf(id) + 1);
        if (change !== saved.change) await this.#replace(visit, { change }, photos);
        if (!more) return ok(null);
      }
    }
  }

  async #replace(
    visit: number,
    progress: Partial<SavedLibrary>,
    rows: Changes['photos'],
  ): Promise<void> {
    if (visit !== this.#visit || !this.#saved) return;
    const list = PhotoList.restore(this.#saved.list).with(rows).save();
    this.#show({ ...this.#saved, ...progress, list });
    await this.#save(false);
  }

  async #save(isNew: boolean): Promise<void> {
    const visit = this.#visit;
    const saved = this.#saved;
    if (!saved) return;
    const result = await this.#around.trySave(saved, isNew);
    if (visit !== this.#visit) {
      // The logout came while it was being written.
      if (isNew) void this.#around.tryRemove().then(() => {});
      return;
    }
    if (!result.ok) return console.warn(result.error);
    // Another tab was faster, and looks after it.
    if (!result.value) return;
    this.#savedAt = positionOf(saved);
    this.#around.setKept(true);
    this.#isKept = true;
  }

  #show(saved: SavedLibrary): void {
    this.#saved = saved;
    this.#merge();
  }

  /** Puts the photos of this device between the others. */
  #merge(local = this.state.local): void {
    if (!this.#saved) return this.store.set({ local });
    const { list, months, next } = this.#saved;
    const theirs = PhotoList.restore(list);
    const mine: LocalPhoto[] = [];
    const both: number[] = [];
    for (const photo of local.values()) {
      const index = theirs.indexOf(photo.id);
      if (index < 0) mine.push(photo);
      else both.push(index);
    }
    this.#dropOldLooks(theirs);
    // The server may know the photo, but not yet the file that waits here.
    const all = theirs.withWaiting(both).with(mine.map(toRow));
    const hasMarks = PhotoList.hasAllFields(list);
    this.store.set({
      list: all.with(this.#rowsWithLooks(all)).withFields(this.#ownValues(positionOf(this.#saved))),
      looks: new Map([...this.#looks].map(([id, { look }]) => [id, look])),
      missing: next ? monthsMissing(theirs, months) : [],
      isComplete: next === null && hasMarks,
      hasMarks,
      local,
      waitingElsewhere: theirs.countWaiting((id) => local.has(id)),
    });
  }

  /** Asks again whenever the list is new. */
  layOver(values: OwnValues): void {
    this.#ownValues = values;
    this.showOwnValues();
  }
  /** They have changed. */
  showOwnValues(): void {
    if (this.#saved) this.#merge();
  }

  /** All photos that are still on their way to the cloud. Replaces the last ones. */
  setLocal(photos: readonly LocalPhoto[]): void {
    const local = new Map(photos.map((photo) => [photo.id, photo]));
    for (const [id, { blob, url }] of this.#urls) {
      if (local.get(id)?.thumbnail === blob) continue;
      URL.revokeObjectURL(url);
      this.#urls.delete(id);
    }
    this.#merge(local);
  }

  /**
   * Someone has just edited the photo here. The library shows it at once, and
   * everyone else when it has arrived in the cloud. Null: what the server says.
   */
  showLook(id: string, look: ShownLook | null): void {
    const last = this.#looks.get(id);
    const now = this.#saved && shownIn(this.#saved.list, id);
    if (!look || (look.isOriginal && now && !now.edited)) {
      this.#dropLook(id);
      this.#merge();
      return;
    }
    const earlier = new Set(last && [...last.earlier, nameOf(last.look.thumbnail)]);
    const before = last?.before ?? now;
    this.#dropLook(id);
    const url = URL.createObjectURL(look.thumbnail.blob);
    this.#looks.set(id, { look, url, before, earlier });
    this.#merge();
  }

  #dropLook(id: string): void {
    const own = this.#looks.get(id);
    if (own) URL.revokeObjectURL(own.url);
    this.#looks.delete(id);
  }

  /** The server shows the same by now, or something newer from another device. */
  #dropOldLooks(theirs: PhotoList): void {
    for (const [id, own] of this.#looks) {
      const now = shownIn(theirs.save(), id);
      if (!now) continue;
      const hasArrived = now.edited && now.thumbnail === nameOf(own.look.thumbnail);
      const { thumbnail, edited } = own.before ?? now;
      const isAsBefore = now.edited === edited && (!edited || now.thumbnail === thumbnail);
      // Not the last one that this tab has sent.
      const isEarlier = now.edited && own.earlier.has(now.thumbnail ?? '');
      if (!hasArrived && (isAsBefore || isEarlier)) own.before = now;
      else this.#dropLook(id);
    }
  }

  #rowsWithLooks(list: PhotoList): PhotoRow[] {
    return [...this.#looks].flatMap(([id, { look }]): PhotoRow[] => {
      const index = list.indexOf(id);
      if (index < 0) return [];
      const { takenAt, backedUp, ...marks } = list.at(index);
      const { thumbnail, ratio, color } = look;
      const flags = (backedUp ? 0 : 1) + 4 + rowFlagsOf(marks);
      return [[id, takenAt, Math.round(ratio * 1000), color, nameOf(thumbnail), flags]];
    });
  }

  /** The address of a thumbnail, or null when there is none yet. */
  thumbnailOf({
    id,
    thumbnail,
    edited,
  }: Pick<ListedPhoto, 'id' | 'thumbnail' | 'edited'>): string | null {
    const own = this.#looks.get(id);
    if (own) return own.url;
    // What waits for its upload was not edited when it was imported.
    const blob = edited ? null : this.state.local.get(id)?.thumbnail;
    if (!blob) return thumbnail && thumbnailPath(id, thumbnail);
    let known = this.#urls.get(id);
    if (!known) {
      known = { blob, url: URL.createObjectURL(blob) };
      this.#urls.set(id, known);
    }
    return known.url;
  }

  /** For everything that is not needed for the first thumbnails. */
  readonly afterFirstScreen = this.#firstScreen.promise;
  /** The grid says when the thumbnails that someone sees first are there. */
  firstScreenShown(): void {
    if (!this.#isShown) performance.mark('first-screen');
    this.#isShown = true;
    this.#firstScreen.resolve();
  }

  /**
   * After the logout, nobody else at this browser may see the list. Files that
   * wait for their upload are not part of it: they are the only copy, so
   * whoever keeps them has to keep them, see `LocalPhoto`.
   */
  async clear(): Promise<void> {
    this.#forget();
    this.#around.setKept(false);
    const result = await this.#around.tryRemove();
    if (!result.ok) console.warn(result.error);
  }

  #forget(): void {
    this.#visit++;
    this.#saved = null;
    this.#savedAt = null;
    this.#isKept = false;
    this.#refreshing = null;
    for (const { url } of this.#urls.values()) URL.revokeObjectURL(url);
    this.#urls.clear();
    for (const id of this.#looks.keys()) this.#dropLook(id);
    this.#revisions.clear();
    this.store.set(NOTHING);
  }
}

/** There is one for the page. */
export const library = new Library();
export const useLibrary = <S>(select: (state: State) => S): S => useStore(library.store, select);
