// Reads a catalog of Lightroom. In a worker, because only here a file can be read
// piece by piece without waiting, which is how SQLite wants it. The program for
// SQLite comes with this worker, so nobody else downloads it.
import createSqlite from '@sqlite.org/sqlite-wasm';
import { type ErrorInfo, toAppError } from '../../../shared/errors.ts';
import { whenLoaded } from '../program.ts';
import { type Catalog, tryReadCatalog } from './read-catalog.ts';
import { openCatalog, type Source } from './sqlite.ts';

export interface CatalogRequest {
  catalog: File;
  wal: File | null;
}
export type CatalogReply = { catalog: Catalog } | { error: ErrorInfo };

/** TypeScript only knows it in projects that are nothing but workers. */
declare class FileReaderSync {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
}
const reader = new FileReaderSync();
const sourceOf = (file: File): Source => ({
  size: file.size,
  read: (at, length) => new Uint8Array(reader.readAsArrayBuffer(file.slice(at, at + length))),
});

self.addEventListener('message', async ({ data }: MessageEvent<CatalogRequest>) => {
  const reply = (message: CatalogReply) => self.postMessage(message);
  try {
    const sqlite = await whenLoaded(createSqlite(), 'catalog');
    const database = openCatalog(sqlite, {
      catalog: sourceOf(data.catalog),
      wal: data.wal && sourceOf(data.wal),
    });
    const read = tryReadCatalog(database);
    database.close();
    reply(read.ok ? { catalog: read.value } : { error: read.error.toJSON() });
  } catch (thrown) {
    reply({ error: toAppError(thrown, 'catalog').toJSON() });
  }
});
