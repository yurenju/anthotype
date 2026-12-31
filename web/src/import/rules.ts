// Decisions about the files of the queue, without doing anything.
import type { ErrorCode } from '../../../shared/errors.ts';
import { isTime, MAX_FILES_PER_REQUEST } from '../../../shared/library.ts';
import type { Changes, QueuedFile } from './queue.ts';
import type { Moving } from './status.ts';

/** Then a file is left for later, and someone has to look at it. */
export const MAX_ATTEMPTS = 4;

/** What someone has chosen together. For the record of an older page, that is its whole photo. */
const choiceOf = ({ choice, photo }: QueuedFile): string => choice ?? photo;

/**
 * Says which photo each file goes away with when that one is deleted for good:
 * the one that the cloud has accepted it into, or another file of the same
 * choice. In all other cases, null: then this may be the only copy of what
 * someone wants to have, whatever this device knows about the photo.
 */
export function acceptedPhotos(files: readonly QueuedFile[]): (file: QueuedFile) => string | null {
  const own = ({ photoId, acceptedInto }: QueuedFile) => photoId ?? acceptedInto ?? null;
  const ids = new Map<string, string>();
  for (const file of files) {
    const id = own(file);
    if (id) ids.set(choiceOf(file), id);
  }
  // Older pages have removed the copy before the announcement.
  return (file) => own(file) ?? ids.get(choiceOf(file)) ?? (file.stored ? file.joins : null);
}
/** Says which photo of the library each file belongs to, or null when nobody knows. */
export function knownPhotos(files: readonly QueuedFile[]): (file: QueuedFile) => string | null {
  const acceptedOf = acceptedPhotos(files);
  // One file of a photo may be announced and the other one not yet.
  const ids = new Map<string, string>();
  for (const file of files) {
    const id = acceptedOf(file) ?? file.joins;
    if (id && (file.photoId || !ids.has(file.photo))) ids.set(file.photo, id);
  }
  return (file) => acceptedOf(file) ?? file.joins ?? ids.get(file.photo) ?? null;
}
/** Says how the library calls the photo of each file, see `LocalPhoto`. */
export function photoIds(files: readonly QueuedFile[]): (file: QueuedFile) => string {
  const knownOf = knownPhotos(files);
  return (file) => knownOf(file) ?? file.photo;
}

/** What goes when these photos were deleted for good. */
export function filesGoneWith(
  files: readonly QueuedFile[],
  photos: ReadonlySet<string>,
): QueuedFile[] {
  const acceptedOf = acceptedPhotos(files);
  return files.filter((file) => photos.has(acceptedOf(file) ?? ''));
}

/** A record that was removed does not come back: its copy is gone as well. */
export const withoutGone = (
  { put = [], images = [], remove = [] }: Changes,
  gone: ReadonlySet<string>,
): Changes => ({
  put: put.filter(({ id }) => !gone.has(id)),
  images: images.filter(([id]) => !gone.has(id)),
  remove,
});

/** Nothing left to do. The record only stays to count it. */
export const isFinished = ({ stored, photoId, needsImages, imagesToSend }: QueuedFile): boolean =>
  stored && photoId !== null && !needsImages && imagesToSend.length === 0;
/** Something can be sent once it is announced. */
export const hasToSend = ({ stored, imagesToSend }: QueuedFile): boolean =>
  !stored || imagesToSend.length > 0;
/** The copy on this device must stay. */
export const needsCopy = ({ stored, needsImages, lightroom }: QueuedFile): boolean =>
  lightroom === undefined && (!stored || needsImages);

/** The library has said that it has this content, so announcing it sends nothing new. */
export const isInLibrary = ({ stored, duplicate }: QueuedFile): boolean => stored || duplicate;

/**
 * Whether its picture may be the one of the photo, as far as this device knows.
 * The library has one already of a photo that was there before, and only a JPEG
 * replaces that. Once the cloud has answered, only a wanted picture is left.
 */
export const mayDecideLook = ({
  kind,
  photoId,
  joins,
}: Pick<QueuedFile, 'kind' | 'photoId' | 'joins'>): boolean =>
  photoId !== null || kind === 'jpeg' || joins === null;

/** Everything that was sent has to be sent again. */
const REFUSED = new Set<ErrorCode>(['UPLOAD_GONE', 'UPLOAD_CORRUPT', 'UPLOAD_INCOMPLETE']);

/** These say something about the cloud, not about one file. */
export const CLOUD_TROUBLE = new Set<ErrorCode>([
  'OFFLINE',
  'CLOUD_UNAVAILABLE',
  'DATABASE_FAILED',
  'DATABASE_BUSY',
  'STORAGE_FAILED',
  'TOO_MANY_TRIES',
]);

/** What a failed upload changes in the record. */
export function afterRefusal(
  { refusals, photoId }: Pick<QueuedFile, 'refusals' | 'photoId'>,
  code: ErrorCode,
): Partial<QueuedFile> {
  return {
    // An upload with missing parts goes on. The other two are over.
    ...((code === 'UPLOAD_GONE' || code === 'UPLOAD_CORRUPT') && { uploadId: null }),
    // Its photo may have been deleted for good, and then it must not come back.
    ...(code === 'FILE_UNKNOWN' && photoId && { photoId: null, acceptedInto: photoId }),
    // In the record, because parts that arrive say nothing about the whole
    // file. Otherwise a damaged one would be sent again and again.
    ...(REFUSED.has(code) && { refusals: refusals + 1 }),
  };
}

/**
 * A failed file that should be tried again, or null when it should not. When
 * the page starts, that is not for files that the cloud has refused
 * completely, or each visit would send all of it several times. When someone
 * asks for it, they get one more try.
 */
export function retried(file: QueuedFile, isAsked: boolean): QueuedFile | null {
  if (!file.failure || (!isAsked && file.refusals >= MAX_ATTEMPTS)) return null;
  return { ...file, failure: null, refusals: Math.min(file.refusals, MAX_ATTEMPTS - 1) };
}

/**
 * The files of the next announcement. All belong to one import, and the files
 * of a photo come together if possible. A file without a capture time only
 * finds its photo when the others are announced before it or together with it,
 * so it waits for them.
 */
export function nextAnnouncement(
  files: readonly QueuedFile[],
  isReady: (file: QueuedFile) => boolean,
  /** Their request was refused together with others. */
  alone: ReadonlySet<string>,
): QueuedFile[] {
  const open = files.filter(({ photoId, failure }) => !photoId && !failure);
  const ready = open.filter(isReady);
  const together = ready.filter(({ id }) => !alone.has(id));
  const waitsFor = new Map<string, number>();
  for (const { photo } of open) waitsFor.set(photo, (waitsFor.get(photo) ?? 0) + 1);
  const byImport = Map.groupBy(together, ({ importId }) => importId);
  for (const sameImport of byImport.values()) {
    const request: QueuedFile[] = [];
    for (const [photo, group] of Map.groupBy(sameImport, ({ photo }) => photo)) {
      const isComplete = group.length === waitsFor.get(photo);
      // The library knows already where these belong.
      const going = group.filter(
        (file) => isComplete || file.capturedAt !== null || isInLibrary(file),
      );
      if (request.length > 0 && request.length + going.length > MAX_FILES_PER_REQUEST) break;
      request.push(...going);
    }
    if (request.length > 0) return request;
  }
  const [first] = ready
    .filter(({ id }) => alone.has(id))
    .toSorted((a, b) => Number(a.capturedAt === null) - Number(b.capturedAt === null));
  return first ? [first] : [];
}

/**
 * Files whose content was here before. The library only has it when the
 * original has arrived there. Records of finished files are removed at some
 * point, so no record means that it has.
 */
export function sortDuplicates(
  duplicates: readonly { name: string; hash: string }[],
  files: readonly QueuedFile[],
): { inLibrary: string[]; waiting: string[] } {
  const waiting = new Set(files.filter(({ stored }) => !stored).map(({ hash }) => hash));
  const names = (isWaiting: boolean) =>
    duplicates.filter(({ hash }) => waiting.has(hash) === isWaiting).map(({ name }) => name);
  return { inLibrary: names(false), waiting: names(true) };
}

/** Some phones say 0, and others have parts of milliseconds. */
export function modifiedAtOf({ lastModified }: Pick<File, 'lastModified'>): number {
  const modified = Math.max(0, Math.trunc(lastModified) || 0);
  return isTime(modified) ? modified : 0;
}
/** Whether a file that is read where someone keeps it looks like it did when it was chosen. */
export const isTouched = (
  { size, modifiedAt }: Pick<QueuedFile, 'size' | 'modifiedAt'>,
  file: File,
): boolean => file.size !== size || modifiedAtOf(file) !== modifiedAt;

/**
 * How much the list of the library differs from what an import from Lightroom has
 * done, which takes hours. Null: not more than before.
 */
export function ageOfList(
  before: Pick<Moving, 'state' | 'news'> | null,
  now: Pick<Moving, 'state' | 'news'> | null,
): 'old' | 'a little old' | null {
  if (!now) return null;
  const isNew = now.news !== (before?.news ?? 0);
  if (now.state === 'running') return isNew ? 'a little old' : null;
  return isNew || before?.state === 'running' ? 'old' : null;
}
