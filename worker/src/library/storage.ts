// Where files are in R2, and what its errors mean.
//
// An original has its hash as its name, and R2 refuses to store it when the
// content has another hash. So whatever goes wrong before, nothing under
// `originals/` is ever incomplete or overwritten with something else.
import { ok, type Result } from '../../../shared/result.ts';
import { failure } from './failure.ts';

export const originalKey = (hash: string) => `originals/${hash}`;
/** A large original, put together from its parts, but not checked yet. */
export const uploadKey = (uploadId: string) => `uploads/${uploadId}`;

export type ImageKind = 'thumbnail' | 'preview';
/**
 * The name is the start of the hash of the image. It is short, because the list
 * has one for each photo, and only has to be unique within a photo.
 */
export const imageKey = (kind: ImageKind, photoId: string, name: string) =>
  imageFolder(kind, photoId) + name;
/** Old images stay in it when newer ones come. */
export const imageFolder = (kind: ImageKind, photoId: string) => `${kind}s/${photoId}/`;

const codeOf = (error: unknown): number => {
  const message = error instanceof Error ? error.message : '';
  return Number(message.match(/\((\d+)\)\s*$/)?.[1]);
};
const BAD_DIGEST = 10037;
const NO_SUCH_UPLOAD = 10024;
const INVALID_PART = 10025;

export async function tryStorage<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return ok(await work());
  } catch (error) {
    switch (codeOf(error)) {
      case BAD_DIGEST:
        return failure('UPLOAD_CORRUPT', 'The content does not match its hash.');
      case INVALID_PART:
        return failure('UPLOAD_INCOMPLETE', 'Some parts have to come again.');
      case NO_SUCH_UPLOAD:
        return failure('UPLOAD_GONE', 'This upload is over.');
      default:
        console.error(error);
        return failure('STORAGE_FAILED', 'The file storage did not answer.');
    }
  }
}
