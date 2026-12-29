// `pnpm dev:fill`: puts 22,000 made-up photos and 150 albums into the library of
// `pnpm dev:cloud`. It only knows the files on this machine, so nothing on
// Cloudflare can change. The login stays.
import { parseArgs } from 'node:util';
import { createFakeLibrary } from '../shared/testing/fake-library.ts';
import { DEV_STATE, fillLocalCloud, withDatabase } from './local-cloud.ts';
import { runOrExit, wrangler } from './tools.ts';

const { values } = parseArgs({
  options: {
    photos: { type: 'string', default: '22000' },
    albums: { type: 'string', default: '150' },
    replace: { type: 'boolean' },
  },
});
const [amount, albums] = [Number(values.photos), Number(values.albums)];
if (!Number.isInteger(amount) || amount < 1 || !Number.isInteger(albums) || albums < 0) {
  console.error('--photos and --albums have to be numbers.');
  process.exit(1);
}
process.env.WRANGLER_SEND_METRICS = 'false';
process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';
const local = ['--local', '--persist-to', DEV_STATE, '--config', 'worker/wrangler.jsonc'];
await runOrExit(wrangler, ['d1', 'migrations', 'apply', 'DB', ...local]);

const existing = withDatabase(DEV_STATE, (database) =>
  Number(database.prepare('SELECT count(*) AS photos FROM photos').get()?.photos),
);
if (existing && !values.replace) {
  console.error(
    `The local library already has ${existing} photos. Add --replace to remove them first.`,
  );
  process.exit(1);
}
const start = Date.now();
withDatabase(DEV_STATE, (database) => {
  database.exec('PRAGMA foreign_keys = OFF');
  const photos = ['uploads', 'imports', 'files', 'photos', 'months', 'strays'];
  for (const table of ['album_photos', 'albums', ...photos]) {
    database.exec(`DELETE FROM ${table}`);
  }
  // Pages that are open have to notice that this is another library.
  database.exec('UPDATE library SET library_id = lower(hex(randomblob(16)))');
});
await fillLocalCloud(DEV_STATE, createFakeLibrary({ photos: amount, albums }));
const seconds = ((Date.now() - start) / 1000).toFixed(1);
console.log(
  `✓ ${amount} photos and ${albums} albums in the local library (${seconds} s). Open it with pnpm dev:cloud.`,
);
