// All photos of the library, and how the page gets to know them. Outside of
// React, like `Editor`, because the grid reads thousands of them directly.
//
// 1. The list on this device is shown at once, whatever the login says.
// 2. Then only the changes since then are fetched. That happens again whenever
//    someone comes back to the page.
// 3. Without a list, the newest photos come first and are shown. The others
//    follow in the background, after the first thumbnails.
//
// The trash is a list of its own, which comes last. From then on, both go on
// together, so a photo that moves is never in both or in none. What someone has
// done here lies over both.
import { AppError } from '../../../shared/errors.ts';
import {
  type Changes,
  type FirstBatch,
  type FirstTrashBatch,
  isDeleted,
  type ListedPhoto,
  type PhotoBatch,
  type PhotoFields,
  type PhotoRow,
  thumbnailPath,
  type TrashBatch,
  type TrashChanges,
} from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { DAYS_IN_TRASH, daysLeft } from '../../../shared/trash.ts';
import { cloud, tryApi, tryCheckLogin } from '../cloud/api.ts';
import { clock } from '../page.ts';
import { Store, useStore } from '../store.ts';
import { isStored, nameOf, type OwnLook } from '../sync/look.ts';
import {
  type SavedLibrary,
  type SavedTrash,
  tryReadLibrary,
  tryRemoveLibrary,
  trySaveLibrary,
} from './cache.ts';
import { UNKNOWN_DAYS } from './dates.ts';
import { type Months, monthsMissing } from './layout.ts';
import { isListKept, LIST_KEPT, setListKept } from './list-kept.ts';
import { PhotoList, rowFlagsOf } from './photo-list.ts';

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

/** Another list of the same library, which goes on together with this one. */
export interface Companion {
  /** Until it has everything up to this change. */
  tryFollow(library: string, change: number): Promise<Result<null>>;
  /** Someone has logged out. */
  forget(): void;
}

interface State {
  /** Null until there is something to show. */
  list: PhotoList | null;
  /** The months whose photos have not arrived yet. */
  missing: Months;
  /** Every photo is in the list, with its marks. Otherwise, counting some of them says little. */
  isComplete: boolean;
  /** Not when an older version of the page has saved it. */
  hasMarks: boolean;
  /** What is in the trash, as far as this device knows. Its groups are the days that are left. */
  trash: PhotoList;
  /** The cloud has said what is in it. */
  isTrashKnown: boolean;
  /** Of all originals. Only the cloud says it, so one that was just deleted is missing. */
  trashBytes: ReadonlyMap<string, number>;
  /** Why the last attempt to get photos or changes has failed. */
  error: AppError | null;
  /**
   * The server has said during this visit that the list is complete, and
   * nothing has failed since. Until then, other devices may have added photos.
   */
  confirmed: boolean;
  local: ReadonlyMap<string, LocalPhoto>;
  /** How photos look that were edited in this tab, until the server shows it too. */
  looks: ReadonlyMap<string, OwnLook>;
  /** Photos that are not backed up, and this device can do nothing for them. */
  waitingElsewhere: number;
}

const NOTHING: State = {
  ...{ list: null, missing: [], isComplete: false, hasMarks: false },
  ...{ trash: PhotoList.empty, isTrashKnown: false, trashBytes: new Map() },
  ...{ error: null, confirmed: false },
  ...{ local: new Map(), looks: new Map(), waitingElsewhere: 0 },
};

/** What the server has said about a photo before this tab has shown its own look. */
interface Shown {
  thumbnail: string | null;
  edited: boolean;
}
interface Laid {
  look: OwnLook;
  url: string;
  /** Null while the list does not have the photo. */
  before: Shown | null;
  /** Thumbnails of this tab that came before it. The server may still get to them. */
  earlier: ReadonlySet<string>;
}

/** If the thumbnails never arrive, the other photos should. */
const LONGEST_WAIT = 5000;
/** How often the list and the trash may end at different numbers. Usually, the second time fits. */
const MAX_ROUNDS = 5;
/** An answer may take this long. Only more than that says something about the clock. */
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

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
  /** Returns how to stop it. */
  after(ms: number, work: () => void): () => void;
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
  after: (ms, work) => clock.after(ms, work),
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

const positionOf = ({ library, change, since, list, trash }: SavedLibrary): Position | null =>
  // An older page has left out some of what it was told.
  PhotoList.hasAllFields(list)
    ? { library, change: Math.min(change, trash?.change ?? change), time: since }
    : null;

const without = (list: PhotoList, ids: readonly string[]): PhotoList =>
  list.with(ids.map((id) => [id]));
/** The two lists after some photos have moved from one to the other. */
function move(from: PhotoList, to: PhotoList, ids: readonly string[]): [PhotoList, PhotoList] {
  const indexes = from.indexesOf(ids).filter((index) => index >= 0);
  if (indexes.length === 0) return [from, to];
  const rows = indexes.map((index) => from.row(index));
  return [without(from, ids), to.with(rows)];
}

/** Both, as the server says. The one that is newer is right about a photo that is in both. */
function restoreBoth({ list, change, trash }: SavedLibrary): [PhotoList, PhotoList] {
  const photos = PhotoList.restore(list);
  if (!trash) return [photos, PhotoList.empty];
  const trashed = PhotoList.restore(trash.list);
  if (trash.change === change) return [photos, trashed];
  const ids = Array.from({ length: trashed.length }, (_, index) => trashed.id(index));
  if (trash.change > change) return [without(photos, ids), trashed];
  const places = photos.indexesOf(ids);
  return [
    photos,
    without(
      trashed,
      ids.filter((_, index) => (places[index] ?? -1) >= 0),
    ),
  ];
}

function withTrashChanges(trash: SavedTrash, { photos, change }: TrashChanges): SavedTrash {
  const bytes = new Map(trash.bytes);
  const ends = new Map(trash.ends);
  let hasEnds = trash.ends !== undefined;
  for (const [row, amount, end] of photos) {
    bytes.delete(row[0]);
    ends.delete(row[0]);
    if (isDeleted(row)) continue;
    bytes.set(row[0], amount);
    if (end === undefined) hasEnds = false;
    else ends.set(row[0], end);
  }
  const list = PhotoList.restore(trash.list).with(photos.map(([row]) => row));
  return { change, list: list.save(), bytes, ...(hasEnds && { ends }) };
}

function shownIn(id: string, ...lists: readonly PhotoList[]): Shown | null {
  for (const list of lists) {
    const index = list.indexOf(id);
    if (index >= 0) return list.at(index);
  }
  return null;
}

/** For the next changes. */
const since = ({ library }: SavedLibrary, change: number): string =>
  `?after=${change}&library=${encodeURIComponent(library)}`;

const outdated = (message = 'another library by now'): Result<never> =>
  failed(new AppError({ code: 'LIST_OUTDATED', stage: 'library', message }));
/** Asking again would go on forever. */
const stuck = () => outdated('there is more, but it does not come');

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
  readonly #looks = new Map<string, Laid>();
  /** When less days are left of some photo, for the clock of this device. */
  #nextDay = Infinity;
  /** Someone looks at the trash. */
  #isWatched = false;
  #cancelDay: () => void = () => {};
  #companion: Companion | null = null;
  readonly #goneListeners = new Set<(ids: readonly string[]) => void>();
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
    this.#countDays();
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
    const followed = result.ok ? await this.#tryLead() : result;
    if (visit !== this.#visit) return;
    this.store.set({ error: followed.ok ? null : followed.error, confirmed: result.ok });
  }

  /** Call it before `start`. */
  goWith(companion: Companion): void {
    this.#companion = companion;
  }
  async #tryLead(): Promise<Result<null>> {
    const saved = this.#saved;
    if (!saved || !this.#companion) return ok(null);
    return this.#companion.tryFollow(saved.library, saved.change);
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
      // The other photos take a while. If this fails, it comes again at the end.
      void this.#tryLead().then(() => {});
      const late = new Promise((resolve) => setTimeout(resolve, LONGEST_WAIT));
      await Promise.race([this.afterFirstScreen, late]);
    }
    // What was saved here may not say how long the photos stay. An older Worker
    // does not say it either, and is only asked once.
    let isTrashNew = false;
    for (let rounds = 1; ;) {
      const saved = this.#saved;
      if (visit !== this.#visit || !saved) return ok(null);
      if (saved.next) {
        const batch = await tryApi<PhotoBatch>(
          `/api/photos?before=${encodeURIComponent(saved.next)}`,
          { priority: 'low' },
        );
        if (!batch.ok) return batch;
        const { photos, next } = batch.value;
        if (next === saved.next) return stuck();
        await this.#replace(visit, { next }, photos);
        continue;
      }
      const changes = await tryApi<Changes>(`/api/photos/changes${since(saved, saved.change)}`);
      if (!changes.ok) return changes;
      const { photos, change, more, now } = changes.value;
      const ahead = now === undefined ? saved.ahead : now - this.#around.now();
      const isOtherClock = Math.abs((ahead ?? 0) - (saved.ahead ?? 0)) > MINUTE;
      for (const [id] of photos) this.#revisions.set(id, this.revisionOf(id) + 1);
      const trash = await this.#tryFollowTrash(saved, changes.value);
      if (!trash.ok) return trash;
      if (change !== saved.change || trash.value !== saved.trash || isOtherClock) {
        const progress = {
          ...{ change, ...(ahead !== undefined && { ahead }) },
          ...(trash.value && { trash: trash.value }),
        };
        await this.#replace(visit, progress, photos);
        this.#tellGone(photos);
      }
      if (more && change <= saved.change) return stuck();
      if (more) continue;
      if (trash.value && (trash.value.ends || isTrashNew)) {
        const isTogether = trash.value.change === change;
        // They have nothing more to say, even if their numbers differ.
        const isOver = change === saved.change && trash.value.change === saved.trash?.change;
        if (isTogether || isOver || rounds++ >= MAX_ROUNDS) return ok(null);
        continue;
      }
      const first = await this.#tryStartTrash(visit);
      if (!first.ok) return first;
      isTrashNew = true;
    }
  }

  /** They are neither in the list nor in the trash anymore. */
  onGone(listener: (ids: readonly string[]) => void): void {
    this.#goneListeners.add(listener);
  }
  #tellGone(photos: Changes['photos']): void {
    const trash = this.#saved?.trash;
    // Until the trash is known, they may be in it.
    if (!trash) return;
    const ids = photos.filter(isDeleted).map(([id]) => id);
    const places = PhotoList.restore(trash.list).indexesOf(ids);
    const gone = ids.filter((_, index) => places[index] === -1);
    if (gone.length > 0) for (const listener of this.#goneListeners) listener(gone);
  }

  /** What the trash looks like after these changes of the list. */
  async #tryFollowTrash(
    saved: SavedLibrary,
    { photos, change }: Changes,
  ): Promise<Result<SavedTrash | undefined>> {
    const { trash } = saved;
    if (!trash) return ok(undefined);
    const inTrash = PhotoList.restore(trash.list);
    const isAbout =
      photos.some(isDeleted) ||
      inTrash.indexesOf(photos.map(([id]) => id)).some((index) => index >= 0);
    if (trash.change === saved.change && !isAbout) {
      return ok(change === trash.change ? trash : { ...trash, change });
    }
    for (let now = trash; ;) {
      const path = `/api/trash/changes${since(saved, now.change)}`;
      const changes = await tryApi<TrashChanges>(path);
      if (!changes.ok) return changes;
      const next = withTrashChanges(now, changes.value);
      if (!changes.value.more) return ok(next);
      if (next.change <= now.change) return stuck();
      now = next;
    }
  }

  /** All of it for the first time. */
  async #tryStartTrash(visit: number): Promise<Result<null>> {
    const low = { priority: 'low' } as const;
    const first = await tryApi<FirstTrashBatch>('/api/trash', low);
    if (!first.ok) return first;
    const { change, library } = first.value;
    const photos = [...first.value.photos];
    for (let { next } = first.value; next !== null;) {
      const batch = await tryApi<TrashBatch>(`/api/trash?before=${encodeURIComponent(next)}`, low);
      if (!batch.ok) return batch;
      photos.push(...batch.value.photos);
      if (batch.value.next === next) return stuck();
      ({ next } = batch.value);
    }
    if (visit !== this.#visit || !this.#saved) return ok(null);
    if (library !== this.#saved.library) return outdated();
    const nothing: SavedTrash = {
      ...{ change, list: PhotoList.empty.save(), bytes: new Map(), ends: new Map() },
    };
    const trash = withTrashChanges(nothing, { library, photos, change, more: false });
    await this.#replace(visit, { trash }, []);
    return ok(null);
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

  /** Puts the photos of this device between the others, and what was done here over all. */
  #merge(local = this.state.local): void {
    const saved = this.#saved;
    if (!saved) return this.store.set({ local });
    const { list, months, next, trash } = saved;
    const [theirs, theirTrash] = restoreBoth(saved);
    const isTheirs = (id: string) => theirs.indexOf(id) >= 0 || theirTrash.indexOf(id) >= 0;
    const mine = [...local.values()].filter(({ id }) => !isTheirs(id));
    this.#dropOldLooks(theirs, theirTrash);
    const values = this.#ownValues(positionOf(saved));
    const wants = (trashed: boolean) =>
      [...values].filter(([, own]) => own.trashed === trashed).map(([id]) => id);
    let [photos, trashed] = move(theirs.with(mine.map(toRow)), theirTrash, wants(true));
    [trashed, photos] = move(trashed, photos, wants(false));
    const finish = (all: PhotoList) => {
      // The server may know the photo, but not yet the file that waits here.
      const waiting = all.indexesOf([...local.keys()]).filter((index) => index >= 0);
      const shown = waiting.length > 0 ? all.withWaiting(waiting) : all;
      return shown.with(this.#rowsWithLooks(shown)).withFields(values);
    };
    const hasMarks = PhotoList.hasAllFields(list);
    this.store.set({
      list: finish(photos),
      ...{ trash: this.#groupByDays(finish(trashed), saved, values) },
      isTrashKnown: trash !== undefined,
      trashBytes: trash?.bytes ?? NOTHING.trashBytes,
      looks: new Map([...this.#looks].map(([id, { look }]) => [id, look])),
      missing: next ? monthsMissing(theirs, months) : [],
      isComplete: next === null && hasMarks,
      hasMarks,
      local,
      waitingElsewhere: theirs.countWaiting((id) => local.has(id)),
    });
  }

  #groupByDays(
    list: PhotoList,
    { trash, ahead = 0 }: SavedLibrary,
    values: ReturnType<OwnValues>,
  ): PhotoList {
    const now = this.#around.now() + ahead;
    let next = Infinity;
    const grouped = list.grouped((id) => {
      const end = trash?.ends?.get(id);
      if (end === undefined) {
        // The time begins when the cloud hears that someone has deleted it here.
        return values.get(id)?.trashed && !trash?.bytes.has(id) ? DAYS_IN_TRASH : UNKNOWN_DAYS;
      }
      if (end > now) next = Math.min(next, (end - now) % DAY || DAY);
      return daysLeft(end, now);
    });
    this.#nextDay = this.#around.now() + next;
    this.#planDay();
    return grouped;
  }

  /** Time has passed. */
  #countDays(): void {
    if (this.#saved && this.#around.now() >= this.#nextDay) this.#merge();
  }

  /** The days are right as long as someone looks at the trash. Returns how to stop it. */
  watchDays(): () => void {
    this.#isWatched = true;
    this.#countDays();
    this.#planDay();
    return () => {
      this.#isWatched = false;
      this.#cancelDay();
    };
  }
  #planDay(): void {
    this.#cancelDay();
    if (!this.#isWatched || this.#nextDay === Infinity) return;
    // At most a day, which is not too long for a timer of the browser.
    this.#cancelDay = this.#around.after(this.#nextDay - this.#around.now(), () => {
      this.#countDays();
      // It may have come too early, or someone has set the clock.
      this.#planDay();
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
   * Which file of the photo it is of is decided in file-looks.ts.
   */
  showLook(id: string, look: OwnLook | null): void {
    const last = this.#looks.get(id);
    const now = this.#saved && shownIn(id, ...restoreBoth(this.#saved));
    if (!look || (!isStored(look) && look.isOriginal && now && !now.edited)) {
      this.#dropLook(id);
      this.#merge();
      return;
    }
    const earlier = new Set(last && [...last.earlier, nameOf(last.look.thumbnail)]);
    const before = last?.before ?? now;
    this.#dropLook(id);
    const url = isStored(look)
      ? thumbnailPath(id, look.thumbnail)
      : URL.createObjectURL(look.thumbnail.blob);
    this.#looks.set(id, { look, url, before, earlier });
    this.#merge();
  }

  #dropLook(id: string): void {
    const own = this.#looks.get(id);
    if (own) URL.revokeObjectURL(own.url);
    this.#looks.delete(id);
  }

  /** The server shows the same by now, or something newer from another device. */
  #dropOldLooks(...theirs: PhotoList[]): void {
    for (const [id, own] of this.#looks) {
      const now = shownIn(id, ...theirs);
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
    this.#companion?.forget();
    this.#saved = null;
    this.#savedAt = null;
    this.#isKept = false;
    this.#refreshing = null;
    this.#nextDay = Infinity;
    this.#cancelDay();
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
