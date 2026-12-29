// Local times (see shared/library.ts) as text. They are read as UTC, because
// they already say what the clock on the wall showed.
const WEEKDAYS = '日一二三四五六';

export function describeDay(takenAt: number): string {
  const date = new Date(takenAt);
  return `${date.getUTCFullYear()} 年 ${date.getUTCMonth() + 1} 月 ${date.getUTCDate()} 日 週${WEEKDAYS[date.getUTCDay()]}`;
}

export function describeTime(takenAt: number): string {
  const date = new Date(takenAt);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
}

/** `month` is a number such as 202612. */
export const describeMonth = (month: number): string =>
  `${Math.floor(month / 100)} 年 ${month % 100} 月`;

/** Someone has the device offline since before it was told how long photos stay. */
export const UNKNOWN_DAYS = -1;
/** How long a photo stays in the trash, see `daysLeft` in shared/trash.ts. */
export function describeDaysLeft(days: number): string {
  if (days === UNKNOWN_DAYS) return '連上網路後才知道剩幾天';
  if (days === 0) return '時間到了，隨時會刪除';
  return days === 1 ? '剩不到 1 天' : `還有 ${days} 天`;
}
/** The same for one photo. */
export function describeEnd(days: number): string {
  if (days === UNKNOWN_DAYS) return describeDaysLeft(days);
  if (days === 0) return '時間到了，隨時會永久刪除';
  return days === 1 ? '不到 1 天就會永久刪除' : `還有 ${days} 天會永久刪除`;
}

export const describeAmount = (photos: number): string => `${photos.toLocaleString('en-US')} 張`;
