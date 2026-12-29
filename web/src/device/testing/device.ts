// A device with its files, its records and its tabs, all in memory. It does
// not imitate IndexedDB, OPFS or locks: how these behave is tested in a browser.
import { AppError, type ErrorCode } from '../../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../../shared/result.ts';
import { Editor } from '../../editor.ts';
import type { SaveReply, SaveRequest } from '../../import/save.worker.ts';
import type { SaveWorker } from '../../import/saver.ts';
import { sha256 } from '../../import/testing/cloud.ts';
import type { Params } from '../../params.ts';
import type { Look, ShownLook } from '../../sync/look.ts';
import type { EditedPicture, Pictures } from '../../sync/pictures.ts';
import { FakeClock } from '../../testing/clock.ts';
import { connect, gpus, settle } from '../../testing/edit-page.ts';
import type { Browser } from '../address.ts';
import { DevicePhotos, type DeviceSurroundings, type Hold } from '../photos.ts';
import type { Records, StoredPhoto } from '../records.ts';

/** The images only say which exposure they show. */
export function lookOf(exposure: number): Look {
  const file = (name: string) => {
    const content = new TextEncoder().encode(`${name} ${exposure}`);
    return { blob: new Blob([content], { type: 'image/webp' }), hash: sha256(content) };
  };
  return { thumbnail: file('thumbnail'), preview: file('preview'), ratio: 1.5, color: 0 };
}

export const NOON = new Date(2026, 11, 24, 12).getTime();

const problem = (code: ErrorCode) => failed(new AppError({ code, stage: 'test', message: code }));

/** Node cannot clone a `Blob`, but nobody can change one either. */
const copyOf = <T extends StoredPhoto | undefined>(stored: T): T =>
  stored && { ...stored, ...structuredClone({ photo: stored.photo, history: stored.history }) };

/** Goes back a moment later, like a real one. */
class FakeHistory implements Browser {
  readonly #entries: { state: unknown; hash: string }[];
  #at = 0;
  #listener = () => {};
  readonly location;
  readonly history;

  constructor(hash: string) {
    this.#entries = [{ state: null, hash }];
    const entry = () => this.#entries[this.#at] as { state: unknown; hash: string };
    const hashOf = (url?: string | URL | null) => `${url}`.match(/#.*/)?.[0] ?? '';
    this.location = {
      pathname: '/edit',
      search: '',
      get hash() {
        return entry().hash;
      },
    };
    this.history = {
      get state() {
        return entry().state;
      },
      pushState: (state: unknown, _: string, url?: string | URL | null) => {
        this.#entries.splice(++this.#at, Infinity, { state, hash: hashOf(url) });
      },
      replaceState: (state: unknown, _: string, url?: string | URL | null) => {
        this.#entries[this.#at] = { state, hash: hashOf(url) };
      },
      back: () => this.go(-1),
    };
  }
  /** The next step back would leave the page. */
  get isAtStart(): boolean {
    return this.#at === 0;
  }
  onMove(listener: () => void): void {
    this.#listener = listener;
  }
  go(by: number): void {
    setImmediate(() => {
      this.#at += by;
      if (!this.#entries[this.#at]) throw new Error('someone has left the page');
      this.#listener();
    });
  }
}

/** An open page. */
export class Tab {
  readonly editor = new Editor();
  readonly photos = new DevicePhotos(this.editor);
  readonly address: FakeHistory;
  readonly #device: Device;
  isClosed = false;
  /** It is in the background, and the browser runs nothing of it. */
  isFrozen = false;
  /** Something lies over the photo. */
  hasOverlay = false;
  isHeld = false;
  said: string[] = [];
  bugs: unknown[] = [];
  /** What this tab has shown in the library, by the hash of the original. */
  looks: [id: string, look: ShownLook][] = [];
  /** Whether the library wants to know how a photo looks without edits. */
  needsPlain = false;
  /** What it has heard, by the hash. */
  plain: [id: string, preview: Blob][] = [];
  /** Then the library shows what the cloud says again. */
  dropped: string[] = [];
  /** Like library/kept.ts, for a page of the library. */
  makeRoom: (bytes: number) => Promise<number> = async () => 0;
  hide: () => void = () => {};
  /** What is not a step yet. */
  finishEdits: () => void = () => {};

  constructor(device: Device, address: FakeHistory) {
    this.#device = device;
    this.address = address;
  }

  get state() {
    return this.photos.state;
  }
  get params(): Params {
    return this.editor.state.params;
  }
  get steps(): string[] {
    return this.editor.state.history.steps.map(({ name }) => name);
  }
  get names(): string[] {
    return (this.state.photos ?? []).map(({ name }) => name);
  }

  async choose(name: string, content = name): Promise<void> {
    void this.photos.choose(new File([content], name));
    await settle();
  }
  /** A finished step. */
  step(exposure: number): void {
    this.editor.setParams({ ...this.params, exposure });
    this.editor.commit(`曝光 ${exposure}`);
  }
  async edit(exposure: number): Promise<void> {
    this.step(exposure);
    await settle();
  }
  async back(): Promise<void> {
    this.address.go(-1);
    await settle();
  }
  /** Without a chance to do anything more. */
  close(): void {
    this.isClosed = true;
    this.#device.forget(this);
  }
  /** In a new page with the same history. */
  async reload(): Promise<Tab> {
    this.close();
    return this.#device.open(this.address);
  }
}

export class Device {
  readonly clock = new FakeClock(NOON);
  /** The originals. */
  readonly files = new Map<string, File>();
  /** What a disk would hold, so nobody can change it by accident. */
  readonly stored = new Map<string, StoredPhoto>();
  /** What the library shows, or is going to. */
  readonly pictures = new Map<string, EditedPicture>();
  readonly tabs = new Set<Tab>();
  readonly #holds = new Map<string, { tab: Tab; onLost: () => void }>();
  /** Whose copies are not over, or have no record yet. One entry for each. */
  readonly #copying: Tab[] = [];
  readonly #pictureListeners = new Map<Pictures, { tab: Tab; listener: () => void }>();
  readonly #listeners = new Map<Records, { tab: Tab; listener: () => void }>();
  /** Why records cannot be read or written. */
  readProblem: ErrorCode | null = null;
  writeProblem: ErrorCode | null = null;
  /** Why files cannot be copied. */
  copyProblem: ErrorCode | null = null;
  /** Bytes that the originals may take. */
  capacity = Infinity;
  /** Copies wait for it. */
  beforeCopy: Promise<void> | null = null;
  /** Writes wait for it. */
  beforeWrite: Promise<void> | null = null;
  /** Pictures for the library take until then. */
  beforeLook: Promise<void> | null = null;
  /** How many pictures for the library were drawn. */
  drawings = 0;
  /** How many times steps were written. */
  writes = 0;
  isPersistent = false;

  /** Whether someone has the lock of the files. Those of a closed tab are gone. */
  get isCopying(): boolean {
    return this.#copying.some((tab) => this.tabs.has(tab));
  }
  get #room(): number {
    return this.capacity - [...this.files.values()].reduce((sum, { size }) => sum + size, 0);
  }

  photo(name: string) {
    const stored = [...this.stored.values()].find(({ photo }) => photo.name === name);
    if (!stored) throw new Error(`${name} is not stored`);
    return stored;
  }

  /** Goes on for so long. */
  async wait(ms: number): Promise<void> {
    const until = this.clock.now() + ms;
    while (this.clock.advance(until)) await settle();
    this.clock.goTo(until);
    await settle();
  }

  forget(tab: Tab): void {
    this.tabs.delete(tab);
    for (const [records, { tab: other }] of this.#listeners)
      if (other === tab) this.#listeners.delete(records);
    for (const [pictures, { tab: other }] of this.#pictureListeners)
      if (other === tab) this.#pictureListeners.delete(pictures);
    for (const [id, hold] of this.#holds) if (hold.tab === tab) this.#holds.delete(id);
  }

  async open(address: string | FakeHistory = '', isLibrary = false, place?: Browser): Promise<Tab> {
    const tab = new Tab(this, typeof address === 'string' ? new FakeHistory(address) : address);
    this.tabs.add(tab);
    connect(tab.editor);
    void tab.editor.start('webgpu');
    void tab.photos.start({
      isLibrary,
      records: this.records(tab),
      originals: this.originalsFor(tab),
      startSaveWorker: () => this.#startSaveWorker(tab),
      measureSpace: async (wanted) =>
        this.capacity === Infinity || this.isCopying ? null : Math.min(wanted, this.#room),
      makeRoom: (bytes) => tab.makeRoom(bytes),
      tryHold: this.holdFor(tab),
      takeOver: this.takeOverFor(tab),
      copyPicture: async (canvas) => {
        const screen = gpus.screens.find((screen) => screen.canvas === canvas);
        return new Blob([JSON.stringify(screen?.shown?.params.exposure)]);
      },
      pictures: this.picturesFor(tab),
      drawLook: async (canvas) => {
        const screen = gpus.screens.find((screen) => screen.canvas === canvas);
        this.drawings++;
        await this.beforeLook;
        return lookOf(screen?.shown?.params.exposure ?? 0);
      },
      showLook: (id, look) => {
        if (look) tab.looks.push([id, look]);
        else tab.dropped.push(id);
      },
      needsPlain: (id) => tab.needsPlain && !tab.plain.some(([shown]) => shown === id),
      showPlain: (id, preview) => void tab.plain.push([id, preview]),
      persist: async () => void (this.isPersistent = true),
      holdPage: (isHeld) => (tab.isHeld = isHeld),
      onHide: (work) => (tab.hide = work),
      address: place ?? tab.address,
      clock: this.clock,
      page: {
        finishEdits: () => tab.finishEdits(),
        closeOverlay: () => {
          const { hasOverlay } = tab;
          tab.hasOverlay = false;
          return hasOverlay;
        },
        say: (text) => tab.said.push(text),
        recordBug: (thrown) => tab.bugs.push(thrown),
      },
    });
    await settle();
    return tab;
  }

  originalsFor(tab: Tab): DeviceSurroundings['originals'] {
    return {
      tryOpen: async (file) => {
        const original = this.files.get(file);
        return original ? ok(original) : problem('DEVICE_FILE_MISSING');
      },
      remove: async (file) => void this.files.delete(file),
      whileCopying: async (work) => {
        this.#copying.push(tab);
        try {
          return await work();
        } finally {
          this.#copying.splice(this.#copying.indexOf(tab), 1);
        }
      },
      removeLeftovers: async (tryListNeeded) => {
        if (this.isCopying) return;
        const needed = await tryListNeeded();
        if (!needed.ok) return;
        for (const file of this.files.keys()) if (!needed.value.has(file)) this.files.delete(file);
      },
    };
  }

  holdFor =
    (tab: Tab): DeviceSurroundings['tryHold'] =>
    async (id, onLost) =>
      this.#holds.has(id) ? null : this.#hold(id, tab, onLost);
  takeOverFor =
    (tab: Tab): DeviceSurroundings['takeOver'] =>
    async (id, onLost) => {
      const holder = this.#holds.get(id);
      if (holder && !holder.tab.isFrozen) {
        holder.onLost();
        await settle();
      }
      return this.#hold(id, tab, onLost);
    };
  #hold(id: string, tab: Tab, onLost: () => void): Hold {
    const hold = { tab, onLost };
    this.#holds.set(id, hold);
    return {
      release: async () => {
        if (this.#holds.get(id) === hold) this.#holds.delete(id);
      },
    };
  }

  /** Another one for the same tab hears of the changes too, like in a browser. */
  records(tab: Tab): Records {
    const records: Records = {
      tryList: async () => {
        if (this.readProblem) return problem(this.readProblem);
        return ok(
          [...this.stored.values()].map(({ photo, thumbnail }) => ({
            ...structuredClone(photo),
            thumbnail,
          })),
        );
      },
      tryListPhotos: async () => {
        if (tab.isClosed) return new Promise(() => {});
        if (this.readProblem) return problem(this.readProblem);
        return ok([...this.stored.values()].map(({ photo }) => structuredClone(photo)));
      },
      tryChange: async <T>(
        id: string,
        reads: 'photo' | 'all',
        work: Parameters<Records['tryChange']>[2],
      ): Promise<Result<T>> => {
        if (this.beforeWrite) await this.beforeWrite;
        // Nothing of a closed tab goes on.
        if (tab.isClosed) return new Promise(() => {});
        if (this.readProblem) return problem(this.readProblem);
        const stored = this.stored.get(id);
        const { result, change } = work(
          structuredClone({
            photo: stored?.photo ?? null,
            history: reads === 'all' ? stored?.history : null,
          }),
        );
        if (change?.remove) {
          if (this.writeProblem) return problem(this.writeProblem);
          this.stored.delete(id);
          this.#tellOthers(records);
        } else if (change) {
          if (this.writeProblem) return problem(this.writeProblem);
          if (change.history) this.writes++;
          const { photo = stored?.photo, history = stored?.history } = structuredClone({
            photo: change.photo,
            history: change.history,
          });
          if (!photo) throw new Error('steps without a photo');
          const thumbnail = change.thumbnail ?? stored?.thumbnail ?? null;
          this.stored.set(id, { photo, history, thumbnail });
          this.#tellOthers(records);
        }
        return ok(result as T);
      },
      tryTake: async (ids) => {
        if (this.beforeWrite) await this.beforeWrite;
        if (tab.isClosed) return new Promise(() => {});
        if (this.writeProblem) return problem(this.writeProblem);
        const taken = ids.flatMap((id) => copyOf(this.stored.get(id)) ?? []);
        for (const id of ids) this.stored.delete(id);
        this.#tellOthers(records);
        return ok(taken);
      },
      tryPutBack: async (photos) => {
        if (this.beforeWrite) await this.beforeWrite;
        if (tab.isClosed) return new Promise(() => {});
        if (this.writeProblem) return problem(this.writeProblem);
        const back = photos.filter(({ photo }) => !this.stored.has(photo.id));
        for (const stored of back) this.stored.set(stored.photo.id, copyOf(stored));
        this.#tellOthers(records);
        return ok(back.map(({ photo }) => photo.id));
      },
      onChange: (listener) => void this.#listeners.set(records, { tab, listener }),
    };
    return records;
  }

  /** Like `records`. */
  picturesFor(tab: Tab): Pictures {
    const pictures: Pictures = {
      tryListIds: async () => ok([...this.pictures.keys()]),
      tryRead: async (id) => ok(this.pictures.get(id) ?? null),
      tryWrite: async (id, picture) => {
        if (tab.isClosed) return new Promise(() => {});
        if (this.writeProblem) return problem(this.writeProblem);
        this.pictures.set(id, picture);
        for (const [other, { listener }] of this.#pictureListeners) {
          if (other !== pictures) listener();
        }
        return ok(null);
      },
      tryRemove: async (id, step) => {
        if (!step || this.pictures.get(id)?.step === step) this.pictures.delete(id);
        return ok(null);
      },
      onWrite: (listener) => void this.#pictureListeners.set(pictures, { tab, listener }),
    };
    return pictures;
  }

  #tellOthers(records: Records): void {
    for (const [other, { listener }] of this.#listeners) if (other !== records) listener();
  }

  #startSaveWorker(tab: Tab): SaveWorker {
    const worker = {
      onmessage: null as ((event: MessageEvent<SaveReply>) => void) | null,
      addEventListener() {},
      terminate() {},
      postMessage: async ({ id, file, isKept }: SaveRequest) => {
        const send = (data: SaveReply) => worker.onmessage?.({ data } as MessageEvent<SaveReply>);
        const hash = sha256(new Uint8Array(await file.arrayBuffer()));
        if (!isKept) return send({ hash });
        // It is there while it is written.
        this.files.set(id, new File([], id));
        await this.beforeCopy;
        if (tab.isClosed) return;
        const code = this.copyProblem ?? (file.size > this.#room ? 'DEVICE_FULL' : null);
        if (code) this.files.delete(id);
        else this.files.set(id, file);
        send(code ? { error: { code, stage: 'copy', message: '' } } : { hash });
      },
    };
    return worker as unknown as SaveWorker;
  }
}
