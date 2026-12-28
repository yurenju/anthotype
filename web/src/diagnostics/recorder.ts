// Keeps diagnostic records until they are in the log of the owner's Worker,
// see docs/agents/diagnostics.md for what they are good for.
//
// - Only what someone does who is logged in leaves this page. Others may use
//   the edit page as well, and their records are only in memory, for them to
//   copy.
// - Nothing waits for a record, and nobody is told when something here fails.
// - They are on the device first, so nothing gets lost without a network, with
//   an expired login, or when the page is closed.
// - When an answer gets lost, they are sent again. `pnpm diagnostics` shows
//   each `id` once.
import {
  type Commit,
  type DiagnosticBatch,
  type DiagnosticEvent,
  type DiagnosticRecord,
  MAX_RECORDS,
  newShortId,
  type ShortId,
  shorten,
} from '../../../shared/diagnostics.ts';
import type { Result } from '../../../shared/result.ts';
import type { Author } from '../author.ts';
import { maySeePhotos } from '../cloud/api.ts';
import type { Clock } from '../page.ts';

const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;
/** Several records at a time. Every request counts for the daily limit. */
const GATHER_MS = 10 * SECOND;
/** For another tab that is sending. */
const MAX_WAITS = 12;
const LONGEST_WAIT = 30 * 60 * SECOND;
const MAX_AGE = 7 * DAY;
/** Of at most a few hundred bytes each. */
export const MAX_KEPT = 5000;
/** How often it looks for old ones, in records. */
const TIDY_EVERY = 100;
/** For someone who copies them. */
const MAX_RECENT = 200;

export type Whose = 'owner' | 'stranger' | 'unknown';
/** `isListKept`: the device has the list of the library since the last login. */
export function whoseRecords(
  state: Parameters<typeof maySeePhotos>[0],
  isListKept: boolean,
  hasLibrary: boolean,
  /** The page asks the server who it is. Otherwise, there is nothing to wait for. */
  willAsk: boolean,
): Whose {
  if (!hasLibrary) return 'stranger';
  if (maySeePhotos(state, isListKept)) return 'owner';
  return state === null && willAsk ? 'unknown' : 'stranger';
}

export type RecordKey = [at: number, id: string];
/** The records on this device, of all tabs. */
export interface RecordStore {
  tryAdd(records: readonly DiagnosticRecord[]): Promise<Result<null>>;
  /** The oldest ones first. */
  tryRead(limit: number): Promise<Result<DiagnosticRecord[]>>;
  tryListKeys(): Promise<Result<RecordKey[]>>;
  tryRemove(keys: readonly RecordKey[]): Promise<Result<null>>;
  /** Leaves no trace. */
  tryClear(): Promise<Result<null>>;
}

export interface RecorderSurroundings {
  store: RecordStore;
  whose: () => Whose;
  /** `whose` may have changed, or the network or the login is back. */
  onChange: (work: () => void) => void;
  onHide: (work: () => void) => void;
  /** Without asking for the login, and never without an end. */
  send: (batch: DiagnosticBatch) => Promise<Result<unknown>>;
  /** False when another tab is sending them. */
  whenAlone: (work: () => Promise<void>) => Promise<boolean>;
  clock: Clock;
  me: Author;
  commit: Commit;
}

const keyOf = ({ at, id }: DiagnosticRecord): RecordKey => [at, id];

/** The oldest ones, sorted by time. */
export function findTooOld(keys: readonly RecordKey[], now: number): readonly RecordKey[] {
  const old = keys.findIndex(([at]) => at > now - MAX_AGE);
  return keys.slice(0, Math.max(old < 0 ? keys.length : old, keys.length - MAX_KEPT));
}

export class Recorder {
  readonly #around: RecorderSurroundings;
  readonly #page = newShortId();
  readonly #device: ShortId;
  #count = 0;
  #recent: DiagnosticRecord[] = [];
  /** Not on the device yet, because it is busy or nobody knows whose they are. */
  #unwritten: DiagnosticRecord[] = [];
  #was: Whose = 'unknown';
  /** One use of the store after the other, so that nothing comes back after a logout. */
  #queue: Promise<void> = Promise.resolve();
  #untilTidy = 0;
  #isStarted = false;
  #isSending = false;
  #failures = 0;
  /** How often in a row another tab was sending. */
  #waits = 0;
  #cancelTimer: (() => void) | null = null;

  constructor(around: RecorderSurroundings) {
    this.#around = around;
    this.#device = shorten<ShortId>(around.me.device) ?? newShortId();
  }

  /** Until then, everything stays in memory. */
  start(): void {
    if (this.#isStarted) return;
    this.#isStarted = true;
    this.#around.onChange(() => void this.look());
    this.#around.onHide(() => void this.#write().then(this.#send));
    void this.look();
  }

  /**
   * For someone who copies them: what this page has done, and what of this
   * device has not been sent yet. The last one comes last.
   */
  async collect(): Promise<DiagnosticRecord[]> {
    const { store, whose } = this.#around;
    const stored = whose() === 'owner' ? await store.tryRead(MAX_KEPT) : null;
    const all = [...(stored?.ok ? stored.value : []), ...this.#recent];
    const byId = new Map(all.map((record) => [record.id, record]));
    return [...byId.values()].toSorted((a, b) => a.at - b.at).slice(-MAX_RECENT);
  }

  record = (event: DiagnosticEvent): void => {
    const { clock, commit } = this.#around;
    const id = `${this.#page}-${++this.#count}`;
    const record: DiagnosticRecord = { ...event, id, at: clock.now(), commit };
    this.#recent = [...this.#recent, record].slice(-MAX_RECENT);
    this.#unwritten = [...this.#unwritten, record].slice(-MAX_RECENT);
    void this.#write();
  };

  /** Someone may have logged in or out. After a logout, it resolves when nothing is left. */
  look = async (): Promise<void> => {
    const whose = this.#around.whose();
    const was = this.#was;
    this.#was = whose;
    if (whose === 'stranger') {
      this.#stopTimer();
      this.#unwritten = [];
      if (was === 'stranger') return;
      // Whoever comes next must not be able to copy them either.
      if (was === 'owner') this.#recent = [];
      await this.#use(() => ignore(this.#around.store.tryClear()));
    } else if (whose === 'owner') {
      this.#failures = 0;
      await this.#write();
      await this.#send();
    }
  };

  #use(work: () => Promise<void>): Promise<void> {
    this.#queue = this.#queue.then(work).catch(() => {});
    return this.#queue;
  }

  #write(): Promise<void> {
    if (!this.#isStarted) return Promise.resolve();
    return this.#use(async () => {
      const { store, whose, clock } = this.#around;
      const isOwner = whose() === 'owner';
      if (whose() === 'stranger') this.#unwritten = [];
      if (!isOwner || this.#unwritten.length === 0) return;
      const records = this.#unwritten;
      this.#unwritten = [];
      // Without room for them, there is nothing to be done.
      const added = await store.tryAdd(records);
      this.#untilTidy -= records.length;
      if (this.#untilTidy <= 0) {
        this.#untilTidy = TIDY_EVERY;
        const keys = await store.tryListKeys();
        const old = keys.ok ? findTooOld(keys.value, clock.now()) : [];
        if (old.length > 0) await ignore(store.tryRemove(old));
      }
      if (added.ok) this.#plan(GATHER_MS);
    });
  }

  #stopTimer(): void {
    this.#cancelTimer?.();
    this.#cancelTimer = null;
  }

  #plan(ms: number): void {
    // The next one comes along with the first.
    if (this.#cancelTimer) return;
    this.#cancelTimer = this.#around.clock.after(ms, () => {
      this.#cancelTimer = null;
      void this.#send();
    });
  }

  #send = async (): Promise<void> => {
    if (this.#isSending || this.#around.whose() !== 'owner') return;
    this.#isSending = true;
    this.#stopTimer();
    try {
      const isAlone = await this.#around.whenAlone(() => this.#sendAll());
      this.#waits = isAlone ? 0 : this.#waits + 1;
      // The browser may have frozen that tab. At worst, some are sent twice.
      if (this.#waits > MAX_WAITS) await this.#sendAll();
      else if (!isAlone) this.#plan(GATHER_MS);
    } finally {
      this.#isSending = false;
    }
  };

  async #sendAll(): Promise<void> {
    const { store, whose, send, clock, me } = this.#around;
    while (whose() === 'owner') {
      const read = await store.tryRead(MAX_RECORDS);
      if (!read.ok || read.value.length === 0) return;
      const records = read.value;
      const sent = await send({ device: this.#device, on: me.kind, sentAt: clock.now(), records });
      // Another try would not help either.
      const isRefused =
        !sent.ok && ['REQUEST_INVALID', 'REQUEST_TOO_LARGE'].includes(sent.error.code);
      if (!sent.ok && !isRefused) {
        this.#stopTimer();
        this.#plan(Math.min(LONGEST_WAIT, GATHER_MS * 2 ** ++this.#failures));
        return;
      }
      this.#failures = 0;
      let isRemoved = false;
      await this.#use(async () => {
        // After a logout, this would leave an empty database.
        if (whose() !== 'owner') return;
        isRemoved = (await store.tryRemove(records.map(keyOf))).ok;
      });
      // Otherwise it would send the same ones forever.
      if (!isRemoved) return;
    }
  }
}

/** For what may fail without anyone having to know. */
async function ignore(work: Promise<Result<unknown>>): Promise<void> {
  await work;
}
