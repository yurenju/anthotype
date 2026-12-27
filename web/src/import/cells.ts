// Where the photos that someone has chosen stand. Only the rows near the screen
// exist, because a card can have thousands of photos.

/** Of the part that scrolls. */
export interface View {
  width: number;
  height: number;
  top: number;
}

/** On a computer, a cell and its gap are at least this wide. */
const COLUMN = 154;
const MORE_ROWS = 2;

export function layoutCells(amount: number, view: View, isDesktop: boolean) {
  const gap = isDesktop ? 4 : 2;
  const columns = isDesktop ? Math.max(1, Math.floor((view.width - gap) / COLUMN)) : 3;
  const side = (view.width - gap * (columns + 1)) / columns;
  const step = side + gap;
  const rows = Math.ceil(amount / columns);
  const first = Math.max(0, Math.floor(view.top / step) - MORE_ROWS);
  const last = Math.min(rows, Math.ceil((view.top + view.height) / step) + MORE_ROWS);
  return {
    side,
    /** Of all rows. */
    height: rows * step + gap,
    /** Which photos exist, without `end`. */
    start: first * columns,
    end: Math.min(amount, last * columns),
    placeOf: (index: number) => ({
      left: gap + (index % columns) * step,
      top: gap + Math.floor(index / columns) * step,
    }),
  };
}
