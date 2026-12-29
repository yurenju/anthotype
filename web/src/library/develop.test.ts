// The first look at a file, with the real `DevicePhotos` on a device in memory.
import '../testing/browser.ts';
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import type { DiagnosticEvent } from '../../../shared/diagnostics.ts';
import { AppError, type ErrorCode } from '../../../shared/errors.ts';
import { failed, ok } from '../../../shared/result.ts';
import { Device, type Tab } from '../device/testing/device.ts';
import { createBegin } from '../diagnostics/operation.ts';
import type { ImagesRequest } from '../import/images.worker.ts';
import { sha256 } from '../import/testing/cloud.ts';
import { drawn } from '../import/testing/device.ts';
import { Store } from '../store.ts';
import { FakeClock } from '../testing/clock.ts';
import { settle } from '../testing/edit-page.ts';
import { Developer } from './develop.ts';
import type { Progress } from './edit-status.ts';
import type { ShownFile } from './files.ts';
import type { Opened } from './preview-loader.ts';

const hash = sha256(new TextEncoder().encode('raw'));
const raw: ShownFile = {
  ...{ name: 'a.dng', hash, size: 3, kind: 'raw', details: {} },
  ...{ state: 'stored', copy: null },
};

let device: Device;
let tab: Tab;
let developer: Developer;
let fetched: number;
let developed: string[];
let problem: ErrorCode | null;
let content: string;
/** Decoding takes until then. */
let beforeDecoding: Promise<void> | null;
let reports: Partial<Progress>[];
let records: DiagnosticEvent[];
const refusal = (code: ErrorCode) => failed(new AppError({ code, stage: 'test', message: '' }));

beforeEach(async () => {
  mock.method(console, 'warn', () => {});
  beforeDecoding = null;
  [fetched, developed, problem, content, reports, records] = [0, [], null, 'raw', [], []];
  device = new Device();
  tab = await device.open('', true);
  const clock = new FakeClock(0);
  developer = new Developer({
    previews: {
      store: new Store({ opened: new Map<string, Opened>() }),
      retry() {},
      whenQueueIsKnown: async () => null,
    },
    readCopy: async (_, name) => new File(['raw'], name),
    tryFetch: async (_, { name, size }, onBytes, signal) => {
      fetched++;
      onBytes(size);
      await settle();
      if (signal.aborted) return refusal('OFFLINE');
      return problem ? refusal(problem) : ok(new File([content], name));
    },
    clock,
    device: tab.photos,
    tryMakeImages: async ({ kind, file }: ImagesRequest) => {
      const text = await file.text();
      developed.push(text);
      await beforeDecoding;
      if (text === 'odd') return refusal('RAW_UNSUPPORTED');
      return drawn({ preview: new Blob([`${kind} ${text}`]), photoKind: 'raw' });
    },
    begin: createBegin((event) => records.push(event), clock),
  });
});

const develop = async (file = raw, controller = new AbortController()) => {
  const making = developer.tryDevelop('photo', file, (now) => reports.push(now), controller);
  for (let i = 0; i < 4; i++) await settle();
  const made = await making;
  return made.ok ? made.value.text() : made.error.code;
};

test('the original is downloaded once, and stays for the next look and for editing', async () => {
  assert.equal(await develop(), 'raw raw');
  assert.deepEqual(reports[0], { step: 'downloading', done: 0, all: 3 });
  assert.equal(await tab.photos.isHere(hash), true);
  assert.equal(await develop(), 'raw raw');
  assert.equal(fetched, 1);
  // To look at it is no edit.
  assert.deepEqual([tab.looks, device.pictures.size], [[], 0]);
});

test('a file that the import still has needs no download', async () => {
  assert.equal(await develop({ ...raw, state: 'waiting', copy: 'queued' }), 'raw raw');
  assert.equal(fetched, 0);
  assert.equal(device.files.size, 0);
});

test('it says why there is no picture, and keeps nothing', async () => {
  problem = 'OFFLINE';
  assert.equal(await develop(), 'OFFLINE');
  problem = null;
  content = 'cut';
  assert.equal(await develop(), 'ORIGINAL_CORRUPT');
  content = 'odd';
  const odd = { ...raw, hash: sha256(new TextEncoder().encode('odd')) };
  assert.equal(await develop(odd), 'RAW_UNSUPPORTED');
  assert.equal(device.files.size, 0);
  const results = records.flatMap((event) => ('code' in event ? [event.code] : []));
  assert.deepEqual(results, ['OFFLINE', 'ORIGINAL_CORRUPT', 'RAW_UNSUPPORTED']);
});

test('someone who does not want to wait stops the download', async () => {
  const controller = new AbortController();
  const making = develop(raw, controller);
  controller.abort();
  await making;
  assert.deepEqual(developed, []);
  assert.equal(device.files.size, 0);
});

test('whoever leaves while it is decoded leaves no original here', async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  beforeDecoding = promise;
  const controller = new AbortController();
  const making = developer.tryDevelop('photo', raw, () => {}, controller);
  for (let i = 0; i < 4; i++) await settle();
  assert.deepEqual(developed, ['raw']);
  controller.abort();
  // Someone may log out right after this, and does not wait for the decoder.
  assert.equal((await making).ok, false);
  assert.deepEqual([device.files.size, device.stored.size], [0, 0]);
  resolve();
  await settle();
  assert.deepEqual([device.files.size, device.stored.size], [0, 0]);
});

test('without being asked, it only takes an original that is on this device', async () => {
  const tryWithout = async () => {
    const making = developer.tryDevelop('photo', raw, () => {}, new AbortController(), false);
    for (let i = 0; i < 4; i++) await settle();
    return making;
  };
  const refused = await tryWithout();
  assert.equal(refused.ok || refused.error.code, 'DEVICE_FILE_MISSING');
  assert.equal(fetched, 0);
  await develop();
  assert.equal((await tryWithout()).ok, true);
  assert.equal(fetched, 1);
});
