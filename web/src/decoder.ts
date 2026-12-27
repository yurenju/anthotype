import { AppError, toAppError } from '../../shared/errors.ts';
import { failed, ok, type Result } from '../../shared/result.ts';
import type { RawReply, Reply, Request, SmallPicture } from './decoder.worker.ts';

/** The fields of `RawInfo` in crates/frame/src/raw.rs that the page shows. */
export interface RawInfo {
  make: string;
  model: string;
  width: number;
  height: number;
  /** The part to show, before it is turned. */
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
async function tryDecode(request: Request): Promise<Result<Exclude<Reply, { error: unknown }>>> {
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
      worker.postMessage(request);
    });
    return 'error' in reply ? failed(new AppError(reply.error)) : ok(reply);
  } catch (thrown) {
    return failed(toAppError(thrown, 'decode'));
  } finally {
    worker.terminate();
  }
}

export async function tryDecodeRaw(file: Blob): Promise<Result<Raw>> {
  const reply = await tryDecode({ file });
  if (!reply.ok) return reply;
  const { info: infoJson, samples } = reply.value as RawReply;
  // The look holds megabytes of tables that only the engine needs.
  const { look: _, ...info } = JSON.parse(infoJson);
  return ok({ info, infoJson, samples });
}

/** A PNG, at most `longEdge` long. Browsers cannot read TIFF. */
export async function tryDecodeTiff(file: Blob, longEdge: number): Promise<Result<SmallPicture>> {
  const reply = await tryDecode({ file, longEdge });
  return reply.ok ? ok(reply.value as SmallPicture) : reply;
}
