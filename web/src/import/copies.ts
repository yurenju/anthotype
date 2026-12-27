// The files of the queue in OPFS, the private folder of this page. What may be
// removed, and when, is explained in queue.ts.
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';

const FOLDER = 'originals';
/** Tabs share it while they copy. Whoever cleans up needs it alone. */
export const COPYING = 'anthotype-copying';

export const openFolder = async (): Promise<FileSystemDirectoryHandle> =>
  (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, { create: true });

export async function listCopies(): Promise<string[]> {
  const names: string[] = [];
  for await (const name of (await openFolder()).keys()) names.push(name);
  return names;
}

/** While this runs, no file without a record is removed. */
export const whileCopying = <T>(work: () => Promise<T>): Promise<T> =>
  navigator.locks.request(COPYING, { mode: 'shared' }, work);

export async function tryOpenCopy(id: string): Promise<Result<File>> {
  try {
    return ok(await (await (await openFolder()).getFileHandle(id)).getFile());
  } catch (thrown) {
    const isMissing = thrown instanceof DOMException && thrown.name === 'NotFoundError';
    const code = isMissing ? 'DEVICE_FILE_MISSING' : 'DEVICE_STORAGE_FAILED';
    return failed(new AppError({ code, stage: 'uploads', message: String(thrown) }));
  }
}

/** Only for files whose original is safe, or that have no record. */
export async function removeCopy(id: string): Promise<void> {
  try {
    await (await openFolder()).removeEntry(id);
  } catch (thrown) {
    // Already gone, or `removeLeftovers` gets it the next time.
    if ((thrown as DOMException).name !== 'NotFoundError') console.warn(thrown);
  }
}
