import { Cloud, CloudAlert, CloudCheck, CloudUpload, Pause } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useImports } from '../../import/status.ts';
import { useLibrary } from '../../library/library.ts';
import { ICON } from '../icon.ts';
import barStyles from '../TopBar.module.css';

const loadPanel = async () => ({ default: (await import('./CloudPanel.tsx')).CloudPanel });
const CloudPanel = lazy(loadPanel);

/** Photos that only another device has. This one can do nothing for them. */
export function useWaitingElsewhere(): number {
  return useLibrary(({ list, local }) => Math.max(0, (list?.waiting ?? 0) - local.size));
}

/** Always says the worst first, and `已備份` only when that is known to be true. */
function Label() {
  const uploading = useImports((status) => status.uploading);
  const copying = useImports((status) => status.copying);
  const paused = useImports((status) => status.paused);
  const isKnown = useLibrary(({ list, missing }) => list !== null && missing.length === 0);
  const elsewhere = useWaitingElsewhere();
  const [Icon, text] = ((): [typeof Cloud, string] => {
    if (copying?.running) return [CloudUpload, '匯入中'];
    if (copying?.missed.length) return [CloudAlert, `${copying.missed.length} 個沒匯入`];
    if (!uploading || !isKnown) return [Cloud, '備份'];
    const { photos, photosDone, failed } = uploading;
    // Files that still wait, and not only those that were given up.
    if (photosDone + failed.length < photos) {
      if (paused) return [Pause, '暫停'];
      return [CloudUpload, `${photosDone} / ${photos}`];
    }
    if (failed.length) return [CloudAlert, `${failed.length} 個失敗`];
    if (elsewhere) return [CloudUpload, `${elsewhere} 張未備份`];
    return [CloudCheck, '已備份'];
  })();
  return (
    <>
      <Icon {...ICON} />
      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{text}</span>
    </>
  );
}

/** How the backup goes, and what is wrong with it. */
export function CloudButton() {
  const [wanted, setWanted] = useState(false);
  const hasPhotos = useLibrary(({ list }) => Boolean(list?.length));
  const isActive = useImports(({ copying, uploading }) =>
    Boolean(copying?.running || copying?.missed.length || uploading?.photos),
  );
  const isConfirming = useImports(({ confirming }) => confirming);
  const isNeededSoon = isActive || isConfirming;
  useEffect(() => {
    // It explains what happens without a network, and then it is too late to load it.
    if (isNeededSoon) loadPanel().catch(() => {});
  }, [isNeededSoon]);
  if (!hasPhotos && !isActive) return null;
  const button = (
    <button
      type="button"
      className={barStyles.button}
      aria-haspopup="dialog"
      onClick={() => setWanted(true)}
    >
      <Label />
    </button>
  );
  if (!wanted) return button;
  return (
    <Suspense fallback={button}>
      <CloudPanel trigger={<Label />} />
    </Suspense>
  );
}
