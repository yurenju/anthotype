// What the photos of this device need from the browser. No decisions here,
// because unit tests replace all of it.
import { edited } from '../copies.ts';
import { measureSpace } from '../import/space.ts';
import { clock, createHold } from '../page.ts';
import type { DeviceSurroundings, Hold } from './photos.ts';
import { openRecords } from './records.ts';

const HOLD = 'anthotype-edit:';
/** Asks the other tabs to let go of a photo. */
const asks = new BroadcastChannel('anthotype-take-over');
/** Then the other tab is frozen, or the browser is very slow. */
const PATIENCE_MS = 1500;
/** Another tab may keep deleted files for as long as someone may want them back. */
const MEASURE_MS = 1500;

/** Keeps the lock until the page lets go of it, or closes. */
function tryLock(id: string, options: LockOptions, onLost: () => void): Promise<Hold | null> {
  return new Promise((resolve, reject) => {
    const stop = new AbortController();
    let isReleased = false;
    let isHeld = false;
    const whole = navigator.locks.request(HOLD + id, options, async (lock) => {
      if (!lock) return resolve(null);
      isHeld = true;
      asks.addEventListener('message', ({ data }) => data === id && onLost(), stop);
      await new Promise<void>((end) => {
        const release = async () => {
          isReleased = true;
          end();
          await over;
        };
        resolve({ release });
      });
    });
    const over = whole
      .catch((thrown) => {
        // Another tab did not want to wait, and has it now.
        if (isHeld && !isReleased) onLost();
        else if (!isHeld) reject(thrown);
      })
      .finally(() => stop.abort());
  });
}

/** Null when another tab has it. */
export const tryHoldNow = (id: string, onLost: () => void): Promise<Hold | null> =>
  tryLock(id, { ifAvailable: true }, onLost);

/** The sync has it for a moment while it stores steps of other devices. */
const MOMENT_MS = 400;
const tryHold = (id: string, onLost: () => void): Promise<Hold | null> =>
  tryLock(id, { signal: AbortSignal.timeout(MOMENT_MS) }, onLost).catch(() => null);

async function takeOver(id: string, onLost: () => void): Promise<Hold | null> {
  asks.postMessage(id);
  try {
    return await tryLock(id, { signal: AbortSignal.timeout(PATIENCE_MS) }, onLost);
  } catch (thrown) {
    console.warn(thrown);
    return tryLock(id, { steal: true }, onLost);
  }
}

/** Longest side of a thumbnail. Enough for a row of the list on a sharp screen. */
const PICTURE_EDGE = 640;

function copyPicture(canvas: HTMLCanvasElement): Promise<Blob> {
  const scale = Math.min(1, PICTURE_EDGE / Math.max(canvas.width, canvas.height));
  const [width, height] = [canvas.width, canvas.height].map((side) =>
    Math.max(1, Math.round(side * scale)),
  ) as [number, number];
  const small = new OffscreenCanvas(width, height);
  const context = small.getContext('2d');
  if (!context) throw new Error('no 2D canvas');
  context.imageSmoothingQuality = 'high';
  context.drawImage(canvas, 0, 0, width, height);
  return encode(small);
}

async function encode(canvas: OffscreenCanvas): Promise<Blob> {
  const picture = await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
  // Safari cannot write WebP, and makes a much larger PNG of it.
  if (picture.type === 'image/webp') return picture;
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
}

export const browser: Omit<DeviceSurroundings, 'page'> = {
  isLibrary: false,
  records: openRecords(),
  originals: edited,
  startSaveWorker: () =>
    new Worker(new URL('../import/save.worker.ts', import.meta.url), {
      type: 'module',
      name: edited.name,
    }),
  measureSpace: (wanted) => measureSpace(edited, wanted, AbortSignal.timeout(MEASURE_MS)),
  tryHold,
  takeOver,
  copyPicture,
  persist: async () => {
    // Browsers without it, or that refuse, keep the photos as long as they can.
    await navigator.storage.persist?.().catch(() => false);
  },
  holdPage: createHold(),
  onHide: (work) =>
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') work();
    }),
  address: {
    history,
    location,
    // Also fires when someone changes the address by hand.
    onMove: (listener) => addEventListener('popstate', listener),
  },
  clock,
};
