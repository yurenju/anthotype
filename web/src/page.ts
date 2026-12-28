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

const askBeforeClosing = (event: BeforeUnloadEvent) => event.preventDefault();

/** Whether the browser asks before it closes the page. */
export function holdPage(isHeld: boolean): void {
  if (isHeld) addEventListener('beforeunload', askBeforeClosing);
  else removeEventListener('beforeunload', askBeforeClosing);
}
