import type { PhotoEdits } from '../../../shared/edits.ts';
// What the library shows while someone wants to edit a photo. Small, because
// the button for it is there from the start; everything else comes later.
import type { ErrorCode } from '../../../shared/errors.ts';
import type { FileKind } from '../../../shared/library.ts';
import { Store, useStore } from '../store.ts';
import { describeEdits, type SyncStatus } from '../sync/status.ts';
import { describeFormat } from './details.ts';
import type { ShownFile } from './files.ts';
import type { Opened } from './preview-loader.ts';

export interface EditStatus {
  /** What the rest is about. It says nothing about other photos. */
  photo: string | null;
  /** `open` once the edit page has the photo, also when it says why it cannot be edited. */
  step: 'idle' | 'preparing' | 'downloading' | 'open';
  /** Bytes of the original, while it is downloaded. */
  done: number;
  all: number;
  /** Why it was not opened the last time. */
  error: ErrorCode | null;
}

export const NOTHING: EditStatus = { photo: null, step: 'idle', done: 0, all: 0, error: null };
export const editing = new Store<EditStatus>(NOTHING);
export const useEditing = <S>(select: (status: EditStatus) => S): S => useStore(editing, select);

/** Among those that have no kind of their own. Browsers show more than the editor opens. */
const OPENS = /\.(png|webp|avif|heic|heif|hif)$/i;
const canOpen = ({ kind, name }: ShownFile) => kind !== 'other' || OPENS.test(name);

/**
 * The file of a photo that is edited: the one that was edited before (`edited`),
 * or else the RAW. Without a RAW, the TIFF comes first, because it usually has
 * more in it than the others.
 */
export function findEditable(files: readonly ShownFile[], edited?: string): ShownFile | null {
  const all = files.filter(canOpen);
  const first = (wanted: FileKind) => all.find(({ kind }) => kind === wanted);
  const before = all.find(({ hash }) => hash === edited);
  return before ?? first('raw') ?? first('tiff') ?? all[0] ?? null;
}

/** Then no other file is edited instead, unless someone has done that before. */
export const hasRaw = (files: readonly ShownFile[]): boolean =>
  files.some(({ kind }) => kind === 'raw');

/**
 * How many steps the photo has, and whether all devices have them. Null while
 * nothing is known, and for a photo that nothing opens.
 */
export function describeSteps(
  files: readonly ShownFile[],
  edits: PhotoEdits | null | undefined,
  { photos, problems, trouble }: SyncStatus,
): string | null {
  const stepsOf = ({ hash }: ShownFile) => photos?.get(hash)?.current ?? 0;
  const edited = edits?.file ?? files.find((file) => stepsOf(file) > 0)?.hash;
  const file = findEditable(files, edited);
  if (!file) return null;
  const { hash } = file;
  const text = describeEdits(photos?.get(hash), edits, problems.get(hash) ?? trouble);
  // The library does not open these, so nobody would know that they are there.
  const kept = files
    .filter((other) => other !== file && problems.get(other.hash) === 'EDITS_OF_OTHER_FILE')
    .map((other) => `${other.name} 的 ${stepsOf(other)} 步只留在這台裝置`);
  return [text, ...kept].filter(Boolean).join('。') || null;
}

type Known = Pick<Opened, 'state' | 'photo' | 'files'>;

/** Whether no other file can still turn up. */
export const areAllKnown = ({ state, photo }: Known): boolean =>
  photo !== null || state === 'done' || state === 'gone';

/** Why the photo cannot be edited, or null when it can or nobody knows yet. */
export function describeObstacle(opened: Known | undefined): string | null {
  const { files } = opened ?? {};
  if (!opened || !files?.length || !areAllKnown(opened) || findEditable(files)) return null;
  const formats = new Set(files.map(({ name }) => describeFormat(name)));
  return `只有 ${[...formats].join('、')} 的照片還不能修`;
}

const inMegabytes = (bytes: number) => (bytes / 1e6).toFixed(1);

/** What stands below the photo. Null when there is nothing to say. */
export function describeEditing({ step, done, all }: EditStatus): string | null {
  if (step === 'preparing') return '處理中…';
  if (step === 'downloading') return `下載原檔 ${inMegabytes(done)} / ${inMegabytes(all)} MB`;
  return null;
}
