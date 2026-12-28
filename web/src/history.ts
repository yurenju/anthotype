import { FIRST_STEP } from '../../shared/edits.ts';
import type { Author } from './author.ts';
import { completeParams, hasOnly, knowsParams, type Params, sameParams } from './params.ts';

/** Where and when a step was made. */
export interface Made {
  by: Author;
  /** Milliseconds since 1970. */
  at: number;
}

/** One finished change. Holds all parameters, so it does not matter which one changed. */
export interface Step {
  /** The same on all devices. A step with this id never changes. */
  id: string;
  /** For the list, such as "曝光 +0.85". */
  name: string;
  params: Params;
  /**
   * The id of the step that someone saw when they made this one. In a list that
   * was merged from two devices, it is not always the one before.
   */
  after: string | null;
  /** Null for the opened photo, which nobody has made. */
  by: Author | null;
  at: number | null;
}

/** Plain data, which is stored as it is. `readHistory` reads it back. */
export interface History {
  /** The oldest first. The first one is the opened photo. */
  steps: Step[];
  /** The step that is shown. Those after it were undone. */
  current: number;
}

export const newHistory = (params: Params): History => ({
  steps: [{ id: FIRST_STEP, name: '打開照片', params, after: null, by: null, at: null }],
  current: 0,
});

/** The step that is shown. */
export function currentStep({ steps, current }: History): Step {
  const step = steps[current];
  if (!step) throw new Error(`there is no step ${current}`);
  return step;
}
export const currentParams = (history: History): Params => currentStep(history).params;

/** Adds a step and drops the undone ones. Without a change, nothing is added. */
export function addStep(history: History, name: string, params: Params, made: Made): History {
  if (sameParams(params, currentParams(history))) return history;
  const before = history.steps.slice(0, history.current + 1);
  const after = before.at(-1)?.id ?? null;
  const step: Step = { id: crypto.randomUUID(), name, params, after, by: made.by, at: made.at };
  return { steps: [...before, step], current: before.length };
}

/** Shows another step. The one that is shown and steps that do not exist change nothing. */
export function goTo(history: History, index: number): History {
  return history.steps[index] && index !== history.current
    ? { ...history, current: index }
    : history;
}

const EXAMPLE = { id: '', name: '', params: {}, after: '', by: { device: '', kind: '' }, at: 0 };
const KINDS: Record<Author['kind'], true> = { phone: true, computer: true };

/** Whether an older version has stored it. Its steps get their ids when they are read. */
export const hasNoIds = (stored: unknown): boolean =>
  (stored as History | null)?.steps?.some(({ id }) => !id) ?? false;

/**
 * What was stored, with the fields that did not exist back then. Null when a
 * newer version has written something that this one does not know. `made` is for
 * steps that do not say it, which are all from this device.
 */
export function readHistory(stored: unknown, made: Made): History | null {
  if (typeof stored !== 'object' || !stored) return null;
  const history = stored as History;
  if (!hasOnly({ steps: [], current: 0 }, history) || !history.steps[history.current]) return null;
  const steps: Step[] = [];
  for (const step of history.steps as Partial<Step>[]) {
    if (!hasOnly(EXAMPLE, { ...step, params: {} }) || !knowsParams(step.params)) return null;
    if (step.by && !Object.hasOwn(KINDS, step.by.kind)) return null;
    const isFirst = steps.length === 0;
    steps.push({
      id: step.id ?? (isFirst ? FIRST_STEP : crypto.randomUUID()),
      name: step.name ?? '',
      params: completeParams(step.params),
      after: step.after ?? steps.at(-1)?.id ?? null,
      by: step.by ?? (isFirst ? null : made.by),
      at: step.at ?? (isFirst ? null : made.at),
    });
  }
  return { steps, current: history.current };
}
