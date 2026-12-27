// Reads the starts of the chosen files, away from the page.
import { type Metadata, readMetadata } from './exif.ts';

/** In the order in which they are done. */
export type ScanReply = { index: number; metadata: Metadata }[];

/** Phones answer slowly, so waiting for one file at a time takes too long. */
const AT_ONCE = 8;
/** The first results come at once, and the page is not busy with each one. */
const REPORT_MS = 100;

const UNKNOWN: Metadata = {
  capturedAt: null,
  utcOffset: null,
  orientation: 1,
  details: {},
  thumbnail: null,
};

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
