// Brings an original from the cloud to this page. Whether its content is right
// is found out while it is stored, see device/photos.ts.
import { AppError } from '../../../shared/errors.ts';
import { originalPath, type Photo } from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { tryApi, tryReceive } from '../cloud/api.ts';
import type { ShownFile } from './files.ts';

interface Cloud {
  tryApi: typeof tryApi;
  tryReceive: typeof tryReceive;
}

export async function tryFetchOriginal(
  { tryApi, tryReceive }: Cloud,
  photoId: string,
  { hash, name, size }: Pick<ShownFile, 'hash' | 'name' | 'size'>,
  onBytes: (bytes: number) => void,
  signal: AbortSignal,
): Promise<Result<File>> {
  // This also brings back the login, and it knows about uploads of other devices.
  const photo = await tryApi<Photo>(`/api/photos/${photoId}`, { signal });
  if (!photo.ok) return photo;
  if (!photo.value.files.find((file) => file.hash === hash)?.stored) {
    const message = 'this original is not in the cloud';
    return failed(new AppError({ code: 'ORIGINAL_ELSEWHERE', stage: 'original', message }));
  }
  // The browser would keep a second copy, also of one that is damaged.
  const init: RequestInit = { signal, cache: 'no-store' };
  const content = await tryReceive(originalPath(hash), init, onBytes);
  if (!content.ok) return content;
  if (content.value.size !== size) {
    const message = `${content.value.size} instead of ${size} bytes`;
    return failed(new AppError({ code: 'ORIGINAL_CORRUPT', stage: 'original', message }));
  }
  return ok(new File([content.value], name));
}
