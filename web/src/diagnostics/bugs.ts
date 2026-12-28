// Errors that no part of the page has expected. Only their name and the place in
// our program are recorded, because a message may have a file name in it.
import {
  type DiagnosticEvent,
  isPlace,
  type Place,
  toErrorName,
} from '../../../shared/diagnostics.ts';
import { AppError } from '../../../shared/errors.ts';

/** One bug may happen in every frame. */
const MAX_REPEATS = 5;

type Bug = Extract<DiagnosticEvent, { is: 'bug' }>;

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The first place of the stack that is in our own program. */
function findPlace(error: Error, origin: string): Place | undefined {
  const stack = textOf(error.stack);
  const message = textOf(error.message);
  // Some browsers put the name and the message before the stack.
  const header = stack.indexOf(message);
  const hasMessage = header >= 0 && !/[\n/]/.test(stack.slice(0, header));
  const places = hasMessage ? stack.slice(header + message.length) : stack;
  for (const line of places.split('\n')) {
    const start = line.indexOf(`${origin}/`);
    if (start < 0) continue;
    const place = line
      .slice(start + origin.length)
      .replace(/^.*\//, '')
      // The development server adds a version.
      .replace(/\?[^:]*/, '')
      .replace(/\)$/, '');
    if (isPlace(place)) return place;
  }
  return undefined;
}

/** `origin`: of the page, such as `https://example.com`. */
export function describeBug(thrown: unknown, origin: string): Bug {
  if (!(thrown instanceof Error)) return { is: 'bug', name: 'other' };
  const place = findPlace(thrown, origin);
  return {
    ...{ is: 'bug', name: toErrorName(thrown.name) },
    ...(thrown instanceof AppError && { code: thrown.code }),
    ...(place && { place }),
  };
}

export function createBugRecorder(
  record: (event: DiagnosticEvent) => void,
  origin: string,
): (thrown: unknown) => void {
  const seen = new Map<string, number>();
  return (thrown) => {
    const bug = describeBug(thrown, origin);
    const key = JSON.stringify(bug);
    const times = (seen.get(key) ?? 0) + 1;
    seen.set(key, times);
    if (times <= MAX_REPEATS) record(bug);
  };
}
