import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { root, run } from './tools.ts';

test('every sample gets a result, also after a failure', async (t) => {
  const read = (name: string) => readFileSync(path.join(root, 'samples', name));
  const server = createServer((request, response) => {
    if (request.url === '/missing.dng') response.writeHead(404).end();
    else response.end(read(path.basename(request.url ?? '')));
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;

  const sample = (name: string, hash?: string) => ({
    camera: name,
    url: `http://127.0.0.1:${port}/${name}`,
    license: 'CC0-1.0',
    sha256: hash ?? createHash('sha256').update(read(name)).digest('hex'),
  });
  const folder = mkdtempSync(path.join(tmpdir(), 'samples-report-'));
  const manifest = path.join(folder, 'manifest.json');
  const samples = [
    sample('missing.dng', '0'),
    sample('neutral.dng', 'wrong'),
    { ...sample('white-xy.dng'), license: 'CC-BY-4.0' },
    sample('damaged.dng'),
    sample('x-trans.dng'),
    sample('gain-map.dng'),
  ];
  writeFileSync(manifest, JSON.stringify(samples));

  const script = ['scripts/samples-report.ts', '--manifest', manifest, '--out', folder];
  const { code, output } = await run('node', script);
  assert.equal(code, 1, output);
  const report = JSON.parse(readFileSync(path.join(folder, 'report.json'), 'utf8'));
  assert.deepEqual(
    report.map(({ outcome, code }: { outcome: string; code?: string }) => [outcome, code]),
    [
      ['download-failed', 'DOWNLOAD_FAILED'],
      ['download-failed', 'HASH_MISMATCH'],
      ['download-failed', 'LICENSE'],
      ['failed', 'RAW_CORRUPT'],
      ['unsupported-for-now', 'RAW_SENSOR_UNSUPPORTED'],
      ['ok', undefined],
    ],
  );
  const markdown = readFileSync(path.join(folder, 'report.md'), 'utf8');
  assert.match(markdown, /x-trans\.dng \| 這個階段不支援/);
  // Only what is broken, not what is planned for later.
  assert.match(markdown, /需要另外處理的相機\n\n- damaged\.dng：RAW_CORRUPT\n$/);
});
