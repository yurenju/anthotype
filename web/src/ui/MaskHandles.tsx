import { useEditor } from '../app.ts';
import { middleOf, type Placing } from '../mask-drag.ts';
import { maskPlacing, useMaskEditing } from '../mask-editing.ts';
import { findMask } from '../masks.ts';
import type { MaskShape } from '../params.ts';
import type { Point } from '../view.ts';
import { useZoom } from '../zoom.ts';
import styles from './MaskHandles.module.css';

/** Lines are drawn this far, in both directions. */
const ENDLESS = 9999;

/**
 * What of the masks can be taken on the photo. Only shows it: the presses are for
 * use-photo-gestures.ts, which also zooms.
 */
export function MaskHandles() {
  const photo = useEditor((state) => state.photo);
  const params = useEditor((state) => state.params);
  const comparing = useEditor((state) => state.comparing);
  const view = useZoom((state) => state.view);
  const fitted = useZoom((state) => state.fitted);
  const id = useMaskEditing((state) => state.selected);
  const tuning = useMaskEditing((state) => state.tuning);
  if (comparing || tuning || !fitted.width) return null;
  const place = maskPlacing({ photo, params }, { view, fitted });
  const selected = findMask(params, id)?.shapes[0];
  return (
    <svg id="mask-handles" className={styles.handles} aria-hidden="true">
      {params.masks.map((mask) => {
        const [shape] = mask.shapes;
        if (!shape || shape === selected) return null;
        const { x, y } = place.toStage(middleOf(shape));
        return <circle key={mask.id} className={styles.pin} cx={x} cy={y} r="8" />;
      })}
      {selected && <Linear shape={selected} place={place} />}
    </svg>
  );
}

function Linear({ shape, place }: { shape: MaskShape; place: Placing }) {
  const [from, to] = [place.toStage(shape.from), place.toStage(shape.to)];
  const middle = place.toStage(middleOf(shape));
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const along = {
    x: (-(to.y - from.y) / length) * ENDLESS,
    y: ((to.x - from.x) / length) * ENDLESS,
  };
  const across = ({ x, y }: Point) =>
    `M${x - along.x} ${y - along.y}L${x + along.x} ${y + along.y}`;
  return (
    <>
      <Line path={across(from)} />
      {/* Dashed, because nothing is left of the mask there. */}
      <Line path={across(to)} isDashed />
      <Line path={`M${from.x} ${from.y}L${to.x} ${to.y}`} />
      <circle className={styles.end} cx={from.x} cy={from.y} r="7" />
      <circle className={styles.end} cx={to.x} cy={to.y} r="7" />
      <circle className={styles.middle} cx={middle.x} cy={middle.y} r="9" />
    </>
  );
}

/** White, with a dark one below it for bright photos. */
function Line({ path, isDashed = false }: { path: string; isDashed?: boolean }) {
  const dashes = isDashed ? '6 6' : undefined;
  return (
    <>
      <path className={styles.shadow} d={path} strokeDasharray={dashes} />
      <path className={styles.line} d={path} strokeDasharray={dashes} />
    </>
  );
}
