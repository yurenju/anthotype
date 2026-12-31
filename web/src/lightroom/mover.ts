// Brings photos over from Lightroom, many of them, and for hours. Only the tab
// that uploads does this.
//
// A whole library does not fit into a browser. So the files stay where they are,
// and only a few at a time get a record in the queue of the import. From there,
// they go the way of all others: pictures, announcement, original. The record
// says that there is no copy here, and nothing ever deletes or changes a file in
// the folder.
//
// For each photo, in this order:
//
// 1. The library is asked again, because someone may have deleted it since the
//    beginning, or brought it in another way.
// 2. The file is read once for its hash. What the catalog says may be old.
// 3. It goes into the queue.
// 4. As soon as the library knows it, its flag and stars are sent. They count
//    once for each photo, and the cloud remembers that, see
//    worker/src/library/lightroom.ts. So everything here may happen twice.
// 5. When the original is safe, it is crossed off the list on this device.
//
// When a file cannot be read, that may be the file, the disk or the permission.
// Only in the first case it is left out, and in the others everything waits.
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import {
  type BringMarks,
  type BroughtMarks,
  type CheckedLightroom,
  type CheckLightroom,
  MAX_LIGHTROOM_PHOTOS,
} from '../../../shared/lightroom.ts';
import { nameOf } from '../../../shared/photos.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { json } from '../cloud/api.ts';
import { type Begin, finish } from '../diagnostics/operation.ts';
import { recordOf } from '../import/copier.ts';
import { type Metadata, UNKNOWN } from '../import/exif.ts';
import { sortFile } from '../import/format.ts';
import type { Changes, QueuedFile } from '../import/queue.ts';
import { CLOUD_TROUBLE, isFinished, retried } from '../import/rules.ts';
import type { Moving } from '../import/status.ts';
import type { Clock } from '../page.ts';
import { isThere, mayRead, PhotoFolder } from './folders.ts';
import { type Move, type MoveStore, withLeftOut } from './move-store.ts';
import { bytesOf, type LeftOutReason, type MoveItem, withPartners } from './plan.ts';

/** Files in the queue. Enough that the network never waits for the next one. */
const FILES_AT_ONCE = 12;
/** Less than `FILES_AT_ONCE`, because photos wait in the queue for it. */
const MARKED_AT_ONCE = 6;
/** Asked about at once. What the library says about them gets old. */
const ASKED_AT_ONCE = 50;
const MAX_TRIES = 3;
const MINUTE = 60_000;

/** Everything around it that a test replaces, like `UploaderSurroundings`. */
export interface MoverSurroundings {
  store: MoveStore;
  queue: {
    readonly files: ReadonlyMap<string, QueuedFile>;
    tryChange(changes: Changes): Promise<Result<null>>;
  };
  tryApi<T>(path: string, init?: RequestInit): Promise<Result<T>>;
  /** SHA-256 in hex. The file may have hundreds of megabytes. */
  tryHash(file: File): Promise<Result<string>>;
  readMetadata(file: File): Promise<Metadata>;
  clock: Clock;
  begin: Begin;
}
/** What the uploader knows. */
export interface UploadProgress {
  bytesSentOf(id: string): number;
  readonly bytesPerSecond: number | null;
  readonly trouble: ErrorCode | null;
}

/** A photo whose turn it is. */
interface Active {
  item: MoveItem;
  /** Of the file, or what the catalog says of one that is in the library already. */
  hash: string;
  isStored: boolean;
}

export class Mover {
  #move: Move | null = null;
  #uploads = new Map<string, MoveItem>();
  #marks = new Map<string, MoveItem>();
  readonly #active = new Map<string, Active>();
  /** Photos whose marks the cloud has. */
  readonly #marked = new Set<string>();
  /** What the library has said about the next ones. */
  readonly #asked = new Map<string, MoveItem & { checked: CheckedLightroom['photos'][0] }>();
  /** How often a file has failed for reasons of the cloud. */
  readonly #tries = new Map<string, number>();
  #folders = new Map<number, PhotoFolder>();
  #isOn = false;
  #running: Promise<void> | null = null;
  /** The list is being replaced, and what still runs belongs to the old one. */
  #loading = 0;
  /** Something has happened while it was running. */
  #isAgain = false;
  #waitUntil = 0;
  #failures = 0;
  #cancelTick: () => void = () => {};
  /** Why nothing can be read. */
  #blocked: 'permission' | 'folder' | null = null;
  /** It did not go on by itself after someone had opened the page, or it has stopped since. */
  #isInterrupted = false;
  #trouble: ErrorCode | null = null;
  readonly #around: MoverSurroundings;
  readonly #progress: UploadProgress;
  readonly #onChange: () => void;

  /** `onChange` must not call `tick`, because it is called at the end of each. */
  constructor(around: MoverSurroundings, progress: UploadProgress, onChange: () => void) {
    this.#around = around;
    this.#progress = progress;
    this.#onChange = onChange;
  }

  /** The uploader may go on with the files from Lightroom. */
  get isMoving(): boolean {
    const { isPaused = true, hasEnded = true } = this.#move ?? {};
    return !isPaused && !hasEnded && this.#blocked === null;
  }

  /** This tab is the one that uploads now, or another one has changed the list. */
  async load(): Promise<void> {
    this.#loading++;
    await this.#running;
    await this.#load();
    this.#loading--;
    this.#onChange();
    this.tick();
  }
  async #load(): Promise<void> {
    const read = await this.#around.store.tryRead();
    if (!read.ok) return report(read);
    const before = this.#move;
    this.#move = null;
    if (read.value) {
      const { left, ...move } = read.value;
      if (move.id !== before?.id) this.#begin(move, left);
      this.#move = move;
      if (before === null && move.isPaused) this.#isInterrupted = true;
      await this.#lookAtFolders();
    } else this.#begin(null, { uploads: [], marks: [] });
    await this.#removeOrphans();
  }

  #begin(move: Move | null, { uploads, marks }: { uploads: MoveItem[]; marks: MoveItem[] }): void {
    this.#uploads = new Map(uploads.map((item) => [item.id, item]));
    this.#marks = new Map(marks.map((item) => [item.id, item]));
    for (const known of [this.#active, this.#marked, this.#asked, this.#tries]) known.clear();
    this.#folders = new Map(move?.roots.map(({ id, folder }) => [id, new PhotoFolder(folder)]));
    this.#blocked = null;
    this.#isInterrupted = false;
    this.#wake();
  }

  #wake(): void {
    this.#waitUntil = 0;
    this.#failures = 0;
    this.#trouble = null;
  }

  /** Someone is logged in. */
  set(isOn: boolean): void {
    if (isOn === this.#isOn) return;
    this.#isOn = isOn;
    this.#wake();
    this.tick();
  }

  /** The network is back, or someone wants to try again now. */
  wake(): void {
    this.#wake();
    this.tick();
  }

  // -- The folders --

  /** Whether everything can be read. Asks nobody. */
  async #lookAtFolders(): Promise<boolean> {
    const roots = this.#move?.roots ?? [];
    let blocked: 'permission' | 'folder' | null = null;
    // Only marks may be left, and they need no file.
    for (const { folder } of this.#uploads.size > 0 ? roots : []) {
      if (!(await mayRead(folder))) blocked = 'permission';
      else if (blocked === null && !(await isThere(folder))) blocked = 'folder';
    }
    this.#blocked = blocked;
    if (blocked) this.#isInterrupted = true;
    return blocked === null;
  }

  /**
   * Someone wants to go on. The page has asked for the permission before this,
   * because only the press of a button may do that.
   */
  async resume(): Promise<void> {
    const { id } = this.#move ?? {};
    if (!id) return;
    for (const folder of this.#folders.values()) folder.forget();
    if (await this.#lookAtFolders()) {
      this.#isInterrupted = false;
      await this.#revive();
    }
    await this.#note((move) => ({ ...move, isPaused: false }));
    this.wake();
    this.#onChange();
  }

  async pause(): Promise<void> {
    await this.#note((move) => ({ ...move, isPaused: true }));
    this.#onChange();
  }

  /** The files that could not be read while the disk was gone. */
  async #revive(): Promise<void> {
    const put = this.#mine().flatMap((file) => (file.stored ? [] : (retried(file, true) ?? [])));
    if (put.length) report(await this.#around.queue.tryChange({ put }));
  }

  /** For the uploader. */
  async tryOpen(id: string): Promise<Result<File>> {
    const item = this.#uploads.get(id);
    const folder = item && this.#folders.get(item.root);
    if (folder) return folder.tryOpen(item.path);
    const message = 'not in the list anymore';
    return failed(new AppError({ code: 'DEVICE_FILE_MISSING', stage: 'lightroom', message }));
  }

  // -- The queue --

  #mine = (): QueuedFile[] =>
    [...this.#around.queue.files.values()].filter(({ lightroom }) => lightroom !== undefined);

  /** What an import that was replaced or forgotten has left there. Nobody could open it. */
  async #removeOrphans(): Promise<void> {
    const remove = this.#mine()
      .filter(({ lightroom = '', stored }) => !stored && !this.#uploads.has(lightroom))
      .map(({ id }) => id);
    if (remove.length) report(await this.#around.queue.tryChange({ remove }));
  }

  /** Someone may import the same file in the usual way at the same time. Then that record counts. */
  #recordOf({ item, hash }: Active): QueuedFile | undefined {
    const files = [...this.#around.queue.files.values()];
    return (
      files.find(({ lightroom }) => lightroom === item.id) ??
      files.find((file) => file.hash === hash)
    );
  }

  /** It still looks at this record. */
  isUsing = ({ lightroom }: QueuedFile): boolean =>
    lightroom !== undefined && this.#active.has(lightroom);

  // -- Step by step --

  /** Every change of the queue calls it. */
  tick(): void {
    this.#cancelTick();
    if (!this.#isOn || !this.isMoving || this.#loading > 0) return;
    if (this.#running) {
      this.#isAgain = true;
      return;
    }
    const wait = this.#waitUntil - this.#around.clock.now();
    if (wait > 0) this.#cancelTick = this.#around.clock.after(wait, () => this.tick());
    else this.#running = this.#run();
  }

  async #run(): Promise<void> {
    try {
      do {
        this.#isAgain = false;
        await this.#settle();
        // One after the other, because each of them may stop everything.
        while (this.#mayGoOn() && ((await this.#bring()) || (await this.#feed())));
      } while (this.#isAgain && this.#mayGoOn());
      const isEmpty = this.#uploads.size + this.#marks.size === 0;
      if (isEmpty && this.#mayGoOn()) await this.#note((move) => ({ ...move, hasEnded: true }));
    } finally {
      this.#running = null;
      this.#onChange();
      if (this.#isAgain || this.#waitUntil > this.#around.clock.now()) this.tick();
    }
  }

  #mayGoOn = (): boolean =>
    this.#isOn &&
    this.isMoving &&
    this.#loading === 0 &&
    this.#waitUntil <= this.#around.clock.now();

  /** Everything waits for a moment, and longer each time. */
  #failed(error: AppError): void {
    console.warn(error);
    this.#trouble = error.code;
    const wait = Math.min(
      error.code === 'OFFLINE' ? MINUTE : 30 * MINUTE,
      1000 * 2 ** this.#failures,
    );
    this.#failures++;
    this.#waitUntil = this.#around.clock.now() + wait;
  }
  #succeeded(): void {
    this.#failures = 0;
    this.#trouble = null;
  }

  async #note(change: (move: Move) => Move, done?: string[]): Promise<void> {
    const { id } = this.#move ?? {};
    if (!id) return;
    const changed = await this.#around.store.tryChange(id, change, done);
    if (!changed.ok) {
      // It only means that something is done twice after a reload.
      report(changed);
      if (this.#move?.id === id) this.#move = change(this.#move);
    } else if (changed.value && this.#move?.id === id) this.#move = changed.value;
    for (const each of done ?? []) this.#forget(each);
    this.#onChange();
  }
  #forget(id: string): void {
    this.#uploads.delete(id);
    this.#marks.delete(id);
    this.#active.delete(id);
    this.#asked.delete(id);
  }

  /** Crosses off what is done, and looks at what did not work. */
  async #settle(): Promise<void> {
    const done: MoveItem[] = [];
    for (const active of [...this.#active.values()]) {
      const { item, isStored } = active;
      const record = this.#recordOf(active);
      if (!record && !isStored) {
        // Someone has deleted the photo, or it is safe already. The library knows.
        this.#active.delete(item.id);
        continue;
      }
      const isSafe = isStored || (record?.stored && (isFinished(record) || record.failure));
      if (isSafe) {
        if (this.#hasMarks(item)) done.push(item);
      } else if (record?.failure) await this.#lookAtFailure(active, record, record.failure);
    }
    if (done.length === 0) return;
    const bytes = bytesOf(done);
    await this.#note(
      (move) => ({
        ...move,
        photosDone: move.photosDone + done.length,
        bytesDone: move.bytesDone + bytes,
      }),
      done.map(({ id }) => id),
    );
  }

  #hasMarks = ({ id, isMarked }: MoveItem): boolean => isMarked || this.#marked.has(id);

  async #lookAtFailure({ item }: Active, record: QueuedFile, code: ErrorCode): Promise<void> {
    if (code === 'DEVICE_FILE_MISSING' && !(await this.#lookAtFolders())) return;
    const isMine = record.lightroom === item.id;
    if (isMine && CLOUD_TROUBLE.has(code)) {
      // The cloud has no room, or not for today. That says nothing about the
      // photo, so it is never left out for this.
      this.#failed(new AppError({ code, stage: 'upload', message: record.name }));
      const again = retried(record, true);
      if (again) report(await this.#around.queue.tryChange({ put: [again] }));
      return;
    }
    const isFile = code.startsWith('DEVICE_') || /^(RAW|IMAGE)_/.test(code);
    const tries = (this.#tries.get(item.id) ?? 0) + 1;
    this.#tries.set(item.id, tries);
    if (isMine && !isFile && tries < MAX_TRIES) {
      const again = retried(record, true);
      if (again) report(await this.#around.queue.tryChange({ put: [again] }));
      return;
    }
    if (isMine) report(await this.#around.queue.tryChange({ remove: [record.id] }));
    await this.#leaveOut(item, isFile ? 'unreadable' : 'refused');
  }

  async #leaveOut(item: MoveItem, reason: LeftOutReason): Promise<void> {
    await this.#note(
      (move) => ({
        ...move,
        ...withLeftOut(move, reason),
        photos: move.photos - 1,
        bytes: move.bytes - item.size,
      }),
      [item.id],
    );
  }

  /** Someone has deleted it here. That is not worth a word. */
  #skip = ({ id, size }: MoveItem): Promise<void> =>
    this.#note((move) => ({ ...move, photos: move.photos - 1, bytes: move.bytes - size }), [id]);

  /** Whether it has sent some marks. */
  async #bring(): Promise<boolean> {
    const announced = [...this.#active.values()].flatMap((active) => {
      if (this.#hasMarks(active.item)) return [];
      const record = this.#recordOf(active);
      return active.isStored || record?.photoId ? [active] : [];
    });
    const others = [...this.#marks.values()].flatMap((item) =>
      item.hash && !this.#marked.has(item.id) ? [{ item, hash: item.hash }] : [],
    );
    const some = [...announced, ...others].slice(0, MAX_LIGHTROOM_PHOTOS);
    // Several at once, because each request counts. The last ones do not wait.
    const isOnItsWay = (active: Active) => !active.isStored && !this.#recordOf(active)?.stored;
    const mayWait = some.length < MARKED_AT_ONCE && [...this.#active.values()].some(isOnItsWay);
    if (some.length === 0 || mayWait) return false;
    const attempt = this.#failures + 1;
    const operation = this.#around.begin('lightroom-marks', { photos: some.length, attempt });
    const request: BringMarks = {
      photos: some.map(({ item: { id, flag, stars }, hash }) => ({ id, hash, flag, stars })),
    };
    operation.step('request');
    const brought = await this.#around.tryApi<BroughtMarks>('/api/lightroom/marks', json(request));
    finish(operation, brought);
    if (!brought.ok) {
      this.#failed(brought.error);
      return false;
    }
    this.#succeeded();
    // Someone has deleted the others in the meantime. There is nothing to mark.
    for (const { item } of some) this.#marked.add(item.id);
    const done = some.map(({ item }) => item.id).filter((id) => this.#marks.has(id));
    if (done.length) await this.#note((move) => move, done);
    await this.#settle();
    return true;
  }

  /** Whether it has brought the next photo on its way. */
  async #feed(): Promise<boolean> {
    if (this.#active.size >= FILES_AT_ONCE) return false;
    const next = [...this.#uploads.values()].find(({ id }) => !this.#active.has(id));
    if (!next) return false;
    if (!this.#asked.has(next.id) && !(await this.#ask())) return false;
    // The files of one photo go together, so that they find each other.
    const group = [...this.#asked.values()].filter(({ group }) => group === next.group);
    const put: QueuedFile[] = [];
    for (const item of group) {
      if (this.#active.has(item.id)) continue;
      const { state, isMarked } = item.checked;
      if (isMarked) this.#marked.add(item.id);
      if (state === 'removed') {
        await this.#skip(item);
      } else if (state === 'stored') {
        this.#active.set(item.id, { item, hash: item.hash ?? '', isStored: true });
      } else {
        const others = [...this.#active.values()].filter(
          (other) => other.item.group === item.group,
        );
        const partner = put[0] ?? others.map((other) => this.#recordOf(other)).find(Boolean);
        const record = await this.#prepare(item, partner);
        if (!this.#mayGoOn()) return false;
        if (record) put.push(record);
      }
    }
    if (put.length) {
      const queued = await this.#around.queue.tryChange({ put });
      if (!queued.ok) {
        for (const { lightroom = '' } of put) this.#active.delete(lightroom);
        this.#failed(queued.error);
        return false;
      }
    }
    for (const { id } of group) this.#asked.delete(id);
    await this.#settle();
    return true;
  }

  /** The next photos. Also those without a hash, which the cloud may know by their id. */
  async #ask(): Promise<boolean> {
    const waiting = [...this.#uploads.values()].filter(({ id }) => !this.#active.has(id));
    const last = waiting[ASKED_AT_ONCE - 1];
    // Not only a part of a photo.
    const next = waiting.filter(
      ({ group }, index) => index < ASKED_AT_ONCE || group === last?.group,
    );
    const checked = await this.#tryCheck(next.map(({ id, hash }) => ({ id, hash })));
    if (!checked.ok) {
      this.#failed(checked.error);
      return false;
    }
    this.#succeeded();
    this.#asked.clear();
    const unknown = { state: 'new', isMarked: false } as const;
    const asked = next.map((item, i) => ({ ...item, checked: checked.value[i] ?? unknown }));
    for (const item of withPartners(asked)) this.#asked.set(item.id, item);
    return true;
  }

  async #tryCheck(photos: CheckLightroom['photos']): Promise<Result<CheckedLightroom['photos']>> {
    const answer = await this.#around.tryApi<CheckedLightroom>(
      '/api/lightroom/check',
      json({ photos } satisfies CheckLightroom),
    );
    return answer.ok ? ok(answer.value.photos) : answer;
  }

  /** Reads the file. Null when it does not go into the queue, for whatever reason. */
  async #prepare(item: MoveItem, partner?: QueuedFile): Promise<QueuedFile | null> {
    // It is there since before a reload.
    const before = this.#mine().find(({ lightroom }) => lightroom === item.id);
    if (before) {
      this.#active.set(item.id, { item, hash: before.hash, isStored: false });
      return null;
    }
    const opened = await this.tryOpen(item.id);
    const hashed = opened.ok ? await this.#around.tryHash(opened.value) : opened;
    if (!opened.ok || !hashed.ok) {
      const { error } = hashed.ok ? { error: null } : hashed;
      if (error?.code === 'PROGRAM_NOT_LOADED') this.#failed(error);
      else if (await this.#lookAtFolders()) await this.#leaveOut(item, 'unreadable');
      return null;
    }
    const hash = hashed.value;
    if (hash !== item.hash) {
      // The catalog has something old. The library may have the real one.
      const checked = await this.#tryCheck([{ id: item.id, hash }]);
      if (!checked.ok) {
        this.#failed(checked.error);
        return null;
      }
      const state = checked.value[0]?.state;
      if (state === 'removed') {
        await this.#skip(item);
        return null;
      }
      if (state === 'stored') {
        this.#active.set(item.id, { item, hash, isStored: true });
        return null;
      }
    }
    this.#active.set(item.id, { item, hash, isStored: false });
    // The same content under another name, or someone imports it right now.
    if ([...this.#around.queue.files.values()].some((file) => file.hash === hash)) return null;
    const file = opened.value;
    const name = nameOf(item.path);
    const sorted = sortFile(name);
    const metadata = await this.#around.readMetadata(file).catch(() => UNKNOWN);
    const id = crypto.randomUUID();
    const photo = partner?.photo ?? id;
    return {
      ...recordOf({
        ...{ file, name, metadata },
        kind: sorted.is === 'photo' ? sorted.kind : 'other',
        displayable: true,
      }),
      ...{ id, photo, choice: photo, hash, joins: null, lightroom: item.id },
      importId: this.#move?.id ?? id,
    };
  }

  // -- What the page says --

  get status(): Moving | null {
    const move = this.#move;
    if (!move) return null;
    let { photosDone, bytesDone: bytes } = move;
    for (const active of this.#active.values()) {
      const record = this.#recordOf(active);
      if (!record) continue;
      // It is only crossed off together with some others.
      if (record.stored) photosDone++;
      bytes += record.stored ? active.item.size : this.#progress.bytesSentOf(record.id);
    }
    const bytesDone = Math.min(move.bytes, bytes);
    const { bytesPerSecond: speed } = this.#progress;
    const state = move.hasEnded ? 'done' : move.isPaused ? 'paused' : (this.#blocked ?? 'running');
    return {
      ...{ id: move.id, state, photos: move.photos, photosDone },
      ...{ bytes: move.bytes, bytesDone, leftOut: move.leftOut },
      minutesLeft:
        state === 'running' && speed
          ? Math.max(1, Math.ceil((move.bytes - bytesDone) / speed / 60))
          : null,
      trouble: state === 'running' ? (this.#trouble ?? this.#progress.trouble) : null,
      isInterrupted: this.#isInterrupted && state !== 'done' && state !== 'running',
    };
  }
}

function report(result: Result<unknown>): void {
  if (!result.ok) console.warn(result.error);
}
