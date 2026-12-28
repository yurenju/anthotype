// Finds out how much still fits on this device, by reserving it for a moment.
// `navigator.storage.estimate()` cannot say that: to protect privacy, Chrome
// reports the same 10 GB more than what is used, whatever the disk has.
// The name of this worker is the one of the folder, as in save.worker.ts.
import { folderNamed } from '../copies.ts';

export interface SpaceRequest {
  /** More than this does not matter. */
  wanted: number;
}
/** Null when the browser does not say. */
export type SpaceReply = number | null;

/** A file without a record, so `removeLeftovers` gets it after a crash. */
const PROBE = 'probe';
const PRECISION = 1_000_000;

async function measure(wanted: number): Promise<number> {
  const folder = await folderNamed(self.name).open();
  const handle = await folder.getFileHandle(PROBE, { create: true });
  const probe = await handle.createSyncAccessHandle();
  const fits = (bytes: number): boolean => {
    try {
      // Only changes the length, so this is fast for any size.
      probe.truncate(bytes);
      // Chrome 153 does nothing without space, but does not say so either.
      return probe.getSize() === bytes;
    } catch (thrown) {
      if ((thrown as DOMException).name === 'QuotaExceededError') return false;
      throw thrown;
    } finally {
      probe.truncate(0);
    }
  };
  try {
    if (fits(wanted)) return wanted;
    let low = 0;
    let high = wanted;
    while (high - low > PRECISION) {
      const middle = Math.floor((low + high) / 2);
      if (fits(middle)) low = middle;
      else high = middle;
    }
    return low;
  } finally {
    probe.close();
    await folder.removeEntry(PROBE);
  }
}

self.addEventListener('message', async ({ data }: MessageEvent<SpaceRequest>) => {
  let reply: SpaceReply = null;
  try {
    reply = await measure(data.wanted);
  } catch (thrown) {
    console.warn(thrown);
  }
  self.postMessage(reply);
});
