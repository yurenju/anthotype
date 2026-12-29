// The database and the files of a Worker that runs on this machine, for tests
// and for `pnpm dev:fill`. This opens the files of wrangler directly. So it can
// never reach Cloudflare, and 22,000 photos take a second.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FakeLibrary } from '../shared/testing/fake-library.ts';
import {
  COUNT_MONTHS,
  INSERT_ALBUM_PHOTOS,
  INSERT_ALBUMS,
  INSERT_FILES,
  INSERT_PHOTOS,
  SET_LAST_CHANGE,
} from '../worker/src/library/sql.ts';
import { imageKey } from '../worker/src/library/storage.ts';
import { parseConfig } from './deploy-config.ts';
import { type MadeUpImage, makeImages } from './made-up-images.ts';
import { root, runOrExit, wrangler } from './tools.ts';

/** Where `wrangler dev --persist-to` keeps its state. */
export const DEV_STATE = path.join(root, 'worker/.wrangler/state');
export const TEST_STATE = path.join(root, 'out/cloud-test');

const configFile = 'worker/wrangler.jsonc';

function findDatabase(folder: string): string | undefined {
  if (!existsSync(folder)) return undefined;
  const file = readdirSync(folder).find(
    (name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite',
  );
  return file && path.join(folder, file);
}

function openDatabase<T>(file: string, work: (database: DatabaseSync) => T): T {
  // The Worker may be writing at the same moment.
  const database = new DatabaseSync(file, { timeout: 5000 });
  try {
    return work(database);
  } finally {
    database.close();
  }
}

/** Changes the D1 database directly, also while the Worker is running. */
export function withDatabase<T>(state: string, work: (database: DatabaseSync) => T): T {
  const folder = path.join(state, 'v3/d1/miniflare-D1DatabaseObject');
  const file = findDatabase(folder);
  if (!file) throw new Error(`no database in ${folder}`);
  return openDatabase(file, work);
}

function inTransaction(database: DatabaseSync, work: () => void): void {
  database.exec('BEGIN IMMEDIATE');
  try {
    work();
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

const nameOf = (content: Buffer) => createHash('sha256').update(content).digest('hex').slice(0, 8);

/** Gives each photo with a thumbnail one that has its shape, and the same in large. */
function chooseImages(library: FakeLibrary, images: MadeUpImage[]) {
  const named = images.map((image) => ({
    ...image,
    name: nameOf(image.content),
    previewName: nameOf(image.preview),
  }));
  const chosen: { key: string; name: string }[] = [];
  const photos = library.photos.map((photo, i) => {
    if (!photo.thumbnail) return photo;
    const fitting = named.filter(({ ratio }) => ratio === photo.ratio);
    const image = fitting[(i * 7 + (i >> 3)) % fitting.length];
    if (!image) throw new Error(`no image for the ratio ${photo.ratio}`);
    const { name, previewName } = image;
    chosen.push({ key: imageKey('thumbnail', photo.id, name), name });
    chosen.push({ key: imageKey('preview', photo.id, previewName), name: previewName });
    return { ...photo, thumbnail: name, preview: previewName, color: image.color };
  });
  const files = named.flatMap(({ name, content, previewName, preview }) => [
    { name, content },
    { name: previewName, content: preview },
  ]);
  return { files, chosen, photos };
}

/** R2 on this machine: one file for each content, and a table with the keys. */
async function storeImages(
  state: string,
  images: { name: string; content: Buffer }[],
  chosen: { key: string; name: string }[],
): Promise<void> {
  const bucket = parseConfig(readFileSync(path.join(root, configFile), 'utf8')).r2_buckets[0]
    ?.bucket_name;
  const folder = path.join(state, 'v3/r2/miniflare-R2BucketObject');
  const blobs = path.join(state, `v3/r2/${bucket}/blobs`);
  if (!findDatabase(folder) || !existsSync(blobs)) {
    // The first file creates everything.
    const args = ['r2', 'object', 'put', `${bucket}/made-up`, '--file', 'package.json', '--local'];
    await runOrExit(wrangler, [...args, '--persist-to', state, '--config', configFile]);
  }
  openDatabase(findDatabase(folder) as string, (database) =>
    inTransaction(database, () => {
      const insert = database.prepare(
        `INSERT OR IGNORE INTO _mf_objects
           (key, blob_id, version, size, etag, uploaded, checksums, http_metadata, custom_metadata)
         VALUES (?, ?, ?, ?, ?, 0, '{}', '{"contentType":"image/webp"}', '{}')`,
      );
      const stored = new Map(
        images.map(({ name, content }) => {
          // Many keys share it. That is fine as long as nobody replaces them.
          const id = createHash('sha256').update(content).digest('hex') + '0'.repeat(16);
          const file = path.join(blobs, id);
          if (!existsSync(file)) writeFileSync(file, content);
          const etag = createHash('md5').update(content).digest('hex');
          return [name, { id, size: content.length, etag }];
        }),
      );
      for (const { key, name } of chosen) {
        const image = stored.get(name);
        if (!image) throw new Error(`no image ${name}`);
        insert.run(key, image.id, randomBytes(16).toString('hex'), image.size, image.etag);
      }
    }),
  );
}

/** Puts a made-up library into the database, which must not have photos. */
export async function fillLocalCloud(state: string, library: FakeLibrary): Promise<void> {
  const { files, chosen, photos } = chooseImages(library, await makeImages());
  await storeImages(state, files, chosen);
  withDatabase(state, (database) =>
    inTransaction(database, () => {
      database.prepare(INSERT_PHOTOS).run(JSON.stringify(photos));
      database.prepare(INSERT_FILES).run(JSON.stringify(library.files));
      database.prepare(COUNT_MONTHS).run(JSON.stringify(library.months));
      database.prepare(INSERT_ALBUMS).run(JSON.stringify(library.albums));
      database.prepare(INSERT_ALBUM_PHOTOS).run(JSON.stringify(library.albumPhotos));
      const { albums, albumPhotos } = library;
      database.prepare(SET_LAST_CHANGE).run(photos.length + albums.length + albumPhotos.length);
    }),
  );
}
