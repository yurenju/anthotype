import { clamp } from './clamp.ts';

/** Where the photo is on the stage. All lengths are CSS pixels. */
export interface View {
  /** 1 fits the whole photo. */
  scale: number;
  /** Center of the photo, from the center of the stage. */
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** From the center of the stage. */
export interface Point {
  x: number;
  y: number;
}

export const FITTED: View = { scale: 1, x: 0, y: 0 };
/** What every photo can be zoomed to. Large ones go on to 100%. */
export const MAX_SCALE = 8;
/** What a double tap zooms to in the library, whose pictures are smaller. */
export const DETAIL_SCALE = 3;
/** When the whole photo is this close to 100%, zooming there shows nothing new. */
const CLOSE_TO_FULL = 1.25;
/** What a double tap zooms to then. */
const SMALL_PHOTO_SCALE = 1.5;

/** Size of the photo at scale 1, with `padding` around it. */
export function fit(photo: Size, stage: Size, padding: number): Size {
  const scale = Math.min(
    (stage.width - 2 * padding) / photo.width,
    (stage.height - 2 * padding) / photo.height,
  );
  // A stage that is not laid out yet has no size.
  const factor = Math.max(scale, 0);
  return { width: photo.width * factor, height: photo.height * factor };
}

/** Keeps the photo from leaving the stage, and centers it where it is smaller. */
export function keepInside(view: View, fitted: Size, stage: Size): View {
  const reach = (photo: number, room: number) => Math.max((photo * view.scale - room) / 2, 0);
  const x = reach(fitted.width, stage.width);
  const y = reach(fitted.height, stage.height);
  return { scale: view.scale, x: clamp(view.x, -x, x), y: clamp(view.y, -y, y) };
}

/**
 * Another picture of the same photo, which may have another shape. The same part
 * stays at the same place. Its long side stays as long on the screen as it was.
 */
export function sameSpot(view: View, before: Size, after: Size): View {
  if (view.scale === 1) return view;
  const long = ({ width, height }: Size) => Math.max(width, height);
  const scale = Math.max((view.scale * long(before)) / Math.max(long(after), 1), 1);
  const move = (from: number, was: number, is: number) =>
    was ? (from * is * scale) / (was * view.scale) : 0;
  return {
    scale,
    x: move(view.x, before.width, after.width),
    y: move(view.y, before.height, after.height),
  };
}

/** Zooms so that the part of the photo under `at` stays there. */
export function zoom(view: View, scale: number, at: Point, max = MAX_SCALE): View {
  const next = clamp(scale, 1, max);
  const factor = next / view.scale;
  return {
    scale: next,
    x: at.x - (at.x - view.x) * factor,
    y: at.y - (at.y - view.y) * factor,
  };
}

/**
 * The scale where one pixel of the photo is one of the screen. `full` is the
 * size of the picture with all pixels, `density` the pixels of the screen per
 * CSS pixel.
 */
export const fullScale = (fitted: Size, full: Size, density: number): number =>
  full.width / Math.max(fitted.width * density, 1);

/** Whether zooming to 100% shows more than the whole photo does. */
export const hasMoreDetail = (fullScale: number): boolean => fullScale >= CLOSE_TO_FULL;

/** What a double tap zooms to. */
export const detailScale = (fullScale: number): number =>
  hasMoreDetail(fullScale) ? fullScale : SMALL_PHOTO_SCALE;

export const maxScale = (fullScale: number): number => Math.max(MAX_SCALE, fullScale);

/** A part of the picture, and the pixels of the screen that it fills. */
export interface Section {
  /** Left, top, width and height, in pixels of the picture at its full size. */
  area: readonly [x: number, y: number, width: number, height: number];
  width: number;
  height: number;
}

/** The stage on the page. */
export interface Box extends Size {
  left: number;
  top: number;
}

/** Where a canvas is on the stage, from its center. */
export interface Placement extends Point, Size {
  scale: number;
}

interface Seen {
  view: View;
  fitted: Size;
  full: Size;
  stage: Box;
  density: number;
}

/** Photo pixels to screen pixels. Exactly 1 at 100%, whatever the rounding. */
function zoomOf({ view, fitted, full, density }: Seen): number {
  const zoom = (fitted.width * view.scale * density) / full.width;
  return Math.abs(zoom - 1) < 1e-4 ? 1 : zoom;
}

/** Where the picture starts on the screen. On a whole pixel, or it would be blurred. */
function corner({ view, full, stage, density }: Seen, zoom: number): Point {
  return {
    x: Math.round((stage.left + stage.width / 2 + view.x) * density - (full.width * zoom) / 2),
    y: Math.round((stage.top + stage.height / 2 + view.y) * density - (full.height * zoom) / 2),
  };
}

/** What the stage shows of the picture. */
export function visibleSection(seen: Seen): Section {
  const { full, stage, density } = seen;
  const zoom = zoomOf(seen);
  const start = corner(seen, zoom);
  const range = (start: number, length: number, from: number, room: number) => {
    const low = Math.max(start, Math.floor(from * density));
    const end = Math.floor(start + length * zoom + 1e-6);
    const high = Math.min(end, Math.ceil((from + room) * density));
    const count = Math.max(high - low, 1);
    return { count, from: (low - start) / zoom, length: count / zoom };
  };
  const across = range(start.x, full.width, stage.left, stage.width);
  const down = range(start.y, full.height, stage.top, stage.height);
  return {
    area: [across.from, down.from, across.length, down.length],
    width: across.count,
    height: down.count,
  };
}

export const wholeSection = ({ width, height }: Size): Section => ({
  area: [0, 0, width, height],
  width,
  height,
});

/** Where to put a canvas with this section, which may be that of an earlier view. */
export function placeSection({ area, width, height }: Section, seen: Seen): Placement {
  const { stage, density } = seen;
  const zoom = zoomOf(seen);
  const start = corner(seen, zoom);
  const drawn = width / area[2];
  return {
    x: (start.x + area[0] * zoom) / density - stage.left - stage.width / 2,
    y: (start.y + area[1] * zoom) / density - stage.top - stage.height / 2,
    // Browsers can round a size in CSS pixels, which would stretch the canvas.
    // So it has its own pixels as its size, and is scaled to those of the screen.
    width,
    height,
    scale: (Math.abs(zoom / drawn - 1) < 1e-9 ? 1 : zoom / drawn) / density,
  };
}

export const sameSection = (a: Section | null, b: Section | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.width === b.width &&
    a.height === b.height &&
    a.area.every((value, index) => value === b.area[index]));

/** Position on the photo from 0 to 1, or null next to it. */
export function toPhoto(point: Point, view: View, fitted: Size): Point | null {
  const x = (point.x - view.x) / (fitted.width * view.scale) + 0.5;
  const y = (point.y - view.y) / (fitted.height * view.scale) + 0.5;
  return x >= 0 && x < 1 && y >= 0 && y < 1 ? { x, y } : null;
}

/** Two fingers on the photo. */
export interface Spread {
  distance: number;
  middle: Point;
}
export const spread = (a: Point, b: Point): Spread => ({
  distance: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1),
  middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
});

/** `view` is what it was when the fingers were at `from`. */
export function pinch(view: View, from: Spread, to: Spread, max = MAX_SCALE): View {
  // Moves with the fingers first, then zooms around their middle.
  const moved = {
    ...view,
    x: view.x + to.middle.x - from.middle.x,
    y: view.y + to.middle.y - from.middle.y,
  };
  return zoom(moved, (view.scale * to.distance) / from.distance, to.middle, max);
}

/** How fast a wheel zooms. One notch of a mouse is about 100. */
const WHEEL_SPEED = 0.0015;
const TRACKPAD_SPEED = 0.01;
const LINE = 33;

/** How far a wheel was turned. Some mice report lines instead of pixels. */
export const wheelPixels = (event: Pick<WheelEvent, 'deltaY' | 'deltaMode'>): number =>
  event.deltaY * (event.deltaMode === 1 ? LINE : 1);

/** What a wheel event multiplies the scale with. */
export function wheelScale(event: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>): number {
  const pixels = wheelPixels(event);
  // Two fingers on a trackpad arrive as small steps with Ctrl.
  const isPinch = event.ctrlKey && Math.abs(pixels) < 50;
  return Math.exp(-pixels * (isPinch ? TRACKPAD_SPEED : WHEEL_SPEED));
}

export const TAP_DISTANCE = 6;
export const DOUBLE_TAP_DISTANCE = 30;
export const DOUBLE_TAP_MS = 350;
