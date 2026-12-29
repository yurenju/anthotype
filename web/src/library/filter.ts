// Which photos someone wants to see, by what has been said about them.
import {
  type Flag,
  isFlag,
  isStars,
  type PhotoFields,
  type Stars,
} from '../../../shared/library.ts';
import { describeStars, FLAG_NAMES } from './marking.ts';

export interface PhotoFilter {
  /** Any of them. None: whatever the flag is. */
  flags: readonly Flag[];
  /** At least so many. */
  stars: Stars;
}

export const NO_FILTER: PhotoFilter = { flags: [], stars: 0 };
/** In the order in which they are shown. */
export const FILTER_FLAGS: readonly Flag[] = [1, 0, -1];

export const isFiltering = ({ flags, stars }: PhotoFilter): boolean =>
  flags.length > 0 || stars > 0;

export const matches = (filter: PhotoFilter, { flag, stars }: PhotoFields): boolean =>
  (filter.flags.length === 0 || filter.flags.includes(flag)) && stars >= filter.stars;

export const toggleFlag = (filter: PhotoFilter, flag: Flag): PhotoFilter => ({
  ...filter,
  flags: FILTER_FLAGS.filter((other) => filter.flags.includes(other) !== (other === flag)),
});

export const describeLeastStars = (stars: Stars): string => {
  if (stars === 0) return '不限';
  return stars === 5 ? describeStars(stars) : `${describeStars(stars)}以上`;
};

export const describeFilter = ({ flags, stars }: PhotoFilter): string =>
  [flags.map((flag) => FLAG_NAMES[flag]).join('、'), stars > 0 && describeLeastStars(stars)]
    .filter(Boolean)
    .join('，');

/** From what a page has kept. Another version may have written it. */
export function readFilter(text: string | null): PhotoFilter {
  try {
    const { flags, stars } = JSON.parse(text ?? '') as { flags: unknown; stars: unknown };
    if (Array.isArray(flags) && flags.every(isFlag) && isStars(stars)) return { flags, stars };
  } catch {
    // The same as without one.
  }
  return NO_FILTER;
}
