// What the page shows about imports. Small, because the button for it is there
// from the start; `importer.ts` and everything it needs come later.
import type { ErrorCode } from '../../../shared/errors.ts';
import { Store, useStore } from '../store.ts';

/** From the card or folder to this device. */
export interface Copying {
  running: boolean;
  photos: number;
  photosDone: number;
  bytes: number;
  bytesDone: number;
  /** Chosen files that are not on this device, and why. They are still where they were. */
  missed: { name: string; code: ErrorCode }[];
  /** The names of files that wait on this device already, perhaps under another name. */
  duplicates: string[];
}

/** From this device to the cloud. */
export interface Uploading {
  /** Files still wait, and not only those that were given up. */
  busy: boolean;
  photos: number;
  photosDone: number;
  bytes: number;
  bytesDone: number;
  /** The names of files that were tried several times. */
  failed: { name: string; code: ErrorCode }[];
  /** The names of files that were in the library already. */
  duplicates: string[];
  minutesLeft: number | null;
  /** Nothing gets through at the moment. It is tried again without being asked. */
  trouble: ErrorCode | null;
}

export interface ImportStatus {
  /** Null until it is known what waits on this device. */
  uploading: Uploading | null;
  /** The last import in this tab. */
  copying: Copying | null;
  paused: boolean;
  /** The screen that asks what to import. */
  confirming: boolean;
  /** What has just happened. */
  message: string | null;
}

export const imports = new Store<ImportStatus>({
  uploading: null,
  copying: null,
  paused: false,
  confirming: false,
  message: null,
});
export const useImports = <S>(select: (status: ImportStatus) => S): S => useStore(imports, select);

let timer: ReturnType<typeof setTimeout> | undefined;
/** Something that was just done. Problems need more than a moment. */
export function announce(message: string): void {
  clearTimeout(timer);
  imports.set({ message });
  timer = setTimeout(() => imports.set({ message: null }), 4000);
}
