// What the page and the Worker say to each other about albums. An album is a
// list of photos with a name. A photo can be in many of them, and nothing here
// ever changes a photo.
//
// - Albums have lists of their own, so a page that knows nothing of them gets
//   exactly what it always got.
// - The change numbers are the ones of the photos, see worker/src/library/changes.ts.
// - The device makes up the id of an album. So sending a request again never
//   makes a second one, and names may repeat.
// - Every request says what is going to be, and never "the other way round".
// - Two devices only get in each other's way when both change the same name or
//   cover, or the same photo in the same album. Then the last one that arrives
//   counts.

/** In UTF-16 units, like `maxLength` of a field. */
export const MAX_ALBUM_NAME = 200;
/** Null when nothing is left to call it. */
export const cleanAlbumName = (text: string): string | null =>
  text.trim().slice(0, MAX_ALBUM_NAME).trim() || null;

/** What a device may change about an album. Each field on its own. */
export interface AlbumFields {
  /** As `cleanAlbumName` gives it. */
  name: string;
  /** Its photos stay, and so does the record of which ones they are. */
  deleted: boolean;
  /**
   * The id of the photo that stands for it. Null when nobody has chosen one. It
   * stays while that photo is not in the album or in the trash. The cloud takes
   * any id, because a photo that is not there is no cover anyway.
   */
  cover: string | null;
}
/** One that the library does not have yet is added when there is a name. */
export type AlbumUpdate = { id: string } & Partial<AlbumFields>;
/** Whether this photo is in this album: 1 or 0. */
export type AlbumEntry = [album: string, photo: string, isIn: 1 | 0];

/**
 * D1 takes 2 MB for one parameter and the free plan of Cloudflare gives a
 * request 10 ms.
 */
export const MAX_ALBUM_CHANGES = 1000;
/**
 * `PATCH /api/albums`: up to MAX_ALBUM_CHANGES of both together, each of them
 * once. All or none. The albums come first, so photos can be put into a new one
 * by the same request.
 */
export interface UpdateAlbums {
  albums: AlbumUpdate[];
  photos: AlbumEntry[];
}
export interface UpdatedAlbums {
  library: string;
  /** Whoever has the changes up to here has seen all of these. */
  change: number;
  /** Nothing was written for these, because the photo or the album is not there. */
  unknown: [album: string, photo: string][];
}

/**
 * `deleted` is 1 when it is. Devices keep the rows as they came, and may have
 * some from before there were covers. Nobody had chosen one then, and whoever
 * does it since gives the album a new number. Later versions may add more at
 * the end.
 */
export type AlbumRow = [
  id: string,
  name: string,
  deleted: 1 | 0,
  cover?: string | null,
  ...rest: unknown[],
];

/**
 * `GET /api/albums/changes?after=<change>&library=<library>`: like `Changes` in
 * shared/library.ts. From 0, it is everything that there is.
 */
export interface AlbumChanges {
  library: string;
  albums: AlbumRow[];
  /** Also for photos in the trash, and for albums that are deleted. */
  photos: AlbumEntry[];
  change: number;
  more: boolean;
}
