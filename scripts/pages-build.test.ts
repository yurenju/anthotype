import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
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
    manifest: JSON.parse(read('edit.webmanifest')),
    offline: read('offline.js'),
    code: readdirSync(path.join(folder, 'assets'))
      .filter((name) => name.endsWith('.js'))
      .map((name) => read(`assets/${name}`))
      .join('\n'),
  };
  rmSync(folder, { recursive: true });
  return result;
}

/** The page of a photo needs all of this, and it only loads when someone opens one. */
function checkOffline(offline: string) {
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
  assert.match(offline, /heic:\s*.assets\/web-heic_bg-/);
  // Browsers without modules in service workers could not start it.
  assert.doesNotMatch(offline, /^import|\bimport\(/m);
  // The library always comes from the server.
  assert.doesNotMatch(offline, /assets\/(index|library|importer)-|images\.worker|scan\.worker/);
}

test('GitHub Pages gets the edit page as its start page, without a way to the library', async () => {
  const { pages, start, code, manifest, offline } = await build('--mode', 'pages');
  assert.deepEqual(pages.toSorted(), ['folder-test.html', 'index.html']);
  assert.match(start, /assets\/edit-/);
  assert.doesNotMatch(start, /\/api\//);
  assert.match(code, /選一張照片開始/);
  assert.doesNotMatch(code, /回到圖庫/);
  assert.doesNotMatch(code, /\/api\//);
  checkOffline(offline);
  assert.deepEqual([manifest.start_url, manifest.scope], ['./', './']);
});

test('the Worker gets the library as its start page', async () => {
  const { pages, start, code, manifest, offline } = await build();
  assert.deepEqual(pages.toSorted(), ['edit.html', 'folder-test.html', 'index.html']);
  assert.match(start, /\/api\/photos/);
  assert.match(code, /回到圖庫/);
  checkOffline(offline);
  assert.deepEqual([manifest.start_url, manifest.scope], ['./edit', './edit']);
  // The library is not the page that gets installed or stored.
  assert.doesNotMatch(start, /manifest/);
});
