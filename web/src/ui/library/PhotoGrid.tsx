import { type RefObject, useEffect, useRef, useState } from 'react';
import { openPhoto, useOpenPhoto } from '../../library/address.ts';
import { isFiltering } from '../../library/filter.ts';
import { Grid } from '../../library/grid.ts';
import type { Anchor, ThumbnailSize } from '../../library/layout.ts';
import { library, useLibrary } from '../../library/library.ts';
import { selection, useSelection } from '../../library/selecting.ts';
import { useShown } from '../../library/showing.ts';
import { GridIcons } from './GridIcons.tsx';
import { YearRail } from './YearRail.tsx';
import filterStyles from './filter.module.css';
import styles from './library.module.css';

interface Props {
  size: ThumbnailSize;
  isDesktop: boolean;
  /** By something that hides it completely, such as one photo. */
  isCovered: boolean;
  /** The trash and each album have a grid of their own. */
  isInTrash?: boolean;
  /** The id of the open album. */
  album?: string | null;
  /** Someone chooses photos for an album. That begins at the newest one. */
  isAdding?: boolean;
  onClearFilter: () => void;
}

/** Where someone was in the library, for when they come back from the trash. */
let place: Anchor | null = null;
/** The same in an album, for when they come back from choosing more photos for it. */
let albumPlace: { album: string; anchor: Anchor | null } | null = null;
export const forgetPlace = (): void => {
  place = null;
  albumPlace = null;
};

/** The shown photos by day. `Grid` draws them, this only tells it when something is new. */
export function PhotoGrid(props: Props) {
  const { size, isDesktop, isCovered, onClearFilter } = props;
  const { isInTrash = false, isAdding = false, album = null } = props;
  const isInAlbum = album !== null;
  const isAll = !isInTrash && !isInAlbum && !isAdding;
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [grid, setGrid] = useState<Grid | null>(null);
  const list = useShown((state) => state.list);
  const missing = useShown((state) => state.missing);
  const isFiltered = useShown(({ filter }) => isFiltering(filter));
  const isEmpty = isFiltered && list?.length === 0;
  const picked = useSelection((state) => state.mask);
  const local = useLibrary((state) => state.local);
  const error = useLibrary((state) => state.error);

  useEffect(() => {
    if (!scroller.current || !canvas.current) return;
    const grid = new Grid(scroller.current, canvas.current, {
      anchor: isAll ? place : albumPlace?.album === album ? albumPlace.anchor : null,
      thumbnailOf: (photo) => library.thumbnailOf(photo),
      hasFailed: (id) => library.state.local.get(id)?.state === 'failed',
      onOpen: openPhoto,
      onPick: (id, isRange) => selection.pick(id, isRange),
      onPickMany: (ids) => selection.pickMany(ids),
      onLoaded: () => library.firstScreenShown(),
      // It finds out whether the login has ended or the network is gone.
      onImageError: () =>
        void library.refresh().then(() => {
          if (!library.state.error) grid.retry();
        }),
    });
    setGrid(grid);
    return () => {
      const left = grid.destroy();
      if (isAll) place = left;
      if (album !== null) albumPlace = { album, anchor: left };
    };
  }, [isAll, isAdding, album]);

  useEffect(() => {
    if (list) grid?.show({ list, missing, size, isDesktop, picked, isInTrash });
    // Without a new list, only the circles are drawn again, see below.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [grid, list, missing, local, size, isDesktop, isInTrash]);

  useEffect(() => grid?.pick(picked), [grid, picked]);

  useEffect(() => {
    if (!error) grid?.retry();
  }, [grid, error]);

  // Whichever photo was open last, it is where someone wants to go on.
  const open = useOpenPhoto();
  const last = useRef<{ id: string; takenAt: number; group: number | null } | null>(null);
  const clear = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const index = open === null ? -1 : (list?.indexOf(open) ?? -1);
    if (open) {
      // Until when it was there, if someone has deleted it in the meantime.
      const takenAt = list?.takenAt[index] ?? last.current?.takenAt ?? Number.POSITIVE_INFINITY;
      const group = list?.groups?.[index] ?? last.current?.group ?? null;
      last.current = { id: open, takenAt, group };
    } else if (last.current && list) {
      const { id, takenAt, group } = last.current;
      last.current = null;
      // It may not match the filter anymore.
      const index = list.closestTo(id, takenAt, group);
      if (index >= 0) grid?.reveal(list.id(index));
      else clear.current?.focus();
    }
  }, [grid, open, list]);

  return (
    <div className={styles.photos} inert={isCovered}>
      <GridIcons />
      <main
        ref={scroller}
        className={styles.scroller}
        aria-label={
          isInTrash
            ? '垃圾桶裡的照片'
            : isFiltered
              ? '符合過濾的照片'
              : isInAlbum
                ? '相簿裡的照片'
                : '所有照片'
        }
      >
        <div ref={canvas} className={styles.canvas} />
      </main>
      {isEmpty && <NoMatches button={clear} isInAlbum={isInAlbum} onClear={onClearFilter} />}
      {grid && <YearRail grid={grid} isDesktop={isDesktop} />}
    </div>
  );
}

/** Instead of the photos, of which there are some. */
function NoMatches(props: {
  button: RefObject<HTMLButtonElement | null>;
  isInAlbum: boolean;
  onClear: () => void;
}) {
  const isComplete = useShown((state) => state.isComplete);
  return (
    <section className={`${styles.message} ${filterStyles.nothing}`} aria-label="沒有照片">
      <h2>{isComplete ? '沒有符合的照片' : '還沒有找到符合的照片'}</h2>
      <p>
        {isComplete
          ? `${props.isInAlbum ? '這本相簿' : '圖庫'}裡的照片都不符合現在的過濾。`
          : '清單還沒下載完，其他的照片可能符合。'}
      </p>
      <button ref={props.button} type="button" className={styles.primary} onClick={props.onClear}>
        清除過濾
      </button>
    </section>
  );
}
