import { clamp } from './clamp.ts';
import { boxOf, rotate } from './crop.ts';
import type { Crop, MaskShape, Place } from './params.ts';
import type { Point, Size, View } from './view.ts';

/** Between places on the photo, which masks have, and the stage. */
export interface Placing {
  toStage: (place: Place) => Point;
  toPhoto: (point: Point) => Place;
  /** CSS pixels of the long side of the photo. */
  longSide: number;
}

/**
 * `photo` is the size of the upright photo before the crop, and `fitted` that of
 * the picture on the stage at scale 1.
 */
export function placing(
  crop: Crop,
  photo: Size,
  { view, fitted }: { view: View; fitted: Size },
): Placing {
  const box = boxOf(crop, photo);
  const { width, height } = photo;
  const scale = (fitted.width * view.scale) / box.width;
  const mirror = crop.flip ? -1 : 1;
  return {
    toStage: ([x, y]) => {
      const flipped = { x: (x - 0.5) * width * mirror, y: (y - 0.5) * height };
      const turned = rotate(flipped, crop.turns * 90);
      const shown = rotate({ x: turned.x - box.x, y: turned.y - box.y }, crop.angle);
      return { x: view.x + shown.x * scale, y: view.y + shown.y * scale };
    },
    toPhoto: (point) => {
      const shown = { x: (point.x - view.x) / scale, y: (point.y - view.y) / scale };
      const inBox = rotate(shown, -crop.angle);
      const flipped = rotate({ x: inBox.x + box.x, y: inBox.y + box.y }, -crop.turns * 90);
      return [(flipped.x * mirror) / width + 0.5, flipped.y / height + 0.5];
    },
    longSide: Math.max(width, height) * scale,
  };
}

/** How a new gradient lies in the picture: from above the middle to a bit below it. */
export function firstLinear(crop: Crop, photo: Size): Pick<MaskShape, 'from' | 'to'> {
  const { width, height } = boxOf(crop, photo);
  const view = { scale: 1, x: 0, y: 0 };
  const { toPhoto } = placing(crop, photo, { view, fitted: { width, height } });
  return { from: toPhoto({ x: 0, y: -0.3 * height }), to: toPhoto({ x: 0, y: 0.06 * height }) };
}

export const middleOf = ({ from, to }: Pick<MaskShape, 'from' | 'to'>): Place => [
  (from[0] + to[0]) / 2,
  (from[1] + to[1]) / 2,
];

/** What of a gradient is dragged: the point in the middle, one at an end, or the line through it. */
export type LinearHandle = 'middle' | 'from' | 'to' | 'fromLine' | 'toLine';

const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const length = ({ x, y }: Point): number => Math.hypot(x, y);
export const distance = (a: Point, b: Point): number => length(minus(a, b));

/** The handle at a place of the stage. `reach` is how far a point can be taken from. */
export function hitLinear(
  at: Point,
  { from, to }: MaskShape,
  { toStage }: Placing,
  reach: number,
): LinearHandle | null {
  const [start, end] = [toStage(from), toStage(to)];
  const middle = toStage(middleOf({ from, to }));
  const points = [
    // Between points that are close together, the ends are easier to miss.
    ['from', distance(at, start) - 2],
    ['to', distance(at, end) - 2],
    ['middle', distance(at, middle)],
  ] as const;
  const [nearest] = points.toSorted((a, b) => a[1] - b[1]);
  if (nearest && nearest[1] < reach) return nearest[0];
  const line = minus(end, start);
  const between = Math.max(length(line), 1e-6);
  const offset = minus(at, start);
  const along = (offset.x * line.x + offset.y * line.y) / between;
  // Leaves something between the lines, to move the photo.
  const near = Math.min(reach, between * 0.3);
  if (Math.abs(along) < near) return 'fromLine';
  return Math.abs(along - between) < near ? 'toLine' : null;
}

/** A gradient is never shorter than this share of the long side of the photo. */
const SHORTEST = 0.012;
/** Degrees from level or upright where the direction snaps. */
const SNAP = 2.5;

/** The end of a line from `fixed` to `at`, on the stage. */
function snapped(fixed: Point, at: Point, shortest: number): Point {
  const line = minus(at, fixed);
  const degrees = (Math.atan2(line.y, line.x) * 180) / Math.PI;
  const straight = Math.round(degrees / 90) * 90;
  const direction = rotate(
    { x: 1, y: 0 },
    Math.abs(degrees - straight) < SNAP ? straight : degrees,
  );
  const long = Math.max(length(line), shortest);
  return { x: fixed.x + direction.x * long, y: fixed.y + direction.y * long };
}

/** Moves a handle of a gradient by as much as the pointer has moved on the stage. */
export function dragLinear(
  shape: MaskShape,
  handle: LinearHandle,
  by: Point,
  { toStage, toPhoto, longSide }: Placing,
): MaskShape {
  const shortest = longSide * SHORTEST;
  const { from, to } = shape;
  const [start, end] = [toStage(from), toStage(to)];
  const moved = (point: Point, by: Point) => ({ x: point.x + by.x, y: point.y + by.y });
  if (handle === 'middle') {
    const middle = middleOf(shape);
    const wanted = toPhoto(moved(toStage(middle), by));
    // It stays on the photo, where it can be taken again, unless it was outside.
    const steps = ([0, 1] as const).map(
      (axis) =>
        clamp(wanted[axis], Math.min(middle[axis], 0), Math.max(middle[axis], 1)) - middle[axis],
    ) as [number, number];
    const place = ([x, y]: Place): Place => [x + steps[0], y + steps[1]];
    return { ...shape, from: place(from), to: place(to) };
  }
  if (handle === 'from')
    return { ...shape, from: toPhoto(snapped(end, moved(start, by), shortest)) };
  if (handle === 'to') return { ...shape, to: toPhoto(snapped(start, moved(end, by), shortest)) };
  const line = minus(end, start);
  const long = length(line);
  const direction = { x: line.x / long, y: line.y / long };
  const along = by.x * direction.x + by.y * direction.y;
  const step = (length: number) => ({ x: direction.x * length, y: direction.y * length });
  return handle === 'fromLine'
    ? { ...shape, from: toPhoto(moved(start, step(Math.min(along, long - shortest)))) }
    : { ...shape, to: toPhoto(moved(end, step(Math.max(along, shortest - long)))) };
}

/** Degrees that the lines of a gradient are turned on the screen. 0 fades downwards. */
export function lineAngle({ from, to }: MaskShape, { toStage }: Placing): number {
  const line = minus(toStage(to), toStage(from));
  const degrees = (Math.atan2(line.y, line.x) * 180) / Math.PI - 90;
  return Math.round(((degrees + 540) % 360) - 180);
}
