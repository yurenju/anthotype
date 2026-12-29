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
}
export interface Problem {
  name: string;
  code: ErrorCode;
}

/** From this device to the cloud. */
export interface Uploading {
  /** Files still wait, and not only those that were given up. */
  busy: boolean;
  photos: number;
  photosDone: number;
  bytes: number;
  bytesDone: number;
  /** Originals that were tried several times. */
  failed: Problem[];
  /** Files whose original is safe, but not their thumbnail or preview. */
  withoutImages: Problem[];
  /** Files whose pictures cannot be made now, because the decoder has not loaded. */
  imagesLater: number;
  /** The names of files whose content the library had already. */
  duplicates: string[];
  /** The same, but the content only waits on this device. */
  waitingDuplicates: string[];
  /** Photos that turned out to be in the trash, and are still there. */
  inTrash: number;
  minutesLeft: number | null;
  /** Nothing gets through at the moment. It is tried again without being asked. */
  trouble: ErrorCode | null;
}

export interface ImportStatus {
  /** Null until it is known what waits on this device. */
  uploading: Uploading | null;
  /** Why nobody knows that. */
  problem: ErrorCode | null;
  /** The last import in this tab. */
  copying: Copying | null;
  /** Chosen files that are not on this device, until someone has dealt with them. */
  missed: Problem[];
  /** Whether this page can still read some of them. */
  canRetry: boolean;
  paused: boolean;
  /** The screen that asks what to import. */
  confirming: boolean;
  /** What has just happened. */
  message: string | null;
}

export const imports = new Store<ImportStatus>({
  uploading: null,
  problem: null,
  copying: null,
  missed: [],
  canRetry: false,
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
