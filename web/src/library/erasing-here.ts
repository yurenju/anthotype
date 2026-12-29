// Deleting for good on this page, and what this device does about photos that
// someone has deleted for good anywhere. It loads after the first screen. No
// decisions here, see erasing.ts and device/kept.ts.
import type { Result } from '../../../shared/result.ts';
import { cloud, tryApi, trySend } from '../cloud/api.ts';
import { uploads } from '../copies.ts';
import { begin } from '../diagnostics/diagnostics.ts';
import { queue } from '../import/queue.ts';
import { filesGoneWith } from '../import/rules.ts';
import { outbox } from '../outbox/this-page.ts';
import { clock } from '../page.ts';
import { address, closePhoto, switchPhoto } from './address.ts';
import { type Erased, Erasing } from './erasing.ts';
import { kept } from './kept.ts';
import { library } from './library.ts';
import { marking } from './marks.ts';
import { selection } from './selecting.ts';
import { shown } from './showing.ts';

/** Someone waits for it. Usually it takes a second, see outbox/sender.ts. */
const LONGEST_WAIT = 10_000;
const LOOK_MS = 200;
/** One request lists and deletes hundreds of files. */
const PATIENCE_MS = 120_000;

async function whenSent(ids: readonly string[]): Promise<void> {
  const until = clock.now() + LONGEST_WAIT;
  while (outbox.hasUnsent(ids) && clock.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  }
}

/**
 * Files that still wait for their upload, also those that only stay to count
 * them. What someone has chosen again becomes a new photo.
 */
async function forgetQueued(ids: readonly string[]): Promise<void> {
  const files = [...queue.files.values()];
  const remove = filesGoneWith(files, new Set(ids)).map(({ id }) => id);
  if (remove.length === 0) return;
  const removed = await queue.tryChange({ remove });
  if (!removed.ok) return console.warn(removed.error);
  for (const id of remove) await uploads.remove(id);
}

const erasing = new Erasing({
  ...{ tryApi, begin, clock, whenSent },
  send: (path, init) => trySend(path, { ...init, signal: AbortSignal.timeout(PATIENCE_MS) }),
  onBegun: async (ids) => {
    marking.forget(ids);
    if (queue.isRead) await forgetQueued(ids);
    await library.refreshAgain();
  },
});

/** Those that someone has been asked about. After that, nothing on the screen is about them. */
export async function tryErasePhotos(ids: readonly string[]): Promise<Result<Erased>> {
  const { photo } = address.get();
  const next = photo && shown.state.list?.neighborOf(photo);
  const result = await erasing.tryErase(ids);
  if (!result.ok || result.value.erased === 0) return result;
  if (selection.state.mask) selection.stop();
  if (photo && address.get().photo === photo) {
    if (next) switchPhoto(next);
    else closePhoto();
  }
  return result;
}

/** Call it once. */
export function start(): void {
  let wasIn = false;
  const look = () => {
    const isIn = cloud.get().state === 'logged-in' && !cloud.get().expired;
    if (isIn && !wasIn) void erasing.goOn();
    wasIn = isIn;
  };
  cloud.subscribe(look);
  look();
  library.onGone((ids) => {
    // The page would still say that one of them came back.
    marking.forget(ids);
    void kept.forgetErased();
  });
  void kept.forgetErased();
}
