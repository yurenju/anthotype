import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { describeMonth } from '../../library/dates.ts';
import type { Grid } from '../../library/grid.ts';
import { yearsOf } from '../../library/layout.ts';
import { useStore } from '../../store.ts';
import styles from './YearRail.module.css';

/** The ends stay away from the corners of the screen. */
const EDGE = 0.02;
/** A library this short, in screens, needs no rail. */
const SHORT = 2;
const place = (progress: number) => `${(EDGE + (1 - 2 * EDGE) * progress) * 100}%`;
/** Half of the handle of the phone, which has to stay below the top bar. */
const placeHandle = (progress: number) =>
  `clamp(var(--half), ${place(progress)}, calc(100% - var(--half)))`;
/** Pixels between two years, so that their numbers do not touch. */
const DISTANCE = 22;

/** Drag it to get to another year. On a phone, the years only show meanwhile. */
export function YearRail({ grid, isDesktop }: { grid: Grid; isDesktop: boolean }) {
  const layout = useStore(grid.store, (view) => view.layout);
  const list = useStore(grid.store, (view) => view.list);
  const rail = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const [month, setMonth] = useState<number | null>(null);
  /** How far from the middle of the handle the finger has landed. */
  const drag = useRef<{ id: number; offset: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    const element = rail.current;
    if (!element) return;
    const resizes = new ResizeObserver(() => setHeight(element.clientHeight));
    resizes.observe(element);
    return () => resizes.disconnect();
  }, []);

  useEffect(() => {
    const update = () => {
      // Without React, because it happens in every frame.
      if (handle.current) handle.current.style.top = placeHandle(grid.progress);
      // Renders only when it is another month.
      setMonth(grid.month);
    };
    update();
    return grid.followScroll(update);
  }, [grid, layout]);

  const years = useMemo(() => {
    if (!layout || !list || !height) return [];
    // As far as it can be scrolled. The rail is as high as the screen of photos.
    const scrolled = Math.max(1, layout.height - height);
    let last = Number.NEGATIVE_INFINITY;
    return yearsOf(layout, list)
      .map(({ year, top }) => ({ year, progress: Math.min(1, top / scrolled) }))
      .filter(({ progress }) => {
        const y = progress * (1 - 2 * EDGE) * height;
        if (y - last < DISTANCE) return false;
        last = y;
        return true;
      });
  }, [layout, list, height]);

  const goTo = (event: PointerEvent, offset: number) => {
    const box = rail.current?.getBoundingClientRect();
    if (!box) return;
    const y = (event.clientY - offset - box.top) / box.height;
    grid.dragTo(Math.max(0, Math.min(1, (y - EDGE) / (1 - 2 * EDGE))));
  };
  const onPointerDown = (event: PointerEvent) => {
    if (drag.current || event.button !== 0) return;
    // Keeps getting the events when the finger leaves the rail.
    event.currentTarget.setPointerCapture(event.pointerId);
    const box = handle.current?.getBoundingClientRect();
    const middle = box ? box.top + box.height / 2 : event.clientY;
    const isOnHandle = handle.current?.contains(event.target as Node) ?? false;
    const offset = isOnHandle ? event.clientY - middle : 0;
    drag.current = { id: event.pointerId, offset };
    setIsDragging(true);
    if (!isOnHandle) goTo(event, 0);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (drag.current?.id === event.pointerId) goTo(event, drag.current.offset);
  };
  const onPointerEnd = (event: PointerEvent) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setIsDragging(false);
    grid.endDrag();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const moves: Record<string, () => void> = {
      ArrowDown: () => grid.goToMonth(1),
      ArrowRight: () => grid.goToMonth(1),
      ArrowUp: () => grid.goToMonth(-1),
      ArrowLeft: () => grid.goToMonth(-1),
      PageDown: () => grid.goToMonth(12),
      PageUp: () => grid.goToMonth(-12),
      Home: () => grid.goToEnd('newest'),
      End: () => grid.goToEnd('oldest'),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    move();
  };

  const isShort = !layout || !height || layout.height < SHORT * height;
  const text = month === null ? '' : describeMonth(month);
  return (
    <div
      ref={rail}
      className={`${styles.rail} ${isDesktop ? styles.desktop : styles.phone}`}
      data-dragging={isDragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      {!isShort && (
        <>
          <div aria-hidden="true">
            {years.map(({ year, progress }) => (
              <span key={year} className={styles.year} style={{ top: place(progress) }}>
                {year}
              </span>
            ))}
          </div>
          <div
            ref={handle}
            className={styles.handle}
            style={{ top: placeHandle(grid.progress) }}
            role="slider"
            tabIndex={0}
            aria-label="年月"
            aria-orientation="vertical"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(grid.progress * 100)}
            aria-valuetext={text}
            onKeyDown={onKeyDown}
          >
            {isDragging && <span className={styles.bubble}>{text}</span>}
          </div>
        </>
      )}
    </div>
  );
}
