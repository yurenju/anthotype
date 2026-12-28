import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  type Commit,
  DIAGNOSTICS_PATH,
  type LogLine,
  MAX_BATCH_SIZE,
} from '../../shared/diagnostics.ts';
import { createClient, createLoggedIn } from './client.ts';
import { codeOf, createDevice, createFile, sha256 } from './photos.ts';

let lines: LogLine[];
beforeEach(() => {
  lines = [];
  vi.spyOn(console, 'log').mockImplementation((line) => lines.push(line));
});
afterEach(() => vi.restoreAllMocks());

const record = { is: 'start', id: 'ab12cd34-1', at: 500, commit: 'abc1234' as Commit };
const batch = { device: '1234abcd', on: 'phone', sentAt: 700, records: [record] };

test('records of a device get into the log, one line for each', async () => {
  const { post } = await createLoggedIn();
  lines = [];
  const second = { ...record, id: 'ab12cd34-2', work: 'sync', name: 'IMG_0001.JPG' };
  const unknown = { ...record, is: 'newer' };
  const response = await post(DIAGNOSTICS_PATH, { ...batch, records: [record, unknown, second] });
  expect(response.status).toBe(200);
  const common = { anthotype: 'device', device: '1234abcd', on: 'phone', sentAt: 700 };
  const { name: _, ...known } = second;
  expect(lines).toEqual([
    { ...common, receivedAt: expect.any(Number), ...record },
    { ...common, receivedAt: expect.any(Number), ...known },
  ]);
});

test('nobody else can write into the log', async () => {
  const response = await createClient().post(DIAGNOSTICS_PATH, batch);
  expect(response.status).toBe(401);
  expect(lines).toEqual([]);
});

test('what is too large or no batch is refused', async () => {
  const { post } = await createLoggedIn();
  lines = [];
  const tooLarge = await post(DIAGNOSTICS_PATH, { ...batch, more: 'x'.repeat(MAX_BATCH_SIZE) });
  expect([tooLarge.status, await codeOf(tooLarge)]).toEqual([413, 'REQUEST_TOO_LARGE']);
  const wrong = await post(DIAGNOSTICS_PATH, { ...batch, records: 'IMG_0001.JPG' });
  expect([wrong.status, await codeOf(wrong)]).toEqual([400, 'REQUEST_INVALID']);
  expect(lines).toEqual([]);
});

test('a request is written down without ids, and with who has sent it and why', async () => {
  const { request } = await createLoggedIn();
  lines = [];
  const hash = 'f'.repeat(64);
  await request(`/api/files/${hash}/edits?known=secret`, {
    headers: { 'x-sender': '1234abcd phone abc1234', 'x-operation': '99999999' },
  });
  expect(lines).toEqual([
    {
      anthotype: 'request',
      at: expect.any(Number),
      ms: expect.any(Number),
      method: 'GET',
      route: '/api/files/:hash/edits',
      status: 404,
      code: 'FILE_UNKNOWN',
      operation: '99999999',
      ...{ device: '1234abcd', on: 'phone', page: 'abc1234', commit: 'unknown' },
    },
  ]);
  lines = [];
  await request('/api/nothing', { headers: { 'x-sender': 'my phone', 'x-operation': 'x' } });
  expect(lines).toMatchObject([{ route: 'none', status: 404, code: 'NOT_FOUND' }]);
  expect(Object.keys(lines[0] ?? {})).not.toContain('operation');
  expect(Object.keys(lines[0] ?? {})).not.toContain('device');
});

test('requests without a login are not written down', async () => {
  const { request, post } = createClient();
  await request('/api/status');
  await request('/api/login');
  await request('/api/photos');
  await request('/api/nothing');
  await post('/api/login/options');
  expect(lines).toEqual([]);
});

test('thumbnails and previews are only written down when they fail', async () => {
  const device = createDevice(await createLoggedIn());
  const { file } = await createFile();
  const [added] = await device.add([file]);
  const image = new TextEncoder().encode('RIFF0000WEBPVP8 ');
  const query = `hash=${await sha256(image)}&color=1&ratio=1`;
  const kinds = ['thumbnail', 'preview'];
  for (const kind of kinds) {
    const path = `/api/photos/${added?.photoId}/${kind}`;
    const stored = await device.send('PUT', `${path}?${query}`, image, 'image/webp');
    expect(stored.status).toBe(200);
    const { image: name } = await stored.json<{ image: string }>();
    lines = [];
    expect((await device.request(`${path}/${name}`)).status).toBe(200);
    expect(lines).toEqual([]);
    expect((await device.request(`${path}/00000000`)).status).toBe(404);
    expect(lines).toMatchObject([{ route: `/api/photos/:id/${kind}/:name`, status: 404 }]);
  }
});
