// What someone says about photos: first on the screen, then on this device,
// then in the cloud, see sender.ts. Albums have one of their own, in which
// each album is a field of the photo, see albums/own.ts.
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
//   something else about that photo. The same goes for a value that names one.
import type { PhotoFields } from '../../../shared/library.ts';
import type { Result } from '../../../shared/result.ts';
import type { Position } from '../library/library.ts';
import { newIds, notAnnounced, type Queued } from '../library/queued.ts';
import type { Clock } from '../page.ts';
import type { OutboxStore, OwnValue, OwnValues, Records } from './records.ts';

/** When the device could not store something. */
const RETRY_MS = 5000;

/** Between the tabs of this browser. `covered`: lists from there on have what is gone now. */
export interface OutboxMessage {
  covered: Position | null;
  /** See `onTooLate`. Someone may look at another tab than the one that sends. */
  tooLate?: number;
}

/** What a list at this position does not have yet, by the id. Null: nobody knows what it has. */
export type ValuesAfter<F> = (at: Position | null) => ReadonlyMap<string, Partial<F>>;
/** The list of the cloud, over which the values lie. */
export interface Overlaid<F> {
  layOver(values: ValuesAfter<F>): void;
  showOwnValues(): void;
  readonly shownAt: Position | null;
  readonly savedAt: Position | null;
  store: { subscribe(listener: () => void): unknown };
}

export interface OutboxSurroundings<F> {
  store: OutboxStore<F>;
  library: Overlaid<F>;
  /** The list has it, so it cannot be a photo that still waits for its import. */
  isListed: (id: string) => boolean;
  /** These have to be in the cloud before the others. */
  isFirst?: (id: string) => boolean;
  /** The photo that a value names, besides the one it is about. It has to be in the cloud first. */
  photoIn?: (id: string, field: keyof F, value: F[keyof F]) => string | null;
  /** A request is full with so many fields, and not with so many photos. */
  countsFields?: boolean;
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
  /** Someone has to hear it when the cloud has the photo no longer: it did not come back. */
  isReturn: (fields: Partial<F>) => boolean;
  /** So many photos did not come back from the trash, because they are erased. */
  onTooLate: (photos: number) => void;
  newWrite: () => string;
  clock: Clock;
}

/** What to send of one photo. */
export interface Part<F> {
  id: string;
  /** Only those that the cloud does not have. */
  fields: Partial<F>;
  /** For the answer. */
  writes: { readonly [K in keyof F]?: string };
}

/** Has to give the same result every time, because it runs here and in the store. */
interface Change<F> {
  ids: readonly string[];
  apply: (records: Records<F>) => void;
  covered?: Position;
  tooLate?: number;
}

type Entry<F> = [field: keyof F, own: OwnValue<F[keyof F]>];
const entriesOf = <F>(values: OwnValues<F>) => Object.entries(values) as Entry<F>[];
function put<F>(records: Records<F>, id: string, entries: readonly Entry<F>[]): void {
  if (entries.length === 0) records.delete(id);
  else records.set(id, Object.fromEntries(entries) as OwnValues<F>);
}
/** Goes through the values of these photos. Null removes one. */
function changeEach<F>(
  records: Records<F>,
  ids: readonly string[],
  change: (value: Entry<F>[1], field: keyof F, id: string) => Entry<F>[1] | null,
): void {
  for (const id of ids) {
    const entries = entriesOf(records.get(id) ?? NONE);
    const changed = entries.flatMap(([field, value]): Entry<F>[] => {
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

const NONE = {};
const hasUnsent = <F>(values: OwnValues<F>) => entriesOf(values).some(([, { sent }]) => !sent);

export class Outbox<F extends object = PhotoFields> {
  readonly #around: OutboxSurroundings<F>;
  /** As it will be in the store. */
  #records: Records<F> = new Map();
  /**
   * Another tab has removed them, but the list of this one is older. Without
   * `sent`, its message about them has not arrived yet.
   */
  readonly #leaving: Records<F> = new Map();
  /** From the last message. */
  #covered: Position | null = null;
  /** Not in the store yet, in this order. */
  readonly #changes: Change<F>[] = [];
  /** Photos that were imported here, with the ids that they have now. */
  readonly #newIds = new Map<string, string>();
  /** The store has something that this tab does not know. */
  #isStale = true;
  #isBusy = false;
  #hasWarned = false;
  #cancelRetry: () => void = () => {};
  readonly #listeners = new Set<() => void>();

  constructor(around: OutboxSurroundings<F>) {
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
    ids.some((id) => hasUnsent(this.#records.get(this.idOf(id)) ?? NONE));

  /** The id that a photo has by now. */
  idOf = (id: string): string => this.#newIds.get(id) ?? id;

  readonly #photoIn = (id: string, field: keyof F, { value }: Entry<F>[1]): string | null =>
    this.#around.photoIn?.(id, field, value) ?? null;

  /** What someone has said here, as long as this device keeps it. */
  valuesOf = (id: string): Partial<F> => this.#valuesAfter(null).get(id) ?? ({} as Partial<F>);

  /** What someone has just said. The values have to be new ones. */
  set(values: ReadonlyMap<string, Partial<F>>): void {
    const write = this.#around.newWrite();
    const said = [...values].map(([id, fields]) => {
      const own = Object.entries(fields).map(([field, value]) => [
        field,
        { value, write, sent: null },
      ]) as Entry<F>[];
      return [this.idOf(id), own.map((entry) => this.#withNewId(id, entry))] as const;
    });
    this.#change({
      ids: said.map(([id]) => id),
      apply: (records) => {
        for (const [id, own] of said)
          put(records, id, [...entriesOf(records.get(id) ?? NONE), ...own]);
      },
    });
  }

  /** The same when it names no photo that has another id by now. */
  #withNewId(id: string, entry: Entry<F>): Entry<F> {
    const [field, own] = entry;
    const now = this.#newIds.get(this.#photoIn(id, field, own) ?? '');
    // An older tab does not wait with it, and may have sent the one from before.
    return now ? [field, { ...own, value: now as F[keyof F], sent: null }] : entry;
  }

  /** What to send next, up to `limit` photos or fields. */
  nextParts(limit: number): Part<F>[] {
    const { queue, isListed, isFirst, countsFields } = this.#around;
    const parts: Part<F>[] = [];
    let waiting: ReadonlySet<string> | null = null;
    // The cloud would say that it has no such photo.
    const hasToWait = (photo: string): boolean => {
      if (!queue.isRead && !isListed(photo)) return true;
      waiting ??= notAnnounced(queue);
      return waiting.has(photo);
    };
    let room = limit;
    const all = isFirst
      ? [...this.#records].sort(([a], [b]) => Number(isFirst(b)) - Number(isFirst(a)))
      : this.#records;
    for (const [id, values] of all) {
      if (room === 0) break;
      let unsent = entriesOf(values).filter(([field, own]) => {
        const photo = own.sent ? null : this.#photoIn(id, field, own);
        return !own.sent && (photo === null || !hasToWait(photo));
      });
      if (unsent.length === 0) continue;
      if (!isFirst?.(id) && hasToWait(id)) continue;
      // The rest of its fields comes with the next request.
      if (countsFields) unsent = unsent.slice(0, room);
      room -= countsFields ? unsent.length : 1;
      const pick = (of: 'value' | 'write') =>
        Object.fromEntries(unsent.map(([field, own]) => [field, own[of]]));
      parts.push({
        id,
        fields: pick('value') as Partial<F>,
        writes: pick('write') as Part<F>['writes'],
      });
    }
    return parts;
  }

  /**
   * The cloud has taken them, except those that `isUnknown`, because it does not
   * have the photo. What was said after that still has to be sent.
   */
  taken(
    parts: readonly Part<F>[],
    sent: Position,
    isUnknown: (id: string, field: keyof F) => boolean,
  ): void {
    const { library, isReturn, onTooLate } = this.#around;
    const writes = new Map(parts.map((part) => [part.id, part.writes]));
    const ids = [...writes.keys()];
    const fieldsOf = (part: Part<F>) => Object.keys(part.fields) as (keyof F)[];
    const lost = parts.filter((part) => fieldsOf(part).some((field) => isUnknown(part.id, field)));
    // Not when they have been deleted again since then.
    const tooLate = lost.filter(({ id, fields, writes }) => {
      const own = entriesOf(this.#records.get(id) ?? ({} as OwnValues<F>));
      return (
        isReturn(fields) &&
        own.some(([field, { value, write }]) => {
          const isSame = write === writes[field];
          return isSame && isReturn({ [field]: value } as Partial<F>);
        })
      );
    }).length;
    // Otherwise the screen shows the same as before. After thousands of marks,
    // drawing it for each request would keep a phone busy.
    const mayShow = lost.length > 0 || isIn(library.shownAt, { sent });
    this.#change(
      {
        ids,
        apply: (records) =>
          changeEach(records, ids, (value, field, id) => {
            if (writes.get(id)?.[field] !== value.write) return value;
            return isUnknown(id, field) ? null : { ...value, sent };
          }),
        ...{ covered: sent, tooLate },
      },
      mayShow,
    );
    if (tooLate > 0) onTooLate(tooLate);
  }

  /** For the library, which puts these over its list. */
  readonly #valuesAfter = (at: Position | null): Map<string, Partial<F>> => {
    const shown = new Map<string, Partial<F>>();
    for (const records of [this.#leaving, this.#records]) {
      for (const [id, values] of records) {
        const own = entriesOf(values).filter(([, value]) => !isIn(at, value));
        if (own.length === 0) continue;
        const fields = Object.fromEntries(
          own.map(([field, { value }]) => [field, value]),
        ) as Partial<F>;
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
  #change(change: Change<F>, isVisible = true): void {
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
    const apply = (records: Records<F>) =>
      changeEach(records, ids, (value) => (isIn(savedAt, value) ? null : value));
    // What is on the screen is at least as new as what is saved.
    this.#change({ ids, apply, covered: savedAt }, false);
  }

  /** Moves what was said about an import. Returns whether there was something. */
  #followIds(): boolean {
    for (const [before, id] of newIds(this.#around.queue)) this.#newIds.set(before, id);
    if (this.#newIds.size === 0) return false;
    const moved = [...this.#newIds].filter(([before]) => this.#records.has(before));
    const naming = [...this.#records.keys()].filter((id) =>
      entriesOf(this.#records.get(id) ?? NONE).some(
        (entry) => this.#withNewId(id, entry) !== entry,
      ),
    );
    if (moved.length + naming.length === 0) return false;
    this.#change({
      ids: [...moved.flat(), ...naming],
      apply: (records) => {
        for (const id of naming) {
          const own = entriesOf(records.get(id) ?? NONE);
          put(
            records,
            id,
            own.map((entry) => this.#withNewId(id, entry)),
          );
        }
        for (const [before, id] of moved) {
          const values = entriesOf(records.get(before) ?? NONE);
          const own: OwnValues<F> = records.get(id) ?? NONE;
          // What the cloud has already is older than what still waits.
          const wins = ([field, { sent }]: Entry<F>) => !own[field] || (own[field]?.sent && !sent);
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
  #take(stored: Records<F>): void {
    for (const { apply } of this.#changes) apply(stored);
    for (const [id, values] of this.#records) {
      const now = stored.get(id);
      const gone = entriesOf(values).filter(([field]) => !now?.[field]);
      const leaving = entriesOf(this.#leaving.get(id) ?? NONE);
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
