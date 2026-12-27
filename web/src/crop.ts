import { clamp } from './clamp.ts';
import type { Crop, Frame, Ratio } from './params.ts';
import type { Point, Size } from './view.ts';

/**
 * A frame in pixels of the photo after its quarter turns. The center counts from
 * the middle of the photo. The frame is upright on the screen; with an angle, it
 * is the photo below that is turned.
 */
export interface Box extends Point, Size {}

/** The long side first. */
const SIDES: Record<Ratio, readonly [long: number, short: number] | null> = {
  original: null,
  '1:1': [1, 1],
  free: null,
  '5:4': [5, 4],
  '4:3': [4, 3],
  '3:2': [3, 2],
  '16:9': [16, 9],
};
/** In the order of the page. */
export const RATIOS = Object.keys(SIDES) as Ratio[];

export const MAX_ANGLE = 45;
/**
 * How far a frame may reach out of the photo because of rounding, as a share of
 * the photo. Below what `sameCrop` and the engine ignore.
 */
const TOLERANCE = 1e-6;
/** The smallest side of a frame, as a share of the short side of the photo. */
const SMALLEST = 0.05;

/** Such as "4:3", or "3:4" when the long side is vertical. */
export function ratioName(ratio: Ratio, landscape: boolean): string {
  if (ratio === 'original') return '原始';
  if (ratio === 'free') return '自由';
  const sides = SIDES[ratio] ?? [];
  return (landscape ? sides : sides.toReversed()).join(':');
}

/** Size of the photo that comes out of the camera, upright. */
export const originalSize = (photo: { crop: Size; orientation: number }): Size => {
  const { width, height } = photo.crop;
  return photo.orientation >= 5 ? { width: height, height: width } : { width, height };
};

export const turnedSize = ({ width, height }: Size, turns: number): Size =>
  turns % 2 ? { width: height, height: width } : { width, height };

const WHOLE: Frame = { x: 0.5, y: 0.5, width: 1, height: 1 };

/** The whole photo, which is what `Params.crop` means when it is null. */
export const wholeCrop = (photo: Size): Crop => ({
  flip: false,
  turns: 0,
  angle: 0,
  ratio: 'original',
  landscape: photo.width >= photo.height,
  frame: WHOLE,
  chosen: WHOLE,
});

/** Whether two crops only differ by rounding. */
export function sameCrop(a: Crop, b: Crop): boolean {
  const isClose = (a: Frame, b: Frame) =>
    (['x', 'y', 'width', 'height'] as const).every((key) => Math.abs(a[key] - b[key]) < 1e-5);
  return (
    a.flip === b.flip &&
    a.turns === b.turns &&
    a.angle === b.angle &&
    a.ratio === b.ratio &&
    a.landscape === b.landscape &&
    isClose(a.frame, b.frame) &&
    isClose(a.chosen, b.chosen)
  );
}

const toBox = ({ x, y, width, height }: Frame, photo: Size): Box => ({
  x: (x - 0.5) * photo.width,
  y: (y - 0.5) * photo.height,
  width: width * photo.width,
  height: height * photo.height,
});

const toFrame = ({ x, y, width, height }: Box, photo: Size): Frame => ({
  x: x / photo.width + 0.5,
  y: y / photo.height + 0.5,
  width: width / photo.width,
  height: height / photo.height,
});

export const boxOf = (crop: Crop, photo: Size): Box =>
  toBox(crop.frame, turnedSize(photo, crop.turns));

/** The crop with a frame that the user chose. */
export function withBox(crop: Crop, photo: Size, box: Box): Crop {
  const frame = toFrame(box, turnedSize(photo, crop.turns));
  return { ...crop, frame, chosen: frame };
}

const inRadians = (degrees: number) => (degrees * Math.PI) / 180;

/** Clockwise on the screen. */
export function rotate({ x, y }: Point, degrees: number): Point {
  const sin = Math.sin(inRadians(degrees));
  const cos = Math.cos(inRadians(degrees));
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

/** How far the corners of a frame are from its center, along the sides of the photo. */
function reach({ width, height }: Size, angle: number): Point {
  const sin = Math.abs(Math.sin(inRadians(angle)));
  const cos = Math.cos(inRadians(angle));
  return { x: (width * cos + height * sin) / 2, y: (width * sin + height * cos) / 2 };
}

/** Whether the photo covers all of the frame. `photo` is turned already. */
export function isInside(box: Box, angle: number, photo: Size): boolean {
  const { x, y } = reach(box, angle);
  return (
    Math.abs(box.x) + x <= photo.width * (0.5 + TOLERANCE) &&
    Math.abs(box.y) + y <= photo.height * (0.5 + TOLERANCE)
  );
}

const scaled = (box: Box, factor: number): Box => ({
  ...box,
  width: box.width * factor,
  height: box.height * factor,
});

/** Makes a frame as small as the photo needs it, and then moves it inside. */
function settle(box: Box, angle: number, photo: Size): Box {
  const needs = reach(box, angle);
  const factor = Math.min(1, photo.width / 2 / needs.x, photo.height / 2 / needs.y);
  const x = Math.max(photo.width / 2 - needs.x * factor, 0);
  const y = Math.max(photo.height / 2 - needs.y * factor, 0);
  return { ...scaled(box, factor), x: clamp(box.x, -x, x), y: clamp(box.y, -y, y) };
}

/** Width by height that the frame has to keep, or null when it is free. */
export function lockedRatio(crop: Crop, photo: Size): number | null {
  if (crop.ratio === 'free') return null;
  const sides = SIDES[crop.ratio] ?? [photo.width, photo.height];
  const [long, short] = [Math.max(...sides), Math.min(...sides)];
  return crop.landscape ? long / short : short / long;
}

export const smallestSide = (photo: Size): number => Math.min(photo.width, photo.height) * SMALLEST;

/** Turns the photo below the frame, which gets smaller where a corner would be empty. */
export function setAngle(crop: Crop, photo: Size, degrees: number): Crop {
  const angle = clamp(degrees, -MAX_ANGLE, MAX_ANGLE);
  const size = turnedSize(photo, crop.turns);
  // Always from what the user chose, so that turning back undoes it.
  const box = toBox(crop.chosen, size);
  const needs = reach(box, angle);
  const factor = Math.min(
    1,
    (size.width / 2 - Math.abs(box.x)) / needs.x,
    (size.height / 2 - Math.abs(box.y)) / needs.y,
  );
  return { ...crop, angle, frame: toFrame(scaled(box, factor), size) };
}

/** Gives the frame its locked ratio, with about the same area and center. */
function applyRatio(crop: Crop, photo: Size): Crop {
  const ratio = lockedRatio(crop, photo);
  if (ratio === null) return crop;
  const size = turnedSize(photo, crop.turns);
  const box = boxOf(crop, photo);
  // A frame that could not get larger anywhere stays as large as possible.
  const isLargest = !isInside({ ...scaled(box, 1.02), x: 0, y: 0 }, crop.angle, size);
  const area = isLargest ? (size.width + size.height) ** 2 : box.width * box.height;
  const wanted = { width: Math.sqrt(area * ratio), height: Math.sqrt(area / ratio) };
  return withBox(crop, photo, settle({ ...box, ...wanted }, crop.angle, size));
}

export function setRatio(crop: Crop, photo: Size, ratio: Ratio): Crop {
  // A free frame does not change, but the next ratio lies or stands like it.
  const { width, height } = boxOf(crop, photo);
  const isShaped = crop.ratio === 'free' && ratio !== 'free' && width !== height;
  const landscape = isShaped ? width > height : crop.landscape;
  return applyRatio({ ...crop, ratio, landscape }, photo);
}

/** The long and the short side of the frame change places. */
export function swapSides(crop: Crop, photo: Size): Crop {
  const next = { ...crop, landscape: !crop.landscape };
  if (crop.ratio !== 'free') return applyRatio(next, photo);
  const box = boxOf(crop, photo);
  const swapped = { ...box, width: box.height, height: box.width };
  return withBox(next, photo, settle(swapped, crop.angle, turnedSize(photo, crop.turns)));
}

/** Moves the photo below the frame, by pixels of the photo in directions of the screen. */
export function movePhoto(crop: Crop, photo: Size, by: Point): Crop {
  const box = boxOf(crop, photo);
  const moved = rotate(by, -crop.angle);
  const next = { ...box, x: box.x - moved.x, y: box.y - moved.y };
  return withBox(crop, photo, settle(next, crop.angle, turnedSize(photo, crop.turns)));
}

/** Makes the photo larger below the frame, around the center of the frame. */
export function zoomPhoto(crop: Crop, photo: Size, factor: number): Crop {
  const box = boxOf(crop, photo);
  // An angle may have made the frame smaller than this already.
  const least = Math.min(smallestSide(photo) / Math.min(box.width, box.height), 1);
  const next = scaled(box, Math.max(1 / factor, least));
  return withBox(crop, photo, settle(next, crop.angle, turnedSize(photo, crop.turns)));
}

const turnFrame = ({ x, y, width, height }: Frame, direction: 1 | -1): Frame => ({
  x: direction === 1 ? 1 - y : y,
  y: direction === 1 ? x : 1 - x,
  width: height,
  height: width,
});

/** A quarter turn of the picture, clockwise for 1. The frame keeps what is in it. */
export const turn = (crop: Crop, direction: 1 | -1): Crop => ({
  ...crop,
  turns: (crop.turns + 4 + direction) % 4,
  landscape: !crop.landscape,
  frame: turnFrame(crop.frame, direction),
  chosen: turnFrame(crop.chosen, direction),
});

/** The mirror image of the picture. The frame keeps what is in it. */
export function flip(crop: Crop): Crop {
  const mirrored = (frame: Frame): Frame => ({ ...frame, x: 1 - frame.x });
  return {
    ...crop,
    flip: !crop.flip,
    // The photo is flipped before it is turned, so everything after goes the other way.
    turns: (4 - crop.turns) % 4,
    // Not `-crop.angle`, which can be -0.
    angle: 0 - crop.angle,
    frame: mirrored(crop.frame),
    chosen: mirrored(crop.chosen),
  };
}

/** Degrees that a line is away from level or upright, whichever is closer. */
export function tilt(from: Point, to: Point): number {
  const degrees = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
  return degrees - 90 * Math.round(degrees / 90);
}
