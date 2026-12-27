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
    code: readdirSync(path.join(folder, 'assets'))
      .filter((name) => name.endsWith('.js'))
      .map((name) => read(`assets/${name}`))
      .join('\n'),
  };
  rmSync(folder, { recursive: true });
  return result;
}

test('GitHub Pages gets the edit page as its start page, without a way to the library', async () => {
  const { pages, start, code } = await build('--mode', 'pages');
  assert.deepEqual(pages.toSorted(), ['folder-test.html', 'index.html']);
  assert.match(start, /assets\/edit-/);
  assert.doesNotMatch(start, /\/api\//);
  assert.match(code, /選擇 RAW/);
  assert.doesNotMatch(code, /回到圖庫/);
  assert.doesNotMatch(code, /\/api\//);
});

test('the Worker gets the library as its start page', async () => {
  const { pages, start, code } = await build();
  assert.deepEqual(pages.toSorted(), ['edit.html', 'folder-test.html', 'index.html']);
  assert.match(start, /\/api\/photos/);
  assert.match(code, /回到圖庫/);
});
