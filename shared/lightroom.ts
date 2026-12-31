// Bringing photos over from Lightroom: what the page asks and tells the Worker.
// The files come like any others, see library.ts. The cloud remembers for each
// photo that its marks have come, so that they come once, whichever device it is.
import type { Flag, Stars } from './library.ts';

export const MAX_LIGHTROOM_PHOTOS = 500;

/** `POST /api/lightroom/check`: a `CheckLightroom`, answered with a `CheckedLightroom`. */
export interface CheckLightroom {
  photos: LightroomPhoto[];
}
export interface LightroomPhoto {
  /** What Lightroom calls it. */
  id: string;
  /** SHA-256 of the file. Null when the catalog does not say it. */
  hash: string | null;
}
/**
 * - `new`: the library has never had it.
 * - `waiting`: it is in the library, but its original has not arrived.
 * - `stored`: its original is safe.
 * - `waiting-in-trash`: the same, but someone has put it into the trash. Its
 *   original may still come, so that the photo is complete when it comes back.
 *   Its other files must not become a new photo.
 * - `removed`: someone has deleted it here, for good or not. It must not come back.
 */
export type LightroomState = 'new' | 'waiting' | 'stored' | 'waiting-in-trash' | 'removed';
export interface CheckedLightroom {
  /** In the same order. `isMarked`: its flag and stars have come before. */
  photos: { state: LightroomState; isMarked: boolean }[];
}

/**
 * `POST /api/lightroom/marks`: the flags and stars of photos whose files the
 * library knows. May be sent again. Answered with a `BroughtMarks`.
 */
export interface BringMarks {
  photos: LightroomMarks[];
}
export interface LightroomMarks {
  id: string;
  /** Of the file that was really sent. */
  hash: string;
  flag: Flag;
  stars: Stars;
}
export interface BroughtMarks {
  /** Ids whose file is not in the library, or not anymore. Nothing was written for them. */
  unknown: string[];
}

/**
 * `POST /api/lightroom/withdraw`: a file that this import has announced cannot
 * come after all. May be sent again. Answered with a `WithdrawnFile`.
 */
export interface WithdrawFile {
  hash: string;
  /** The one of its announcement. */
  importId: string;
  /** Of the file, or the id that it would have got when the answer never came. */
  photoId: string;
}
export interface WithdrawnFile {
  /**
   * - `withdrawn`: it is not in the library, as if it had never been announced.
   * - `stored`: its original is there, from another device.
   * - `kept`: another import has announced it as well, or someone has done
   *   something with the photo. Its original may still come from there.
   */
  state: 'withdrawn' | 'stored' | 'kept';
}
