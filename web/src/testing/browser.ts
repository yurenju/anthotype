// What the edit page needs from a browser when its modules load. Import this
// before them. Frames only come when a test asks for them.

let frames: ((now: number) => void)[] = [];

const saved = new Map<string, string>();
Object.assign(globalThis, {
  // The page asks the GPU now and then whether it is still there. A test does
  // that itself, and could not end otherwise.
  setInterval: () => 0,
  requestAnimationFrame: (work: (now: number) => void) => frames.push(work),
  cancelAnimationFrame: (id: number) => {
    frames[id - 1] = () => {};
  },
  // Someone who wants less motion, so that nothing has to be waited for.
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
});
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  },
});
// `window` receives the keys.
const target = new EventTarget();
Object.assign(globalThis, {
  addEventListener: target.addEventListener.bind(target),
  removeEventListener: target.removeEventListener.bind(target),
  dispatchEvent: target.dispatchEvent.bind(target),
});

/** Draws one frame. */
export function nextFrame(): void {
  const due = frames;
  frames = [];
  for (const work of due) work(performance.now());
}
