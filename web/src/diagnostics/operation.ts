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

export interface Operation {
  /** For its requests, so that the records of the Worker can be found. */
  readonly id: ShortId;
  /** The hash of the original, when it was not known from the start. */
  name(hash: string): void;
  /** What it does from now on. Also shows that it is not stuck. */
  step(step: WorkStep): void;
  /** It goes on. May be called as often as something arrives. */
  touch(): void;
  /** Only the first call counts. */
  end(result: 'done' | 'cancelled', amounts?: Amounts): void;
  fail(error: AppError, amounts?: Amounts): void;
}
interface Details extends Pick<Amounts, 'files' | 'photos' | 'bytes'> {
  /** The hash of the original. */
  hash?: string;
  attempt?: number;
}
export const finish = (operation: Operation, result: Result<unknown>): void =>
  result.ok ? operation.end('done') : operation.fail(result.error);

export type Begin = (work: Work, details?: Details) => Operation;

export function createBegin(record: (event: DiagnosticEvent) => void, clock: Clock): Begin {
  return (work, { hash, attempt, ...amounts } = {}) => {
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
    let isStuck = false;
    let isOver = false;
    let stop: () => void = () => {};

    /** Looks at the time only then, because `touch` is called for every piece of a file. */
    const watch = () => {
      stop = clock.after(movedAt + STUCK_MS - clock.now(), () => {
        const ms = clock.now() - movedAt;
        if (ms < STUCK_MS) return watch();
        isStuck = true;
        record({ is: 'stuck', ...common, step, ms });
      });
    };
    const touch = () => {
      if (isOver) return;
      const ms = clock.now() - movedAt;
      movedAt = clock.now();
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
      record({
        ...{ is: 'end', ...common, ...tries, result },
        ...(error && { code: error.code, step }),
        ...{ ms: clock.now() - startedAt, slowest: slowest.step, slowestMs: slowest.ms },
        ...amounts,
      });
    };

    record({ is: 'start', ...common, ...tries, ...amounts });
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
