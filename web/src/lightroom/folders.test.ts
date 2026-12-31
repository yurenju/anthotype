import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Result } from '../../../shared/result.ts';
import { findRoot, PhotoFolder, tryFindCatalogs, tryOpenCatalogFiles } from './folders.ts';
import { FakeFolder } from './testing/folder.ts';

const codeOf = (result: Result<unknown>) => (result.ok ? null : result.error.code);

test('all catalogs of a folder are found, but not those below it', async () => {
  const folder = new FakeFolder('Lightroom', {
    'B.lrcat': 'b',
    'A.LRCAT': 'a',
    'A.LRCAT-wal': 'wal',
    '._A.lrcat': 'from a Mac',
    'Backups/2026/Old.lrcat': 'old',
  });
  const found = await tryFindCatalogs(folder);
  assert.deepEqual(found.ok && found.value.catalogs, ['A.LRCAT', 'B.lrcat']);
});

test('a folder without a catalog says so', async () => {
  const found = await tryFindCatalogs(new FakeFolder('Pictures', { 'a.jpg': 'a' }));
  assert.equal(codeOf(found), 'CATALOG_MISSING');
});

test('a catalog that Lightroom has open is not read', async () => {
  const folder = new FakeFolder('Lightroom', {
    'A.lrcat': 'a',
    'A.lrcat.lock': '',
    'B.lrcat': 'b',
  });
  assert.equal(codeOf(await tryOpenCatalogFiles(folder, 'A.lrcat')), 'CATALOG_OPEN');
  // The lock is only for one of them.
  assert.equal(codeOf(await tryOpenCatalogFiles(folder, 'B.lrcat')), null);
  // Lightroom was closed, and the same folder is looked at again.
  folder.remove('A.lrcat.lock');
  assert.equal(codeOf(await tryOpenCatalogFiles(folder, 'A.lrcat')), null);
  folder.put('A.lrcat-journal', 'half of a change');
  assert.equal(codeOf(await tryOpenCatalogFiles(folder, 'A.lrcat')), 'CATALOG_OPEN');
});

test('the file next to the catalog comes along', async () => {
  const folder = new FakeFolder('Lightroom', { 'A.lrcat': 'a', 'A.lrcat-wal': 'wal' });
  const files = await tryOpenCatalogFiles(folder, 'A.lrcat');
  assert.equal(files.ok && (await files.value.wal?.text()), 'wal');
});

test('photos are found by the names that Lightroom knows', async () => {
  const folder = new PhotoFolder(
    new FakeFolder('Pictures', { '2026/12-24/DSC_1.NEF': 'raw', 'Café/a.jpg': 'jpeg' }),
  );
  assert.equal(await folder.find('2026/12-24/DSC_1.NEF'), '2026/12-24/DSC_1.NEF');
  assert.equal(await folder.find('2026/12-24/dsc_1.nef'), '2026/12-24/DSC_1.NEF');
  assert.equal(
    await folder.find('Café/a.jpg'.normalize('NFD')),
    'Café/a.jpg'.normalize('NFD').replace(/a\.jpg$/, 'a.jpg'),
  );
  assert.equal(await folder.find('2026/12-25/DSC_1.NEF'), null);
  assert.equal(await folder.find('2026/12-24/DSC_2.NEF'), null);
  for (const path of ['2026/12-24/DSC_1.NEF', 'Café/a.jpg'.normalize('NFD')]) {
    assert.equal((await folder.tryOpen(path)).ok, true);
  }
  assert.equal(codeOf(await folder.tryOpen('2026/12-24/DSC_2.NEF')), 'DEVICE_FILE_MISSING');
});

test('thousands of photos in one folder list it once', async () => {
  const names = Array.from({ length: 2000 }, (_, i) => `2026/${i}.jpg`);
  const root = new FakeFolder('Pictures', Object.fromEntries(names.map((name) => [name, ''])));
  const folder = new PhotoFolder(root);
  for (const name of names) assert.equal(await folder.find(name), name);
  assert.ok(root.reads < 10, `${root.reads} reads`);
});

test('a folder above the one with the photos is fine', async () => {
  const top = new FakeFolder('Example', { 'Pictures/2026/a.jpg': 'a' });
  const path = 'D:/Example/Pictures/';
  assert.equal((await findRoot(top, path)).name, 'Pictures');
  const pictures = await top.getDirectoryHandle('Pictures');
  assert.equal(await findRoot(pictures, path), pictures);
  // On another computer it may have any name.
  const other = new FakeFolder('Backup', { '2026/a.jpg': 'a' });
  assert.equal(await findRoot(other, path), other);
});
