// The large images of the open photo and of the ones next to it, for this page.
import { tryApi } from '../cloud/api.ts';
import { begin } from '../diagnostics/diagnostics.ts';
import { queue } from '../import/queue.ts';
import { imports } from '../import/status.ts';
import { clock } from '../page.ts';
import { useStore } from '../store.ts';
import { address, switchPhoto } from './address.ts';
import { known } from './known.ts';
import { library } from './library.ts';
import { type Opened, Previews } from './preview-loader.ts';

export async function loadImage(
  url: string,
  signal: AbortSignal,
  onDownload = () => {},
): Promise<HTMLImageElement | null> {
  const image = new Image();
  image.alt = '';
  image.draggable = false;
  // Without an address, the browser stops loading it.
  signal.addEventListener('abort', () => image.removeAttribute('src'));
  image.addEventListener('load', onDownload, { once: true });
  image.src = url;
  try {
    await image.decode();
  } catch {
    return null;
  }
  // It is decoded already. This only makes sure that it is drawn with the
  // same frame that hides the thumbnail.
  image.decoding = 'sync';
  return image;
}

/** There is one for the page. */
export const previews = new Previews({
  ...{ library, queue, imports, address, switchPhoto, tryApi, known, loadImage, begin, clock },
  onOnline: (work) => addEventListener('online', work),
});
export const useOpened = (): ReadonlyMap<string, Opened> =>
  useStore(previews.store, ({ opened }) => opened);
