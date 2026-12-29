// What this device says about albums, as the outbox keeps it. Each album is a
// field of the photo, so what was said about an import follows it to its new
// id. What is said about the album itself has a record of its own.
import {
  type AlbumFields,
  type AlbumUpdate,
  MAX_ALBUM_CHANGES,
  type UpdateAlbums,
  type UpdatedAlbums,
} from '../../../shared/albums.ts';
import type { Target } from '../outbox/sender.ts';

/** Of a photo: whether it is in the album with this id. Of an album: `AlbumFields`. */
export type AlbumValues = Record<string, string | boolean | null>;

const ALBUM = 'album/';
export const keyOf = (album: string): string => ALBUM + album;
/** Null when it is about a photo. */
export const albumOf = (key: string): string | null =>
  key.startsWith(ALBUM) ? key.slice(ALBUM.length) : null;

export const valuesFor = (album: string, fields: Partial<AlbumFields>): [string, AlbumValues] => [
  keyOf(album),
  { ...fields },
];

export const TO_ALBUMS: Target<AlbumValues, UpdatedAlbums> = {
  ...{ operation: 'album-update', path: '/api/albums', limit: MAX_ALBUM_CHANGES },
  bodyOf: (parts): UpdateAlbums => ({
    albums: parts.flatMap(({ id, fields }): AlbumUpdate[] => {
      const album = albumOf(id);
      return album === null ? [] : [{ id: album, ...(fields as Partial<AlbumFields>) }];
    }),
    photos: parts.flatMap(({ id, fields }): UpdateAlbums['photos'] =>
      albumOf(id) === null
        ? Object.entries(fields).map(([album, isIn]) => [album, id, isIn ? 1 : 0])
        : [],
    ),
  }),
  readUnknown: ({ unknown }) => {
    const keys = new Set(unknown.map(([album, photo]) => photo + album));
    return (id, album) => keys.has(id + album);
  },
};

/** How this outbox differs from that of the marks. */
export const ALBUM_OUTBOX = {
  // The cloud only puts photos into an album that it has.
  isFirst: (key: string): boolean => albumOf(key) !== null,
  countsFields: true,
  photoIn: (key: string, field: string, value: unknown): string | null =>
    albumOf(key) !== null && field === 'cover' && typeof value === 'string' ? value : null,
  // A photo that is deleted for good is in no album, and nobody has to hear that.
  isReturn: (): boolean => false,
};
