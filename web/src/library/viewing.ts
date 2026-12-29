// Which file of the open photo someone looks at, for this page. No decisions
// here, see viewer.ts.
import { cloud, tryApi, trySend } from '../cloud/api.ts';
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

/** There is one for the page. */
export const viewer = new FileViewer({
  ...{ previews, looks, plain, editing, loadImage },
  settle: async (photo) => {
    await whenDrawn();
    await looks.open(photo);
  },
  tryDevelop: async (photo, file, report, controller) => {
    const made = await developFile(photo, file, report, controller);
    if (made.ok) plain.add(file.hash, made.value);
    return made;
  },
  whyNot: async (photo) => {
    const answer = await tryApi(`/api/photos/${photo}`);
    return answer.ok ? 'STORAGE_FAILED' : answer.error.code;
  },
  newIdOf: (photo) => newIdOf(queue, photo),
});
export const useViewing = <S>(select: (viewing: Viewing) => S): S => useStore(viewer.store, select);
