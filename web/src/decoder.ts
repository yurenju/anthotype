import type { Reply } from './decoder.worker.ts';
import { AppError, toAppError } from './errors.ts';
import { failed, ok, type Result } from './result.ts';

/** The fields of `RawInfo` in crates/frame/src/raw.rs that the page shows. */
export interface RawInfo {
  make: string;
  model: string;
  /** Of the sensor, with borders that are not shown. */
  width: number;
  height: number;
  /** The part to show, before `orientation` turns it. */
  crop: { width: number; height: number };
  /** EXIF, 1 to 8. */
  orientation: number;
  asShot: { source: string; neutral: number[]; whiteXy: number[] };
  /** Stops the engine adds to the exposure. */
  baselineExposure: number;
  warnings: string[];
}

export interface Raw {
  info: RawInfo;
  /** All of `RawInfo`, in the form the engine reads. */
  infoJson: string;
  samples: Uint16Array<ArrayBuffer>;
}

/**
 * Decodes in a worker, so the page stays responsive. Every file gets a new
 * worker: that returns the decoder's memory, and a crash cannot affect the
 * next file.
 */
export async function tryDecodeRaw(file: Blob): Promise<Result<Raw>> {
  const worker = new Worker(new URL('./decoder.worker.ts', import.meta.url), { type: 'module' });
  try {
    const reply = await new Promise<Reply>((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = ({ message }) =>
        reject(
          new AppError({
            code: 'INTERNAL',
            stage: 'decode',
            message: message || 'the decoder did not start',
          }),
        );
      worker.postMessage(file);
    });
    if ('error' in reply) return failed(new AppError(reply.error));
    // The look holds megabytes of tables that only the engine needs.
    const { look: _, ...info } = JSON.parse(reply.info);
    return ok({ info, infoJson: reply.info, samples: reply.samples });
  } catch (thrown) {
    return failed(toAppError(thrown, 'decode'));
  } finally {
    worker.terminate();
  }
}
