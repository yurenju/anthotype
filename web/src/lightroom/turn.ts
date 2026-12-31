// Turns a photo the way Lightroom shows it, as if someone had done it here: a step
// after the opened photo, with pictures for the library. So it can be undone,
// and resetting the photo brings back the way the file stands.
//
// - The pictures are made first. When that does not work, there is no step either.
// - The step counts only when nobody has edited the file before. The cloud says so,
//   and this device says whether it has steps that the cloud has not seen.
// - Then the pictures. When this stops in between, it is done once more: the ids
//   come from the file, so it is the same step, and nothing happens twice.
import type { EditsBatch } from '../../../shared/edits.ts';
import type { AppError, ErrorCode } from '../../../shared/errors.ts';
import { type FileKind, type Photo, previewPath } from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import type { Author } from '../author.ts';
import type { trySend } from '../cloud/api.ts';
import { turn, wholeCrop } from '../crop.ts';
import { addStep, type History, type Made, newHistory } from '../history.ts';
import type { Images, ImagesRequest } from '../import/images.worker.ts';
import { fileOfPreview, originalPreviewOf } from '../library/file-pictures.ts';
import { initialParams, type PhotoKind } from '../params.ts';
import { trySendEdits, trySendPicture } from '../sync/cloud-edits.ts';
import type { Upright } from './read-catalog.ts';

/** Quarter turns to the right. */
export type Turns = 0 | 1 | 2 | 3;
/** What each direction of EXIF asks for. */
const TURNS: Readonly<Record<number, number>> = { 1: 0, 6: 1, 3: 2, 8: 3 };

/** From the way a file stands to the way Lightroom shows it. 0 when one of them is mirrored. */
export function turnsBetween(file: number | null, shown: Upright): Turns {
  const [from, to] = [TURNS[file ?? 0], TURNS[shown]];
  return from === undefined || to === undefined ? 0 : (((to - from + 4) % 4) as Turns);
}

const NAMES = ['', '向右轉 90°', '轉 180°', '向左轉 90°'];

/** The same as pressing the button. `size` is the one before. */
export function turnedHistory(
  kind: PhotoKind,
  size: { width: number; height: number },
  turns: Turns,
  made: Made,
): History {
  const params = initialParams(kind);
  let crop = wholeCrop(size);
  if (turns === 3) crop = turn(crop, -1);
  else for (let i = 0; i < turns; i++) crop = turn(crop, 1);
  return addStep(newHistory(params), NAMES[turns] ?? '', { ...params, crop }, made);
}

/** The same on every device and each time. */
async function idFor(around: TurnSurroundings, text: string): Promise<string> {
  const hex = await around.digest(new TextEncoder().encode(text).buffer);
  const at = [0, 8, 12, 16, 20, 32];
  return at
    .slice(1)
    .map((end, i) => hex.slice(at[i], end))
    .join('-');
}

/**
 * Long ago, so that whatever someone does on another device at the same time is
 * later, and stays. Of a JPEG and a RAW, the library shows the JPEG.
 */
const LONG_AGO = Date.UTC(2000, 0, 1);

export interface TurnSurroundings {
  tryApi: typeof trySend;
  /** A picture from the cloud. */
  tryFetchImage(path: string): Promise<Result<Blob>>;
  tryMakeImages(request: ImagesRequest): Promise<Result<Images>>;
  /** This device has steps of the file that are not in the cloud. */
  hasOwnSteps(hash: string): Promise<Result<boolean>>;
  /** SHA-256 in hex. */
  digest(bytes: ArrayBuffer): Promise<string>;
  me: Author;
  now(): number;
}
export interface ToTurn {
  hash: string;
  /** The id of its photo in the library. */
  photo: string;
  kind: FileKind;
  turns: Turns;
  /** Of this file, when it has just been made. */
  preview: Blob | null;
  tryOpenFile(): Promise<Result<File>>;
}

/** - `kept`: someone has edited it, or it is gone. Nothing was changed. */
export type TurnEnd = 'turned' | 'kept';
const GONE = new Set<ErrorCode>(['FILE_UNKNOWN', 'PHOTO_ERASED', 'NOT_FOUND', 'EDITS_CONFLICT']);
const endWith = (error: AppError): Result<TurnEnd> =>
  GONE.has(error.code) ? ok('kept') : failed(error);

export async function tryTurn(around: TurnSurroundings, file: ToTurn): Promise<Result<TurnEnd>> {
  const { hash, turns, kind } = file;
  const own = await around.hasOwnSteps(hash);
  if (!own.ok) return own;
  if (own.value || turns === 0) return ok('kept');
  const step = await idFor(around, `turned step ${turns} ${hash}`);
  const write = await idFor(around, `turned write ${turns} ${hash}`);

  const photo = file.preview ? null : await around.tryApi<Photo>(`/api/photos/${file.photo}`);
  if (photo && !photo.ok) return endWith(photo.error);
  const known = photo?.value;
  if (known?.files.find((other) => other.hash === hash)?.edits?.revision) {
    // Only this page may have done it, and has stopped after that.
    const edits = await around.tryApi<EditsBatch>(`/api/files/${hash}/edits?from=0`);
    if (!edits.ok) return endWith(edits.error);
    if (edits.value.write !== write) return ok('kept');
    if (edits.value.pictured === step) return ok('turned');
  }

  const made = await tryMake(around, file, known ?? null);
  if (!made.ok) return made;
  const { width, height, color, thumbnail, preview } = made.value;
  const photoKind: PhotoKind = kind === 'raw' ? 'raw' : 'image';
  const before = turns % 2 ? { width: height, height: width } : { width, height };
  const at = around.now();
  const history = turnedHistory(photoKind, before, turns, { by: around.me, at });
  const steps = history.steps.map((each, i) =>
    i === history.current ? { ...each, id: step } : each,
  );
  const stored = await trySendEdits(around.tryApi, hash, {
    ...{ write, after: null, keep: 0, steps, ids: steps.map(({ id }) => id) },
    ...{ current: history.current, editedAt: LONG_AGO + (kind === 'raw' ? 0 : 1000) },
  });
  if (!stored.ok) return endWith(stored.error);
  if (stored.value.pictured === step) return ok('turned');
  const named = async (blob: Blob) => ({
    blob,
    hash: await around.digest(await blob.arrayBuffer()),
  });
  const sent = await trySendPicture(around.tryApi, hash, {
    ...{ step, isOriginal: false, ratio: width / height, color, madeAt: at },
    ...{ thumbnail: await named(thumbnail), preview: await named(preview) },
  });
  return sent.ok ? ok('turned') : endWith(sent.error);
}

/** From a picture that is there, because that needs neither the original nor the decoder. */
async function tryMake(
  around: TurnSurroundings,
  file: ToTurn,
  photo: Photo | null,
): Promise<Result<Images>> {
  const { hash, kind, turns } = file;
  let source = file.preview;
  const name =
    photo?.files.find((other) => other.hash === hash)?.preview ??
    (photo && fileOfPreview(photo) === hash ? originalPreviewOf(photo) : null);
  if (!source && photo && name) {
    const received = await around.tryFetchImage(previewPath(photo.id, name));
    if (received.ok) source = received.value;
    else if (received.error.code !== 'NOT_FOUND') return received;
  }
  if (source) return around.tryMakeImages({ kind: 'other', file: source, turns });
  const opened = await file.tryOpenFile();
  return opened.ok ? around.tryMakeImages({ kind, file: opened.value, turns }) : opened;
}

/** Another try is not going to help, but another import may. */
export const isHopeless = ({ code }: AppError): boolean => /^(RAW|IMAGE|DEVICE_FILE)_/.test(code);
