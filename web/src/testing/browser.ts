// What the edit page needs from a browser when its modules load. Import this
// before them. Frames only come when a test asks for them.

let frames = new Map<number, (now: number) => void>();
let lastFrame = 0;

const saved = new Map<string, string>();
Object.assign(globalThis, {
  devicePixelRatio: 1,
  // The page asks the GPU now and then whether it is still there. A test does
  // that itself, and could not end otherwise.
  setInterval: () => 0,
  requestAnimationFrame: (work: (now: number) => void) => {
    frames.set(++lastFrame, work);
    return lastFrame;
  },
  cancelAnimationFrame: (id: number) => frames.delete(id),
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
  frames = new Map();
  for (const work of due.values()) work(performance.now());
}
