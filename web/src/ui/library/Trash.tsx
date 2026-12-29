// The trash instead of the library. It loads after the first screen, so without
// a network it is there.
import { ArchiveRestore, ArrowLeft, CircleCheck, Trash2 } from 'lucide-react';
import type { RefObject } from 'react';
import { DAYS_IN_TRASH } from '../../../../shared/trash.ts';
import { ERROR_TEXTS } from '../../errors.ts';
import { announce } from '../../import/status.ts';
import { closeTrash } from '../../library/address.ts';
import { describeAmount, describeEnd } from '../../library/dates.ts';
import { useEraseObstacle } from '../../library/erase-obstacle.ts';
import { askToErase } from '../../library/erase-question.ts';
import { library, useLibrary } from '../../library/library.ts';
import { moveSelected, selection, useSelection } from '../../library/selecting.ts';
import { moveOpenPhoto } from '../../library/trash.ts';
import { ICON } from '../icon.ts';
import barStyles from '../TopBar.module.css';
import filterStyles from './filter.module.css';
import libraryStyles from './library.module.css';
import photoStyles from './one-photo.module.css';
import selectingStyles from './selecting.module.css';

interface EraseButtonProps {
  name: string;
  className?: string | undefined;
  isDisabled?: boolean;
  /** Only read when it is pressed. */
  ids: () => readonly string[];
}

/** It stays there without a network, because someone may wonder where it is. */
function EraseButton({ name, className, isDisabled = false, ids }: EraseButtonProps) {
  const obstacle = useEraseObstacle();
  return (
    <button
      type="button"
      className={className}
      disabled={isDisabled}
      aria-disabled={obstacle !== null || undefined}
      title={obstacle ?? undefined}
      onClick={() => (obstacle ? announce(obstacle) : askToErase(ids()))}
    >
      <Trash2 {...ICON} />
      {name}
    </button>
  );
}

const allIds = (): string[] => {
  const { trash } = library.state;
  return Array.from({ length: trash.length }, (_, index) => trash.id(index));
};

interface BarProps {
  startButton: RefObject<HTMLButtonElement | null>;
}

export function TrashBar({ startButton }: BarProps) {
  const photos = useLibrary(({ trash }) => trash.length);
  // Otherwise there are more than someone has seen.
  const isKnown = useLibrary((state) => state.isTrashKnown);
  return (
    <header className={barStyles.bar}>
      <button
        type="button"
        className={barStyles.icon}
        aria-label="回到圖庫"
        title="回到圖庫"
        onClick={closeTrash}
      >
        <ArrowLeft {...ICON} />
      </button>
      <h1 className={libraryStyles.title}>
        垃圾桶
        {photos > 0 && <small>{describeAmount(photos)}</small>}
      </h1>
      <span className={barStyles.gap} />
      {photos > 0 && (
        <>
          <button
            type="button"
            className={barStyles.button}
            ref={startButton}
            onClick={() => selection.start()}
          >
            <CircleCheck {...ICON} />
            選取
          </button>
          <EraseButton
            name="清空"
            className={barStyles.button}
            isDisabled={!isKnown}
            ids={allIds}
          />
        </>
      )}
    </header>
  );
}

/** Below the top bar, as long as there are photos. */
export function TrashNote() {
  return (
    <div className={filterStyles.bar} data-active>
      <p>時間到了會永久刪除，之後救不回來。</p>
    </div>
  );
}

/** What can be done with the selected photos. */
export function TrashFoot() {
  const isNothing = useSelection((state) => state.amount === 0);
  return (
    <footer className={selectingStyles.foot} role="group" aria-label="選到的照片">
      <button
        type="button"
        className={barStyles.button}
        disabled={isNothing}
        onClick={() => moveSelected(false)}
      >
        <ArchiveRestore {...ICON} />
        救回
      </button>
      <EraseButton
        name="永久刪除"
        className={barStyles.button}
        isDisabled={isNothing}
        ids={() => selection.ids}
      />
    </footer>
  );
}

/** How long the open photo stays, and what can be done with it. */
export function TrashActions({ id }: { id: string }) {
  const days = useLibrary(({ trash }) => trash.groups?.[trash.indexOf(id)]);
  return (
    <>
      <div className={photoStyles.marks}>
        {/* Room for it, before the list is there. */}
        <p>{days !== undefined && describeEnd(days)}</p>
      </div>
      <div className={photoStyles.actions} role="group" aria-label="這張照片">
        <button type="button" onClick={() => moveOpenPhoto(false)}>
          <ArchiveRestore {...ICON} />
          救回
        </button>
        <EraseButton name="永久刪除" ids={() => [id]} />
      </div>
    </>
  );
}

/** Instead of the photos. */
export function NothingInTrash() {
  const isKnown = useLibrary((state) => state.isTrashKnown);
  const error = useLibrary((state) => state.error);
  if (isKnown) {
    return (
      <main className={libraryStyles.message}>
        <h2>垃圾桶是空的</h2>
        <p>{`刪除的照片會在這裡留 ${DAYS_IN_TRASH} 天，可以再救回來。`}</p>
      </main>
    );
  }
  if (!error) {
    return (
      <main className={libraryStyles.message}>
        <p role="status">載入中…</p>
      </main>
    );
  }
  const { title, text } = ERROR_TEXTS[error.code];
  return (
    <main className={libraryStyles.message} role="alert">
      <h2>{title}</h2>
      <p>{text}</p>
      <button type="button" className={libraryStyles.primary} onClick={library.refresh}>
        再試一次
      </button>
    </main>
  );
}
