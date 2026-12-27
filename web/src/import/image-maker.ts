// Asks a worker for the thumbnail and the preview, one photo at a time: a
// decoded RAW needs hundreds of MB. A crash or a file that never ends only
// costs its own pictures.
import { AppError, toAppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Images, ImagesReply, ImagesRequest } from './images.worker.ts';

/** A large RAW takes some seconds on a phone. */
const LONGEST_MS = 90_000;
/** Then the memory of the engine is worth more than its start. */
const IDLE_MS = 15_000;

let worker: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;

function stop(): void {
  worker?.terminate();
  worker = null;
}

const start = (): Worker =>
  (worker ??= new Worker(new URL('./images.worker.ts', import.meta.url), { type: 'module' }));

/** Loads what a JPEG needs, before the network may be gone. */
export function prepareImages(): void {
  start();
}

export async function tryMakeImages(request: ImagesRequest): Promise<Result<Images>> {
  clearTimeout(idle);
  const current = start();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = await new Promise<ImagesReply>((resolve, reject) => {
      const giveUp = (message: string) =>
        reject(new AppError({ code: 'IMAGE_UNREADABLE', stage: 'images', message }));
      timer = setTimeout(() => giveUp('it took too long'), LONGEST_MS);
      // This also happens when the worker could not be loaded, so it says
      // nothing about the photo.
      current.onmessage = ({ data }) => resolve(data);
      current.onerror = ({ message }) => reject(new Error(message || 'the worker has crashed'));
      current.postMessage(request);
    });
    if ('error' in reply) throw new AppError(reply.error);
    idle = setTimeout(stop, IDLE_MS);
    return ok(reply);
  } catch (thrown) {
    // The engine may be in any state now.
    stop();
    return failed(toAppError(thrown, 'images'));
  } finally {
    clearTimeout(timer);
  }
}
