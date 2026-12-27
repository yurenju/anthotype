import { ArrowLeft, CircleAlert, Download, Info } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppError } from '../../../../shared/errors.ts';
import { type ListedPhoto, thumbnailPath } from '../../../../shared/library.ts';
import { cloud } from '../../cloud/api.ts';
import { ERROR_TEXTS } from '../../errors.ts';
import { announce } from '../../import/status.ts';
import {
  address,
  closeNext,
  closePhoto,
  openPanel,
  type Panel,
  switchPhoto,
  useOpenPanel,
} from '../../library/address.ts';
import { describeDay, describeTime } from '../../library/dates.ts';
import { tryDownload } from '../../library/download.ts';
import type { ShownFile } from '../../library/files.ts';
import { library, useLibrary } from '../../library/library.ts';
import { type Opened, previews, useOpened } from '../../library/previews.ts';
import { ICON } from '../icon.ts';
import { InfoPanel, OriginalPanel } from './PhotoPanels.tsx';
import { PhotoStage, type StagePhoto } from './PhotoStage.tsx';
import barStyles from '../TopBar.module.css';
import libraryStyles from './library.module.css';
import styles from './one-photo.module.css';

const describe = (takenAt: number) => `${describeDay(takenAt)} ${describeTime(takenAt)}`;

const fromList = (photo: ListedPhoto): StagePhoto => ({
  ...photo,
  thumbnail: library.thumbnailOf(photo),
  label: [describe(photo.takenAt), photo.name].filter(Boolean).join('，'),
});

/** From an address, before the list has come that far. */
function fromDetails({ photo }: Opened): StagePhoto | null {
  if (!photo) return null;
  const { id, takenAt, ratio, thumbnail, files } = photo;
  const displayable = files.some((file) => file.displayable);
  return {
    ...{ id, ratio, color: null, displayable, label: describe(takenAt) },
    name: files[0]?.name ?? null,
    thumbnail: thumbnail && thumbnailPath(id, thumbnail),
  };
}

/** By the id, because the list may change at any moment. */
function switchBy(direction: -1 | 1): void {
  const { list } = library.state;
  const index = list?.indexOf(address.get().photo ?? '') ?? -1;
  if (!list || index < 0 || index + direction < 0 || index + direction >= list.length) return;
  switchPhoto(list.id(index + direction));
}

/** One photo over the grid, which stays as it is. */
export function OnePhoto({ id }: { id: string }) {
  const list = useLibrary((state) => state.list);
  // Its thumbnails may change without the list.
  const local = useLibrary((state) => state.local);
  const allOpened = useOpened();
  const opened = allOpened.get(id);
  const panel = useOpenPanel();

  const index = list?.indexOf(id) ?? -1;
  const slides = useMemo(() => {
    const at = (index: number) =>
      list && index >= 0 && index < list.length ? fromList(list.at(index)) : null;
    return index < 0
      ? { photo: null, previous: null, next: null }
      : { photo: at(index), previous: at(index - 1), next: at(index + 1) };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [list, local, index]);
  // For example without a network. A thumbnail that is not there must not count.
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const onBroken = (thumbnail: string) => setBroken((broken) => new Set(broken).add(thumbnail));
  const withoutBroken = (photo: StagePhoto | null) =>
    photo?.thumbnail && broken.has(photo.thumbnail) ? { ...photo, thumbnail: null } : photo;
  const photo = withoutBroken(slides.photo ?? (opened && fromDetails(opened)) ?? null);
  const retry = () => {
    setBroken(new Set());
    previews.retry();
  };
  const takenAt = (index >= 0 ? list?.takenAt[index] : opened?.photo?.takenAt) ?? null;

  const [previous, next] = [slides.previous?.id, slides.next?.id];
  useEffect(() => {
    previews.want([id, next, previous].filter((id) => id !== undefined));
  }, [id, next, previous]);
  useEffect(() => () => previews.want([]), []);

  const isGone = opened?.state === 'gone';
  useEffect(() => {
    if (!isGone) return;
    announce('這張照片已經不在圖庫');
    closePhoto();
    // The list may still have it.
    void library.refresh();
  }, [isGone]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // The question for the passkey is over everything.
      if (cloud.get().expired || event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key === 'Escape') closeNext();
      else if (event.key === 'ArrowLeft') switchBy(-1);
      else if (event.key === 'ArrowRight') switchBy(1);
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);

  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus(), []);
  const actions = useRef<HTMLDivElement>(null);
  const lastPanel = useRef<Panel | null>(null);
  useEffect(() => {
    // The panel had the focus and is gone.
    if (!panel && lastPanel.current && document.activeElement === document.body) {
      actions.current
        ?.querySelector<HTMLElement>(`[data-panel="${lastPanel.current}"]`)
        ?.focus({ preventScroll: true });
    }
    lastPanel.current = panel;
  }, [panel]);

  const download = useDownload(id);
  const files = opened?.files;
  const only = files?.length === 1 && files[0]?.state === 'stored' ? files[0] : null;
  const toggle = (wanted: Panel) => (panel === wanted ? closeNext() : openPanel(wanted));
  const backName = panel ? '收起面板' : '回到圖庫';
  return (
    <section className={styles.one} aria-label="照片">
      <header className={`${barStyles.bar} ${styles.bar}`}>
        <button
          ref={back}
          type="button"
          className={barStyles.icon}
          aria-label={backName}
          title={backName}
          onClick={closeNext}
        >
          <ArrowLeft {...ICON} />
        </button>
        <h1 className={libraryStyles.title} aria-live="polite">
          {takenAt === null ? '照片' : describe(takenAt)}
        </h1>
      </header>
      <PhotoStage
        photo={photo}
        previous={withoutBroken(slides.previous)}
        next={withoutBroken(slides.next)}
        opened={allOpened}
        onSwitch={switchBy}
        onBroken={onBroken}
      />
      <PreviewState photo={photo} opened={opened} isLocal={local.has(id)} onRetry={retry} />
      <div ref={actions} className={styles.actions} role="group" aria-label="這張照片">
        <button
          type="button"
          data-panel="info"
          aria-expanded={panel === 'info'}
          aria-controls="photo-panel"
          onClick={() => toggle('info')}
        >
          <Info {...ICON} />
          資訊
        </button>
        <button
          type="button"
          data-panel="original"
          aria-expanded={only && panel !== 'original' ? undefined : panel === 'original'}
          aria-controls={only ? undefined : 'photo-panel'}
          onClick={() => {
            if (only && panel !== 'original') download.start(only);
            else toggle('original');
          }}
        >
          <Download {...ICON} />
          原檔
        </button>
      </div>
      {panel === 'info' && <InfoPanel takenAt={takenAt} opened={opened} />}
      {panel === 'original' && (
        <OriginalPanel
          opened={opened}
          running={download.running}
          error={download.error}
          onDownload={download.start}
        />
      )}
    </section>
  );
}

/** What it says only counts for the photo that was open then. */
function useDownload(id: string) {
  const [state, setState] = useState<{
    id: string;
    running: string | null;
    error: AppError | null;
  }>({ id, running: null, error: null });
  const start = useCallback(
    async ({ hash, name }: ShownFile) => {
      setState({ id, running: hash, error: null });
      const result = await tryDownload(id, hash);
      setState({ id, running: null, error: result.ok ? null : result.error });
      if (result.ok) announce(`開始下載 ${name}`);
      // There is room for the reason, and for trying it again.
      else if (address.get().photo === id) openPanel('original');
    },
    [id],
  );
  const isCurrent = state.id === id;
  return {
    start: (file: ShownFile) => void start(file),
    running: isCurrent ? state.running : null,
    error: isCurrent ? state.error : null,
  };
}

interface StateProps {
  photo: StagePhoto | null;
  opened: Opened | undefined;
  isLocal: boolean;
  onRetry: () => void;
}

/** Why there is only the thumbnail, or nothing at all. */
function PreviewState({ photo, opened, isLocal, onRetry }: StateProps) {
  // Always there, or screen readers would not say what appears in it.
  return (
    <div role="status" className={styles.states}>
      {photo?.displayable === false ? null : <Missing {...{ photo, opened, isLocal, onRetry }} />}
    </div>
  );
}

function Missing({ photo, opened, isLocal, onRetry }: StateProps) {
  if (opened?.image) return null;
  if (!opened || opened.state === 'loading' || opened.state === 'gone') {
    return (
      <div key="loading" className={`${styles.state} ${styles.loading}`}>
        <p>載入中…</p>
      </div>
    );
  }
  const start = photo?.thumbnail ? '現在看到的是縮圖。' : '';
  const reason = opened.error
    ? ERROR_TEXTS[opened.error.code].title
    : isLocal
      ? '預覽圖還沒做好'
      : '預覽圖還沒上傳';
  return (
    <div className={styles.state}>
      <CircleAlert {...ICON} />
      <p>
        {start}
        {reason}
      </p>
      <button type="button" onClick={onRetry}>
        再試一次
      </button>
    </div>
  );
}
