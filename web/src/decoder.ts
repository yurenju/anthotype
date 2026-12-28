import { AppError, toAppError } from '../../shared/errors.ts';
import { failed, ok, type Result } from '../../shared/result.ts';
import type { RawReply, Reply, Request, SmallPicture } from './decoder.worker.ts';
import { workerError } from './program.ts';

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

/**
 * `Shot` in crates/frame/src/shot.rs, for an exported file. It has the place, so
 * it must stay out of the state, the console and errors.
 */
export interface Shot {
  place: unknown;
  [field: string]: unknown;
}

export interface Raw {
  info: RawInfo;
  shot: Shot;
  /** All of `RawInfo`, in the form the engine reads. */
  infoJson: string;
  samples: Uint16Array<ArrayBuffer>;
}

/**
 * Decodes in a worker, so the page stays responsive. Every file gets a new
 * worker: that returns the decoder's memory, and a crash cannot affect the
 * next file.
 */
async function tryDecode(
  request: Request,
  onReady?: () => void,
): Promise<Result<RawReply | SmallPicture>> {
  const worker = new Worker(new URL('./decoder.worker.ts', import.meta.url), { type: 'module' });
  try {
    const reply = await new Promise<Exclude<Reply, { ready: true }>>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if ('ready' in data) onReady?.();
        else resolve(data);
      };
      worker.onerror = (event) => reject(workerError(event, 'decode'));
      worker.postMessage(request);
    });
    return 'error' in reply ? failed(new AppError(reply.error)) : ok(reply);
  } catch (thrown) {
    return failed(toAppError(thrown, 'decode'));
  } finally {
    worker.terminate();
  }
}

/** `onReady`: everything is loaded, and only the file itself is left to do. */
export async function tryDecodeRaw(file: Blob, onReady?: () => void): Promise<Result<Raw>> {
  const reply = await tryDecode({ file }, onReady);
  if (!reply.ok) return reply;
  const { info: infoJson, shot, samples } = reply.value as RawReply;
  // The look holds megabytes of tables that only the engine needs.
  const { look: _, ...info } = JSON.parse(infoJson);
  return ok({ info, infoJson, shot: JSON.parse(shot), samples });
}

/** A PNG, at most `longEdge` long. Browsers cannot read TIFF. */
export async function tryDecodeTiff(
  file: Blob,
  longEdge: number,
  onReady?: () => void,
): Promise<Result<SmallPicture>> {
  const reply = await tryDecode({ file, longEdge }, onReady);
  return reply.ok ? ok(reply.value as SmallPicture) : reply;
}
