// A computer with a folder of Lightroom and an open library, all in memory. The
// uploader is the real one.
import assert from 'node:assert/strict';
import { AppError, type ErrorCode } from '../../../../shared/errors.ts';
import type { LightroomAlbum } from '../../../../shared/lightroom.ts';
import { failed, ok, type Result } from '../../../../shared/result.ts';
import { tryApi } from '../../cloud/api.ts';
import { UNKNOWN } from '../../import/exif.ts';
import type { ImagesRequest } from '../../import/images.worker.ts';
import { sha256 } from '../../import/testing/cloud.ts';
import { Device, drawn, EVENING, type Tab } from '../../import/testing/device.ts';
import type { Items, Move, MoveStore } from '../move-store.ts';
import { Mover } from '../mover.ts';
import type { MoveItem } from '../plan.ts';
import { FakeFolder } from './folder.ts';

/** IndexedDB. */
export class FakeMoveStore implements MoveStore {
  move: Move | null = null;
  items: Items = { uploads: [], marks: [] };

  tryRead = async () => ok(this.move && { ...this.move, left: structuredClone(this.items) });
  tryStart = async (move: Move, items: Items): Promise<Result<null>> => {
    this.move = move;
    this.items = items;
    return ok(null);
  };
  tryChange = async (id: string, change: (move: Move) => Move, done: string[] = []) => {
    if (this.move?.id !== id) return ok(null);
    this.move = change(this.move);
    const isLeft = (item: MoveItem) => !done.includes(item.id);
    this.items = {
      uploads: this.items.uploads.filter(isLeft),
      marks: this.items.marks.filter(isLeft),
    };
    return ok(this.move);
  };
  tryClear = async (): Promise<Result<null>> => {
    this.move = null;
    this.items = { uploads: [], marks: [] };
    return ok(null);
  };
}

export class Computer {
  readonly device: Device;
  readonly folder = new FakeFolder('Pictures');
  readonly store = new FakeMoveStore();
  tab: Tab | null = null;
  mover: Mover | null = null;
  /** The most files that were in the queue at the same time and not safe. */
  mostQueued = 0;
  hashed = 0;
  /** How each file stands, by its name. */
  readonly orientations = new Map<string, number>();
  /** Files with steps on this device that the cloud has not seen, by their hash. */
  readonly edited = new Set<string>();
  /** What was turned, and from what. */
  readonly drawn: string[] = [];
  /** Why no picture can be turned. */
  turnProblem: ErrorCode | null = null;
  whileDrawing: () => void = () => {};
  /** What the file itself says. */
  capturedAt: (name: string) => number | null = () => EVENING;
  readonly #importId = crypto.randomUUID();

  constructor(device = new Device()) {
    this.device = device;
  }

  /** A photo in the folder and in the catalog. A number later was taken later. */
  photo(path: string, more: Partial<MoveItem> & { content?: string } = {}): MoveItem {
    const { content = `content of ${path}`, ...item } = more;
    this.folder.put(path, content);
    const bytes = new TextEncoder().encode(content);
    return {
      ...{ id: path.replace(/\W/g, '-').padEnd(32, '0'), root: 1, path },
      ...{ hash: sha256(bytes), size: bytes.length, flag: 0, stars: 0, group: path },
      ...{ isMarked: false, partners: [], importId: this.#importId },
      ...item,
    };
  }

  /** Someone presses the button. */
  async start(
    uploads: MoveItem[],
    marks: MoveItem[] = [],
    albums: LightroomAlbum[] = [],
  ): Promise<void> {
    const started = await this.store.tryStart(
      {
        ...{ id: crypto.randomUUID(), roots: [{ id: 1, folder: this.folder }] },
        ...{ isPaused: false, hasEnded: false, photos: uploads.length, photosDone: 0 },
        ...{ bytes: uploads.reduce((sum, { size }) => sum + size, 0), bytesDone: 0, leftOut: {} },
        ...{ marks: marks.length, albums, albumsDone: [], notTurned: 0 },
      },
      { uploads, marks },
    );
    assert.ok(started.ok);
    await this.mover?.load();
  }

  async open(): Promise<Mover> {
    const { device } = this;
    const tab = await device.open();
    const around = {
      store: this.store,
      queue: {
        files: device.files,
        images: device.images,
        tryChange: (changes: Parameters<Device['change']>[0]) => device.tryChange(changes),
      },
      tryApi,
      tryHash: async (file: File): Promise<Result<string>> => {
        this.hashed++;
        // Reading takes a while, so that a test can do something in between.
        await new Promise(setImmediate);
        try {
          return ok(await device.digest(await file.arrayBuffer()));
        } catch (thrown) {
          const message = String(thrown);
          return failed(new AppError({ code: 'FILE_UNREADABLE', stage: 'test', message }));
        }
      },
      readMetadata: async ({ name }: File) => ({
        ...UNKNOWN,
        capturedAt: this.capturedAt(name),
      }),
      readOrientation: async ({ name }: File) => this.orientations.get(name) ?? 1,
      turning: {
        tryApi,
        tryFetchImage: async (path: string): Promise<Result<Blob>> => {
          const response = await fetch(path);
          if (response.ok) return ok(await response.blob());
          return failed(new AppError({ code: 'NOT_FOUND', stage: 'test', message: '' }));
        },
        tryMakeImages: async ({ file, turns }: ImagesRequest) => {
          this.whileDrawing();
          if (this.turnProblem) {
            return failed(new AppError({ code: this.turnProblem, stage: 'test', message: '' }));
          }
          this.drawn.push(await file.text());
          return drawn({ preview: new Blob([`turned by ${turns}`]), width: 200, height: 300 });
        },
        hasOwnSteps: async (hash: string) => ok(this.edited.has(hash)),
        digest: device.digest,
        me: { device: 'this one', kind: 'computer' } as const,
        now: device.clock.now,
      },
      clock: device.clock,
      begin: device.begin,
    };
    const mover = new Mover(around, tab.uploader, () => this.#showUpload());
    this.tab = tab;
    this.mover = mover;
    device.openLightroom = (id) => mover.tryOpen(id);
    device.onChange = () => this.#show();
    await mover.load();
    mover.set(true);
    this.#show();
    return mover;
  }
  /** What importer.ts does after every change. */
  #show(): void {
    this.device.noteActivity();
    const waiting = [...this.device.files.values()].filter(
      ({ lightroom, stored }) => lightroom && !stored,
    );
    this.mostQueued = Math.max(this.mostQueued, waiting.length);
    this.#showUpload();
    this.mover?.tick();
  }
  #showUpload(): void {
    this.device.noteActivity();
    this.tab?.uploader.set({ lightroom: !this.mover?.isMoving });
    this.tab?.uploader.tick();
  }
  close(): void {
    this.tab?.close();
    this.mover?.set(false);
    this.tab = this.mover = null;
    this.device.onChange = () => {};
  }

  /** In the middle of everything else. */
  async whenStored(isTrue: (names: string[]) => boolean): Promise<void> {
    for (let round = 0; round < 5000; round++) {
      if (isTrue(this.device.cloud.stored)) return;
      await new Promise(setImmediate);
    }
    throw new Error(`it never happened: ${isTrue.toString()}`);
  }
  untilDone = (): Promise<void> => this.device.until(() => this.store.move?.hasEnded === true);
}
