// What a finger that moves sideways means for the photos next to each other.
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
