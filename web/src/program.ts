// Parts of the page load when they are needed. After a new version was
// deployed or without a network that does not work, which says nothing about
// the file they were needed for.
import { AppError } from '../../shared/errors.ts';

const notLoaded = (stage: string, message: string) =>
  new AppError({ code: 'PROGRAM_NOT_LOADED', stage, message });

/** For the `error` event of a worker. Only a script that did run has a message. */
export const workerError = ({ message }: Partial<ErrorEvent>, stage: string): AppError =>
  message
    ? new AppError({ code: 'INTERNAL', stage, message })
    : notLoaded(stage, 'the worker did not start');

/** For `import()` and the start of a WebAssembly module. */
export async function whenLoaded<T>(loading: Promise<T>, stage: string): Promise<T> {
  try {
    return await loading;
  } catch (thrown) {
    throw notLoaded(stage, String(thrown));
  }
}

/**
 * After a retry that did not help either. Some browsers, such as Chrome 153,
 * remember a failed `import()` until the page is opened again, and after a
 * deployment the old file is gone for good. Without a network the page stays,
 * because it may not come back.
 */
export async function reopenPage(): Promise<void> {
  try {
    const { ok } = await fetch(location.pathname, { method: 'HEAD', cache: 'no-store' });
    if (ok) location.reload();
  } catch (thrown) {
    console.warn(thrown);
  }
}
