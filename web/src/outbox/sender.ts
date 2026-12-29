// Sends what waits in the outbox to the cloud. Like the sync of steps, see
// sync/syncer.ts: one tab sends, nobody is asked for the passkey because of it,
// and after a failure it waits longer and longer.
import type { ErrorCode } from '../../../shared/errors.ts';
import { MAX_PHOTOS_PER_UPDATE, type UpdatedPhotos } from '../../../shared/library.ts';
import { json, type trySend, withOperation } from '../cloud/api.ts';
import { type Begin, finish } from '../diagnostics/operation.ts';
import type { Library } from '../library/library.ts';
import type { Clock } from '../page.ts';
import type { Outbox } from './outbox.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Someone who goes through their photos marks one after the other. */
const DELAY_MS = 1 * SECOND;
/** The free plan of Cloudflare may be used up until the next day. */
const LONGEST_WAIT = 30 * MINUTE;
/** Quicker than that, it leaves no record. */
const SLOW_MS = 5 * SECOND;

const longestAfter = (code: ErrorCode) => (code === 'OFFLINE' ? MINUTE : LONGEST_WAIT);

export interface SenderSurroundings {
  outbox: Pick<Outbox, 'nextParts' | 'taken' | 'subscribe'>;
  library: Pick<Library, 'refreshAgain'>;
  /** Without asking for the login, and never without an end. */
  send: typeof trySend;
  begin: Begin;
  /** See `SyncSurroundings`. */
  lead: (work: () => void, onLost: () => void) => () => void;
  onReturn: (work: () => void) => void;
  onHide: (work: () => void) => void;
  clock: Clock;
}

export class OutboxSender {
  readonly #around: SenderSurroundings;
  #isLeader = false;
  #isSending = false;
  /** Failures in a row. */
  #failures = 0;
  #waitsUntil = 0;
  #cancelTimer: (() => void) | null = null;

  constructor(around: SenderSurroundings) {
    this.#around = around;
  }

  /** Call it once. */
  start(): void {
    const { outbox, onReturn, onHide } = this.#around;
    const lead = this.#around.lead(
      () => {
        this.#isLeader = true;
        this.#wake();
      },
      () => (this.#isLeader = false),
    );
    outbox.subscribe(() => this.#plan());
    onHide(() => void this.#send());
    onReturn(() => (this.#isLeader ? this.#wake() : lead()));
    lead();
  }

  /** What did not work is worth another try. */
  #wake(): void {
    this.#failures = 0;
    this.#waitsUntil = 0;
    void this.#send();
  }

  #plan(): void {
    const { outbox, clock } = this.#around;
    if (this.#cancelTimer || this.#isSending || !this.#isLeader) return;
    if (outbox.nextParts(1).length === 0) return;
    const wait = Math.max(DELAY_MS, this.#waitsUntil - clock.now());
    this.#cancelTimer = clock.after(wait, () => void this.#send());
  }

  async #send(): Promise<void> {
    if (this.#isSending || !this.#isLeader) return;
    this.#isSending = true;
    this.#cancelTimer?.();
    this.#cancelTimer = null;
    let hasSent = false;
    while (this.#isLeader && this.#waitsUntil <= this.#around.clock.now()) {
      const isDone = !(await this.#trySendSome());
      if (isDone) break;
      hasSent = true;
    }
    this.#isSending = false;
    // So that the list has it, and the other values can leave this device.
    if (hasSent) void this.#around.library.refreshAgain();
    this.#plan();
  }

  /** Returns false when there was nothing left, or when it did not work. */
  async #trySendSome(): Promise<boolean> {
    const { outbox, begin, clock } = this.#around;
    const parts = outbox.nextParts(MAX_PHOTOS_PER_UPDATE);
    if (parts.length === 0) return false;
    const operation = begin('photo-update', {
      ...{ photos: parts.length, attempt: this.#failures + 1, slowMs: SLOW_MS },
    });
    operation.step('request');
    const request = { ...json({ photos: parts.map(({ update }) => update) }), method: 'PATCH' };
    const updated = await this.#around.send<UpdatedPhotos>(
      '/api/photos',
      withOperation(operation.id, request),
    );
    finish(operation, updated);
    if (!updated.ok) {
      const wait = 2 * SECOND * 2 ** this.#failures++;
      const { code } = updated.error;
      this.#waitsUntil = clock.now() + Math.min(wait, longestAfter(code));
      return false;
    }
    this.#failures = 0;
    const { library, change, unknown } = updated.value;
    outbox.taken(parts, { library, change }, unknown);
    return true;
  }
}
