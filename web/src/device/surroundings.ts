// What the photos of this device need from the browser. No decisions here,
// because unit tests replace all of it.
import { edited } from '../copies.ts';
import { measureSpace } from '../import/space.ts';
import { clock, createHold, onHide } from '../page.ts';
import { averageOf, digest, encode, PREVIEW, shrink, THUMBNAIL } from '../shrink.ts';
import type { Look } from '../sync/look.ts';
import { openPictures } from '../sync/pictures.ts';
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

export async function takeOver(id: string, onLost: () => void): Promise<Hold | null> {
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

const copyPicture = (canvas: HTMLCanvasElement): Promise<Blob> =>
  encode(shrink(canvas, PICTURE_EDGE), 0.85, 0.85);

async function drawLook(canvas: HTMLCanvasElement): Promise<Look> {
  const ratio = canvas.width / canvas.height;
  const large = shrink(canvas, PREVIEW);
  const small = shrink(large.canvas, THUMBNAIL);
  const color = averageOf(small);
  const read = async (encoding: Promise<Blob>) => {
    const blob = await encoding;
    return { blob, hash: await digest(await blob.arrayBuffer()) };
  };
  // The small one first, because it may be all that someone sees.
  const thumbnail = await read(encode(small, 0.8, 0.8));
  return { thumbnail, preview: await read(encode(large, 0.85, 0.9)), ratio, color };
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
  // Without a library, nothing can be downloaded again.
  makeRoom: async () => 0,
  tryHold,
  takeOver,
  copyPicture,
  pictures: openPictures(),
  drawLook,
  showLook: () => {},
  needsPlain: () => false,
  showPlain: () => {},
  persist: async () => {
    // Browsers without it, or that refuse, keep the photos as long as they can.
    await navigator.storage.persist?.().catch(() => false);
  },
  holdPage: createHold(),
  onHide,
  address: {
    history,
    location,
    // Also fires when someone changes the address by hand.
    onMove: (listener) => addEventListener('popstate', listener),
  },
  clock,
};
