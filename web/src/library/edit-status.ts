// What the library shows while someone wants to edit a photo. Small, because
// the button for it is there from the start; everything else comes later.
import type { ErrorCode } from '../../../shared/errors.ts';
import { Store, useStore } from '../store.ts';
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

/** With a JPG and a RAW, it is the RAW. */
export const findRaw = (files: readonly ShownFile[]): ShownFile | null =>
  files.find(({ kind }) => kind === 'raw') ?? null;

type Known = Pick<Opened, 'state' | 'photo' | 'files'>;

/** Whether no other file can still turn up. */
export const areAllKnown = ({ state, photo }: Known): boolean =>
  photo !== null || state === 'done' || state === 'gone';

/** Why the photo cannot be edited, or null when it can or nobody knows yet. */
export function describeObstacle(opened: Known | undefined): string | null {
  const { files } = opened ?? {};
  if (!opened || !files?.length || !areAllKnown(opened) || findRaw(files)) return null;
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
