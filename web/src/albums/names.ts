// What albums are called. The times are local ones, see shared/library.ts.

const partsOf = (time: number) => {
  const date = new Date(time);
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()] as const;
};

/** From the first to the last photo, so that nobody has to think of a name. */
export function nameFor(first: number, last: number): string {
  const [year, month, day] = partsOf(first);
  const [lastYear, lastMonth, lastDay] = partsOf(last);
  const start = `${year} 年 ${month} 月 ${day}`;
  if (lastYear !== year) return `${start} 日到 ${lastYear} 年 ${lastMonth} 月 ${lastDay} 日`;
  if (lastMonth !== month) return `${start} 日到 ${lastMonth} 月 ${lastDay} 日`;
  return lastDay === day ? `${start} 日` : `${start} 到 ${lastDay} 日`;
}

/** Next to the amount. */
export function describePeriod(first: number, last: number): string {
  const [year] = partsOf(first);
  const [lastYear, lastMonth] = partsOf(last);
  return year === lastYear ? `${lastYear} 年 ${lastMonth} 月` : `${year} 到 ${lastYear} 年`;
}

const LONGEST = 12;
/** For a hint, which has one line. */
export function shorten(name: string): string {
  const characters = [...name];
  return characters.length > LONGEST ? `${characters.slice(0, LONGEST - 1).join('')}…` : name;
}
