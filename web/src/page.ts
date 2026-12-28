// What both pages need from the browser. Unit tests replace it.

export interface Clock {
  now(): number;
  /** Returns how to stop it. */
  after(ms: number, work: () => void): () => void;
}
export const clock: Clock = {
  now: () => Date.now(),
  after: (ms, work) => {
    const timer = setTimeout(work, ms);
    return () => clearTimeout(timer);
  },
};

/** Nobody looks at the page anymore. It may be over at any moment. */
export const onHide = (work: () => void): void =>
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') work();
  });

/**
 * Whether the browser asks before it closes the page. One for each reason,
 * because an import can end while a photo is not stored yet.
 */
export function createHold(): (isHeld: boolean) => void {
  const ask = (event: BeforeUnloadEvent) => event.preventDefault();
  return (isHeld) => {
    if (isHeld) addEventListener('beforeunload', ask);
    else removeEventListener('beforeunload', ask);
  };
}
