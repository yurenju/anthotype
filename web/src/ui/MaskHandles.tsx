import { useEditor } from '../app.ts';
import { middleOf, onEllipse, type Placing, radialPoints } from '../mask-drag.ts';
import { maskPlacing, partOf, useMaskEditing } from '../mask-editing.ts';
import { findMask } from '../masks.ts';
import type { LinearShape, Mask, MaskShape, RadialShape } from '../params.ts';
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
  const editing = useMaskEditing((state) => state);
  if (comparing || editing.tuning || !fitted.width) return null;
  const place = maskPlacing({ photo, params }, { view, fitted });
  const selected = findMask(params, editing.selected);
  return (
    <svg id="mask-handles" className={styles.handles} aria-hidden="true">
      {params.masks.map((mask) => {
        const [shape] = mask.shapes;
        if (!shape || mask === selected) return null;
        return <Pin key={mask.id} at={place.toStage(middleOf(shape))} />;
      })}
      {selected && <Selected mask={selected} part={partOf(selected, editing)} place={place} />}
    </svg>
  );
}

/** All shapes of a mask, joined by dots. Only one of them has handles. */
function Selected({ mask, part, place }: { mask: Mask; part: number; place: Placing }) {
  const middles = mask.shapes.map((shape) => place.toStage(middleOf(shape)));
  const [main, ...others] = middles;
  const shape = mask.shapes[part];
  const middle = middles[part];
  if (!shape || !middle || !main) return null;
  return (
    <>
      <g className={styles.faint}>
        {mask.shapes.map(
          (other, i) => other !== shape && <Outline key={i} shape={other} place={place} />,
        )}
      </g>
      {others.map(({ x, y }, i) => {
        const path = `M${main.x} ${main.y}L${x} ${y}`;
        return (
          <g key={i}>
            <path className={styles.dotsShadow} d={path} />
            <path className={styles.dots} d={path} />
          </g>
        );
      })}
      <Outline shape={shape} place={place} />
      <Handles shape={shape} place={place} />
      {middles.map(
        (at, i) =>
          i !== part && <Pin key={i} at={at} op={i > 0 ? mask.shapes[i]?.op : undefined} />,
      )}
      <circle className={styles.middle} cx={middle.x} cy={middle.y} r="9" />
      {part > 0 && <Sign at={middle} op={shape.op} isDark />}
    </>
  );
}

/** Where a shape begins and ends. Dashed where nothing is left of it. */
const Outline = ({ shape, place }: { shape: MaskShape; place: Placing }) =>
  shape.kind === 'linear' ? (
    <Edges shape={shape} place={place} />
  ) : (
    <Rings shape={shape} place={place} />
  );

function Edges({ shape, place }: { shape: LinearShape; place: Placing }) {
  const [from, to] = [place.toStage(shape.from), place.toStage(shape.to)];
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const along = {
    x: (-(to.y - from.y) / length) * ENDLESS,
    y: ((to.x - from.x) / length) * ENDLESS,
  };
  const across = ({ x, y }: Point) =>
    `M${x - along.x} ${y - along.y}L${x + along.x} ${y + along.y}`;
  return (
    <>
      <Line path={across(from)} isDashed={shape.invert} />
      <Line path={across(to)} isDashed={!shape.invert} />
    </>
  );
}

/** Lines that an ellipse is drawn with. */
const CORNERS = 72;

function Rings({ shape, place }: { shape: RadialShape; place: Placing }) {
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
    </>
  );
}

/** Everything that can be dragged, except for the middle. */
function Handles({ shape, place }: { shape: MaskShape; place: Placing }) {
  if (shape.kind === 'linear') {
    const [from, to] = [place.toStage(shape.from), place.toStage(shape.to)];
    return (
      <>
        <Line path={`M${from.x} ${from.y}L${to.x} ${to.y}`} />
        <Dot at={from} />
        <Dot at={to} />
      </>
    );
  }
  const { turn, right, bottom, left, top } = radialPoints(shape, place);
  return (
    <>
      <Line path={`M${top.x} ${top.y}L${turn.x} ${turn.y}`} />
      <circle className={styles.pin} cx={turn.x} cy={turn.y} r="7" />
      <Dot at={right} />
      <Dot at={bottom} />
      <Dot at={left} />
      <Dot at={top} />
    </>
  );
}

const Dot = ({ at: { x, y } }: { at: Point }) => (
  <circle className={styles.end} cx={x} cy={y} r="7" />
);

/** The middle of a shape that is not selected. */
const Pin = ({ at, op }: { at: Point; op?: MaskShape['op'] | undefined }) => (
  <>
    <circle className={styles.pin} cx={at.x} cy={at.y} r="8" />
    {op && <Sign at={at} op={op} />}
  </>
);

function Sign({ at, op, isDark }: { at: Point; op: MaskShape['op']; isDark?: boolean }) {
  const path = `M${at.x - 4} ${at.y}h8${op === 'add' ? `M${at.x} ${at.y - 4}v8` : ''}`;
  return <path className={isDark ? styles.darkSign : styles.sign} d={path} />;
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
