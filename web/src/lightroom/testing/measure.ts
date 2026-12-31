// `pnpm measure:lightroom`: how long it takes to read a catalog of Lightroom, and
// how much of the file that needs. Not a test. The numbers for the database are
// printed by worker/tests/lightroom.test.ts.
import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import createSqlite from '@sqlite.org/sqlite-wasm';
import { makePlan, toCandidates } from '../plan.ts';
import { tryReadCatalog } from '../read-catalog.ts';
import { openCatalog } from '../sqlite.ts';
import { assetOf, makeCatalog } from './catalog.ts';

const { values } = parseArgs({ options: { photos: { type: 'string', default: '10000' } } });
const amount = Number(values.photos);

const START = Date.UTC(2016, 0, 1);
const photos = Array.from({ length: amount }, (_, i) => {
  const time = new Date(START + i * 7 * 60 * 60_000).toISOString().slice(0, 19);
  return {
    path: `${time.slice(0, 4)}/${time.slice(0, 10)}/IMG_${i}.${i % 3 ? 'JPG' : 'CR3'}`,
    ...{ asset: assetOf(i + 1), time, size: 12_000_000, hash: assetOf(i + 1).repeat(2) },
    ...{ rating: i % 5 === 0 ? 4 : null, pick: i % 9 === 0 ? 1 : 0 },
  };
});
const folder = mkdtempSync(path.join(tmpdir(), 'anthotype-lightroom-'));
try {
  const file = path.join(folder, 'made-up.lrcat');
  writeFileSync(file, makeCatalog({ photos }).catalog);
  const descriptor = openSync(file, 'r');
  const { size } = fstatSync(descriptor);
  let bytes = 0;
  const started = performance.now();
  const sqlite = await createSqlite();
  const loaded = performance.now();
  const database = openCatalog(sqlite, {
    catalog: {
      size,
      read(at, length) {
        const block = new Uint8Array(Math.max(0, Math.min(length, size - at)));
        bytes += readSync(descriptor, block, 0, block.length, at);
        return block;
      },
    },
    wal: null,
  });
  const catalog = tryReadCatalog(database);
  database.close();
  closeSync(descriptor);
  if (!catalog.ok) throw catalog.error;
  const read = performance.now();
  const checked = catalog.value.photos.map(() => ({ state: 'new' as const, isMarked: false }));
  const candidates = toCandidates(catalog.value.photos, checked);
  for (const candidate of candidates) candidate.found = candidate.photo.path;
  const plan = makePlan(candidates, catalog.value);
  const planned = performance.now();
  const megabytes = (value: number) => `${(value / 1e6).toFixed(1)} MB`;
  const seconds = (from: number, to: number) => `${((to - from) / 1000).toFixed(2)} s`;
  console.log(`${plan.uploads.length} photos in a catalog of ${megabytes(size)}`);
  console.log(`start SQLite  ${seconds(started, loaded)}`);
  console.log(`read          ${seconds(loaded, read)}, ${megabytes(bytes)} of the file`);
  console.log(`plan          ${seconds(read, planned)}`);
} finally {
  rmSync(folder, { recursive: true });
}
