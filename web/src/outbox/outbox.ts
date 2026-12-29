// What someone says about photos: first on the screen, then on this device,
// then in the cloud, see sender.ts.
//
// - For each photo and field, only the last value is kept.
// - A value lies over the list of the library until a list has it. When the
//   cloud has taken it, its answer says which change that is, so nothing on the
//   screen goes back in between, whatever else arrives first.
// - It leaves this device when the list that is saved here has it. Otherwise a
//   reload would show the old one.
// - All tabs have all of it in memory. One that hears of a change reads again.
// - An imported photo may get another id when the cloud hears of it. What was
//   said about it then belongs to that one, unless this device has already said
//   something else about that photo.
import type { PhotoFields, PhotoUpdate } from '../../../shared/library.ts';
import type { Result } from '../../../shared/result.ts';
import type { Library, Position } from '../library/library.ts';
import { newIds, notAnnounced, type Queued } from '../library/queued.ts';
import type { Clock } from '../page.ts';
import type { Field, OutboxStore, OwnValue, OwnValues, Records } from './records.ts';

/** When the device could not store something. */
const RETRY_MS = 5000;

/** Between the tabs of this browser. `covered`: lists from there on have what is gone now. */
export interface OutboxMessage {
  covered: Position | null;
  /** See `onTooLate`. Someone may look at another tab than the one that sends. */
  tooLate?: number;
}

export interface OutboxSurroundings {
  store: OutboxStore;
  library: Pick<Library, 'layOver' | 'showOwnValues' | 'shownAt' | 'savedAt' | 'store'>;
  /** The files on their way to the cloud. */
  queue: Queued & { readonly isRead: boolean; subscribe(listener: () => void): void };
  channel: {
    post(message: OutboxMessage): void;
    listen(work: (message: OutboxMessage) => void): void;
  };
  /** Whether the browser asks before it closes the page. */
  holdPage: (isHeld: boolean) => void;
  /** Something can be lost. For the first time since something was stored. */
  onStorageFailed: () => void;
  /** So many photos did not come back from the trash, because they are erased. */
  onTooLate: (photos: number) => void;
  newWrite: () => string;
  clock: Clock;
}

/** What to send of one photo. */
export interface Part {
  update: PhotoUpdate;
  /** For the answer. */
  writes: { readonly [field in Field]?: string };
}

/** Has to give the same result every time, because it runs here and in the store. */
interface Change {
  ids: readonly string[];
  apply: (records: Records) => void;
  covered?: Position;
  tooLate?: number;
}

const entriesOf = (values: OwnValues) => Object.entries(values) as [Field, OwnValue][];
function put(records: Records, id: string, entries: readonly [Field, OwnValue][]): void {
  if (entries.length === 0) records.delete(id);
  else records.set(id, Object.fromEntries(entries));
}
/** Goes through the values of these photos. Null removes one. */
function changeEach(
  records: Records,
  ids: readonly string[],
  change: (value: OwnValue, field: Field, id: string) => OwnValue | null,
): void {
  for (const id of ids) {
    const entries = entriesOf(records.get(id) ?? {});
    const changed = entries.flatMap(([field, value]): [Field, OwnValue][] => {
      const next = change(value, field, id);
      return next ? [[field, next]] : [];
    });
    put(records, id, changed);
  }
}

/**
 * When a database was put back, the numbers of the two have nothing to do with
 * each other. A list that was begun later has what is left, and one from before
 * has nothing of it.
 */
const isIn = (at: Position | null, { sent }: Pick<OwnValue, 'sent'>): boolean =>
  at !== null &&
  sent !== null &&
  (at.library === sent.library ? at.change >= sent.change : at.time >= sent.time);

const hasUnsent = (values: OwnValues) => entriesOf(values).some(([, { sent }]) => !sent);

export class Outbox {
  readonly #around: OutboxSurroundings;
  /** As it will be in the store. */
  #records: Records = new Map();
  /**
   * Another tab has removed them, but the list of this one is older. Without
   * `sent`, its message about them has not arrived yet.
   */
  readonly #leaving: Records = new Map();
  /** From the last message. */
  #covered: Position | null = null;
  /** Not in the store yet, in this order. */
  readonly #changes: Change[] = [];
  /** Photos that were imported here, with the ids that they have now. */
  readonly #newIds = new Map<string, string>();
  /** The store has something that this tab does not know. */
  #isStale = true;
  #isBusy = false;
  #hasWarned = false;
  #cancelRetry: () => void = () => {};
  readonly #listeners = new Set<() => void>();

  constructor(around: OutboxSurroundings) {
    this.#around = around;
  }

  /** Call it once. Resolves when it is known what waits here. */
  async start(): Promise<void> {
    const { channel, library, queue } = this.#around;
    channel.listen(({ covered, tooLate }) => {
      if (tooLate) this.#around.onTooLate(tooLate);
      this.#covered = covered ?? this.#covered;
      this.#isStale = true;
      void this.#store();
    });
    queue.subscribe(() => {
      // Something may be announced now, and can be sent.
      if (!this.#followIds() && this.#records.size > 0) this.#tellListeners();
    });
    library.layOver(this.#valuesAfter);
    library.store.subscribe(() => this.#clean());
    await this.#store();
  }

  /** What waits here, or can be sent now, may be different. */
  subscribe(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** The photos about which the cloud has not heard everything. */
  countUnsent = (): number => [...this.#records.values()].filter(hasUnsent).length;

  /** Whether the cloud has not heard everything about these. */
  hasUnsent = (ids: readonly string[]): boolean =>
    ids.some((id) => hasUnsent(this.#records.get(this.idOf(id)) ?? {}));

  /** The id that a photo has by now. */
  idOf = (id: string): string => this.#newIds.get(id) ?? id;

  /** What someone has said here, as long as this device keeps it. */
  valuesOf = (id: string): Partial<PhotoFields> => this.#valuesAfter(null).get(id) ?? {};

  /** What someone has just said. The values have to be new ones. */
  set(values: ReadonlyMap<string, Partial<PhotoFields>>): void {
    const write = this.#around.newWrite();
    const said = [...values].map(([id, fields]) => {
      const own = Object.entries(fields).map(([field, value]) => [
        field,
        { value, write, sent: null },
      ]) as [Field, OwnValue][];
      return [this.idOf(id), own] as const;
    });
    this.#change({
      ids: said.map(([id]) => id),
      apply: (records) => {
        for (const [id, own] of said)
          put(records, id, [...entriesOf(records.get(id) ?? {}), ...own]);
      },
    });
  }

  /** What to send next, up to `limit` photos. */
  nextParts(limit: number): Part[] {
    const parts: Part[] = [];
    let waiting: ReadonlySet<string> | null = null;
    for (const [id, values] of this.#records) {
      if (parts.length === limit) break;
      const unsent = entriesOf(values).filter(([, { sent }]) => !sent);
      if (unsent.length === 0) continue;
      const { queue, library } = this.#around;
      // The cloud would say that it has no such photo.
      if (!queue.isRead && (library.store.get().list?.indexOf(id) ?? -1) < 0) continue;
      waiting ??= notAnnounced(queue);
      if (waiting.has(id)) continue;
      const pick = <T>(of: (value: OwnValue) => T) =>
        Object.fromEntries(unsent.map(([field, value]) => [field, of(value)]));
      parts.push({
        update: { id, ...pick(({ value }) => value) },
        writes: pick(({ write }) => write),
      });
    }
    return parts;
  }

  /** The cloud has taken them. What was said after that still has to be sent. */
  taken(parts: readonly Part[], sent: Position, unknown: readonly string[]): void {
    const writes = new Map(parts.map((part) => [part.update.id, part.writes]));
    const gone = new Set(unknown);
    const ids = [...writes.keys()];
    // Not when they have been deleted again since then.
    const tooLate = parts.filter(
      ({ update: { id, trashed }, writes }) =>
        gone.has(id) &&
        trashed === false &&
        this.#records.get(id)?.trashed?.write === writes.trashed,
    ).length;
    // Otherwise the screen shows the same as before. After thousands of marks,
    // drawing it for each request would keep a phone busy.
    const { shownAt } = this.#around.library;
    const mayShow = gone.size > 0 || isIn(shownAt, { sent });
    this.#change(
      {
        ids,
        apply: (records) =>
          changeEach(records, ids, (value, field, id) => {
            if (writes.get(id)?.[field] !== value.write) return value;
            return gone.has(id) ? null : { ...value, sent };
          }),
        ...{ covered: sent, tooLate },
      },
      mayShow,
    );
    if (tooLate > 0) this.#around.onTooLate(tooLate);
  }

  /** For the library, which puts these over its list. */
  readonly #valuesAfter = (at: Position | null): Map<string, Partial<PhotoFields>> => {
    const shown = new Map<string, Partial<PhotoFields>>();
    for (const records of [this.#leaving, this.#records]) {
      for (const [id, values] of records) {
        const own = entriesOf(values).filter(([, value]) => !isIn(at, value));
        if (own.length === 0) continue;
        const fields = Object.fromEntries(own.map(([field, { value }]) => [field, value]));
        shown.set(id, { ...shown.get(id), ...fields });
      }
    }
    // The library may still call the photo what it was called here.
    for (const [before, id] of this.#newIds) {
      const values = shown.get(id);
      if (values) shown.set(before, values);
    }
    return shown;
  };

  /** `isVisible`: the photos may look different after it. */
  #change(change: Change, isVisible = true): void {
    change.apply(this.#records);
    this.#changes.push(change);
    if (isVisible) this.#tell();
    void this.#store();
  }

  #tell(): void {
    this.#around.library.showOwnValues();
    this.#tellListeners();
  }
  #tellListeners(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Removes what the lists have. */
  #clean(): void {
    const { shownAt, savedAt } = this.#around.library;
    changeEach(this.#leaving, [...this.#leaving.keys()], (value) =>
      isIn(shownAt, value) ? null : value,
    );
    if (!savedAt) return;
    const ids = [...this.#records]
      .filter(([, values]) => entriesOf(values).some(([, value]) => isIn(savedAt, value)))
      .map(([id]) => id);
    if (ids.length === 0) return;
    const apply = (records: Records) =>
      changeEach(records, ids, (value) => (isIn(savedAt, value) ? null : value));
    // What is on the screen is at least as new as what is saved.
    this.#change({ ids, apply, covered: savedAt }, false);
  }

  /** Moves what was said about an import. Returns whether there was something. */
  #followIds(): boolean {
    for (const [before, id] of newIds(this.#around.queue)) this.#newIds.set(before, id);
    const moved = [...this.#newIds].filter(([before]) => this.#records.has(before));
    if (moved.length === 0) return false;
    this.#change({
      ids: moved.flat(),
      apply: (records) => {
        for (const [before, id] of moved) {
          const values = entriesOf(records.get(before) ?? {});
          const own = records.get(id) ?? {};
          // What the cloud has already is older than what still waits.
          const wins = ([field, { sent }]: [Field, OwnValue]) =>
            !own[field] || (own[field].sent && !sent);
          put(records, id, [...entriesOf(own), ...values.filter(wins)]);
          records.delete(before);
        }
      },
    });
    return true;
  }

  /** Reads what is new and writes what is not stored yet, one after the other. */
  async #store(): Promise<void> {
    if (this.#isBusy) return;
    this.#isBusy = true;
    this.#cancelRetry();
    this.#hold();
    const { store, channel, clock } = this.#around;
    let isFine = true;
    while (isFine && (this.#isStale || this.#changes[0])) {
      const [change] = this.#changes;
      if (this.#isStale) {
        this.#isStale = false;
        const read = await store.tryRead();
        isFine = this.#check(read);
        if (read.ok) this.#take(read.value);
        else this.#isStale = true;
      } else if (change) {
        isFine = this.#check(await store.tryChange(change.ids, change.apply));
        if (!isFine) break;
        this.#changes.shift();
        const { covered = null, tooLate } = change;
        channel.post({ covered, ...(tooLate && { tooLate }) });
      }
    }
    this.#isBusy = false;
    this.#hold();
    if (!isFine) this.#cancelRetry = clock.after(RETRY_MS, () => void this.#store());
  }

  #check(result: Result<unknown>): boolean {
    if (!result.ok) {
      console.warn(result.error);
      if (this.isHeld && !this.#hasWarned) {
        this.#hasWarned = true;
        this.#around.onStorageFailed();
      }
    } else {
      this.#hasWarned = false;
    }
    return result.ok;
  }

  /** Closing the page would lose something. */
  #hold(): void {
    this.#around.holdPage(this.isHeld);
  }
  get isHeld(): boolean {
    return this.#changes.length > 0 && this.countUnsent() > 0;
  }

  /** What the store has now, also from other tabs. */
  #take(stored: Records): void {
    for (const { apply } of this.#changes) apply(stored);
    for (const [id, values] of this.#records) {
      const now = stored.get(id);
      const gone = entriesOf(values).filter(([field]) => !now?.[field]);
      const leaving = entriesOf(this.#leaving.get(id) ?? {});
      if (gone.length > 0) put(this.#leaving, id, [...leaving, ...gone]);
    }
    const covered = this.#covered;
    this.#covered = null;
    if (covered) {
      changeEach(this.#leaving, [...this.#leaving.keys()], (value) => ({
        ...value,
        sent: value.sent ?? covered,
      }));
    }
    this.#records = stored;
    // Another tab may not know the new ids yet.
    if (!this.#followIds()) this.#tell();
  }
}
