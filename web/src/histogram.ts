import type { Bins } from './editor.ts';

/**
 * Outline of a histogram as an SVG path, 1 wide and 1 high. A few bins, such
 * as blown highlights, may hold most pixels, so they are cut off at the top.
 */
export function histogramPath(bins: Bins): string {
  const highest = [...bins].toSorted((a, b) => b - a);
  const top = highest[2] || highest[0] || 1;
  const points = [...bins].map((count, i) => {
    const x = (i + 0.5) / bins.length;
    return `L${x.toFixed(4)} ${(1 - Math.min(count / top, 1)).toFixed(4)}`;
  });
  return `M0 1${points.join('')}L1 1Z`;
}
