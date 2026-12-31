// What an import from Lightroom needs from the browser. No decisions here,
// because unit tests replace all of it.
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { tryApi, tryReceive } from '../cloud/api.ts';
import { openRecords } from '../device/records.ts';
import { begin } from '../diagnostics/diagnostics.ts';
import type { History } from '../history.ts';
import { readMetadata, readOrientation } from '../import/exif.ts';
import { tryMakeImages } from '../import/image-maker.ts';
import { queue } from '../import/queue.ts';
import { Saver } from '../import/saver.ts';
import { browser } from '../import/surroundings.ts';
import { me } from '../me.ts';
import { clock } from '../page.ts';
import { workerError } from '../program.ts';
import { digest } from '../shrink.ts';
import { isSynced } from '../sync/state.ts';
import type { CatalogReply, CatalogRequest } from './catalog.worker.ts';
import type { LightroomSurroundings } from './chooser.ts';
import type { FolderHandle } from './folders.ts';
import { moveStore } from './move-store.ts';
import type { MoverSurroundings } from './mover.ts';
import type { Catalog } from './read-catalog.ts';

declare global {
  interface Window {
    /** Only in Chrome and Edge on a computer, and not in the types of TypeScript. */
    showDirectoryPicker(options: { id: string; mode: 'read' }): Promise<FolderHandle>;
  }
}

async function pickFolder(about: 'catalog' | 'photos'): Promise<FolderHandle | null> {
  try {
    // The browser remembers the last folder for each `id`.
    return await window.showDirectoryPicker({ id: `lightroom-${about}`, mode: 'read' });
  } catch (thrown) {
    // Someone has closed it, also after the browser had refused a folder.
    if (!(thrown instanceof DOMException && thrown.name === 'AbortError')) console.warn(thrown);
    return null;
  }
}

function tryReadCatalog(request: CatalogRequest, signal: AbortSignal): Promise<Result<Catalog>> {
  const worker = new Worker(new URL('./catalog.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Result<Catalog>>((resolve) => {
    worker.addEventListener('message', ({ data }: MessageEvent<CatalogReply>) =>
      resolve('error' in data ? failed(new AppError(data.error)) : ok(data.catalog)),
    );
    worker.addEventListener('error', (event) => resolve(failed(workerError(event, 'catalog'))));
    signal.addEventListener('abort', () =>
      resolve(failed(new AppError({ code: 'INTERNAL', stage: 'catalog', message: 'stopped' }))),
    );
    worker.postMessage(request);
  }).finally(() => worker.terminate());
}

/** The worker that copies files in the usual import also knows how to do only this. */
let saver: Saver | null = null;
async function tryHash(file: File): Promise<Result<string>> {
  if (saver?.isBroken) saver.close();
  if (!saver || saver.isBroken) saver = new Saver(browser.startSaveWorker());
  const saved = await saver.trySave({ id: '', file, isKept: false }, () => {});
  return saved.ok ? ok(saved.value.hash) : saved;
}

const records = openRecords();
/** The first step is the opened photo, which says nothing. */
const hasOwnSteps = (hash: string): Promise<Result<boolean>> =>
  records.tryChange(hash, 'all', ({ photo, history }) => {
    const steps = (history as History | null)?.steps?.length ?? 0;
    return { result: photo !== null && steps > 1 && !isSynced(photo) };
  });

export const lightroomBrowser: LightroomSurroundings & MoverSurroundings = {
  pickFolder,
  tryReadCatalog,
  tryApi,
  begin,
  history: browser.history,
  store: moveStore,
  queue,
  tryHash,
  readMetadata,
  readOrientation,
  turning: {
    tryApi,
    tryFetchImage: (path) => tryReceive(path, {}, () => {}),
    tryMakeImages,
    hasOwnSteps,
    digest,
    me,
    now: () => clock.now(),
  },
  clock,
};
