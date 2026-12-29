// Which file of the open photo someone looks at, for this page. No decisions
// here, see viewer.ts.
import { cloud, tryApi, tryReceive, trySend } from '../cloud/api.ts';
import { queue } from '../import/queue.ts';
import { digest } from '../shrink.ts';
import { useStore } from '../store.ts';
import { developFile, whenDrawn } from '../ui/library/edit-part.ts';
import { editing } from './edit-status.ts';
import { looks } from './looks.ts';
import { PlainPreviews } from './plain-previews.ts';
import { loadImage, previews } from './previews.ts';
import { newIdOf } from './queued.ts';
import { FileViewer, type Viewing } from './viewer.ts';

/** There is one for the page. */
export const plain = new PlainPreviews({
  ...{ trySend, digest },
  onReady: (work) => {
    addEventListener('online', work);
    let { state } = cloud.get();
    cloud.subscribe(() => {
      const before = state;
      ({ state } = cloud.get());
      if (state !== before && state === 'logged-in') work();
    });
  },
});

/** Before a logout. Resolves when nothing about a file is written on this device anymore. */
export async function stopViewing(): Promise<void> {
  await viewer.close();
  // The editor may still have a picture for `plain`.
  await whenDrawn();
}

/** There is one for the page. */
export const viewer = new FileViewer({
  ...{ previews, looks, plain, editing, loadImage },
  settle: async (photo) => {
    await whenDrawn();
    await looks.open(photo);
  },
  tryDevelop: developFile,
  whyNot: async (photo, image) => {
    // This also brings back the login.
    const there = await tryApi(`/api/photos/${photo}`);
    if (!there.ok) return there.error.code === 'NOT_FOUND' ? 'FILE_UNKNOWN' : there.error.code;
    const answer = await tryReceive(image, {}, () => {});
    return answer.ok ? 'STORAGE_FAILED' : answer.error.code;
  },
  newIdOf: (photo) => newIdOf(queue, photo),
});
export const useViewing = <S>(select: (viewing: Viewing) => S): S => useStore(viewer.store, select);
