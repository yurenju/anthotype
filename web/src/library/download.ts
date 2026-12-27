import { AppError } from '../../../shared/errors.ts';
import { originalPath, type Photo } from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { tryApi } from '../cloud/api.ts';

/**
 * Hands an original to the downloads of the browser. A link alone would save
 * an error, or show it instead of the page, when the login has expired. So
 * this asks for the photo first, which also brings back the login.
 */
export async function tryDownload(photoId: string, hash: string): Promise<Result<null>> {
  const photo = await tryApi<Photo>(`/api/photos/${photoId}`);
  if (!photo.ok) return photo;
  const file = photo.value.files.find((file) => file.hash === hash);
  if (!file?.stored) {
    const message = 'this original is not in the cloud';
    return failed(new AppError({ code: 'NOT_FOUND', stage: 'download', message }));
  }
  const link = document.createElement('a');
  link.href = originalPath(hash);
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  return ok(null);
}
