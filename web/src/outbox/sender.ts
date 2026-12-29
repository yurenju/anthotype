// Sends what waits in the outbox to the cloud. Like the sync of steps, see
// sync/syncer.ts: one tab sends, nobody is asked for the passkey because of it,
// and after a failure it waits longer and longer.
import type { Work } from '../../../shared/diagnostics.ts';
import {
  MAX_PHOTOS_PER_UPDATE,
  type PhotoFields,
  type PhotoUpdate,
  type UpdatedPhotos,
  type UpdatePhotos,
} from '../../../shared/library.ts';
import { json, type trySend, withOperation } from '../cloud/api.ts';
import { type Begin, finish } from '../diagnostics/operation.ts';
import type { Library } from '../library/library.ts';
import type { Clock } from '../page.ts';
import { NO_WAIT, waitAfter } from '../sync/waits.ts';
import type { Outbox, Part } from './outbox.ts';

const SECOND = 1000;
/** Someone who goes through their photos marks one after the other. */
const DELAY_MS = 1 * SECOND;
/** Quicker than that, it leaves no record. */
const SLOW_MS = 5 * SECOND;

interface Answer {
  library: string;
  change: number;
}
/** Where it goes, with PATCH. */
export interface Target<F, A extends Answer> {
  operation: Work;
  path: string;
  /** For `nextParts`. */
  limit: number;
  bodyOf: (parts: readonly Part<F>[]) => object;
  /** What the cloud does not have, or not anymore. */
  readUnknown: (answer: A) => (id: string, field: keyof F) => boolean;
}

export const TO_PHOTOS: Target<PhotoFields, UpdatedPhotos> = {
  ...{ operation: 'photo-update', path: '/api/photos', limit: MAX_PHOTOS_PER_UPDATE },
  bodyOf: (parts): UpdatePhotos => ({
    photos: parts.map(({ id, fields }): PhotoUpdate => ({ id, ...fields })),
  }),
  readUnknown: ({ unknown }) => {
    const ids = new Set(unknown);
    return (id) => ids.has(id);
  },
};

export interface SenderSurroundings<F extends object, A extends Answer> {
  outbox: Pick<Outbox<F>, 'nextParts' | 'taken' | 'subscribe'>;
  target: Target<F, A>;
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

export class OutboxSender<F extends object, A extends Answer> {
  readonly #around: SenderSurroundings<F, A>;
  #isLeader = false;
  #isSending = false;
  #wait = NO_WAIT;
  #cancelTimer: (() => void) | null = null;

  constructor(around: SenderSurroundings<F, A>) {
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
    this.#wait = NO_WAIT;
    void this.#send();
  }

  #plan(): void {
    const { outbox, clock } = this.#around;
    if (this.#cancelTimer || this.#isSending || !this.#isLeader) return;
    if (outbox.nextParts(1).length === 0) return;
    const wait = Math.max(DELAY_MS, this.#wait.until - clock.now());
    this.#cancelTimer = clock.after(wait, () => void this.#send());
  }

  async #send(): Promise<void> {
    if (this.#isSending || !this.#isLeader) return;
    this.#isSending = true;
    this.#cancelTimer?.();
    this.#cancelTimer = null;
    let hasSent = false;
    while (this.#isLeader && this.#wait.until <= this.#around.clock.now()) {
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
    const { outbox, begin, clock, target } = this.#around;
    const parts = outbox.nextParts(target.limit);
    if (parts.length === 0) return false;
    const operation = begin(target.operation, {
      ...{ photos: parts.length, attempt: this.#wait.tries + 1, slowMs: SLOW_MS },
    });
    operation.step('request');
    const request = { ...json(target.bodyOf(parts)), method: 'PATCH' };
    const updated = await this.#around.send<A>(target.path, withOperation(operation.id, request));
    finish(operation, updated);
    if (!updated.ok) {
      this.#wait = waitAfter(this.#wait, clock.now(), updated.error.code);
      return false;
    }
    this.#wait = NO_WAIT;
    const { library, change } = updated.value;
    const isUnknown = target.readUnknown(updated.value);
    outbox.taken(parts, { library, change, time: clock.now() }, isUnknown);
    return true;
  }
}
