import type { CurvePoint } from './params.ts';

type Points = readonly CurvePoint[];
/** Outputs of a curve for some inputs. The page uses the one of the engine. */
type Evaluate = (points: Points, inputs: number[]) => number[];

/** How close two points can get. Closer ones make steps, and are hard to tell apart. */
export const MIN_GAP = 0.02;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
/** Fine enough for 8 bits, and short in the saved parameters. */
const round = (value: number) => Math.round(value * 10_000) / 10_000;

/** Index of the closest point within `reach`, or null. */
export function closestPoint(
  points: Points,
  distance: (point: CurvePoint) => number,
  reach: number,
): number | null {
  let closest: number | null = null;
  let shortest = reach;
  for (const [i, point] of points.entries()) {
    const length = distance(point);
    if (length > shortest) continue;
    closest = i;
    shortest = length;
  }
  return closest;
}

/**
 * The point for an input. Takes one within `reach`, or adds one on the curve,
 * so that adding alone changes next to nothing.
 */
export function pointAt(
  points: Points,
  input: number,
  reach: number,
  evaluate: Evaluate,
): { points: Points; index: number } {
  const distance = ([x]: CurvePoint) => Math.abs(x - input);
  const near = closestPoint(points, distance, Math.max(reach, MIN_GAP));
  if (near !== null) return { points, index: near };
  const index = points.findIndex(([x]) => x > input);
  // The curve is flat outside of its ends. A point there would bend it, so
  // this takes the end.
  if (index === -1) return { points, index: points.length - 1 };
  if (index === 0) return { points, index };
  const [output = input] = evaluate(points, [input]);
  return { points: points.toSpliced(index, 0, [round(input), round(output)]), index };
}

/** Moves a point as far as its neighbors and the frame let it. */
export function movePoint(points: Points, index: number, [input, output]: CurvePoint): Points {
  const point = points[index];
  if (!point) return points;
  const before = points[index - 1];
  const after = points[index + 1];
  // Points from elsewhere may be closer already. Those stay where they are.
  const min = before ? Math.min(before[0] + MIN_GAP, point[0]) : 0;
  const max = after ? Math.max(after[0] - MIN_GAP, point[0]) : 1;
  return points.with(index, [round(clamp(input, min, max)), round(clamp(output, 0, 1))]);
}

/** The first and the last point always stay. */
export const canRemove = (points: Points, index: number | null): index is number =>
  index !== null && index > 0 && index < points.length - 1;

export const removePoint = (points: Points, index: number): Points =>
  canRemove(points, index) ? points.toSpliced(index, 1) : points;
