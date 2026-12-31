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
// 4. As soon as the library knows it, its flag and stars are sent, also when
//    someone pauses right then. They count once for each photo, and the cloud
//    remembers that, see worker/src/library/lightroom.ts. So everything here may
//    happen twice.
// 5. When the original is safe, it goes into its albums, and it is turned the way
//    Lightroom shows it (turn.ts). Both count once, like the flag and the stars.
// 6. Then it is crossed off the list on this device.
//
// Photos that the library had before only need 4 and 5. Most of them are turned from
// their preview in the cloud. A RAW next to a JPEG has none, and needs its file.
//
// When a file cannot be read, that may be the file, the disk or the permission.
// Only in the first case it is left out, and in the others everything waits. If
// the library knows it by then, it takes that back, because only what comes over
// is shown there. A file that has changed begins again, once.
//
// What someone deletes here stays deleted. In the trash, a photo still gets its
// original, or it would come back without one.
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import {
  type BringAlbums,
  type BringMarks,
  type BroughtAlbums,
  type BroughtMarks,
  type CheckedLightroom,
  type CheckLightroom,
  type LightroomMarks,
  type LightroomPhoto,
  MAX_LIGHTROOM_ALBUMS,
  MAX_LIGHTROOM_ENTRIES,
  MAX_LIGHTROOM_PHOTOS,
  type WithdrawFile,
  type WithdrawnFile,
} from '../../../shared/lightroom.ts';
import { nameOf } from '../../../shared/photos.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { json } from '../cloud/api.ts';
import { type Begin, finish } from '../diagnostics/operation.ts';
import { recordOf } from '../import/copier.ts';
import { type Metadata, UNKNOWN } from '../import/exif.ts';
import { sortFile } from '../import/format.ts';
import type { Changes, QueuedFile, QueuedImages } from '../import/queue.ts';
import { CLOUD_TROUBLE, isFinished, isTouched, modifiedAtOf, retried } from '../import/rules.ts';
import type { Moving } from '../import/status.ts';
import type { Clock } from '../page.ts';
import { isThere, mayRead, PhotoFolder } from './folders.ts';
import { type Move, type MoveStore, withLeftOut } from './move-store.ts';
import { bytesOf, type Checked, type LeftOutReason, type MoveItem, withPartners } from './plan.ts';
import {
  isHopeless,
  type Turns,
  turnsBetween,
  type TurnSurroundings,
  type ToTurn,
  tryTurn,
} from './turn.ts';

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
    readonly images: ReadonlyMap<string, QueuedImages>;
    tryChange(changes: Changes): Promise<Result<null>>;
  };
  tryApi<T>(path: string, init?: RequestInit): Promise<Result<T>>;
  /** SHA-256 in hex. The file may have hundreds of megabytes. */
  tryHash(file: File): Promise<Result<string>>;
  readMetadata(file: File): Promise<Metadata>;
  /** How the file stands, 1 to 8 like in EXIF. */
  readOrientation(file: File): Promise<number | null>;
  turning: TurnSurroundings;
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
  /** Of a file that was in the library before. */
  known?: { photo: string; size: number } | null;
}

/** Why a photo stays in Lightroom when this went wrong. */
function reasonOf(code: ErrorCode): LeftOutReason {
  if (code === 'RAW_UNSUPPORTED' || code === 'RAW_SENSOR_UNSUPPORTED') return 'raw';
  if (code === 'IMAGE_UNSUPPORTED' || code === 'IMAGE_COLORS_UNSUPPORTED') return 'format';
  return isAboutFile(code) ? 'unreadable' : 'refused';
}
const isAboutPicture = (code: ErrorCode): boolean => /^(RAW|IMAGE)_/.test(code);
const isAboutFile = (code: ErrorCode): boolean =>
  code.startsWith('DEVICE_') || isAboutPicture(code);

export class Mover {
  #move: Move | null = null;
  #uploads = new Map<string, MoveItem>();
  #marks = new Map<string, MoveItem>();
  readonly #active = new Map<string, Active>();
  /** Photos whose marks the cloud has. */
  readonly #marked = new Set<string>();
  /** Photos that are in their albums by now. */
  readonly #filled = new Set<string>();
  /** How far each one has to be turned, when that is known. */
  readonly #turns = new Map<string, Turns>();
  /** Photos that stand right by now, but the cloud has not heard of it. */
  readonly #upright = new Set<string>();
  /** The cloud knows it, or it did not work. */
  readonly #turned = new Set<string>();
  /** What the library has said about the next ones. */
  readonly #asked = new Map<string, MoveItem & { checked: CheckedLightroom['photos'][0] }>();
  /** Photos of the library that nobody can turn without their file. */
  readonly #needsFile = new Set<string>();
  /** How often a file has failed, but may work the next time. */
  readonly #tries = new Map<string, number>();
  /** Files that had changed and have begun again. */
  readonly #renewed = new Set<string>();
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
  /** See `Moving`. */
  #news = 0;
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
    // They are there since before a reload. The cloud may know them, so they go on
    // whatever has become of their photo, and their marks must not wait.
    for (const { lightroom = '', hash } of this.#mine()) {
      const item = this.#uploads.get(lightroom);
      if (item && !this.#active.has(item.id)) {
        this.#active.set(item.id, { item, hash, isStored: false });
      }
    }
  }

  #begin(move: Move | null, { uploads, marks }: { uploads: MoveItem[]; marks: MoveItem[] }): void {
    this.#uploads = new Map(uploads.map((item) => [item.id, item]));
    this.#marks = new Map(marks.map((item) => [item.id, item]));
    for (const known of [
      ...[this.#active, this.#marked, this.#asked, this.#tries, this.#renewed],
      ...[this.#filled, this.#turns, this.#upright, this.#turned, this.#needsFile],
    ]) {
      known.clear();
    }
    for (const { id, turns } of marks) if (turns !== undefined) this.#turns.set(id, turns);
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
    let blocked: 'permission' | 'folder' | null = null;
    // Of those that only get marks, most need no file.
    const marks = [...this.#marks.values()].filter(
      (item) => this.#needsFile.has(item.id) && this.#needsTurn(item),
    );
    const needed = new Set([...this.#uploads.values(), ...marks].map(({ root }) => root));
    for (const { id, folder } of this.#move?.roots ?? []) {
      if (!needed.has(id)) continue;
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
    // It may have been a day, and someone may have deleted some of them.
    this.#asked.clear();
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
    this.tick();
  }

  /** The files that could not be read while the disk was gone. */
  async #revive(): Promise<void> {
    const put = this.#mine().flatMap((file) => (file.stored ? [] : (retried(file, true) ?? [])));
    if (put.length) report(await this.#around.queue.tryChange({ put }));
  }

  /** For the uploader, and to turn a photo. */
  async tryOpen(id: string): Promise<Result<File>> {
    const item = this.#uploads.get(id) ?? this.#marks.get(id);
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

  /**
   * Finds the record of a photo. The same content is only sent once, so it may be
   * the one of another photo or of the usual import. When that one has failed, it
   * does not count, and this photo tries it on its own.
   */
  #records(): (active: Active) => QueuedFile | undefined {
    const own = new Map<string, QueuedFile>();
    const byHash = new Map<string, QueuedFile>();
    for (const file of this.#around.queue.files.values()) {
      if (file.lightroom !== undefined) own.set(file.lightroom, file);
      if (!hasFailed(file) && !byHash.has(file.hash)) byHash.set(file.hash, file);
    }
    return ({ item, hash }) => own.get(item.id) ?? byHash.get(hash);
  }

  /** It still looks at this record. */
  isUsing = ({ lightroom }: QueuedFile): boolean =>
    lightroom !== undefined && this.#active.has(lightroom);

  // -- Step by step --

  /** Every change of the queue calls it. */
  tick(): void {
    this.#cancelTick();
    if (!this.#isOn || this.#loading > 0) return;
    if (!this.isMoving && this.#announced().length === 0) return;
    if (this.#running) {
      this.#isAgain = true;
      return;
    }
    const wait = this.#waitUntil - this.#around.clock.now();
    if (wait > 0) this.#cancelTick = this.#around.clock.after(wait, () => this.tick());
    else {
      // Not at once: what it does may call this again before it is known to run.
      this.#running = Promise.resolve().then(() => this.#run());
    }
  }

  async #run(): Promise<void> {
    try {
      do {
        this.#isAgain = false;
        await this.#settle();
        // Someone has paused, or the folder is gone. Marks need neither.
        if (!this.isMoving) while (this.#mayWork() && (await this.#bring()));
        // One after the other, because each of them may stop everything.
        while (
          this.#mayGoOn() &&
          ((await this.#bring()) ||
            (await this.#feed()) ||
            (await this.#fillAlbums()) ||
            (await this.#turnNext()))
        );
      } while (this.#isAgain && this.#mayWork());
      const isEmpty = this.#uploads.size + this.#marks.size === 0;
      if (isEmpty && this.#mayGoOn()) await this.#note((move) => ({ ...move, hasEnded: true }));
    } finally {
      this.#running = null;
      this.#onChange();
      if (this.#isAgain || this.#waitUntil > this.#around.clock.now()) this.tick();
    }
  }

  #mayWork = (): boolean =>
    this.#isOn && this.#loading === 0 && this.#waitUntil <= this.#around.clock.now();
  #mayGoOn = (): boolean => this.isMoving && this.#mayWork();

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
    const recordOf = this.#records();
    for (const active of [...this.#active.values()]) {
      const { item, isStored } = active;
      const record = recordOf(active);
      if (!record && !isStored) {
        // Someone has deleted the photo, or it is safe already. The library knows.
        this.#active.delete(item.id);
        continue;
      }
      if (isSafe(active, record)) {
        if (this.#hasAll(item)) done.push(item);
      } else if (record?.failure && this.isMoving)
        await this.#lookAtFailure(active, record, record.failure);
    }
    // Older lists may have one without a hash. The cloud cannot know which file it is.
    const others = [...this.#marks.values()].filter((item) => !item.hash || this.#hasAll(item));
    if (done.length + others.length === 0) return;
    const bytes = bytesOf(done);
    await this.#note(
      (move) => ({
        ...move,
        photosDone: move.photosDone + done.length,
        bytesDone: move.bytesDone + bytes,
      }),
      [...done, ...others].map(({ id }) => id),
    );
  }

  #hasMarks = ({ id, isMarked }: MoveItem): boolean => isMarked || this.#marked.has(id);
  #needsAlbums = ({ id, albums = [] }: MoveItem): boolean =>
    albums.length > 0 && !this.#filled.has(id);
  #needsTurn = ({ id, orientation, turns }: MoveItem): boolean =>
    (orientation !== undefined || turns !== undefined) && !this.#turned.has(id);
  #hasAll = (item: MoveItem): boolean =>
    this.#hasMarks(item) && !this.#needsAlbums(item) && !this.#needsTurn(item);

  async #lookAtFailure(active: Active, record: QueuedFile, code: ErrorCode): Promise<void> {
    const { item } = active;
    if (CLOUD_TROUBLE.has(code)) {
      // The cloud has no room, or not for today. That says nothing about the
      // photo, so it is never left out for this.
      this.#failed(new AppError({ code, stage: 'upload', message: record.name }));
      return this.#tryAgain(record);
    }
    // Whatever the error says, it may only be the disk.
    const opened = await this.tryOpen(item.id);
    const isInDoubt = !opened.ok || isAboutFile(code);
    if (isInDoubt && !(await this.#lookAtFolders())) return;
    let isSame = opened.ok;
    if (opened.ok && (code === 'UPLOAD_CORRUPT' || isTouched(record, opened.value))) {
      const hashed = await this.#around.tryHash(opened.value);
      if (!hashed.ok && hashed.error.code === 'PROGRAM_NOT_LOADED') {
        return this.#failed(hashed.error);
      }
      isSame = hashed.ok && hashed.value === record.hash;
      if (hashed.ok && !isSame && !this.#renewed.has(item.id)) {
        if (!(await this.#tryWithdraw(record))) return;
        this.#renewed.add(item.id);
        await this.#startOver(item, record);
        return;
      }
    }
    const tries = (this.#tries.get(item.id) ?? 0) + 1;
    this.#tries.set(item.id, tries);
    // A picture would only fail once more.
    if (isSame && !isAboutPicture(code) && tries < MAX_TRIES) {
      const { size, lastModified } = opened.ok ? opened.value : { size: 0, lastModified: 0 };
      return this.#tryAgain({ ...record, size, modifiedAt: modifiedAtOf({ lastModified }) });
    }
    const withdrawn = await this.#tryWithdraw(record);
    if (!withdrawn) return;
    await this.#startOver(item, record);
    // Another device has sent it. Then it only needs its marks, see `#ask`.
    if (withdrawn.state !== 'stored') await this.#leaveOut(item, reasonOf(code));
  }

  async #tryAgain(record: QueuedFile): Promise<void> {
    const again = retried(record, true);
    if (again) report(await this.#around.queue.tryChange({ put: [again] }));
  }
  /** As if it had never been looked at. */
  async #startOver({ id }: MoveItem, record: QueuedFile): Promise<void> {
    report(await this.#around.queue.tryChange({ remove: [record.id] }));
    this.#active.delete(id);
    this.#marked.delete(id);
    this.#asked.delete(id);
  }

  /**
   * The library must not show a photo that is not going to come. Null when it could
   * not be asked: then the record stays, and this is done again.
   */
  async #tryWithdraw(record: QueuedFile): Promise<WithdrawnFile | null> {
    const { hash, importId, photoId, needsImages, id } = record;
    // It is not announced before that.
    if (!photoId && needsImages) return { state: 'withdrawn' };
    const withdrawn = await this.#around.tryApi<WithdrawnFile>(
      '/api/lightroom/withdraw',
      // Perhaps only the answer to its announcement has never arrived.
      json({ hash, importId, photoId: photoId ?? id } satisfies WithdrawFile),
    );
    if (!withdrawn.ok) {
      this.#failed(withdrawn.error);
      return null;
    }
    this.#succeeded();
    this.#news++;
    return withdrawn.value;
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

  /** Photos that the library knows, but not their marks. */
  #announced(): Active[] {
    const recordOf = this.#records();
    return [...this.#active.values()].filter(
      (active) =>
        !this.#hasMarks(active.item) && (active.isStored || recordOf(active)?.photoId != null),
    );
  }

  /** Whether it has sent some marks. */
  async #bring(): Promise<boolean> {
    const others = [...this.#marks.values()].flatMap((item) =>
      item.hash && !this.#marked.has(item.id) ? [{ item, hash: item.hash }] : [],
    );
    const some = [...this.#announced(), ...(this.isMoving ? others : [])].slice(
      0,
      MAX_LIGHTROOM_PHOTOS,
    );
    if (some.length === 0 || (this.isMoving && this.#mayWait(some.length))) return false;
    const attempt = this.#failures + 1;
    const operation = this.#around.begin('lightroom-marks', { photos: some.length, attempt });
    const request: BringMarks = {
      photos: some.map((active) => this.#marksOf(active)),
    };
    operation.step('request');
    const brought = await this.#around.tryApi<BroughtMarks>('/api/lightroom/marks', json(request));
    finish(operation, brought);
    if (!brought.ok) {
      this.#failed(brought.error);
      return false;
    }
    this.#succeeded();
    this.#news++;
    // Someone has deleted the others in the meantime. There is nothing to mark.
    for (const [i, { item }] of some.entries()) {
      this.#marked.add(item.id);
      if (request.photos[i]?.turned) this.#turned.add(item.id);
    }
    await this.#settle();
    return true;
  }
  #marksOf({ item: { id, flag, stars }, hash }: Pick<Active, 'item' | 'hash'>): LightroomMarks {
    const isUpright = this.#upright.has(id) || this.#turns.get(id) === 0;
    return { id, hash, flag, stars, ...(isUpright && { turned: true }) };
  }

  /** Several at once, because each request counts. The last ones do not wait. */
  #mayWait(amount: number): boolean {
    const recordOf = this.#records();
    const isOnItsWay = (active: Active) => {
      const { lightroom, stored } = recordOf(active) ?? {};
      return lightroom === active.item.id && !stored;
    };
    return amount < MARKED_AT_ONCE && [...this.#active.values()].some(isOnItsWay);
  }

  // -- Albums and directions --

  /** Photos whose original is safe, and whose marks the cloud has. */
  #safe(): Active[] {
    const recordOf = this.#records();
    const others = [...this.#marks.values()].map((item) => ({
      ...{ item, hash: item.hash ?? '', isStored: true },
      known: item.photo ? { photo: item.photo, size: item.size } : null,
    }));
    return [...this.#active.values(), ...others].filter(
      (active) => this.#hasMarks(active.item) && isSafe(active, recordOf(active)),
    );
  }

  /** Whether it has put some photos into their albums. */
  async #fillAlbums(): Promise<boolean> {
    const known = new Map(this.#move?.albums?.map((album) => [album.id, album]));
    const waiting = this.#safe().filter(({ item }) => this.#needsAlbums(item));
    if (waiting.length === 0 || this.#mayWait(waiting.length)) return false;
    const photos: BringAlbums['photos'] = [];
    const used = new Set<string>();
    let entries = 0;
    for (const { item } of waiting.slice(0, MAX_LIGHTROOM_PHOTOS)) {
      const albums = (item.albums ?? [])
        .filter((id) => known.has(id))
        .slice(0, MAX_LIGHTROOM_ALBUMS);
      const added = albums.filter((id) => !used.has(id)).length;
      entries += albums.length;
      // The first one always fits.
      if (entries > MAX_LIGHTROOM_ENTRIES || used.size + added > MAX_LIGHTROOM_ALBUMS) break;
      for (const id of albums) used.add(id);
      photos.push({ id: item.id, albums });
    }
    const request: BringAlbums = {
      albums: [...used].flatMap((id) => known.get(id) ?? []),
      photos,
    };
    const attempt = this.#failures + 1;
    const operation = this.#around.begin('lightroom-albums', { photos: photos.length, attempt });
    operation.step('request');
    const brought = await this.#around.tryApi<BroughtAlbums>(
      '/api/lightroom/albums',
      json(request),
    );
    finish(operation, brought);
    if (!brought.ok) {
      this.#failed(brought.error);
      return false;
    }
    this.#succeeded();
    this.#news++;
    // Those that the library does not have anymore need no album.
    for (const { id } of photos) this.#filled.add(id);
    const { albums } = brought.value;
    await this.#note((move) => ({
      ...move,
      albumsDone: [...new Set([...(move.albumsDone ?? []), ...albums])],
    }));
    await this.#settle();
    return true;
  }

  /** Whether it has turned a photo, or told the cloud about some. */
  async #turnNext(): Promise<boolean> {
    const waiting = this.#safe().filter(({ item }) => this.#needsTurn(item));
    const isUpright = ({ item: { id } }: Active) =>
      this.#upright.has(id) || this.#turns.get(id) === 0;
    const upright = waiting.filter(isUpright);
    const next = waiting.find((active) => !isUpright(active));
    if (next && upright.length < MARKED_AT_ONCE) return this.#turn(next);
    if (upright.length === 0 || this.#mayWait(upright.length)) return false;
    const some = upright.slice(0, MAX_LIGHTROOM_PHOTOS);
    const told = await this.#around.tryApi<BroughtMarks>(
      '/api/lightroom/marks',
      json({ photos: some.map((active) => this.#marksOf(active)) } satisfies BringMarks),
    );
    if (!told.ok) {
      this.#failed(told.error);
      return false;
    }
    this.#succeeded();
    for (const { item } of some) this.#turned.add(item.id);
    await this.#settle();
    return true;
  }

  async #turn(active: Active): Promise<boolean> {
    const { item, hash } = active;
    const record = this.#records()(active);
    const turns = this.#turns.get(item.id) ?? (await this.#tryCompare(active));
    if (typeof turns !== 'number') return this.#cannotTurn(item, turns);
    this.#turns.set(item.id, turns);
    // It is one of those that the cloud has to hear of.
    if (turns === 0) return true;
    const sorted = sortFile(nameOf(item.path));
    const file: ToTurn = {
      ...{ hash, turns, photo: record?.photoId ?? active.known?.photo ?? '' },
      kind: sorted.is === 'photo' ? sorted.kind : 'other',
      preview: (record && this.#around.queue.images.get(record.id)?.preview) ?? null,
      tryOpenFile: () => this.#tryOpenKnown(active),
    };
    const attempt = (this.#tries.get(item.id) ?? 0) + 1;
    const operation = this.#around.begin('lightroom-turn', { hash, attempt });
    operation.step('request');
    const turned = await tryTurn(this.#around.turning, file);
    finish(operation, turned);
    if (!turned.ok) return this.#cannotTurn(item, turned.error);
    this.#succeeded();
    this.#upright.add(item.id);
    if (turned.value === 'turned') this.#news++;
    return true;
  }

  /** The file must be the one that the library has. */
  async #tryOpenKnown({ item, known }: Active): Promise<Result<File>> {
    this.#needsFile.add(item.id);
    const opened = await this.tryOpen(item.id);
    if (!opened.ok || !known || known.size === opened.value.size) return opened;
    const message = 'it is another file by now';
    return failed(new AppError({ code: 'DEVICE_FILE_MISSING', stage: 'lightroom', message }));
  }

  /** Reads the file again, for example after a reload. */
  async #tryCompare(active: Active): Promise<Turns | AppError> {
    const { item } = active;
    const opened = await this.#tryOpenKnown(active);
    if (!opened.ok) return opened.error;
    try {
      const orientation = await this.#around.readOrientation(opened.value);
      return item.orientation ? turnsBetween(orientation, item.orientation) : 0;
    } catch (thrown) {
      const message = String(thrown);
      return new AppError({ code: 'DEVICE_FILE_MISSING', stage: 'lightroom', message });
    }
  }

  /** Whether to go on with the others. */
  async #cannotTurn({ id }: MoveItem, error: AppError): Promise<boolean> {
    // Whatever the error says, it may only be the disk.
    if (isAboutFile(error.code) && !(await this.#lookAtFolders())) return false;
    const tries = (this.#tries.get(id) ?? 0) + 1;
    this.#tries.set(id, tries);
    const mayWork = CLOUD_TROUBLE.has(error.code) || WAITING.has(error.code) || tries < MAX_TRIES;
    if (!isHopeless(error) && mayWork) {
      this.#failed(error);
      return false;
    }
    console.warn(error);
    // The cloud does not hear of it, so the next import tries it again.
    this.#turned.add(id);
    await this.#note((move) => ({ ...move, notTurned: (move.notTurned ?? 0) + 1 }));
    await this.#settle();
    return true;
  }

  /** Files that wait in another import do not count: that one may be paused for days. */
  #taken(): number {
    const recordOf = this.#records();
    return [...this.#active.values()].filter(
      (active) => active.isStored || recordOf(active)?.lightroom === active.item.id,
    ).length;
  }

  /** Whether it has brought the next photo on its way. */
  async #feed(): Promise<boolean> {
    if (this.#taken() >= FILES_AT_ONCE) return false;
    const next = [...this.#uploads.values()].find(({ id }) => !this.#active.has(id));
    if (!next) return false;
    if (!this.#asked.has(next.id) && !(await this.#ask())) return false;
    // The files of one photo go together, so that they find each other.
    const group = [...this.#asked.values()].filter(({ group }) => group === next.group);
    const put: QueuedFile[] = [];
    for (const item of group) {
      if (this.#active.has(item.id)) continue;
      const { state, isMarked, hasAlbums, isTurned, file } = item.checked;
      if (isMarked) this.#marked.add(item.id);
      // Without an answer, the cloud is from before there were these.
      if (hasAlbums !== false) this.#filled.add(item.id);
      if (isTurned !== false) this.#turned.add(item.id);
      if (state === 'removed') {
        await this.#skip(item);
      } else if (state === 'stored') {
        const hash = file?.hash ?? item.hash ?? '';
        this.#active.set(item.id, { item, hash, isStored: true, known: file ?? null });
      } else {
        const others = [...this.#active.values()].filter(
          (other) => other.item.group === item.group,
        );
        const recordOf = this.#records();
        const partner = put[0] ?? others.map(recordOf).find(Boolean);
        const record = await this.#prepare(item, put, partner);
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
    const own = new Set(next.map(({ id }) => id));
    // Those of its photo that are not asked about anyway.
    const partners = next.flatMap(({ group, partners }) =>
      partners.filter(({ id }) => !own.has(id)).map((partner) => ({ ...partner, group })),
    );
    const all = [...next, ...partners].slice(0, MAX_LIGHTROOM_PHOTOS);
    const checked = await this.#tryCheck(all.map(({ id, hash }) => ({ id, hash })));
    if (!checked.ok) {
      this.#failed(checked.error);
      return false;
    }
    this.#succeeded();
    this.#asked.clear();
    const unknown: Checked = { state: 'new', isMarked: false };
    const states = all.map(({ id, group }, i) => {
      return { id, group, checked: checked.value[i] ?? unknown };
    });
    for (const [i, { checked }] of withPartners(states).entries()) {
      const item = next[i];
      if (item) this.#asked.set(item.id, { ...item, checked });
    }
    return true;
  }

  async #tryCheck(photos: LightroomPhoto[]): Promise<Result<CheckedLightroom['photos']>> {
    const answer = await this.#around.tryApi<CheckedLightroom>(
      '/api/lightroom/check',
      json({ photos } satisfies CheckLightroom),
    );
    return answer.ok ? ok(answer.value.photos) : answer;
  }

  /** Reads the file. Null when it does not go into the queue, for whatever reason. */
  async #prepare(
    item: MoveItem,
    /** Those that go into the queue together with it. */
    put: readonly QueuedFile[],
    partner?: QueuedFile,
  ): Promise<QueuedFile | null> {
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
      const { state, file = null } = checked.value[0] ?? {};
      if (state === 'removed') {
        await this.#skip(item);
        return null;
      }
      if (state === 'stored') {
        this.#active.set(item.id, { item, hash, isStored: true, known: file });
        return null;
      }
    }
    this.#active.set(item.id, { item, hash, isStored: false });
    // The same content under another name, or someone imports it right now.
    const others = [...this.#around.queue.files.values(), ...put];
    if (others.some((file) => file.hash === hash && !hasFailed(file))) return null;
    const file = opened.value;
    const name = nameOf(item.path);
    const sorted = sortFile(name);
    const metadata = await this.#around.readMetadata(file).catch(() => UNKNOWN);
    if (item.orientation && !this.#turned.has(item.id)) {
      // When this fails, it is read again when it is its turn.
      const orientation = await this.#around.readOrientation(file).catch(() => undefined);
      if (orientation !== undefined) {
        this.#turns.set(item.id, turnsBetween(orientation, item.orientation));
      }
    }
    const id = crypto.randomUUID();
    const photo = partner?.photo ?? id;
    return {
      ...recordOf({
        ...{ file, name, metadata },
        kind: sorted.is === 'photo' ? sorted.kind : 'other',
        displayable: true,
      }),
      ...{ id, photo, choice: photo, hash, joins: null, lightroom: item.id },
      importId: item.importId,
    };
  }

  // -- What the page says --

  get status(): Moving | null {
    const move = this.#move;
    if (!move) return null;
    let { photosDone, bytesDone: bytes } = move;
    const recordOf = this.#records();
    const isElsewhere = (active: Active) => {
      const record = recordOf(active);
      return record !== undefined && record.lightroom === undefined && !record.stored;
    };
    const isWaiting =
      this.#uploads.size > 0 &&
      this.#uploads.size === this.#active.size &&
      [...this.#active.values()].every(isElsewhere);
    for (const active of this.#active.values()) {
      const record = recordOf(active);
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
      ...{ marks: move.marks, marksLeft: this.#marks.size, isWaiting, news: this.#news },
      ...{ albums: move.albumsDone?.length ?? 0, withoutAlbums: move.albums === undefined },
      notTurned: move.notTurned ?? 0,
      minutesLeft:
        state === 'running' && speed
          ? Math.max(1, Math.ceil((move.bytes - bytesDone) / speed / 60))
          : null,
      trouble: state === 'running' ? (this.#trouble ?? this.#progress.trouble) : null,
      isInterrupted: this.#isInterrupted && state !== 'done' && state !== 'running',
    };
  }
}

/** They say nothing about the photo, and go away by themselves. */
const WAITING = new Set<ErrorCode>(['OFFLINE', 'LOGIN_REQUIRED', 'PROGRAM_NOT_LOADED']);

/** Its original is in the cloud, and its pictures are there or never will be. */
const isSafe = ({ isStored }: Active, record: QueuedFile | undefined): boolean =>
  isStored || (record !== undefined && record.stored && (isFinished(record) || !!record.failure));

/** Its original is not in the cloud, and nobody tries it anymore. */
const hasFailed = ({ stored, failure }: QueuedFile): boolean => failure !== null && !stored;

function report(result: Result<unknown>): void {
  if (!result.ok) console.warn(result.error);
}
