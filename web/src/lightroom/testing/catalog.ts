import { randomUUID } from 'node:crypto';
// Writes small catalogs like those of Lightroom Classic, for tests and
// measurements. Only the tables and columns that an import reads, without
// types, like the real ones. All of it is made up.
import { rmSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface MadePhoto {
  /** With its folders, below the root. */
  path: string;
  /** What the cloud calls it. Null: it is not in the cloud. */
  asset?: string | null;
  root?: string;
  hash?: string;
  size?: number;
  pick?: number | null;
  rating?: number | null;
  time?: string | null;
  format?: string;
  /** It is a virtual copy of the photo with this number. */
  copyOf?: number;
  /** Which corners are at the top, such as `AB`. */
  orientation?: string | null;
}
export interface MadeAlbum {
  name: string | null;
  /** The numbers of its photos. */
  photos: number[];
  /** What the cloud calls it. Null: Lightroom has not told its cloud about it. */
  id?: string | null;
  kind?: string;
  systemOnly?: number;
  /** The number of a photo. */
  cover?: number;
  /** Whether the cover is written down as a photo, and not as its place in the album. */
  isCoverPhoto?: boolean;
}
export interface MadeCatalog {
  photos: MadePhoto[];
  albums?: MadeAlbum[];
  /** Ids of photos that were deleted in the cloud. */
  deleted?: string[];
  without?: string[];
  /** The photos are only in the `-wal` file. */
  isInWal?: boolean;
}

export const ROOT = 'D:/Example/Pictures/';
/** The id of a photo in the cloud, for a number. */
export const assetOf = (number: number): string => number.toString(16).padStart(32, '0');

export const albumOf = (number: number): string => number.toString(16).padStart(32, 'a');
/** What Lightroom calls the cloud of this catalog. */
export const CATALOG_ID = '0C5B0A1E-0000-4000-8000-00000000CAFE';

const TABLES: Record<string, string> = {
  Adobe_images: `id_local INTEGER PRIMARY KEY, id_global UNIQUE NOT NULL, captureTime,
    fileFormat NOT NULL DEFAULT 'unset', masterImage INTEGER, orientation,
    pick NOT NULL DEFAULT 0, rating, rootFile INTEGER NOT NULL DEFAULT 0`,
  AgLibraryFile: `id_local INTEGER PRIMARY KEY, id_global UNIQUE NOT NULL,
    baseName NOT NULL DEFAULT '', extension NOT NULL DEFAULT '', folder INTEGER NOT NULL DEFAULT 0`,
  AgLibraryFolder: `id_local INTEGER PRIMARY KEY, id_global UNIQUE NOT NULL,
    pathFromRoot NOT NULL DEFAULT '', rootFolder INTEGER NOT NULL DEFAULT 0`,
  AgLibraryRootFolder: `id_local INTEGER PRIMARY KEY, id_global UNIQUE NOT NULL,
    absolutePath UNIQUE NOT NULL DEFAULT ''`,
  AgLibraryFileAssetMetadata: `id_local INTEGER PRIMARY KEY, fileId INTEGER NOT NULL DEFAULT 0,
    fileSize NOT NULL DEFAULT 0, sha256 NOT NULL DEFAULT ''`,
  AgLibraryImageOzAssetIds: `id_local NOT NULL DEFAULT 0, image NOT NULL, ozCatalogId NOT NULL,
    ozAssetId DEFAULT 'pending', ownedByCatalog DEFAULT 'Y'`,
  AgDeletedOzAssetIds: 'id_local NOT NULL DEFAULT 0, ozCatalogId NOT NULL, ozAssetId NOT NULL',
  AgLibraryCollection: `id_local INTEGER PRIMARY KEY, creationId NOT NULL DEFAULT '',
    genealogy NOT NULL DEFAULT '', imageCount, name, parent INTEGER, systemOnly NOT NULL DEFAULT ''`,
  AgLibraryCollectionImage: `id_local INTEGER PRIMARY KEY, collection INTEGER NOT NULL DEFAULT 0,
    image INTEGER NOT NULL DEFAULT 0, pick NOT NULL DEFAULT 0, positionInCollection`,
  AgLibraryCollectionOzAlbumIds: `id_local NOT NULL DEFAULT 0, collection NOT NULL,
    ozCatalogId NOT NULL, ozAlbumId DEFAULT 'pending'`,
  AgLibraryCollectionCoverImage: `id_local NOT NULL DEFAULT 0, collection PRIMARY KEY,
    collectionImage NOT NULL`,
  Adobe_variablesTable: `id_local INTEGER PRIMARY KEY, id_global UNIQUE NOT NULL, name, type,
    value NOT NULL DEFAULT ''`,
};
const INDEXES = `
  CREATE UNIQUE INDEX synced ON AgLibraryImageOzAssetIds (image, ozCatalogId);
  CREATE INDEX known ON AgLibraryFileAssetMetadata (fileId);`;

const ACCOUNT = 'account';

function fill(database: DatabaseSync, { photos, albums = [], deleted = [] }: MadeCatalog): void {
  const insert = (table: string, columns: string) =>
    database.prepare(
      `INSERT INTO ${table} (${columns}) VALUES (${columns.replace(/[^,]+/g, '?')})`,
    );
  const addRoot = insert('AgLibraryRootFolder', 'id_local, id_global, absolutePath');
  const addFolder = insert('AgLibraryFolder', 'id_local, id_global, pathFromRoot, rootFolder');
  const addFile = insert('AgLibraryFile', 'id_local, id_global, baseName, extension, folder');
  const addKnown = insert('AgLibraryFileAssetMetadata', 'id_local, fileId, fileSize, sha256');
  const addImage = insert(
    'Adobe_images',
    'id_local, id_global, captureTime, fileFormat, masterImage, orientation, pick, rating, rootFile',
  );
  const addSynced = insert('AgLibraryImageOzAssetIds', 'id_local, image, ozCatalogId, ozAssetId');
  const roots = new Map<string, number>();
  const folders = new Map<string, number>();
  let id = 10;
  const idOf = (ids: Map<string, number>, name: string, add: (id: number) => unknown): number => {
    const known = ids.get(name);
    if (known !== undefined) return known;
    ids.set(name, ++id);
    add(id);
    return id;
  };
  const images: number[] = [];
  for (const [index, photo] of photos.entries()) {
    const { path: file, asset = assetOf(index + 1), root = ROOT, copyOf } = photo;
    const { hash, size = 1000, pick = 0, rating = null, time = '2026-12-24T18:30:05' } = photo;
    const rootId = idOf(roots, root, (id) => addRoot.run(id, randomUUID(), root));
    const name = path.posix.basename(file);
    const folder = file.slice(0, -name.length);
    const folderId = idOf(folders, root + folder, (id) =>
      addFolder.run(id, randomUUID(), folder, rootId),
    );
    const extension = path.posix.extname(name);
    const fileId = ++id;
    addFile.run(
      fileId,
      randomUUID(),
      path.posix.basename(name, extension),
      extension.slice(1),
      folderId,
    );
    if (hash) addKnown.run(++id, fileId, size, hash);
    const image = ++id;
    images.push(image);
    const format = photo.format ?? extension.slice(1).toUpperCase();
    const master = copyOf === undefined ? null : (images[copyOf] ?? null);
    const { orientation = 'AB' } = photo;
    addImage.run(
      ...[image, randomUUID().toUpperCase(), time, format, master, orientation, pick, rating],
      fileId,
    );
    // The real ones have a number with a fraction here.
    if (asset !== null) addSynced.run(++id, image, ACCOUNT, asset);
  }
  const addAlbum = insert('AgLibraryCollection', 'id_local, creationId, name, systemOnly');
  const addEntry = insert('AgLibraryCollectionImage', 'id_local, collection, image');
  const addAlbumId = insert(
    'AgLibraryCollectionOzAlbumIds',
    'id_local, collection, ozCatalogId, ozAlbumId',
  );
  const addCover = insert('AgLibraryCollectionCoverImage', 'id_local, collection, collectionImage');
  for (const [index, made] of albums.entries()) {
    const { name, id: album = albumOf(index + 1), cover, isCoverPhoto = false } = made;
    const { kind = 'com.adobe.ag.library.collection', systemOnly = 0 } = made;
    const collection = ++id;
    addAlbum.run(collection, kind, name, systemOnly);
    if (album !== null) addAlbumId.run(++id, collection, ACCOUNT, album);
    for (const number of made.photos) {
      const image = images[number] as number;
      addEntry.run(++id, collection, image);
      if (cover === number) addCover.run(id + 0.5, collection, isCoverPhoto ? image : id);
    }
  }
  insert('Adobe_variablesTable', 'id_local, id_global, name, value').run(
    ...[++id, randomUUID(), 'Adobe_storeProviderID', CATALOG_ID],
  );
  const addDeleted = insert('AgDeletedOzAssetIds', 'ozCatalogId, ozAssetId');
  for (const asset of deleted) addDeleted.run(ACCOUNT, asset);
}

/** The bytes of the catalog, and of the file next to it. */
export function makeCatalog(made: MadeCatalog): { catalog: Uint8Array; wal: Uint8Array | null } {
  const file = path.join(tmpdir(), `${randomUUID()}.lrcat`);
  const { without = [], isInWal = false } = made;
  const database = new DatabaseSync(file);
  try {
    if (isInWal) database.exec('PRAGMA journal_mode = wal; PRAGMA wal_autocheckpoint = 0');
    for (const [name, columns] of Object.entries(TABLES)) {
      database.exec(`CREATE TABLE ${name} (${columns})`);
    }
    database.exec(INDEXES);
    if (isInWal) database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    database.exec('BEGIN');
    fill(database, made);
    for (const name of without) database.exec(`DROP TABLE ${name}`);
    database.exec('COMMIT');
    return { catalog: readFileSync(file), wal: isInWal ? readFileSync(`${file}-wal`) : null };
  } finally {
    database.close();
    for (const end of ['', '-wal', '-shm']) rmSync(file + end, { force: true });
  }
}
