// Changing to a new version, with a host and a browser in memory.
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { cacheOf, FakeBrowser, type Page, settle } from './testing/browser.ts';

const HOUR = 60 * 60_000;

let browser: FakeBrowser;
let page: Page;
beforeEach(async () => {
  mock.method(console, 'warn', () => {});
  browser = new FakeBrowser();
  page = await browser.open();
});

/** So much time passes, with everything that happens by then. */
async function pass(ms: number): Promise<void> {
  const end = browser.clock.now() + ms;
  while (browser.clock.advance(end)) await settle();
  browser.clock.goTo(end);
}
async function deploy(id = '2'): Promise<void> {
  browser.host.deploy(id);
  await page.updater.check();
  await settle();
}
const press = async (): Promise<void> => {
  void page.updater.update();
  await settle();
};
const state = (of = page) => of.updater.state;

test('looking says that this is the latest version, and changes nothing', () => {
  assert.deepEqual([state().latest, state().commit, state().files], ['known', '1', 'none']);
  assert.equal(page.reloads, 0);
});

test('a new version is found and stored, but the page stays as it is', async () => {
  const slow = Promise.withResolvers<void>();
  const { fetch } = browser.host;
  browser.host.fetch = async (address) => {
    if (address.includes('decoder')) await slow.promise;
    return fetch(address);
  };
  await deploy();
  assert.deepEqual([state().latest, state().commit, state().files], ['known', '2', 'loading']);
  slow.resolve();
  await settle();
  assert.equal(state().files, 'ready');
  await pass(3 * HOUR);
  assert.equal(page.reloads, 0);
  assert.equal(await page.load('assets/decoder-1.js'), 'content of assets/decoder-1.js');
});

test('it looks again when someone comes back, and every hour', async () => {
  browser.host.deploy('2');
  page.onReturn();
  await settle();
  assert.equal(state().commit, '2');
  browser.host.deploy('3');
  await pass(HOUR);
  assert.equal(state().commit, '3');
  browser.host.deploy('4');
  await pass(HOUR);
  assert.equal(state().commit, '4');
});

test('without a network, it says so and keeps what is ready', async () => {
  await deploy();
  browser.host.isOffline = true;
  await page.updater.check();
  assert.deepEqual([state().latest, state().files], ['unreachable', 'ready']);
  // The files are all here.
  await press();
  await pass(300);
  assert.equal(page.reloads, 1);
});

test('files that did not arrive are reported, and the next look tries again', async () => {
  browser.host.deploy('2');
  browser.host.files.delete('assets/engine.wasm');
  browser.caches.clear();
  await page.updater.check();
  await settle();
  assert.equal(state().files, 'failed');
  browser.host.deploy('2');
  await page.updater.check();
  await settle();
  assert.equal(state().files, 'ready');
});

test('an update stores first, then shows the new version, and says so for a moment', async () => {
  await deploy();
  page.holding = { text: '正在匯出照片', isStuck: false };
  await press();
  await pass(20_000);
  assert.equal(state().step, 'waiting');
  assert.match(state().reason ?? '', /^正在匯出照片/);
  assert.equal(browser.active?.state, 'active');
  assert.ok(browser.cacheNames.includes(cacheOf('1')));
  page.holding = null;
  await pass(300);
  assert.equal(page.reloads, 1);
  assert.deepEqual(browser.cacheNames, [cacheOf('2')]);

  const next = await browser.reload(page);
  assert.match(next.text, /^page 2/);
  assert.equal(state(next).updatedTo, '2');
  assert.equal(state(next).files, 'none');
  await pass(2500);
  assert.equal(state(next).updatedTo, null);
  assert.equal(state(await browser.reload(next)).updatedTo, null);
});

test('someone who does not want to wait can go on', async () => {
  await deploy();
  page.holding = { text: '正在匯出照片', isStuck: false };
  await press();
  page.updater.cancel();
  page.holding = null;
  await pass(20_000);
  assert.deepEqual([state().step, page.reloads], ['idle', 0]);
  await press();
  await pass(300);
  assert.equal(page.reloads, 1);
});

test('what cannot be stored stops the update', async () => {
  await deploy();
  page.holding = { text: '有步驟沒有存起來', isStuck: true };
  await press();
  await pass(300);
  assert.equal(state().step, 'idle');
  assert.match(state().obstacle ?? '', /^有步驟沒有存起來/);
  assert.equal(page.reloads, 0);
  assert.ok(browser.cacheNames.includes(cacheOf('1')));
});

test('other tabs store first as well, and all of them get the new version', async () => {
  const other = await browser.open();
  await deploy();
  other.holding = { text: '正在把照片放進這台裝置', isStuck: false };
  await press();
  await pass(5000);
  assert.match(state().reason ?? '', /^另一個分頁正在把照片放進這台裝置/);
  assert.deepEqual([page.reloads, other.reloads], [0, 0]);
  other.holding = null;
  await pass(600);
  assert.deepEqual([page.reloads, other.reloads], [1, 1]);
});

test('a tab that has something to do again after it agreed still finishes it', async () => {
  const other = await browser.open();
  await deploy();
  await press();
  await settle();
  // Its answer is on the way already.
  other.holding = { text: '正在匯出照片', isStuck: false };
  await pass(300);
  assert.deepEqual([page.reloads, other.reloads], [1, 0]);
  assert.equal(state(other).step, 'switching');
  other.holding = null;
  await pass(300);
  assert.equal(other.reloads, 1);
});

test('a tab that cannot store or does not answer has to be closed first', async () => {
  const other = await browser.open();
  await deploy();
  other.holding = { text: '有步驟沒有存起來', isStuck: true };
  await press();
  await pass(300);
  assert.match(state().obstacle ?? '', /^另一個分頁有步驟沒有存起來.*關掉那個分頁$/);

  other.isFrozen = true;
  await press();
  assert.equal(state().obstacle, null);
  await pass(5000);
  assert.match(state().obstacle ?? '', /沒有回應/);
  assert.deepEqual([page.reloads, other.reloads], [0, 0]);
  assert.ok(browser.cacheNames.includes(cacheOf('1')));

  await browser.close(other);
  await press();
  await pass(300);
  assert.equal(page.reloads, 1);
});

test('the hint stays away for someone who does not want it, until the next version', async () => {
  await deploy();
  page.updater.hide();
  await page.updater.check();
  assert.equal(state().isHidden, true);
  await deploy('3');
  assert.equal(state().isHidden, false);
});

test('a browser without stored versions gets the new one with a reload', async () => {
  browser.isOld = true;
  page = await browser.open();
  await deploy();
  assert.equal(state().files, 'ready');
  page.holding = { text: '正在匯出照片', isStuck: false };
  await press();
  await pass(300);
  assert.equal(page.reloads, 0);
  page.holding = null;
  await pass(600);
  assert.equal(page.reloads, 1);
});

test('a reset brings the program from the server, once everything is stored', async () => {
  page.holding = { text: '正在匯出照片', isStuck: false };
  void page.updater.reset();
  await settle();
  await pass(300);
  assert.equal(page.reloads, 0);
  assert.deepEqual(browser.cacheNames, [cacheOf('1')]);
  page.holding = null;
  await pass(300);
  assert.equal(page.reloads, 1);
  assert.deepEqual([browser.active, browser.cacheNames], [null, []]);
  browser.host.requests = [];
  await browser.reload(page);
  assert.ok(browser.host.requests.includes(''));
});

test('without a network, a reset would leave nothing to open', async () => {
  browser.host.isOffline = true;
  await page.updater.reset();
  assert.equal(page.reloads, 0);
  assert.deepEqual(browser.cacheNames, [cacheOf('1')]);
  assert.match(state().obstacle ?? '', /連不到伺服器/);
});

test('a reset waits for other tabs, which then get the program as well', async () => {
  const other = await browser.open();
  other.holding = { text: '正在匯出照片', isStuck: false };
  void page.updater.reset();
  await settle();
  await pass(600);
  assert.match(state().reason ?? '', /^另一個分頁正在匯出照片/);
  assert.equal(page.reloads, 0);
  other.holding = null;
  await pass(600);
  assert.deepEqual([page.reloads, other.reloads], [1, 0]);
  await browser.reload(page);
  await settle();
  assert.equal(other.reloads, 1);
});

test('a page is not loaded again only because another worker takes care of it', async () => {
  browser = new FakeBrowser();
  const first = await browser.open();
  assert.ok(first.worker);
  assert.equal(first.reloads, 0);
  first.worker = null;
  await browser.open();
  assert.ok(first.worker);
  assert.equal(first.reloads, 0);
});

test('whoever needs the new version gets it as soon as it is stored', async () => {
  const other = await browser.open();
  const slow = Promise.withResolvers<void>();
  const { fetch } = browser.host;
  browser.host.fetch = async (address) => {
    if (address.includes('decoder')) await slow.promise;
    return fetch(address);
  };
  browser.host.deploy('2');
  void page.updater.updateOnceStored(() => true);
  await pass(5000);
  assert.equal(page.reloads, 0);
  slow.resolve();
  await settle();
  await pass(600);
  assert.deepEqual([page.reloads, other.reloads], [1, 1]);
});

test('when there is none to get, or it is not needed anymore, it says so or does nothing', async () => {
  void page.updater.updateOnceStored(() => true);
  await settle();
  assert.equal(state().obstacle, '還沒有更新的版本');
  page.updater.dismiss();
  browser.host.isOffline = true;
  void page.updater.updateOnceStored(() => true);
  await settle();
  assert.match(state().obstacle ?? '', /^沒有網路/);
  page.updater.dismiss();
  browser.host.isOffline = false;
  browser.host.deploy('2');
  void page.updater.updateOnceStored(() => false);
  await settle();
  await pass(600);
  assert.deepEqual([state().files, state().step, page.reloads], ['ready', 'idle', 0]);
});
