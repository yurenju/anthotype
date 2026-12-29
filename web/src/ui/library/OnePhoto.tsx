import {
  ArrowLeft,
  CircleAlert,
  Download,
  Images,
  Info,
  SlidersVertical,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppError, ErrorCode } from '../../../../shared/errors.ts';
import { type ListedPhoto, thumbnailPath } from '../../../../shared/library.ts';
import { albumQuestion } from '../../albums/question.ts';
import { useAlbums } from '../../albums/this-page.ts';
import { cloud } from '../../cloud/api.ts';
import { describeError } from '../../errors.ts';
import { announce } from '../../import/status.ts';
import {
  address,
  closeNext,
  closePhoto,
  openPanel,
  type Panel,
  switchPhoto,
  togglePanel,
  useIsInTrash,
  useOpenAlbum,
  useOpenPanel,
} from '../../library/address.ts';
import { describeDay, describeTime } from '../../library/dates.ts';
import { tryDownload } from '../../library/download.ts';
import {
  describeEditing,
  describeObstacle,
  editing,
  type EditStatus,
  useEditing,
} from '../../library/edit-status.ts';
import { eraseQuestion } from '../../library/erase-question.ts';
import type { ShownFile } from '../../library/files.ts';
import { isFiltering } from '../../library/filter.ts';
import { library, useLibrary } from '../../library/library.ts';
import { useOwnLooks } from '../../library/looks.ts';
import { marksForKey } from '../../library/marking.ts';
import { isTyping, marking, marksOf } from '../../library/marks.ts';
import { actionForKey } from '../../library/photo-keys.ts';
import type { Opened } from '../../library/preview-loader.ts';
import { describePreview } from '../../library/preview-status.ts';
import { previews, useOpened } from '../../library/previews.ts';
import { shown, useShown } from '../../library/showing.ts';
import { moveOpenPhoto } from '../../library/trash.ts';
import { useViewing, viewer } from '../../library/viewing.ts';
import { useStore } from '../../store.ts';
import { ICON } from '../icon.ts';
import { laterPart } from '../later-part.ts';
import { Later } from '../Later.tsx';
import { ProgressBar } from '../ProgressBar.tsx';
import { useIsDesktop } from '../use-is-desktop.ts';
import { cancelEditing, EditPart, retryEditing, startEditing, switchFile } from './edit-part.ts';
import { FileThumbs } from './FileThumbs.tsx';
import { MarkBar } from './MarkBar.tsx';
import { MarkHint } from './MarkHint.tsx';
import { InfoPanel, OriginalPanel } from './PhotoPanels.tsx';
import { PhotoStage, Slide, type StagePhoto } from './PhotoStage.tsx';
import { TooLateHint } from './TooLateHint.tsx';
import { UpdateHint } from './UpdateHint.tsx';
import barStyles from '../TopBar.module.css';
import libraryStyles from './library.module.css';
import styles from './one-photo.module.css';

/** `Library` loads it early. */
export const TrashActions = laterPart(async () => (await import('./Trash.tsx')).TrashActions);
/** The same. */
export const PhotoAlbumPanel = laterPart(
  async () => (await import('./AlbumPanel.tsx')).PhotoAlbumPanel,
);

const describe = (takenAt: number) => `${describeDay(takenAt)} ${describeTime(takenAt)}`;

const fromList = (photo: ListedPhoto): StagePhoto => ({
  ...photo,
  thumbnail: library.thumbnailOf(photo),
  label: [describe(photo.takenAt), photo.name].filter(Boolean).join('，'),
});

/** From an address, before the list has come that far. */
function fromDetails({ photo }: Opened): StagePhoto | null {
  if (!photo) return null;
  const { id, takenAt, ratio, thumbnail, files, edits } = photo;
  const displayable = edits?.isShown || files.some((file) => file.displayable);
  return {
    ...{ id, ratio, color: null, displayable, label: describe(takenAt) },
    name: files[0]?.name ?? null,
    thumbnail: thumbnail && thumbnailPath(id, thumbnail),
  };
}

/** By the id, because the list may change at any moment. */
function switchBy(direction: -1 | 1): void {
  const { list } = shown.state;
  const index = list?.indexOf(address.get().photo ?? '') ?? -1;
  if (!list || index < 0 || index + direction < 0 || index + direction >= list.length) return;
  switchPhoto(list.id(index + direction));
}

function markWith(key: string): void {
  const { photo } = address.get();
  const now = photo && marksOf(library.state.list, photo);
  const marks = now && marksForKey(key, now);
  if (marks) marking.mark([photo], marks);
}

/** One photo over the grid, which stays as it is. */
export function OnePhoto({ id }: { id: string }) {
  const list = useShown((state) => state.list);
  // Otherwise nobody knows out of how many.
  const isCounted = useShown(({ filter, isComplete }) => isFiltering(filter) && isComplete);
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
  const isInTrash = useIsInTrash();
  const viewed = useViewing(({ photo, picture }) => (photo === id ? picture : null));
  const asShown = withoutBroken(slides.photo ?? (opened && fromDetails(opened)) ?? null);
  const photo =
    asShown && viewed
      ? { ...asShown, ratio: viewed.ratio, thumbnail: null, displayable: true }
      : asShown;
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
  useEffect(() => viewer.open(isInTrash ? null : id), [id, isInTrash]);
  useEffect(() => () => viewer.open(null), []);

  const isGone = opened?.state === 'gone';
  useEffect(() => {
    if (!isGone) return;
    announce('這張照片已經不在圖庫');
    closePhoto();
    // The list may still have it.
    void library.refresh();
  }, [isGone]);

  // Another device has moved it, or an old address leads to it.
  const isElsewhere = useLibrary(({ list, trash }) =>
    isInTrash ? trash.indexOf(id) < 0 && (list?.indexOf(id) ?? -1) >= 0 : trash.indexOf(id) >= 0,
  );
  useEffect(() => {
    // Someone who is editing it can go on.
    if (!isElsewhere || panel === 'edit') return;
    announce(isInTrash ? '這張照片已經救回圖庫' : '這張照片在垃圾桶');
    closePhoto();
  }, [isElsewhere, isInTrash, panel]);

  // Someone has undone putting it in, or another device has taken it out.
  const albumId = useOpenAlbum();
  const isListed = useLibrary(({ list }) => (list?.indexOf(id) ?? -1) >= 0);
  const hasLeft = useAlbums(
    ({ albums, isComplete }) =>
      albumId !== null && isComplete && !albums.get(albumId)?.photos.has(id),
  );
  useEffect(() => {
    if (!hasLeft || !isListed || panel === 'edit') return;
    announce('這張照片已經不在這本相簿');
    closePhoto();
  }, [hasLeft, isListed, panel]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // The question for the passkey is over everything.
      if (cloud.get().expired || event.defaultPrevented || eraseQuestion.get().ids) return;
      // Escape has closed it by now, and is not for the panel as well.
      const isInDialog = (event.target as Element).closest?.('[role="dialog"]');
      if (albumQuestion.get().asked || isInDialog) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      // Of Chinese or Japanese. Escape ends that first. Safari only says so with 229.
      if (event.isComposing || event.keyCode === 229) return;
      const { panel, isInTrash } = address.get();
      const now = { repeat: event.repeat, isTyping: isTyping(event), panel, isInTrash };
      const action = actionForKey(event.key, now);
      if (action === 'close') closeNext();
      else if (action === 'previous') switchBy(-1);
      else if (action === 'next') switchBy(1);
      else if (action === 'delete') moveOpenPhoto(true);
      else if (action === 'mark') markWith(event.key);
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, []);

  // Also after a reload, and forward in the history.
  useEffect(() => {
    if (panel === 'edit') void startEditing(id);
  }, [panel, id]);
  const isLoaded = useStore(EditPart.store, ({ View }) => View !== null);
  const isEditing = panel === 'edit' && isLoaded;
  const isOnItsWay = useEditing(
    ({ photo, step, error }) => photo === id && (step !== 'idle' || error !== null),
  );
  const isNaming = useStore(albumQuestion, ({ asked }) => asked !== null);
  useEffect(() => {
    // Or the edit page would open under what someone is doing.
    if (isNaming || panel === 'albums') cancelEditing();
  }, [isNaming, panel]);
  const isDesktop = useIsDesktop();

  const back = useRef<HTMLButtonElement>(null);
  const place = useRef<HTMLElement>(null);
  useEffect(() => back.current?.focus(), []);
  useEffect(() => {
    if (isEditing) place.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [isEditing]);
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
  const isInAlbum = albumId !== null;
  const backName = panel ? '收起面板' : isInAlbum ? '回到相簿' : '回到圖庫';
  const obstacle = describeObstacle(opened);
  const actionButtons = (
    <div ref={actions} className={styles.actions} role="group" aria-label="這張照片">
      <button
        type="button"
        data-panel="edit"
        aria-pressed={isEditing}
        aria-disabled={obstacle !== null}
        title={obstacle ?? undefined}
        onClick={() => {
          if (obstacle) announce(obstacle);
          else if (isEditing) closeNext();
          else void startEditing(id);
        }}
      >
        <SlidersVertical {...ICON} />
        修圖
      </button>
      <button
        type="button"
        data-panel="info"
        aria-expanded={panel === 'info'}
        aria-controls="photo-panel"
        onClick={() => togglePanel('info')}
      >
        <Info {...ICON} />
        資訊
      </button>
      <button
        type="button"
        data-panel="albums"
        aria-expanded={panel === 'albums'}
        aria-controls="photo-panel"
        onClick={() => togglePanel('albums')}
      >
        <Images {...ICON} />
        相簿
      </button>
      <button
        type="button"
        data-panel="original"
        aria-expanded={only && panel !== 'original' ? undefined : panel === 'original'}
        aria-controls={only ? undefined : 'photo-panel'}
        onClick={() => {
          if (only && panel !== 'original') download.start(only);
          else togglePanel('original');
        }}
      >
        <Download {...ICON} />
        原檔
      </button>
      {!isEditing && (
        <button type="button" onClick={() => moveOpenPhoto(true)}>
          <Trash2 {...ICON} />
          刪除
        </button>
      )}
    </div>
  );
  const marks = marksOf(list, id);
  const isSwitching = useEditing(isUnderWay);
  const isViewSwitching = useViewing((viewing) => viewing.photo === id && isUnderWay(viewing));
  const hasState = isEditing ? isSwitching : isOnItsWay || isViewSwitching;
  const editState = (
    <div className={styles.states} data-stacked={hasState || undefined}>
      {isViewSwitching && !isEditing && !isOnItsWay ? <ViewState /> : <EditState id={id} />}
      <div className={styles.hints}>
        {!isEditing && <TooLateHint />}
        {!isEditing && <MarkHint />}
        {/* What was asked for comes first. */}
        {!hasState && <UpdateHint />}
      </div>
    </div>
  );
  if (isEditing) {
    return (
      <section ref={place} className={styles.editing} aria-label="照片">
        <Later
          part={EditPart}
          props={{
            id,
            isDesktop,
            picture: photo && (
              <Slide
                key={photo.id}
                photo={photo}
                position={0}
                image={viewed?.image ?? opened?.image ?? null}
                onBroken={onBroken}
              />
            ),
            state: editState,
            actions: actionButtons,
            hasPrevious: slides.previous !== null,
            hasNext: slides.next !== null,
            onSwitch: switchBy,
          }}
        />
      </section>
    );
  }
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
          {isCounted && list && index >= 0 && (
            <small>{`${(index + 1).toLocaleString('en-US')} / ${list.length.toLocaleString('en-US')}`}</small>
          )}
        </h1>
      </header>
      <PhotoStage
        photo={photo}
        previous={withoutBroken(slides.previous)}
        next={withoutBroken(slides.next)}
        opened={allOpened}
        image={viewed?.image ?? null}
        flag={isInTrash ? null : marks && marks.flag}
        onSwitch={switchBy}
        onFlag={(flag) => marking.mark([id], { flag })}
        onBroken={onBroken}
      />
      <div className={styles.thumbs}>
        <ViewedFileThumbs id={id} />
      </div>
      {!hasState && !viewed && (
        <PreviewState photo={photo} opened={opened} isLocal={local.has(id)} onRetry={retry} />
      )}
      {editState}
      {isInTrash ? (
        <Later part={TrashActions} props={{ id }} />
      ) : (
        <>
          <MarkBar marks={marks} onMark={(marks) => marking.mark([id], marks)} />
          {actionButtons}
        </>
      )}
      {panel === 'info' && <InfoPanel takenAt={takenAt} opened={opened} />}
      {panel === 'albums' && (
        <Later
          part={PhotoAlbumPanel}
          props={{ id }}
          fallback={
            <section className={styles.panel} id="photo-panel" aria-label="相簿">
              <p role="status">載入中…</p>
            </section>
          }
          onClose={closeNext}
        />
      )}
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

/** Another file is on its way, or did not come. */
const isUnderWay = ({ switching, refused }: Pick<EditStatus, 'switching' | 'refused'>) =>
  switching !== null || refused !== null;

/** Below a photo that is only looked at. */
function ViewedFileThumbs({ id }: { id: string }) {
  // What it looks at when nobody has chosen depends on these.
  useOpened();
  useOwnLooks(id);
  const current = useViewing(({ photo }) => (photo === id ? viewer.current : null));
  const next = useViewing(({ switching }) => switching?.hash ?? null);
  const switchTo = (hash: string) => {
    const { step, error } = editing.get();
    if (step !== 'idle' || error) {
      // It would open the last file.
      cancelEditing();
      editing.set({ error: null });
    }
    viewer.switchTo(hash);
  };
  return <FileThumbs {...{ id, current, next }} onSwitch={switchTo} />;
}

/** How far another file is on its way to the screen, or why it did not come. */
function ViewState() {
  const { switching, refused } = useViewing((viewing) => viewing);
  return (
    <WayState
      progress={switching}
      code={refused?.code ?? null}
      offline="沒有網路，不能看這個檔案"
      onCancel={viewer.cancel}
      onRetry={() => refused && viewer.switchTo(refused.hash)}
      isClosable
    />
  );
}

/** How far the original is on its way to the editor, or why it did not come. */
function EditState({ id }: { id: string }) {
  const status = useEditing((status) => status);
  if (status.photo !== id) return null;
  const { switching, refused, step, error } = status;
  return (
    <WayState
      progress={switching ?? status}
      code={refused?.code ?? (step === 'idle' ? error : null)}
      offline="沒有網路，不能下載原檔"
      onCancel={cancelEditing}
      onRetry={() => (refused ? switchFile(refused.hash) : void retryEditing(id))}
      isClosable={refused !== null}
    />
  );
}

interface WayProps {
  progress: Pick<EditStatus, 'step' | 'done' | 'all'> | null;
  /** Why it did not come. */
  code: ErrorCode | null;
  /** What that means without a network. */
  offline: string;
  onCancel: () => void;
  onRetry: () => void;
  isClosable: boolean;
}

function WayState({ progress, code, offline, onCancel, onRetry, isClosable }: WayProps) {
  const text = progress && describeEditing(progress);
  const isDownloading = progress?.step === 'downloading';
  return (
    <>
      {progress && text && (
        <div
          key={progress.step}
          className={`${styles.state} ${styles.wait}`}
          data-step={progress.step}
        >
          <p role={isDownloading ? undefined : 'status'}>{text}</p>
          <button type="button" onClick={onCancel}>
            取消
          </button>
          {isDownloading && <ProgressBar name="下載原檔" done={progress.done} all={progress.all} />}
        </div>
      )}
      {code && (
        <div className={styles.state} role="alert">
          <CircleAlert {...ICON} />
          <p>{code === 'OFFLINE' ? offline : describeError(code)}</p>
          <button type="button" onClick={onRetry}>
            再試一次
          </button>
          {isClosable && (
            <button type="button" aria-label="關閉" title="關閉" onClick={onCancel}>
              <X {...ICON} />
            </button>
          )}
        </div>
      )}
    </>
  );
}

interface StateProps {
  photo: StagePhoto | null;
  opened: Opened | undefined;
  isLocal: boolean;
  onRetry: () => void;
}

function PreviewState({ photo, opened, isLocal, onRetry }: StateProps) {
  const status = describePreview(photo, opened, isLocal);
  // Always there, or screen readers would not say what appears in it.
  return (
    <div role="status" className={styles.states}>
      {status?.isLoading && (
        <div key="loading" className={`${styles.state} ${styles.loading}`}>
          <p>{status.text}</p>
        </div>
      )}
      {status && !status.isLoading && (
        <div key="missing" className={styles.state}>
          <CircleAlert {...ICON} />
          <p>{status.text}</p>
          <button type="button" onClick={onRetry}>
            再試一次
          </button>
        </div>
      )}
    </div>
  );
}
