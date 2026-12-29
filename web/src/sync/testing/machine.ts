import type { DiagnosticEvent } from '../../../../shared/diagnostics.ts';
// A phone or a computer with the library open, and the cloud that they share.
// Everything is in memory.
import { AppError, type ErrorCode } from '../../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../../shared/result.ts';
import type { Author } from '../../author.ts';
import { KeptOriginals } from '../../device/kept.ts';
import { Device, type Tab } from '../../device/testing/device.ts';
import { createBegin } from '../../diagnostics/operation.ts';
import { type FakeCloud, sha256 } from '../../import/testing/cloud.ts';
import { EditPlace } from '../../library/edit-session.ts';
import { Store } from '../../store.ts';
import { settle } from '../../testing/edit-page.ts';
import type { SyncStatus } from '../status.ts';
import { type SyncMessage, Syncer } from '../syncer.ts';

/** The original of a photo, by its name. */
const contentOf = (name: string) => new TextEncoder().encode(name);
export const hashOf = (name: string): string => sha256(contentOf(name));

/** `photo`: another file of the same photo. `isStored`: backed up, not only announced. */
export function addToLibrary(cloud: FakeCloud, name: string, photo = name, isStored = true): void {
  const [hash, { length: size }] = [hashOf(name), contentOf(name)];
  cloud.announce({
    ...{ hash, name, size, photoId: hashOf(photo), displayable: false },
    ...{ capturedAt: null, utcOffset: null, modifiedAt: 0, modifiedOffset: 0 },
    ...{ kind: name.endsWith('.jpg') ? 'jpeg' : 'raw', ratio: null, details: {} },
  });
  const file = cloud.files.get(hash);
  if (file) file.stored = isStored;
}

/** A page of the library. */
export class SyncedTab {
  readonly tab: Tab;
  readonly syncer: Syncer;
  readonly kept: KeptOriginals;
  /** What it has written down for whoever looks for a problem. */
  readonly records: DiagnosticEvent[] = [];
  readonly status = new Store<SyncStatus>({ photos: null, trouble: null, problems: new Map() });
  /** The network or someone is back. */
  comeBack: () => void = () => {};
  isHidden = false;
  #onHide: () => void = () => {};
  /** How often the library was told to look for new pictures. */
  arrived = 0;

  constructor(machine: Machine, tab: Tab) {
    this.tab = tab;
    const { cloud, clock, author } = machine;
    const send = async <T>(path: string, init?: RequestInit): Promise<Result<T>> => {
      let response: Response;
      try {
        response = await cloud.fetch(path, init);
      } catch (thrown) {
        const error = { code: 'OFFLINE', stage: 'api', message: String(thrown) } as const;
        return failed(new AppError(error));
      }
      // Nothing of a closed page goes on.
      if (tab.isClosed) return new Promise(() => {});
      const body = await response.json();
      return response.ok ? ok(body as T) : failed(new AppError(body.error));
    };
    const record = (event: DiagnosticEvent) => void this.records.push(event);
    this.syncer = new Syncer({
      ...{ record, begin: createBegin(record, clock) },
      ...{ send, ask: send },
      ...{ status: this.status, clock, me: author, records: machine.records(tab) },
      tryHold: machine.holdFor(tab),
      lead: (work, onLost) => machine.lead({ page: this, work, onLost }),
      channel: {
        post: (message) => machine.post(this, message),
        listen: (work) => machine.listeners.set(this, work),
      },
      onReturn: (work) => (this.comeBack = work),
      pictures: machine.picturesFor(tab),
      onPicture: () => {
        this.arrived++;
      },
      isHidden: () => this.isHidden,
      onHide: (work) => (this.#onHide = work),
    });
    this.kept = new KeptOriginals({
      ...{ send, records: machine.records(tab), pictures: machine.picturesFor(tab) },
      ...{ tryHold: machine.holdFor(tab), takeOver: machine.takeOverFor(tab) },
      originals: machine.originalsFor(tab),
      askForLibrary: async () => (cloud.isOnline ? cloud.libraryId : null),
    });
    tab.makeRoom = this.kept.makeRoom;
    this.syncer.connect(tab.photos);
    this.syncer.start();
  }

  get steps(): string[] {
    return this.tab.steps;
  }
  isSynced = (name: string): boolean | undefined =>
    this.status.get().photos?.get(hashOf(name))?.isSynced;
  problem = (name: string): ErrorCode | null =>
    this.status.get().problems.get(hashOf(name)) ?? null;

  /** Like library/edit-session.ts. */
  async open(name: string, isEdited = false): Promise<Result<unknown>> {
    const { photos } = this.tab;
    const id = hashOf(name);
    let result: Result<unknown> | null = null;
    void (async () => {
      const prepared = await this.syncer.tryPrepare(id, { isHere: photos.has(id), isEdited });
      if (!prepared.ok) return (result = prepared);
      if (await photos.isHere(id)) await photos.open(id);
      else {
        const file = new File([contentOf(name)], name);
        await photos.openOriginal(id, file, () => true, prepared.value.cloud);
      }
      return (result = ok(null));
    })();
    for (let i = 0; i < 5; i++) await settle();
    return result ?? failed(new AppError({ code: 'INTERNAL', stage: 'test', message: 'waits' }));
  }
  /** Back to the library. */
  async leave(): Promise<void> {
    void this.tab.photos.close();
    await settle();
    await settle();
  }
  async edit(exposure: number): Promise<void> {
    await this.tab.edit(exposure);
    await settle();
    await settle();
  }
  /** Someone looks at something else. */
  async hide(): Promise<void> {
    this.isHidden = true;
    this.tab.hide();
    this.#onHide();
    for (let i = 0; i < 4; i++) await settle();
  }
  async return(): Promise<void> {
    this.isHidden = false;
    this.comeBack();
    for (let i = 0; i < 4; i++) await settle();
  }
}

interface Leader {
  page: SyncedTab;
  work: () => void;
  onLost: () => void;
}

export class Machine extends Device {
  readonly cloud: FakeCloud;
  readonly author: Author;
  readonly listeners = new Map<SyncedTab, (message: SyncMessage) => void>();
  /** The first one leads, the others wait for it. */
  readonly #leaders: Leader[] = [];

  constructor(cloud: FakeCloud, device: string, kind: Author['kind']) {
    super();
    this.cloud = cloud;
    this.author = { device, kind };
  }

  async visit(): Promise<SyncedTab> {
    const place = new EditPlace();
    place.onBack = () => queueMicrotask(() => place.leave());
    const tab = await this.open('', true, place);
    tab.editor.author = this.author;
    const page = new SyncedTab(this, tab);
    await settle();
    await settle();
    return page;
  }

  post(from: SyncedTab, message: SyncMessage): void {
    for (const [page, listener] of this.listeners) {
      if (page !== from && !page.tab.isClosed) listener(structuredClone(message));
    }
  }

  lead(leader: Leader): () => void {
    return () => {
      const [last] = this.#leaders;
      const others = this.#leaders.filter((other) => other !== leader);
      this.#leaders.splice(0, Infinity, leader, ...others);
      if (last !== leader && !last?.page.tab.isFrozen) last?.onLost();
      leader.work();
    };
  }
  override forget(tab: Tab): void {
    super.forget(tab);
    const [first] = this.#leaders;
    const rest = this.#leaders.filter(({ page }) => page.tab !== tab);
    this.#leaders.splice(0, Infinity, ...rest);
    if (this.#leaders[0] !== first) this.#leaders[0]?.work();
  }
}
