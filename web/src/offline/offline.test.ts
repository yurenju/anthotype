import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { loadHeicDecoder } from '../heic.ts';
import { isProgramCache } from './files.ts';
import {
  cacheOf,
  FakeBrowser,
  FakeCache,
  HOST,
  type Page,
  PROGRAM,
  settle,
} from './testing/browser.ts';

beforeEach((t) => {
  if ('mock' in t) t.mock.method(console, 'warn', () => {});
});

const filesOf = (page: Page) => page.offline.state.files;

test('after the first visit, the page opens and loads its files without a network', async () => {
  const browser = new FakeBrowser();
  const first = await browser.open();
  assert.equal(filesOf(first), 'ready');
  browser.host.isOffline = true;
  // The page that is open did not have the decoder yet.
  assert.equal(await first.load('assets/decoder-1.js'), 'content of assets/decoder-1.js');

  await browser.close(first);
  for (const address of ['', '?backend=webgl2', 'index.html', 'edit', 'edit.html']) {
    const page = await browser.open(address);
    assert.match(page.text, /^page 1/);
    assert.equal(await page.load('assets/engine.wasm'), 'content of assets/engine.wasm');
    assert.equal(filesOf(page), 'ready');
  }
});

test('the page only says that it works offline when every file is stored', async () => {
  const browser = new FakeBrowser();
  browser.host.files.delete('assets/engine.wasm');
  const page = await browser.open();
  assert.equal(filesOf(page), 'unavailable');

  // The next time that there is a network, it tries again.
  browser.host.deploy('1');
  page.online();
  assert.equal(filesOf(page), 'preparing');
  await settle();
  assert.equal(filesOf(page), 'ready');
});

test('without room or in a browser that cannot do it, the page says so', async () => {
  const full = new FakeBrowser();
  full.isFull = true;
  assert.equal(filesOf(await full.open()), 'unavailable');
  const old = new FakeBrowser();
  old.isOld = true;
  assert.equal(filesOf(await old.open()), 'unavailable');
});

test('files that someone has cleared are stored again', async () => {
  const browser = new FakeBrowser();
  await browser.close(await browser.open());
  browser.caches.clear();
  const page = await browser.open();
  assert.match(page.text, /^page 1/);
  assert.equal(filesOf(page), 'ready');
  browser.host.isOffline = true;
  assert.match((await browser.reload(page)).text, /^page 1/);
});

test('files that are cleared after a new version was published come from that one', async () => {
  const browser = new FakeBrowser();
  const page = await browser.open();
  browser.caches.clear();
  browser.host.deploy('2');
  const next = await browser.reload(page);
  // The server has no files of version 1 anymore, but the next visit has all of 2.
  assert.equal(filesOf(next), 'ready');
  await browser.close(next);
  browser.host.isOffline = true;
  assert.match((await browser.open()).text, /^page 2/);
});

test('a new version waits until the page is opened again', async () => {
  const browser = new FakeBrowser();
  await browser.close(await browser.open());
  browser.host.deploy('2');
  browser.host.requests = [];
  const page = await browser.open();
  // Shows what it has, and loads the new version in the background.
  assert.match(page.text, /^page 1/);
  assert.deepEqual(browser.cacheNames, [cacheOf('1'), cacheOf('2')]);
  assert.equal(await page.load('assets/decoder-1.js'), 'content of assets/decoder-1.js');
  assert.equal(page.reloads, 0);
  // What did not change is not loaded again.
  assert.ok(!browser.host.requests.includes('assets/engine.wasm'));

  await browser.close(page);
  assert.deepEqual(browser.cacheNames, [cacheOf('2')]);
  browser.host.isOffline = true;
  const next = await browser.open();
  assert.match(next.text, /^page 2/);
  assert.equal(await next.load('assets/decoder-2.js'), 'content of assets/decoder-2.js');
});

/** Opens a HEIC on this page, which downloads the decoder of its version. */
const openHeic = ({ host, caches }: FakeBrowser, id: string) => {
  const open = async (name: string) => {
    const cache = caches.get(name) ?? new FakeCache();
    caches.set(name, cache);
    return cache as unknown as Cache;
  };
  return loadHeicDecoder(`${HOST}assets/heic-${id}.wasm`, { caches: { open }, fetch: host.fetch });
};
const heicRequests = ({ host }: FakeBrowser) =>
  host.requests.filter((address) => address.includes('heic'));

test('only those who have opened a HEIC get its decoder, also with a new version', async () => {
  const browser = new FakeBrowser();
  await browser.close(await browser.open());
  browser.host.deploy('2');
  await browser.close(await browser.open());
  assert.deepEqual(heicRequests(browser), []);

  await openHeic(browser, '2');
  browser.host.deploy('3');
  await browser.close(await browser.open());
  assert.deepEqual(heicRequests(browser), ['assets/heic-2.wasm', 'assets/heic-3.wasm']);
  browser.host.isOffline = true;
  assert.equal(filesOf(await browser.open()), 'ready');
  await openHeic(browser, '3');
  // It is not needed anymore.
  await assert.rejects(openHeic(browser, '2'));
});

test('a page instead of the decoder is not taken for it', async () => {
  const browser = new FakeBrowser();
  await browser.close(await browser.open());
  await openHeic(browser, '1');
  browser.host.deploy('2');
  browser.host.files.set('assets/heic-2.wasm', '<!doctype html>');
  assert.match((await browser.open()).text, /^page 1/);
  assert.equal(browser.active?.state, 'active');
  assert.equal(browser.next, null);
});

test('the first HEIC may come while a new version waits, and that needs its decoder', async () => {
  const browser = new FakeBrowser();
  await browser.close(await browser.open());
  browser.host.deploy('2');
  const page = await browser.open();
  // The files of version 1 are gone from the server, but the browser had this one.
  browser.host.files.set('assets/heic-1.wasm', PROGRAM);
  await openHeic(browser, '1');
  browser.host.isOffline = true;
  await browser.close(page);
  const next = await browser.open();
  assert.match(next.text, /^page 2/);
  assert.equal(filesOf(next), 'unavailable');
  browser.host.isOffline = false;
  next.online();
  await settle();
  assert.equal(filesOf(next), 'ready');
  browser.host.isOffline = true;
  await openHeic(browser, '2');
});

test('a reload also brings the new version, but not while another tab has the old one', async () => {
  const browser = new FakeBrowser();
  let page = await browser.open();
  const other = await browser.open();
  browser.host.deploy('2');
  page = await browser.reload(page);
  page = await browser.reload(page);
  assert.match(page.text, /^page 1/);
  assert.equal(page.reloads, 0);
  assert.equal(await other.load('assets/decoder-1.js'), 'content of assets/decoder-1.js');

  await browser.close(other);
  page = await browser.reload(page);
  assert.equal(page.reloads, 1);
  page = await browser.reload(page);
  assert.match(page.text, /^page 2/);
  assert.equal(page.reloads, 0);
  assert.deepEqual(browser.cacheNames, [cacheOf('2')]);
});

test('a page of another version is not stored', async () => {
  const browser = new FakeBrowser();
  // In the middle of a deployment, the server still has the old page.
  browser.host.files.set('', 'page 0: assets/edit-0.js');
  const page = await browser.open();
  assert.equal(filesOf(page), 'unavailable');
  assert.equal(browser.active, null);
});

test('someone who needs the new version gets it, or at least a reload', async () => {
  const browser = new FakeBrowser();
  const page = await browser.open();
  browser.host.deploy('2');
  await page.offline.reopenWithUpdate(() => true);
  assert.equal(page.reloads, 1);
  const switched = await browser.reload(page);
  assert.match((await browser.reload(switched)).text, /^page 2/);

  browser.host.isOffline = true;
  const last = await browser.open();
  await last.offline.reopenWithUpdate(() => true);
  assert.equal(last.reloads, 1);
});

test('the API and caches of other pages are left alone', async () => {
  const browser = new FakeBrowser();
  // The last one is a copy of this page in another folder.
  const others = ['something-else', 'anthotype-edit https://photos.test/copy/ 1'];
  for (const name of others) browser.caches.set(name, new FakeCache());
  const page = await browser.open();
  const files = browser.active?.files;
  const ask = (url: string, method = 'GET', mode: RequestMode = 'cors') =>
    files?.answer({ url, method, mode });
  assert.equal(ask('https://photos.test/api/photos'), null);
  assert.equal(ask('https://photos.test/api/photos/1/thumbnail/2'), null);
  assert.equal(ask('https://photos.test/api/photos', 'GET', 'navigate'), null);
  assert.equal(ask('https://photos.test/version.json'), null);
  assert.equal(ask('https://photos.test/licenses.txt', 'GET', 'navigate'), null);
  assert.equal(ask('https://photos.test/', 'HEAD'), null);
  assert.equal(ask('https://elsewhere.test/assets/engine.wasm'), null);

  browser.host.deploy('2');
  await browser.close(await browser.reload(page));
  assert.deepEqual(browser.cacheNames, [...others, cacheOf('2')]);
});

test('a device with the old edit page gets the library at its address', async () => {
  // Its worker gets this program, and an installed app opens this address.
  const browser = new FakeBrowser('edit');
  await browser.close(await browser.open());
  browser.host.isOffline = true;
  const page = await browser.open('edit');
  assert.match(page.text, /^page 1/);
  assert.equal(await page.load('assets/decoder-1.js'), 'content of assets/decoder-1.js');
});

test('the old edit page only goes when the library opens without a network', async () => {
  const browser = new FakeBrowser();
  const old = cacheOf('0', 'edit');
  browser.hasOld = true;
  browser.caches.set(old, new FakeCache());
  browser.host.files.delete('assets/engine.wasm');
  const page = await browser.open('edit');
  assert.ok(browser.hasOld);
  assert.ok(browser.cacheNames.includes(old));

  browser.host.deploy('1');
  page.online();
  await settle();
  assert.ok(!browser.hasOld);
  // This page may still need them.
  assert.ok(browser.cacheNames.includes(old));
  await browser.close(page);
  // An installed app always starts here.
  await browser.open('edit');
  assert.deepEqual(browser.cacheNames, [cacheOf('1')]);
});

test('it can be installed once the browser offers it, and until it is', async () => {
  const page = await new FakeBrowser().open();
  assert.equal(page.offline.state.canInstall, false);
  let asked = 0;
  const offer = () =>
    page.makeInstallable(async () => {
      asked++;
    });
  offer();
  assert.equal(page.offline.state.canInstall, true);
  await page.offline.install();
  // The same offer cannot be used twice.
  assert.deepEqual([asked, page.offline.state.canInstall], [1, false]);
  offer();
  page.installed();
  assert.equal(page.offline.state.canInstall, false);
});

test('a worker that does not answer keeps nobody from the page', async () => {
  const browser = new FakeBrowser();
  const page = await browser.open();
  browser.host.deploy('2');
  await browser.reload(page);
  browser.isStuck = true;
  const opening = browser.open();
  await settle();
  // Another tab is not open anymore, so only the silence is in the way.
  browser.clock.advance(3000);
  const next = await opening;
  assert.equal(next.reloads, 0);
  assert.match(next.text, /^page 1/);
  assert.equal(filesOf(next), 'preparing');
  while (browser.clock.advance(300_000)) await settle();
  assert.equal(filesOf(next), 'unavailable');
});

test('a worker does not switch for a page that has stopped waiting', async () => {
  const browser = new FakeBrowser();
  const page = await browser.open();
  browser.host.deploy('2');
  await browser.reload(page);
  browser.clock.goTo(5000);
  assert.equal(await browser.next?.ask({ switchBefore: 4999 }), false);
  assert.ok(browser.cacheNames.includes(cacheOf('1')));
  assert.equal(await browser.next?.ask({ switchBefore: 5000 }), true);
});

test('a reset removes the program of this folder and nothing else', async () => {
  const browser = new FakeBrowser();
  await browser.open();
  await openHeic(browser, '1');
  const program = [...browser.cacheNames, cacheOf('0', 'edit')];
  assert.equal(program.length, 3);
  const others = ['something-else', `anthotype-edit ${HOST}copy/ 1`, `anthotype-heic ${HOST}copy/`];
  const removed = [...program, ...others].filter((name) => isProgramCache(name, HOST));
  assert.deepEqual(removed, program);
});

test('a worker switches early only when every open page has agreed', async () => {
  const browser = new FakeBrowser();
  await browser.open();
  await browser.open();
  browser.host.deploy('2');
  const third = await browser.open();
  assert.equal(await browser.next?.ask({ switchWith: 2 }), false);
  assert.ok(browser.cacheNames.includes(cacheOf('1')));
  await browser.close(third);
  assert.equal(await browser.next?.ask({ switchWith: 2 }), true);
});

test('someone who does something else in the meantime is not interrupted by the update', async () => {
  const browser = new FakeBrowser();
  const page = await browser.open();
  browser.host.deploy('2');
  await page.offline.reopenWithUpdate(() => false);
  assert.equal(page.reloads, 0);
});
