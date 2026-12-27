import { type Params, sameParams } from './params.ts';

/** One finished change. Holds all parameters, so it does not matter which one changed. */
export interface Step {
  /** For the list, such as "曝光 +0.85". */
  name: string;
  params: Params;
}

/** Plain data, to be saved as it is later. */
export interface History {
  /** The oldest first. The first one is the opened photo. */
  steps: Step[];
  /** The step that is shown. Those after it were undone. */
  current: number;
}

export const newHistory = (params: Params): History => ({
  steps: [{ name: '打開照片', params }],
  current: 0,
});

/** Parameters of the step that is shown. */
export function currentParams({ steps, current }: History): Params {
  const step = steps[current];
  if (!step) throw new Error(`there is no step ${current}`);
  return step.params;
}

/** Adds a step and drops the undone ones. Without a change, nothing is added. */
export function addStep(history: History, name: string, params: Params): History {
  if (sameParams(params, currentParams(history))) return history;
  const steps = [...history.steps.slice(0, history.current + 1), { name, params }];
  return { steps, current: steps.length - 1 };
}

/** Shows another step. Steps that do not exist change nothing. */
export function goTo(history: History, index: number): History {
  return history.steps[index] ? { ...history, current: index } : history;
}
