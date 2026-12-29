// Devices with the library open, and the cloud that they share. Everything is
// in memory. The list of the library is the real one.
import type {
  AlbumChanges,
  AlbumEntry,
  AlbumFields,
  UpdateAlbums,
  UpdatedAlbums,
} from '../../../../shared/albums.ts';
import { AppError } from '../../../../shared/errors.ts';
import type {
  Changes,
  DeletedRow,
  FirstBatch,
  FirstTrashBatch,
  PhotoFields,
  PhotoMarks,
  PhotoRow,
  TrashBatch,
  TrashChanges,
  UpdatedPhotos,
  UpdatePhotos,
} from '../../../../shared/library.ts';
import { isDeleted } from '../../../../shared/library.ts';
import { failed, ok } from '../../../../shared/result.ts';
import { Albums } from '../../albums/albums.ts';
import { ALBUM_OUTBOX, type AlbumValues, TO_ALBUMS } from '../../albums/own.ts';
import { trySend } from '../../cloud/api.ts';
import { createBegin } from '../../diagnostics/operation.ts';
import type { QueuedFile } from '../../import/queue.ts';
import { FakeCloud, refusal } from '../../import/testing/cloud.ts';
import type { SavedAlbums, SavedLibrary } from '../../library/cache.ts';
import { Library } from '../../library/library.ts';
import type { PhotoList } from '../../library/photo-list.ts';
import { FakeClock } from '../../testing/clock.ts';
import { Outbox, type OutboxMessage } from '../outbox.ts';
import type { OutboxStore, Records } from '../records.ts';
import { OutboxSender, TO_PHOTOS } from '../sender.ts';

export const idOf = (number: number): string =>
  `${String(number).padStart(8, '0')}-1111-4111-8111-111111111111`;
const rowOf = (id: string, { flag, stars }: PhotoMarks): PhotoRow => {
  const flags = (flag === 1 ? 8 : flag === -1 ? 16 : 0) + 32 * stars;
  return [id, Number(id.slice(0, 8)), 1500, 0, 'aabbccdd', flags];
};

const DAYS_30 = 30 * 24 * 3_600_000;
/** How many photos of the trash come at once. */
const TRASH_BATCH = 2;
/** Of each photo. */
export const BYTES = 1000;

export class MarkedCloud extends FakeCloud {
  readonly marks = new Map<string, PhotoFields & { change: number }>();
  /** What was asked for, in the order in which it arrived. */
  readonly updates: UpdatePhotos['photos'][] = [];

  /** Deleted for good, with the number of that change. */
  readonly erased = new Map<string, number>();
  /** Its changes end at the last photo, although later numbers belong to none. */
  isOld = false;
  /** Its clock. The devices have their own. */
  now = (): number => 0;
  /** When the photos in the trash are deleted for good. */
  readonly ends = new Map<string, number>();
  /** It is older, and does not say how long photos stay. */
  isWithoutDays = false;
  /** The next answers to updates are on their way until then. */
  delay: Promise<void> | null = null;

  readonly albums = new Map<string, AlbumFields & { change: number }>();
  /** By the ids of the album and the photo. */
  readonly albumPhotos = new Map<string, { entry: AlbumEntry; change: number }>();
  readonly albumUpdates: UpdateAlbums[] = [];

  constructor(photos: number) {
    super();
    this.override(/^PATCH .*albums$/, async (init) => {
      const updated = this.#updateAlbums(init);
      await this.delay;
      return Response.json(updated);
    });
    this.override(/albums\/changes/, () => {
      const query = new URLSearchParams(this.requests.at(-1)?.split('?')[1]);
      if (query.get('library') !== this.libraryId) return refusal('LIST_OUTDATED', 409);
      const after = Number(query.get('after'));
      const isNew = ({ change }: { change: number }) => change > after;
      const albums = [...this.albums].filter(([, album]) => isNew(album));
      const changes: AlbumChanges = {
        ...{ library: this.libraryId, change: this.change, more: false },
        albums: albums.map(([id, { name, deleted, cover }]) => [id, name, deleted ? 1 : 0, cover]),
        photos: [...this.albumPhotos.values()].filter(isNew).map(({ entry }) => entry),
      };
      return Response.json(changes);
    });
    for (let number = 1; number <= photos; number++) this.addPhoto(idOf(number));
    this.override(/^PATCH .*photos$/, async (init) => {
      const updated = this.#update(init);
      await this.delay;
      return Response.json(updated);
    });
    this.override(/^GET .*photos$/, () => {
      const first: FirstBatch = {
        ...{ library: this.libraryId, change: this.change, next: null },
        ...{ photos: this.#listed(-1).filter((row) => !isDeleted(row)) as PhotoRow[], months: [] },
      };
      return Response.json(first);
    });
    this.override(/photos\/changes/, () => {
      const query = new URLSearchParams(this.requests.at(-1)?.split('?')[1]);
      if (query.get('library') !== this.libraryId) return refusal('LIST_OUTDATED', 409);
      const changes: Changes = {
        ...{ library: this.libraryId, change: this.#end(query), more: false },
        ...(!this.isWithoutDays && { now: this.now() }),
        photos: this.#listed(Number(query.get('after'))),
      };
      return Response.json(changes);
    });
    this.override(/^GET .*trash(\?|$)/, () => {
      const query = new URLSearchParams(this.requests.at(-1)?.split('?')[1]);
      const start = Number(query.get('before') ?? 0);
      const all = this.#trashed(-1).filter(([row]) => !isDeleted(row));
      const end = start + TRASH_BATCH;
      const batch: TrashBatch = {
        library: this.libraryId,
        photos: all.slice(start, end) as TrashBatch['photos'],
        next: end < all.length ? String(end) : null,
      };
      const first: FirstTrashBatch = { ...batch, change: this.change };
      return Response.json(start ? batch : first);
    });
    this.override(/trash\/changes/, () => {
      const query = new URLSearchParams(this.requests.at(-1)?.split('?')[1]);
      if (query.get('library') !== this.libraryId) return refusal('LIST_OUTDATED', 409);
      const changes: TrashChanges = {
        ...{ library: this.libraryId, change: this.#end(query), more: false },
        photos: this.#trashed(Number(query.get('after'))),
      };
      return Response.json(changes);
    });
  }

  #end(query: URLSearchParams): number {
    if (!this.isOld) return this.change;
    const numbers = [...this.marks.values()].map(({ change }) => change);
    return Math.max(Number(query.get('after')), ...numbers, ...this.erased.values());
  }

  /** Something was written that is about no photo, such as an import of files that are there. */
  writeNothing(): void {
    this.change++;
  }

  /** Someone has erased them, and all of it is done already. */
  erase(...ids: string[]): void {
    for (const id of ids) {
      this.marks.delete(id);
      this.erased.set(id, ++this.change);
    }
  }

  /** Someone else has deleted it. */
  setTrashed(number: number): void {
    const marks = this.marks.get(idOf(number));
    if (marks) this.marks.set(idOf(number), { ...marks, trashed: true, change: ++this.change });
  }

  addPhoto(id: string): void {
    this.marks.set(id, { flag: 0, stars: 0, trashed: false, change: ++this.change });
  }
  #after(after: number, isWanted: (fields: PhotoFields) => boolean): (PhotoRow | DeletedRow)[] {
    const known = [...this.marks].filter(([, { change }]) => change > after);
    const erased = [...this.erased].filter(([, change]) => change > after);
    return [
      ...known.map(([id, own]) => (isWanted(own) ? rowOf(id, own) : ([id] as DeletedRow))),
      ...erased.map(([id]): DeletedRow => [id]),
    ];
  }
  #listed = (after: number) => this.#after(after, ({ trashed }) => !trashed);
  #trashed = (after: number): TrashChanges['photos'] =>
    this.#after(after, ({ trashed }) => trashed).map((row) => {
      if (isDeleted(row)) return [row, 0];
      return this.isWithoutDays ? [row, BYTES] : [row, BYTES, this.ends.get(row[0]) ?? 0];
    });

  #update({ body }: RequestInit): UpdatedPhotos {
    const { photos } = JSON.parse(body as string) as UpdatePhotos;
    this.updates.push(photos);
    const unknown: string[] = [];
    for (const { id, ...fields } of photos) {
      const now = this.marks.get(id);
      if (now && fields.trashed && !now.trashed) this.ends.set(id, this.now() + DAYS_30);
      if (now) this.marks.set(id, { ...now, ...fields, change: ++this.change });
      else unknown.push(id);
    }
    return { library: this.libraryId, change: this.change, unknown };
  }

  #updateAlbums({ body }: RequestInit): UpdatedAlbums {
    const update = JSON.parse(body as string) as UpdateAlbums;
    this.albumUpdates.push(update);
    for (const { id, ...fields } of update.albums) {
      const added = fields.name && { name: fields.name, deleted: false, cover: null };
      const now = this.albums.get(id) ?? added;
      if (now) this.albums.set(id, { ...now, ...fields, change: ++this.change });
    }
    const unknown: UpdatedAlbums['unknown'] = [];
    for (const entry of update.photos) {
      const [album, photo] = entry;
      if (!this.albums.has(album) || !this.marks.has(photo)) unknown.push([album, photo]);
      else this.albumPhotos.set(album + photo, { entry, change: ++this.change });
    }
    return { library: this.libraryId, change: this.change, unknown };
  }

  /** The numbers of the photos in each album. */
  get albumContents(): Record<string, number[]> {
    const names = [...this.albums].filter(([, { deleted }]) => !deleted);
    const entries = [...this.albumPhotos.values()].map(({ entry }) => entry);
    return Object.fromEntries(
      names.map(([id, { name }]) => [
        name,
        entries.flatMap(([album, photo, isIn]) =>
          album === id && isIn ? [Number(photo.slice(0, 8))] : [],
        ),
      ]),
    );
  }

  marksOf(number: number): [flag: number, stars: number] | null {
    const marks = this.marks.get(idOf(number));
    return marks ? [marks.flag, marks.stars] : null;
  }
}

/** Until nothing happens anymore. Time does not pass. */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate);
}

/** One browser. */
export class Machine {
  readonly cloud: MarkedCloud;
  readonly clock = new FakeClock(0);
  records: Records = new Map();
  /** Nothing can be written. */
  isBroken = false;
  /** Nothing can be read. */
  isUnreadable = false;
  list: SavedLibrary | null = null;
  albumRecords: Records<AlbumValues> = new Map();
  savedAlbums: SavedAlbums | null = null;
  tabs: MarkingTab[] = [];
  #writes = 0;

  constructor(cloud: MarkedCloud) {
    this.cloud = cloud;
  }

  newWrite = (): string => `write ${++this.#writes}`;

  async open(files: readonly QueuedFile[] = []): Promise<MarkingTab> {
    const tab = new MarkingTab(this, files);
    this.tabs.push(tab);
    await tab.start();
    return tab;
  }
  async reload(tab: MarkingTab): Promise<MarkingTab> {
    this.close(tab);
    return this.open();
  }
  close(tab: MarkingTab): void {
    tab.isClosed = true;
    this.tabs = this.tabs.filter((other) => other !== tab);
  }
  /** Everything that happens in this time. */
  async pass(ms: number): Promise<void> {
    const until = this.clock.now() + ms;
    await settle();
    while (this.clock.advance(until)) await settle();
    this.clock.goTo(until);
  }
}

const numbersOf = (list: PhotoList | null) =>
  Array.from({ length: list?.length ?? 0 }, (_, index) => Number(list?.id(index).slice(0, 8)));

export class MarkingTab {
  readonly library: Library;
  readonly outbox: Outbox;
  readonly #sender: OutboxSender<PhotoFields, UpdatedPhotos>;
  readonly albums: Albums;
  readonly albumOutbox: Outbox<AlbumValues>;
  readonly #albumSender: OutboxSender<AlbumValues, UpdatedAlbums>;
  isClosed = false;
  isHeld = false;
  /** How often someone was told that nothing can be stored. */
  warnings = 0;
  /** How many photos came back too late, each time someone was told. */
  readonly tooLate: number[] = [];
  /** What was on the screen for each photo, without repeats. */
  readonly seen = new Map<number, string[]>();
  readonly #returns: (() => void)[] = [];
  readonly #hides: (() => void)[] = [];
  /** The network or someone is back. */
  comeBack = (): void => this.#returns.forEach((work) => work());
  hide = (): void => this.#hides.forEach((work) => work());
  hear: (message: OutboxMessage) => void = () => {};
  hearAlbums: (message: OutboxMessage) => void = () => {};
  readonly #queueListeners = new Set<() => void>();
  readonly #queue;

  constructor(machine: Machine, files: readonly QueuedFile[]) {
    const { clock } = machine;
    const never = new Promise<never>(() => {});
    /** Nothing of a closed page goes on. */
    const whileOpen = <T>(work: () => T): Promise<T> =>
      Promise.resolve().then(() => (this.isClosed ? never : work()));
    this.#queue = {
      ...{ files: new Map(files.map((file) => [file.id, file])), images: new Map(), isRead: true },
      subscribe: (listener: () => void) => void this.#queueListeners.add(listener),
    };
    this.library = new Library({
      tryRead: async () => ok(structuredClone(machine.list)),
      trySave: (saved) =>
        whileOpen(() => {
          machine.list = structuredClone(saved);
          return ok(true);
        }),
      tryRemove: async () => ok(null),
      ...{ now: clock.now, after: clock.after },
      ...{ isKept: () => true, setKept: () => {}, onReturn: () => {}, onOnline: () => {} },
    });
    this.albums = new Albums({
      tryRead: async () => ok(structuredClone(machine.savedAlbums)),
      trySave: (saved) =>
        whileOpen(() => {
          machine.savedAlbums = structuredClone(saved);
          return ok(true);
        }),
      ...{ now: clock.now, isKept: () => true },
    });
    this.library.goWith(this.albums);
    const broken = () =>
      failed(new AppError({ code: 'DEVICE_STORAGE_FAILED', stage: 'test', message: '' }));
    const storeOf = <F>(read: () => Records<F>): OutboxStore<F> => ({
      tryRead: () =>
        whileOpen(() => (machine.isUnreadable ? broken() : ok(structuredClone(read())))),
      tryChange: (ids, change) =>
        whileOpen(() => {
          if (machine.isBroken) return broken();
          const records = read();
          const own: Records<F> = new Map();
          for (const id of ids) {
            const values = records.get(id);
            if (values) own.set(id, structuredClone(values));
          }
          change(own);
          for (const id of ids) {
            const values = own.get(id);
            if (values) records.set(id, values);
            else records.delete(id);
          }
          return ok(null);
        }),
    });
    const around = {
      ...{ queue: this.#queue, clock, newWrite: machine.newWrite },
      isListed: (id: string) => (this.library.state.list?.indexOf(id) ?? -1) >= 0,
      onStorageFailed: () => this.warnings++,
      onTooLate: (photos: number) => this.tooLate.push(photos),
    };
    const channelOf = (hears: (tab: MarkingTab) => (message: OutboxMessage) => void) => ({
      post: (message: OutboxMessage) => {
        for (const tab of machine.tabs) if (tab !== this) setImmediate(() => hears(tab)(message));
      },
    });
    this.outbox = new Outbox({
      ...{ ...around, library: this.library },
      isReturn: ({ trashed }) => trashed === false,
      store: storeOf(() => machine.records),
      channel: {
        ...channelOf((tab) => tab.hear),
        listen: (work) => (this.hear = work),
      },
      holdPage: (isHeld) => (this.isHeld = isHeld),
    });
    this.albumOutbox = new Outbox<AlbumValues>({
      ...{ ...around, ...ALBUM_OUTBOX, library: this.albums },
      store: storeOf(() => machine.albumRecords),
      channel: {
        ...channelOf((tab) => tab.hearAlbums),
        listen: (work) => (this.hearAlbums = work),
      },
      holdPage: () => {},
    });
    const sending = {
      ...{ library: this.library, clock, begin: createBegin(() => {}, clock) },
      send: async (path: string, init?: RequestInit) => {
        const sent = await (this.isClosed ? never : trySend(path, init));
        return this.isClosed ? never : (sent as never);
      },
      onReturn: (work: () => void) => this.#returns.push(work),
      onHide: (work: () => void) => this.#hides.push(work),
    };
    this.#sender = new OutboxSender({
      ...{ ...sending, target: TO_PHOTOS, outbox: this.outbox },
      // The last tab that was opened sends.
      lead: (work, onLost) => () => {
        for (const tab of machine.tabs) if (tab !== this) tab.#lose();
        this.#lose = onLost;
        work();
      },
    });
    this.#albumSender = new OutboxSender({
      ...{ ...sending, target: TO_ALBUMS, outbox: this.albumOutbox },
      lead: (work, onLost) => () => {
        for (const tab of machine.tabs) if (tab !== this) tab.#loseAlbums();
        this.#loseAlbums = onLost;
        work();
      },
    });
    this.library.store.subscribe(() => {
      const { list } = this.library.state;
      for (let index = 0; index < (list?.length ?? 0); index++) {
        const { id, flag, stars } = list?.at(index) ?? { id: '', flag: 0, stars: 0 };
        const seen = this.seen.get(Number(id.slice(0, 8))) ?? [];
        if (seen.at(-1) !== `${flag} ${stars}`) seen.push(`${flag} ${stars}`);
        this.seen.set(Number(id.slice(0, 8)), seen);
      }
    });
  }
  #lose: () => void = () => {};
  #loseAlbums: () => void = () => {};

  async start(): Promise<void> {
    const ready = [this.outbox.start(), this.albumOutbox.start(), this.albums.start()];
    void this.library.start(Promise.all(ready));
    await settle();
    this.#sender.start();
    this.#albumSender.start();
    await settle();
  }

  mark(fields: Partial<PhotoFields>, ...numbers: number[]): void {
    this.outbox.set(new Map(numbers.map((number) => [idOf(number), fields])));
  }
  /** What someone sees. */
  marksOf(number: number): [flag: number, stars: number] | null {
    const { list } = this.library.state;
    const index = list?.indexOf(idOf(number)) ?? -1;
    const photo = index < 0 ? undefined : list?.at(index);
    return photo ? [photo.flag, photo.stars] : null;
  }

  /** The numbers of the photos in the library, and of those in the trash. */
  get places(): { library: number[]; trash: number[] } {
    const { list, trash } = this.library.state;
    return { library: numbersOf(list), trash: numbersOf(trash) };
  }

  setQueueRead(isRead: boolean): void {
    this.#queue.isRead = isRead;
  }
  /** The import goes on. */
  changeFiles(...files: QueuedFile[]): void {
    for (const file of files) this.#queue.files.set(file.id, file);
    for (const listener of this.#queueListeners) listener();
  }
  setLocal(...ids: string[]): void {
    this.library.setLocal(
      ids.map((id) => ({
        ...{ id, takenAt: Number(id.slice(0, 8)), ratio: null, color: null, name: 'IMG_1.DNG' },
        ...{ displayable: true, thumbnail: null, state: 'waiting' },
      })),
    );
  }
}
