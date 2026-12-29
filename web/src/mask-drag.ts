import { clamp } from './clamp.ts';
import { boxOf, rotate } from './crop.ts';
import { inEllipse, newLinear, newRadial } from './masks.ts';
import type { Crop, LinearShape, MaskShape, Place, RadialShape } from './params.ts';
import { FITTED, type Point, type Size, type View } from './view.ts';

/** Between places on the photo, which masks have, and the stage. */
export interface Placing {
  toStage: (place: Place) => Point;
  toPhoto: (point: Point) => Place;
  photo: Size;
  /** Middle and size of the picture on the stage. */
  picture: Point & Size;
  zoom: number;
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
    photo,
    picture: { ...view, width: fitted.width * view.scale, height: fitted.height * view.scale },
    zoom: view.scale,
    longSide: Math.max(width, height) * scale,
  };
}

/** What is in the middle of the stage, and how large the photo is there. */
export interface Spot {
  place: Place;
  longSide: number;
}
export const spotOf = ({ toPhoto, longSide }: Placing): Spot => ({
  place: toPhoto({ x: 0, y: 0 }),
  longSide,
});
/** Looks at the same spot of another file of the photo, whose size and crop may differ. */
export function viewOf({ place, longSide }: Spot, crop: Crop, photo: Size, fitted: Size): View {
  const whole = placing(crop, photo, { view: FITTED, fitted });
  const scale = longSide / Math.max(whole.longSide, 1);
  const { x, y } = placing(crop, photo, { view: { ...FITTED, scale }, fitted }).toStage(place);
  return { scale, x: -x, y: -y };
}

/** The picture with one pixel of the photo in each of the stage. */
function pictureOf(crop: Crop, photo: Size): Size & Placing {
  const { width, height } = boxOf(crop, photo);
  const view = { scale: 1, x: 0, y: 0 };
  return { width, height, ...placing(crop, photo, { view, fitted: { width, height } }) };
}

/** How a new gradient lies in the picture: from above the middle to a bit below it. */
export function firstLinear(crop: Crop, photo: Size): Pick<LinearShape, 'from' | 'to'> {
  const { height, toPhoto } = pictureOf(crop, photo);
  return { from: toPhoto({ x: 0, y: -0.3 * height }), to: toPhoto({ x: 0, y: 0.06 * height }) };
}

/** The angle of an ellipse whose top is in the direction from its center to `top`. */
function angleTo(center: Place, top: Place, { width, height }: Size): number {
  const [x, y] = [(top[0] - center[0]) * width, (top[1] - center[1]) * height];
  return (Math.atan2(x, -y) * 180) / Math.PI;
}

/** How a new ellipse lies in the picture: a circle in the middle, with its top upwards. */
export function firstRadial(
  crop: Crop,
  photo: Size,
): Pick<RadialShape, 'center' | 'radius' | 'angle'> {
  const { width, height, longSide, toPhoto } = pictureOf(crop, photo);
  const center = toPhoto({ x: 0, y: 0 });
  const radius = (0.26 * Math.min(width, height)) / longSide;
  const angle = angleTo(center, toPhoto({ x: 0, y: -1 }), photo);
  return { center, radius: [radius, radius], angle };
}

/** How far a new part is moved sideways, for its point not to cover the one of its mask. */
const ASIDE = 0.28;

/** How a shape lies that is added to a mask or taken away from it. */
export function firstPart(
  kind: MaskShape['kind'],
  op: MaskShape['op'],
  main: MaskShape,
  crop: Crop,
  photo: Size,
): MaskShape {
  const { width, height, longSide, toPhoto, toStage } = pictureOf(crop, photo);
  const small = Math.min(width, height);
  if (kind === 'linear') {
    const x = ASIDE * small;
    const [from, to] = [toPhoto({ x, y: -0.36 * height }), toPhoto({ x, y: 0.12 * height })];
    return { ...newLinear(from, to), op };
  }
  const at = { x: 0, y: -0.15 * height };
  if (main.kind === 'radial') {
    // Still inside of the crop, when the mask is not.
    const middle = toStage(main.center);
    at.x = clamp(middle.x, -width / 2, width / 2);
    at.y = clamp(middle.y, -height / 2, height / 2);
  }
  // An ellipse that is added on top of another one changes nothing. One that is
  // taken away makes a ring.
  if (op === 'add' || main.kind === 'linear') at.x += (at.x > 0.1 * width ? -1 : 1) * ASIDE * small;
  const radius = (0.16 * small) / longSide;
  const { angle } = firstRadial(crop, photo);
  return { ...newRadial({ center: toPhoto(at), radius: [radius, radius], angle }), op };
}

/** The shapes of a mask a bit aside, so that a copy can be seen. */
export function movedAside(shapes: readonly MaskShape[], crop: Crop, photo: Size): MaskShape[] {
  const [main] = shapes;
  if (!main) return [];
  const { width, height, toPhoto, toStage } = pictureOf(crop, photo);
  const step = 0.05 * Math.min(width, height);
  const middle = toStage(middleOf(main));
  // Not out of the picture.
  const right = middle.x > 0.4 * width ? -step : step;
  const down = middle.y > 0.4 * height ? -step : step;
  const move = (place: Place): Place => {
    const { x, y } = toStage(place);
    return toPhoto({ x: x + right, y: y + down });
  };
  return shapes.map((shape) =>
    shape.kind === 'linear'
      ? { ...shape, from: move(shape.from), to: move(shape.to) }
      : { ...shape, center: move(shape.center) },
  );
}

export function middleOf(shape: MaskShape): Place {
  if (shape.kind === 'radial') return shape.center;
  const { from, to } = shape;
  return [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
}

/** What of a gradient is dragged: the point in the middle, one at an end, or the line through it. */
export type LinearHandle = 'middle' | 'from' | 'to' | 'fromLine' | 'toLine';

const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const length = ({ x, y }: Point): number => Math.hypot(x, y);
export const distance = (a: Point, b: Point): number => length(minus(a, b));

/** The handle at a place of the stage. `reach` is how far a point can be taken from. */
export function hitLinear(
  at: Point,
  shape: LinearShape,
  { toStage }: Placing,
  reach: number,
): LinearHandle | null {
  const [start, end] = [toStage(shape.from), toStage(shape.to)];
  const middle = toStage(middleOf(shape));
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

/** No shape gets smaller than this share of the long side of the photo. */
const SHORTEST = 0.012;
/** Degrees from level or upright where the direction snaps. */
const SNAP = 2.5;

const degreesOf = ({ x, y }: Point): number => (Math.atan2(y, x) * 180) / Math.PI;

function straightened(degrees: number): number {
  const straight = Math.round(degrees / 90) * 90;
  return Math.abs(degrees - straight) < SNAP ? straight : degrees;
}

/** The end of a line from `fixed` to `at`, on the stage. */
function snapped(fixed: Point, at: Point, shortest: number): Point {
  const line = minus(at, fixed);
  const direction = rotate({ x: 1, y: 0 }, straightened(degreesOf(line)));
  const long = Math.max(length(line), shortest);
  return { x: fixed.x + direction.x * long, y: fixed.y + direction.y * long };
}

const plus = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });

/** Where the middle of a shape is after moving it by this much on the stage. */
function movedMiddle(shape: MaskShape, by: Point, { toStage, toPhoto }: Placing): Place {
  const middle = middleOf(shape);
  const wanted = toPhoto(plus(toStage(middle), by));
  // It stays on the photo, where it can be taken again, unless it was outside.
  const inside = (axis: 0 | 1) =>
    clamp(wanted[axis], Math.min(middle[axis], 0), Math.max(middle[axis], 1));
  return [inside(0), inside(1)];
}

/** Moves a handle of a gradient by as much as the pointer has moved on the stage. */
export function dragLinear(
  shape: LinearShape,
  handle: LinearHandle,
  by: Point,
  place: Placing,
): LinearShape {
  const { toStage, toPhoto, longSide } = place;
  const shortest = longSide * SHORTEST;
  const { from, to } = shape;
  const [start, end] = [toStage(from), toStage(to)];
  if (handle === 'middle') {
    const [before, after] = [middleOf(shape), movedMiddle(shape, by, place)];
    const [x, y] = [after[0] - before[0], after[1] - before[1]];
    return { ...shape, from: [from[0] + x, from[1] + y], to: [to[0] + x, to[1] + y] };
  }
  if (handle === 'from')
    return { ...shape, from: toPhoto(snapped(end, plus(start, by), shortest)) };
  if (handle === 'to') return { ...shape, to: toPhoto(snapped(start, plus(end, by), shortest)) };
  const line = minus(end, start);
  const long = length(line);
  const direction = { x: line.x / long, y: line.y / long };
  const along = by.x * direction.x + by.y * direction.y;
  const step = (length: number) => ({ x: direction.x * length, y: direction.y * length });
  return handle === 'fromLine'
    ? { ...shape, from: toPhoto(plus(start, step(Math.min(along, long - shortest)))) }
    : { ...shape, to: toPhoto(plus(end, step(Math.max(along, shortest - long)))) };
}

/** Degrees that the lines of a gradient are turned on the screen. 0 fades downwards. */
export function lineAngle({ from, to }: LinearShape, { toStage }: Placing): number {
  const line = minus(toStage(to), toStage(from));
  return Math.round(((degreesOf(line) + 450) % 360) - 180);
}

/** What of an ellipse is dragged: its middle or inside, a point on its edge, or the one that turns it. */
export type RadialHandle = 'middle' | 'inside' | 'right' | 'bottom' | 'left' | 'top' | 'turn';

/** Degrees around the ellipse, clockwise. */
const SIDES = { right: 0, bottom: 90, left: 180, top: 270 } as const;
/** How far the point that turns an ellipse is from its top, in CSS pixels. */
const TURN_DISTANCE = 34;
/** Closer to the edge of the picture, it cannot be seen or taken anymore. */
const EDGE = 12;

/** How far it is from a point to the edge of the picture. Endless when it is outside. */
function toEdge(from: Point, direction: Point, { x, y, width, height }: Point & Size): number {
  const until = (at: number, step: number, size: number) => {
    if (Math.abs(at) > size / 2) return Number.POSITIVE_INFINITY;
    return (size / 2 - Math.sign(step) * at) / Math.max(Math.abs(step), 1e-6);
  };
  return Math.min(until(from.x - x, direction.x, width), until(from.y - y, direction.y, height));
}

/** How far the point that turns an ellipse is from its middle: inside if there is no room outside. */
function turnDistance(top: number, edge: number): number {
  const outside = top + TURN_DISTANCE;
  if (outside <= edge - EDGE) return outside;
  return Math.max(Math.min(edge - EDGE, top - TURN_DISTANCE), TURN_DISTANCE);
}

/** A place on the stage that is `share` of the way from the center to the edge. */
export function onEllipse(
  { center, radius, angle }: RadialShape,
  { toStage, photo }: Placing,
  degrees: number,
  share = 1,
): Point {
  const around = rotate({ x: share, y: 0 }, degrees);
  const { x, y } = rotate({ x: around.x * radius[0], y: around.y * radius[1] }, angle);
  const long = Math.max(photo.width, photo.height);
  return toStage([center[0] + (x * long) / photo.width, center[1] + (y * long) / photo.height]);
}

/** Where the points of an ellipse are on the stage. */
export function radialPoints(shape: RadialShape, place: Placing) {
  const on = (side: keyof typeof SIDES) => onEllipse(shape, place, SIDES[side]);
  const [middle, top] = [place.toStage(shape.center), on('top')];
  const up = minus(top, middle);
  const radius = Math.max(length(up), 1e-6);
  const direction = { x: up.x / radius, y: up.y / radius };
  const away = turnDistance(radius, toEdge(middle, direction, place.picture));
  const turn = plus(middle, { x: direction.x * away, y: direction.y * away });
  return { middle, right: on('right'), bottom: on('bottom'), left: on('left'), top, turn };
}

export function hitRadial(
  at: Point,
  shape: RadialShape,
  place: Placing,
  reach: number,
): RadialHandle | null {
  const points = Object.entries(radialPoints(shape, place)) as [RadialHandle, Point][];
  const [nearest] = points
    // In a small ellipse, the others are easier to miss than the middle.
    .map(([handle, point]) => ({
      handle,
      away: distance(at, point) - (handle === 'middle' ? 0 : 2),
    }))
    .toSorted((a, b) => a.away - b.away);
  if (nearest && nearest.away < reach) return nearest.handle;
  // It can cover the whole stage, where a mouse still has to move the photo.
  if (place.zoom > 1) return null;
  return length(inEllipse(shape, place.photo, place.toPhoto(at))) < 1 ? 'inside' : null;
}

/** An ellipse becomes a circle when its radii differ by less than this share. */
const ROUND = 0.035;

/** Moves a handle of an ellipse by as much as the pointer has moved on the stage. */
export function dragRadial(
  shape: RadialShape,
  handle: RadialHandle,
  by: Point,
  place: Placing,
): RadialShape {
  if (handle === 'middle' || handle === 'inside')
    return { ...shape, center: movedMiddle(shape, by, place) };
  const points = radialPoints(shape, place);
  const at = plus(points[handle], by);
  if (handle === 'turn') {
    const { middle } = points;
    const direction = rotate({ x: 1, y: 0 }, straightened(degreesOf(minus(at, middle))));
    const top = place.toPhoto(plus(middle, direction));
    return { ...shape, angle: angleTo(shape.center, top, place.photo) };
  }
  const { x, y } = inEllipse(shape, place.photo, place.toPhoto(at));
  const isWidth = handle === 'left' || handle === 'right';
  const [width, height] = shape.radius;
  const other = isWidth ? height : width;
  const outwards = handle === 'left' || handle === 'top' ? -1 : 1;
  const wanted = Math.max((isWidth ? x * width : y * height) * outwards, SHORTEST);
  const isRound = Math.abs(wanted - other) < Math.max(wanted, other) * ROUND;
  const radius = isRound ? other : wanted;
  return { ...shape, radius: isWidth ? [radius, height] : [width, radius] };
}

/** Degrees that an ellipse is turned on the screen, from -89 to 90. */
export function ellipseAngle(shape: RadialShape, place: Placing): number {
  const { middle, top } = radialPoints(shape, place);
  // Upside down looks the same.
  const turned = Math.round(degreesOf(minus(top, middle))) + 90;
  return turned - 180 * Math.ceil((turned - 90) / 180) || 0;
}

/** What a press on a shape has taken. */
export interface Grip {
  /** Lines and the inside give way to the points of other masks. */
  isPoint: boolean;
  cursor: 'move' | 'crosshair';
  /** What steps call it. */
  verb: string;
  /** The shape after the pointer has moved by this much, and what to tell the user. */
  drag: (by: Point) => { shape: MaskShape; note: string | null };
}

const LINEAR: Record<LinearHandle, Omit<Grip, 'drag'>> = {
  middle: { isPoint: true, cursor: 'move', verb: '移動' },
  from: { isPoint: true, cursor: 'crosshair', verb: '方向' },
  to: { isPoint: true, cursor: 'crosshair', verb: '方向' },
  fromLine: { isPoint: false, cursor: 'crosshair', verb: '範圍' },
  toLine: { isPoint: false, cursor: 'crosshair', verb: '範圍' },
};
const SIDE = { isPoint: true, cursor: 'crosshair', verb: '大小' } as const;
const RADIAL: Record<RadialHandle, Omit<Grip, 'drag'>> = {
  middle: { isPoint: true, cursor: 'move', verb: '移動' },
  inside: { isPoint: false, cursor: 'move', verb: '移動' },
  turn: { isPoint: true, cursor: 'crosshair', verb: '旋轉' },
  ...{ right: SIDE, bottom: SIDE, left: SIDE, top: SIDE },
};

const gripLinear = (shape: LinearShape, handle: LinearHandle, place: Placing): Grip => ({
  ...LINEAR[handle],
  drag: (by) => {
    const next = dragLinear(shape, handle, by, place);
    const isTurned = handle === 'from' || handle === 'to';
    return { shape: next, note: isTurned ? `${lineAngle(next, place)}°` : null };
  },
});

const gripRadial = (shape: RadialShape, handle: RadialHandle, place: Placing): Grip => ({
  ...RADIAL[handle],
  drag: (by) => {
    const next = dragRadial(shape, handle, by, place);
    if (handle === 'turn') return { shape: next, note: `${ellipseAngle(next, place)}°` };
    const isRound = RADIAL[handle] === SIDE && next.radius[0] === next.radius[1];
    return { shape: next, note: isRound ? '正圓' : null };
  },
});

/** What is at a place of the stage, if anything. `reach` is how far a point can be taken from. */
export function gripAt(at: Point, shape: MaskShape, place: Placing, reach: number): Grip | null {
  if (shape.kind === 'linear') {
    const handle = hitLinear(at, shape, place, reach);
    return handle && gripLinear(shape, handle, place);
  }
  const handle = hitRadial(at, shape, place, reach);
  return handle && gripRadial(shape, handle, place);
}

export const gripMiddle = (shape: MaskShape, place: Placing): Grip =>
  shape.kind === 'linear' ? gripLinear(shape, 'middle', place) : gripRadial(shape, 'middle', place);
