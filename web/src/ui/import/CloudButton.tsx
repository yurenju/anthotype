import { Cloud, CloudAlert, CloudCheck, CloudUpload, Pause } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useImports } from '../../import/status.ts';
import { useLibrary } from '../../library/library.ts';
import { ICON } from '../icon.ts';
import { Later, laterPart } from '../Later.tsx';
import barStyles from '../TopBar.module.css';

const CloudPanel = laterPart(async () => (await import('./CloudPanel.tsx')).CloudPanel);

/** Always says the worst first, and `已備份` only when that is known to be true. */
function Label() {
  const uploading = useImports((status) => status.uploading);
  const isCopying = useImports((status) => status.copying?.running);
  const missed = useImports((status) => status.missed.length);
  const problem = useImports((status) => status.problem);
  const paused = useImports((status) => status.paused);
  const isConfirmed = useLibrary((state) => state.confirmed);
  const elsewhere = useLibrary((state) => state.waitingElsewhere);
  const [Icon, text] = ((): [typeof Cloud, string] => {
    if (isCopying) return [CloudUpload, '匯入中'];
    if (missed) return [CloudAlert, `${missed} 個沒匯入`];
    if (problem) return [CloudAlert, '備份有問題'];
    if (!uploading) return [Cloud, '備份'];
    const { busy, photos, photosDone, failed, withoutImages } = uploading;
    if (busy) {
      if (paused) return [Pause, '暫停'];
      return [CloudUpload, `${photosDone} / ${photos}`];
    }
    if (failed.length) return [CloudAlert, `${failed.length} 個失敗`];
    // The list may be old, and other devices may have added photos since then.
    if (!isConfirmed) return [Cloud, '備份'];
    if (elsewhere) return [CloudUpload, `${elsewhere} 張未備份`];
    if (withoutImages.length) return [CloudAlert, `${withoutImages.length} 張缺預覽`];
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
  const isActive = useImports(({ copying, uploading, missed, problem }) =>
    Boolean(copying?.running || missed.length || problem || uploading?.photos),
  );
  const isConfirming = useImports(({ confirming }) => confirming);
  const isNeededSoon = isActive || isConfirming;
  useEffect(() => {
    // It explains what happens without a network, and then it is too late to load it.
    if (isNeededSoon) void CloudPanel.load();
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
    <Later
      part={CloudPanel}
      props={{ trigger: <Label /> }}
      fallback={button}
      onClose={() => setWanted(false)}
    />
  );
}
