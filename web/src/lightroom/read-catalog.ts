// What an import needs from the catalog of Lightroom Classic: photos that are
// synced with the cloud version of Lightroom, and where their files are.
//
// Nobody documents these tables. What is here was found in real catalogs, see
// docs/tech-stack.md. Columns have no types, so a number may also be NULL, or
// 3.0 instead of 3.
import type { Database } from '@sqlite.org/sqlite-wasm';
import { cleanAlbumName } from '../../../shared/albums.ts';
import { AppError } from '../../../shared/errors.ts';
import type { Flag, Stars } from '../../../shared/library.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';

export interface CatalogPhoto {
  /** What the cloud version of Lightroom calls it. */
  id: string;
  /** The `id` of a `CatalogRoot`. */
  root: number;
  /** From the root to the file, with `/` between the folders. */
  path: string;
  /** SHA-256 of the original, when Lightroom knows it. */
  hash: string | null;
  size: number | null;
  flag: Flag;
  stars: Stars;
  /** Local time, see shared/library.ts. */
  takenAt: number | null;
  /** Lightroom has not downloaded the original, only a small picture. */
  isPreview: boolean;
  /** How it stands in Lightroom, like in EXIF. Null: mirrored, or Lightroom does not say it. */
  orientation: Upright | null;
}
/** The directions of EXIF that are not mirrored. */
export type Upright = 1 | 3 | 6 | 8;
export interface CatalogAlbum {
  /** What the cloud version of Lightroom calls it. */
  id: string;
  /** As `cleanAlbumName` gives it. */
  name: string;
  /** The ids of its photos, only of those in `Catalog.photos`. At least one. */
  photos: string[];
  /** The one that someone has chosen to stand for it. */
  cover: string | null;
}
/** Folders are listed below a few of these. */
export interface CatalogRoot {
  id: number;
  /** Where Lightroom believes it is, such as `D:/Photos/`. */
  path: string;
}
export interface Catalog {
  /** Only those that a photo needs. */
  roots: CatalogRoot[];
  photos: CatalogPhoto[];
  /** Only those with photos. */
  albums: CatalogAlbum[];
  /** Photos that someone has deleted in the cloud version. Classic keeps their files. */
  deleted: number;
  /** Photos that were never synced. */
  unsynced: number;
}

const NEEDED = [
  ...['Adobe_images', 'AgLibraryFile', 'AgLibraryFolder', 'AgLibraryRootFolder'],
  ...['AgLibraryImageOzAssetIds', 'AgDeletedOzAssetIds', 'AgLibraryFileAssetMetadata'],
];
/** Without them, there are no albums. */
const NEEDED_BY_ALBUMS = [
  ...['AgLibraryCollection', 'AgLibraryCollectionImage', 'AgLibraryCollectionOzAlbumIds'],
  ...['AgLibraryCollectionCoverImage', 'Adobe_variablesTable'],
];

/**
 * A virtual copy is a second look of the same file, which is there already. The
 * same photo may be in the cloud of two accounts.
 */
const PHOTOS = `
  SELECT images.id_local AS image, images.orientation AS orientation, images.id_global AS own, min(synced.ozAssetId) AS id, images.pick AS flag,
         images.rating AS stars, images.captureTime AS time, images.fileFormat AS format,
         roots.id_local AS root, folders.pathFromRoot AS folder,
         files.baseName AS name, files.extension AS extension,
         max(known.sha256) AS hash, max(known.fileSize) AS size
  FROM Adobe_images AS images
  JOIN AgLibraryImageOzAssetIds AS synced ON synced.image = images.id_local
  JOIN AgLibraryFile AS files ON files.id_local = images.rootFile
  JOIN AgLibraryFolder AS folders ON folders.id_local = files.folder
  JOIN AgLibraryRootFolder AS roots ON roots.id_local = folders.rootFolder
  LEFT JOIN AgLibraryFileAssetMetadata AS known ON known.fileId = files.id_local
  WHERE images.masterImage IS NULL
  GROUP BY images.id_local`;
/** With `EXISTS`, the missing types make the index useless, and it takes a minute. */
const NOT_SYNCED = `
  SELECT count(*) FROM Adobe_images WHERE masterImage IS NULL
    AND id_local NOT IN (SELECT image FROM AgLibraryImageOzAssetIds)`;
/** Searches, folders of albums and lists of Lightroom itself have photos as well. */
const ALBUMS = `
  SELECT albums.id_local AS local, albums.name AS name, min(synced.ozAlbumId) AS id,
         covers.collectionImage AS cover
  FROM AgLibraryCollection AS albums
  LEFT JOIN AgLibraryCollectionOzAlbumIds AS synced ON synced.collection = albums.id_local
  LEFT JOIN AgLibraryCollectionCoverImage AS covers ON covers.collection = albums.id_local
  WHERE albums.creationId = 'com.adobe.ag.library.collection' AND albums.systemOnly + 0 = 0
  GROUP BY albums.id_local ORDER BY albums.id_local`;
/** A virtual copy stands for its photo. */
const ENTRIES = `
  SELECT entries.collection AS album, entries.id_local AS entry, images.id_local AS image,
         ifnull(images.masterImage, images.id_local) AS photo
  FROM AgLibraryCollectionImage AS entries
  JOIN Adobe_images AS images ON images.id_local = entries.image
  ORDER BY photo, image`;

type Value = string | number | null;
type Row = { [column in 'own' | 'id' | 'flag' | 'stars' | 'time' | 'format' | 'root']: Value } & {
  [column in 'folder' | 'name' | 'extension' | 'hash' | 'size' | 'image' | 'orientation']: Value;
};
type AlbumRow = Record<'local' | 'name' | 'id' | 'cover', Value>;
type EntryRow = Record<'album' | 'entry' | 'image' | 'photo', Value>;

/** Which corners of the file are at the top. Others are mirrored. */
const ORIENTATIONS: Readonly<Record<string, Upright>> = { AB: 1, BC: 6, CD: 3, DA: 8 };

/** `2026-11-27T10:11:27.761`, sometimes without the end, and sometimes with zeros. */
export function readCaptureTime(text: Value): number | null {
  const parts = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(\.\d+)?/.exec(String(text ?? ''));
  if (!parts) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = parts
    .slice(1, 7)
    .map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const fraction = Math.floor(Number(parts[7] ?? 0) * 1000);
  return Date.UTC(year, month - 1, day, hour, minute, second, fraction);
}

const isHash = (value: Value): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);

/** It is `pending` until Lightroom has heard from its cloud. */
const isCloudId = (id: Value): id is string =>
  typeof id === 'string' && /^[0-9a-f-]{32,36}$/i.test(id);

function toPhoto(row: Row): CatalogPhoto {
  const extension = row.extension ? `.${row.extension}` : '';
  const flag = Math.sign(Number(row.flag ?? 0)) as Flag;
  const stars = Math.min(5, Math.max(0, Math.round(Number(row.stars ?? 0)))) as Stars;
  return {
    id: String(isCloudId(row.id) ? row.id : row.own).toLowerCase(),
    root: Number(row.root),
    path: `${row.folder ?? ''}${row.name}${extension}`,
    hash: isHash(row.hash) ? row.hash.toLowerCase() : null,
    size: Number(row.size) || null,
    flag,
    stars,
    takenAt: readCaptureTime(row.time),
    // Then it describes the small picture, which is always a DNG.
    isPreview: row.format === 'DNG' && !/^\.dng$/i.test(extension),
    orientation: ORIENTATIONS[String(row.orientation)] ?? null,
  };
}

/** `photos` are their ids, by the number that the catalog gives them. */
function readAlbums(database: Database, photos: ReadonlyMap<number, string>): CatalogAlbum[] {
  const entries = Map.groupBy(database.selectObjects(ENTRIES) as unknown as EntryRow[], (entry) =>
    Number(entry.album),
  );
  const catalog = database.selectValue(
    "SELECT value FROM Adobe_variablesTable WHERE name = 'Adobe_storeProviderID'",
  );
  const own =
    (typeof catalog === 'string' ? catalog : '').replaceAll(/[^\w-]/g, '').slice(0, 40) ||
    'catalog';
  return (database.selectObjects(ALBUMS) as unknown as AlbumRow[]).flatMap((row) => {
    const rows = entries.get(Number(row.local)) ?? [];
    const ids = new Set(rows.map(({ photo }) => photos.get(Number(photo)) ?? ''));
    ids.delete('');
    if (ids.size === 0) return [];
    // `collectionImage` means the row in the album, also in two other tables that
    // have it. Nobody says so about this one, so the number of a photo does as well.
    const cover = row.cover === null ? null : Number(row.cover);
    const chosen =
      rows.find(({ entry }) => entry === cover) ?? rows.find(({ image }) => image === cover);
    return {
      id: isCloudId(row.id) ? row.id.toLowerCase() : `${own}-${row.local}`.toLowerCase(),
      name: cleanAlbumName(String(row.name ?? '')) ?? '未命名的相簿',
      photos: [...ids],
      cover: photos.get(Number(chosen?.photo)) ?? null,
    };
  });
}

const unreadable = (thrown: unknown) =>
  failed(new AppError({ code: 'CATALOG_UNREADABLE', stage: 'catalog', message: String(thrown) }));

export function tryReadCatalog(database: Database): Result<Catalog> {
  try {
    const tables = new Set(
      database.selectValues("SELECT name FROM sqlite_schema WHERE type = 'table'") as string[],
    );
    const missing = NEEDED.filter((name) => !tables.has(name));
    const rows = missing.length ? [] : (database.selectObjects(PHOTOS) as unknown as Row[]);
    const photos = rows.map(toPhoto);
    if (photos.length === 0) {
      const message = missing.length ? `without ${missing.join(', ')}` : 'nothing is synced';
      return failed(new AppError({ code: 'CATALOG_UNSUPPORTED', stage: 'catalog', message }));
    }
    const used = new Set(photos.map(({ root }) => root));
    const roots = (
      database.selectObjects(
        'SELECT id_local AS id, absolutePath AS path FROM AgLibraryRootFolder ORDER BY path',
      ) as unknown as Record<'id' | 'path', Value>[]
    )
      .map(({ id, path }) => ({ id: Number(id), path: String(path) }))
      .filter(({ id }) => used.has(id));
    const others = Number(database.selectValue(NOT_SYNCED));
    // The catalog does not say which of the others these were.
    const gone = Number(database.selectValue('SELECT count(*) FROM AgDeletedOzAssetIds'));
    const deleted = Math.min(others, gone);
    const ids = new Map(rows.map(({ image }, i) => [Number(image), photos[i]?.id ?? '']));
    const hasAlbums = NEEDED_BY_ALBUMS.every((name) => tables.has(name));
    const albums = hasAlbums ? readAlbums(database, ids) : [];
    return ok({ roots, photos, albums, deleted, unsynced: others - deleted });
  } catch (thrown) {
    // An older or a newer version of Lightroom may have other columns.
    if (/no such column/.test(String(thrown))) {
      const message = String(thrown);
      return failed(new AppError({ code: 'CATALOG_UNSUPPORTED', stage: 'catalog', message }));
    }
    return unreadable(thrown);
  }
}
