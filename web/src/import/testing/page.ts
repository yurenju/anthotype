// The part of the page that chooses and copies files, on a device in memory.
import type { ErrorCode, ErrorInfo } from '../../../../shared/errors.ts';
import { tryApi } from '../../cloud/api.ts';
import { Chooser, type ChooserSurroundings } from '../chooser.ts';
import { Copier, type CopierSurroundings } from '../copier.ts';
import type { Metadata } from '../exif.ts';
import type { SaveReply, SaveRequest } from '../save.worker.ts';
import type { ScanReply } from '../scan.worker.ts';
import { sha256 } from './cloud.ts';
import type { Device } from './device.ts';

/** A worker whose answers a test decides. */
class FakeWorker<Request, Reply> extends EventTarget {
  onmessage: ((event: MessageEvent<Reply>) => void) | null = null;
  isOver = false;
  readonly #work: (request: Request, reply: (reply: Reply) => void) => void;

  constructor(work: (request: Request, reply: (reply: Reply) => void) => void) {
    super();
    this.#work = work;
  }
  postMessage(request: Request): void {
    setImmediate(() => {
      this.#work(request, (data) => {
        if (this.isOver) return;
        const event = Object.assign(new Event('message'), { data });
        this.dispatchEvent(event);
        this.onmessage?.(event as unknown as MessageEvent<Reply>);
      });
    });
  }
  terminate(): void {
    this.isOver = true;
  }
  /** What a browser says when the script could not be loaded. */
  failToLoad(): void {
    setImmediate(() => this.dispatchEvent(new Event('error')));
  }
}

const metadata = (change: Partial<Metadata>): Metadata => ({
  ...{ capturedAt: null, utcOffset: null, orientation: 1, details: {}, thumbnail: null },
  ...change,
});

export class Page {
  readonly device: Device;
  readonly copier: Copier;
  readonly chooser: Chooser;
  /** What `onDone` of the copier has said. */
  readonly done: boolean[] = [];
  /** Why the queue cannot be read. */
  problem: ErrorCode | null = null;
  /** The programs of the workers can be loaded. */
  canLoad = true;
  /** Names of files that can no longer be read, because someone has pulled out the card. */
  readonly gone = new Set<string>();
  /** The same, but before anyone has looked into them. */
  readonly goneEarly = new Set<string>();
  /** Copying waits at these names, until someone removes them and calls `release`. */
  readonly held = new Set<string>();
  /** Nobody has looked into the files yet, until someone calls `look`. */
  isLooking = true;
  #lookLater: (() => void)[] = [];
  /** Room on the device. */
  freeBytes = 1e12;
  /** What `makeRoom` can free. */
  clearableBytes = 0;
  isHeld = false;
  whileCopying: CopierSurroundings['whileCopying'] = (work) => work();
  /** Entries of the history that belong to the choice. */
  readonly #back: (() => void)[] = [];
  /** How often someone went back without an entry, and so has left the page. */
  left = 0;
  #waiting: (() => void)[] = [];
  readonly #times = new Map<string, number | null>();
  readonly #tab: string[] = [];
  #leave: () => void = () => {};

  constructor(device: Device) {
    this.device = device;
    const { copies, files, images, storage, tabs, begin } = device;
    const around: CopierSurroundings & ChooserSurroundings = {
      queue: {
        files,
        images,
        tryChange: async (changes) => {
          const changed = device.change(changes);
          device.tick();
          return changed;
        },
      },
      removeCopy: async (id) => void copies.delete(id),
      makeRoom: async () => {
        const bytes = this.clearableBytes;
        this.clearableBytes = 0;
        this.freeBytes += bytes;
        return bytes;
      },
      whileCopying: (work) => this.whileCopying(work),
      holdPage: (isHeld) => (this.isHeld = isHeld),
      startSaveWorker: () => this.#start<SaveRequest, SaveReply>((...all) => this.#save(...all)),
      startScanWorker: () =>
        this.#start<File[], ScanReply>((chosen, reply) => {
          const look = () =>
            reply(
              chosen.map((file, index) =>
                this.goneEarly.has(file.name)
                  ? { index, metadata: metadata({}), isUnreadable: true }
                  : { index, metadata: this.#metadataOf(file) },
              ),
            );
          if (this.isLooking) look();
          else this.#lookLater.push(look);
        }),
      begin,
      prepareImages: () => {},
      measureSpace: async (wanted) => Math.min(wanted, this.freeBytes),
      tryApi,
      history: {
        push: (onBack) => void this.#back.push(onBack),
        back: () =>
          void setImmediate(() => {
            const onBack = this.#back.pop();
            if (onBack) onBack();
            else this.left++;
          }),
      },
      tabs: {
        storage: {
          getItem: (key) => storage.get(key) ?? null,
          setItem: (key, value) => void storage.set(key, value),
          removeItem: (key) => void storage.delete(key),
        },
        keys: () => [...storage.keys()],
        join: (tab) => {
          this.#tab.push(tab);
          tabs.add(tab);
        },
        whileAlone: async (work) => work(tabs),
        onLeave: (work) => (this.#leave = work),
      },
    };
    this.copier = new Copier(around, (isComplete) => void this.done.push(isComplete));
    this.chooser = new Chooser(around, this.copier, async () => this.problem);
  }

  #start<Request, Reply>(work: (request: Request, reply: (reply: Reply) => void) => void) {
    const worker = new FakeWorker<Request, Reply>(this.canLoad ? work : () => {});
    if (!this.canLoad) worker.failToLoad();
    return worker as unknown as Worker;
  }

  #metadataOf = ({ name }: File): Metadata =>
    metadata({ capturedAt: this.#times.get(name) ?? null });
  /** Looking into the files goes on. */
  look(): void {
    this.isLooking = true;
    for (const look of this.#lookLater.splice(0)) look();
  }

  async #save(
    { id, file, needsMetadata }: SaveRequest,
    reply: (reply: SaveReply) => void,
  ): Promise<void> {
    if (this.held.has(file.name)) await new Promise<void>((free) => this.#waiting.push(free));
    const refuse = (code: ErrorCode) =>
      reply({ error: { code, stage: 'copy', message: '' } satisfies ErrorInfo });
    if (this.gone.has(file.name)) return refuse('FILE_UNREADABLE');
    if (file.size > this.freeBytes) return refuse('DEVICE_FULL');
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.freeBytes -= file.size;
    this.device.copies.set(id, file);
    this.device.noteActivity();
    reply({ bytes: file.size });
    const hash = sha256(bytes);
    reply(needsMetadata ? { hash, metadata: this.#metadataOf(file) } : { hash });
  }

  /** Copying goes on. */
  release(): void {
    this.held.clear();
    for (const free of this.#waiting.splice(0)) free();
  }

  /** A file of a card. `path` may have folders. */
  file(path: string, content: string, capturedAt: number | null): File {
    const file = new File([content], path.split('/').at(-1) ?? path, { lastModified: 1e12 });
    if (path.includes('/')) Object.assign(file, { webkitRelativePath: path });
    this.#times.set(file.name, capturedAt);
    return file;
  }

  /** Someone closes or reloads it. */
  close(): void {
    this.#leave();
    this.crash();
  }
  crash(): void {
    for (const tab of this.#tab) this.device.tabs.delete(tab);
  }
}
