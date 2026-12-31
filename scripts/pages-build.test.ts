import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { root, run } from './tools.ts';

async function build(...mode: string[]) {
  const folder = mkdtempSync(path.join(tmpdir(), 'anthotype-build-'));
  const args = ['build', 'web', '--logLevel', 'error', '--outDir', folder, ...mode];
  const { code, output } = await run(path.join(root, 'node_modules/.bin/vite'), args);
  assert.equal(code, 0, output);
  const read = (file: string) => readFileSync(path.join(folder, file), 'utf8');
  const result = {
    pages: readdirSync(folder).filter((name) => name.endsWith('.html')),
    start: read('index.html'),
    old: existsSync(path.join(folder, 'edit.html')) ? read('edit.html') : null,
    version: existsSync(path.join(folder, 'version.json')) ? read('version.json') : null,
    manifest: JSON.parse(read('edit.webmanifest')),
    offline: read('offline.js'),
    files: ['assets', 'edit-workers'].flatMap((name) =>
      readdirSync(path.join(folder, name)).map((file) => `${name}/${file}`),
    ),
    code: readdirSync(path.join(folder, 'assets'))
      .filter((name) => name.endsWith('.js'))
      .map((name) => read(`assets/${name}`))
      .join('\n'),
  };
  rmSync(folder, { recursive: true });
  return result;
}

/**
 * The page of a photo needs all of this, and it only loads when someone opens
 * one. `others` are the pages that do not open without a network.
 */
function checkOffline(offline: string, built: string[], others: string[]) {
  const parts = ['decoder.worker', 'save.worker', 'space.worker'].map(
    (name) => `edit-workers/${name}`,
  );
  parts.push(...['web-engine', 'web-decoder', 'web-hash'].map((name) => `assets/${name}_bg`));
  for (const part of parts) assert.ok(offline.includes(part), `${part} is missing`);
  // Only for those who open a HEIC, so it is named, but not in the list for everyone.
  // A list, or one text that is split, whichever is shorter.
  const [files = ''] = /files:\s*(\[[^\]]*\]|`[^`]*`)/.exec(offline) ?? [];
  assert.ok(files.includes('web-engine_bg'));
  assert.ok(!files.includes('web-heic'));
  // Everything else is for the page, also what is only loaded later, such as styles.
  // SQLite only reads catalogs of Lightroom, which needs the network anyway.
  const forLightroom = ['assets/sqlite3', 'edit-workers/catalog.worker-'];
  assert.ok(!forLightroom.some((name) => files.includes(name)));
  const notStored = [
    ...[...others, 'web-heic_bg'].map((name) => `assets/${name}-`),
    ...forLightroom,
  ];
  const missing = built.filter(
    (file) => !files.includes(file) && !notStored.some((name) => file.startsWith(name)),
  );
  assert.deepEqual(missing, []);
  assert.match(offline, /heic:\s*.assets\/web-heic_bg-/);
  // Browsers without modules in service workers could not start it.
  assert.doesNotMatch(offline, /^import|\bimport\(/m);
}

test('GitHub Pages gets the edit page as its start page, without a way to the library', async () => {
  const { pages, start, code, manifest, offline, files } = await build('--mode', 'pages');
  assert.deepEqual(pages.toSorted(), ['index.html']);
  assert.match(start, /assets\/edit-/);
  assert.doesNotMatch(start, /\/api\//);
  assert.match(code, /選一張照片開始/);
  assert.doesNotMatch(code, /\/api\//);
  checkOffline(offline, files, []);
  assert.deepEqual([manifest.start_url, manifest.scope, manifest.id], ['./', './', undefined]);
});

test('the Worker gets the library as its start page, which can be installed', async () => {
  const { pages, start, old, code, manifest, offline, files, version } = await build();
  assert.deepEqual(pages.toSorted(), ['edit-page.html', 'edit.html', 'index.html']);
  assert.match(start, /\/api\/photos/);
  checkOffline(offline, files, ['edit-page']);
  for (const part of ['LibraryMenu', 'importer', 'LoginAgain', 'Versions']) {
    assert.ok(offline.includes(`assets/${part}-`), `${part} is missing`);
  }
  assert.ok(files.some((file) => /^assets\/sqlite3-.*\.wasm$/.test(file)));
  for (const worker of ['images.worker', 'scan.worker']) assert.ok(offline.includes(worker));
  assert.match(start, /rel="manifest"/);
  // Those who have installed the edit page start at `/edit`, and it is the same app.
  assert.deepEqual([manifest.start_url, manifest.scope, manifest.id], ['./', './', '/edit']);
  assert.equal(old, start);
  // Every deployment is another version, even if nothing else has changed.
  const { stdout } = await promisify(execFile)('git', ['rev-parse', 'HEAD'], { cwd: root });
  assert.deepEqual(JSON.parse(version ?? ''), { commit: stdout.slice(0, 7) });
  assert.ok(code.includes(stdout.slice(0, 7)));
});
