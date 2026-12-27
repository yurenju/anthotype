import { useEffect, useRef, useState } from 'react';
import { openPhoto, useOpenPhoto } from '../../library/address.ts';
import { Grid } from '../../library/grid.ts';
import type { ThumbnailSize } from '../../library/layout.ts';
import { library, useLibrary } from '../../library/library.ts';
import { GridIcons } from './GridIcons.tsx';
import { YearRail } from './YearRail.tsx';
import styles from './library.module.css';

interface Props {
  size: ThumbnailSize;
  isDesktop: boolean;
  /** By something that hides it completely, such as one photo. */
  isCovered: boolean;
}

/** All photos by day. `Grid` draws them, this only tells it when something is new. */
export function PhotoGrid({ size, isDesktop, isCovered }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [grid, setGrid] = useState<Grid | null>(null);
  const list = useLibrary((state) => state.list);
  const missing = useLibrary((state) => state.missing);
  const local = useLibrary((state) => state.local);
  const error = useLibrary((state) => state.error);

  useEffect(() => {
    if (!scroller.current || !canvas.current) return;
    const grid = new Grid(scroller.current, canvas.current, {
      thumbnailOf: (photo) => library.thumbnailOf(photo),
      hasFailed: (id) => library.state.local.get(id)?.state === 'failed',
      onOpen: openPhoto,
      onLoaded: () => library.firstScreenShown(),
      // It finds out whether the login has ended or the network is gone.
      onImageError: () =>
        void library.refresh().then(() => {
          if (!library.state.error) grid.retry();
        }),
    });
    setGrid(grid);
    return () => grid.destroy();
  }, []);

  useEffect(() => {
    if (list) grid?.show({ list, missing, size, isDesktop });
  }, [grid, list, missing, local, size, isDesktop]);

  useEffect(() => {
    if (!error) grid?.retry();
  }, [grid, error]);

  // Whichever photo was open last, it is where someone wants to go on.
  const open = useOpenPhoto();
  const last = useRef<{ id: string; index: number } | null>(null);
  useEffect(() => {
    const index = open === null ? -1 : (list?.indexOf(open) ?? -1);
    if (open) {
      // Where it was, when someone has deleted it in the meantime.
      last.current = { id: open, index: index < 0 ? (last.current?.index ?? 0) : index };
    } else if (last.current && list?.length) {
      const { id, index } = last.current;
      last.current = null;
      grid?.reveal(list.indexOf(id) < 0 ? list.id(Math.min(index, list.length - 1)) : id);
    }
  }, [grid, open, list]);

  return (
    <div className={styles.photos} inert={isCovered}>
      <GridIcons />
      <main ref={scroller} className={styles.scroller} aria-label="所有照片">
        <div ref={canvas} className={styles.canvas} />
      </main>
      {grid && <YearRail grid={grid} isDesktop={isDesktop} />}
    </div>
  );
}
