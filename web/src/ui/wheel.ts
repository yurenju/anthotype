/** How far a wheel was turned. Some mice report lines instead of pixels. */
export const wheelPixels = ({ deltaY, deltaMode }: WheelEvent): number =>
  deltaY * (deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1);
