// Reads the starts of the chosen files, away from the page.
import { type Metadata, readMetadata, UNKNOWN } from './exif.ts';

/** In the order in which they are done. */
export type ScanReply = { index: number; metadata: Metadata }[];

/**
 * Android opens one chosen file after the other anyway, and five at once took
 * twice as long as one by one.
 */
const AT_ONCE = /android/i.test(navigator.userAgent) ? 1 : 8;
/** The first results come at once, and the page is not busy with each one. */
const REPORT_MS = 100;

self.addEventListener('message', async ({ data: files }: MessageEvent<File[]>) => {
  let next = 0;
  let done: ScanReply = [];
  let last = 0;
  const report = () => {
    self.postMessage(done);
    done = [];
    last = performance.now();
  };
  const work = async () => {
    for (let index = next++; index < files.length; index = next++) {
      // Copying it will fail as well, and then the page says so.
      const metadata = await readMetadata(files[index] as File).catch(() => UNKNOWN);
      done.push({ index, metadata });
      if (performance.now() - last > REPORT_MS) report();
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  report();
  self.close();
});
