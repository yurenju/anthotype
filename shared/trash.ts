// How long a photo stays in the trash. When its time ends is decided in one
// place, `ENDS` in worker/src/library/trash.ts: the cloud erases by it, and
// tells the pages the same time.

const DAY = 24 * 60 * 60_000;
export const DAYS_IN_TRASH = 30;
export const TIME_IN_TRASH = DAYS_IN_TRASH * DAY;

/**
 * Both in milliseconds since 1970, for the clock of the cloud. Every day that
 * has begun counts. 0: its time is over, and the next run erases it.
 */
export const daysLeft = (end: number, now: number): number =>
  Math.min(DAYS_IN_TRASH, Math.max(0, Math.ceil((end - now) / DAY)));
