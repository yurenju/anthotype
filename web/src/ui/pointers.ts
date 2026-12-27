import type { Point } from '../view.ts';

/** Where a pointer is, counted from the center of the stage. */
export function placeOn(stage: HTMLElement, event: MouseEvent): Point {
  const box = stage.getBoundingClientRect();
  return {
    x: event.clientX - box.left - box.width / 2,
    y: event.clientY - box.top - box.height / 2,
  };
}

/** The first two fingers, or null with less. */
export function pinchOf(
  pointers: ReadonlyMap<number, Point>,
): { distance: number; middle: Point } | null {
  const [a, b] = [...pointers.values()];
  if (!a || !b) return null;
  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  return { distance: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1), middle };
}
