// Photos that someone deletes for good on another device, while their files are
// chosen, copied and sent on this one. A file may be the only copy there is.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { AppError } from '../../../shared/errors.ts';
import { failed } from '../../../shared/result.ts';
import { choice } from './chooser.ts';
import { imports } from './status.ts';
import { refusal } from './testing/cloud.ts';
import { Device, drawn, EVENING, MINUTE } from './testing/device.ts';
import { Page } from './testing/page.ts';

const NOTHING = imports.get();
const JPEG = 'P1.JPG';
const RAW = 'P1.ORF';
const PHOTO = 'theirs';

let device: Device;
let page: Page;
function reset(): void {
  imports.set(NOTHING);
  choice.set({ value: null });
  device = new Device();
  page = new Page(device);
}
beforeEach((t) => {
  if ('mock' in t) {
    t.mock.method(console, 'warn', () => {});
    t.mock.timers.enable({ apis: ['setTimeout'] });
  }
  reset();
});

type Times = Partial<Record<string, null>>;
/** Chooses these files, all of one photo, and imports them. */
async function choose(names: readonly string[], times: Times = {}): Promise<void> {
  await page.chooser.choose(
    names.map((name) => page.file(name, name, name in times ? null : EVENING)),
  );
  await device.settle();
  const { photos } = choice.get().value ?? assert.fail('nothing is chosen');
  assert.equal(photos.length, 1);
  assert.equal(page.chooser.take(photos), true);
  page.copier.add(photos);
  await device.settle();
}
/** Another device has sent this file, as the photo `PHOTO`. */
function addTheirs(name: string): void {
  const file = device.add(name, name);
  device.cloud.announce({ ...file, photoId: PHOTO });
  (device.cloud.files.get(file.hash) ?? assert.fail()).stored = true;
  device.files.delete(file.id);
  device.copies.delete(file.id);
}
const hold = (pattern: RegExp) =>
  device.cloud.override(pattern, () => refusal('CLOUD_UNAVAILABLE', 503));
const holdAnnouncements = () => hold(/POST \/api\/files$/);
const isAnnounced = (name: string) => () => device.record(name).photoId !== null;
const photosInCloud = () =>
  [...Map.groupBy(device.cloud.files.values(), ({ photoId }) => photoId).values()].map((files) =>
    files
      .map(({ name, stored }) => (stored ? name : `${name} is missing`))
      .toSorted()
      .join(),
  );
const both = [`${JPEG},${RAW}`];
/**
 * Until the returned function is called, only the JPEG can be announced: it has
 * no pictures, and those of the RAW take long.
 */
function holdRaw(): () => void {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  device.draw = async ({ kind }) => {
    if (kind === 'raw') await promise;
    else return failed(new AppError({ code: 'IMAGE_TOO_LARGE', stage: 'test', message: '' }));
    return drawn();
  };
  return () => resolve(undefined);
}

for (const how of ['paused', 'offline'] as const) {
  test(`files that are chosen together stay when only one was here before, ${how}`, async () => {
    await choose([JPEG]);
    const stop = hold(/PUT \/api\/files/);
    await device.open();
    await device.until(isAnnounced(JPEG));
    if (how === 'paused') device.pause(true);
    else device.cloud.isOnline = false;
    device.cloud.erase(device.record(JPEG).photoId ?? assert.fail());
    await choose([JPEG, RAW]);
    await device.pass(1000);
    stop();
    if (how === 'paused') device.pause(false);
    else await device.goOnline();
    await device.pass(5 * MINUTE);
    assert.deepEqual(photosInCloud(), both);
  });
}

test('nor does it matter that both were here, and only one was announced', async () => {
  await choose([JPEG, RAW]);
  const record = device.record(JPEG);
  device.cloud.announce({ ...record, photoId: PHOTO });
  device.change({ put: [{ ...record, photoId: PHOTO, checked: true }] });
  device.cloud.erase(PHOTO);
  device.pause(true);
  await device.open();
  await choose([JPEG, RAW]);
  await device.pass(1000);
  device.pause(false);
  await device.pass(5 * MINUTE);
  assert.deepEqual(photosInCloud(), both);
});

test('both stay when the trash was emptied, and only one of them was recognized there', async () => {
  for (const [known, unknown] of [
    [JPEG, RAW],
    [RAW, JPEG],
  ] as const) {
    reset();
    addTheirs(known);
    device.cloud.trashed.add(PHOTO);
    const go = holdAnnouncements();
    await choose([JPEG, RAW], { [unknown]: null });
    await device.open();
    await device.pass(5000);
    device.cloud.erase(PHOTO);
    go();
    await device.pass(5 * MINUTE);
    assert.deepEqual(photosInCloud(), both, known);
  }
});

test('a photo that is only known from the library takes no file along', async () => {
  addTheirs(RAW);
  await choose([JPEG]);
  device.pause(true);
  await device.open();
  await device.until(() => device.record(JPEG).joins === PHOTO);
  device.cloud.erase(PHOTO);
  device.pause(false);
  await device.pass(5 * MINUTE);
  assert.deepEqual(photosInCloud(), [JPEG]);
});

test('files that are announced minutes apart become one new photo', async () => {
  for (const times of [{}, { [RAW]: null }]) {
    reset();
    await choose([JPEG, RAW], times);
    for (const name of [JPEG, RAW]) {
      const record = device.record(name);
      device.cloud.announce({ ...record, photoId: PHOTO });
      device.change({ put: [{ ...record, photoId: PHOTO, checked: true }] });
    }
    device.cloud.erase(PHOTO);
    await choose([JPEG, RAW], times);
    const go = holdRaw();
    await device.open();
    await device.pass(5 * MINUTE);
    assert.deepEqual(photosInCloud(), [JPEG]);
    go();
    await device.pass(5 * MINUTE);
    assert.deepEqual(photosInCloud(), both);
  }
});

test('what an older page has written belongs together like its photo', async () => {
  // It has no `choice`, and what was found in the library has no copy anymore.
  const jpeg = device.add(JPEG, JPEG, { photoId: PHOTO, checked: true, needsImages: false });
  device.add(RAW, RAW, { photo: jpeg.id });
  const there = { joins: PHOTO, stored: true, duplicate: true, checked: true, needsImages: false };
  const { id } = device.add('P2.JPG', 'other', there);
  device.copies.delete(id);
  device.cloud.announce({ ...jpeg, photoId: PHOTO });
  device.cloud.erase(PHOTO);
  await device.open();
  await device.pass(5 * MINUTE);
  assert.deepEqual([photosInCloud(), device.files.size, device.copies.size], [[], 0, 0]);
});

// -- All of it together --

const WHO = [[JPEG], [RAW], [JPEG, RAW]] as const;
const BEFORE = ['nothing', 'waiting', 'announced', 'failed', 'finished', 'cleaned'] as const;
const PLACES = ['library', 'trash'] as const;
const ERASED = ['before', 'copied', 'checked', 'JPEG announced', 'all announced'] as const;
const HOW = ['online', 'paused', 'offline'] as const;
const TIMES: Times[] = [{}, { [JPEG]: null }, { [RAW]: null }];

interface Case {
  first: readonly string[];
  before: (typeof BEFORE)[number];
  again: readonly string[];
  place: (typeof PLACES)[number];
  erased: (typeof ERASED)[number];
  how: (typeof HOW)[number];
  times: Times;
}

/** Says what is wrong, by what the cloud has answered and not by the records. */
async function play({ first, before, again, place, erased, how, times }: Case): Promise<string[]> {
  reset();
  const { cloud } = device;
  /** In which choice each record was made. */
  const choices = new Map<string, number>();
  /** The last choice of each file that was copied. */
  const chosen = new Map<string, number>();
  const chooseAs = async (number: number, names: readonly string[]) => {
    const old = new Set(device.files.keys());
    await choose(names, times);
    for (const { id, name } of device.files.values()) {
      if (old.has(id)) continue;
      choices.set(id, number);
      chosen.set(name, number);
    }
  };
  /** Which photos the cloud has put the files of each choice into. */
  const accepted: { number: number; photoId: string }[] = [];
  const gone = new Set<string>();
  const announce = cloud.announce.bind(cloud);
  cloud.announce = (file, importId) => {
    const answer = announce(file, importId);
    const number = choices.get(file.photoId) ?? 0;
    if (!answer.erased) accepted.push({ number, photoId: answer.photoId });
    return answer;
  };
  const eraseAll = () => {
    for (const id of cloud.photos.keys()) {
      gone.add(id);
      cloud.erase(id);
    }
  };

  if (before === 'nothing') for (const name of first) addTheirs(name);
  else await chooseAs(1, first);
  const isOver = () => [...device.files.values()].every((file) => file.stored && file.photoId);
  if (before !== 'nothing' && before !== 'waiting') {
    const stop = before === 'announced' || before === 'failed' ? hold(/PUT/) : () => {};
    const tab = await device.open();
    if (before === 'announced' || before === 'failed') {
      await device.until(() => first.every((name) => isAnnounced(name)()));
      await device.settle();
    } else await device.until(isOver);
    await device.settle();
    tab.close();
    stop();
    const put = [...device.files.values()];
    const failure = { failure: 'UPLOAD_CORRUPT', refusals: 4 } as const;
    if (before === 'failed') device.change({ put: put.map((file) => ({ ...file, ...failure })) });
    if (before === 'cleaned') device.change({ remove: [...device.files.keys()] });
  }
  if (place === 'trash') for (const id of cloud.photos.keys()) cloud.trashed.add(id);
  if (erased === 'before') eraseAll();

  if (how === 'paused') device.pause(true);
  if (how === 'offline') cloud.isOnline = false;
  const goAnnounce = holdAnnouncements();
  const goSend = hold(/PUT/);
  const goDraw = erased === 'JPEG announced' ? holdRaw() : () => {};
  await chooseAs(2, again);
  if (erased === 'copied') eraseAll();
  const tab = await device.open();
  await device.pass(3000);
  if (erased === 'checked') eraseAll();
  goAnnounce();
  if (how === 'paused') device.pause(false);
  if (how === 'offline') await device.goOnline();
  tab.uploader.wake();
  await device.pass(5000);
  if (erased.endsWith('announced')) eraseAll();
  goDraw();
  goSend();
  await tab.uploader.retry();
  await device.pass(5 * MINUTE);

  const problems: string[] = [];
  for (const [name, number] of chosen) {
    const isGone = accepted.some((one) => one.number === number && gone.has(one.photoId));
    const isStored = cloud.stored.includes(name);
    if (!isStored && !isGone) problems.push(`${name} is lost`);
    if (isStored && isGone) problems.push(`${name} has come back`);
  }
  // Without capture times, only files of one import belong together.
  const isOne = new Set(chosen.values()).size === 1 || Object.keys(times).length === 0;
  if (isOne && photosInCloud().length > 1) problems.push('two photos');
  if (photosInCloud().some((names) => names.includes('missing'))) problems.push('no original');
  if (device.copies.size > 0) problems.push('left on the device');
  return problems;
}

/** The last two take turns, because all 4,860 combinations need 20 seconds. */
function* cases(): Generator<Case> {
  let turn = 0;
  for (const first of WHO)
    for (const before of BEFORE)
      for (const again of WHO)
        for (const place of PLACES)
          for (const erased of ERASED) {
            const how = HOW[turn % 3] ?? 'online';
            const times = TIMES[Math.floor(turn++ / 3) % 3] ?? {};
            yield { first, before, again, place, erased, how, times };
          }
}

test('nothing is lost and nothing comes back, whenever a photo is deleted for good', async () => {
  for (const one of cases()) assert.deepEqual(await play(one), [], JSON.stringify(one));
});
