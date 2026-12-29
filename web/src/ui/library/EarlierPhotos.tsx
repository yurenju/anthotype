import type { ErrorCode } from '../../../../shared/errors.ts';
import { edited } from '../../copies.ts';
import { openRecords } from '../../device/records.ts';
import { describeError } from '../../errors.ts';
import { readMetadata } from '../../import/exif.ts';
import { loadImporter } from '../../import/load.ts';
import { queue } from '../../import/queue.ts';
import { useImports } from '../../import/status.ts';
import { findEarlier, importEarlier } from '../../library/earlier.ts';
import { library, useLibrary } from '../../library/library.ts';
import { Store, useStore } from '../../store.ts';
import { useSyncing } from '../../sync/status.ts';
import noteStyles from '../DeviceNotes.module.css';

const records = openRecords();

/** Of this visit, also while a photo covers the library. */
const offer = new Store<{ isHidden: boolean; isStarting: boolean; problem: string | null }>({
  isHidden: false,
  isStarting: false,
  problem: null,
});
const hide = () => offer.set({ isHidden: true });

/** Photos that were edited here, but are not in the library. One press brings them in. */
export function EarlierPhotos() {
  const { isHidden, isStarting, problem } = useStore(offer, (state) => state);
  const status = useSyncing((status) => status);
  // Changes with the queue.
  const uploading = useImports((imports) => imports.uploading);
  const isCopying = useImports(({ copying }) => copying?.running ?? false);
  const now = useLibrary(({ list }) => list && library.shownAt?.library) ?? null;
  // Before the queue is known, some may already be on their way.
  if (!uploading || isCopying || isHidden) return null;
  const queued = new Set([...queue.files.values()].map(({ hash }) => hash));
  const ids = findEarlier(status, queued, now);
  if (ids.length === 0 && !problem) return null;

  const start = async () => {
    offer.set({ isStarting: true });
    const problem = await tryImport(ids);
    offer.set({ isStarting: false, problem });
  };
  return (
    <div className={noteStyles.note} role="status">
      <span>{problem ?? `有 ${ids.length} 張以前在這台裝置修過的照片，還不在圖庫`}</span>
      {ids.length > 0 && (
        <button type="button" disabled={isStarting} onClick={start}>
          {problem ? '再試一次' : '匯入'}
        </button>
      )}
      <button type="button" onClick={hide}>
        {problem ? '知道了' : '先不要'}
      </button>
    </div>
  );
}

/** Resolves to what someone should know, if anything. */
async function tryImport(ids: readonly string[]): Promise<string | null> {
  let importer: Awaited<ReturnType<typeof loadImporter>>;
  try {
    importer = await loadImporter();
  } catch (thrown) {
    console.warn(thrown);
    return describeError('PROGRAM_NOT_LOADED' satisfies ErrorCode);
  }
  const around = { records, tryOpen: edited.tryOpen, readMetadata, importer };
  const imported = await importEarlier(ids, around);
  if ('problem' in imported) return describeError(imported.problem);
  if (imported.unreadable === 0) return null;
  return `${imported.unreadable} 張的原檔讀不到，沒有匯入`;
}
