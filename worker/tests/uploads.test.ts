import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PART_SIZE } from '../../shared/library.ts';
import app from '../src/index.ts';
import { createLoggedIn } from './client.ts';
import {
  codeOf,
  createContent,
  createDevice,
  createFile,
  type Device,
  read,
  sha256,
} from './photos.ts';

const LARGE = 2 * PART_SIZE + 12_345;
const large = createContent(LARGE);

let client: Awaited<ReturnType<typeof createLoggedIn>>;
let device: Device;
beforeEach(async () => {
  client = await createLoggedIn();
  device = createDevice(client);
});
afterEach(() => vi.useRealTimers());

const newLarge = async () => {
  const { file } = await createFile({ name: 'IMG_1.DNG', kind: 'raw' }, large);
  await device.add([file]);
  return file;
};
const download = async (hash: string) =>
  new Uint8Array(await (await device.request(`/api/files/${hash}`)).arrayBuffer());
const objects = async () => (await env.FILES.list()).objects.map(({ key }) => key);
const isBackedUp = async () => ((await device.list())[0]?.[5] ?? 1) === 0;
const uploads = async () => (await env.DB.prepare('SELECT id FROM uploads').all()).results.length;

test('a small original is stored in one request and comes back unchanged', async () => {
  const { file, content } = await createFile();
  await device.add([file]);
  expect(await isBackedUp()).toBe(false);
  expect(await read(await device.sendFile(file.hash, content))).toEqual({ state: 'stored' });
  expect(await isBackedUp()).toBe(true);
  expect(await sha256(await download(file.hash))).toBe(file.hash);
  // Again, because the answer got lost.
  const { change } = await device.first();
  expect(await read(await device.sendFile(file.hash, content))).toEqual({ state: 'stored' });
  expect((await device.first()).change).toBe(change);
});

test('a large original arrives in parts and can continue after an interruption', async () => {
  const { hash } = await newLarge();
  const id = crypto.randomUUID();
  expect(await read(await device.start(id, hash))).toEqual({ state: 'open', parts: [] });
  await read(await device.sendPart(id, 3, large));
  await read(await device.sendPart(id, 1, large));
  // Later, perhaps after a restart, with only the id at hand.
  expect(await read(await device.start(id, hash))).toEqual({ state: 'open', parts: [1, 3] });
  expect(await codeOf(await device.complete(id))).toBe('UPLOAD_INCOMPLETE');
  expect(await isBackedUp()).toBe(false);
  await read(await device.sendPart(id, 2, large));
  expect(await read(await device.complete(id))).toEqual({ state: 'stored' });
  expect(await isBackedUp()).toBe(true);
  expect(await sha256(await download(hash))).toBe(hash);
  expect(await objects()).toEqual([`originals/${hash}`]);
  expect(await uploads()).toBe(0);
  // The answer got lost: the id is over, and a new one says that all is done.
  expect(await codeOf(await device.complete(id))).toBe('UPLOAD_GONE');
  expect(await read(await device.start(id, hash))).toEqual({ state: 'stored' });
});

test('parts that arrive together and again are all remembered', async () => {
  const { hash } = await newLarge();
  const id = crypto.randomUUID();
  await device.start(id, hash);
  const sent = [1, 2, 3, 2].map((number) => device.sendPart(id, number, large));
  for (const response of await Promise.all(sent)) expect(response.status).toBe(200);
  await read(await device.sendPart(id, 1, large));
  expect(await read(await device.complete(id))).toEqual({ state: 'stored' });
  expect(await sha256(await download(hash))).toBe(hash);
});

describe('damaged content never counts as backed up', () => {
  test('in a small file', async () => {
    const { file, content } = await createFile();
    await device.add([file]);
    const damaged = content.with(500, (content[500] as number) ^ 1);
    for (const wrong of [damaged, content.subarray(1)]) {
      const response = await device.sendFile(file.hash, wrong);
      expect(response.status).toBe(422);
      expect(await codeOf(response)).toBe('UPLOAD_CORRUPT');
    }
    expect(await isBackedUp()).toBe(false);
    expect(await objects()).toEqual([]);
    expect(await read(await device.sendFile(file.hash, content))).toEqual({ state: 'stored' });
  });

  test('in one part of a large file', async () => {
    const { hash } = await newLarge();
    const id = crypto.randomUUID();
    await device.start(id, hash);
    const damaged = large.with(PART_SIZE + 7, (large[PART_SIZE + 7] as number) ^ 1);
    for (const number of [1, 2, 3]) await read(await device.sendPart(id, number, damaged));
    const response = await device.complete(id);
    expect(response.status).toBe(422);
    expect(await codeOf(response)).toBe('UPLOAD_CORRUPT');
    expect(await isBackedUp()).toBe(false);
    expect(await objects()).toEqual([]);
    // It starts over.
    expect(await device.upload(hash, large)).toEqual({ state: 'stored' });
  });

  test('when a part has the wrong size or number', async () => {
    const { hash } = await newLarge();
    const id = crypto.randomUUID();
    await device.start(id, hash);
    const path = (number: string) => `/api/uploads/${id}/parts/${number}`;
    expect(await codeOf(await device.send('PUT', path('1'), large.subarray(0, 100)))).toBe(
      'UPLOAD_CORRUPT',
    );
    for (const number of ['0', '4', '1.5', 'x']) {
      const response = await device.send('PUT', path(number), large.subarray(0, 100));
      expect(await codeOf(response)).toBe('REQUEST_INVALID');
    }
    expect(await read(await device.start(id, hash))).toEqual({ state: 'open', parts: [] });
  });
});

describe('two devices with the same content', () => {
  test('both succeed at the same moment, and there is one file', async () => {
    const other = createDevice(client);
    const { hash } = await newLarge();
    expect(await Promise.all([device.upload(hash, large), other.upload(hash, large)])).toEqual([
      { state: 'stored' },
      { state: 'stored' },
    ]);
    const small = await createFile({ name: 'small.jpg' });
    await Promise.all([device.add([small.file]), other.add([small.file])]);
    await Promise.all([device, other].map((one) => one.upload(small.file.hash, small.content)));
    expect(await objects()).toEqual(
      [`originals/${hash}`, `originals/${small.file.hash}`].toSorted(),
    );
    expect(await uploads()).toBe(0);
    expect(await sha256(await download(hash))).toBe(hash);
    expect((await device.photo((await device.list())[0]?.[0] as string)).files).toHaveLength(1);
  });

  test('the slower one succeeds as well', async () => {
    const { hash } = await newLarge();
    const slow = crypto.randomUUID();
    await device.start(slow, hash);
    await read(await device.sendPart(slow, 1, large));
    await device.upload(hash, large);
    expect(await read(await device.complete(slow))).toEqual({ state: 'stored' });
    expect(await objects()).toEqual([`originals/${hash}`]);
    expect(await uploads()).toBe(0);
  });
});

describe('a part that arrives again never costs the whole upload', () => {
  const sendAll = async (hash: string) => {
    const id = crypto.randomUUID();
    await device.start(id, hash);
    for (const number of [1, 2, 3]) await read(await device.sendPart(id, number, large));
    return id;
  };
  const inR2 = async (id: string) => {
    const r2Id = await env.DB.prepare('SELECT r2_id FROM uploads WHERE id = ?')
      .bind(id)
      .first<string>('r2_id');
    return env.FILES.resumeMultipartUpload(`uploads/${id}`, r2Id as string);
  };

  test('when the Worker stops before it has written the part down', async () => {
    const { hash } = await newLarge();
    const id = await sendAll(hash);
    // Everything works until R2 has the part.
    let hasPart = false;
    const FILES = new Proxy(env.FILES, {
      get: (target, name) =>
        name === 'resumeMultipartUpload'
          ? (key: string, r2Id: string) => ({
              uploadPart: async (number: number, body: ReadableStream) => {
                const part = await target.resumeMultipartUpload(key, r2Id).uploadPart(number, body);
                hasPart = true;
                return part;
              },
            })
          : Reflect.get(target, name),
    });
    const DB = new Proxy(env.DB, {
      get(target, name) {
        if (hasPart) throw new Error('crash');
        const value = Reflect.get(target, name);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const crashed = await app.request(
      `https://photos.example/api/uploads/${id}/parts/2`,
      {
        method: 'PUT',
        body: large.subarray(PART_SIZE, 2 * PART_SIZE),
        headers: {
          origin: 'https://photos.example',
          cookie: client.cookie(),
          'content-length': String(PART_SIZE),
        },
      },
      { ...env, FILES, DB },
    );
    expect([hasPart, crashed.ok]).toEqual([true, false]);
    // Only this part has to come again.
    expect(await read(await device.start(id, hash))).toEqual({ state: 'open', parts: [1, 3] });
    await read(await device.sendPart(id, 2, large));
    expect(await read(await device.complete(id))).toEqual({ state: 'stored' });
  });

  test('when R2 and the database saw two sends in different order', async () => {
    const { hash } = await newLarge();
    const id = await sendAll(hash);
    // R2 has a newer part 2 than the one that is written down.
    await (await inR2(id)).uploadPart(2, large.subarray(PART_SIZE, 2 * PART_SIZE));
    const response = await device.complete(id);
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe('UPLOAD_INCOMPLETE');
    expect(await isBackedUp()).toBe(false);
    // The upload goes on under the same id.
    expect(await read(await device.start(id, hash))).toEqual({ state: 'open', parts: [] });
    for (const number of [1, 2, 3]) await read(await device.sendPart(id, number, large));
    expect(await read(await device.complete(id))).toEqual({ state: 'stored' });
    expect(await sha256(await download(hash))).toBe(hash);
  });

  test('but an upload that R2 has forgotten is over', async () => {
    const { hash } = await newLarge();
    const id = await sendAll(hash);
    await (await inR2(id)).abort();
    expect(await codeOf(await device.complete(id))).toBe('UPLOAD_GONE');
    expect(await uploads()).toBe(0);
  });
});

/** The Worker stops in the middle: from the nth call on, a method of R2 or D1 fails. */
async function completeWithCrash(id: string, crash: 'copy' | 'write') {
  const FILES = new Proxy(env.FILES, {
    get(target, name) {
      if (crash === 'copy' && name === 'put') return () => Promise.reject(new Error('crash'));
      const value = Reflect.get(target, name);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const DB = new Proxy(env.DB, {
    get(target, name) {
      if (crash === 'write' && name === 'batch') return () => Promise.reject(new Error('crash'));
      const value = Reflect.get(target, name);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return app.request(
    `https://photos.example/api/uploads/${id}/complete`,
    { method: 'POST', headers: { origin: 'https://photos.example', cookie: client.cookie() } },
    { ...env, FILES, DB },
  );
}

test.each(['copy', 'write'] as const)(
  'a crash while completing (%s) is repaired by trying again',
  async (crash) => {
    const { hash } = await newLarge();
    const id = crypto.randomUUID();
    await device.start(id, hash);
    for (const number of [1, 2, 3]) await read(await device.sendPart(id, number, large));
    expect((await completeWithCrash(id, crash)).ok).toBe(false);
    expect(await isBackedUp()).toBe(false);
    expect(await read(await device.complete(id))).toEqual({ state: 'stored' });
    expect(await isBackedUp()).toBe(true);
    expect(await sha256(await download(hash))).toBe(hash);
    expect(await objects()).toEqual([`originals/${hash}`]);
  },
);

test('an original that R2 has but nobody wrote down is found by a new upload', async () => {
  const { hash } = await newLarge();
  await env.FILES.put(`originals/${hash}`, large, { sha256: hash });
  expect(await read(await device.start(crypto.randomUUID(), hash))).toEqual({ state: 'stored' });
  expect(await isBackedUp()).toBe(true);
});

test('abandoned uploads go away, at once or after six days', async () => {
  const { hash } = await newLarge();
  const [cancelled, old] = [crypto.randomUUID(), crypto.randomUUID()];
  for (const id of [cancelled, old]) {
    await device.start(id, hash);
    await read(await device.sendPart(id, 1, large));
  }
  for (let time = 0; time < 2; time++) {
    const response = await device.request(`/api/uploads/${cancelled}`, { method: 'DELETE' });
    expect(response.status).toBe(200);
  }
  expect(await codeOf(await device.sendPart(cancelled, 2, large))).toBe('UPLOAD_GONE');
  expect(await uploads()).toBe(1);
  vi.setSystemTime(Date.now() + 6 * 24 * 60 * 60_000 + 1000);
  expect(await read(await device.start(old, hash))).toEqual({ state: 'open', parts: [] });
  expect(await uploads()).toBe(1);
});

test('only announced files can be uploaded', async () => {
  const { file, content } = await createFile();
  expect(await codeOf(await device.sendFile(file.hash, content))).toBe('FILE_UNKNOWN');
  expect(await codeOf(await device.start(crypto.randomUUID(), file.hash))).toBe('FILE_UNKNOWN');
  expect(await objects()).toEqual([]);
});

describe('the download', () => {
  const stored = async (name: string) => {
    const { file, content } = await createFile({ name });
    await device.add([file]);
    await device.upload(file.hash, content);
    return { path: `/api/files/${file.hash}`, content, hash: file.hash };
  };

  test('has the old name and is never shown as a page', async () => {
    const { path, content } = await stored("煙火 (1)'.JPG");
    const { headers } = await device.request(path);
    expect(headers.get('content-disposition')).toBe(
      `attachment; filename="__ (1)'.JPG"; filename*=UTF-8''%E7%85%99%E7%81%AB%20%281%29%27.JPG`,
    );
    expect(headers.get('content-type')).toBe('application/octet-stream');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('content-length')).toBe(String(content.length));
    expect(headers.get('cache-control')).toBe('no-store');
    const head = await device.request(path, { method: 'HEAD' });
    expect(head.headers.get('content-length')).toBe(String(content.length));
  });

  test('sends the range that was asked for', async () => {
    const { path, content, hash } = await stored('a.jpg');
    const get = async (range: string, more = {}) => {
      const response = await device.request(path, { headers: { range, ...more } });
      const body = new Uint8Array(await response.arrayBuffer());
      return [response.status, response.headers.get('content-range'), body] as const;
    };
    expect(await get('bytes=10-19')).toEqual([206, 'bytes 10-19/1000', content.slice(10, 20)]);
    expect(await get('bytes=990-')).toEqual([206, 'bytes 990-999/1000', content.slice(990)]);
    expect(await get('bytes=-5')).toEqual([206, 'bytes 995-999/1000', content.slice(995)]);
    expect(await get('bytes=995-5000')).toEqual([206, 'bytes 995-999/1000', content.slice(995)]);
    expect((await get('bytes=1000-'))[0]).toBe(416);
    expect((await get('bytes=0-1,5-6'))[0]).toBe(200);
    expect((await get('bytes=0-1', { 'if-range': `"${hash}"` }))[0]).toBe(206);
    expect((await get('bytes=0-1', { 'if-range': '"other"' }))[0]).toBe(200);
  });

  test('does not offer an original that has not arrived', async () => {
    const { file } = await createFile();
    await device.add([file]);
    expect((await device.request(`/api/files/${file.hash}`)).status).toBe(404);
  });
});
