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
export const MAX_SCALE = 8;
/** What a double tap zooms to. */
export const DETAIL_SCALE = 3;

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

/** Zooms so that the part of the photo under `at` stays there. */
export function zoom(view: View, scale: number, at: Point): View {
  const next = clamp(scale, 1, MAX_SCALE);
  const factor = next / view.scale;
  return {
    scale: next,
    x: at.x - (at.x - view.x) * factor,
    y: at.y - (at.y - view.y) * factor,
  };
}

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
export function pinch(view: View, from: Spread, to: Spread): View {
  // Moves with the fingers first, then zooms around their middle.
  const moved = {
    ...view,
    x: view.x + to.middle.x - from.middle.x,
    y: view.y + to.middle.y - from.middle.y,
  };
  return zoom(moved, (view.scale * to.distance) / from.distance, to.middle);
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
