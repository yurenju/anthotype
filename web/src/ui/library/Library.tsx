import { CircleAlert, CircleCheck, CloudOff, Menu as MenuIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppError } from '../../../../shared/errors.ts';
import { cloud } from '../../cloud/api.ts';
import { describeError, ERROR_TEXTS } from '../../errors.ts';
import { withImporter } from '../../import/load.ts';
import { useImports } from '../../import/status.ts';
import { address, useIsInTrash, useOpenPhoto } from '../../library/address.ts';
import { describeAmount } from '../../library/dates.ts';
import { eraseQuestion } from '../../library/erase-question.ts';
import { isFiltering } from '../../library/filter.ts';
import type { ThumbnailSize } from '../../library/layout.ts';
import { library, useLibrary } from '../../library/library.ts';
import { deletes, isTyping, marking } from '../../library/marks.ts';
import { markWithKey, moveSelected, selection, useSelection } from '../../library/selecting.ts';
import { shown, useShown } from '../../library/showing.ts';
import { useStore } from '../../store.ts';
import { useSyncing } from '../../sync/status.ts';
import { ICON } from '../icon.ts';
import { CloudButton } from '../import/CloudButton.tsx';
import { ImportButton } from '../import/ImportButton.tsx';
import { laterPart } from '../later-part.ts';
import { Later } from '../Later.tsx';
import { useIsDesktop } from '../use-is-desktop.ts';
import { versions } from '../VersionRow.tsx';
import { FilterBar } from './FilterBar.tsx';
import { FilterButton } from './FilterButton.tsx';
import { MarkHint } from './MarkHint.tsx';
import { OnePhoto, TrashActions } from './OnePhoto.tsx';
import { PhotoGrid } from './PhotoGrid.tsx';
import { SelectionBar, SelectionFoot, SelectionStatus, StarPanel } from './Selecting.tsx';
import { TooLateHint } from './TooLateHint.tsx';
import { UpdateHint } from './UpdateHint.tsx';
import importStyles from '../import/import.module.css';
import barStyles from '../TopBar.module.css';
import styles from './library.module.css';

// The popups need as much code as everything else here, so it comes after the
// first thumbnails.
const LibraryMenu = laterPart(async () => (await import('./LibraryMenu.tsx')).LibraryMenu);

const Versions = laterPart(async () => (await import('./Versions.tsx')).Versions);

const EarlierPhotos = laterPart(async () => (await import('./EarlierPhotos.tsx')).EarlierPhotos);

const TrashBar = laterPart(async () => (await import('./Trash.tsx')).TrashBar);
const TrashNote = laterPart(async () => (await import('./Trash.tsx')).TrashNote);
const TrashFoot = laterPart(async () => (await import('./Trash.tsx')).TrashFoot);
const NothingInTrash = laterPart(async () => (await import('./Trash.tsx')).NothingInTrash);
const ErasePhotos = laterPart(async () => (await import('./ErasePhotos.tsx')).ErasePhotos);

// The same goes for imports, until someone wants one.
const Confirm = laterPart(async () => (await import('../import/Confirm.tsx')).Confirm);
const cancelImport = () => void withImporter((importer) => importer.cancel());

const SIZE = 'library-size';
const readSize = (): ThumbnailSize => {
  const saved = localStorage.getItem(SIZE);
  return saved === 'small' || saved === 'large' ? saved : 'medium';
};

export function Library() {
  const isDesktop = useIsDesktop();
  const [size, setSize] = useState(readSize);
  const photos = useLibrary(({ list, missing }) =>
    list ? missing.reduce((sum, [, amount]) => sum + amount, list.length) : null,
  );
  const isFiltered = useShown(({ filter }) => isFiltering(filter));
  const isEmpty = useShown(({ list }) => !list?.length);
  const isSelecting = useSelection((state) => state.mask !== null);
  const open = useOpenPhoto();
  const isInTrash = useIsInTrash();
  const hasTrash = useLibrary(({ trash }) => trash.length > 0);
  const erasing = useStore(eraseQuestion, ({ ids }) => ids);
  const isConfirming = useImports((status) => status.confirming);
  // Photos may wait on this device. Until that is known, it only looks empty.
  const isQueueKnown = useImports(({ uploading, problem }) => (uploading ?? problem) !== null);
  const hasUnknown = useSyncing(({ problems }) => [...problems.values()].includes('FILE_UNKNOWN'));
  const asksForVersion = useStore(versions, (state) => state.open !== null);
  const isCovered = open !== null || isConfirming;

  useEffect(() => {
    const parts = [
      LibraryMenu,
      StarPanel,
      TrashBar,
      TrashFoot,
      TrashNote,
      NothingInTrash,
      ErasePhotos,
    ];
    void library.afterFirstScreen.then(() => parts.forEach((part) => void part.load()));
    void library.afterFirstScreen.then(TrashActions.load);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey)) return;
      if (event.shiftKey || event.altKey || event.defaultPrevented || isTyping(event)) return;
      // The question for the passkey is over everything, and steps have their own undo.
      if (cloud.get().expired || address.get().panel === 'edit' || isConfirming) return;
      if (eraseQuestion.get().ids) return;
      if (marking.undo()) event.preventDefault();
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, [isConfirming]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (cloud.get().expired || event.defaultPrevented || isTyping(event)) return;
      if (isCovered || asksForVersion || eraseQuestion.get().ids) return;
      if (event.altKey || event.shiftKey || event.repeat) return;
      const isInDialog = (event.target as Element).closest?.('[role="dialog"]');
      const { mask, amount } = selection.state;
      if (event.ctrlKey || event.metaKey) {
        const photos = shown.state.list?.length ?? 0;
        if (event.key.toLowerCase() !== 'a' || isInDialog || photos === 0) return;
        event.preventDefault();
        if (!mask) selection.start();
        if (amount < photos) selection.pickAll();
      } else if (event.key === 'Escape') {
        if (mask && !isInDialog) selection.stop();
      } else if (!address.get().isInTrash) {
        if (deletes(event)) moveSelected(true);
        else markWithKey(event.key);
      }
    };
    addEventListener('keydown', onKeyDown);
    return () => removeEventListener('keydown', onKeyDown);
  }, [isCovered, asksForVersion]);

  const top = useRef<HTMLDivElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  // What was pressed may be gone, and a keyboard would start at the top again.
  const wasSelecting = useRef(false);
  useEffect(() => {
    if (wasSelecting.current === isSelecting) return;
    wasSelecting.current = isSelecting;
    if (document.activeElement !== document.body) return;
    const start = startButton.current;
    (start && !start.disabled ? start : top.current?.querySelector('button'))?.focus();
  }, [isSelecting]);
  useEffect(() => (isInTrash ? library.watchDays() : undefined), [isInTrash]);
  const wasInTrash = useRef(isInTrash);
  useEffect(() => {
    if (wasInTrash.current === isInTrash) return;
    wasInTrash.current = isInTrash;
    // The menu is the last one, and it is where the trash was opened.
    const buttons = [...(top.current?.querySelectorAll('button') ?? [])];
    buttons.at(isInTrash ? 0 : -1)?.focus();
  }, [isInTrash]);

  const filterPlace = useRef<HTMLSpanElement>(null);
  const clearFilter = useCallback(() => {
    shown.clearFilter();
    // What was pressed goes away.
    (filterPlace.current ?? top.current)?.querySelector('button')?.focus();
  }, []);

  return (
    <div className={styles.library}>
      <div ref={top} inert={isCovered}>
        {isSelecting ? (
          <SelectionBar />
        ) : isInTrash ? (
          <Later part={TrashBar} props={{ startButton }} />
        ) : (
          <header className={barStyles.bar}>
            <h1 className={styles.title}>
              圖庫
              {/* The line below says how many match. */}
              {photos && !isFiltered ? <small>{describeAmount(photos)}</small> : null}
            </h1>
            <span className={barStyles.gap} />
            <Problem />
            {photos ? <FilterButton place={filterPlace} /> : null}
            {photos ? (
              <button
                type="button"
                className={barStyles.button}
                disabled={isEmpty}
                ref={startButton}
                onClick={() => selection.start()}
              >
                <CircleCheck {...ICON} />
                選取
              </button>
            ) : null}
            <CloudButton />
            <ImportButton />
            <MenuButton
              size={size}
              onSize={(size) => {
                localStorage.setItem(SIZE, size);
                setSize(size);
              }}
            />
          </header>
        )}
        {photos && !isInTrash ? <FilterBar onClear={clearFilter} /> : null}
        {isInTrash && hasTrash ? <Later part={TrashNote} props={{}} /> : null}
      </div>
      {isInTrash ? (
        hasTrash ? (
          <PhotoGrid
            key="trash"
            {...{ size, isDesktop, isCovered, isInTrash }}
            onClearFilter={clearFilter}
          />
        ) : (
          <Later part={NothingInTrash} props={{}} />
        )
      ) : photos ? (
        <PhotoGrid {...{ size, isDesktop, isCovered }} onClearFilter={clearFilter} />
      ) : (
        <Nothing isLoaded={photos === 0 && isQueueKnown} />
      )}
      {isSelecting &&
        !isCovered &&
        (isInTrash ? <Later part={TrashFoot} props={{}} /> : <SelectionFoot />)}
      <SelectionStatus />
      {!isCovered && (
        <div className={styles.notes}>
          {hasUnknown && !isInTrash && (
            <Later part={EarlierPhotos} props={{}} problem={() => null} />
          )}
          <TooLateHint className={styles.update} />
          <MarkHint className={styles.update} />
          <UpdateHint className={styles.update} />
        </div>
      )}
      {open !== null && <OnePhoto id={open} />}
      {isConfirming && <Later part={Confirm} props={{}} onClose={cancelImport} />}
      {asksForVersion && (
        <Later part={Versions} props={{}} onClose={() => versions.set({ open: null })} />
      )}
      {erasing && (
        <Later
          part={ErasePhotos}
          props={{ ids: erasing }}
          onClose={() => eraseQuestion.set({ ids: null })}
        />
      )}
      <Message />
    </div>
  );
}

/** It forgets that someone wanted the menu when it leaves together with the bar. */
function MenuButton(props: { size: ThumbnailSize; onSize: (size: ThumbnailSize) => void }) {
  const [wanted, setWanted] = useState(false);
  const button = (
    <button
      type="button"
      className={barStyles.button}
      aria-haspopup="dialog"
      onClick={() => setWanted(true)}
    >
      <MenuIcon {...ICON} />
      選單
    </button>
  );
  if (!wanted) return button;
  return (
    <Later part={LibraryMenu} props={props} fallback={button} onClose={() => setWanted(false)} />
  );
}

/** What has just been done, for a moment. */
function Message() {
  const message = useImports(({ message, confirming }) => (confirming ? null : message));
  return (
    <div className={importStyles.toast} role="status">
      {message}
    </div>
  );
}

/** The photos on the screen may be old. Pressing it tries again. */
function Problem() {
  const error = useLibrary((state) => (state.list?.length ? state.error : null));
  // Always there, or screen readers would not say what appears in it.
  return (
    <div role="status" className={styles.problem}>
      {error && <TryAgain error={error} />}
    </div>
  );
}

function TryAgain({ error }: { error: AppError }) {
  const isOffline = error.code === 'OFFLINE';
  const Icon = isOffline ? CloudOff : CircleAlert;
  return (
    <button
      type="button"
      className={barStyles.button}
      title={describeError(error.code)}
      onClick={library.refresh}
    >
      <Icon {...ICON} />
      {isOffline ? '沒有連線' : '沒有更新'}
    </button>
  );
}

/** Instead of the photos. */
function Nothing({ isLoaded }: { isLoaded: boolean }) {
  const error = useLibrary((state) => state.error);
  if (error) {
    const { title, text } = ERROR_TEXTS[error.code];
    return (
      <main className={styles.message} role="alert">
        <CircleAlert {...ICON} />
        <h2>{title}</h2>
        <p>{text}</p>
        <button type="button" className={styles.primary} onClick={library.refresh}>
          再試一次
        </button>
      </main>
    );
  }
  if (!isLoaded) {
    return (
      <main className={styles.message}>
        <p role="status">載入中…</p>
      </main>
    );
  }
  return (
    <main className={styles.message}>
      <h2>還沒有照片</h2>
      <p>匯入第一批照片，原檔會備份到你的雲端，並依日期出現在這裡。</p>
      <ImportButton isMain className={styles.primary} />
    </main>
  );
}
