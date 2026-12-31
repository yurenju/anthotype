// What the page shows about imports. Small, because the button for it is there
// from the start; `importer.ts` and everything it needs come later.
import type { ErrorCode } from '../../../shared/errors.ts';
import type { LeftOut } from '../lightroom/plan.ts';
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

/** From the folder of Lightroom to the cloud, see lightroom/mover.ts. */
export interface Moving {
  /** Of this import. */
  id: string;
  /**
   * - `permission`: the browser has to ask someone whether it may read the folder.
   * - `folder`: it is not there, for example because a disk was taken away.
   * - `done`: until someone has read how it ended.
   */
  state: 'running' | 'paused' | 'permission' | 'folder' | 'done';
  photos: number;
  photosDone: number;
  bytes: number;
  bytesDone: number;
  /** Photos that did not come over, by the reason. */
  leftOut: LeftOut;
  /** Photos that were in the library before and only get what Lightroom says about them. */
  marks: number;
  marksLeft: number;
  /** Albums that have got photos. */
  albums: number;
  /** Photos that should have been turned as well. The next import tries it again. */
  notTurned: number;
  /** An older version has begun it, so albums and directions need another import. */
  withoutAlbums: boolean;
  minutesLeft: number | null;
  trouble: ErrorCode | null;
  /** It only goes on when someone says so, and they may not know that. */
  isInterrupted: boolean;
  /** All that is left are files that the usual import is sending, or that wait there. */
  isWaiting: boolean;
  /** Goes up when the library looks different, and its list should come again. */
  news: number;
}

export interface ImportStatus {
  /** Null until it is known what waits on this device. */
  uploading: Uploading | null;
  /** Why nobody knows that. */
  problem: ErrorCode | null;
  /** What comes over from Lightroom. */
  lightroom: Moving | null;
  /** The last import in this tab. */
  copying: Copying | null;
  /** Chosen files that are not on this device, until someone has dealt with them. */
  missed: Problem[];
  /** Whether this page can still read some of them. */
  canRetry: boolean;
  paused: boolean;
  /** The screen that asks what to import. */
  confirming: boolean;
  /** The screen for the folders of Lightroom. */
  choosingLightroom: boolean;
  /** The panel of the backup is open, or will be when the screen for Lightroom has closed. */
  showsPanel: boolean;
  /** What has just happened. */
  message: string | null;
}

export const imports = new Store<ImportStatus>({
  uploading: null,
  problem: null,
  lightroom: null,
  copying: null,
  missed: [],
  canRetry: false,
  paused: false,
  confirming: false,
  choosingLightroom: false,
  showsPanel: false,
  message: null,
});
export const useImports = <S>(select: (status: ImportStatus) => S): S => useStore(imports, select);
export const isPanelOpen = ({ showsPanel, choosingLightroom }: ImportStatus): boolean =>
  showsPanel && !choosingLightroom;

let timer: ReturnType<typeof setTimeout> | undefined;
/** Something that was just done. Problems need more than a moment. */
export function announce(message: string): void {
  clearTimeout(timer);
  imports.set({ message });
  timer = setTimeout(() => imports.set({ message: null }), 4000);
}
