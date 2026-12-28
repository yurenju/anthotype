// Something that takes a while and may get stuck. Its records show where, also
// when it never ends.
import {
  type DiagnosticEvent,
  newShortId,
  type PhotoCode,
  type ShortId,
  shorten,
  type Work,
  type WorkStep,
} from '../../../shared/diagnostics.ts';
import type { AppError } from '../../../shared/errors.ts';
import type { Clock } from '../page.ts';

/** Without anything new for that long, it counts as stuck. */
export const STUCK_MS = 30_000;

export interface Operation {
  /** For its requests, so that the records of the Worker can be found. */
  readonly id: ShortId;
  /** What it does from now on. Also shows that it is not stuck. */
  step(step: WorkStep): void;
  /** Only the first call counts. */
  end(result: 'done' | 'cancelled'): void;
  fail(error: AppError): void;
}
interface Details {
  /** The hash of the original. */
  hash?: string;
  attempt?: number;
}
export type Begin = (work: Work, details?: Details) => Operation;

export function createBegin(record: (event: DiagnosticEvent) => void, clock: Clock): Begin {
  return (work, { hash, attempt } = {}) => {
    const id = newShortId();
    const photo = hash && shorten<PhotoCode>(hash);
    const common = { work, operation: id, ...(photo && { photo }) };
    const tries = attempt === undefined ? {} : { attempt };
    const startedAt = clock.now();
    let step: WorkStep = 'begin';
    let stepAt = startedAt;
    let slowest: { step: WorkStep; ms: number } = { step, ms: 0 };
    let isStuck = false;
    let isOver = false;
    let stop: () => void = () => {};

    const watch = () => {
      stop = clock.after(STUCK_MS, () => {
        isStuck = true;
        record({ is: 'stuck', ...common, step, ms: clock.now() - stepAt });
      });
    };
    /** Something has happened. */
    const leaveStep = () => {
      stop();
      const ms = clock.now() - stepAt;
      if (ms >= slowest.ms) slowest = { step, ms };
      if (isStuck) record({ is: 'moved', ...common, step, ms });
      isStuck = false;
    };
    const finish = (result: 'done' | 'cancelled' | 'failed', error?: AppError) => {
      if (isOver) return;
      leaveStep();
      isOver = true;
      record({
        ...{ is: 'end', ...common, ...tries, result },
        ...(error && { code: error.code, step }),
        ...{ ms: clock.now() - startedAt, slowest: slowest.step, slowestMs: slowest.ms },
      });
    };

    record({ is: 'start', ...common, ...tries });
    watch();
    return {
      id,
      step: (next) => {
        if (isOver) return;
        leaveStep();
        step = next;
        stepAt = clock.now();
        watch();
      },
      end: finish,
      fail: (error) => finish('failed', error),
    };
  };
}
