// Sends the steps of this device to the cloud, and brings those of others.
//
// - Every step is in the record of its photo first, see device/photos.ts. This
//   only looks at the records, so it does not matter which tab has made a step,
//   or whether the photo is still open.
// - One tab sends, one photo after the other. The others show what it says.
// - What is sent is written down before. If the answer gets lost, also with the
//   page, the next answer of the cloud shows that it was this device.
// - When another device was faster, its steps are put together with the ones
//   here, and the result is sent. Only the tab that has the photo open can do
//   that for an open one, so it is asked to.
// - After the steps come the pictures that the library shows, see pictures.ts.
//   They are large, so they wait until someone rests or leaves the photo, and
//   no step waits for them.
// - Nobody is asked for the passkey because of this. The page says that the
//   steps wait for the login, and someone can go on editing.
import type { DiagnosticEvent } from '../../../shared/diagnostics.ts';
import { countShared, type StoredEdits } from '../../../shared/edits.ts';
import type { AppError, ErrorCode } from '../../../shared/errors.ts';
import {
  type CheckedFiles,
  type CheckFiles,
  MAX_FILES_PER_CHECK,
} from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import type { Author } from '../author.ts';
import { json, type trySend, withOperation } from '../cloud/api.ts';
import type { DeviceSurroundings } from '../device/photos.ts';
import type { DevicePhoto, Records } from '../device/records.ts';
import { type Begin, finish, type Operation, STUCK_MS } from '../diagnostics/operation.ts';
import { hasNoIds, readHistory } from '../history.ts';
import type { Clock } from '../page.ts';
import type { Store } from '../store.ts';
import {
  type NewEdits,
  problem,
  tooNew,
  tryFetchEdits,
  trySendEdits,
  trySendPicture,
} from './cloud-edits.ts';
import type { Pictures } from './pictures.ts';
import { type Received, tryReceive, versionOf } from './receive.ts';
import type { CloudEdits } from './reconcile.ts';
import { isSynced, NOTHING_KNOWN, type SyncState } from './state.ts';
import type { SyncedPhoto, SyncStatus } from './status.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** The free plan of Cloudflare may be used up until the next day. */
const LONGEST_WAIT = 30 * MINUTE;
/** Someone wants to edit now, and the steps on this device are fine too. */
const PATIENCE_MS = 4 * SECOND;
/** Of different photos in a row. The rest does not have to try it too. */
const MAX_FAILURES = 3;
/** While something waits, nothing may stop for longer than that. Failures still wait longer. */
const LOOK_AGAIN_MS = 30 * SECOND;
/** For someone who drags. The other photos do not have to wait for the end of it. */
const DRAG_MS = 1 * SECOND;
/** Then the picture of an open photo is worth sending. */
const REST_MS = 5 * SECOND;
/** Another device may write again and again, but not forever. */
const MAX_CONFLICTS = 5;

/** These say that a picture is not worth another try. */
const REFUSED = new Set<ErrorCode>(['REQUEST_INVALID', 'REQUEST_TOO_LARGE', 'FILE_UNKNOWN']);
/** These say that nothing gets through, whichever photo it is. */
const TROUBLE = new Set<ErrorCode>(['OFFLINE', 'CLOUD_UNAVAILABLE', 'LOGIN_REQUIRED', 'NOT_FOUND']);

/** Between the tabs of this browser. */
export type SyncMessage =
  /** Someone has the photo open and has to put the steps together. */
  | { is: 'pull'; id: string }
  /** From the tab that sends. */
  | { is: 'status'; trouble: ErrorCode | null; problems: [string, ErrorCode][] };

export interface SyncSurroundings {
  status: Store<SyncStatus>;
  records: Records;
  pictures: Pictures;
  /** The library in the cloud shows something new. */
  onPicture: () => void;
  /** Nobody looks at the page. It may be over at any moment. */
  isHidden: () => boolean;
  onHide: (work: () => void) => void;
  tryHold: DeviceSurroundings['tryHold'];
  /** Without asking for the login, and never without an end. */
  send: typeof trySend;
  /** For someone who waits for the answer, so it asks for the login. */
  ask: typeof trySend;
  me: Author;
  /** For the diagnostic records. */
  begin: Begin;
  record: (event: DiagnosticEvent) => void;
  /**
   * One tab at a time leads. The returned function takes it from any other one,
   * because a tab in the background may be frozen. `onLost`: another tab did.
   */
  lead: (work: () => void, onLost: () => void) => () => void;
  channel: { post(message: SyncMessage): void; listen(work: (message: SyncMessage) => void): void };
  /** The network, the login or someone is back. */
  onReturn: (work: () => void) => void;
  clock: Clock;
}

/** The page with the photo that someone edits, see `DevicePhotos`. */
export interface OpenEdits {
  openId(): string | null;
  /** Another device has gone on with it, so the library should not show the picture of this one. */
  dropLook(id: string): void;
  /** Someone is done with a photo for now. */
  onLeave(listener: (id: string) => void): void;
  /** Waits until nobody is in the middle of something. */
  receive(id: string, cloud: CloudEdits, before: string): Promise<Received>;
}

/** Nobody may begin with other steps then. */
const isFinal = ({ code }: AppError) => code === 'EDITS_TOO_NEW' || code === 'EDITS_OF_OTHER_FILE';

const describe = (photo: DevicePhoto): SyncedPhoto => ({
  current: photo.current ?? null,
  revision: photo.sync?.revision ?? 0,
  isSynced: isSynced(photo),
  bytes: photo.file ? photo.size : 0,
});

interface Wait {
  tries: number;
  until: number;
}

export class Syncer {
  readonly #around: SyncSurroundings;
  #edits: OpenEdits | null = null;
  #isStarted = false;
  #isLeader = false;
  #isRunning = false;
  /** Something has changed while it was running. */
  #isStale = false;
  readonly #waits = new Map<string, Wait>();
  readonly #problems = new Map<string, ErrorCode>();
  #trouble: ErrorCode | null = null;
  #allWait: Wait = { tries: 0, until: 0 };
  /** Whether photos are in the library, as the cloud has said it last. */
  readonly #inLibrary = new Map<string, boolean>();
  #checkWait: Wait = { tries: 0, until: 0 };
  #cancelTimer: () => void = () => {};
  #isSending = false;
  #hasNewPicture = false;
  /** With 0 tries, it waits until someone rests, and otherwise after a failure. */
  readonly #pictureWaits = new Map<string, Wait>();
  /** After a failure that concerns all pictures. The steps do not wait for it. */
  #allPicturesWait: Wait = { tries: 0, until: 0 };
  #cancelPictureTimer: () => void = () => {};
  #lastLook = 0;
  /** Since when steps wait without any of them getting to the cloud. Null when none do. */
  #waitingSince: number | null = null;
  #lastWaiting = 0;
  #cancelWatch: () => void = () => {};

  constructor(around: SyncSurroundings) {
    this.#around = around;
  }

  /** Call it as often as you like. */
  start(): void {
    if (this.#isStarted) return;
    this.#isStarted = true;
    const { records, pictures, channel, onReturn, onHide } = this.#around;
    const lead = this.#around.lead(
      () => {
        this.#isLeader = true;
        this.#wake();
      },
      () => (this.#isLeader = false),
    );
    records.onChange(() => void this.#look());
    pictures.onWrite(() => void this.#sendPictures());
    onHide(() => {
      this.#pictureWaits.clear();
      this.#allPicturesWait = { tries: 0, until: 0 };
      void this.#sendPictures();
    });
    channel.listen((message) => this.#hear(message));
    onReturn(() => {
      if (this.#isLeader) this.#wake();
      else lead();
      const id = this.#edits?.openId();
      // Another device may have gone on with it.
      if (id) void this.pull(id);
    });
    void this.#look();
    lead();
  }

  /** Photos may have come to the library that were not there before. */
  lookAgain(): void {
    this.#checkWait = { tries: 0, until: 0 };
    void this.#run();
  }

  connect(edits: OpenEdits): void {
    this.#edits = edits;
    edits.onLeave((id) => {
      // Unless it waits because of a failure.
      if (this.#pictureWaits.get(id)?.tries === 0) this.#pictureWaits.delete(id);
      void this.#sendPictures();
    });
  }

  /** What did not work is worth another try. */
  #wake(): void {
    this.#waits.clear();
    this.#pictureWaits.clear();
    this.#allPicturesWait = { tries: 0, until: 0 };
    this.#allWait = { tries: 0, until: 0 };
    this.#checkWait = { tries: 0, until: 0 };
    void this.#run();
  }

  #hear(message: SyncMessage): void {
    if (message.is === 'pull') {
      if (this.#edits?.openId() === message.id) void this.pull(message.id);
    } else if (!this.#isLeader) {
      const { trouble, problems } = message;
      this.#around.status.set({ trouble, problems: new Map(problems) });
    }
  }

  #publish(): void {
    if (!this.#isLeader) return;
    const problems = [...this.#problems];
    this.#around.status.set({ trouble: this.#trouble, problems: new Map(problems) });
    this.#around.channel.post({ is: 'status', trouble: this.#trouble, problems });
  }

  /** After every change of a record that someone else has made. */
  async #look(): Promise<void> {
    if (await this.#refresh()) await this.#run();
  }

  /** Shows how it is. Returns whether something waits. */
  async #refresh(): Promise<boolean> {
    const look = ++this.#lastLook;
    const listed = await this.#around.records.tryListPhotos();
    if (!listed.ok) {
      console.warn(listed.error);
      return false;
    }
    // A later one may have been faster.
    if (look === this.#lastLook) {
      const photos = new Map(listed.value.map((photo) => [photo.id, describe(photo)]));
      this.#around.status.set({ photos });
      this.#watch(false);
    }
    return listed.value.some((photo) => !isSynced(photo));
  }

  /** Many photos may wait, so this does not read all of them after each one. */
  async #refreshOne(id: string): Promise<void> {
    const { records, status } = this.#around;
    const read = await records.tryChange(id, 'photo', ({ photo }) => ({ result: photo }));
    if (!read.ok || !read.value) return;
    status.set({ photos: new Map(status.get().photos).set(id, describe(read.value)) });
    this.#watch(true);
  }

  /**
   * Writes down when steps wait for too long, whatever the reason. Perhaps no
   * tab is sending, and then there is no operation that is stuck.
   */
  #watch(hasSent: boolean): void {
    const { status, clock, record } = this.#around;
    const count = () => {
      const { photos, problems } = status.get();
      return [...(photos ?? [])].filter(
        ([id, { isSynced }]) => !isSynced && problems.get(id) !== 'FILE_UNKNOWN',
      ).length;
    };
    const now = count();
    // Another tab may have sent some.
    const isBetter = hasSent || now < this.#lastWaiting;
    this.#lastWaiting = now;
    const isWaiting = now > 0;
    if (isWaiting && !isBetter && this.#waitingSince !== null) return;
    this.#cancelWatch();
    this.#waitingSince = isWaiting ? clock.now() : null;
    if (!isWaiting) return;
    this.#cancelWatch = clock.after(STUCK_MS, () => {
      const waiting = count();
      if (waiting === 0 || this.#waitingSince === null) {
        // Another tab has said that the last ones are not in the library.
        this.#lastWaiting = 0;
        this.#waitingSince = null;
        return;
      }
      const { trouble, problems } = status.get();
      const code = trouble ?? [...problems.values()].find((code) => code !== 'FILE_UNKNOWN');
      record({
        ...{ is: 'waits', photos: waiting, ms: clock.now() - this.#waitingSince },
        ...{ leads: this.#isLeader, runs: this.#isRunning, ...(code && { code }) },
      });
    });
  }

  /** What it asks the cloud for this operation. */
  #sendFor =
    ({ id }: Operation): typeof trySend =>
    (path, init) =>
      this.#around.send(path, withOperation(id, init));

  // ---- Sending

  async #run(): Promise<void> {
    if (!this.#isLeader) return;
    if (this.#isRunning) {
      this.#isStale = true;
      return;
    }
    this.#isRunning = true;
    this.#cancelTimer();
    try {
      do {
        this.#isStale = false;
        await this.#sendAll();
      } while (this.#isStale);
    } finally {
      this.#isRunning = false;
      await this.#refresh();
      this.#publish();
      this.#planNext();
    }
    void this.#sendPictures();
  }

  async #sendAll(): Promise<void> {
    const { clock } = this.#around;
    const listed = await this.#around.records.tryListPhotos();
    if (!listed.ok) return console.warn(listed.error);
    // The last one first, because someone may want to go on with it elsewhere.
    const waiting = listed.value
      .filter((photo) => !isSynced(photo))
      .toSorted((a, b) => b.editedAt - a.editedAt);
    // Those that nobody has edited can be missing in the library as well.
    const unsent = listed.value.filter(({ sync }) => !sync?.write);
    const ids = new Set([...waiting, ...unsent].map(({ id }) => id));
    for (const id of this.#problems.keys()) if (!ids.has(id)) this.#problems.delete(id);
    await this.#check(unsent);
    let failures = 0;
    for (const { id, sync } of waiting) {
      const now = clock.now();
      if (this.#allWait.until > now || !this.#isLeader) return;
      if (!sync?.write && !this.#inLibrary.get(id)) continue;
      if ((this.#waits.get(id)?.until ?? 0) > now) continue;
      const attempt = this.#attemptAfter(this.#waits.get(id), this.#allWait);
      const operation = this.#around.begin('sync', { hash: id, attempt });
      const sent = await this.#trySend(id, operation);
      finish(operation, sent);
      if (sent.ok) {
        this.#waits.delete(id);
        this.#problems.delete(id);
        this.#succeeded();
        failures = 0;
        await this.#refreshOne(id);
      } else {
        this.#failed(id, sent.error);
        // The other file of that photo was edited, which says nothing about the rest.
        if (sent.error.code !== 'EDITS_OF_OTHER_FILE') failures++;
        // Probably not because of these photos.
        if (failures === MAX_FAILURES) this.#allWait = this.#after(this.#allWait, 2 * SECOND);
      }
      this.#publish();
    }
  }

  /**
   * Some photos on this device were never in the library, because the edit page
   * also takes files from elsewhere. One question for all of them.
   */
  async #check(photos: readonly DevicePhoto[]): Promise<void> {
    const now = this.#around.clock.now();
    const mayAskAgain = this.#checkWait.until <= now;
    const files = photos
      // One that is not there must not hold up the others.
      .filter(({ id }) => (mayAskAgain ? !this.#inLibrary.get(id) : !this.#inLibrary.has(id)))
      .slice(0, MAX_FILES_PER_CHECK)
      .map(({ id }) => ({ hash: id }));
    if (files.length === 0 || this.#allWait.until > now) return;
    const request: CheckFiles = { files };
    const operation = this.#around.begin('sync-check', {
      attempt: this.#attemptAfter(this.#checkWait, this.#allWait),
    });
    operation.step('request');
    const send = this.#sendFor(operation);
    const checked = await send<CheckedFiles>('/api/files/check', json(request));
    finish(operation, checked);
    if (!checked.ok) return this.#failed(null, checked.error);
    this.#succeeded();
    for (const [i, { hash }] of files.entries()) {
      const isThere = checked.value.files[i] !== 'new';
      this.#inLibrary.set(hash, isThere);
      if (isThere) this.#problems.delete(hash);
      else this.#problems.set(hash, 'FILE_UNKNOWN');
    }
    // An import may be about to add them.
    if (mayAskAgain) this.#checkWait = this.#after(this.#checkWait, 5 * SECOND);
  }

  /** For the diagnostic records. */
  #attemptAfter = (own: Wait | undefined, all: Wait): number =>
    Math.max(own?.tries ?? 0, all.tries) + 1;

  #after({ tries }: Wait, first: number, longest = LONGEST_WAIT): Wait {
    const until = this.#around.clock.now() + Math.min(longest, first * 2 ** tries);
    return { tries: tries + 1, until };
  }

  #succeeded(): void {
    this.#trouble = null;
    this.#allWait = { tries: 0, until: 0 };
  }

  /** Without `id`, it is about all of them. */
  #failed(id: string | null, error: AppError): void {
    console.warn(error);
    const { code } = error;
    if (!id || TROUBLE.has(code)) {
      this.#trouble = code;
      this.#allWait = this.#after(
        this.#allWait,
        2 * SECOND,
        code === 'OFFLINE' ? MINUTE : LONGEST_WAIT,
      );
    } else if (code === 'EDITS_OF_OTHER_FILE') {
      this.#problems.set(id, code);
      // It stays like that, unless someone deletes the other file.
      this.#waits.set(id, { tries: 0, until: this.#around.clock.now() + LONGEST_WAIT });
    } else {
      this.#problems.set(id, code);
      this.#waits.set(id, this.#after(this.#waits.get(id) ?? { tries: 0, until: 0 }, 2 * SECOND));
      // It was in the library, but may be deleted.
      if (code === 'FILE_UNKNOWN') this.#inLibrary.delete(id);
    }
  }

  #planNext(): void {
    this.#cancelTimer();
    const { clock, status } = this.#around;
    if (![...(status.get().photos?.values() ?? [])].some(({ isSynced }) => !isSynced)) return;
    const now = clock.now();
    const times = [this.#allWait, this.#checkWait, ...this.#waits.values()].map(
      ({ until }) => until,
    );
    // A wait may have ended during the last try, and then nothing else would start the next one.
    const next = Math.min(now + LOOK_AGAIN_MS, ...times.filter((time) => time > now));
    this.#cancelTimer = clock.after(next - now, () => void this.#run());
  }

  // ---- Pictures for the library

  /** Next to the steps, which come first and never wait for it. */
  async #sendPictures(): Promise<void> {
    if (!this.#isLeader) return;
    if (this.#isSending) {
      this.#hasNewPicture = true;
      return;
    }
    this.#isSending = true;
    this.#cancelPictureTimer();
    let isWaiting = false;
    try {
      do {
        this.#hasNewPicture = false;
        isWaiting = await this.#sendAllPictures();
      } while (this.#hasNewPicture);
    } finally {
      this.#isSending = false;
    }
    if (!isWaiting) return;
    const { clock } = this.#around;
    const now = clock.now();
    const times = [...this.#pictureWaits.values()].map(({ until }) => until);
    // Without such times, all of them wait for the same.
    const first = times.length ? Math.min(...times) : now;
    const next = Math.max(this.#allWait.until, this.#allPicturesWait.until, first);
    this.#cancelPictureTimer = clock.after(
      Math.max(0, next - now),
      () => void this.#sendPictures(),
    );
  }

  /** Whether some have to be sent later. Those of photos with new steps come after the steps. */
  async #sendAllPictures(): Promise<boolean> {
    const { pictures, records, clock, isHidden, onPicture } = this.#around;
    const listed = await pictures.tryListIds();
    if (!listed.ok) {
      console.warn(listed.error);
      return false;
    }
    let isWaiting = false;
    for (const id of listed.value) {
      const now = clock.now();
      if (!this.#isLeader) return false;
      if (Math.max(this.#allWait.until, this.#allPicturesWait.until) > now) return true;
      const wait = this.#pictureWaits.get(id);
      if (wait && wait.until > now) {
        isWaiting = true;
        continue;
      }
      // The picture first, or it could be newer than the steps.
      const picture = await pictures.tryRead(id);
      const photo = await records.tryChange(id, 'photo', ({ photo }) => ({ result: photo }));
      if (!picture.ok || !picture.value || !photo.ok) continue;
      const { step, isOriginal, madeAt } = picture.value;
      const { sync } = photo.value ?? {};
      if (!photo.value || sync?.pictured === step) {
        await this.#removePicture(id, step);
        continue;
      }
      // For another step, there may never be one. It can still become the current one again.
      if (!isSynced(photo.value) || !sync?.write || sync.ids[sync.current] !== step) {
        this.#pictureWaits.delete(id);
        if (isSynced(photo.value)) this.#edits?.dropLook(id);
        continue;
      }
      const rested = madeAt + REST_MS;
      const isOpen = this.#edits?.openId() === id;
      if (!wait?.tries && !isOriginal && isOpen && !isHidden() && rested > now) {
        this.#pictureWaits.set(id, { tries: 0, until: rested });
        isWaiting = true;
        continue;
      }
      const attempt = this.#attemptAfter(wait, this.#allPicturesWait);
      const operation = this.#around.begin('sync-picture', { hash: id, attempt });
      operation.step('request');
      const sent = await trySendPicture(this.#sendFor(operation), id, picture.value);
      finish(operation, sent);
      if (sent.ok) {
        this.#allPicturesWait = { tries: 0, until: 0 };
        const known = await records.tryChange(id, 'photo', ({ photo }) =>
          photo?.sync
            ? {
                result: null,
                change: { photo: { ...photo, sync: { ...photo.sync, pictured: step } } },
              }
            : { result: null },
        );
        if (!known.ok) console.warn(known.error);
        await this.#removePicture(id, step);
        onPicture();
        continue;
      }
      const { code } = sent.error;
      if (REFUSED.has(code)) {
        console.warn(sent.error);
        await this.#removePicture(id, step);
        continue;
      }
      isWaiting = true;
      if (TROUBLE.has(code)) {
        console.warn(sent.error);
        this.#allPicturesWait = this.#after(this.#allPicturesWait, 2 * SECOND);
        return true;
      }
      console.warn(sent.error);
      this.#pictureWaits.set(id, this.#after(wait ?? { tries: 0, until: 0 }, 2 * SECOND));
      // Another device has gone on. Its steps come with the next look.
      if (code === 'EDITS_CONFLICT') await this.pull(id);
    }
    return isWaiting;
  }

  async #removePicture(id: string, step: string): Promise<void> {
    this.#pictureWaits.delete(id);
    const removed = await this.#around.pictures.tryRemove(id, step);
    if (!removed.ok) console.warn(removed.error);
  }

  // ---- Sending one photo

  /** Until the cloud has everything that this device has now. */
  async #trySend(id: string, operation: Operation): Promise<Result<null>> {
    const send = this.#sendFor(operation);
    for (let i = 0; i < MAX_CONFLICTS; i++) {
      // The answer to the last one got lost. Only the cloud knows whether it has it.
      if (await this.#isPending(id)) {
        operation.step('pull');
        const pulled = await this.#tryPull(id, send);
        if (!pulled.ok) return pulled;
      }
      operation.step('device');
      const prepared = await this.#tryPrepare(id);
      if (!prepared.ok) return prepared;
      if (!prepared.value) return ok(null);
      const { write } = prepared.value;
      operation.step('request');
      const sent = await trySendEdits(send, id, prepared.value);
      if (sent.ok) {
        operation.step('device');
        return this.#tryFinish(id, write, sent.value);
      }
      const { code } = sent.error;
      if (code !== 'EDITS_CONFLICT' && code !== 'EDITS_INCOMPLETE') return sent;
      operation.step('pull');
      const pulled = await this.#tryPull(id, send);
      if (!pulled.ok) return pulled;
      // The other tab writes into the record, and that starts it again.
      if (pulled.value === 'open') return sent;
    }
    return problem('EDITS_CONFLICT', 'other devices keep changing the steps');
  }

  async #isPending(id: string): Promise<boolean> {
    const read = await this.#around.records.tryChange(id, 'photo', ({ photo }) => ({
      result: Boolean(photo?.sync?.sending),
    }));
    return read.ok && read.value;
  }

  /** Writes down what is going to be sent. Null when there is nothing. */
  #tryPrepare(id: string): Promise<Result<NewEdits | null>> {
    type Prepared = { edits: NewEdits | null } | null;
    return this.#around.records
      .tryChange<Prepared>(id, 'all', (stored) => {
        const { photo } = stored;
        if (!photo || isSynced(photo)) return { result: { edits: null } };
        const { editedAt } = photo;
        const history = readHistory(stored.history, { by: this.#around.me, at: editedAt });
        if (!history) return { result: null };
        const { steps, current } = history;
        const known = photo.sync ?? NOTHING_KNOWN;
        const ids = steps.map((step) => step.id);
        const keep = countShared(known.ids, ids);
        const isKnown =
          keep === ids.length && keep === known.ids.length && current === known.current;
        const isUntouched = !known.write && ids.length === 1;
        const kept = hasNoIds(stored.history) && { history };
        const change = (sync: SyncState) => ({ photo: { ...photo, current, sync }, ...kept });
        if (isKnown || isUntouched) {
          return { result: { edits: null }, change: change({ ...known, editedAt, sending: null }) };
        }
        const write = crypto.randomUUID();
        const isThere = new Set(known.ids);
        const edits = {
          ...{ write, after: known.write, keep, ids: ids.slice(keep), current, editedAt },
          steps: steps.filter((step) => !isThere.has(step.id)),
        };
        const sending = { write, ids, current, editedAt };
        return { result: { edits }, change: change({ ...known, sending }) };
      })
      .then((prepared) => {
        if (!prepared.ok) return prepared;
        if (prepared.value) return ok(prepared.value.edits);
        return tooNew('this device');
      });
  }

  /** The cloud has it. In the meantime, there may be more steps. */
  #tryFinish(
    id: string,
    write: string,
    { revision, library, pictured }: StoredEdits,
  ): Promise<Result<null>> {
    return this.#around.records.tryChange(id, 'photo', ({ photo }) => {
      const { sync } = photo ?? {};
      if (!photo || !sync?.sending || sync.sending.write !== write) return { result: null };
      const { sending } = sync;
      const next: SyncState = { ...sync, ...sending, revision, library, pictured, sending: null };
      return { result: null, change: { photo: { ...photo, sync: next } } };
    });
  }

  // ---- Bringing

  /**
   * Before a photo is opened: resolves to the steps that it has to begin with
   * when this device has none (`isHere`). Otherwise the ones here become as new
   * as they can without a long wait. If they `mayBeOld`, call `pull` afterwards.
   * `isEdited`: the library has said that there are steps in the cloud. Then
   * nobody may begin without them.
   */
  async tryPrepare(
    id: string,
    { isHere, isEdited }: { isHere: boolean; isEdited: boolean },
  ): Promise<Result<{ cloud: CloudEdits | null; mayBeOld: boolean }>> {
    const { promise: patience, resolve } = Promise.withResolvers<null>();
    if (!isHere) {
      const asking = tryFetchEdits(this.#around.ask, id, this.#around.me);
      const stop = this.#around.clock.after(PATIENCE_MS, () => resolve(null));
      const cloud = await (isEdited ? asking : Promise.race([asking, patience]));
      stop();
      if (!cloud) return ok({ cloud: null, mayBeOld: false });
      if (cloud.ok) return ok({ cloud: cloud.value, mayBeOld: false });
      if (isEdited || isFinal(cloud.error)) return cloud;
      console.warn(cloud.error);
      return ok({ cloud: null, mayBeOld: false });
    }
    const old = ok({ cloud: null, mayBeOld: true });
    const before = await this.#versionOf(id);
    const stop = this.#around.clock.after(PATIENCE_MS, () => resolve(null));
    const cloud = await Promise.race([this.#tryFetch(id, before), patience]);
    stop();
    if (!cloud) return old;
    if (!cloud.ok) {
      if (isFinal(cloud.error)) return cloud;
      console.warn(cloud.error);
      return old;
    }
    const received = await this.#tryReceive(id, cloud.value, before);
    void this.#look();
    // When its steps cannot be read, opening it says so.
    if (!received.ok) console.warn(received.error);
    return received.ok && received.value === 'done' ? ok({ cloud: null, mayBeOld: false }) : old;
  }

  #tryFetch = (id: string, before: string, send = this.#around.send): Promise<Result<CloudEdits>> =>
    tryFetchEdits(send, id, this.#around.me, before);

  /** For a photo that nobody has open in this tab. */
  #tryReceive = (id: string, cloud: CloudEdits, before: string): Promise<Result<Received>> =>
    tryReceive(this.#around, id, cloud, before, this.#around.me);

  /** What this device knows now, before it asks the cloud. */
  async #versionOf(id: string): Promise<string> {
    const read = await this.#around.records.tryChange(id, 'photo', ({ photo }) => ({
      result: versionOf(photo?.sync),
    }));
    return read.ok ? read.value : versionOf(null);
  }

  /** The steps of other devices, for a photo that was edited here. */
  async pull(id: string): Promise<void> {
    const operation = this.#around.begin('sync-pull', { hash: id });
    operation.step('pull');
    const pulled = await this.#tryPull(id, this.#sendFor(operation));
    finish(operation, pulled);
    if (!pulled.ok) console.warn(pulled.error);
    // What was put together has to be sent.
    void this.#look();
  }

  async #tryPull(id: string, send: typeof trySend): Promise<Result<Received>> {
    let received: Result<Received> = ok('late');
    for (let i = 0; i < MAX_CONFLICTS && received.ok && received.value === 'late'; i++) {
      const before = await this.#versionOf(id);
      const cloud = await this.#tryFetch(id, before, send);
      if (!cloud.ok) return cloud;
      received = await this.#tryReceive(id, cloud.value, before);
      if (!received.ok || received.value !== 'open') continue;
      if (this.#edits?.openId() === id) {
        const { promise: patience, resolve } = Promise.withResolvers<Received>();
        const stop = this.#around.clock.after(DRAG_MS, () => resolve('open'));
        const receiving = this.#edits.receive(id, cloud.value, before);
        const result = await Promise.race([receiving, patience]);
        stop();
        received = ok(result);
        if (result === 'open') return received;
      } else {
        this.#around.channel.post({ is: 'pull', id });
        return received;
      }
    }
    return received;
  }
}
