// Headings for steps that two devices have made without knowing of each other.
import { type Author, nameAuthor } from './author.ts';
import type { Step } from './history.ts';

/**
 * A heading for each step, or null for all when the steps follow each other.
 * Steps with the same heading in a row belong together.
 */
export function headSteps(steps: readonly Step[], me: Author): string[] | null {
  /** Steps from here on were made on their own. */
  let fork = Number.POSITIVE_INFINITY;
  for (const [i, { after }] of steps.entries()) {
    if (i === 0 || after === steps[i - 1]?.id) continue;
    const from = steps.findIndex(({ id }) => id === after);
    fork = Math.min(fork, from < 0 || from >= i ? i : from + 1);
  }
  if (fork >= steps.length) return null;
  return steps.map(({ by }, i) => (i < fork || !by ? '分開修之前' : nameAuthor(by, me)));
}
