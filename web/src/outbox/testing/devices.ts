// Devices with the library open, and the cloud that they share. Everything is
// in memory. The list of the library is the real one.
import { AppError } from '../../../../shared/errors.ts';
import type {
  Changes,
  FirstBatch,
  PhotoFields,
  PhotoRow,
  UpdatedPhotos,
  UpdatePhotos,
} from '../../../../shared/library.ts';
import { failed, ok } from '../../../../shared/result.ts';
import { trySend } from '../../cloud/api.ts';
import { createBegin } from '../../diagnostics/operation.ts';
import type { QueuedFile } from '../../import/queue.ts';
import { FakeCloud, refusal } from '../../import/testing/cloud.ts';
import type { SavedLibrary } from '../../library/cache.ts';
import { Library } from '../../library/library.ts';
import { FakeClock } from '../../testing/clock.ts';
import { Outbox, type OutboxMessage } from '../outbox.ts';
import type { Records } from '../records.ts';
import { OutboxSender } from '../sender.ts';

export const idOf = (number: number): string =>
  `${String(number).padStart(8, '0')}-1111-4111-8111-111111111111`;
const rowOf = (id: string, { flag, stars }: PhotoFields): PhotoRow => {
  const flags = (flag === 1 ? 8 : flag === -1 ? 16 : 0) + 32 * stars;
  return [id, Number(id.slice(0, 8)), 1500, 0, 'aabbccdd', flags];
};

export class MarkedCloud extends FakeCloud {
  readonly marks = new Map<string, PhotoFields & { change: number }>();
  change = 0;
  /** What was asked for, in the order in which it arrived. */
  readonly updates: UpdatePhotos['photos'][] = [];

  /** The next answers to updates are on their way until then. */
  delay: Promise<void> | null = null;

  constructor(photos: number) {
    super();
    for (let number = 1; number <= photos; number++) this.addPhoto(idOf(number));
    this.override(/^PATCH .*photos$/, async (init) => {
      const updated = this.#update(init);
      await this.delay;
      return Response.json(updated);
    });
    this.override(/^GET .*photos$/, () => {
      const first: FirstBatch = {
        ...{ library: this.libraryId, change: this.change, next: null },
        ...{ photos: this.#after(-1), months: [] },
      };
      return Response.json(first);
    });
    this.override(/photos\/changes/, () => {
      const query = new URLSearchParams(this.requests.at(-1)?.split('?')[1]);
      if (query.get('library') !== this.libraryId) return refusal('LIST_OUTDATED', 409);
      const changes: Changes = {
        ...{ library: this.libraryId, change: this.change, more: false },
        photos: this.#after(Number(query.get('after'))),
      };
      return Response.json(changes);
    });
  }

  addPhoto(id: string): void {
    this.marks.set(id, { flag: 0, stars: 0, trashed: false, change: ++this.change });
  }
  #after = (after: number) =>
    [...this.marks].filter(([, { change }]) => change > after).map(([id, own]) => rowOf(id, own));

  #update({ body }: RequestInit): UpdatedPhotos {
    const { photos } = JSON.parse(body as string) as UpdatePhotos;
    this.updates.push(photos);
    const unknown: string[] = [];
    for (const { id, ...fields } of photos) {
      const now = this.marks.get(id);
      if (now) this.marks.set(id, { ...now, ...fields, change: ++this.change });
      else unknown.push(id);
    }
    return { library: this.libraryId, change: this.change, unknown };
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

export class MarkingTab {
  readonly library: Library;
  readonly outbox: Outbox;
  readonly #sender: OutboxSender;
  isClosed = false;
  isHeld = false;
  /** How often someone was told that nothing can be stored. */
  warnings = 0;
  /** What was on the screen for each photo, without repeats. */
  readonly seen = new Map<number, string[]>();
  /** The network or someone is back. */
  comeBack: () => void = () => {};
  hide: () => void = () => {};
  hear: (message: OutboxMessage) => void = () => {};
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
      now: clock.now,
      ...{ isKept: () => true, setKept: () => {}, onReturn: () => {}, onOnline: () => {} },
    });
    const broken = () =>
      failed(new AppError({ code: 'DEVICE_STORAGE_FAILED', stage: 'test', message: '' }));
    this.outbox = new Outbox({
      ...{ library: this.library, queue: this.#queue, clock, newWrite: machine.newWrite },
      store: {
        tryRead: () =>
          whileOpen(() => (machine.isUnreadable ? broken() : ok(structuredClone(machine.records)))),
        tryChange: (ids, change) =>
          whileOpen(() => {
            if (machine.isBroken) return broken();
            const own: Records = new Map();
            for (const id of ids) {
              const values = machine.records.get(id);
              if (values) own.set(id, structuredClone(values));
            }
            change(own);
            for (const id of ids) {
              const values = own.get(id);
              if (values) machine.records.set(id, values);
              else machine.records.delete(id);
            }
            return ok(null);
          }),
      },
      channel: {
        post: (message) => {
          for (const tab of machine.tabs) if (tab !== this) setImmediate(() => tab.hear(message));
        },
        listen: (work) => (this.hear = work),
      },
      holdPage: (isHeld) => (this.isHeld = isHeld),
      onStorageFailed: () => this.warnings++,
    });
    this.#sender = new OutboxSender({
      ...{ outbox: this.outbox, library: this.library, clock, begin: createBegin(() => {}, clock) },
      send: async (path, init) => {
        const sent = await trySend(path, init);
        return this.isClosed ? never : (sent as never);
      },
      // The last tab that was opened sends.
      lead: (work, onLost) => () => {
        for (const tab of machine.tabs) if (tab !== this) tab.#lose();
        this.#lose = onLost;
        work();
      },
      onReturn: (work) => (this.comeBack = work),
      onHide: (work) => (this.hide = work),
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

  async start(): Promise<void> {
    void this.library.start(this.outbox.start());
    await settle();
    this.#sender.start();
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
