// What the page shows about the steps on their way. Small, because the library
// needs it from the start; everything else in this folder comes later.
import type { ErrorCode } from '../../../shared/errors.ts';
import { Store, useStore } from '../store.ts';

export interface SyncedPhoto {
  /** How many steps someone sees. Null when an older version did not say it. */
  current: number | null;
  /** Of the cloud, as far as this device knows. */
  revision: number;
  isSynced: boolean;
  /** The id of the library that has said so. Null when none has. */
  library: string | null;
  /** What its original takes on this device. 0 when only the steps are here. */
  bytes: number;
}
export interface SyncStatus {
  /** Photos that were edited on this device, by the hash of their original. Null until they are read. */
  photos: ReadonlyMap<string, SyncedPhoto> | null;
  /** Why nothing gets through at the moment. It is tried again without being asked. */
  trouble: ErrorCode | null;
  /** Why single photos wait. `FILE_UNKNOWN`: they are not in the library. */
  problems: ReadonlyMap<string, ErrorCode>;
}

export const syncing = new Store<SyncStatus>({ photos: null, trouble: null, problems: new Map() });
export const useSyncing = <S>(select: (status: SyncStatus) => S): S => useStore(syncing, select);

/** For these, it makes no difference whether someone logs in again. */
const NEVER_SENT = new Set<ErrorCode | undefined>(['FILE_UNKNOWN', 'EDITS_OF_OTHER_FILE']);
/** Photos of the library whose steps are still to be sent. */
export const countUnsynced = ({ photos, problems }: SyncStatus): number =>
  [...(photos ?? [])].filter(([id, { isSynced }]) => !isSynced && !NEVER_SENT.has(problems.get(id)))
    .length;

/** The originals that are on this device for the next time that someone edits them. */
export function countKept({ photos }: SyncStatus): { photos: number; bytes: number } {
  const sizes = [...(photos?.values() ?? [])]
    .map(({ bytes }) => bytes)
    .filter((bytes) => bytes > 0);
  return { photos: sizes.length, bytes: sizes.reduce((sum, bytes) => sum + bytes, 0) };
}

export interface SyncText {
  icon: 'done' | 'sending' | 'waiting';
  text: string;
  /** Next to something else. */
  short?: string;
  /** Only someone can do something about it. */
  needsLogin?: boolean;
}

const SENDING: SyncText = { icon: 'sending', text: '同步中…' };
const WAITING: { [code in ErrorCode]?: Omit<SyncText, 'icon'> } = {
  OFFLINE: { text: '等網路，先存在這裡', short: '等網路同步' },
  LOGIN_REQUIRED: { text: '登入後同步', needsLogin: true },
  FILE_UNKNOWN: { text: '等照片上傳，先存在這裡', short: '等照片上傳' },
  EDITS_OF_OTHER_FILE: {
    text: '雲端修的是同一張照片的另一個檔案，這些步驟只留在這裡',
    short: '只留在這裡',
  },
  EDITS_TOO_NEW: { text: '更新頁面後才能同步' },
};
const REFUSED = { text: '雲端沒有收下，等一下再送', short: '等一下再同步' };

/** Without a problem, it is just on its way. */
export function describeSync(isSynced: boolean, problem: ErrorCode | null): SyncText {
  if (isSynced) return { icon: 'done', text: '已同步' };
  // Another device was faster, and nobody has to know.
  if (!problem || problem === 'EDITS_CONFLICT' || problem === 'EDITS_INCOMPLETE') return SENDING;
  return { icon: 'waiting', ...(WAITING[problem] ?? REFUSED) };
}

/** In the information about a photo. Null when nothing is known. */
export function describeEdits(
  local: SyncedPhoto | undefined,
  cloud: { current: number; revision: number } | null | undefined,
  problem: ErrorCode | null,
): string | null {
  // After the last look, this device or another one may have gone on.
  const isLocal = local && (!local.isSynced || local.revision >= (cloud?.revision ?? 0));
  const current = isLocal ? (local.current ?? cloud?.current) : cloud?.current;
  if (current === undefined) return cloud === null ? '還沒修過' : null;
  if (current === 0) return '還沒修過';
  const isSynced = !isLocal || local.isSynced;
  const { text, short = text } = describeSync(isSynced, problem);
  return `${current} 步，${short}`;
}
