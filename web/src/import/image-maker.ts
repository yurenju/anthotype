// Asks a worker for the thumbnail and the preview, one photo at a time: a
// decoded RAW needs hundreds of MB. A crash or a file that never ends only
// costs its own pictures.
import { AppError, type ErrorCode, toAppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { workerError } from '../program.ts';
import type { Images, ImagesReply, ImagesRequest } from './images.worker.ts';

/** A large RAW takes some seconds on a phone, and so does loading the engine. */
const LONGEST_MS = 90_000;
/** Then the memory of the engine is worth more than its start. */
const IDLE_MS = 15_000;

let worker: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;

function stop(): void {
  worker?.terminate();
  worker = null;
}

function start(): Worker {
  if (worker) return worker;
  const started = new Worker(new URL('./images.worker.ts', import.meta.url), { type: 'module' });
  // When it did not load, nobody may be asking for a picture yet. The next one
  // that does needs another worker, because this one never answers.
  started.addEventListener('error', () => {
    if (worker === started) worker = null;
  });
  return (worker = started);
}

/** Loads what a JPEG needs, before the network may be gone. */
export function prepareImages(): void {
  start();
}

let last: Promise<unknown> = Promise.resolve();

/** The import may ask for one while someone wants to look at another one. */
export function tryMakeImages(request: ImagesRequest): Promise<Result<Images>> {
  const made = last.then(() => tryMakeNext(request));
  last = made;
  return made;
}

async function tryMakeNext(request: ImagesRequest): Promise<Result<Images>> {
  clearTimeout(idle);
  const current = start();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = await new Promise<Exclude<ImagesReply, { ready: true }>>((resolve, reject) => {
      const wait = (code: ErrorCode, message: string) => {
        clearTimeout(timer);
        const giveUp = () => reject(new AppError({ code, stage: 'images', message }));
        timer = setTimeout(giveUp, LONGEST_MS);
      };
      // Until everything is loaded, a slow network says nothing about the photo.
      wait('PROGRAM_NOT_LOADED', 'loading took too long');
      current.onmessage = ({ data }: MessageEvent<ImagesReply>) => {
        if ('ready' in data) wait('IMAGE_UNREADABLE', 'it took too long');
        else resolve(data);
      };
      current.onerror = (event) => reject(workerError(event, 'images'));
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
