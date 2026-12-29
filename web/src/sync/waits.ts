// How long to wait after a failure before something is sent again.
import type { ErrorCode } from '../../../shared/errors.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** The free plan of Cloudflare may be used up until the next day. */
export const LONGEST_WAIT = 30 * MINUTE;
const FIRST_WAIT = 2 * SECOND;

export interface Wait {
  /** Failures in a row. */
  tries: number;
  until: number;
}
export const NO_WAIT: Wait = { tries: 0, until: 0 };

/** Twice as long each time. The network may be back at any moment. */
export function waitAfter(
  { tries }: Wait,
  now: number,
  code?: ErrorCode,
  first = FIRST_WAIT,
): Wait {
  const longest = code === 'OFFLINE' ? MINUTE : LONGEST_WAIT;
  return { tries: tries + 1, until: now + Math.min(longest, first * 2 ** tries) };
}
