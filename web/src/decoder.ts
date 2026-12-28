import { AppError, toAppError } from '../../shared/errors.ts';
import { failed, ok, type Result } from '../../shared/result.ts';
import type { PhotoReply, Reply, Request, SmallPicture } from './decoder.worker.ts';
import type { PhotoKind } from './params.ts';
import { workerError } from './program.ts';

interface AnyInfo {
  kind: PhotoKind;
  make: string;
  model: string;
  /** Of the samples. The sensor of a RAW can have borders that are not shown. */
  width: number;
  height: number;
  /** The part to show, before `orientation` turns it. */
  crop: { width: number; height: number };
  /** EXIF, 1 to 8. */
  orientation: number;
  warnings: string[];
}

/** The fields of `RawInfo` in crates/frame/src/raw.rs that the page shows. */
export interface RawInfo extends AnyInfo {
  kind: 'raw';
  asShot: { source: string; neutral: number[]; whiteXy: number[] };
  /** Stops the engine adds to the exposure. */
  baselineExposure: number;
}

/** The same for `ImageInfo` in crates/frame/src/photo.rs. */
export interface ImageInfo extends AnyInfo {
  kind: 'image';
  color: { profile: string };
}

export type PhotoInfo = RawInfo | ImageInfo;

/** Row by row. A RAW has one per pixel, and an image red, green and blue. */
export type Samples = Uint8Array<ArrayBuffer> | Uint16Array<ArrayBuffer>;

/**
 * `Shot` in crates/frame/src/shot.rs, for an exported file. It has the place, so
 * it must stay out of the state, the console and errors.
 */
export interface Shot {
  place: unknown;
  [field: string]: unknown;
}

export interface Decoded {
  info: PhotoInfo;
  shot: Shot;
  /** All that the decoder found, in the form the engine reads. */
  infoJson: string;
  samples: Samples;
}

function readInfo(kind: PhotoKind, json: string): PhotoInfo {
  // The tables in here can hold megabytes, and only the engine needs them.
  const { look: _, color, ...info } = JSON.parse(json);
  if (kind === 'raw') return { kind, ...info, color };
  const crop = { width: info.width, height: info.height };
  return { kind, ...info, crop, color: { profile: color.profile } };
}

/**
 * Decodes in a worker, so the page stays responsive. Every file gets a new
 * worker: that returns the decoder's memory, and a crash cannot affect the
 * next file.
 */
async function tryDecode(
  request: Request,
  onReady?: () => void,
): Promise<Result<PhotoReply | SmallPicture>> {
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
export async function tryDecodePhoto(file: Blob, onReady?: () => void): Promise<Result<Decoded>> {
  const reply = await tryDecode({ file }, onReady);
  if (!reply.ok) return reply;
  const { kind, info: infoJson, shot, samples } = reply.value as PhotoReply;
  return ok({ info: readInfo(kind, infoJson), infoJson, shot: JSON.parse(shot), samples });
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
