import type { CopyFolder } from '../copies.ts';
import type { SpaceReply, SpaceRequest } from './space.worker.ts';

/**
 * How many of these bytes still fit on this device, or null when nobody knows.
 * It waits while a tab copies, because that tab could not write at that moment.
 */
export async function measureSpace(
  folder: CopyFolder,
  wanted: number,
  signal: AbortSignal,
): Promise<number | null> {
  try {
    return await navigator.locks.request(folder.lock, { signal }, () => ask(folder, { wanted }));
  } catch (thrown) {
    if (!signal.aborted) console.warn(thrown);
    return null;
  }
}

async function ask(folder: CopyFolder, request: SpaceRequest): Promise<SpaceReply> {
  const worker = new Worker(new URL('./space.worker.ts', import.meta.url), {
    type: 'module',
    name: folder.name,
  });
  try {
    return await new Promise((resolve) => {
      worker.onmessage = ({ data }: MessageEvent<SpaceReply>) => resolve(data);
      worker.onerror = () => resolve(null);
      worker.postMessage(request);
    });
  } finally {
    worker.terminate();
  }
}
