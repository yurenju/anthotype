// Reads the starts of the chosen files, away from the page.
import { encode, shrink, THUMBNAIL } from '../shrink.ts';
import { type Metadata, readMetadata, UNKNOWN } from './exif.ts';

/** In the order in which they are done. */
export type ScanReply = { index: number; metadata: Metadata; isUnreadable?: boolean }[];

/**
 * Android opens one chosen file after the other anyway, and five at once took
 * twice as long as one by one.
 */
const AT_ONCE = /android/i.test(navigator.userAgent) ? 1 : 8;
/** The first results come at once, and the page is not busy with each one. */
const REPORT_MS = 100;

/** The small picture of a Pixel has up to 2.5 MB, which is too much for hundreds of files. */
const LARGE = 100_000;

async function lighten(metadata: Metadata): Promise<Metadata> {
  const { thumbnail } = metadata;
  if (!thumbnail || thumbnail.size <= LARGE) return metadata;
  try {
    const image = await createImageBitmap(thumbnail);
    const small = await encode(shrink(image, THUMBNAIL), 0.8, 0.8);
    image.close();
    return { ...metadata, thumbnail: small };
  } catch (thrown) {
    // Then the cell shows its name.
    console.warn(thrown);
    return { ...metadata, thumbnail: null };
  }
}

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
      try {
        done.push({ index, metadata: await lighten(await readMetadata(files[index] as File)) });
      } catch {
        // Copying it will fail as well, and then the page says so.
        done.push({ index, metadata: UNKNOWN, isUnreadable: true });
      }
      if (performance.now() - last > REPORT_MS) report();
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  report();
  self.close();
});
