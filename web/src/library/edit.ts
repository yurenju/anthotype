// Editing in the library, for this page. It loads with the first photo that
// someone wants to edit, because it brings the engine and the decoder along.
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { device, editor, exporter } from '../app.ts';
import { tryApi, tryReceive, withOperation } from '../cloud/api.ts';
import { uploads } from '../copies.ts';
import { begin } from '../diagnostics/diagnostics.ts';
import { tryMakeImages } from '../import/image-maker.ts';
import { queue } from '../import/queue.ts';
import { holdings } from '../offline/holding.ts';
import { clock } from '../page.ts';
import { connectEditor, startEngine, startPhotos } from '../start-editor.ts';
import { syncer } from '../sync/sync.ts';
import { address, closeNext, openPanel, openPhoto, switchPhoto } from './address.ts';
import { Developer } from './develop.ts';
import { EditSession } from './edit-session.ts';
import { editing } from './edit-status.ts';
import { describeEditHolding } from './holding.ts';
import { kept } from './kept.ts';
import { looks } from './looks.ts';
import { tryFetchOriginal } from './original.ts';
import type { OriginalSurroundings } from './originals.ts';
import { previews } from './previews.ts';
import { newIdOf } from './queued.ts';
import { plain, viewer } from './viewing.ts';

let starting: Promise<void> | null = null;
async function tryStartEngine(): Promise<Result<null>> {
  if (!editor.state.gpu) {
    starting ??= startEngine().finally(() => (starting = null));
    await starting;
  }
  const { gpu, error } = editor.state;
  if (gpu) return ok(null);
  const missing = { code: 'GPU_UNAVAILABLE', stage: 'library-edit', message: 'no engine' } as const;
  return failed(new AppError(error ?? missing));
}

/** In memory, because the import removes it as soon as it is in the cloud. */
async function readCopy(copy: string, name: string): Promise<File | null> {
  const file = await uploads.tryOpen(copy);
  if (!file.ok) return null;
  try {
    return new File([await file.value.arrayBuffer()], name);
  } catch (thrown) {
    console.warn(thrown);
    return null;
  }
}

const originals: OriginalSurroundings = {
  ...{ previews, readCopy, clock },
  tryFetch: (photo, file, onBytes, signal, operation) =>
    tryFetchOriginal(
      {
        tryApi: (path, init) => tryApi(path, withOperation(operation, init)),
        tryReceive: (path, init, onBytes) =>
          tryReceive(path, withOperation(operation, init), onBytes),
      },
      ...([photo, file, onBytes, signal] as const),
    ),
};

connectEditor();
/** There is one for the page. */
export const session = new EditSession({
  ...{ status: editing, device, address, openPanel, openPhoto, switchPhoto, closeNext },
  ...{ ...originals, sync: syncer, tryStartEngine },
  newIdOf: (photo) => newIdOf(queue, photo),
  shownFile: looks.shownFile,
  viewedFile: (photo) => {
    const { photo: open, chosen } = viewer.store.get();
    return open === photo ? chosen : null;
  },
  getOutcome: () => ({
    error: device.state.open?.problem ?? editor.state.error?.code ?? null,
    timings: editor.state.timings,
  }),
  ...{ begin, exporter },
});
/** There is one for the page. */
export const developer = new Developer({ ...originals, device, tryMakeImages, begin });
holdings.add(() => describeEditHolding(device.settle(), exporter.state));
syncer.connect(device);
syncer.start();
void startPhotos({
  address: session.place,
  isLibrary: true,
  makeRoom: kept.makeRoom,
  showLook: (hash, look) => {
    const photo = session.photoOf(hash);
    if (photo) void looks.show(photo, hash, look);
  },
  needsPlain: (hash) => viewer.needs(hash),
  showPlain: (hash, preview) => plain.add(hash, preview),
});
