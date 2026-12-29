// The photos that someone edits on this device. Their originals and every step
// are stored here, so that closing the page loses nothing.
//
// - A new photo can be edited at once, while its original is copied. It gets
//   its record when the copy is complete and the photo was shown. Until then,
//   the page does not say that it is stored.
// - Every finished step is stored with all others. When that fails, the page
//   says so until a later try works.
// - One tab at a time has a photo. Another one can take it over.
// - Without room for a new photo, someone can delete others first. Until then,
//   the new one and its steps wait in memory. How photos are deleted is
//   explained in deletion.ts.
// - An original of the library can be downloaded again. So without room for one,
//   those of other photos go first, see kept.ts. When that is not enough, only
//   its steps are stored, and nobody has to decide anything.
// - The library shows how a photo looks now. When someone rests or leaves, this
//   makes the pictures for it, and sync/syncer.ts sends them.
// - The steps of other devices come in through `receive`, see sync/syncer.ts.
//
// Everything of the browser comes in through `DeviceSurroundings`.
import { AppError, type ErrorCode, toAppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Author } from '../author.ts';
import { asNew, type Beginning, type Editor } from '../editor.ts';
import { currentStep, hasNoIds, type History, readHistory } from '../history.ts';
import type { SaveRequest } from '../import/save.worker.ts';
import { Saver, type SaveWorker } from '../import/saver.ts';
import type { Clock } from '../page.ts';
import { type PhotoKind, sameParams } from '../params.ts';
import { Store } from '../store.ts';
import type { Look } from '../sync/look.ts';
import type { EditedPicture, Pictures } from '../sync/pictures.ts';
import { type Received, versionOf } from '../sync/receive.ts';
import { type CloudEdits, reconcile } from '../sync/reconcile.ts';
import { NOTHING_KNOWN, type SyncState } from '../sync/state.ts';
import { Address, type Browser } from './address.ts';
import { Deletion } from './deletion.ts';
import { bytesOf, sortPhotos } from './list.ts';
import {
  type DevicePhoto,
  isUnderstood,
  type ListedPhoto,
  type Records,
  tryListFiles,
} from './records.ts';

/** Only one tab has it. */
export interface Hold {
  /** Resolves when someone else can have it. */
  release(): Promise<void>;
}

export interface DeviceSurroundings {
  /** Whether all photos of this page come from the library. */
  isLibrary: boolean;
  records: Records;
  originals: {
    tryOpen(file: string): Promise<Result<File>>;
    remove(file: string): Promise<void>;
    whileCopying<T>(work: () => Promise<T>): Promise<T>;
    removeLeftovers(tryListNeeded: () => Promise<Result<Set<string>>>): Promise<void>;
  };
  startSaveWorker: () => SaveWorker;
  /** How many of these bytes still fit. Null when nobody knows. */
  measureSpace: (wanted: number) => Promise<number | null>;
  /**
   * Removes originals that the cloud has, until so many bytes are free. Resolves
   * to how many it were.
   */
  makeRoom: (bytes: number) => Promise<number>;
  /** Null when another tab has the photo. `onLost`: another tab wants it or took it. */
  tryHold: (id: string, onLost: () => void) => Promise<Hold | null>;
  /** Lets the other tab finish, but not forever: it may be frozen. */
  takeOver: (id: string, onLost: () => void) => Promise<Hold | null>;
  /** Has to read the canvas before it returns. */
  copyPicture(canvas: HTMLCanvasElement): Promise<Blob>;
  /** For the library. */
  pictures: Pictures;
  /** Has to read the canvas before it returns. */
  drawLook: (canvas: HTMLCanvasElement) => Promise<Look>;
  /** The library shows it from now on, without waiting for the cloud. Null: what the cloud says. */
  showLook: (id: string, look: EditedPicture | null) => void;
  /** Whether the library has no picture yet of how this original looks without edits. */
  needsPlain: (id: string) => boolean;
  showPlain: (id: string, preview: Blob) => void;
  /** Asks the browser not to clean up what is stored here. */
  persist: () => Promise<void>;
  /** Whether the browser has to ask before it closes the page. */
  holdPage(isHeld: boolean): void;
  onHide(work: () => void): void;
  address: Browser;
  clock: Clock;
  page: {
    /** Makes a step of what is not finished, such as turns of the wheel. */
    finishEdits(): void;
    /** Whether something over the photo was closed instead of the photo. */
    closeOverlay(): boolean;
    say(text: string): void;
    recordBug(thrown: unknown): void;
  };
}

export interface OpenPhoto {
  /** Null while it is not stored. */
  id: string | null;
  name: string;
  keeping: 'copying' | 'stored' | 'temporary';
  /** Why it cannot be edited here. */
  problem: ErrorCode | null;
  /**
   * What is not stored, until it is: the last steps or the whole photo. With
   * `no-storage`, trying again is no use.
   */
  unsaved: 'steps' | 'photo' | 'no-storage' | null;
  /** Has edited it at the same time as this device. Until someone knows it. */
  apart: Author | null;
}

/**
 * `full`: go on without storing the photo, or delete others first? `leave`:
 * lose what is not stored? `drop`: the same, about the photo that waits for
 * room, when someone chooses another file.
 */
export type Question = 'full' | 'leave' | 'drop';
/** `delete` is only for `full`. */
export type Answer = 'yes' | 'no' | 'delete';

/**
 * What a reload would do now. `storing`: soon nothing is lost. `stuck`: it
 * would be, until someone does something about it.
 */
export type Settled = 'settled' | 'storing' | 'stuck';

/** What came of the last time that someone deleted something. */
export type DeletionNote =
  | {
      is: 'deleted';
      photos: number;
      bytes: number;
      /** Photos that another tab is editing. They were not deleted. */
      elsewhere: number;
      /** They could not be brought back. */
      isStuck: boolean;
    }
  /** Nothing was deleted, because another tab is editing all of them. */
  | { is: 'elsewhere' }
  | { is: 'failed' }
  /** Not everything came back, because another tab has stored the same files again. */
  | { is: 'replaced' };

export interface DeviceState {
  /** The last edited one first. Null while they are read. */
  photos: ListedPhoto[] | null;
  /** Why nothing can be stored here at all. */
  storageProblem: ErrorCode | null;
  /** Null shows the list. */
  open: OpenPhoto | null;
  /** A photo is being opened or closed. */
  busy: boolean;
  /** Waits for `answer`. */
  question: Question | null;
  /** The photos of the list that someone has selected. Null while nobody selects. */
  picks: ReadonlySet<string> | null;
  deletion: DeletionNote | null;
  /** The name of a new photo that waits for room. */
  waiting: string | null;
  /** How many bytes the photo of `full` or `waiting` needs. Null when nobody knows. */
  missing: number | null;
}

/** The original of a new photo, on its way to this device. */
interface Copy {
  file: string;
  hash: Promise<Result<string>>;
  /** It has a record now. */
  finish(): void;
  discard(): Promise<void>;
}

/** Steps of the cloud that are on the screen, but not on the disk yet. */
interface Arrived {
  /** What this device knew before, see `versionOf`. */
  before: string;
  /** With what this device had added. */
  history: History;
  editedAt: number;
  sync: SyncState;
}

/** The photo that is open, as this tab may store it. */
interface Current {
  /** What was chosen. Needed again when it could not be stored. */
  chosen: File | null;
  /** The hash of an original that can be downloaded again. */
  inLibrary: string | null;
  /** The id of the library that has just said which steps it has. */
  library: string | null;
  /** As it was decoded. A stored photo has it in its record. */
  kind: PhotoKind;
  photo: DevicePhoto | null;
  hold: Hold | null;
  /** The steps on the disk. */
  saved: History | null;
  /** The steps on the screen. */
  latest: History;
  arrived: Arrived | null;
  saving: Promise<void> | null;
  /** The id of the step that the library shows or is going to. Null until that is known. */
  pictured: string | null;
  /** Ends when a new photo is stored, or is not going to be. */
  kept: Promise<void>;
  /** It did not fit, although there was room. Once is enough. */
  hasRetried: boolean;
  /** The photo is closed before it was ever shown. */
  abandon: () => void;
}

/** A new photo that someone wants to make room for. */
interface Waiting {
  file: File;
  history: History;
}

const problem = (code: ErrorCode, message: string) =>
  new AppError({ code, stage: 'edits', message });

const NO_PROBLEMS = { problem: null, unsaved: null, apart: null } as const;
/** Of a photo in a browser that stores nothing. */
const NOT_KEPT = ['temporary', 'no-storage'] as const;

/** Two tabs had the same new photo. */
const OVERTAKEN = '另一個分頁先存了這張，這裡剛才的調整沒有留下來';

const NO_ROOM = '原檔沒有留在這台裝置，下次要再下載';

/** The record of a photo together with its last steps. */
function withSteps(
  photo: DevicePhoto,
  latest: History,
  arrived: Arrived | null,
  now: number,
): DevicePhoto {
  const { current } = latest;
  // Later than the last one, whatever the clock says. The picture depends on it.
  let editedAt = Math.max(now, photo.editedAt + 1);
  // Something was sent in the meantime. The answer of the cloud clears it up.
  if (!arrived || versionOf(photo.sync) !== arrived.before) return { ...photo, current, editedAt };
  const { sync } = arrived;
  if (latest === arrived.history) {
    // To put steps together is no edit, or an older one could win over a newer one.
    editedAt = Math.max(arrived.editedAt, photo.editedAt + 1);
    // Perhaps it is exactly what the cloud has.
    const isDone = sync.editedAt === arrived.editedAt;
    return { ...photo, current, editedAt, sync: isDone ? { ...sync, editedAt } : sync };
  }
  editedAt = Math.max(editedAt, arrived.editedAt + 1);
  return { ...photo, current, editedAt, sync };
}

/** More than the steps of one photo need. */
const STEPS_BYTES = 1_000_000;

/** After the last step, someone may be done with the photo. */
const PICTURE_MS = 1500;

type KeepRequest = [id: string, file: File, kind: PhotoKind, copy: Copy, signal: AbortSignal];

export class DevicePhotos {
  readonly store = new Store<DeviceState>({
    ...{ photos: null, storageProblem: null, open: null, busy: false, question: null },
    ...{ picks: null, deletion: null, waiting: null, missing: null },
  });
  readonly #editor: Editor;
  #connected: DeviceSurroundings | null = null;
  #address: Address | null = null;
  #deletion: Deletion | null = null;
  /** What can still be undone. */
  #undoable: DeletionNote | null = null;
  #waitingPhoto: Waiting | null = null;
  #current: Current | null = null;
  /** Opening and closing happen one after the other. */
  #queue: Promise<unknown> = Promise.resolve();
  #running = 0;
  #reply: ((answer: Answer) => void) | null = null;
  #stopTimer: () => void = () => {};
  /** Pictures for the library that are on their way to the disk. */
  #looks: Promise<unknown> = Promise.resolve();
  #onLeave: (id: string) => void = () => {};
  /** Goes up with every change of the list by this tab. */
  #changes = 0;

  /** The photo that is being opened. */
  #entering: string | null = null;
  /** The records that `keep` is writing. */
  readonly #keeping = new Map<string, Promise<boolean>>();

  constructor(editor: Editor) {
    this.#editor = editor;
    editor.store.subscribe(() => this.#follow());
  }

  get state(): DeviceState {
    return this.store.get();
  }
  get #around(): DeviceSurroundings {
    if (!this.#connected) throw new Error('the photos are not connected');
    return this.#connected;
  }
  get #place(): Address {
    if (!this.#address) throw new Error('the photos are not connected');
    return this.#address;
  }

  get #deleter(): Deletion {
    if (!this.#deletion) throw new Error('the photos are not connected');
    return this.#deletion;
  }

  /** Reads what is here, and opens the photo of the address. */
  start(around: DeviceSurroundings): Promise<void> {
    this.#connected = around;
    this.#address = new Address(around.address, () => this.#onMove());
    this.#deletion = new Deletion(around);
    around.records.onChange(() => void this.#list());
    around.onHide(() => {
      if (this.#current) void this.#picture(this.#current);
    });
    return this.#run(async () => {
      await this.#list();
      if (!this.state.storageProblem) {
        void this.#removeLeftovers();
      }
      this.#followPicking();
      await this.#goToAddress();
    });
  }

  #removeLeftovers(): Promise<void> {
    return this.#around.originals.removeLeftovers(() => tryListFiles(this.#around.records));
  }

  /** Reads again what could not be read. */
  readAgain = (): Promise<void> =>
    this.#run(async () => {
      await this.#list();
      await this.#goToAddress();
    });

  /** Someone has chosen a file. */
  choose = (file: File): Promise<void> => this.#run(() => this.#choose(file));
  open = (id: string): Promise<void> =>
    this.#run(() => this.#whileEntering(id, () => this.#open(id)));
  /** For a photo that another tab has. */
  takeOver = (id: string): Promise<void> =>
    this.#run(() => this.#whileEntering(id, () => this.#open(id, true)));
  /**
   * An original of the library that is not on this device yet. `id` is its hash.
   * Resolves to why it was not opened. `isWanted` is asked before it is shown.
   * `cloud` are the steps of other devices, for a photo without any here.
   */
  openOriginal = async (
    id: string,
    file: File,
    isWanted: () => boolean,
    cloud: CloudEdits | null = null,
  ): Promise<Result<null>> => {
    const opened = await this.#runOpening(id, () =>
      this.#tryOpenOriginalOf(id, file, isWanted, cloud, null),
    );
    return opened.ok ? ok(null) : opened;
  };
  /**
   * Another file of the photo that is open, which stays until this one can be
   * shown and nobody is in the middle of a change. `file` is null when it is on
   * this device. Resolves to false when someone wants to stay after all, or
   * `signal` has ended it in time. The rest is as in `openOriginal`.
   */
  switchTo = (
    id: string,
    file: File | null,
    signal: AbortSignal,
    cloud: CloudEdits | null = null,
  ): Promise<Result<boolean>> =>
    this.#runOpening(id, () =>
      this.#tryOpenOriginalOf(id, file, () => !signal.aborted, cloud, signal),
    );
  async #runOpening(id: string, work: () => Promise<Result<boolean>>): Promise<Result<boolean>> {
    let opened: Result<boolean> = failed(problem('INTERNAL', 'it did not open'));
    await this.#run(() =>
      this.#whileEntering(id, async () => {
        opened = await work();
      }),
    );
    return opened;
  }
  /** Nothing else in this page writes a record of the photo now, see `#tryKeep`. */
  async #whileEntering(id: string, work: () => Promise<void>): Promise<void> {
    this.#entering = id;
    try {
      await this.#keeping.get(id);
      await work();
    } finally {
      this.#entering = null;
    }
  }
  /** Whether all photos of this page come from the library. */
  get isLibrary(): boolean {
    return this.#connected?.isLibrary ?? false;
  }
  /** Whether it was edited on this device. */
  has = (id: string): boolean => this.state.photos?.some((photo) => photo.id === id) ?? false;
  /** Until the library has heard of all pictures that were made so far. */
  whenDrawn = async (): Promise<void> => {
    await this.#queue;
    await this.#looks;
  };
  /** Whether `open` finds its original. */
  isHere = async (id: string): Promise<boolean> => {
    // What came before may change it.
    await this.#queue;
    await this.#keeping.get(id);
    const photo = this.state.photos?.find((photo) => photo.id === id);
    return photo !== undefined && (await this.#tryOpenOriginal(photo)).ok;
  };
  /** The original of `isHere`. */
  readOriginal = async (id: string): Promise<Result<File>> => {
    await this.#queue;
    return this.#tryFindOriginal(id);
  };
  /**
   * An original of the library that was downloaded to look at it. It stays here,
   * so that nobody has to download it again to edit it. Fails when it has
   * another content. Without room for it, nothing happens. `kind` is null when
   * nobody could open it. After `signal`, nothing is written anymore, and it
   * resolves when nothing is left of the copy.
   */
  keep = async (
    id: string,
    file: File,
    kind: Promise<PhotoKind | null>,
    signal: AbortSignal,
  ): Promise<Result<null>> => {
    const copy = this.state.storageProblem ? null : this.#copy(file);
    const { promise: ended, resolve: end } = Promise.withResolvers<null>();
    if (signal.aborted) end(null);
    signal.addEventListener('abort', () => end(null), { once: true });
    const [hash, known] = await Promise.all([
      this.#tryHash(file, copy),
      Promise.race([kind, ended]),
    ]);
    const isRight = hash.ok && hash.value === id;
    const isCopied = copy !== null && (await copy.hash).ok;
    if (!isRight || !known || !isCopied || !(await this.#tryKeep(id, file, known, copy, signal))) {
      await copy?.discard();
    }
    if (!hash.ok) return hash;
    return isRight ? ok(null) : failed(problem('ORIGINAL_CORRUPT', 'it has another hash'));
  };
  close = (): Promise<void> =>
    this.#run(async () => {
      if (await this.#mayLeave()) await this.#showList();
    });

  /** To the question that is open. */
  answer = (answer: Answer): void => this.#reply?.(answer);

  // ---- Deleting

  /** Starts a selection, with this photo or an empty one. */
  startPicking = (id?: string): Promise<void> =>
    this.#run(async () => {
      if (this.state.open || this.state.picks || !this.state.photos?.length) return;
      this.#place.startPicking();
      this.store.set({ picks: new Set(id ? [id] : []) });
    });
  stopPicking = (): Promise<void> => this.#run(async () => this.#stopPicking());
  /** Selects a photo, or no longer. */
  pick = (id: string): void => {
    const { picks } = this.state;
    if (!picks) return;
    const next = new Set(picks);
    if (!next.delete(id)) next.add(id);
    this.store.set({ picks: next });
  };
  /** Selects all, or none when all are selected. */
  pickAll = (): void => {
    const { picks, photos } = this.state;
    if (!picks || !photos) return;
    const ids = picks.size === photos.length ? [] : photos.map(({ id }) => id);
    this.store.set({ picks: new Set(ids) });
  };

  deletePicked = (): Promise<void> =>
    this.#run(async () => {
      const ids = [...(this.state.picks ?? [])];
      if (ids.length === 0) return;
      const deleted = await this.#deleter.tryDelete(ids);
      if (!deleted.ok) {
        console.warn(deleted.error);
        // The selection stays, for another try.
        this.store.set({ deletion: { is: 'failed' } });
        return;
      }
      const { photos, elsewhere } = deleted.value;
      const bytes = bytesOf(photos);
      const isThere = (id: string) => !ids.includes(id) || elsewhere.includes(id);
      this.#changes++;
      this.#showPhotos((this.state.photos ?? []).filter(({ id }) => isThere(id)));
      this.#makeRoom(bytes);
      const counts = { photos: photos.length, bytes, elsewhere: elsewhere.length };
      if (photos.length > 0) {
        this.#undoable = { is: 'deleted', ...counts, isStuck: false };
        this.store.set({ deletion: this.#undoable });
      } else if (elsewhere.length > 0) this.store.set({ deletion: { is: 'elsewhere' } });
      this.#stopPicking();
    });

  /** Brings back what was deleted last. */
  undoDeletion = (): Promise<void> =>
    this.#run(async () => {
      const { deletion } = this.state;
      if (deletion?.is !== 'deleted') return;
      const restored = await this.#deleter.tryUndo();
      if (!restored.ok) {
        console.warn(restored.error);
        this.store.set({ deletion: { ...deletion, isStuck: true } });
        return;
      }
      const isWhole = restored.value === deletion.photos;
      this.store.set({ deletion: isWhole ? null : { is: 'replaced' } });
      this.#undoable = null;
      this.#makeRoom(-deletion.bytes);
      this.#changes++;
      await this.#list();
    });

  /** Someone has read what went wrong. What was deleted before can still come back. */
  dismissDeletion = (): void => {
    if (this.state.deletion?.is !== 'deleted') this.store.set({ deletion: this.#undoable });
  };

  /** The photo that waits for room, once more. */
  resume = (): Promise<void> =>
    this.#run(async () => {
      const waiting = this.#waitingPhoto;
      if (waiting) await this.#choose(waiting.file, waiting);
    });

  #makeRoom(bytes: number): void {
    const { missing } = this.state;
    if (missing !== null) this.store.set({ missing: missing - bytes });
  }

  #stopPicking(): void {
    if (!this.state.picks) return;
    this.store.set({ picks: null });
    this.#place.stopPicking();
  }

  /** After a reload, and after the back and forward buttons. */
  #followPicking(): void {
    if (!this.#place.isPicking) this.store.set({ picks: null });
    else if (this.state.photos?.length) this.store.set({ picks: this.state.picks ?? new Set() });
    else this.#place.stopPicking();
  }

  #setWaiting(waiting: Waiting | null): void {
    this.#waitingPhoto = waiting;
    this.store.set({ waiting: waiting?.file.name ?? null });
    this.#holdPage();
  }
  get #hasWaitingSteps(): boolean {
    return (this.#waitingPhoto?.history.steps.length ?? 0) > 1;
  }

  /** Another new file was chosen. Whether the one that waits can go. */
  async #mayDropWaiting(): Promise<boolean> {
    if (this.#hasWaitingSteps) {
      // Going back is an answer, and must not leave the page.
      this.#place.show(this.state.open?.id ?? null);
      if ((await this.#ask('drop')) !== 'yes') {
        if (!this.state.open) this.#place.leave();
        return false;
      }
    }
    this.#setWaiting(null);
    return true;
  }

  /** Another photo is about to be opened. After that, nothing can be undone. */
  async #leaveList(): Promise<void> {
    this.#stopPicking();
    await this.#place.settled;
    this.#undoable = null;
    this.store.set({ deletion: null });
    await this.#deleter.finish();
  }

  /** Once more what could not be stored. */
  async retry(): Promise<void> {
    const current = this.#current;
    if (!current) return;
    if (current.photo) await this.#save(current);
    else if (current.chosen && this.state.open?.unsaved === 'photo') {
      if (this.state.open.keeping === 'copying') return;
      // What is wrong stays on the screen until it is really stored.
      this.#show({ keeping: 'copying' });
      this.#keep(current, this.#copy(current.chosen));
      await current.kept;
    }
  }

  /** Someone knows that nothing can be stored. */
  dismiss(): void {
    if (this.state.open?.unsaved === 'no-storage') this.#show({ unsaved: null });
  }

  // ---- The page

  #run(work: () => Promise<void>): Promise<void> {
    this.#running++;
    this.store.set({ busy: true });
    const done = this.#queue
      .then(() => this.#address?.settled)
      .then(work)
      .catch((thrown) => this.#around.page.recordBug(thrown))
      .finally(() => {
        this.#running--;
        this.store.set({ busy: this.#running > 0 });
      });
    this.#queue = done;
    return done;
  }

  #show(change: Partial<OpenPhoto>): void {
    const { open } = this.state;
    if (open) this.store.set({ open: { ...open, ...change } });
    this.#holdPage();
  }

  /** Whether the edits would be gone with the page. */
  get #isAtRisk(): boolean {
    const current = this.#current;
    if (!current) return false;
    if (current.photo) return current.saved !== current.latest;
    if (current.latest.steps.length > 1) return true;
    return this.state.open?.keeping === 'copying' && this.#editor.state.photo !== null;
  }
  /** Whether the open photo is on the disk with its last step. */
  get isStored(): boolean {
    const current = this.#current;
    return current !== null && current.photo !== null && current.saved === current.latest;
  }
  /** The steps whose pictures were made for a reload, or are being made. */
  #settling: { history: History; isDone: boolean } | null = null;
  /**
   * Before a reload that someone has asked for elsewhere: finishes and stores
   * what it can. Ask again until it is `settled`.
   */
  settle(): Settled {
    const current = this.#current;
    if (current) this.#around.page.finishEdits();
    if (this.state.question || this.#hasWaitingSteps) return 'stuck';
    if (this.#running > 0) return 'storing';
    if (!current) return 'settled';
    const { unsaved = null, keeping = null } = this.state.open ?? {};
    if (this.#isAtRisk && (unsaved || keeping === 'temporary')) return 'stuck';
    // Letting go of the slider makes the step.
    if (this.#isAtRisk || current.saving || this.#editor.isChanging) return 'storing';
    if (this.#settling?.history !== current.latest) {
      const settling = { history: current.latest, isDone: false };
      this.#settling = settling;
      // When it cannot be drawn, only the picture is missing.
      void this.#picture(current)
        .then(() => this.#looks)
        .catch((thrown) => this.#around.page.recordBug(thrown))
        .finally(() => (settling.isDone = true));
    }
    return this.#settling?.isDone ? 'settled' : 'storing';
  }

  #isHeld = false;
  #holdPage(): void {
    const isAtRisk = this.#isAtRisk || this.#hasWaitingSteps;
    if (isAtRisk === this.#isHeld) return;
    this.#isHeld = isAtRisk;
    this.#around.holdPage(isAtRisk);
  }

  #ask(question: Question): Promise<Answer> {
    return new Promise((resolve) => {
      this.#reply = (answer) => {
        this.#reply = null;
        this.store.set({ question: null });
        resolve(answer);
      };
      this.store.set({ question });
    });
  }

  /** The back button, or another address. */
  #onMove(): void {
    const { open, question } = this.state;
    if (!this.#place.isOpen && (question || (open && this.#around.page.closeOverlay()))) {
      this.answer('no');
      if (this.state.open) this.#place.show(this.state.open.id);
      return;
    }
    this.#followPicking();
    void this.#run(() => this.#goToAddress());
  }

  async #goToAddress(): Promise<void> {
    const { photo: id, isOpen } = this.#place;
    const { open, storageProblem } = this.state;
    // The photo of the address is probably still there.
    if (storageProblem && !open) return;
    if (isOpen && id === (open ? open.id : undefined)) return;
    if (id && this.has(id)) return this.#open(id);
    // Deleted, never stored, or no photo at all.
    if (!open) return this.#place.leave();
    if (await this.#mayLeave()) await this.#showList();
  }

  /** False when someone wants to stay with what is not stored. */
  async #mayLeave(): Promise<boolean> {
    this.#around.page.finishEdits();
    const current = this.#current;
    if (!current) return true;
    // It never came to the screen, so there is nothing to lose.
    if (!current.photo && !this.#editor.state.photo) return true;
    const before = this.#waitingPhoto;
    await current.kept;
    // It was not stored, and someone did not want to go on with it.
    // When it waits for room now, the list comes next, and nothing else.
    if (this.#current !== current) return this.#waitingPhoto === before;
    return this.#mayLose(current);
  }

  /** Stores the last steps, or asks whether they can go. */
  async #mayLose(current: Current): Promise<boolean> {
    if (current.photo) await this.#save(current);
    if (!this.#isAtRisk) return true;
    // Going back has changed it already, and going back again is an answer.
    this.#place.show(this.state.open?.id ?? null);
    return (await this.#ask('leave')) === 'yes';
  }

  /** Until nobody is in the middle of a change. False when nobody waits for that anymore. */
  #whenStill(signal: AbortSignal): Promise<boolean> {
    this.#around.page.finishEdits();
    const { store } = this.#editor;
    return new Promise((resolve) => {
      const look = () => {
        const isMoving = store.get().photo !== null && this.#editor.isChanging;
        if (isMoving && !signal.aborted) return;
        stop();
        signal.removeEventListener('abort', look);
        resolve(!signal.aborted);
      };
      const stop = store.subscribe(look);
      signal.addEventListener('abort', look);
      look();
    });
  }

  /** Like `#mayLeave`, but not in the middle of a change. */
  async #maySwitch(signal: AbortSignal): Promise<boolean> {
    do {
      if (!(await this.#whenStill(signal)) || !(await this.#mayLeave())) return false;
    } while (this.#editor.state.photo !== null && this.#editor.isChanging);
    return !signal.aborted;
  }

  /**
   * Another file is decoded, and takes the place of this one next. A change that
   * ended only now is a step that `#follow` has not seen. `asked`: the steps that
   * are stored, or that someone does not need.
   */
  async #mayPutAway(signal: AbortSignal, asked: History | null): Promise<boolean> {
    for (let known = asked; ;) {
      if (!(await this.#whenStill(signal))) return false;
      const current = this.#current;
      const { history } = this.#editor.state;
      if (!current || history === known) return true;
      known = history;
      current.latest = history;
      this.#holdPage();
      if (!(await this.#mayLose(current))) return false;
    }
  }

  /** Another photo comes, or the list. */
  async #putAway(): Promise<void> {
    const current = this.#current;
    if (!current) return;
    await current.saving;
    await this.#picture(current);
    this.#forget(current);
    if (current.photo) this.#onLeave(current.photo.id);
    await current.hold?.release();
  }

  #forget(current: Current): void {
    if (this.#current !== current) return;
    this.#stopTimer();
    this.#current = null;
    current.abandon();
    this.#holdPage();
  }

  async #showList(): Promise<void> {
    await this.#putAway();
    await this.#editor.closePhoto();
    this.store.set({ open: null });
    this.#place.leave();
  }

  /**
   * The photo is open in another tab. Not from within the queue: this waits
   * for whatever happens there, which may be about another photo already.
   */
  #giveUp(id: string): void {
    void this.#run(async () => {
      if (this.#current || this.state.open?.id !== id) return;
      this.#present(id, { problem: 'EDITED_ELSEWHERE' });
      await this.#editor.closePhoto();
    });
  }

  #present(id: string, change: Partial<OpenPhoto> = {}): void {
    const { name = '' } = this.state.photos?.find((photo) => photo.id === id) ?? {};
    const open = { id, name, keeping: 'stored', ...NO_PROBLEMS, ...change } as const;
    this.store.set({ open });
    this.#nameAddress(id);
  }

  /** Not when someone has gone back in the meantime. That comes next in the queue. */
  #nameAddress(id: string | null): void {
    if (this.#place.isOpen) this.#place.show(id);
  }

  // ---- Opening

  /** `again`: this file was chosen before, and has these steps already. */
  async #choose(file: File, again: Waiting | null = null): Promise<void> {
    if (!(await this.#mayLeave())) return;
    const waiting = this.#waitingPhoto;
    if (!again && waiting?.file.name === file.name && waiting.file.size === file.size) {
      // Its first `File` may not be readable anymore.
      again = { file, history: waiting.history };
      this.#setWaiting(again);
    }
    if (!again && !(await this.#mayDropWaiting())) return;
    await this.#leaveList();
    if (this.state.storageProblem) await this.#list();
    const { name } = file;
    if (!this.state.open) {
      // Shows how it goes, and what is wrong with the file.
      const open = { id: null, name, keeping: 'copying', ...NO_PROBLEMS } as const;
      this.store.set({ open });
      this.#place.show(null);
    }
    const copy = this.state.storageProblem ? null : this.#copy(file);
    const outcome: { is: 'undecoded' | 'known' | 'overtaken' | 'new' } = { is: 'undecoded' };
    await this.#editor.loadFile(file, async (kind) => {
      const known = copy && (await this.#findSame(file, copy));
      // Someone did not want to wait for it, and has gone back.
      if (!this.#place.isOpen) return null;
      await this.#putAway();
      if (known) {
        outcome.is = (again?.history.steps.length ?? 0) > 1 ? 'overtaken' : 'known';
        const beginning = await this.#enter(known, false, copy);
        if (beginning !== 'gone') {
          this.#setWaiting(null);
          return beginning;
        }
      }
      outcome.is = 'new';
      const beginning = again ? { name, history: again.history } : asNew(file, kind);
      this.#current = this.#start(beginning.history, kind, file);
      const keeping = copy ? 'copying' : 'temporary';
      const unsaved = copy ? null : 'no-storage';
      this.store.set({ open: { id: null, name, keeping, ...NO_PROBLEMS, unsaved } });
      this.#nameAddress(null);
      this.#holdPage();
      return beginning;
    });
    if (outcome.is === 'undecoded') void copy?.discard();
    else if (outcome.is === 'new') {
      // Until it is shown, going back must not lose its steps.
      if (this.#editor.state.photo && this.#waitingPhoto?.file === file) this.#setWaiting(null);
      if (copy && this.#current) this.#keep(this.#current, copy);
    } else {
      if (outcome.is === 'overtaken') this.#around.page.say(OVERTAKEN);
      else if (this.#current) this.#around.page.say('這張修過，接著上次的步驟');
      // The last photo is still there, but this one is not for this tab.
      if (!this.#current) await this.#editor.closePhoto();
    }
  }

  #start(history: History, kind: PhotoKind, chosen: File | null = null): Current {
    return {
      ...{ chosen, inLibrary: null, library: null, kind, photo: null, hold: null },
      ...{ saved: null, latest: history, arrived: null, saving: null, pictured: null },
      ...{ kept: Promise.resolve(), hasRetried: false, abandon: () => {} },
    };
  }

  /** The photo with the same content. Only waits for the hash when there may be one. */
  async #findSame(file: File, copy: Copy): Promise<string | null> {
    if (!this.state.photos?.some(({ size }) => size === file.size)) return null;
    const hash = await this.#tryHash(file, copy);
    return hash.ok && this.has(hash.value) ? hash.value : null;
  }

  /** Without room for a copy, the content still has a hash. */
  async #tryHash(file: File, copy: Copy | null): Promise<Result<string>> {
    const hash = await copy?.hash;
    if (hash?.ok) return hash;
    return this.#trySave({ id: copy?.file ?? '', file, isKept: false });
  }

  /**
   * False when someone stays with the photo that is open. With `switching`, it
   * is another file of the same photo, see `switchTo`.
   */
  async #tryOpenOriginalOf(
    id: string,
    file: File | null,
    isWanted: () => boolean,
    cloud: CloudEdits | null,
    switching: AbortSignal | null,
  ): Promise<Result<boolean>> {
    const isSwitch = switching !== null;
    const mayLeave = isSwitch ? this.#maySwitch(switching) : this.#mayLeave();
    if (!(await mayLeave)) return ok(false);
    const asked = this.#current?.latest ?? null;
    const found = file ? ok(file) : await this.#tryFindOriginal(id);
    if (!found.ok) return found;
    const original = found.value;
    await this.#leaveList();
    if (!isSwitch) {
      await this.#putAway();
      await this.#editor.closePhoto();
    }
    if (this.state.storageProblem) await this.#list();
    let copy = file && !this.state.storageProblem ? this.#copy(file) : null;
    let refusal: AppError | null = null;
    let isAsked = false;
    let hasLeft = false;
    let isNew = false;
    await this.#editor.loadFile(original, async (kind) => {
      isAsked = true;
      if (file) {
        const hash = await this.#tryHash(file, copy);
        if (!hash.ok) refusal = hash.error;
        else if (hash.value !== id) refusal = problem('ORIGINAL_CORRUPT', 'it has another hash');
      }
      if (refusal || !isWanted()) {
        void copy?.discard();
        return null;
      }
      if (switching && !(await this.#mayPutAway(switching, asked))) {
        void copy?.discard();
        return null;
      }
      hasLeft = true;
      if (isSwitch) {
        await this.#putAway();
        this.#nameAddress(id);
      } else this.#place.show(id);
      if (this.has(id)) {
        const beginning = await this.#enter(id, false, copy);
        // Needed when someone clears the storage while it is open.
        if (this.#current) this.#current.chosen = original;
        if (beginning !== 'gone') return beginning && { ...beginning, keepsPlace: isSwitch };
      }
      isNew = true;
      if (!file && !this.state.storageProblem) copy = this.#copy(original);
      const [history, arrived] = this.#beginWith(cloud, kind) ?? [
        asNew(original, kind).history,
        null,
      ];
      this.#current = { ...this.#start(history, kind, original), inLibrary: id, arrived };
      this.#current.library = cloud?.library ?? null;
      const [keeping, unsaved] = copy ? (['copying', null] as const) : NOT_KEPT;
      this.store.set({
        open: { id, name: original.name, keeping, ...NO_PROBLEMS, unsaved },
      });
      this.#holdPage();
      return { name: original.name, history, keepsPlace: isSwitch };
    });
    if (isNew && copy && this.#current) this.#keep(this.#current, copy);
    else if (!isNew) this.#planPicture();
    // The last file is still there, but this one is not for this tab.
    if (isSwitch && hasLeft && !this.#current) await this.#editor.closePhoto();
    if (!isAsked) {
      void copy?.discard();
      const { error } = this.#editor.state;
      refusal = error && new AppError(error);
      this.#editor.dismissError();
    }
    return refusal ? failed(refusal) : ok(hasLeft);
  }

  async #tryFindOriginal(id: string): Promise<Result<File>> {
    const photo = this.state.photos?.find((photo) => photo.id === id);
    if (!photo) return failed(problem('DEVICE_FILE_MISSING', 'it is not here'));
    return this.#tryOpenOriginal(photo);
  }

  /** Null when the cloud has no steps of the photo. */
  #beginWith(cloud: CloudEdits | null, kind: PhotoKind): [History, Arrived] | null {
    if (!cloud?.history) return null;
    const history = asNew(new Blob(), kind).history;
    const next = reconcile({ history, editedAt: 0, sync: null }, cloud, this.#editor.author);
    if (!next.history) return null;
    return [next.history, { ...next, history: next.history, before: versionOf(null) }];
  }

  async #open(id: string, isTakenOver = false): Promise<void> {
    if (!(await this.#mayLeave())) return;
    await this.#leaveList();
    await this.#putAway();
    await this.#editor.closePhoto();
    this.#place.show(id);
    this.#present(id);
    const beginning = await this.#enter(id, isTakenOver);
    if (beginning === 'gone') return this.#showList();
    const photo = this.#current?.photo;
    if (!beginning || !photo) return;
    const original = await this.#tryOpenOriginal(photo);
    if (!original.ok) {
      await this.#putAway();
      return this.#present(id, { problem: original.error.code });
    }
    // Needed when someone clears the storage while it is open.
    if (this.#current) this.#current.chosen = original.value;
    await this.#editor.loadFile(original.value, async () => beginning);
    this.#planPicture();
  }

  async #tryOpenOriginal(photo: DevicePhoto): Promise<Result<File>> {
    if (!photo.file) return failed(problem('DEVICE_FILE_MISSING', 'only its steps are here'));
    const original = await this.#around.originals.tryOpen(photo.file);
    if (!original.ok || original.value.size === photo.size) return original;
    return failed(problem('DEVICE_FILE_MISSING', 'the original has another size'));
  }

  /**
   * Makes a stored photo the current one and returns its steps. Without them,
   * the page says why. `copy` is the same original once more.
   */
  async #enter(
    id: string,
    isTakenOver: boolean,
    copy: Copy | null = null,
  ): Promise<Beginning | null | 'gone'> {
    const { tryHold, takeOver, isLibrary } = this.#around;
    const hold = await (isTakenOver ? takeOver : tryHold)(id, () => this.#lose(id));
    const entered = hold && (await this.#tryClaim(id));
    if (entered?.ok && !entered.value) {
      await hold?.release();
      return 'gone';
    }
    const refuse = async (problem: ErrorCode) => {
      void copy?.discard();
      await hold?.release();
      this.#present(id, { problem });
      return null;
    };
    if (!hold || !entered) return refuse('EDITED_ELSEWHERE');
    if (!entered.ok) return refuse(entered.error.code);
    let { photo } = entered.value ?? {};
    const { history, apart = null } = entered.value ?? {};
    if (!photo || !history) return refuse('EDITS_TOO_NEW');
    if (copy && !(await this.#tryOpenOriginal(photo)).ok) {
      // The new copy takes the place of the one that is gone.
      const replaced =
        (await copy.hash).ok &&
        (await this.#around.records.tryChange(id, 'photo', ({ photo }) => {
          // It may have been synced in the meantime.
          const next = photo && { ...photo, file: copy.file };
          return next ? { result: next, change: { photo: next } } : { result: null };
        }));
      if (replaced && replaced.ok && replaced.value) {
        photo = replaced.value;
        copy.finish();
      } else {
        void copy.discard();
        this.#around.page.say(isLibrary ? NO_ROOM : '原檔沒有存起來，下次要再選一次');
      }
    } else void copy?.discard();
    const inLibrary = isLibrary ? id : null;
    this.#current = {
      ...this.#start(history, photo.kind ?? 'raw'),
      inLibrary,
      photo,
      hold,
      saved: history,
    };
    this.#present(id, { apart });
    return { name: photo.name, history };
  }

  /** From now on, only this tab may write. Null when there is no such photo. */
  async #tryClaim(
    id: string,
  ): Promise<Result<{ photo: DevicePhoto; history: History | null; apart: Author | null } | null>> {
    const owner = crypto.randomUUID();
    const tryRead = (isWritten: boolean) =>
      this.#around.records.tryChange(id, 'all', ({ photo, history }) => {
        if (!photo) return { result: null };
        const made = { by: this.#editor.author, at: photo.editedAt };
        const known = isUnderstood(photo) ? readHistory(history, made) : null;
        const apart = photo.sync?.apart ?? null;
        // What this version does not understand stays as it is.
        if (!known || !isWritten) return { result: { photo, history: known, apart } };
        const sync = photo.sync && { ...photo.sync, apart: null };
        const openedAt = this.#around.clock.now();
        const claimed = { ...photo, owner, openedAt, ...(sync && { sync }) };
        // The ids have to be the same the next time.
        const change = { photo: claimed, ...(hasNoIds(history) && { history: known }) };
        return { result: { photo: claimed, history: known, apart }, change };
      });
    const claimed = await tryRead(true);
    // Without any space left, it can at least be looked at and exported.
    return claimed.ok ? claimed : tryRead(false);
  }

  /** Another tab has taken the photo over, or wants to. */
  #lose(id: string): void {
    const current = this.#current;
    if (current?.photo?.id !== id) return;
    this.#forget(current);
    // What is being written still counts.
    void (current.saving ?? Promise.resolve()).then(() => current.hold?.release());
    this.#giveUp(id);
  }

  // ---- Storing a new photo

  #copy(file: File): Copy {
    const { originals } = this.#around;
    const id = crypto.randomUUID();
    let finish: () => void = () => {};
    const isOver = new Promise<void>((resolve) => (finish = resolve));
    const { promise: hash, resolve } = Promise.withResolvers<Result<string>>();
    const copying = originals
      .whileCopying(async () => {
        const save = () => this.#trySave({ id, file, isKept: true });
        resolve(await this.#tryWithRoom(file.size, save));
        // Until it has a record, someone could take it for a leftover.
        await isOver;
      })
      .catch((thrown) => resolve(failed(toAppError(thrown, 'copy'))));
    const discard = async () => {
      await hash;
      await originals.remove(id);
      finish();
      // Others can have the folder for themselves again.
      await copying;
    };
    return { file: id, hash, finish, discard };
  }

  /**
   * False when it is here by now, or someone edits it. In this page, whoever
   * opens it waits until this is over, because both write the same record.
   */
  async #tryKeep(...asked: KeepRequest): Promise<boolean> {
    const [id] = asked;
    const { inLibrary, photo } = this.#current ?? {};
    if ([this.#entering, inLibrary, photo?.id].includes(id) || this.#keeping.has(id)) return false;
    const keeping = this.#tryAddKept(...asked);
    this.#keeping.set(id, keeping);
    try {
      return await keeping;
    } finally {
      this.#keeping.delete(id);
    }
  }
  async #tryAddKept(...[id, file, kind, copy, signal]: KeepRequest): Promise<boolean> {
    const { records, tryHold } = this.#around;
    const before = this.state.photos?.find((photo) => photo.id === id);
    if (before && (await this.#tryOpenOriginal(before)).ok) return false;
    const hold = await tryHold(id, () => {});
    if (!hold) return false;
    const { history } = asNew(file, kind);
    const blank = this.#blank(id, file, copy.file, kind);
    // Nobody has edited it, so there is nothing to send.
    const photo = withSteps(blank, history, null, blank.addedAt);
    photo.sync = { ...NOTHING_KNOWN, editedAt: photo.editedAt };
    const kept = await this.#tryWithRoom(STEPS_BYTES, () =>
      records.tryChange<DevicePhoto | null>(id, 'photo', ({ photo: same }) => {
        if (signal.aborted) return { result: null };
        // Its steps may be here without the original.
        if (same) {
          const next = { ...same, file: copy.file };
          return same.file === (before?.file ?? '')
            ? { result: next, change: { photo: next } }
            : { result: null };
        }
        return { result: photo, change: { photo, history } };
      }),
    );
    await hold.release();
    if (!kept.ok) console.warn(kept.error);
    if (!kept.ok || !kept.value) return false;
    copy.finish();
    this.#listOne(kept.value);
    return true;
  }

  /** Once more, when there is room for so many bytes now. */
  async #tryWithRoom<T>(bytes: number, write: () => Promise<Result<T>>): Promise<Result<T>> {
    const written = await write();
    if (written.ok || written.error.code !== 'DEVICE_FULL') return written;
    return (await this.#around.makeRoom(bytes)) > 0 ? write() : written;
  }

  async #trySave(request: SaveRequest): Promise<Result<string>> {
    const saver = new Saver(this.#around.startSaveWorker());
    const saved = await saver.trySave(request, () => {});
    saver.close();
    return saved.ok ? ok(saved.value.hash) : saved;
  }

  #keep(current: Current, copy: Copy): void {
    current.kept = this.#store(current, copy).catch(async (thrown) => {
      this.#around.page.recordBug(thrown);
      await copy.discard();
      return this.#keepNot(current, toAppError(thrown, 'edits'));
    });
  }

  async #store(current: Current, copy: Copy): Promise<void> {
    const [isShown, hash] = [await this.#isShown(current), await copy.hash];
    if (!isShown || this.#current !== current || !hash.ok) {
      await copy.discard();
      if (!hash.ok && isShown) await this.#keepNot(current, hash.error);
      return;
    }
    await this.#record(current, hash.value, copy);
  }

  /** From now on, every step is stored. Without a copy, the original is not. */
  async #record(current: Current, id: string, copy: Copy | null): Promise<void> {
    const { records, tryHold, persist } = this.#around;
    if (this.state.photos?.length === 0) void persist();
    const hold = await tryHold(id, () => this.#lose(id));
    const { latest: history, arrived } = current;
    const chosen = current.chosen ?? { name: '', size: 0 };
    const blank = this.#blank(id, chosen, copy?.file ?? '', current.kind);
    const photo = withSteps(blank, history, arrived, blank.addedAt);
    // There is nothing to send.
    if (!arrived && history.steps.length === 1) {
      photo.sync = { ...NOTHING_KNOWN, library: current.library, editedAt: photo.editedAt };
    }
    const added =
      hold &&
      (await this.#tryWithRoom(STEPS_BYTES, () =>
        records.tryChange(id, 'photo', ({ photo: same }) =>
          same ? { result: false } : { result: true, change: { photo, history } },
        ),
      ));
    if (added?.ok && added.value) {
      copy?.finish();
      Object.assign(current, { photo, hold, saved: history, arrived: null });
      this.#listOne(photo);
      if (this.#current !== current) return hold?.release();
      this.#show({ id, keeping: 'stored', unsaved: null });
      this.#nameAddress(id);
      void this.#picture(current);
      if (current.latest !== history) void this.#save(current);
      return;
    }
    await hold?.release();
    await copy?.discard();
    if (added && !added.ok) {
      if (!current.inLibrary) return this.#keepNot(current, added.error);
      console.warn(added.error);
      if (this.#current === current) this.#show({ keeping: 'temporary', unsaved: 'photo' });
      return;
    }
    if (this.#current !== current) return;
    // Another tab has opened the same file a moment ago. Its steps count.
    if (current.latest.steps.length > 1) {
      this.#around.page.say(OVERTAKEN);
    }
    this.#forget(current);
    await this.#list();
    this.#present(id);
    if (hold) void this.open(id);
    else this.#giveUp(id);
  }

  /** The record of a photo that is new here. */
  #blank(
    id: string,
    { name, size }: Pick<File, 'name' | 'size'>,
    file: string,
    kind: PhotoKind,
  ): DevicePhoto {
    const now = this.#around.clock.now();
    return {
      ...{ id, name, size, file, owner: crypto.randomUUID() },
      ...{ addedAt: now, openedAt: now, editedAt: 0, picturedAt: 0, ratio: null },
      ...(kind === 'image' && { kind }),
    };
  }

  /** Whether the photo has reached the screen. A photo that cannot be shown is not stored. */
  #isShown(current: Current): Promise<boolean> {
    return new Promise((resolve) => {
      const { store } = this.#editor;
      const end = (isShown: boolean) => {
        stop();
        current.abandon = () => {};
        resolve(isShown);
      };
      const look = () => {
        if (store.get().photo && !store.get().busy) end(true);
      };
      const stop = store.subscribe(look);
      current.abandon = () => end(false);
      look();
    });
  }

  async #keepNot(current: Current, error: AppError): Promise<void> {
    if (this.#current !== current) return;
    const { inLibrary } = current;
    if (error.code !== 'DEVICE_FULL') {
      console.warn(error);
      if (inLibrary) return this.#keepSteps(current, inLibrary);
      this.#show({ keeping: 'temporary', unsaved: 'photo' });
      return;
    }
    const { chosen } = current;
    if (chosen && !current.hasRetried) {
      // Another tab may have deleted photos, and was closed before it was over.
      await this.#removeLeftovers();
      const room = await this.#around.measureSpace(chosen.size);
      if (this.#current !== current) return;
      this.store.set({ missing: room === null ? null : chosen.size - room });
      if (room !== null && room >= chosen.size) {
        current.hasRetried = true;
        this.store.set({ missing: null });
        return this.#store(current, this.#copy(chosen));
      }
    }
    if (inLibrary) return this.#keepSteps(current, inLibrary);
    const answer = await this.#ask('full');
    if (answer === 'delete' && chosen) return this.#postpone(current, chosen);
    if (answer === 'yes') {
      this.#show({ keeping: 'temporary', unsaved: null });
      this.#around.page.say('這張不會存起來');
      return;
    }
    const isEdited = () => current.latest.steps.length > 1;
    if (isEdited() && (await this.#ask('leave')) !== 'yes') {
      this.#show({ keeping: 'temporary', unsaved: 'photo' });
      return;
    }
    this.#forget(current);
    this.#planList();
  }

  async #keepSteps(current: Current, id: string): Promise<void> {
    this.store.set({ missing: null });
    await this.#record(current, id, null);
    if (this.#current === current && current.photo) this.#around.page.say(NO_ROOM);
  }

  /** Not awaited: someone who leaves the photo waits for what calls this. */
  #planList(): void {
    void this.#run(async () => {
      if (!this.#current && this.state.open?.id === null) await this.#showList();
    });
  }

  /** Someone wants to delete other photos first. */
  #postpone(current: Current, file: File): void {
    this.#around.page.finishEdits();
    this.#setWaiting({ file, history: current.latest });
    this.#forget(current);
    this.#planList();
    void this.startPicking();
  }

  // ---- Storing steps

  /** After every change of the editor. */
  #follow(): void {
    const current = this.#current;
    const { history, photo, busy, error, gpu, size } = this.#editor.state;
    this.#holdPage();
    const isIdle = this.#running === 0 && !busy;
    if (current && isIdle && gpu && !size && !error) {
      // It could not be shown, but there is another engine now.
      void this.#run(() => this.#showAgain(current));
      return;
    }
    // While a photo is loaded, the editor still has the steps of the last one.
    if (!current || !photo || busy || history === current.latest) return;
    current.latest = history;
    this.#holdPage();
    if (current.photo) void this.#save(current);
  }

  async #showAgain(current: Current): Promise<void> {
    if (this.#current !== current) return;
    if (current.photo) await this.#open(current.photo.id);
    else if (current.chosen) {
      await this.#choose(current.chosen, { file: current.chosen, history: current.latest });
    }
  }

  #save(current: Current): Promise<void> {
    current.saving ??= this.#saveAll(current).finally(() => (current.saving = null));
    return current.saving;
  }

  async #saveAll(current: Current): Promise<void> {
    const { records, clock } = this.#around;
    while (current.photo && current.saved !== current.latest) {
      const { latest, arrived } = current;
      const { id, owner } = current.photo;
      const saved = await this.#tryWithRoom(STEPS_BYTES, () =>
        records.tryChange<DevicePhoto | 'gone' | 'lost'>(id, 'photo', ({ photo }) => {
          if (!photo) return { result: 'gone' };
          if (photo.owner !== owner) return { result: 'lost' };
          const change = { photo: withSteps(photo, latest, arrived, clock.now()), history: latest };
          return { result: change.photo, change };
        }),
      );
      const stored = saved.ok ? saved.value : 'failed';
      if (stored === 'lost') return this.#lose(id);
      if (stored === 'gone') return this.#loseRecord(current);
      if (stored === 'failed') {
        // A newer step may already be there, and is worth another try.
        if (current.latest !== latest) continue;
        if (!saved.ok) console.warn(saved.error);
        if (this.#current === current) this.#show({ unsaved: 'steps' });
        return;
      }
      current.saved = latest;
      if (current.arrived === arrived) current.arrived = null;
      current.photo = stored;
      this.#listOne(stored);
      // Another tab may wait for this one, but the last step still counts.
      if (this.#current !== current) continue;
      this.#show({ unsaved: null });
      this.#planPicture();
    }
  }

  // ---- Steps of other devices

  /** The photo that only this tab may change now. */
  openId = (): string | null => this.#current?.photo?.id ?? null;
  dropLook = (id: string): void => this.#around.showLook(id, null);
  onLeave = (listener: (id: string) => void): void => void (this.#onLeave = listener);

  /** Someone knows that another device has edited it too. */
  dismissApart = (): void => {
    if (this.state.open?.apart) this.#show({ apart: null });
  };

  /**
   * Brings the steps of the cloud to the screen and to the disk, but not in the
   * middle of a drag. `before`: what this device knew when it asked for them.
   */
  async receive(id: string, cloud: CloudEdits, before: string): Promise<Received> {
    for (;;) {
      await this.#whenResting(id);
      if (this.openId() !== id) return 'late';
      let received: Received | null = null;
      // Nobody has to wait for it, so the page does not become busy.
      this.#queue = this.#queue
        .then(async () => {
          received = await this.#receive(id, cloud, before);
        })
        .catch((thrown) => {
          received = 'done';
          this.#around.page.recordBug(thrown);
        });
      await this.#queue;
      if (received) return received;
    }
  }

  get #isResting(): boolean {
    const { busy, photo } = this.#editor.state;
    return photo !== null && !busy && !this.#editor.isChanging;
  }
  /** Until nobody changes the photo, or it is closed. */
  #whenResting(id: string): Promise<void> {
    return new Promise((resolve) => {
      const stops: (() => void)[] = [];
      const look = () => {
        if (this.openId() === id && !this.#isResting) return false;
        for (const stop of stops) stop();
        resolve();
        return true;
      };
      if (look()) return;
      stops.push(this.#editor.store.subscribe(look), this.store.subscribe(look));
    });
  }

  /** Null when someone has started to change something. */
  async #receive(id: string, cloud: CloudEdits, before: string): Promise<Received | null> {
    const current = this.#current;
    if (current?.photo?.id !== id) return 'late';
    await current.saving;
    const { records } = this.#around;
    const read = await records.tryChange(id, 'photo', ({ photo }) => ({ result: photo }));
    // From here on, everything happens at once.
    if (this.#current !== current) return 'late';
    if (!this.#isResting) return null;
    const { saved, latest } = current;
    // Without a place to store anything, more steps do not make it better.
    if (!read.ok || !read.value || this.state.open?.unsaved) return 'done';
    // Someone has just made another step.
    if (saved !== latest) return null;
    const { editedAt, sync: known = null } = read.value;
    if (versionOf(known) !== before) return 'late';
    const next = reconcile({ history: latest, editedAt, sync: known }, cloud, this.#editor.author);
    if (!next.history) {
      const written = await records.tryChange(id, 'photo', ({ photo }) =>
        photo && versionOf(photo.sync) === before
          ? { result: true, change: { photo: { ...photo, sync: next.sync } } }
          : { result: false },
      );
      return written.ok && !written.value ? 'late' : 'done';
    }
    const { history } = next;
    const { apart } = next.sync;
    current.arrived = { ...next, history, before, sync: { ...next.sync, apart: null } };
    current.latest = history;
    this.#editor.replaceHistory(history);
    if (apart) this.#show({ apart });
    await this.#save(current);
    return 'done';
  }

  /** Someone has cleared the storage. From now on, it is like a new photo. */
  #loseRecord(current: Current): void {
    void current.hold?.release();
    Object.assign(current, { photo: null, hold: null, saved: null });
    if (this.#current !== current) return;
    this.#stopTimer();
    this.#show({ id: null, keeping: 'temporary', unsaved: 'photo' });
    this.#nameAddress(null);
    void this.#list();
  }

  // ---- The list

  #planPicture(): void {
    this.#stopTimer();
    const current = this.#current;
    if (!current?.photo) return;
    const { picturedAt, editedAt } = current.photo;
    if (picturedAt === editedAt && current.pictured === currentStep(current.latest).id) return;
    this.#stopTimer = this.#around.clock.after(PICTURE_MS, () => {
      const { params, history, busy } = this.#editor.state;
      const step = history.steps[history.current];
      // Not in the middle of a drag, which it would hold up for a moment.
      if (busy || !step || !sameParams(params, step.params)) this.#planPicture();
      else void this.#picture(current);
    });
  }

  /** Resolves when nothing more is needed from the engine. */
  async #picture(current: Current): Promise<void> {
    await this.#draw(current);
    this.#drawPlain(current);
    await this.#drawForLibrary(current);
  }

  /** Someone who only looks at this file sees it like that, and does not have to wait. */
  #drawPlain(current: Current): void {
    const { photo, latest } = current;
    if (this.#current !== current || !photo || latest.steps.length > 1) return;
    const { needsPlain, showPlain, drawLook } = this.#around;
    if (this.#editor.state.history !== latest || !needsPlain(photo.id)) return;
    const drawing = this.#editor.withPicture(drawLook);
    if (!drawing) return;
    const { id } = photo;
    this.#looks = Promise.all([drawing, this.#looks])
      .then(([{ preview }]) => showPlain(id, preview.blob))
      .catch(console.warn);
  }

  /** Makes what the library shows, if it is not there yet. */
  async #drawForLibrary(current: Current): Promise<void> {
    const { photo, saved, latest } = current;
    if (!photo || saved !== latest) return;
    const { id, editedAt } = photo;
    const { pictures, records, isLibrary, drawLook, showLook, clock } = this.#around;
    const step = currentStep(latest);
    const [opened] = latest.steps;
    if (!opened || latest.steps.length === 1 || current.pictured === step.id) return;
    if (!current.pictured) {
      // Perhaps an earlier visit or another device has done it.
      const [read, waiting] = await Promise.all([
        records.tryChange(id, 'photo', ({ photo }) => ({ result: photo?.sync ?? null })),
        pictures.tryRead(id),
      ]);
      const sync = read.ok ? read.value : null;
      // Files from elsewhere have no place in the library.
      if (!isLibrary && !sync?.write) return;
      const made = waiting.ok ? waiting.value : null;
      // Before the cloud has this step, it may still get the picture of another one.
      const isInCloud =
        sync?.pictured === step.id && !sync.sending && sync.ids[sync.current] === step.id;
      if (made?.step === step.id || isInCloud) {
        if (current.latest === latest) current.pictured = step.id;
        if (made?.step === step.id) showLook(id, made);
        return;
      }
    }
    // Something came in between, which plans the next picture.
    if (this.#current !== current || this.#editor.state.history !== latest) return;
    if (current.latest !== latest) return;
    const drawing = this.#editor.withPicture(drawLook);
    if (!drawing) return;
    current.pictured = step.id;
    const isOriginal = sameParams(step.params, opened.params);
    // One after the other, so that the last one stays. Nobody waits for it.
    this.#looks = Promise.all([drawing, this.#looks])
      .then(async ([look]) => {
        const madeAt = clock.now();
        const picture = { ...look, step: step.id, isOriginal, madeAt, editedAt };
        showLook(id, picture);
        const written = await pictures.tryWrite(id, picture);
        if (!written.ok) console.warn(written.error);
      })
      .catch((thrown) => {
        // The next step or visit tries again.
        console.warn(thrown);
        if (current.pictured === step.id) current.pictured = null;
      });
  }

  /** Makes the thumbnail, if there is a newer step than the one it shows. */
  async #draw(current: Current): Promise<void> {
    const { photo, saved, latest } = current;
    if (this.#current !== current || !photo || saved !== latest) return;
    const { id, owner, editedAt } = photo;
    if (photo.picturedAt === editedAt || this.#editor.state.history !== latest) return;
    this.#stopTimer();
    const picture = this.#editor.withPicture((canvas) => ({
      ratio: canvas.width / canvas.height,
      blob: this.#around.copyPicture(canvas),
    }));
    if (!picture) return;
    try {
      const thumbnail = await picture.blob;
      const { ratio } = picture;
      const drawn = await this.#around.records.tryChange(id, 'photo', ({ photo }) => {
        if (photo?.owner !== owner) return { result: null };
        const next = { ...photo, ratio, picturedAt: editedAt };
        return { result: next, change: { photo: next, thumbnail } };
      });
      if (!drawn.ok) return console.warn(drawn.error);
      if (!drawn.value) return;
      current.photo = drawn.value;
      this.#listOne(drawn.value, thumbnail);
    } catch (thrown) {
      // The list shows the last one, and the next step tries again.
      console.warn(thrown);
    }
  }

  async #list(): Promise<void> {
    const before = this.#changes;
    const listed = await this.#around.records.tryList();
    // What this tab has changed in the meantime may be missing in it.
    if (before !== this.#changes) return this.#list();
    if (!listed.ok) {
      console.warn(listed.error);
      this.store.set({ photos: this.state.photos ?? [], storageProblem: listed.error.code });
      return;
    }
    this.store.set({ storageProblem: null });
    this.#showPhotos(listed.value);
  }

  /** What is gone cannot be selected either. */
  #showPhotos(photos: ListedPhoto[]): void {
    const { picks } = this.state;
    const ids = photos.map(({ id }) => id);
    this.store.set({
      photos: sortPhotos(photos),
      picks: picks && new Set(ids.filter((id) => picks.has(id))),
    });
    if (photos.length === 0) this.#stopPicking();
  }

  #listOne(photo: DevicePhoto, thumbnail?: Blob): void {
    this.#changes++;
    const photos = this.state.photos ?? [];
    const before = photos.find(({ id }) => id === photo.id);
    const listed = { ...photo, thumbnail: thumbnail ?? before?.thumbnail ?? null };
    const others = photos.filter((other) => other !== before);
    this.store.set({ photos: sortPhotos([...others, listed]) });
  }
}
