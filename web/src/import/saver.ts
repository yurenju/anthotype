// Asks a worker to copy files to this device.
import { AppError, toAppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { workerError } from '../program.ts';
import type { SaveReply, SaveRequest } from './save.worker.ts';

/** The part of a `Worker` that this needs. */
export type SaveWorker = Pick<
  Worker,
  'addEventListener' | 'onmessage' | 'postMessage' | 'terminate'
>;

/** One worker for many files, until it breaks. */
export class Saver {
  readonly #worker: SaveWorker;
  /** From the start, because the worker may fail before anyone asks for a file. */
  readonly #broken: Promise<never>;
  isBroken = false;

  constructor(worker: SaveWorker) {
    this.#worker = worker;
    this.#broken = new Promise((_, reject) => {
      worker.addEventListener('error', (event) => {
        this.isBroken = true;
        reject(workerError(event, 'copy'));
      });
    });
    // It counts when a file is saved.
    this.#broken.catch(() => {});
  }

  /** Resolves to the hash when the file is on the disk. */
  async trySave(request: SaveRequest, onBytes: (bytes: number) => void): Promise<Result<string>> {
    const worker = this.#worker;
    const saved = new Promise<string>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<SaveReply>) => {
        if ('bytes' in data) onBytes(data.bytes);
        else if ('hash' in data) resolve(data.hash);
        else reject(new AppError(data.error));
      };
      worker.postMessage(request);
    });
    try {
      return ok(await Promise.race([saved, this.#broken]));
    } catch (thrown) {
      const error = toAppError(thrown, 'copy');
      // It would not load its other half again.
      if (error.code === 'PROGRAM_NOT_LOADED') this.isBroken = true;
      return failed(error);
    }
  }

  close = () => this.#worker.terminate();
}
