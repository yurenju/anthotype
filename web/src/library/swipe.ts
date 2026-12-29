// What a finger that moves over the open photo means: sideways goes to the photos
// next to it, up and down chooses a flag.
import type { Flag } from '../../../shared/library.ts';

interface Start {
  /** Pixels since the finger landed. */
  dx: number;
  dy: number;
  isZoomed: boolean;
  isMouse: boolean;
}
/** Decided once, when the finger has moved far enough to say it. Null: nothing. */
export function gestureFor({ dx, dy, isZoomed, isMouse }: Start): 'pan' | 'swipe' | 'flag' | null {
  if (isZoomed) return 'pan';
  if (isMouse) return null;
  return Math.abs(dx) > Math.abs(dy) ? 'swipe' : 'flag';
}

/** From top to bottom, like on the screen. */
export const FLAGS: readonly Flag[] = [1, 0, -1];
/** One row of the choice. The same as in one-photo.module.css. */
const ROW = 56;
/** The first one is nearer, because the finger has to be sure of its direction only once. */
const FIRST_ROW = 40;

/** Which row a finger has reached that began at `now`. `dy`: pixels down. */
export function flagAt(now: Flag, dy: number): Flag {
  const steps = Math.floor((Math.abs(dy) + ROW - FIRST_ROW) / ROW) * Math.sign(dy);
  const row = FLAGS.indexOf(now) + steps;
  return FLAGS[Math.max(0, Math.min(FLAGS.length - 1, row))] ?? now;
}

interface Swipe {
  /** Pixels since the finger landed. To the left is negative and leads to the next photo. */
  dx: number;
  width: number;
  hasPrevious: boolean;
  hasNext: boolean;
}

/** Pixels in a millisecond. */
const FAST = 0.3;

const hasNeighbour = ({ dx, hasPrevious, hasNext }: Swipe) => (dx < 0 ? hasNext : hasPrevious);

/** How far the photos follow. At the end they only show that there is no other one. */
export const resist = (swipe: Swipe): number => (hasNeighbour(swipe) ? swipe.dx : swipe.dx / 3);

/** 1 is the next photo, -1 the one before, 0 stays. `speed` is the one at the end. */
export function swipeTo(swipe: Swipe & { speed: number }): -1 | 0 | 1 {
  const { dx, speed, width } = swipe;
  if (!hasNeighbour(swipe)) return 0;
  const isFast = Math.abs(speed) > FAST;
  const isEnough = isFast ? Math.sign(speed) === Math.sign(dx) : Math.abs(dx) > width / 4;
  if (!isEnough) return 0;
  return dx < 0 ? 1 : -1;
}
