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

export const describeAmount = (photos: number): string => `${photos.toLocaleString('en-US')} 張`;
