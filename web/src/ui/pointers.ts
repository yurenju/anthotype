import { type Point, type Spread, spread } from '../view.ts';

/** Where a pointer is, counted from the center of the stage. */
export function placeOn(stage: HTMLElement, event: MouseEvent): Point {
  const box = stage.getBoundingClientRect();
  return {
    x: event.clientX - box.left - box.width / 2,
    y: event.clientY - box.top - box.height / 2,
  };
}

/** The first two fingers, or null with less. */
export function pinchOf(pointers: ReadonlyMap<number, Point>): Spread | null {
  const [a, b] = [...pointers.values()];
  return a && b ? spread(a, b) : null;
}
