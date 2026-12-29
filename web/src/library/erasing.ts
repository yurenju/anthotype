// Deleting photos for good, on this page. The cloud does it in small steps, see
// worker/src/library/erase.ts, and someone has to ask for each of them.
//
// - It begins with exactly the photos that someone has seen when they said yes.
//   Emptying the trash does not touch what came into it after that.
// - Once it has begun, it does not matter which page goes on. When this one is
//   closed, the next one that opens the library asks for the rest.
import {
  type ErasedPhotos,
  type ErasingPhotos,
  MAX_PHOTOS_PER_UPDATE,
} from '../../../shared/library.ts';
import { ok, type Result } from '../../../shared/result.ts';
import { json, type tryApi, type trySend, withOperation } from '../cloud/api.ts';
import type { Begin } from '../diagnostics/operation.ts';
import type { Clock } from '../page.ts';
import { NO_WAIT, type Wait, waitAfter } from '../sync/waits.ts';

/** Another request may have stopped in the middle. After a few of these, it can be taken over. */
const TURN_MS = 60_000;
/** Opening the library asks once. Quicker than that, it leaves no record. */
const SLOW_MS = 5000;

export interface ErasingSurroundings {
  /** For someone who waits for it, so it may ask for the login. */
  tryApi: typeof tryApi;
  /** Without asking for the login, and never without an end. */
  send: typeof trySend;
  /** Until the cloud has heard that these are in the trash, but not forever. */
  whenSent: (ids: readonly string[]) => Promise<void>;
  /** These never come back. */
  onBegun: (ids: readonly string[]) => Promise<void>;
  begin: Begin;
  clock: Clock;
}

export interface Erased {
  erased: number;
  /** The cloud does not have these in its trash, so they stay what they are. */
  refused: number;
}

export class Erasing {
  readonly #around: ErasingSurroundings;
  #isRunning = false;
  /** More has begun while it was running, and its last answer may be older than that. */
  #hasMore = false;
  #wait: Wait = NO_WAIT;
  #cancelTimer: () => void = () => {};

  constructor(around: ErasingSurroundings) {
    this.#around = around;
  }

  /** Resolves when nobody can bring them back anymore. Their files go after that. */
  async tryErase(ids: readonly string[]): Promise<Result<Erased>> {
    const { tryApi, whenSent, onBegun, begin } = this.#around;
    await whenSent(ids);
    const operation = begin('erase', { photos: ids.length });
    operation.step('request');
    const begun: string[] = [];
    let problem: Result<never> | null = null;
    for (let start = 0; start < ids.length && !problem; start += MAX_PHOTOS_PER_UPDATE) {
      const photos = ids.slice(start, start + MAX_PHOTOS_PER_UPDATE);
      const answer = await tryApi<ErasingPhotos>(
        '/api/trash/erase',
        withOperation(operation.id, json({ photos })),
      );
      if (!answer.ok) {
        problem = answer;
        continue;
      }
      operation.touch();
      const refused = new Set(answer.value.refused);
      begun.push(...photos.filter((id) => !refused.has(id)));
    }
    if (problem) operation.fail(problem.error, { photos: begun.length });
    else operation.end('done', { photos: begun.length });
    if (begun.length > 0) {
      await onBegun(begun);
      void this.#run(true);
    }
    return problem ?? ok({ erased: begun.length, refused: ids.length - begun.length });
  }

  /** Whether something is left from another time. Call it when someone opens the library. */
  goOn = (): Promise<void> => this.#run(false);

  async #run(isExpected: boolean): Promise<void> {
    if (this.#isRunning) {
      this.#hasMore ||= isExpected;
      return;
    }
    this.#isRunning = true;
    this.#hasMore = false;
    this.#cancelTimer();
    const { send, begin, clock } = this.#around;
    const operation = begin('erase-files', {
      attempt: this.#wait.tries + 1,
      ...(!isExpected && { slowMs: SLOW_MS }),
    });
    operation.step('request');
    let photos = 0;
    let next: number | null = null;
    for (;;) {
      const path = '/api/trash/erase/continue';
      const answer = await send<ErasedPhotos>(
        path,
        withOperation(operation.id, { method: 'POST' }),
      );
      if (!answer.ok) {
        const { code } = answer.error;
        console.warn(answer.error);
        operation.fail(answer.error, { photos });
        this.#wait = waitAfter(this.#wait, clock.now(), code);
        // Otherwise the next visit goes on.
        if (code !== 'LOGIN_REQUIRED') next = this.#wait.until;
        break;
      }
      operation.touch();
      this.#wait = NO_WAIT;
      photos += answer.value.erased;
      if (answer.value.left > 0 && answer.value.erased > 0) continue;
      operation.end('done', { photos });
      // Someone else has the last ones, or has left them behind.
      if (answer.value.left > 0) next = clock.now() + TURN_MS;
      break;
    }
    this.#isRunning = false;
    if (this.#hasMore && next === null) return this.#run(true);
    if (next !== null) {
      this.#cancelTimer = clock.after(next - clock.now(), () => void this.#run(false));
    }
  }
}
