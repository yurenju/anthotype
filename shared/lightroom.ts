// Bringing photos over from Lightroom: what the page asks and tells the Worker.
// The files come like any others, see library.ts. The cloud remembers for each
// photo that its marks have come, so that they come once, whichever device it is.
import type { Flag, Stars } from './library.ts';

export const MAX_LIGHTROOM_PHOTOS = 500;
/** In one request: albums, and photos in them. */
export const MAX_LIGHTROOM_ALBUMS = 500;
export const MAX_LIGHTROOM_ENTRIES = 2000;

/** `POST /api/lightroom/check`: a `CheckLightroom`, answered with a `CheckedLightroom`. */
export interface CheckLightroom {
  photos: LightroomPhoto[];
  /** Up to MAX_LIGHTROOM_ALBUMS of what Lightroom calls its albums. */
  albums?: string[];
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
  /** In the same order. */
  photos: CheckedPhoto[];
  /** Of `CheckLightroom.albums`, those that have come before and that someone has deleted here. */
  deletedAlbums?: string[];
}
/**
 * A Worker that only knows flags and stars leaves out what is optional. Then
 * the rest cannot come yet.
 */
export interface CheckedPhoto {
  state: LightroomState;
  /** Its flag and stars have come before. */
  isMarked: boolean;
  /** The same for its albums. */
  hasAlbums?: boolean;
  /** The same for its direction, also when there was nothing to turn. */
  isTurned?: boolean;
  /** The file that the library has of it. */
  file?: KnownFile | null;
}
export interface KnownFile {
  hash: string;
  size: number;
  /** The id of its photo in the library. */
  photo: string;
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
  /**
   * Its direction has had its turn, or it is the same as the one of the file.
   * This one also counts for photos whose marks have come before.
   */
  turned?: boolean;
}
export interface BroughtMarks {
  /** Ids whose file is not in the library, or not anymore. Nothing was written for them. */
  unknown: string[];
}

/**
 * `POST /api/lightroom/albums`: puts photos into the albums that they are in
 * in Lightroom. Only photos whose marks have come, and each of them once, so all
 * albums of a photo have to be in one request. May be sent again. Answered with
 * a `BroughtAlbums`.
 *
 * The cloud decides which album it is: the one that this album has become
 * before, whatever it is called now, or one with the same name, or a new one.
 */
export interface BringAlbums {
  /** Those that a photo of this request is in. Up to MAX_LIGHTROOM_ALBUMS. */
  albums: LightroomAlbum[];
  /** With up to MAX_LIGHTROOM_ENTRIES albums in total. */
  photos: { id: string; albums: string[] }[];
}
export interface LightroomAlbum {
  /** What Lightroom calls it. */
  id: string;
  /** As `cleanAlbumName` gives it. */
  name: string;
  /** The id that it gets when it is a new one. */
  album: string;
  /** What Lightroom calls the photo that stands for it. */
  cover: string | null;
}
export interface BroughtAlbums {
  /** Ids of photos that are not in the library, or not anymore. */
  unknown: string[];
  /** The albums here that the sent ones have become, without those that are deleted. */
  albums: string[];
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
