// Something that takes a while and may get stuck. Its records show where, also
// when it never ends.
import {
  type Amounts,
  type DiagnosticEvent,
  newShortId,
  type PhotoCode,
  type ShortId,
  shorten,
  type Work,
  type WorkStep,
} from '../../../shared/diagnostics.ts';
import type { AppError } from '../../../shared/errors.ts';
import type { Result } from '../../../shared/result.ts';
import type { Clock } from '../page.ts';

/** Without anything new for that long, it counts as stuck. */
export const STUCK_MS = 30_000;
/** Bytes in a millisecond. Nobody hears how far a file is that is being sent. */
const SLOWEST = 50;
/** After these, only every second, fourth, eighth… try in a row is recorded. */
const MANY_TRIES = 4;
/**
 * Without a network, there is a try every minute, for days. They would push out
 * the records of what has happened before.
 */
const isWorthIt = (attempt = 1): boolean =>
  attempt <= MANY_TRIES || Number.isInteger(Math.log2(attempt));

export interface Operation {
  /** For its requests, so that the records of the Worker can be found. */
  readonly id: ShortId;
  /** The hash of the original, when it was not known from the start. */
  name(hash: string): void;
  /** What it does from now on. Also shows that it is not stuck. */
  step(step: WorkStep): void;
  /**
   * It goes on. May be called as often as something arrives. `bytes`: that much
   * is sent now, and the next news comes at the end of it.
   */
  touch(bytes?: number): void;
  /** Only the first call counts. */
  end(result: 'done' | 'cancelled', amounts?: Amounts): void;
  fail(error: AppError, amounts?: Amounts): void;
}
interface Details extends Pick<Amounts, 'files' | 'photos' | 'bytes'> {
  /** The hash of the original. */
  hash?: string;
  /** In a row, from 1. */
  attempt?: number;
  /** Quicker than that, it leaves no record, unless it fails. For what happens very often. */
  slowMs?: number;
}
export const finish = (operation: Operation, result: Result<unknown>): void =>
  result.ok ? operation.end('done') : operation.fail(result.error);

export type Begin = (work: Work, details?: Details) => Operation;

export function createBegin(record: (event: DiagnosticEvent) => void, clock: Clock): Begin {
  return (work, { hash, attempt, slowMs = 0, ...amounts } = {}) => {
    const id = newShortId();
    const describe = (hash?: string) => {
      const photo = hash && shorten<PhotoCode>(hash);
      return { work, operation: id, ...(photo && { photo }) };
    };
    let common = describe(hash);
    const tries = attempt === undefined ? {} : { attempt };
    const startedAt = clock.now();
    let step: WorkStep = 'begin';
    let stepAt = startedAt;
    /** When something has happened the last time. */
    let movedAt = startedAt;
    let slowest: { step: WorkStep; ms: number } = { step, ms: 0 };
    let patience = STUCK_MS;
    let isStuck = false;
    let isOver = false;
    let stop: () => void = () => {};
    /** Until it says something new. */
    let isQuiet = !isWorthIt(attempt);

    /** Looks at the time only then, because `touch` is called for every piece of a file. */
    const watch = () => {
      stop = clock.after(movedAt + patience - clock.now(), () => {
        const ms = clock.now() - movedAt;
        if (ms < patience) return watch();
        isStuck = true;
        isQuiet = false;
        record({ is: 'stuck', ...common, step, ms });
      });
    };
    const touch = (bytes = 0) => {
      if (isOver) return;
      const ms = clock.now() - movedAt;
      movedAt = clock.now();
      patience = Math.max(STUCK_MS, Math.ceil(bytes / SLOWEST));
      if (!isStuck) return;
      isStuck = false;
      record({ is: 'moved', ...common, step, ms });
      watch();
    };
    const leaveStep = () => {
      touch();
      const ms = clock.now() - stepAt;
      if (ms >= slowest.ms) slowest = { step, ms };
    };
    const finish = (
      result: 'done' | 'cancelled' | 'failed',
      amounts?: Amounts,
      error?: AppError,
    ) => {
      if (isOver) return;
      leaveStep();
      stop();
      isOver = true;
      if (isQuiet && result !== 'done') return;
      if (result !== 'failed' && clock.now() - startedAt < slowMs) return;
      record({
        ...{ is: 'end', ...common, ...tries, result },
        ...(error && { code: error.code, step }),
        ...{ ms: clock.now() - startedAt, slowest: slowest.step, slowestMs: slowest.ms },
        ...amounts,
      });
    };

    if (!isQuiet && !slowMs) record({ is: 'start', ...common, ...tries, ...amounts });
    watch();
    return {
      id,
      name: (hash) => {
        common = describe(hash);
      },
      step: (next) => {
        if (isOver) return;
        leaveStep();
        step = next;
        stepAt = clock.now();
      },
      touch,
      end: finish,
      fail: (error, amounts) => finish('failed', amounts, error),
    };
  };
}
