import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { AppError } from '../../../shared/errors.ts';
import { failed, ok, type Result } from '../../../shared/result.ts';
import { tryApi } from '../cloud/api.ts';
import { turn, wholeCrop } from '../crop.ts';
import { currentParams, goTo } from '../history.ts';
import type { ImagesRequest } from '../import/images.worker.ts';
import { refusal, sha256 } from '../import/testing/cloud.ts';
import { Device, drawn, EVENING } from '../import/testing/device.ts';
import { initialParams } from '../params.ts';
import {
  type ToTurn,
  tryTurn,
  turnedHistory,
  type TurnSurroundings,
  type Turns,
  turnsBetween,
} from './turn.ts';

const PHOTO = '11111111-1111-4111-8111-111111111111';
const HASH = sha256(new TextEncoder().encode('a photo'));
const me = { device: 'this one', kind: 'computer' } as const;

let device: Device;
let requests: ImagesRequest[];
let ownSteps: Result<boolean>;
const around: TurnSurroundings = {
  tryApi,
  tryFetchImage: async (path) => {
    const response = await fetch(path);
    if (response.ok) return ok(await response.blob());
    return failed(new AppError({ code: 'NOT_FOUND', stage: 'test', message: '' }));
  },
  tryMakeImages: async (request) => {
    requests.push(request);
    const text = `${await request.file.text()} turned by ${request.turns}`;
    return drawn({
      preview: new Blob([text]),
      thumbnail: new Blob(['small']),
      width: 200,
      height: 300,
    });
  },
  hasOwnSteps: async () => ownSteps,
  digest: async (bytes) => sha256(new Uint8Array(bytes)),
  me,
  now: () => EVENING,
};
const file = (more: Partial<ToTurn> = {}): ToTurn => ({
  ...{ hash: HASH, photo: PHOTO, kind: 'jpeg', turns: 1, preview: null },
  tryOpenFile: async () => ok(new File(['the original'], 'a.jpg')),
  ...more,
});
const edits = () => device.cloud.edits.get(HASH);

beforeEach(() => {
  device = new Device();
  [requests, ownSteps] = [[], ok(false)];
  device.cloud.announce({
    ...{ hash: HASH, photoId: PHOTO, name: 'a.jpg', size: 7, kind: 'jpeg', displayable: true },
    ...{ modifiedAt: 0, modifiedOffset: 0, capturedAt: null, utcOffset: null, ratio: null },
    details: {},
  });
  const preview = new Blob(['the preview']);
  device.cloud.photos.set(PHOTO, { thumbnail: preview, preview });
  device.cloud.filePreviews.set(HASH, preview);
});

test('the turn is the difference between the file and Lightroom', () => {
  // By EXIF, 6 has to be turned to the right once, 3 twice and 8 to the left.
  const cases: (readonly [file: number | null, shown: 1 | 3 | 6 | 8, turns: Turns])[] = [
    ...([
      [1, 1, 0],
      [1, 6, 1],
      [1, 3, 2],
      [1, 8, 3],
    ] as const),
    ...([
      [6, 6, 0],
      [6, 1, 3],
      [6, 3, 1],
      [6, 8, 2],
    ] as const),
    ...([
      [8, 1, 1],
      [3, 8, 1],
      [3, 1, 2],
    ] as const),
    // Mirrored, or nobody knows.
    ...([
      [2, 6, 0],
      [7, 1, 0],
      [null, 6, 0],
    ] as const),
  ];
  for (const [from, shown, turns] of cases) assert.equal(turnsBetween(from, shown), turns);
});

test('the step is the one that the button makes, and undoing it leaves the original', () => {
  const size = { width: 300, height: 200 };
  const made = { by: me, at: EVENING };
  for (const [turns, name, crop] of [
    [1, '向右轉 90°', turn(wholeCrop(size), 1)],
    [3, '向左轉 90°', turn(wholeCrop(size), -1)],
    [2, '轉 180°', turn(turn(wholeCrop(size), 1), 1)],
  ] as const) {
    const history = turnedHistory('raw', size, turns, made);
    assert.deepEqual(
      history.steps.map((step) => step.name),
      ['打開照片', name],
    );
    assert.deepEqual(currentParams(history), { ...initialParams('raw'), crop });
    assert.equal(crop.turns, turns);
    assert.deepEqual(currentParams(goTo(history, 0)), initialParams('raw'));
  }
});

test('the pictures in the cloud are turned, and neither they nor the original are replaced', async () => {
  assert.deepEqual(await tryTurn(around, file()), ok('turned'));
  assert.equal(await requests[0]?.file.text(), 'the preview');
  const { look, ids, current } = edits() ?? {};
  assert.deepEqual([look?.preview, look?.ratio], ['the preview turned by 1', 200 / 300]);
  assert.deepEqual([ids?.length, ids?.[0], current], [2, 'open', 1]);
  assert.equal(await device.cloud.photos.get(PHOTO)?.preview?.text(), 'the preview');
});

test('a picture that was just made is used, and otherwise the file itself', async () => {
  assert.deepEqual(await tryTurn(around, file({ preview: new Blob(['a new one']) })), ok('turned'));
  assert.equal(await requests[0]?.file.text(), 'a new one');
  device.cloud.edits.clear();
  device.cloud.photos.set(PHOTO, { thumbnail: null, preview: null });
  assert.deepEqual(await tryTurn(around, file({ kind: 'raw' })), ok('turned'));
  assert.deepEqual([requests[1]?.kind, await requests[1]?.file.text()], ['raw', 'the original']);
});

test('when it stops at any point, the next time ends it, and nothing is there twice', async () => {
  for (const pattern of [/edits$/, /edits\/preview/, /edits\/thumbnail/]) {
    device.cloud.edits.clear();
    const repair = device.cloud.override(pattern, () => refusal('DATABASE_BUSY', 503));
    assert.equal((await tryTurn(around, file())).ok, false);
    repair();
    assert.deepEqual(await tryTurn(around, file()), ok('turned'));
    assert.deepEqual([edits()?.ids.length, edits()?.look?.ratio], [2, 200 / 300]);
    // An answer that got lost.
    const made = requests.length;
    assert.deepEqual(await tryTurn(around, file()), ok('turned'));
    assert.deepEqual([edits()?.revision, requests.length], [1, made]);
  }
});

test('without a picture there is no step', async () => {
  const broken: TurnSurroundings = {
    ...around,
    tryMakeImages: async () =>
      failed(new AppError({ code: 'IMAGE_UNREADABLE', stage: 'test', message: '' })),
  };
  assert.equal((await tryTurn(broken, file())).ok, false);
  assert.equal(edits(), undefined);
});

test('what someone has done with the photo stays', async () => {
  const theirs = { write: 'theirs', after: null, keep: 0, ids: ['open', 'x'], current: 1 };
  const send = (body: object) =>
    fetch(`/api/files/${HASH}/edits`, { method: 'PUT', body: JSON.stringify(body) });
  const steps = [{ id: 'open' }, { id: 'x' }];
  await send({ ...theirs, steps, editedAt: 5 });
  assert.deepEqual(await tryTurn(around, file()), ok('kept'));
  // Also when the page has not heard of it.
  assert.deepEqual(await tryTurn(around, file({ preview: new Blob(['new']) })), ok('kept'));
  assert.deepEqual(edits()?.ids, ['open', 'x']);
  // On this device, before the cloud has seen it.
  device.cloud.edits.clear();
  ownSteps = ok(true);
  assert.deepEqual(await tryTurn(around, file()), ok('kept'));
  assert.equal(edits(), undefined);
});

test('someone who has undone it in the meantime keeps that', async () => {
  assert.deepEqual(await tryTurn(around, file()), ok('turned'));
  const { write = '' } = edits() ?? {};
  const undone = { write: 'undone', after: write, keep: 2, ids: [], steps: [], current: 0 };
  await fetch(`/api/files/${HASH}/edits`, {
    method: 'PUT',
    body: JSON.stringify({ ...undone, editedAt: 5 }),
  });
  assert.deepEqual(await tryTurn(around, file()), ok('kept'));
  assert.equal(edits()?.current, 0);
});

test('a photo that is gone by now is no problem', async () => {
  device.cloud.erase(PHOTO);
  assert.deepEqual(await tryTurn(around, file()), ok('kept'));
  assert.deepEqual(await tryTurn(around, file({ preview: new Blob(['new']) })), ok('kept'));
});
