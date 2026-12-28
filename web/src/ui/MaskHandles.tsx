import { useEditor } from '../app.ts';
import { middleOf, onEllipse, type Placing, radialPoints } from '../mask-drag.ts';
import { maskPlacing, useMaskEditing } from '../mask-editing.ts';
import { findMask } from '../masks.ts';
import type { LinearShape, RadialShape } from '../params.ts';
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
      {selected?.kind === 'linear' && <Linear shape={selected} place={place} />}
      {selected?.kind === 'radial' && <Radial shape={selected} place={place} />}
    </svg>
  );
}

function Linear({ shape, place }: { shape: LinearShape; place: Placing }) {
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
      {/* Dashed where nothing is left of the mask. */}
      <Line path={across(from)} isDashed={shape.invert} />
      <Line path={across(to)} isDashed={!shape.invert} />
      <Line path={`M${from.x} ${from.y}L${to.x} ${to.y}`} />
      <Dot at={from} />
      <Dot at={to} />
      <circle className={styles.middle} cx={middle.x} cy={middle.y} r="9" />
    </>
  );
}

/** Lines that an ellipse is drawn with. */
const CORNERS = 72;

function Radial({ shape, place }: { shape: RadialShape; place: Placing }) {
  const { middle, turn, ...sides } = radialPoints(shape, place);
  const ring = (share: number) => {
    const points = Array.from({ length: CORNERS }, (_, i) => {
      const { x, y } = onEllipse(shape, place, (i * 360) / CORNERS, share);
      return `${x} ${y}`;
    });
    return `M${points.join('L')}Z`;
  };
  return (
    <>
      <Line path={ring(1)} isDashed={!shape.invert} />
      {/* Where the fading ends. */}
      {shape.softness > 0 && <Line path={ring(1 - shape.softness / 100)} isDashed={shape.invert} />}
      <Line path={`M${sides.top.x} ${sides.top.y}L${turn.x} ${turn.y}`} />
      <circle className={styles.pin} cx={turn.x} cy={turn.y} r="7" />
      {Object.entries(sides).map(([side, at]) => (
        <Dot key={side} at={at} />
      ))}
      <circle className={styles.middle} cx={middle.x} cy={middle.y} r="9" />
    </>
  );
}

const Dot = ({ at: { x, y } }: { at: Point }) => (
  <circle className={styles.end} cx={x} cy={y} r="7" />
);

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
