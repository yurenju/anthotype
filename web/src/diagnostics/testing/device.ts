// A device and the log of its Worker, for tests of the diagnostic records.
// Everything is in memory.
import type { Commit, DiagnosticBatch, DiagnosticRecord } from '../../../../shared/diagnostics.ts';
import { AppError, type ErrorCode } from '../../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../../shared/result.ts';
import { FakeClock } from '../../testing/clock.ts';
import { type RecordKey, Recorder, type Whose } from '../recorder.ts';

const problem = (code: ErrorCode) =>
  failed(new AppError({ code, stage: 'test', message: 'IMG_0001.JPG' }));
const compare = ([a, x]: RecordKey, [b, y]: RecordKey) => a - b || (x < y ? -1 : 1);

export class DiagnosedDevice {
  readonly clock = new FakeClock(Date.UTC(2026, 11, 28));
  whose: Whose = 'owner';
  /** Null when there is no trace of them. */
  stored: DiagnosticRecord[] | null = null;
  canStore = true;
  /** What sending ends with. */
  problem: ErrorCode | null = null;
  /** The batch arrives, but nobody hears of it. */
  losesAnswers = false;
  isBusyElsewhere = false;
  /** The batch is there, but its answer takes until then. */
  beforeAnswer: Promise<void> | null = null;
  readonly batches: DiagnosticBatch[] = [];
  tries = 0;
  change: () => void = () => {};
  hide: () => void = () => {};

  open(): Recorder {
    const answer = async <T>(work: () => T): Promise<Result<T>> =>
      this.canStore ? ok(work()) : problem('DEVICE_STORAGE_FAILED');
    const recorder = new Recorder({
      store: {
        tryAdd: (records) =>
          answer(() => {
            const all = [...(this.stored ?? []), ...structuredClone(records)];
            this.stored = all.toSorted((a, b) => compare([a.at, a.id], [b.at, b.id]));
            return null;
          }),
        tryRead: (limit) => answer(() => (this.stored ?? []).slice(0, limit)),
        tryListKeys: () =>
          answer(() => (this.stored ?? []).map(({ at, id }): RecordKey => [at, id])),
        tryRemove: (keys) =>
          answer(() => {
            const ids = new Set(keys.map(([, id]) => id));
            this.stored = (this.stored ?? []).filter(({ id }) => !ids.has(id));
            return null;
          }),
        tryClear: () =>
          answer(() => {
            this.stored = null;
            return null;
          }),
      },
      whose: () => this.whose,
      onChange: (work) => (this.change = work),
      onHide: (work) => (this.hide = work),
      send: async (batch) => {
        this.tries++;
        if (this.problem) return problem(this.problem);
        this.batches.push(structuredClone(batch));
        await this.beforeAnswer;
        return this.losesAnswers ? problem('OFFLINE') : ok({});
      },
      whenAlone: async (work) => {
        if (this.isBusyElsewhere) return false;
        await work();
        return true;
      },
      clock: this.clock,
      me: { device: '1234abcd-0000-4000-8000-000000000000', kind: 'phone' },
      commit: 'abc1234' as Commit,
    });
    recorder.start();
    return recorder;
  }

  async wait(ms: number): Promise<void> {
    const until = this.clock.now() + ms;
    do await settle();
    while (this.clock.advance(until));
    this.clock.goTo(until);
  }
  /** How many records the log has, each once. */
  get logged(): number {
    return new Set(this.batches.flatMap(({ records }) => records.map(({ id }) => id))).size;
  }
}
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
}
